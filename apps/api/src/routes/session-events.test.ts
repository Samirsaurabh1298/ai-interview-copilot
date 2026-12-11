import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { buildApp } from "../app.js";
import type { FastifyInstance } from "fastify";
import type { AppConfig } from "../config.js";
import {
  ensurePublishedVersionId,
  getSeededAcmeAuth,
  issueInvitedCandidateSession,
} from "../test-helpers/auth-helper.js";

const testConfig: AppConfig = {
  PORT: 4006,
  HOST: "127.0.0.1",
  NODE_ENV: "test",
  DEFAULT_AI_PROVIDER: "mock",
  JWT_SECRET: "test-secret-key-minimum-32-characters-long-12345",
};

describe("Session Event & Evidence Collection Routes (Task 13)", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = await buildApp(testConfig);
    await app.ready();
  });

  afterEach(async () => {
    await app?.close();
  });

  async function createTestSession() {
    const { orgId, token: interviewerToken } = await getSeededAcmeAuth(app, "priya@acme.corp");
    const { token: ownerToken } = await getSeededAcmeAuth(app, "lead@acme.corp");

    const tmplRes = await app.inject({
      method: "GET",
      url: `/api/v1/templates?organizationId=${orgId}`,
      headers: { authorization: `Bearer ${interviewerToken}` },
    });
    const { templates } = JSON.parse(tmplRes.body);
    const templateId = templates[0]?.id;
    expect(templateId).toBeDefined();
    const versionId = await ensurePublishedVersionId(app, orgId, templateId, ownerToken);

    // 2. Provision candidate session via invitation acceptance
    const invited = await issueInvitedCandidateSession(app, orgId, templateId, interviewerToken, {
      candidateName: "Alex Mercer",
      candidateEmail: "alex@example.com",
      versionId,
    });
    const sessGetRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${invited.sessionId}`,
      headers: { authorization: `Bearer ${interviewerToken}` },
    });
    const session = JSON.parse(sessGetRes.body);
    const candidateToken = invited.candidateToken;

    // 4. Issue reviewer auth token
    const { token: reviewerToken } = await getSeededAcmeAuth(app, "marcus@acme.corp");

    return { orgId, templateId, versionId, session, candidateToken, reviewerToken, interviewerToken };
  }

  it("ingests an append-only batch of candidate telemetry events with monotonic sequence numbers", async () => {
    const { session, candidateToken } = await createTestSession();

    const res = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${session.id}/events`,
      headers: { Authorization: `Bearer ${candidateToken}` },
      payload: {
        events: [
          {
            sequenceNumber: 1,
            type: "session_started",
            payload: { clientVersion: "1.0.0", platform: "win32" },
          },
          {
            sequenceNumber: 2,
            type: "code_snapshot",
            payload: { codeLength: 450, lines: 25 },
          },
          {
            sequenceNumber: 3,
            type: "test_run",
            payload: { passedCount: 4, totalCount: 5, durationMs: 120 },
          },
          {
            sequenceNumber: 4,
            type: "ai_patch_decision",
            payload: { decision: "accepted", diffLength: 85 },
          },
        ],
      },
    });

    expect(res.statusCode).toBe(201);
    const body = JSON.parse(res.body);
    expect(body.acceptedCount).toBe(4);
    expect(body.latestSequenceNumber).toBe(4);
  });

  it("idempotently handles duplicate sequence numbers without corrupting the audit log", async () => {
    const { session, candidateToken } = await createTestSession();

    // First ingestion
    await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${session.id}/events`,
      headers: { Authorization: `Bearer ${candidateToken}` },
      payload: {
        events: [
          { sequenceNumber: 1, type: "session_started", payload: {} },
          { sequenceNumber: 2, type: "code_snapshot", payload: {} },
        ],
      },
    });

    // Re-send seq 2 and new seq 3 (e.g. after network retry)
    const retryRes = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${session.id}/events`,
      headers: { Authorization: `Bearer ${candidateToken}` },
      payload: {
        events: [
          { sequenceNumber: 2, type: "code_snapshot", payload: {} }, // duplicate
          { sequenceNumber: 3, type: "window_blur", payload: { blurDurationMs: 4000 } },
        ],
      },
    });

    expect(retryRes.statusCode).toBe(201);
    const body = JSON.parse(retryRes.body);
    expect(body.acceptedCount).toBe(1); // Only seq 3 accepted
    expect(body.latestSequenceNumber).toBe(3);
  });

  it("allows reviewer to retrieve chronological audit trail of all session events", async () => {
    const { session, candidateToken, reviewerToken } = await createTestSession();

    // Candidate posts events
    await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${session.id}/events`,
      headers: { Authorization: `Bearer ${candidateToken}` },
      payload: {
        events: [
          { sequenceNumber: 1, type: "session_started", payload: {} },
          { sequenceNumber: 2, type: "ai_query", payload: { question: "Help with priority sort" } },
          { sequenceNumber: 3, type: "test_run", payload: { passedCount: 5, totalCount: 5 } },
        ],
      },
    });

    // Reviewer queries audit log
    const getRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${session.id}/events`,
      headers: { Authorization: `Bearer ${reviewerToken}` },
    });

    expect(getRes.statusCode).toBe(200);
    const auditLog = JSON.parse(getRes.body);
    expect(auditLog.sessionId).toBe(session.id);
    expect(auditLog.total).toBe(3);
    expect(auditLog.events[0]?.type).toBe("session_started");
    expect(auditLog.events[1]?.type).toBe("ai_query");
    expect(auditLog.events[2]?.type).toBe("test_run");
  });

  it("prohibits candidate from posting events to another candidate's session (anti-IDOR)", async () => {
    const { orgId, templateId, versionId, session: victimSession, interviewerToken } = await createTestSession();

    // Create a second session (attacker) via invitation flow
    const attackerInvited = await issueInvitedCandidateSession(
      app,
      orgId,
      templateId,
      interviewerToken,
      {
        candidateName: "Attacker Candidate",
        candidateEmail: "attacker@example.com",
        versionId,
      }
    );
    const attackerToken = attackerInvited.candidateToken;

    // Attacker attempts to post events to victimSession.id
    const attackRes = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${victimSession.id}/events`,
      headers: { Authorization: `Bearer ${attackerToken}` },
      payload: {
        events: [{ sequenceNumber: 1, type: "session_started", payload: {} }],
      },
    });

    expect(attackRes.statusCode).toBe(403);
    const err = JSON.parse(attackRes.body);
    expect(err.error).toBe("FORBIDDEN");
  });

  it("returns 404 when posting events to non-existent session", async () => {
    const { interviewerToken } = await createTestSession();
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/sessions/sess_non_existent_12345/events",
      headers: { Authorization: `Bearer ${interviewerToken}` },
      payload: {
        events: [{ sequenceNumber: 1, type: "session_started", payload: {} }],
      },
    });

    expect(res.statusCode).toBe(404);
  });
});
