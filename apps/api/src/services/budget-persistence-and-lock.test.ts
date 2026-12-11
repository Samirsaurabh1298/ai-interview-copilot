import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { closeDatabase } from "../db/connection.js";
import { createAuthedTestOrg, ensurePublishedVersionId } from "../test-helpers/auth-helper.js";

describe("Loop 15.1.0 C-4: Persistent AI Budget, Awaited Writes & Single-Instance Lock", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "c4-pglite-"));
  const pgliteUrl = `pglite://${tempDir}`;

  afterAll(async () => {
    await closeDatabase();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("persists consumed AI budget across buildApp restarts and rejects calls exceeding cap", async () => {
    const config1 = loadConfig();
    config1.NODE_ENV = "test";
    config1.DEFAULT_AI_PROVIDER = "mock";
    config1.DATABASE_URL = pgliteUrl;

    const app1 = await buildApp(config1);
    await app1.ready();

    let sessionId: string;
    let candidateToken: string;

    try {
      const { organization, token: memberToken } = await createAuthedTestOrg(app1, {
        name: "Budget Persistence Corp",
      });
      const orgId = organization.id;

      const tmplListRes = await app1.inject({
        method: "GET",
        url: `/api/v1/templates?organizationId=${orgId}`,
        headers: { authorization: `Bearer ${memberToken}` },
      });
      expect(tmplListRes.statusCode).toBe(200);
      const templateId = tmplListRes.json().templates[0].id;
      const versionId = await ensurePublishedVersionId(app1, orgId, templateId, memberToken);

      // Spend $0.20 via invitation -> active session -> DB usage commit
      const invRes = await app1.inject({
        method: "POST",
        url: "/api/v1/invitations",
        headers: { authorization: `Bearer ${memberToken}` },
        payload: {
          organizationId: orgId,
          templateId,
          versionId,
          candidateName: "Budget Candidate",
          candidateEmail: "budget@c4.test",
          expiresInDays: 7,
        },
      });
      expect(invRes.statusCode).toBe(201);
      const invitation = invRes.json();

      const acceptRes = await app1.inject({
        method: "POST",
        url: `/api/v1/invitations/accept/${invitation.invitationToken}`,
        payload: { agreedToIntegrityPolicy: true },
      });
      expect(acceptRes.statusCode).toBe(200);
      const acceptJson = acceptRes.json();
      sessionId = acceptJson.sessionId;
      candidateToken = acceptJson.candidateToken;
      const aiTask = (acceptJson.tasks || []).find(
        (t: any) => !t.aiPolicy || t.aiPolicy.mode !== "prohibited"
      );
      if (aiTask?.id) {
        await app1.inject({
          method: "POST",
          url: `/api/v1/sessions/${sessionId}/active-task`,
          headers: { authorization: `Bearer ${candidateToken}` },
          payload: { taskId: aiTask.id },
        });
      }

      // Simulate spending $0.20 of the $0.25 cap via gateway commit
      const gateway = (app1 as unknown as { gateway: any }).gateway;
      const resId = gateway.reserveBudget(sessionId, "gpt-4o", {
        inputTokens: 1000,
        maxCompletionTokens: 100,
      });
      await gateway.commitUsageAsync(sessionId, resId, "gpt-4o", 0, 20_000);
      const preRestartStatus = gateway.getBudgetStatus(sessionId);
      expect(preRestartStatus.consumedBudgetUsd).toBeGreaterThanOrEqual(0.2);
    } finally {
      await app1.close();
      await closeDatabase();
    }

    // Boot a fresh API instance against the same persisted DB
    const config2 = loadConfig();
    config2.NODE_ENV = "test";
    config2.DEFAULT_AI_PROVIDER = "mock";
    config2.DATABASE_URL = pgliteUrl;

    const app2 = await buildApp(config2);
    await app2.ready();

    try {
      const gateway2 = (app2 as unknown as { gateway: any }).gateway;
      const postRestartStatus = gateway2.getBudgetStatus(sessionId);
      // MUST NOT reset to 0 after restart
      expect(postRestartStatus.consumedBudgetUsd).toBeGreaterThanOrEqual(0.2);

      // A request estimated at ~$0.10 ($10/M out * 10,000 tokens = $0.10) pushes total to $0.30 > $0.25 -> rejected
      expect(() =>
        gateway2.reserveBudget(sessionId, "gpt-4o", {
          inputTokens: 1000,
          maxCompletionTokens: 8000,
          reasoningEffort: "medium",
        })
      ).toThrow(/exceeded|exhausted/i);

      // Even via POST /api/v1/answers/generate when DB atomic spend fails -> returns 402 AI_BUDGET_EXHAUSTED
      const sessionService2 = (app2 as unknown as { sessionService: any }).sessionService;
      vi.spyOn(sessionService2.getRepo(), "atomicRecordAiUsage").mockResolvedValueOnce({
        success: false,
        newConsumedUsd: 0.2,
        remainingUsd: 0.05,
      });

      const activeSession = sessionService2.getSession(sessionId);
      const activeTaskId = activeSession.workspaceSnapshot?.activeTaskId;
      const genRes = await app2.inject({
        method: "POST",
        url: `/api/v1/answers/generate?sessionId=${encodeURIComponent(sessionId)}${
          activeTaskId ? `&taskId=${encodeURIComponent(activeTaskId)}` : ""
        }`,
        headers: { authorization: `Bearer ${candidateToken}` },
        payload: {
          task: "debug",
          question: "Explain array cloning in TS",
          code: "export const arr = [1, 2, 3];",
        },
      });
      if (genRes.statusCode !== 402) {
        throw new Error(`Expected 402 but got ${genRes.statusCode}: ${genRes.body}`);
      }
      expect(genRes.json().error).toBe("AI_BUDGET_EXHAUSTED");
    } finally {
      await app2.close();
      await closeDatabase();
    }
  }, 60000);

  it("propagates DB write failures as HTTP 5xx instead of silently succeeding", async () => {
    const config = loadConfig();
    config.NODE_ENV = "test";
    config.DEFAULT_AI_PROVIDER = "mock";

    const app = await buildApp(config);
    await app.ready();

    try {
      const { organization, token: memberToken } = await createAuthedTestOrg(app, {
        name: "Durable Failure Corp",
      });
      const orgId = organization.id;

      const tmplListRes = await app.inject({
        method: "GET",
        url: `/api/v1/templates?organizationId=${orgId}`,
        headers: { authorization: `Bearer ${memberToken}` },
      });
      expect(tmplListRes.statusCode).toBe(200);
      const templateId = tmplListRes.json().templates[0].id;
      const versionId = await ensurePublishedVersionId(app, orgId, templateId, memberToken);

      const invRes = await app.inject({
        method: "POST",
        url: "/api/v1/invitations",
        headers: { authorization: `Bearer ${memberToken}` },
        payload: {
          organizationId: orgId,
          templateId,
          versionId,
          candidateName: "Fail Candidate",
          candidateEmail: "fail@c4.test",
          expiresInDays: 7,
        },
      });
      expect(invRes.statusCode).toBe(201);
      const invitation = invRes.json();

      // 1. Force createDisclosureReceipt failure -> POST /accept returns 500
      const invService = (app as unknown as { invitationService: any }).invitationService;
      const receiptSpy = vi
        .spyOn(invService.complianceRepo, "createDisclosureReceipt")
        .mockRejectedValueOnce(new Error("Simulated DB failure on disclosure receipt"));

      const badAccept = await app.inject({
        method: "POST",
        url: `/api/v1/invitations/accept/${invitation.invitationToken}`,
        payload: { agreedToIntegrityPolicy: true },
      });
      expect(badAccept.statusCode).toBeGreaterThanOrEqual(500);
      receiptSpy.mockRestore();

      // Accept cleanly now so we have a valid session for PATCH /workspace
      const goodAccept = await app.inject({
        method: "POST",
        url: `/api/v1/invitations/accept/${invitation.invitationToken}`,
        payload: { agreedToIntegrityPolicy: true },
      });
      expect(goodAccept.statusCode).toBe(200);
      const { sessionId, candidateToken } = goodAccept.json();

      // 2. Force autosave repository failure -> PATCH /workspace returns 500
      const sessionService = (app as unknown as { sessionService: any }).sessionService;
      const saveSpy = vi
        .spyOn(sessionService.getRepo(), "saveAutosaveMutationTransactional")
        .mockRejectedValueOnce(new Error("Simulated DB failure on workspace autosave"));

      const badAutosave = await app.inject({
        method: "PATCH",
        url: `/api/v1/sessions/${sessionId}/workspace`,
        headers: { authorization: `Bearer ${candidateToken}` },
        payload: {
          code: "export const x = 2;",
          baseRevision: 0,
          clientMutationId: "mut_c4_fail_1",
        },
      });
      expect(badAutosave.statusCode).toBeGreaterThanOrEqual(500);
      saveSpy.mockRestore();

      // 3. Force pause transition DB failure -> POST /pause returns 500
      const transitionSpy = vi
        .spyOn(sessionService.getRepo(), "atomicTransitionState")
        .mockRejectedValueOnce(new Error("Simulated DB failure on session transition"));

      const badPause = await app.inject({
        method: "POST",
        url: `/api/v1/sessions/${sessionId}/pause`,
        headers: { authorization: `Bearer ${memberToken}` },
        payload: { reason: "DB write test" },
      });
      expect(badPause.statusCode).toBeGreaterThanOrEqual(500);
      transitionSpy.mockRestore();
    } finally {
      await app.close();
      await closeDatabase();
    }
  });

  it("rejects startup with advisory-lock message when lock is already held", async () => {
    const { acquireSingleInstanceAdvisoryLock } = await import("../db/connection.js");

    const releaseSpy = vi.fn().mockResolvedValue(undefined);
    const fakePool = {
      connect: vi.fn().mockResolvedValue({
        query: vi.fn().mockResolvedValue({ rows: [{ acquired: false }] }),
        release: releaseSpy,
      }),
    };

    await expect(acquireSingleInstanceAdvisoryLock(fakePool as any)).rejects.toThrow(
      "Another API instance holds the lock. This build supports exactly one API instance; see Loop 16."
    );
    expect(releaseSpy).toHaveBeenCalledTimes(1);

    // Verify SessionExpiryProcessor & DataRetentionProcessor also enforce the single-instance lock
    const { SessionExpiryProcessor } = await import("./session-expiry-processor.js");
    const { DataRetentionProcessor } = await import("./data-retention-processor.js");

    const expiryProc = new SessionExpiryProcessor(
      { getRepo: () => ({} as any) } as any,
      {} as any,
      undefined,
      undefined,
      {},
      {} as any,
      {} as any,
      fakePool as any
    );
    await expect(expiryProc.acquireLock()).rejects.toThrow(
      "Another API instance holds the lock. This build supports exactly one API instance; see Loop 16."
    );

    const retentionProc = new DataRetentionProcessor(
      {} as any,
      {} as any,
      {} as any,
      {},
      fakePool as any
    );
    await expect(retentionProc.acquireLock()).rejects.toThrow(
      "Another API instance holds the lock. This build supports exactly one API instance; see Loop 16."
    );
  });

  it("honors test-only API_LOCK_KEY override in NODE_ENV=test and ignores it in production", async () => {
    const { resolveApiInstanceAdvisoryLockKey, API_INSTANCE_ADVISORY_LOCK_KEY } = await import(
      "../db/connection.js"
    );
    const prevNodeEnv = process.env.NODE_ENV;
    const prevLockKey = process.env.API_LOCK_KEY;
    try {
      process.env.NODE_ENV = "test";
      process.env.API_LOCK_KEY = "99123456";
      expect(resolveApiInstanceAdvisoryLockKey()).toBe(99123456);

      process.env.NODE_ENV = "production";
      expect(resolveApiInstanceAdvisoryLockKey()).toBe(API_INSTANCE_ADVISORY_LOCK_KEY);
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevLockKey === undefined) delete process.env.API_LOCK_KEY;
      else process.env.API_LOCK_KEY = prevLockKey;
    }
  });

  it.skipIf(!process.env.DATABASE_URL || !process.env.DATABASE_URL.startsWith("postgres"))(
    "enforces real PostgreSQL advisory lock across competing buildApp instances",
    async () => {
      const config1 = loadConfig();
      config1.NODE_ENV = "test";
      config1.DEFAULT_AI_PROVIDER = "mock";
      const app1 = await buildApp(config1);
      await app1.ready();

      try {
        const config2 = loadConfig();
        config2.NODE_ENV = "test";
        config2.DEFAULT_AI_PROVIDER = "mock";
        await expect(buildApp(config2)).rejects.toThrow(
          "Another API instance holds the lock. This build supports exactly one API instance; see Loop 16."
        );
      } finally {
        await app1.close();
      }
    }
  );
});
