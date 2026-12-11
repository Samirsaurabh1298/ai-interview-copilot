import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { buildApp } from "../app.js";
import type { FastifyInstance } from "fastify";
import type { AppConfig } from "../config.js";
import { getSeededAcmeAuth, ensurePublishedVersionId } from "../test-helpers/auth-helper.js";

const testConfig: AppConfig = {
  PORT: 4003,
  HOST: "127.0.0.1",
  NODE_ENV: "test",
  DEFAULT_AI_PROVIDER: "mock",
  JWT_SECRET: "test-secret-key-32-chars-minimum-safe-12345",
};

describe("Assessment Session Lifecycle & Expiration Routes (Task 11)", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = await buildApp(testConfig);
    await app.ready();
  });

  afterEach(async () => {
    await app?.close();
  });

  it("creates an assessment session with server-calculated expiration time", async () => {
    const { orgId, token } = await getSeededAcmeAuth(app);

    const tmplRes = await app.inject({
      method: "GET",
      url: `/api/v1/templates?organizationId=${orgId}`,
      headers: { authorization: `Bearer ${token}` },
    });
    const { templates } = JSON.parse(tmplRes.body);
    const templateId = templates[0].id;

    const sessionRes = await app.inject({
      method: "POST",
      url: "/api/v1/sessions",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        organizationId: orgId,
        templateId,
        candidateName: "Jordan Lee",
        candidateEmail: "jordan.lee@example.com",
        durationMinutes: 45,
      },
    });

    expect(sessionRes.statusCode).toBe(201);
    const session = JSON.parse(sessionRes.body);
    expect(session.id).toMatch(/^sess_/);
    expect(["ACTIVE", "in_progress"]).toContain(session.status);
    expect(session.durationMinutes).toBe(45);
    expect(session.workspaceSnapshot.currentCode).toBeDefined();

    // Verify expiration is ~45 minutes in the future
    const startMs = new Date(session.startedAt).getTime();
    const expireMs = new Date(session.expiresAt).getTime();
    const diffMinutes = Math.round((expireMs - startMs) / (60 * 1000));
    expect(diffMinutes).toBe(45);
  });

  it("provides live heartbeat telemetry with remaining seconds and budget warnings", async () => {
    const { orgId, token } = await getSeededAcmeAuth(app);

    const tmplRes = await app.inject({
      method: "GET",
      url: `/api/v1/templates?organizationId=${orgId}`,
      headers: { authorization: `Bearer ${token}` },
    });
    const { templates } = JSON.parse(tmplRes.body);
    const templateId = templates[0].id;

    const sessionRes = await app.inject({
      method: "POST",
      url: "/api/v1/sessions",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        organizationId: orgId,
        templateId,
        candidateName: "Taylor Swift",
        candidateEmail: "taylor@example.com",
        durationMinutes: 60,
      },
    });
    const session = JSON.parse(sessionRes.body);

    const hbRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${session.id}/heartbeat`,
      headers: { authorization: `Bearer ${token}` },
    });

    expect(hbRes.statusCode).toBe(200);
    const hb = JSON.parse(hbRes.body);
    expect(hb.sessionId).toBe(session.id);
    expect(["ACTIVE", "in_progress"]).toContain(hb.status);
    expect(hb.remainingSeconds).toBeGreaterThan(3500);
    expect(hb.remainingSeconds).toBeLessThanOrEqual(3600);
    expect(hb.isExpired).toBe(false);
    expect(hb.inGracePeriod).toBe(false);
    expect(hb.budgetWarning).toBe(false);
  });

  it("persists workspace autosaves and captures test results", async () => {
    const { orgId, token } = await getSeededAcmeAuth(app);

    const tmplRes = await app.inject({
      method: "GET",
      url: `/api/v1/templates?organizationId=${orgId}`,
      headers: { authorization: `Bearer ${token}` },
    });
    const { templates } = JSON.parse(tmplRes.body);
    const templateId = templates[0].id;

    const sessionRes = await app.inject({
      method: "POST",
      url: "/api/v1/sessions",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        organizationId: orgId,
        templateId,
        candidateName: "Dev Candidate",
        candidateEmail: "dev@example.com",
      },
    });
    const session = JSON.parse(sessionRes.body);

    const newCode = `export function filterAndSortTickets() { return []; }`;
    const patchRes = await app.inject({
      method: "PATCH",
      url: `/api/v1/sessions/${session.id}/workspace`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        code: newCode,
        baseRevision: 0,
        clientMutationId: "mut_test_1",
        testResults: [
          { name: "test 1", passed: true, durationMs: 12 },
          { name: "test 2", passed: false, durationMs: 15, error: "AssertionFailed" },
        ],
      },
    });

    expect(patchRes.statusCode).toBe(200);

    // Fetch session to verify persisted code
    const getRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${session.id}`,
      headers: { authorization: `Bearer ${token}` },
    });
    const updatedSession = JSON.parse(getRes.body);
    expect(updatedSession.workspaceSnapshot.currentCode).toBe(newCode);
    expect(updatedSession.workspaceSnapshot.lastTestPassedCount).toBe(1);
    expect(updatedSession.workspaceSnapshot.lastTestTotalCount).toBe(2);
  });

  it("submits candidate solution and marks session as submitted", async () => {
    const { orgId, token } = await getSeededAcmeAuth(app);

    const tmplRes = await app.inject({
      method: "GET",
      url: `/api/v1/templates?organizationId=${orgId}`,
      headers: { authorization: `Bearer ${token}` },
    });
    const { templates } = JSON.parse(tmplRes.body);
    const templateId = templates[0].id;

    const sessionRes = await app.inject({
      method: "POST",
      url: "/api/v1/sessions",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        organizationId: orgId,
        templateId,
        candidateName: "Morgan Chen",
        candidateEmail: "morgan@example.com",
      },
    });
    const session = JSON.parse(sessionRes.body);

    const submitRes = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${session.id}/submit`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        finalCode: "export const finalImplementation = true;",
        explanation: "Refactored ticket priority sorting with strict immutability checks.",
      },
    });

    expect(submitRes.statusCode).toBe(200);
    const result = JSON.parse(submitRes.body);
    expect(result.status).toBe("submitted");
    expect(result.submittedAt).toBeDefined();

    // Verify subsequent modifications are blocked
    const blockedPatch = await app.inject({
      method: "PATCH",
      url: `/api/v1/sessions/${session.id}/workspace`,
      headers: { authorization: `Bearer ${token}` },
      payload: { code: "trying to modify after submit", baseRevision: 0, clientMutationId: "mut_post_submit" },
    });
    expect(blockedPatch.statusCode).toBe(409);
  });

  it("enforces emergency termination by interviewer", async () => {
    const { orgId, token } = await getSeededAcmeAuth(app);

    const tmplRes = await app.inject({
      method: "GET",
      url: `/api/v1/templates?organizationId=${orgId}`,
      headers: { authorization: `Bearer ${token}` },
    });
    const { templates } = JSON.parse(tmplRes.body);
    const templateId = templates[0].id;

    const sessionRes = await app.inject({
      method: "POST",
      url: "/api/v1/sessions",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        organizationId: orgId,
        templateId,
        candidateName: "Incident Candidate",
        candidateEmail: "incident@example.com",
      },
    });
    const session = JSON.parse(sessionRes.body);

    const termRes = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${session.id}/terminate`,
      headers: { authorization: `Bearer ${token}` },
      payload: { reason: "Security violation detected in code execution" },
    });

    expect(termRes.statusCode).toBe(200);
    const terminated = JSON.parse(termRes.body);
    expect(["TERMINATED", "terminated"]).toContain(terminated.status);
    expect(terminated.terminationReason).toBe("Security violation detected in code execution");
  });

  it("R-6: requires versionId on POST /api/v1/sessions when APP_ENV=pilot (returns 400 VERSION_REQUIRED)", async () => {
    const { orgId, token } = await getSeededAcmeAuth(app);

    const tmplRes = await app.inject({
      method: "GET",
      url: `/api/v1/templates?organizationId=${orgId}`,
      headers: { authorization: `Bearer ${token}` },
    });
    const templateId = JSON.parse(tmplRes.body).templates[0].id as string;

    const prevAppEnv = process.env.APP_ENV;
    process.env.APP_ENV = "pilot";
    try {
      const noVersionRes = await app.inject({
        method: "POST",
        url: "/api/v1/sessions",
        headers: { authorization: `Bearer ${token}` },
        payload: {
          organizationId: orgId,
          templateId,
          candidateName: "Pilot Candidate",
          candidateEmail: "pilot-cand@example.com",
        },
      });
      expect(noVersionRes.statusCode).toBe(400);
      expect(JSON.parse(noVersionRes.body).error).toBe("VERSION_REQUIRED");

      const versionId = await ensurePublishedVersionId(app, orgId, templateId, token);
      const withVersionRes = await app.inject({
        method: "POST",
        url: "/api/v1/sessions",
        headers: { authorization: `Bearer ${token}` },
        payload: {
          organizationId: orgId,
          templateId,
          versionId,
          candidateName: "Pilot Candidate",
          candidateEmail: "pilot-cand@example.com",
        },
      });
      expect(withVersionRes.statusCode).toBe(201);
    } finally {
      if (prevAppEnv === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = prevAppEnv;
    }
  });
});

