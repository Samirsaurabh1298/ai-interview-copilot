import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { sql } from "drizzle-orm";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { getDb, verifyProductionSchema } from "../db/connection.js";
import { runnerExecutionJobs } from "../db/schema.js";
import { RunnerExecutionCoordinator } from "../services/runner-coordinator.js";
import { getProvisioningHeaders } from "../test-helpers/auth-helper.js";

describe("LOOP 12.0.3: Security, IDOR, Revocation & DB Audit Hardening", () => {
  let app: FastifyInstance;
  let orgId: string;
  let adminToken: string;
  let candidateToken: string;
  let sessionId: string;

  beforeAll(async () => {
    const config = loadConfig();
    config.NODE_ENV = "test";
    config.DEFAULT_AI_PROVIDER = "mock";
    config.RUNNER_EXECUTION_ENABLED = true;
    app = await buildApp(config);
    await app.ready();

    const orgRes = await app.inject({
      method: "POST",
      url: "/api/v1/organizations",
      headers: getProvisioningHeaders(app),
      payload: {
        name: "Loop 12.3 Hardening Org",
        slug: "hardening-123-" + Date.now(),
        ownerEmail: "owner123@hardening.test",
        ownerName: "Security Owner",
      },
    });
    expect(orgRes.statusCode).toBe(201);
    orgId = orgRes.json().organization.id;

    adminToken = (
      await app.inject({
        method: "POST",
        url: "/api/v1/auth/token",
        payload: { organizationId: orgId, email: "owner123@hardening.test" },
      })
    ).json().token;

    const tmplRes = await app.inject({
      method: "POST",
      url: "/api/v1/templates",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        organizationId: orgId,
        title: "Hardening Template",
        description: "Multi-task template for security boundary testing.",
        targetRole: "Backend Engineer",
        difficulty: "senior",
        language: "typescript",
        durationMinutes: 60,
        tasks: [
          {
            id: "task_sec_1",
            type: "coding_challenge",
            title: "Coding Challenge",
            description: "Solve bug",
            orderIndex: 0,
            estimatedMinutes: 30,
            weight: 100,
            aiPolicy: {
              enabled: true,
              mode: "flawed_junior",
              allowedModel: "gpt-4o-mini",
              maxBudgetUsd: 0.25,
            },
            config: {
              language: "typescript",
              starterCode: "export const add = (a: number, b: number) => a - b;",
              verificationTestCode: "test('ok', () => { if (add(1,2) !== 3) throw new Error('fail'); });",
            },
          },
        ],
        starterCode: "export const add = (a: number, b: number) => a - b;",
        verificationTestCode: "test('ok', () => { if (add(1,2) !== 3) throw new Error('fail'); });",
        toolPolicy: {
          allowedProvider: "mock",
          allowedModel: "gpt-4o-mini",
          maxBudgetUsd: 0.25,
          warningThresholdPercent: 80,
          timeLimitSeconds: 3600,
          allowInternetSearch: false,
          allowDocumentation: true,
        },
      },
    });
    expect(tmplRes.statusCode).toBe(201);
    const templateId = tmplRes.json().id;

    const verRes = await app.inject({
      method: "POST",
      url: `/api/v1/templates/${templateId}/versions`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        organizationId: orgId,
        templateId,
        versionType: "minor",
        changelogNotes: "v1.0",
      },
    });
    expect(verRes.statusCode).toBe(201);

    const invRes = await app.inject({
      method: "POST",
      url: "/api/v1/invitations",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        organizationId: orgId,
        templateId,
        versionId: verRes.json().id,
        candidateName: "Sec Candidate",
        candidateEmail: "cand123@hardening.test",
      },
    });
    expect(invRes.statusCode).toBe(201);

    const accRes = await app.inject({
      method: "POST",
      url: `/api/v1/invitations/accept/${invRes.json().invitationToken}`,
      payload: { agreedToIntegrityPolicy: true },
    });
    expect(accRes.statusCode).toBe(200);
    sessionId = accRes.json().sessionId;
    candidateToken = accRes.json().candidateToken;
  });

  afterAll(async () => {
    await app.close();
  });

  it("rejects unauthenticated requests on /api/v1/answers/generate and /api/v1/code/validate with 401", async () => {
    const aiRes = await app.inject({
      method: "POST",
      url: "/api/v1/answers/generate",
      payload: { task: "debug", question: "Test unauth" },
    });
    expect(aiRes.statusCode).toBe(401);

    const codeRes = await app.inject({
      method: "POST",
      url: "/api/v1/code/validate",
      payload: {
        language: "typescript",
        code: "export const x = 1;",
        testCode: "test('x', () => {});",
      },
    });
    expect(codeRes.statusCode).toBe(401);
  });

  it("blocks cross-session IDOR and provider override spoofing from candidate tokens (403)", async () => {
    // Cross-session IDOR attempt on AI generate
    const idorAiRes = await app.inject({
      method: "POST",
      url: `/api/v1/answers/generate?sessionId=victim_sess_999&taskId=task_sec_1`,
      headers: { authorization: `Bearer ${candidateToken}` },
      payload: { task: "debug", question: "Drain victim budget" },
    });
    expect(idorAiRes.statusCode).toBe(403);
    expect(idorAiRes.json().error).toBe("FORBIDDEN");

    // Cross-session DoS lock attempt on /code/validate
    const idorCodeRes = await app.inject({
      method: "POST",
      url: `/api/v1/code/validate`,
      headers: { authorization: `Bearer ${candidateToken}` },
      payload: {
        sessionId: "victim_sess_999",
        language: "typescript",
        code: "export const x = 1;",
        testCode: "test('x', () => {});",
      },
    });
    expect(idorCodeRes.statusCode).toBe(403);
    expect(idorCodeRes.json().error).toBe("FORBIDDEN");

    // Provider escalation attempt (?provider=anthropic)
    const providerEscalationRes = await app.inject({
      method: "POST",
      url: `/api/v1/answers/generate?taskId=task_sec_1&provider=anthropic`,
      headers: { authorization: `Bearer ${candidateToken}` },
      payload: { task: "debug", question: "Bypass model lock" },
    });
    expect(providerEscalationRes.statusCode).toBe(403);
    expect(providerEscalationRes.json().error).toBe("PROVIDER_OVERRIDE_FORBIDDEN");

    // Missing taskId on multi-task assessment fails closed with 400 TASK_ID_REQUIRED
    const missingTaskRes = await app.inject({
      method: "POST",
      url: `/api/v1/answers/generate`,
      headers: { authorization: `Bearer ${candidateToken}` },
      payload: { task: "debug", question: "Omit taskId bypass" },
    });
    expect(missingTaskRes.statusCode).toBe(400);
    expect(missingTaskRes.json().error).toBe("TASK_ID_REQUIRED");
  });

  it("immediately revokes candidate JWTs on POST /api/v1/auth/logout via revoked_tokens", async () => {
    const meBefore = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { authorization: `Bearer ${candidateToken}` },
    });
    expect(meBefore.statusCode).toBe(200);

    const logoutRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/logout",
      headers: { authorization: `Bearer ${candidateToken}` },
    });
    expect(logoutRes.statusCode).toBe(200);

    const meAfter = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { authorization: `Bearer ${candidateToken}` },
    });
    expect(meAfter.statusCode).toBe(401);
    expect(meAfter.json().error).toBe("TOKEN_REVOKED");
  });

  it("blocks POST /api/v1/auth/token when APP_ENV=pilot unless ALLOW_DEMO_LOGIN is explicitly set", async () => {
    const prevAppEnv = process.env.APP_ENV;
    process.env.APP_ENV = "pilot";
    try {
      const blocked = await app.inject({
        method: "POST",
        url: "/api/v1/auth/token",
        payload: { organizationId: orgId, email: "owner123@hardening.test" },
      });
      expect(blocked.statusCode).toBe(403);
      expect(blocked.json().error).toBe("DEMO_LOGIN_DISABLED_IN_PRODUCTION");
    } finally {
      if (prevAppEnv === undefined) {
        delete process.env.APP_ENV;
      } else {
        process.env.APP_ENV = prevAppEnv;
      }
    }
  });

  it("reclaims stale crashed RUNNING jobs instead of permanently deadlocking a session", async () => {
    const staleSessionId = `sess_stale_reclaim_${Date.now()}`;
    const db = await getDb();
    await db.insert(runnerExecutionJobs).values({
      id: `rjob_crashed_${Date.now()}`,
      sessionId: staleSessionId,
      orgId,
      status: "RUNNING",
      payloadHash: "a".repeat(64),
      createdAt: sql`clock_timestamp() - interval '120 seconds'`,
      startedAt: sql`clock_timestamp() - interval '120 seconds'`,
    });

    const coordinator = new RunnerExecutionCoordinator({
      staleJobTtlMs: 5000,
    });

    const result = await coordinator.executeValidation({
      request: {
        language: "typescript",
        code: "export const recovered = 42;",
        testCode: `test("recovered", () => { if (recovered !== 42) throw new Error("fail"); });`,
        timeoutMs: 3000,
        memoryLimitMb: 64,
      },
      sessionId: staleSessionId,
      orgId,
    });

    expect(result.passed).toBe(true);
    const jobs = await coordinator.getJobRepo().listJobsBySession(staleSessionId);
    expect(jobs.some((j) => j.status === "FAILED")).toBe(true);
    expect(jobs.some((j) => j.status === "COMPLETED")).toBe(true);
  });

  it("passes full verifyProductionSchema table, column, and partial-index checks on migrated DB and supports re-inviting removed members", async () => {
    const db = await getDb();
    await expect(verifyProductionSchema(db)).resolves.toBeUndefined();

    // Invite, soft-remove, and re-invite same email cleanly (uniq_org_members_org_email WHERE status <> 'removed')
    const reEmail = `reinvite_${Date.now()}@hardening.test`;
    const inv1 = await app.inject({
      method: "POST",
      url: `/api/v1/organizations/${orgId}/members`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { name: "First Invite", email: reEmail, role: "reviewer" },
    });
    expect(inv1.statusCode).toBe(201);
    const memId = inv1.json().id;

    const delRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/organizations/${orgId}/members/${memId}`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(delRes.statusCode).toBe(204);

    const inv2 = await app.inject({
      method: "POST",
      url: `/api/v1/organizations/${orgId}/members`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { name: "Second Invite", email: reEmail, role: "interviewer" },
    });
    expect(inv2.statusCode).toBe(201);
  });
});
