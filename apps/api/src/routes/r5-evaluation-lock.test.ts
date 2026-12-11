import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { closeDatabase, getDb } from "../db/connection.js";
import { reviewerEvaluations } from "../db/schema.js";
import {
  createAuthedTestOrg,
  ensurePublishedVersionId,
  issueInvitedCandidateSession,
} from "../test-helpers/auth-helper.js";

const BASE_SCORES = [
  { dimensionId: "code-comprehension", name: "Code Comprehension", rating: 3, rationale: "Solid localization." },
  { dimensionId: "problem-framing", name: "Problem Framing", rating: 3, rationale: "Clear requirement framing." },
  { dimensionId: "ai-collaboration", name: "AI Collaboration", rating: 3, rationale: "Structured prompting." },
  { dimensionId: "critical-evaluation", name: "Critical Evaluation", rating: 3, rationale: "Checked edge cases." },
  { dimensionId: "debugging-implementation", name: "Debugging", rating: 3, rationale: "Clean fix implemented." },
  { dimensionId: "testing-verification", name: "Testing", rating: 3, rationale: "Tests verified." },
  { dimensionId: "explanation-judgment", name: "Explanation", rating: 3, rationale: "Clear rationale." },
];

describe("Loop 15.1.1 R-5: Lock Evaluations After AI Draft & No Contaminated Audit Fallback", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "r5-pglite-"));
  const pgliteUrl = `pglite://${tempDir}`;

  afterAll(async () => {
    await closeDatabase();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("returns 409 EVALUATION_LOCKED_AFTER_AI_DRAFT on resubmit after viewing draft, persists across restart, and never falls back in override audit", async () => {
    const config1 = loadConfig();
    config1.NODE_ENV = "test";
    config1.DEFAULT_AI_PROVIDER = "mock";
    config1.DATABASE_URL = pgliteUrl;

    const app1 = await buildApp(config1);
    await app1.ready();

    let orgId: string;
    let reviewerToken: string;
    let sessionId: string;

    try {
      const orgSetup = await createAuthedTestOrg(app1, { name: "R5 Calibration Lock Corp" });
      orgId = orgSetup.organization.id;
      reviewerToken = orgSetup.token;

      const tmplRes = await app1.inject({
        method: "GET",
        url: `/api/v1/templates?organizationId=${orgId}`,
        headers: { authorization: `Bearer ${reviewerToken}` },
      });
      const templateId = tmplRes.json().templates[0].id as string;
      const versionId = await ensurePublishedVersionId(app1, orgId, templateId, reviewerToken);

      const invited = await issueInvitedCandidateSession(app1, orgId, templateId, reviewerToken, {
        versionId,
        candidateName: "R5 Candidate",
        candidateEmail: "cand@r5.test",
      });
      sessionId = invited.sessionId;

      const subRes = await app1.inject({
        method: "POST",
        url: `/api/v1/sessions/${sessionId}/submit`,
        headers: { authorization: `Bearer ${invited.candidateToken}` },
        payload: { finalCode: "export const ans = 42;" },
      });
      expect(subRes.statusCode).toBe(200);

      // 1. Submit initial independent evaluation
      const eval1Res = await app1.inject({
        method: "POST",
        url: `/api/v1/sessions/${sessionId}/evaluations`,
        headers: { authorization: `Bearer ${reviewerToken}` },
        payload: {
          scores: BASE_SCORES,
          recommendation: "hire",
          summaryRationale: "Independent pre-draft assessment.",
        },
      });
      expect(eval1Res.statusCode).toBe(201);

      // 2. View advisory AI draft (locks evaluation against post-draft rewriting)
      const draftRes = await app1.inject({
        method: "GET",
        url: `/api/v1/sessions/${sessionId}/scorecard/ai-draft`,
        headers: { authorization: `Bearer ${reviewerToken}` },
      });
      expect(draftRes.statusCode).toBe(200);

      // 3. Resubmit after viewing draft MUST fail with 409 EVALUATION_LOCKED_AFTER_AI_DRAFT
      const rewriteRes = await app1.inject({
        method: "POST",
        url: `/api/v1/sessions/${sessionId}/evaluations`,
        headers: { authorization: `Bearer ${reviewerToken}` },
        payload: {
          scores: BASE_SCORES.map((s) => ({ ...s, rating: 4 })),
          recommendation: "strong_hire",
          summaryRationale: "Attempted rewrite after seeing AI draft.",
        },
      });
      expect(rewriteRes.statusCode).toBe(409);
      expect(rewriteRes.json().error).toBe("EVALUATION_LOCKED_AFTER_AI_DRAFT");
    } finally {
      await app1.close();
      await closeDatabase();
    }

    // 4. Reboot fresh instance on same persisted DB: aiDraftViewedAt lock MUST still hold
    const config2 = loadConfig();
    config2.NODE_ENV = "test";
    config2.DEFAULT_AI_PROVIDER = "mock";
    config2.DATABASE_URL = pgliteUrl;

    const app2 = await buildApp(config2);
    await app2.ready();

    try {
      const postRestartRewrite = await app2.inject({
        method: "POST",
        url: `/api/v1/sessions/${sessionId}/evaluations`,
        headers: { authorization: `Bearer ${reviewerToken}` },
        payload: {
          scores: BASE_SCORES.map((s) => ({ ...s, rating: 1 })),
          recommendation: "no_hire",
          summaryRationale: "Post-restart rewrite attempt after draft view.",
        },
      });
      expect(postRestartRewrite.statusCode).toBe(409);
      expect(postRestartRewrite.json().error).toBe("EVALUATION_LOCKED_AFTER_AI_DRAFT");

      // 5. Simulate legacy/contaminated DB row where updatedAt > aiDraftViewedAt (only post-draft evaluation exists)
      const db = await getDb();
      const futureUpdate = new Date(Date.now() + 60_000);
      await db
        .update(reviewerEvaluations)
        .set({ updatedAt: futureUpdate })
        .where(eq(reviewerEvaluations.sessionId, sessionId));

      // Reboot cleanly so audit reads from DB without stale memory state
      await app2.close();
      await closeDatabase();
    } catch (err) {
      await app2.close();
      throw err;
    }

    const config3 = loadConfig();
    config3.NODE_ENV = "test";
    config3.DEFAULT_AI_PROVIDER = "mock";
    config3.DATABASE_URL = pgliteUrl;
    const app3 = await buildApp(config3);
    await app3.ready();

    try {
      const auditRes = await app3.inject({
        method: "GET",
        url: `/api/v1/organizations/${orgId}/compliance/override-audit`,
        headers: { authorization: `Bearer ${reviewerToken}` },
      });
      expect(auditRes.statusCode).toBe(200);
      const report = auditRes.json();
      expect(report.summary.totalEvaluatedSessions).toBe(0);
      expect(report.summary.noIndependentEvaluationSessionsCount).toBe(1);
      expect(report.summary.nonIndependentSessions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            sessionId,
            status: "no independent evaluation",
          }),
        ])
      );

      const htmlRes = await app3.inject({
        method: "GET",
        url: `/api/v1/organizations/${orgId}/compliance/override-audit?format=html`,
        headers: { authorization: `Bearer ${reviewerToken}` },
      });
      expect(htmlRes.statusCode).toBe(200);
      expect(htmlRes.body).toContain("no independent evaluation");
    } finally {
      await app3.close();
      await closeDatabase();
    }
  });
});
