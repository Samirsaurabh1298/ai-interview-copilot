import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { AIUsageGatewayService } from "../services/gateway.js";
import { RunnerJobRepository } from "../repositories/runner-job.repo.js";

describe("LOOP 12.0.2: Runner Bounded Queue, Budget Guardrails & TypeScript Ergonomics", () => {
  let app: FastifyInstance;
  let memberToken: string;

  beforeAll(async () => {
    const config = loadConfig();
    config.NODE_ENV = "test";
    config.RUNNER_EXECUTION_ENABLED = true;
    config.RUNNER_MAX_CONCURRENT_JOBS = 8;
    config.RUNNER_QUEUE_TIMEOUT_MS = 5000;
    app = await buildApp(config);
    await app.ready();

    const orgRes = await app.inject({
      method: "POST",
      url: "/api/v1/organizations",
      payload: {
        name: "Loop 12.2 Org",
        slug: "loop122-org-" + Date.now(),
        ownerEmail: "loop122@test.local",
        ownerName: "Loop 122 Owner",
      },
    });
    const tokRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/token",
      payload: {
        organizationId: orgRes.json().organization.id,
        email: "loop122@test.local",
      },
    });
    memberToken = tokRes.json().token;
  });

  afterAll(async () => {
    await app.close();
  });

  it("rejects concurrent POST /api/v1/code/validate spam from the same session with 429 RUN_ALREADY_IN_PROGRESS and audits jobs in DB", async () => {
    const sessionId = `sess_spam_${Date.now()}`;
    const slowValidPayload = {
      sessionId,
      language: "typescript",
      code: `
export enum RunState { Ready = "READY" }
export class Worker {
  constructor(public readonly id: string) {}
  run(): string {
    const end = Date.now() + 350;
    while (Date.now() < end) {}
    return \`\${this.id}:\${RunState.Ready}\`;
  }
}
`,
      testCode: `
test("worker completes cleanly", () => {
  const w = new Worker("w1");
  if (w.run() !== "w1:READY") throw new Error("Unexpected result");
});
`,
      timeoutMs: 5000,
      memoryLimitMb: 128,
    };

    const [resA, resB] = await Promise.all([
      app.inject({
        method: "POST",
        url: "/api/v1/code/validate",
        headers: { authorization: `Bearer ${memberToken}` },
        payload: slowValidPayload,
      }),
      app.inject({
        method: "POST",
        url: "/api/v1/code/validate",
        headers: { authorization: `Bearer ${memberToken}` },
        payload: slowValidPayload,
      }),
    ]);

    const statuses = [resA.statusCode, resB.statusCode].sort();
    expect(statuses).toEqual([200, 429]);

    const rejectedRes = resA.statusCode === 429 ? resA : resB;
    const acceptedRes = resA.statusCode === 200 ? resA : resB;

    expect(rejectedRes.json().error).toBe("RUN_ALREADY_IN_PROGRESS");
    expect(acceptedRes.json().passed).toBe(true);

    // Verify Postgres/PGlite runner_execution_jobs recorded both COMPLETED and REJECTED
    const repo = new RunnerJobRepository();
    const jobs = await repo.listJobsBySession(sessionId);
    expect(jobs.length).toBeGreaterThanOrEqual(2);
    expect(jobs.some((j) => j.status === "COMPLETED")).toBe(true);
    expect(jobs.some((j) => j.status === "REJECTED")).toBe(true);

    // Once active run finishes, another sequential run from the same session succeeds
    const sequentialRes = await app.inject({
      method: "POST",
      url: "/api/v1/code/validate",
      headers: { authorization: `Bearer ${memberToken}` },
      payload: {
        sessionId,
        language: "typescript",
        code: "export const ok = 1;",
        testCode: `test("sequential ok", () => { if (ok !== 1) throw new Error("fail"); });`,
        timeoutMs: 3000,
        memoryLimitMb: 64,
      },
    });
    expect(sequentialRes.statusCode).toBe(200);
    expect(sequentialRes.json().passed).toBe(true);
  }, 20000);

  it("enforces global RUNNER_MAX_CONCURRENT_JOBS cap and returns 503 RUNNER_BUSY mapped to UNAVAILABLE on queue timeout", async () => {
    const busyConfig = loadConfig();
    busyConfig.NODE_ENV = "test";
    busyConfig.RUNNER_EXECUTION_ENABLED = true;
    busyConfig.RUNNER_MAX_CONCURRENT_JOBS = 1;
    busyConfig.RUNNER_QUEUE_TIMEOUT_MS = 100;

    const busyApp = await buildApp(busyConfig);
    await busyApp.ready();

    try {
      const makeSlowPayload = (sessionId: string) => ({
        sessionId,
        language: "javascript",
        code: `
function busyWait() {
  const end = Date.now() + 450;
  while (Date.now() < end) {}
  return true;
}
`,
        testCode: `test("slow run", () => { if (!busyWait()) throw new Error("fail"); });`,
        timeoutMs: 5000,
        memoryLimitMb: 64,
      });

      const [r1, r2] = await Promise.all([
        busyApp.inject({
          method: "POST",
          url: "/api/v1/code/validate",
          headers: { authorization: `Bearer ${memberToken}` },
          payload: makeSlowPayload(`sess_cap_1_${Date.now()}`),
        }),
        busyApp.inject({
          method: "POST",
          url: "/api/v1/code/validate",
          headers: { authorization: `Bearer ${memberToken}` },
          payload: makeSlowPayload(`sess_cap_2_${Date.now()}`),
        }),
      ]);

      const codes = [r1.statusCode, r2.statusCode].sort();
      expect(codes).toEqual([200, 503]);

      const busyRes = r1.statusCode === 503 ? r1 : r2;
      expect(busyRes.json().error).toBe("RUNNER_BUSY");
      expect(busyRes.json().testExecutionStatus).toBe("UNAVAILABLE");
    } finally {
      await busyApp.close();
    }
  }, 20000);

  it("reserves budget for maxCompletionTokens + reasoning headroom, blocks overspend, and reconciles actual usage", async () => {
    const gateway = new AIUsageGatewayService();
    const sessionId = "sess_reasoning_budget_test";
    // Tight budget ($0.028) using gpt-4o ($2.5/M in, $10/M out)
    gateway.initializeSession(sessionId, {
      allowedProvider: "openai",
      allowedModel: "gpt-4o",
      maxBudgetUsd: 0.028,
    });

    // Reserve 1000 input + 1600 maxCompletionTokens + 50% medium reasoning headroom (800) = 2400 out
    // Cost estimate = 0.0025 + 0.024 = $0.0265 (fits inside $0.028)
    const res1 = gateway.reserveBudget(sessionId, "gpt-4o", {
      inputTokens: 1000,
      maxCompletionTokens: 1600,
      reasoningEffort: "medium",
    });

    // Concurrent second query MUST be blocked before dispatching to prevent budget overdraft
    expect(() =>
      gateway.reserveBudget(sessionId, "gpt-4o", {
        inputTokens: 1000,
        maxCompletionTokens: 1600,
        reasoningEffort: "medium",
      })
    ).toThrow(/exceeded/i);

    // Reconcile actual provider usage (1000 input, 500 output = $0.0075)
    const committed = gateway.commitUsage(sessionId, res1, "gpt-4o", 1000, 500);
    expect(committed.costUsd).toBe(0.0075);
    expect(committed.status.consumedBudgetUsd).toBe(0.0075);
    expect(committed.status.remainingBudgetUsd).toBeCloseTo(0.0205, 4);
    expect(committed.status.isExhausted).toBe(false);

    // Exhaustion check through /api/v1/answers/generate
    const tightSessionId = `sess_answers_guard_${Date.now()}`;
    await app.inject({
      method: "POST",
      url: "/api/v1/assessment/session",
      payload: {
        sessionId: tightSessionId,
        policy: {
          allowedProvider: "groq",
          allowedModel: "openai/gpt-oss-120b",
          maxBudgetUsd: 0.001,
        },
      },
    });

    // Request with flawed_junior mode reserves >= $0.001 floor (or 700 + headroom on gpt-oss-120b)
    // First consume $0.0005 so $0.0005 remains -> next reserve ($0.001 minimum) must reject 429 QUOTA_EXHAUSTED
    const genOk = await app.inject({
      method: "POST",
      url: `/api/v1/answers/generate?sessionId=${tightSessionId}&provider=mock&model=openai/gpt-oss-120b`,
      headers: { authorization: `Bearer ${memberToken}` },
      payload: {
        task: "debug",
        question: "Why does array sort mutate state?",
        policyMode: "flawed_junior",
      },
    });
    expect(genOk.statusCode).toBe(200);

    // Second call with tight remaining budget fails fast with 429 QUOTA_EXHAUSTED
    const genBlocked = await app.inject({
      method: "POST",
      url: `/api/v1/answers/generate?sessionId=${tightSessionId}&provider=mock&model=openai/gpt-oss-120b`,
      headers: { authorization: `Bearer ${memberToken}` },
      payload: {
        task: "debug",
        question: "Second query exceeding remaining headroom",
        policyMode: "full_copilot",
      },
    });
    expect(genBlocked.statusCode).toBe(429);
    expect(genBlocked.json().error).toBe("QUOTA_EXHAUSTED");
  });
});
