import crypto from "node:crypto";
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { createAuthedMember, createAuthedTestOrg, getProvisioningHeaders } from "../test-helpers/auth-helper.js";

function signHs256Jwt(payload: Record<string, unknown>, secret: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(
    JSON.stringify({ ...payload, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 })
  ).toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(`${header}.${body}`).digest("base64url");
  return `${header}.${body}.${sig}`;
}

describe("LOOP 15.0.1: Zero-Trust Auth Matrix & Secret Fail-Fast Suite", () => {
  let app: FastifyInstance;
  const jwtSecret = "loop-15-0-1-zero-trust-matrix-test-secret-key-32";

  const originalEnv = { ...process.env };

  beforeAll(async () => {
    app = await buildApp({
      PORT: 0,
      NODE_ENV: "test",
      DEFAULT_AI_PROVIDER: "mock",
      JWT_SECRET: jwtSecret,
      CODE_RUNNER_SECRET: "loop-15-0-1-runner-secret-key-32-chars",
      RUNNER_EXECUTION_ENABLED: false,
    });
    await app.ready();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  afterAll(async () => {
    await app.close();
  });

  it("blocks every non-public API route with HTTP 401 when unauthenticated", async () => {
    const protectedEndpoints: Array<{ method: "GET" | "POST" | "PATCH" | "DELETE"; url: string; payload?: unknown }> = [
      { method: "GET", url: "/api/v1/organizations" },
      { method: "POST", url: "/api/v1/organizations", payload: { name: "Unauthed", slug: "unauthed", ownerEmail: "a@b.c", ownerName: "A" } },
      { method: "GET", url: "/api/v1/organizations/org_1" },
      { method: "GET", url: "/api/v1/organizations/org_1/members" },
      { method: "POST", url: "/api/v1/organizations/org_1/members", payload: { name: "X", email: "x@y.z", role: "interviewer" } },
      { method: "GET", url: "/api/v1/organizations/org_1/audit-logs" },
      { method: "GET", url: "/api/v1/organizations/org_1/retention-policy" },
      { method: "GET", url: "/api/v1/templates" },
      { method: "GET", url: "/api/v1/templates/flagship" },
      { method: "POST", url: "/api/v1/templates", payload: {} },
      { method: "GET", url: "/api/v1/invitations?organizationId=org_1" },
      { method: "POST", url: "/api/v1/invitations", payload: {} },
      { method: "GET", url: "/api/v1/sessions/sess_1" },
      { method: "GET", url: "/api/v1/sessions/sess_1/heartbeat" },
      { method: "PATCH", url: "/api/v1/sessions/sess_1/workspace", payload: {} },
      { method: "POST", url: "/api/v1/sessions/sess_1/submit", payload: {} },
      { method: "GET", url: "/api/v1/sessions/sess_1/report" },
      { method: "GET", url: "/api/v1/sessions/sess_1/report/export" },
      { method: "POST", url: "/api/v1/sessions/sess_1/calibrate", payload: {} },
      { method: "GET", url: "/api/v1/sessions/sess_1/proctor/summary" },
      { method: "GET", url: "/api/v1/sessions/sess_1/events" },
      { method: "GET", url: "/api/v1/sessions/sess_1/replay" },
      { method: "DELETE", url: "/api/v1/sessions/sess_1/data" },
      { method: "POST", url: "/api/v1/answers", payload: { query: "hi" } },
      { method: "POST", url: "/api/v1/code/validate", payload: {} },
      { method: "GET", url: "/api/v1/code/validate/status" },
      { method: "GET", url: "/api/v1/usage" },
      { method: "GET", url: "/api/v1/assessment/status" },
      { method: "GET", url: "/api/v1/analytics/costs?organizationId=org_1" },
      { method: "GET", url: "/api/v1/webhooks?organizationId=org_1" },
      { method: "GET", url: "/api/v1/providers" },
      { method: "POST", url: "/api/v1/questions/extract", payload: { text: "Q" } },
      { method: "GET", url: "/api/v1/practice/challenges" },
      { method: "POST", url: "/api/v1/practice/evaluate", payload: {} },
      { method: "POST", url: "/api/v1/practice/assist", payload: {} },
      { method: "POST", url: "/api/v1/capture/ingest", payload: {} },
    ];

    for (const ep of protectedEndpoints) {
      const res = await app.inject({
        method: ep.method,
        url: ep.url,
        ...(ep.payload !== undefined ? { payload: ep.payload } : {}),
      });
      expect(res.statusCode, `Expected 401 on ${ep.method} ${ep.url}, got ${res.statusCode}`).toBe(401);
    }
  });

  it("removes deleted legacy endpoints (/api/v1/context/* and POST /api/v1/assessment/session) with HTTP 404", async () => {
    const { token } = await createAuthedTestOrg(app);

    const ctxIndex = await app.inject({
      method: "POST",
      url: "/api/v1/context/index",
      headers: { Authorization: `Bearer ${token}` },
      payload: { workspaceRoot: "/" },
    });
    expect(ctxIndex.statusCode).toBe(404);

    const ctxRetrieve = await app.inject({
      method: "POST",
      url: "/api/v1/context/retrieve",
      headers: { Authorization: `Bearer ${token}` },
      payload: { query: "secret" },
    });
    expect(ctxRetrieve.statusCode).toBe(404);

    const legacyReset = await app.inject({
      method: "POST",
      url: "/api/v1/assessment/session",
      headers: { Authorization: `Bearer ${token}` },
      payload: { budgetUsd: 100 },
    });
    expect(legacyReset.statusCode).toBe(404);
  });

  it("enforces default-deny on POST /api/v1/auth/token across unset, development, staging, pilot, and production envs", async () => {
    const { organization, ownerMember } = await createAuthedTestOrg(app);
    const prevAllow = process.env.ALLOW_DEMO_LOGIN;
    const prevNodeEnv = process.env.NODE_ENV;
    const prevAppEnv = process.env.APP_ENV;

    try {
      // 1. Explicit "false"
      process.env.ALLOW_DEMO_LOGIN = "false";
      const deniedRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/token",
        payload: { organizationId: organization.id, email: ownerMember.email },
      });
      expect(deniedRes.statusCode).toBe(403);
      expect(JSON.parse(deniedRes.body).error).toBe("DEMO_LOGIN_DISABLED_IN_PRODUCTION");

      // 2. Unset ALLOW_DEMO_LOGIN in NODE_ENV=test -> STILL blocked (default-deny)
      delete process.env.ALLOW_DEMO_LOGIN;
      const unsetRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/token",
        payload: { organizationId: organization.id, email: ownerMember.email },
      });
      expect(unsetRes.statusCode).toBe(403);

      // 3. NODE_ENV=development without ALLOW_DEMO_LOGIN=true -> blocked
      process.env.NODE_ENV = "development";
      const devUnsetRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/token",
        payload: { organizationId: organization.id, email: ownerMember.email },
      });
      expect(devUnsetRes.statusCode).toBe(403);

      // 4. ALLOW_DEMO_LOGIN=true CANNOT override staging, pilot, or production
      process.env.ALLOW_DEMO_LOGIN = "true";
      process.env.NODE_ENV = "test";
      process.env.APP_ENV = "staging";
      const stagingRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/token",
        payload: { organizationId: organization.id, email: ownerMember.email },
      });
      expect(stagingRes.statusCode).toBe(403);

      delete process.env.APP_ENV;
      process.env.NODE_ENV = "production";
      const prodOverrideRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/token",
        payload: { organizationId: organization.id, email: ownerMember.email },
      });
      expect(prodOverrideRes.statusCode).toBe(403);

      // 5. Pilot boot via buildApp() does not register /api/v1/auth/token at all
      const pilotApp = await buildApp({
        PORT: 4099,
        NODE_ENV: "production",
        APP_ENV: "pilot",
        DEFAULT_AI_PROVIDER: "mock",
        JWT_SECRET: "9f8e7d6c5b4a3210fedcba98765432109f8e7d6c5b4a3210",
        CODE_RUNNER_SECRET: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718",
      } as AppConfig, { skipAdvisoryLock: true });
      await pilotApp.ready();
      const unmountedRes = await pilotApp.inject({
        method: "POST",
        url: "/api/v1/auth/token",
        payload: { organizationId: organization.id, email: ownerMember.email },
      });
      expect(unmountedRes.statusCode).toBe(401);
      await pilotApp.close();
    } finally {
      if (prevAllow === undefined) delete process.env.ALLOW_DEMO_LOGIN;
      else process.env.ALLOW_DEMO_LOGIN = prevAllow;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevAppEnv === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = prevAppEnv;
    }
  });

  it("rejects member JWTs lacking memberId claim during revocation verification", async () => {
    const { organization } = await createAuthedTestOrg(app);
    const forgedNoMemberId = signHs256Jwt(
      {
        organizationId: organization.id,
        role: "owner",
        email: "forged@test.corp",
      },
      jwtSecret
    );

    const res = await app.inject({
      method: "GET",
      url: "/api/v1/organizations",
      headers: { Authorization: `Bearer ${forgedNoMemberId}` },
    });
    expect(res.statusCode).toBe(401);
  });

  it("fails fast in loadConfig() outside NODE_ENV=test when secrets are missing, placeholders, or low-entropy", () => {
    const strongSecretA = "9f8e7d6c5b4a3210fedcba98765432109f8e7d6c5b4a3210";
    const strongSecretB = "c1d2e3f4a5b60718293a4b5c6d7e8f90c1d2e3f4a5b60718";

    process.env.NODE_ENV = "production";
    delete process.env.JWT_SECRET;
    process.env.CODE_RUNNER_SECRET = strongSecretB;
    expect(() => loadConfig()).toThrow(/JWT_SECRET/);

    process.env.JWT_SECRET = "default-secure-placeholder-secret-32-chars";
    expect(() => loadConfig()).toThrow(/strong non-default secret/);

    // Reject single-character repeat & weak repeated-word password secrets
    process.env.JWT_SECRET = "a".repeat(40);
    expect(() => loadConfig()).toThrow(/strong non-default secret/);

    process.env.JWT_SECRET = "password1234password1234password1234";
    expect(() => loadConfig()).toThrow(/strong non-default secret/);

    process.env.JWT_SECRET = strongSecretA;
    delete process.env.CODE_RUNNER_SECRET;
    expect(() => loadConfig()).toThrow(/CODE_RUNNER_SECRET/);

    process.env.CODE_RUNNER_SECRET = "change-me-in-production-placeholder-32";
    expect(() => loadConfig()).toThrow(/strong non-default secret/);

    process.env.CODE_RUNNER_SECRET = strongSecretB;
    const loaded = loadConfig();
    expect(loaded.JWT_SECRET).toBe(strongSecretA);
    expect(loaded.CODE_RUNNER_SECRET).toBe(strongSecretB);
  });

  it("blocks cross-tenant session budget & policy reads on /api/v1/assessment/* with 403", async () => {
    const orgA = await createAuthedTestOrg(app, { name: "Org A Scope" });
    const orgB = await createAuthedTestOrg(app, { name: "Org B Scope" });

    const tmplList = await app.inject({
      method: "GET",
      url: `/api/v1/templates?organizationId=${orgA.organization.id}`,
      headers: { Authorization: `Bearer ${orgA.token}` },
    });
    const { templates } = JSON.parse(tmplList.body);

    const sessRes = await app.inject({
      method: "POST",
      url: "/api/v1/sessions",
      headers: { Authorization: `Bearer ${orgA.token}` },
      payload: {
        organizationId: orgA.organization.id,
        templateId: templates[0].id,
        candidateName: "Tenant A Cand",
        candidateEmail: `ta_${Date.now()}@test.com`,
      },
    });
    expect(sessRes.statusCode).toBe(201);
    const { id: orgASessionId } = JSON.parse(sessRes.body);

    const crossPolicy = await app.inject({
      method: "GET",
      url: `/api/v1/assessment/policy?sessionId=${orgASessionId}`,
      headers: { Authorization: `Bearer ${orgB.token}` },
    });
    expect(crossPolicy.statusCode).toBe(403);

    const crossBudget = await app.inject({
      method: "GET",
      url: `/api/v1/assessment/budget/${orgASessionId}`,
      headers: { Authorization: `Bearer ${orgB.token}` },
    });
    expect(crossBudget.statusCode).toBe(403);
  });

  it("enforces role boundaries and provisioning secret on tenant onboarding", async () => {
    const { organization, token: ownerToken } = await createAuthedTestOrg(app);
    const interviewer = await createAuthedMember(app, organization.id, ownerToken, {
      name: "Interviewer",
      email: `int_${Date.now()}@test.corp`,
      role: "interviewer",
    });

    // Provisioning with valid header succeeds
    const provRes = await app.inject({
      method: "POST",
      url: "/api/v1/organizations",
      headers: getProvisioningHeaders(app),
      payload: {
        name: "Provisioned Org",
        slug: `prov-${Date.now()}`,
        ownerEmail: `prov_${Date.now()}@test.corp`,
        ownerName: "Prov Owner",
      },
    });
    expect(provRes.statusCode).toBe(201);

    // Provisioning with wrong header fails with 401
    const badProv = await app.inject({
      method: "POST",
      url: "/api/v1/organizations",
      headers: { "x-provisioning-secret": "wrong-secret" },
      payload: {
        name: "Bad Org",
        slug: `bad-${Date.now()}`,
        ownerEmail: `bad_${Date.now()}@test.corp`,
        ownerName: "Bad Owner",
      },
    });
    expect(badProv.statusCode).toBe(401);

    // Interviewer cannot invite org members (403)
    const inviteMemberRes = await app.inject({
      method: "POST",
      url: `/api/v1/organizations/${organization.id}/members`,
      headers: { Authorization: `Bearer ${interviewer.token}` },
      payload: { name: "New", email: "new@test.corp", role: "interviewer" },
    });
    expect(inviteMemberRes.statusCode).toBe(403);

    // Candidate cannot read templates/flagship or analytics or orgs
    const tmplList = await app.inject({
      method: "GET",
      url: `/api/v1/templates?organizationId=${organization.id}`,
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    const { templates } = JSON.parse(tmplList.body);
    const pubVer = await app.inject({
      method: "POST",
      url: `/api/v1/templates/${templates[0].id}/versions`,
      headers: { Authorization: `Bearer ${ownerToken}` },
      payload: {
        organizationId: organization.id,
        versionType: "major",
        changelogNotes: "Zero-trust RBAC fixture v1",
      },
    });
    expect(pubVer.statusCode).toBe(201);
    const versionId = JSON.parse(pubVer.body).id;
    const inv = await app.inject({
      method: "POST",
      url: "/api/v1/invitations",
      headers: { Authorization: `Bearer ${ownerToken}` },
      payload: {
        organizationId: organization.id,
        templateId: templates[0].id,
        versionId,
        candidateName: "Candidate RBAC",
        candidateEmail: `cand_rbac_${Date.now()}@test.com`,
      },
    });
    const { invitationToken } = JSON.parse(inv.body);
    const accept = await app.inject({
      method: "POST",
      url: `/api/v1/invitations/accept/${invitationToken}`,
      payload: { agreedToIntegrityPolicy: true },
    });
    const { candidateToken, sessionId } = JSON.parse(accept.body);

    const candOrgRes = await app.inject({
      method: "GET",
      url: "/api/v1/organizations",
      headers: { Authorization: `Bearer ${candidateToken}` },
    });
    expect(candOrgRes.statusCode).toBe(403);

    const candFlagshipRes = await app.inject({
      method: "GET",
      url: "/api/v1/templates/flagship",
      headers: { Authorization: `Bearer ${candidateToken}` },
    });
    expect(candFlagshipRes.statusCode).toBe(403);

    const candReportRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${sessionId}/report`,
      headers: { Authorization: `Bearer ${candidateToken}` },
    });
    expect(candReportRes.statusCode).toBe(403);
  });
});
