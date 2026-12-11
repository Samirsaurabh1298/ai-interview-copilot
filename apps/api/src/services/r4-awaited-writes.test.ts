import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, afterAll, vi } from "vitest";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { closeDatabase } from "../db/connection.js";
import { OrganizationRepository } from "../repositories/organization.repo.js";
import { VersioningRepository } from "../repositories/versioning.repo.js";
import { SessionEventsRepository } from "../repositories/session-events.repo.js";
import { CalibrationRepository } from "../repositories/calibration.repo.js";
import { TemplateRepository } from "../repositories/template.repo.js";
import { WebhookRepository } from "../repositories/webhook.repo.js";
import { createAuthedTestOrg, ensurePublishedVersionId } from "../test-helpers/auth-helper.js";

describe("Loop 15.1.1 R-4: Awaited DB Writes & Error Propagation", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "r4-pglite-"));
  const pgliteUrl = `pglite://${tempDir}`;

  afterAll(async () => {
    await closeDatabase();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("propagates OrganizationService repo failures (create, addMember, updateMemberRole, removeMember) as HTTP 5xx", async () => {
    const config = loadConfig();
    config.NODE_ENV = "test";
    config.DEFAULT_AI_PROVIDER = "mock";
    config.DATABASE_URL = pgliteUrl;

    const app = await buildApp(config);
    await app.ready();

    try {
      const { organization, token } = await createAuthedTestOrg(app, {
        name: "R4 Org Failure Corp",
      });
      const orgId = organization.id;

      // 1. Fail org create -> POST /organizations >= 500
      const createSpy = vi
        .spyOn(OrganizationRepository.prototype, "create")
        .mockRejectedValueOnce(new Error("Simulated DB failure on org create"));
      const badOrgRes = await app.inject({
        method: "POST",
        url: "/api/v1/organizations",
        headers: {
          authorization: `Bearer ${token}`,
          "x-admin-provisioning-secret": (app as any).provisioningSecret,
        },
        payload: {
          name: "Should Fail Org",
          ownerEmail: "owner@fail-org.test",
          ownerName: "Owner Fail",
          plan: "pilot",
        },
      });
      expect(badOrgRes.statusCode).toBeGreaterThanOrEqual(500);
      createSpy.mockRestore();

      // 2. Fail addMember -> POST /members >= 500
      const addSpy = vi
        .spyOn(OrganizationRepository.prototype, "addMember")
        .mockRejectedValueOnce(new Error("Simulated DB failure on addMember"));
      const badInviteRes = await app.inject({
        method: "POST",
        url: `/api/v1/organizations/${orgId}/members`,
        headers: { authorization: `Bearer ${token}` },
        payload: {
          name: "Broken Reviewer",
          email: "broken-reviewer@r4.test",
          role: "reviewer",
        },
      });
      expect(badInviteRes.statusCode).toBeGreaterThanOrEqual(500);
      addSpy.mockRestore();

      // Invite cleanly so we have a memberId to test role update & removal
      const goodInviteRes = await app.inject({
        method: "POST",
        url: `/api/v1/organizations/${orgId}/members`,
        headers: { authorization: `Bearer ${token}` },
        payload: {
          name: "Valid Reviewer",
          email: "valid-reviewer@r4.test",
          role: "reviewer",
        },
      });
      expect(goodInviteRes.statusCode).toBe(201);
      const memberId = goodInviteRes.json().id as string;

      // 3. Fail updateMemberRole -> PATCH /members/:memberId >= 500
      const roleSpy = vi
        .spyOn(OrganizationRepository.prototype, "updateMemberRole")
        .mockRejectedValueOnce(new Error("Simulated DB failure on updateMemberRole"));
      const badRoleRes = await app.inject({
        method: "PATCH",
        url: `/api/v1/organizations/${orgId}/members/${memberId}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { role: "interviewer" },
      });
      expect(badRoleRes.statusCode).toBeGreaterThanOrEqual(500);
      roleSpy.mockRestore();

      // 4. Fail removeMember -> DELETE /members/:memberId >= 500
      const removeSpy = vi
        .spyOn(OrganizationRepository.prototype, "removeMember")
        .mockRejectedValueOnce(new Error("Simulated DB failure on removeMember"));
      const badRemoveRes = await app.inject({
        method: "DELETE",
        url: `/api/v1/organizations/${orgId}/members/${memberId}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(badRemoveRes.statusCode).toBeGreaterThanOrEqual(500);
      removeSpy.mockRestore();
    } finally {
      await app.close();
      await closeDatabase();
    }
  });

  it("propagates Versioning, SessionEvents, Calibration (create+update), Template, and Webhook DB write failures as HTTP 5xx", async () => {
    const config = loadConfig();
    config.NODE_ENV = "test";
    config.DEFAULT_AI_PROVIDER = "mock";
    config.DATABASE_URL = pgliteUrl;

    const app = await buildApp(config);
    await app.ready();

    try {
      const { organization, token: memberToken } = await createAuthedTestOrg(app, {
        name: "R4 All Writes Corp",
      });
      const orgId = organization.id;

      // Template create DB failure -> 5xx
      const tmplCreateSpy = vi
        .spyOn(TemplateRepository.prototype, "create")
        .mockRejectedValueOnce(new Error("Simulated DB failure on template create"));
      const badTmplRes = await app.inject({
        method: "POST",
        url: "/api/v1/templates",
        headers: { authorization: `Bearer ${memberToken}` },
        payload: {
          organizationId: orgId,
          title: "Fail Template",
          description: "Should fail 500",
          targetRole: "Backend Engineer",
          difficulty: "mid",
          language: "typescript",
        },
      });
      expect(badTmplRes.statusCode).toBeGreaterThanOrEqual(500);
      tmplCreateSpy.mockRestore();

      // Create template cleanly
      const goodTmplRes = await app.inject({
        method: "POST",
        url: "/api/v1/templates",
        headers: { authorization: `Bearer ${memberToken}` },
        payload: {
          organizationId: orgId,
          title: "Good Template",
          description: "Version lock target",
          targetRole: "Backend Engineer",
          difficulty: "mid",
          language: "typescript",
        },
      });
      expect(goodTmplRes.statusCode).toBe(201);
      const templateId = goodTmplRes.json().id as string;

      // Versioning publishVersion DB failure -> 5xx
      const verSpy = vi
        .spyOn(VersioningRepository.prototype, "create")
        .mockRejectedValueOnce(new Error("Simulated DB failure on version create"));
      const badVerRes = await app.inject({
        method: "POST",
        url: `/api/v1/templates/${templateId}/versions`,
        headers: { authorization: `Bearer ${memberToken}` },
        payload: { versionType: "major", changelogNotes: "v1.0 release" },
      });
      expect(badVerRes.statusCode).toBeGreaterThanOrEqual(500);
      verSpy.mockRestore();

      // Webhook create DB failure -> 5xx
      const whSpy = vi
        .spyOn(WebhookRepository.prototype, "create")
        .mockRejectedValueOnce(new Error("Simulated DB failure on webhook create"));
      const badWhRes = await app.inject({
        method: "POST",
        url: "/api/v1/webhooks/subscriptions",
        headers: { authorization: `Bearer ${memberToken}` },
        payload: {
          organizationId: orgId,
          targetUrl: "https://example.com/hook",
          eventTypes: ["session.submitted"],
        },
      });
      expect(badWhRes.statusCode).toBeGreaterThanOrEqual(500);
      whSpy.mockRestore();

      // Publish version & create + accept invitation for session-events & calibration checks
      const versionId = await ensurePublishedVersionId(app, orgId, templateId, memberToken);
      const invRes = await app.inject({
        method: "POST",
        url: "/api/v1/invitations",
        headers: { authorization: `Bearer ${memberToken}` },
        payload: {
          organizationId: orgId,
          templateId,
          versionId,
          candidateName: "R4 Candidate",
          candidateEmail: "cand@r4.test",
          expiresInDays: 7,
        },
      });
      expect(invRes.statusCode).toBe(201);
      const acceptRes = await app.inject({
        method: "POST",
        url: `/api/v1/invitations/accept/${invRes.json().invitationToken}`,
        payload: { agreedToIntegrityPolicy: true },
      });
      expect(acceptRes.statusCode).toBe(200);
      const { sessionId, candidateToken } = acceptRes.json();

      // SessionEvents insertBatch DB failure -> 5xx
      const evtSpy = vi
        .spyOn(SessionEventsRepository.prototype, "insertBatch")
        .mockRejectedValueOnce(new Error("Simulated DB failure on event insertBatch"));
      const badEvtRes = await app.inject({
        method: "POST",
        url: `/api/v1/sessions/${sessionId}/events`,
        headers: { authorization: `Bearer ${candidateToken}` },
        payload: {
          events: [{ sequenceNumber: 99, type: "code_snapshot", payload: { codeLength: 10 } }],
        },
      });
      expect(badEvtRes.statusCode).toBeGreaterThanOrEqual(500);
      evtSpy.mockRestore();

      // Submit session cleanly so evaluations can be posted
      const subRes = await app.inject({
        method: "POST",
        url: `/api/v1/sessions/${sessionId}/submit`,
        headers: { authorization: `Bearer ${candidateToken}` },
        payload: { finalCode: "export const x = 1;" },
      });
      expect(subRes.statusCode).toBe(200);

      const evalPayload = {
        scores: [
          { dimensionId: "code-comprehension", name: "Code Comprehension", rating: 4, rationale: "Clean architectural localization." },
          { dimensionId: "problem-framing", name: "Problem Framing", rating: 4, rationale: "Clearly framed requirements." },
          { dimensionId: "ai-collaboration", name: "AI Collaboration", rating: 4, rationale: "Effective structured prompting." },
          { dimensionId: "critical-evaluation", name: "Critical Evaluation", rating: 4, rationale: "Critical diff review." },
          { dimensionId: "debugging-implementation", name: "Debugging", rating: 4, rationale: "Zero regressions introduced." },
          { dimensionId: "testing-verification", name: "Testing", rating: 4, rationale: "Verified edge cases." },
          { dimensionId: "explanation-judgment", name: "Explanation", rating: 4, rationale: "Clear engineering rationale." },
        ],
        recommendation: "hire",
        summaryRationale: "Solid reasoning and clean fix across repository files.",
      };

      // Calibration create DB failure -> 5xx
      const calCreateSpy = vi
        .spyOn(CalibrationRepository.prototype, "create")
        .mockRejectedValueOnce(new Error("Simulated DB failure on eval create"));
      const badEvalRes = await app.inject({
        method: "POST",
        url: `/api/v1/sessions/${sessionId}/evaluations`,
        headers: { authorization: `Bearer ${memberToken}` },
        payload: evalPayload,
      });
      expect(badEvalRes.statusCode).toBeGreaterThanOrEqual(500);
      calCreateSpy.mockRestore();

      // Calibration create succeeds -> resubmit triggers CalibrationRepository.update -> fail -> 5xx
      const goodEvalRes = await app.inject({
        method: "POST",
        url: `/api/v1/sessions/${sessionId}/evaluations`,
        headers: { authorization: `Bearer ${memberToken}` },
        payload: evalPayload,
      });
      expect(goodEvalRes.statusCode).toBe(201);

      const calUpdateSpy = vi
        .spyOn(CalibrationRepository.prototype, "update")
        .mockRejectedValueOnce(new Error("Simulated DB failure on eval update"));
      const badUpdateEvalRes = await app.inject({
        method: "POST",
        url: `/api/v1/sessions/${sessionId}/evaluations`,
        headers: { authorization: `Bearer ${memberToken}` },
        payload: {
          ...evalPayload,
          summaryRationale: "Updated rationale before draft",
        },
      });
      expect(badUpdateEvalRes.statusCode).toBeGreaterThanOrEqual(500);
      calUpdateSpy.mockRestore();

      // Pre-draft evaluation update succeeds & persists across reload
      const goodUpdateRes = await app.inject({
        method: "POST",
        url: `/api/v1/sessions/${sessionId}/evaluations`,
        headers: { authorization: `Bearer ${memberToken}` },
        payload: {
          ...evalPayload,
          summaryRationale: "Updated rationale persisted",
        },
      });
      expect(goodUpdateRes.statusCode).toBe(201);

      const persistedRows = await new CalibrationRepository().listBySession(sessionId);
      expect(persistedRows[0]?.summaryRationale).toBe("Updated rationale persisted");
    } finally {
      await app.close();
      await closeDatabase();
    }
  });
});
