import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { getProvisioningHeaders } from "../test-helpers/auth-helper.js";

describe("LOOP 10: Production Magic Link Authentication & Runner Security Gate", () => {
  let app: FastifyInstance;
  let testOrgId: string;

  beforeAll(async () => {
    const config = loadConfig();
    config.NODE_ENV = "test";
    app = await buildApp(config);
    await app.ready();

    // Create test organization
    const orgRes = await app.inject({
      method: "POST",
      url: "/api/v1/organizations",
      headers: getProvisioningHeaders(app),
      payload: {
        name: "Acme Pilot Corp",
        slug: "acme-pilot-" + Date.now(),
        plan: "pilot",
        ownerEmail: "pilot-admin@acmepilot.com",
        ownerName: "Sarah Connor",
      },
    });
    expect(orgRes.statusCode).toBe(201);
    testOrgId = orgRes.json().organization.id;
  });

  afterAll(async () => {
    await app.close();
  });

  describe("Single-Use Magic Link Authentication (Phase 1)", () => {
    it("provides anti-enumeration protection: returns success even if email does not exist", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/auth/magic-link/request",
        payload: {
          email: "unknown-hacker@nowhere.com",
          organizationId: testOrgId,
        },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.success).toBe(true);
      expect(body.message).toContain("If an active member account matches this email");
      expect(body.debugToken).toBeUndefined(); // Never generates or exposes token for unknown users
    });

    it("issues a single-use login token for an active organization member", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/auth/magic-link/request",
        payload: {
          email: "pilot-admin@acmepilot.com",
          organizationId: testOrgId,
        },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.success).toBe(true);
      expect(body.debugToken).toBeDefined();
      expect(typeof body.debugToken).toBe("string");
      expect(body.debugToken.length).toBe(64); // 32 bytes hex
    });

    it("rejects invalid or tampered login tokens with 401", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/auth/magic-link/verify",
        payload: {
          token: "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
        },
      });

      expect(res.statusCode).toBe(401);
      const body = res.json();
      expect(body.error).toBe("INVALID_OR_EXPIRED_TOKEN");
    });

    it("successfully verifies valid magic token and burns it on consumption (single-use)", async () => {
      // 1. Request token
      const reqRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/magic-link/request",
        payload: {
          email: "pilot-admin@acmepilot.com",
          organizationId: testOrgId,
        },
      });
      const token = reqRes.json().debugToken;
      expect(token).toBeDefined();

      // 2. Verify token
      const verifyRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/magic-link/verify",
        payload: { token },
      });

      expect(verifyRes.statusCode).toBe(200);
      const verifyBody = verifyRes.json();
      expect(verifyBody.token).toBeDefined();
      expect(verifyBody.user.email).toBe("pilot-admin@acmepilot.com");
      expect(verifyBody.user.role).toBe("owner");

      // 3. Replay Attack Prevention: Attempting to verify the exact same token must fail
      const replayRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/magic-link/verify",
        payload: { token },
      });

      expect(replayRes.statusCode).toBe(401);
      expect(replayRes.json().error).toBe("TOKEN_ALREADY_USED");
    });

    it("enforces rate limits on excessive login link requests", async () => {
      const rateLimitEmail = "rate-limit-test@acmepilot.com";

      // Add member to org
      await app.inject({
        method: "POST",
        url: `/api/v1/organizations/${testOrgId}/members`,
        headers: {
          authorization: `Bearer ${(await app.inject({
            method: "POST",
            url: "/api/v1/auth/token",
            payload: { organizationId: testOrgId, email: "pilot-admin@acmepilot.com" },
          })).json().token}`,
        },
        payload: {
          email: rateLimitEmail,
          name: "Test Member",
          role: "interviewer",
        },
      });

      // Request 5 times (allowed)
      for (let i = 0; i < 5; i++) {
        const res = await app.inject({
          method: "POST",
          url: "/api/v1/auth/magic-link/request",
          payload: { email: rateLimitEmail, organizationId: testOrgId },
        });
        expect(res.statusCode).toBe(200);
      }

      // 6th request must trigger 429
      const blockedRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/magic-link/request",
        payload: { email: rateLimitEmail, organizationId: testOrgId },
      });

      expect(blockedRes.statusCode).toBe(429);
      expect(blockedRes.json().error).toBe("RATE_LIMIT_EXCEEDED");
    });

    it("strictly omits debugToken in production and external pilot configurations (LOOP 10.0.1 Invariant 3)", async () => {
      const origNodeEnv = process.env.NODE_ENV;
      const origAppEnv = process.env.APP_ENV;

      try {
        process.env.NODE_ENV = "production";
        process.env.APP_ENV = "pilot";

        const res = await app.inject({
          method: "POST",
          url: "/api/v1/auth/magic-link/request",
          payload: {
            email: "pilot-admin@acmepilot.com",
            organizationId: testOrgId,
          },
        });

        expect(res.statusCode).toBe(200);
        const body = res.json();
        expect(body.success).toBe(true);
        expect(body.debugToken).toBeUndefined(); // Zero token leakage in pilot/production
      } finally {
        process.env.NODE_ENV = origNodeEnv;
        process.env.APP_ENV = origAppEnv;
      }
    });
  });

  describe("Critical Security Gate: RUNNER_EXECUTION_ENABLED (Phase 0 & 3)", () => {
    it("reports execution status cleanly via /api/v1/code/validate/status", async () => {
      const adminToken = (
        await app.inject({
          method: "POST",
          url: "/api/v1/auth/token",
          payload: { organizationId: testOrgId, email: "pilot-admin@acmepilot.com" },
        })
      ).json().token;

      const res = await app.inject({
        method: "GET",
        url: "/api/v1/code/validate/status",
        headers: { authorization: `Bearer ${adminToken}` },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body).toHaveProperty("executionEnabled");
      expect(body).toHaveProperty("runtime");
    });

    it("strictly rejects untrusted candidate execution when security gate is closed (403)", async () => {
      // Build a dedicated app instance with execution disabled
      const lockedConfig = loadConfig();
      lockedConfig.NODE_ENV = "test";
      lockedConfig.RUNNER_EXECUTION_ENABLED = false;

      const lockedApp = await buildApp(lockedConfig, { skipAdvisoryLock: true });
      await lockedApp.ready();

      const orgRes = await lockedApp.inject({
        method: "POST",
        url: "/api/v1/organizations",
        headers: getProvisioningHeaders(lockedApp),
        payload: {
          name: "Locked Gate Org",
          slug: "locked-gate-" + Date.now(),
          ownerEmail: "locked@gate.test",
          ownerName: "Locked Admin",
        },
      });
      const lockedOrgId = orgRes.json().organization.id;
      const lockedToken = (
        await lockedApp.inject({
          method: "POST",
          url: "/api/v1/auth/token",
          payload: { organizationId: lockedOrgId, email: "locked@gate.test" },
        })
      ).json().token;

      const res = await lockedApp.inject({
        method: "POST",
        url: "/api/v1/code/validate",
        headers: { authorization: `Bearer ${lockedToken}` },
        payload: {
          sessionId: "sess_locked_1",
          code: "function add(a, b) { return a + b; }",
          testCode: "test('add', () => {});",
          language: "typescript",
        },
      });

      expect(res.statusCode).toBe(403);
      const body = res.json();
      expect(body.error).toBe("RUNNER_EXECUTION_DISABLED");
      expect(body.canSubmit).toBe(true);
      expect(body.message).toContain("Untrusted candidate code execution is disabled");

      await lockedApp.close();
    });

    it("rejects empty code and empty files on /api/v1/code/validate (400) and enforces security gate for multi-file payloads", async () => {
      const adminToken = (
        await app.inject({
          method: "POST",
          url: "/api/v1/auth/token",
          payload: { organizationId: testOrgId, email: "pilot-admin@acmepilot.com" },
        })
      ).json().token;

      const invalidRes = await app.inject({
        method: "POST",
        url: "/api/v1/code/validate",
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          sessionId: "sess_invalid_1",
          language: "typescript",
          code: "",
          files: {},
          testCode: "test('noop', () => {});",
        },
      });
      expect(invalidRes.statusCode).toBe(400);

      // With RUNNER_EXECUTION_ENABLED=false, multi-file requests must also be gated with 403
      const lockedConfig = loadConfig();
      lockedConfig.NODE_ENV = "test";
      lockedConfig.RUNNER_EXECUTION_ENABLED = false;

      const lockedApp = await buildApp(lockedConfig, { skipAdvisoryLock: true });
      await lockedApp.ready();

      const orgRes = await lockedApp.inject({
        method: "POST",
        url: "/api/v1/organizations",
        headers: getProvisioningHeaders(lockedApp),
        payload: {
          name: "Locked Gate Org 2",
          slug: "locked-gate-2-" + Date.now(),
          ownerEmail: "locked2@gate.test",
          ownerName: "Locked Admin 2",
        },
      });
      const lockedToken = (
        await lockedApp.inject({
          method: "POST",
          url: "/api/v1/auth/token",
          payload: { organizationId: orgRes.json().organization.id, email: "locked2@gate.test" },
        })
      ).json().token;

      const gatedMultiRes = await lockedApp.inject({
        method: "POST",
        url: "/api/v1/code/validate",
        headers: { authorization: `Bearer ${lockedToken}` },
        payload: {
          sessionId: "sess_locked_multi",
          language: "typescript",
          files: {
            "src/index.ts": "export const val = 42;",
          },
          testCode: "import assert from 'node:assert/strict'; import { val } from './src/index.ts'; test('val', () => assert.equal(val, 42));",
        },
      });

      expect(gatedMultiRes.statusCode).toBe(403);
      expect(gatedMultiRes.json().error).toBe("RUNNER_EXECUTION_DISABLED");

      await lockedApp.close();
    });

    it("executes multi-file virtual workspace via /api/v1/code/validate when test execution is enabled", async () => {
      const adminToken = (
        await app.inject({
          method: "POST",
          url: "/api/v1/auth/token",
          payload: { organizationId: testOrgId, email: "pilot-admin@acmepilot.com" },
        })
      ).json().token;

      const res = await app.inject({
        method: "POST",
        url: "/api/v1/code/validate",
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          sessionId: "sess_multi_enabled_" + Date.now(),
          language: "typescript",
          files: {
            "src/math.ts": "export function mul(a: number, b: number) { return a * b; }",
          },
          testCode: `
            import assert from "node:assert/strict";
            import { mul } from "./src/math.ts";
            test("multi-file route execution", () => {
              assert.equal(mul(3, 4), 12);
            });
          `,
        },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.passed).toBe(true);
      expect(body.tests[0]?.passed).toBe(true);
    }, 15000);
  });
});

