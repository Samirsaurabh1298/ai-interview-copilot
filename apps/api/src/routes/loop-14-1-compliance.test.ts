import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import {
  OverrideAuditReportSchema,
  DisclosureReceiptSchema,
} from "@ai-copilot/contracts";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { getDb } from "../db/connection.js";
import {
  assessmentSessions,
  candidateInvitations,
  disclosureReceipts,
  retentionPurgeLogs,
} from "../db/schema.js";
import { getProvisioningHeaders } from "../test-helpers/auth-helper.js";

describe("LOOP 14.0.1: Regulatory Compliance, Accommodations, Retention & Override Audit", () => {
  let app: FastifyInstance;
  let orgAId: string;
  let ownerToken: string;
  let adminToken: string;
  let reviewer1Token: string;
  let reviewer2Token: string;
  let interviewerToken: string;
  let orgBToken: string;
  let templateId: string;
  let versionId: string;

  beforeAll(async () => {
    const config = loadConfig();
    config.NODE_ENV = "test";
    config.DEFAULT_AI_PROVIDER = "mock";
    app = await buildApp(config);
    await app.ready();

    // 1. Provision Organization A (Owner, Admin, 2 Reviewers, 1 Interviewer) + Org B (Cross-Tenant)
    const orgARes = await app.inject({
      method: "POST",
      url: "/api/v1/organizations",
      headers: getProvisioningHeaders(app),
      payload: {
        name: "Compliance Enterprise A",
        slug: "compliance-org-a-" + Date.now(),
        ownerEmail: "owner@comp-a.test",
        ownerName: "Owner A",
        plan: "enterprise",
      },
    });
    expect(orgARes.statusCode).toBe(201);
    orgAId = orgARes.json().organization.id;
    expect(orgARes.json().organization.dataRetentionDays).toBe(90);

    const issueToken = async (orgId: string, email: string) =>
      (
        await app.inject({
          method: "POST",
          url: "/api/v1/auth/token",
          payload: { organizationId: orgId, email },
        })
      ).json().token as string;

    ownerToken = await issueToken(orgAId, "owner@comp-a.test");

    await app.inject({
      method: "POST",
      url: `/api/v1/organizations/${orgAId}/members`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { name: "Admin A", email: "admin@comp-a.test", role: "admin" },
    });
    await app.inject({
      method: "POST",
      url: `/api/v1/organizations/${orgAId}/members`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { name: "Reviewer 1", email: "rev1@comp-a.test", role: "reviewer" },
    });
    await app.inject({
      method: "POST",
      url: `/api/v1/organizations/${orgAId}/members`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { name: "Reviewer 2", email: "rev2@comp-a.test", role: "reviewer" },
    });
    await app.inject({
      method: "POST",
      url: `/api/v1/organizations/${orgAId}/members`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { name: "Interviewer A", email: "int@comp-a.test", role: "interviewer" },
    });

    adminToken = await issueToken(orgAId, "admin@comp-a.test");
    reviewer1Token = await issueToken(orgAId, "rev1@comp-a.test");
    reviewer2Token = await issueToken(orgAId, "rev2@comp-a.test");
    interviewerToken = await issueToken(orgAId, "int@comp-a.test");

    const orgBRes = await app.inject({
      method: "POST",
      url: "/api/v1/organizations",
      headers: getProvisioningHeaders(app),
      payload: {
        name: "Cross Tenant Org B",
        slug: "compliance-org-b-" + Date.now(),
        ownerEmail: "owner@comp-b.test",
        ownerName: "Owner B",
      },
    });
    expect(orgBRes.statusCode).toBe(201);
    orgBToken = await issueToken(orgBRes.json().organization.id, "owner@comp-b.test");

    // 2. Author template with flawed_junior AI policy
    const tmplRes = await app.inject({
      method: "POST",
      url: "/api/v1/templates",
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        organizationId: orgAId,
        title: "Compliance Auditable Service Bug",
        description: "Multi-file bug assessment under EU AI Act Art. 50 disclosure.",
        targetRole: "Senior Backend Engineer",
        difficulty: "senior",
        language: "typescript",
        durationMinutes: 60,
        attemptDurationMinutes: 60,
        starterCode: "export function add(a: number, b: number) { return a - b; }",
        verificationTestCode: "import assert from 'node:assert'; assert.strictEqual(add(2, 3), 5);",
        tasks: [
          {
            id: "task_comp_1",
            title: "Fix arithmetic bug",
            description: "Resolve subtraction bug in add helper.",
            type: "coding_challenge",
            weight: 100,
            aiPolicy: {
              enabled: true,
              mode: "flawed_junior",
              allowPatchGeneration: true,
              maxTokensPerQuery: 512,
              disclosureNotice: "AI assistant operates in flawed_junior mode for evaluation.",
            },
            config: {
              starterCode: "export function add(a: number, b: number) { return a - b; }",
              verificationTestCode: "assert.strictEqual(add(2, 3), 5);",
              language: "typescript",
              timeLimitSeconds: 3600,
            },
          },
        ],
      },
    });
    expect(tmplRes.statusCode).toBe(201);
    templateId = tmplRes.json().id;

    const verRes = await app.inject({
      method: "POST",
      url: `/api/v1/templates/${templateId}/versions`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        organizationId: orgAId,
        versionType: "major",
        changelogNotes: "Compliance test published v1",
      },
    });
    expect(verRes.statusCode).toBe(201);
    versionId = verRes.json().id as string;
  });

  afterAll(async () => {
    await app.close();
  });

  it("a) generates cryptographic AI disclosure receipt on consent and embeds it in signed hiring decision reports", async () => {
    const invRes = await app.inject({
      method: "POST",
      url: "/api/v1/invitations",
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        organizationId: orgAId,
        templateId,
        versionId,
        candidateEmail: "cand.receipt@example.com",
        candidateName: "Receipt Candidate",
      },
    });
    expect(invRes.statusCode).toBe(201);
    const invToken = invRes.json().invitationToken as string;

    const verifyRes = await app.inject({
      method: "GET",
      url: `/api/v1/invitations/verify/${invToken}`,
    });
    expect(verifyRes.statusCode).toBe(200);
    expect(verifyRes.json().disclosedAiMode).toBe("flawed_junior");
    expect(verifyRes.json().policyVersionId).toContain(templateId);
    expect(verifyRes.json().employerHumanReviewNotice).toContain("mandatory human reviewer");

    const acceptRes = await app.inject({
      method: "POST",
      url: `/api/v1/invitations/accept/${invToken}`,
      payload: { agreedToIntegrityPolicy: true },
    });
    expect(acceptRes.statusCode).toBe(200);
    const body = acceptRes.json();
    const sessionId = body.sessionId as string;

    const parsedReceipt = DisclosureReceiptSchema.parse(body.disclosureReceipt);
    expect(parsedReceipt.sessionId).toBe(sessionId);
    expect(parsedReceipt.disclosedAiMode).toBe("flawed_junior");
    expect(parsedReceipt.employerNoticeHash).toHaveLength(64);
    expect(parsedReceipt.receiptSignature).toHaveLength(64);

    // Verify receipt persisted in PostgreSQL disclosure_receipts table
    const db = await getDb();
    const rows = await db
      .select()
      .from(disclosureReceipts)
      .where(eq(disclosureReceipts.sessionId, sessionId));
    expect(rows.length).toBe(1);
    expect(rows[0]!.receiptSignature).toBe(parsedReceipt.receiptSignature);

    // Verify disclosure receipts list endpoint (owner/admin only)
    const revListRes = await app.inject({
      method: "GET",
      url: `/api/v1/organizations/${orgAId}/compliance/disclosure-receipts`,
      headers: { authorization: `Bearer ${reviewer1Token}` },
    });
    expect(revListRes.statusCode).toBe(403);

    const ownerListRes = await app.inject({
      method: "GET",
      url: `/api/v1/organizations/${orgAId}/compliance/disclosure-receipts`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(ownerListRes.statusCode).toBe(200);
    expect(
      ownerListRes.json().receipts.some((r: { id: string }) => r.id === parsedReceipt.id)
    ).toBe(true);

    // Submit candidate session and inspect Hiring Decision Report (JSON & HTML)
    const subRes = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${sessionId}/submit`,
      headers: { authorization: `Bearer ${body.candidateToken}` },
      payload: {
        finalCode: "export function add(a: number, b: number) { return a + b; }",
        explanation: "Fixed subtraction operator to addition and validated test case.",
      },
    });
    expect(subRes.statusCode).toBe(200);

    const reportRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${sessionId}/report`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(reportRes.statusCode).toBe(200);
    expect(reportRes.json().disclosureReceipt).toBeDefined();
    expect(reportRes.json().disclosureReceipt.id).toBe(parsedReceipt.id);
    expect(reportRes.json().disclosureReceipt.receiptSignature).toBe(
      parsedReceipt.receiptSignature
    );

    const htmlRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${sessionId}/report/export?format=html`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(htmlRes.statusCode).toBe(200);
    expect(htmlRes.body).toContain("EU AI Act Article 50 Transparency");
    expect(htmlRes.body).toContain(parsedReceipt.receiptSignature);
  });

  it("b) extends expires_at accurately for 1.5x accommodation while hiding accommodation status from blind reviewers", async () => {
    const invRes = await app.inject({
      method: "POST",
      url: "/api/v1/invitations",
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        organizationId: orgAId,
        templateId,
        versionId,
        candidateEmail: "cand.accomm@example.com",
        candidateName: "Accommodated Candidate",
        accommodationMultiplier: 1.5,
        accommodationNote: "Screen reader & extra reading time",
      },
    });
    expect(invRes.statusCode).toBe(201);
    expect(invRes.json().accommodationMultiplier).toBe(1.5);
    const invToken = invRes.json().invitationToken as string;

    const verifyRes = await app.inject({
      method: "GET",
      url: `/api/v1/invitations/verify/${invToken}`,
    });
    expect(verifyRes.statusCode).toBe(200);
    expect(verifyRes.json().attemptDurationMinutes).toBe(90); // 60 * 1.5

    const acceptRes = await app.inject({
      method: "POST",
      url: `/api/v1/invitations/accept/${invToken}`,
      payload: { agreedToIntegrityPolicy: true },
    });
    expect(acceptRes.statusCode).toBe(200);
    const sessionId = acceptRes.json().sessionId as string;

    // Owner inspects session & events -> sees effective 90m deadline & factual accommodation_applied metadata
    const ownerSessionRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${sessionId}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(ownerSessionRes.statusCode).toBe(200);
    const ownerSession = ownerSessionRes.json();
    expect(ownerSession.durationMinutes).toBe(90);
    expect(ownerSession.accommodationMultiplier).toBe(1.5);
    expect(ownerSession.accommodationApplied).toBe(true);
    const deltaMs =
      new Date(ownerSession.expiresAt).getTime() - new Date(ownerSession.startedAt).getTime();
    expect(deltaMs).toBeGreaterThanOrEqual(89 * 60 * 1000);
    expect(deltaMs).toBeLessThanOrEqual(91 * 60 * 1000);

    const ownerEventsRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${sessionId}/events`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(ownerEventsRes.statusCode).toBe(200);
    expect(
      ownerEventsRes
        .json()
        .events.some((e: { type: string }) => e.type === "accommodation_applied")
    ).toBe(true);

    // Blind reviewer & interviewer views MUST exclude accommodation status & note
    const revSessionRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${sessionId}`,
      headers: { authorization: `Bearer ${reviewer1Token}` },
    });
    expect(revSessionRes.statusCode).toBe(200);
    expect(revSessionRes.json().accommodationMultiplier).toBeUndefined();
    expect(revSessionRes.json().accommodationApplied).toBeUndefined();

    const revEventsRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${sessionId}/events`,
      headers: { authorization: `Bearer ${reviewer1Token}` },
    });
    expect(revEventsRes.statusCode).toBe(200);
    expect(
      revEventsRes
        .json()
        .events.some((e: { type: string }) => e.type === "accommodation_applied")
    ).toBe(false);

    const revInvRes = await app.inject({
      method: "GET",
      url: `/api/v1/invitations?organizationId=${orgAId}`,
      headers: { authorization: `Bearer ${reviewer1Token}` },
    });
    expect(revInvRes.statusCode).toBe(200);
    for (const inv of revInvRes.json().invitations) {
      expect(inv.accommodationMultiplier).toBeUndefined();
      expect(inv.accommodationNote).toBeUndefined();
    }

    const revReplayRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${sessionId}/replay`,
      headers: { authorization: `Bearer ${reviewer1Token}` },
    });
    expect(revReplayRes.statusCode).toBe(200);
    expect(JSON.stringify(revReplayRes.json())).not.toContain("accommodation_applied");
    expect(JSON.stringify(revReplayRes.json())).not.toContain("Screen reader");
  });

  it("c) retention sweeper hard-deletes only sessions older than org.dataRetentionDays and leaves recent/active untouched", async () => {
    // Configure org retention to 30 days (reviewer blocked, admin allowed)
    const revRetRes = await app.inject({
      method: "PATCH",
      url: `/api/v1/organizations/${orgAId}/retention`,
      headers: { authorization: `Bearer ${reviewer1Token}` },
      payload: { dataRetentionDays: 30 },
    });
    expect(revRetRes.statusCode).toBe(403);

    const adminRetRes = await app.inject({
      method: "PATCH",
      url: `/api/v1/organizations/${orgAId}/retention`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { dataRetentionDays: 30 },
    });
    expect(adminRetRes.statusCode).toBe(200);
    expect(adminRetRes.json().dataRetentionDays).toBe(30);

    // Create 2 sessions: one backdated to 45 days ago (SUBMITTED), one active/recent today
    const createSess = async (email: string) =>
      (
        await app.inject({
          method: "POST",
          url: "/api/v1/sessions",
          headers: { authorization: `Bearer ${ownerToken}` },
          payload: {
            organizationId: orgAId,
            templateId,
            candidateEmail: email,
            candidateName: "Retention Candidate",
          },
        })
      ).json().id as string;

    const expiredOldSessionId = await createSess("expired.old@example.com");
    const activeRecentSessionId = await createSess("active.recent@example.com");

    // Backdate expiredOldSessionId in PostgreSQL & memory (> 30 days)
    const db = await getDb();
    const fortyFiveDaysAgo = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000);
    await db
      .update(assessmentSessions)
      .set({
        status: "SUBMITTED",
        startedAt: fortyFiveDaysAgo,
        expiresAt: fortyFiveDaysAgo,
        submittedAt: fortyFiveDaysAgo,
        createdAt: fortyFiveDaysAgo,
        updatedAt: fortyFiveDaysAgo,
      })
      .where(eq(assessmentSessions.id, expiredOldSessionId));

    const sessionSvc = (app as unknown as { sessionService: any }).sessionService;
    const cachedOld = sessionSvc.getSession(expiredOldSessionId);
    cachedOld.status = "SUBMITTED";
    cachedOld.submittedAt = fortyFiveDaysAgo;
    cachedOld.createdAt = fortyFiveDaysAgo;
    cachedOld.updatedAt = fortyFiveDaysAgo;
    cachedOld.expiresAt = fortyFiveDaysAgo;

    // Run automated DataRetentionProcessor sweep via manual admin endpoint
    const sweepRes = await app.inject({
      method: "POST",
      url: `/api/v1/organizations/${orgAId}/compliance/retention-sweep`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(sweepRes.statusCode).toBe(200);
    expect(sweepRes.json().totalPurged).toBe(1);

    // Verify expired old session is gone from API + DB, while active recent session remains untouched
    const getOldRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${expiredOldSessionId}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(getOldRes.statusCode).toBe(404);

    const getRecentRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${activeRecentSessionId}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(getRecentRes.statusCode).toBe(200);

    // Verify anonymized retention purge log recorded
    const purgeRows = await db
      .select()
      .from(retentionPurgeLogs)
      .where(eq(retentionPurgeLogs.organizationId, orgAId));
    expect(purgeRows.length).toBeGreaterThanOrEqual(1);
    const latestPurge = purgeRows[purgeRows.length - 1]!;
    expect(latestPurge.retentionDays).toBe(30);
    expect(latestPurge.purgedSessionsCount).toBe(1);
  });

  it("d) enforces RBAC on override-audit and computes override delta, multi-reviewer variance & zero-AI fairness parity", async () => {
    // 1. RBAC checks: unauthenticated -> 401; reviewer/interviewer/cross-tenant -> 403
    const unauthRes = await app.inject({
      method: "GET",
      url: `/api/v1/organizations/${orgAId}/compliance/override-audit`,
    });
    expect(unauthRes.statusCode).toBe(401);

    const revRes = await app.inject({
      method: "GET",
      url: `/api/v1/organizations/${orgAId}/compliance/override-audit`,
      headers: { authorization: `Bearer ${reviewer1Token}` },
    });
    expect(revRes.statusCode).toBe(403);

    const intRes = await app.inject({
      method: "GET",
      url: `/api/v1/organizations/${orgAId}/compliance/override-audit`,
      headers: { authorization: `Bearer ${interviewerToken}` },
    });
    expect(intRes.statusCode).toBe(403);

    const crossRes = await app.inject({
      method: "GET",
      url: `/api/v1/organizations/${orgAId}/compliance/override-audit`,
      headers: { authorization: `Bearer ${orgBToken}` },
    });
    expect(crossRes.statusCode).toBe(403);

    // 2. Create 2 evaluated sessions:
    //    Session 1: Zero-AI candidate (0 ai_query events => isNotApplicable on AI dimensions) with 2 reviewers showing variance
    //    Session 2: AI-assisted candidate (1 ai_query event) with 1 reviewer
    const makeCandidateSession = async (email: string, withAiQuery: boolean) => {
      const invRes = await app.inject({
        method: "POST",
        url: "/api/v1/invitations",
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: {
          organizationId: orgAId,
          templateId,
          versionId,
          candidateEmail: email,
          candidateName: withAiQuery ? "AI User" : "Zero AI User",
        },
      });
      const invToken = invRes.json().invitationToken as string;
      const acc = await app.inject({
        method: "POST",
        url: `/api/v1/invitations/accept/${invToken}`,
        payload: { agreedToIntegrityPolicy: true },
      });
      const { sessionId, candidateToken } = acc.json();

      const events = [
        {
          sequenceNumber: 1,
          type: "code_snapshot",
          payload: { code: "export function add(a: number, b: number) { return a + b; }" },
        },
      ];
      if (withAiQuery) {
        events.push({
          sequenceNumber: 2,
          type: "ai_query",
          payload: { question: "Why does add(2,3) return -1? What is the root cause?" } as any,
        });
      }
      await app.inject({
        method: "POST",
        url: `/api/v1/sessions/${sessionId}/events`,
        headers: { authorization: `Bearer ${candidateToken}` },
        payload: { events },
      });
      await app.inject({
        method: "POST",
        url: `/api/v1/sessions/${sessionId}/submit`,
        headers: { authorization: `Bearer ${candidateToken}` },
        payload: {
          finalCode: "export function add(a: number, b: number) { return a + b; }",
          explanation: "Replaced subtraction with addition cleanly.",
        },
      });
      return sessionId as string;
    };

    const zeroAiSessionId = await makeCandidateSession("zero.ai@example.com", false);
    const aiAssistedSessionId = await makeCandidateSession("ai.assisted@example.com", true);

    const buildScores = (rating: 1 | 2 | 3 | 4) =>
      [
        { dimensionId: "code-comprehension", name: "Code Comprehension", rating, rationale: "Solid localization of defect." },
        { dimensionId: "problem-framing", name: "Problem Framing", rating, rationale: "Clear problem analysis provided." },
        { dimensionId: "ai-collaboration", name: "AI Collaboration", rating, rationale: "Evaluated per policy boundary." },
        { dimensionId: "critical-evaluation", name: "Critical Evaluation", rating, rationale: "Reviewed edge cases well." },
        { dimensionId: "debugging-implementation", name: "Debugging", rating, rationale: "Clean minimal implementation fix." },
        { dimensionId: "testing-verification", name: "Testing", rating, rationale: "Assertions verified locally." },
        { dimensionId: "explanation-judgment", name: "Explanation", rating, rationale: "Concise technical tradeoff rationale." },
      ] as const;

    // Reviewers submit divergent evaluations on zeroAiSessionId (rating 4 vs rating 2 => spread 2 => calibration variance!)
    const eval1 = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${zeroAiSessionId}/evaluations`,
      headers: { authorization: `Bearer ${reviewer1Token}` },
      payload: {
        scores: buildScores(4), // 100 pts
        recommendation: "strong_hire",
        summaryRationale: "Candidate solved independently with clean invariant checks.",
      },
    });
    expect(eval1.statusCode).toBe(201);

    const eval2 = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${zeroAiSessionId}/evaluations`,
      headers: { authorization: `Bearer ${reviewer2Token}` },
      payload: {
        scores: buildScores(2), // 50 pts
        recommendation: "no_hire",
        summaryRationale: "Concerned about missing extra boundary test coverage.",
      },
    });
    expect(eval2.statusCode).toBe(201);

    // Single reviewer on AI-assisted session (rating 3 => 75 pts)
    const eval3 = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${aiAssistedSessionId}/evaluations`,
      headers: { authorization: `Bearer ${reviewer1Token}` },
      payload: {
        scores: buildScores(3), // 75 pts
        recommendation: "hire",
        summaryRationale: "Effective targeted AI usage and clean implementation.",
      },
    });
    expect(eval3.statusCode).toBe(201);

    // Query override audit report as Admin
    const auditRes = await app.inject({
      method: "GET",
      url: `/api/v1/organizations/${orgAId}/compliance/override-audit`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(auditRes.statusCode).toBe(200);
    const report = OverrideAuditReportSchema.parse(auditRes.json());

    expect(report.organizationId).toBe(orgAId);
    expect(report.dataRetentionDays).toBe(30);
    expect(report.summary.totalEvaluatedSessions).toBe(2);
    expect(report.summary.disclosureReceiptsCount).toBeGreaterThanOrEqual(2);
    expect(report.summary.recentPurgeLogs.length).toBeGreaterThanOrEqual(1);

    const tmplMetrics = report.templates.find((t) => t.templateId === templateId)!;
    expect(tmplMetrics).toBeDefined();
    expect(tmplMetrics.evaluatedSessionsCount).toBe(2);
    expect(tmplMetrics.multiReviewerSessionsCount).toBe(1);
    expect(tmplMetrics.calibrationVarianceSessionsCount).toBe(1);
    expect(tmplMetrics.calibrationVarianceRatePct).toBe(100);
    expect(tmplMetrics.zeroAiCandidatesCount).toBe(1);
    expect(tmplMetrics.zeroAiMeanScore).toBe(75); // (100 + 50) / 2
    expect(tmplMetrics.aiAssistedCandidatesCount).toBe(1);
    expect(tmplMetrics.aiAssistedMeanScore).toBe(75);
    expect(tmplMetrics.fairnessParityDelta).toBe(0);
    expect(tmplMetrics.humanOverrideRatePct).toBeGreaterThan(0);

    // Verify 1-click JSON & HTML compliance exports work cleanly
    const jsonExportRes = await app.inject({
      method: "GET",
      url: `/api/v1/organizations/${orgAId}/compliance/override-audit/export?format=json`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(jsonExportRes.statusCode).toBe(200);
    expect(jsonExportRes.headers["content-type"]).toContain("application/json");

    const htmlExportRes = await app.inject({
      method: "GET",
      url: `/api/v1/organizations/${orgAId}/compliance/override-audit/export?format=html`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(htmlExportRes.statusCode).toBe(200);
    expect(htmlExportRes.headers["content-type"]).toContain("text/html");
    expect(htmlExportRes.body).toContain("EU AI Act Article 50 &amp; GDPR Compliance Audit Report");
    expect(htmlExportRes.body).toContain("Compliance Auditable Service Bug");
  });

  it("e) GDPR erasure DELETE /sessions/:id/data redacts candidate invitation PII and deletes disclosure receipts", async () => {
    const invRes = await app.inject({
      method: "POST",
      url: "/api/v1/invitations",
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        organizationId: orgAId,
        templateId,
        versionId,
        candidateEmail: "gdpr.erase.me@example.com",
        candidateName: "Erase Me Please",
        accommodationMultiplier: 1.5,
        accommodationNote: "Medical accommodation note PII",
      },
    });
    expect(invRes.statusCode).toBe(201);
    const inv = invRes.json();

    const accRes = await app.inject({
      method: "POST",
      url: `/api/v1/invitations/accept/${inv.invitationToken}`,
      payload: { agreedToIntegrityPolicy: true },
    });
    expect(accRes.statusCode).toBe(200);
    const { sessionId } = accRes.json();

    const delRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/sessions/${sessionId}/data`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(delRes.statusCode).toBe(200);
    const delBody = delRes.json();
    expect(delBody.recordsDeleted.session).toBe(true);
    expect(delBody.recordsDeleted.candidateInvitationsRedacted).toBe(true);
    expect(delBody.recordsDeleted.disclosureReceiptsDeleted).toBe(true);

    const db = await getDb();
    const invRows = await db
      .select()
      .from(candidateInvitations)
      .where(eq(candidateInvitations.id, inv.id));
    expect(invRows).toHaveLength(1);
    expect(invRows[0]!.candidateEmail).not.toContain("gdpr.erase.me");
    expect(invRows[0]!.candidateName).toBe("[REDACTED]");
    expect(invRows[0]!.accommodationNote).toBeNull();
    expect(invRows[0]!.invitationToken).not.toBe(inv.invitationToken);
    expect(invRows[0]!.invitationToken).toMatch(/^redacted_/);

    // API invitation listing & token verification must ALSO reflect redacted state immediately
    const listAfterRes = await app.inject({
      method: "GET",
      url: `/api/v1/invitations?organizationId=${orgAId}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(listAfterRes.statusCode).toBe(200);
    const apiInv = (listAfterRes.json().invitations as Array<{
      id: string;
      candidateEmail: string;
      candidateName: string;
      invitationToken: string;
      accommodationNote?: string;
    }>).find((item) => item.id === inv.id);
    expect(apiInv).toBeDefined();
    expect(apiInv!.candidateEmail).not.toContain("gdpr.erase.me");
    expect(apiInv!.candidateName).toBe("[REDACTED]");
    expect(apiInv!.invitationToken).not.toBe(inv.invitationToken);
    expect(apiInv!.accommodationNote).toBeUndefined();

    const verifyOldTokenRes = await app.inject({
      method: "GET",
      url: `/api/v1/invitations/verify/${inv.invitationToken}`,
    });
    expect(verifyOldTokenRes.statusCode).toBe(404);

    const receipts = await db
      .select()
      .from(disclosureReceipts)
      .where(eq(disclosureReceipts.sessionId, sessionId));
    expect(receipts).toHaveLength(0);
  });
});
