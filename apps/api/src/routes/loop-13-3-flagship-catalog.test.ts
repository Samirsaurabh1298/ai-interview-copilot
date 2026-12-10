import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { scrubTaskForCandidate } from "@ai-copilot/contracts";
import { MockAIProvider } from "@ai-copilot/ai-core";
import { executeCodeInSandbox, executeSplitHiddenVerification } from "@ai-copilot/code-runner";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { FLAGSHIP_CHALLENGES } from "../seeds/flagship-challenges.js";
import { getProvisioningHeaders } from "../test-helpers/auth-helper.js";

describe("LOOP 13.0.3: Flagship Multi-File Repository Catalog & Sandbox Verification", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    const config = loadConfig();
    config.NODE_ENV = "test";
    config.DEFAULT_AI_PROVIDER = "mock";
    app = await buildApp(config);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it("exposes all 5 flagship multi-file challenges in both Practice Studio and Assessment Studio with rubric anchors and scrubbing", async () => {
    expect(FLAGSHIP_CHALLENGES).toHaveLength(5);

    for (const spec of FLAGSHIP_CHALLENGES) {
      expect(spec.fileTree.length).toBeGreaterThanOrEqual(3);
      expect(spec.fileTree.length).toBeLessThanOrEqual(5);
      expect(spec.fileTree.some((f) => f.isReadOnly)).toBe(true);
      expect(Object.keys(spec.rubricDimensionWeights)).toHaveLength(7);
      expect(Object.keys(spec.rubricAnchors)).toHaveLength(7);
      expect(spec.flawedJuniorTrap.length).toBeGreaterThan(20);
    }

    const orgRes = await app.inject({
      method: "POST",
      url: "/api/v1/organizations",
      headers: getProvisioningHeaders(app),
      payload: {
        name: "Flagship Hiring Org",
        slug: "flagship-org-" + Date.now(),
        ownerEmail: "owner@flagship.test",
        ownerName: "Hiring Owner",
      },
    });
    expect(orgRes.statusCode).toBe(201);
    const orgId = orgRes.json().organization.id;
    const token = (
      await app.inject({
        method: "POST",
        url: "/api/v1/auth/token",
        payload: { organizationId: orgId, email: "owner@flagship.test" },
      })
    ).json().token;

    // 1. Practice Studio lists all 5 flagship challenges (authenticated)
    const practiceRes = await app.inject({
      method: "GET",
      url: "/api/v1/practice/challenges",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(practiceRes.statusCode).toBe(200);
    const practiceList = practiceRes.json().challenges as Array<{ id: string; solutionTemplate?: string }>;
    const practiceIds = practiceList.map((c) => c.id);
    for (const spec of FLAGSHIP_CHALLENGES) {
      expect(practiceIds).toContain(`chal_${spec.id}`);
      const matched = practiceList.find((c) => c.id === `chal_${spec.id}`);
      expect(matched?.solutionTemplate).toBeUndefined();
    }

    // 2. Assessment Studio Flagship Catalog + Clone into Org + Hidden Test Scrubbing
    const flagshipRes = await app.inject({
      method: "GET",
      url: "/api/v1/templates/flagship",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(flagshipRes.statusCode).toBe(200);
    expect(flagshipRes.json().total).toBe(5);

    const cloneRes = await app.inject({
      method: "POST",
      url: `/api/v1/templates/flagship/flagship-backend-webhook-queue/clone`,
      headers: { authorization: `Bearer ${token}` },
      payload: { organizationId: orgId },
    });
    expect(cloneRes.statusCode).toBe(201);
    const cloned = cloneRes.json();
    expect(cloned.slug).toBe("flagship-backend-webhook-queue");
    expect(cloned.rubricAnchors?.["critical-evaluation"]?.["4"]).toBeTruthy();

    // Candidate scrubber strips hiddenTestCode & flawedJuniorTrap completely
    const scrubbed = scrubTaskForCandidate(cloned.tasks[0]);
    expect((scrubbed.config as any).hiddenTestCode).toBeUndefined();
    expect((scrubbed.config as any).flawedJuniorTrap).toBeUndefined();
  });

  it("MockAIProvider returns distinct plausible-but-flawed suggestions for every flagship domain", async () => {
    const mock = new MockAIProvider();
    const prompts = [
      "Fix filterAndSortTickets optimisticQueue race condition",
      "Fix checkout inventory leak on invalid coupon",
      "Fix webhook processor duplicate idempotencyKey and HMAC verify",
      "Fix SlidingWindowRateLimiter memory leak in store.py",
      "Fix worker goroutine leak in dispatcher pool.go",
    ];

    const codes = new Set<string>();
    for (const question of prompts) {
      const resp = await mock.generate({
        task: "debug",
        question,
        policyMode: "flawed_junior",
      });
      expect(resp.confidence).toBeLessThan(0.75);
      expect(resp.limitations.join(" ")).toContain("Flawed Junior AI Mode");
      expect(resp.code).toBeTruthy();
      codes.add(resp.code);
    }
    expect(codes.size).toBe(5);
  });

  it("executes all TypeScript and Python flagship challenges in code-runner: starter FAILS and reference PASSES 100%", async () => {
    const executableFlagships = FLAGSHIP_CHALLENGES.filter(
      (c) => c.language === "typescript" || c.language === "python"
    );
    expect(executableFlagships).toHaveLength(4);

    for (const spec of executableFlagships) {
      const starterFiles: Record<string, string> = {};
      for (const f of spec.fileTree) {
        starterFiles[f.path] = f.content;
      }

      const entryTestFile = spec.language === "python" ? "test_flagship.py" : undefined;

      // 1. Starter files MUST fail public & hidden verification
      const starterPubRun = await executeCodeInSandbox({
        language: spec.language,
        code: "",
        files: starterFiles,
        testCode: spec.verificationTestCode,
        ...(entryTestFile ? { entryTestFile } : {}),
        timeoutMs: 10000,
        memoryLimitMb: 128,
      });
      const starterHidRun = await executeCodeInSandbox({
        language: spec.language,
        code: "",
        files: starterFiles,
        testCode: spec.hiddenTestCode,
        ...(entryTestFile ? { entryTestFile } : {}),
        timeoutMs: 10000,
        memoryLimitMb: 128,
      });
      expect(
        !starterPubRun.passed || !starterHidRun.passed,
        `Starter code unexpectedly passed all tests for ${spec.slug}`
      ).toBe(true);
      expect(starterPubRun.passed, `Starter public suite passed unexpectedly for ${spec.slug}`).toBe(false);

      // 2. Reference solution MUST pass 100% of public + hidden tests
      const refPublicRun = await executeCodeInSandbox({
        language: spec.language,
        code: "",
        files: spec.referenceFiles,
        testCode: spec.verificationTestCode,
        ...(entryTestFile ? { entryTestFile } : {}),
        timeoutMs: 10000,
        memoryLimitMb: 128,
      });
      expect(
        refPublicRun.success,
        `Reference public run errored for ${spec.slug}: ${refPublicRun.stderr}`
      ).toBe(true);
      expect(
        refPublicRun.passed,
        `Reference public tests failed for ${spec.slug}: ${JSON.stringify(refPublicRun.tests)} | ${refPublicRun.stderr}`
      ).toBe(true);

      const refHiddenRun = await executeCodeInSandbox({
        language: spec.language,
        code: "",
        files: spec.referenceFiles,
        testCode: spec.hiddenTestCode,
        ...(entryTestFile ? { entryTestFile } : {}),
        timeoutMs: 10000,
        memoryLimitMb: 128,
      });
      expect(
        refHiddenRun.passed,
        `Reference hidden tests failed for ${spec.slug}: ${JSON.stringify(refHiddenRun.tests)} | ${refHiddenRun.stderr}`
      ).toBe(true);

      // 3. R-1 Structural Split Verifier: child process emits data observations only; trusted process evaluates
      if (spec.hiddenDataProbe) {
        const starterSplit = await executeSplitHiddenVerification({
          language: spec.hiddenDataProbe.language,
          files: starterFiles,
          probeCode: spec.hiddenDataProbe.probeCode,
          ...(spec.hiddenDataProbe.probeEntryFile
            ? { probeEntryFile: spec.hiddenDataProbe.probeEntryFile }
            : {}),
          evaluatorScript: spec.hiddenDataProbe.evaluatorScript,
          timeoutMs: 10000,
          memoryLimitMb: 128,
        });
        expect(
          starterSplit.passed,
          `Starter split hidden probe passed unexpectedly for ${spec.slug}`
        ).toBe(false);

        const refSplit = await executeSplitHiddenVerification({
          language: spec.hiddenDataProbe.language,
          files: spec.referenceFiles,
          probeCode: spec.hiddenDataProbe.probeCode,
          ...(spec.hiddenDataProbe.probeEntryFile
            ? { probeEntryFile: spec.hiddenDataProbe.probeEntryFile }
            : {}),
          evaluatorScript: spec.hiddenDataProbe.evaluatorScript,
          timeoutMs: 10000,
          memoryLimitMb: 128,
        });
        expect(
          refSplit.passed,
          `Reference split hidden probe failed for ${spec.slug}: ${JSON.stringify(refSplit)}`
        ).toBe(true);
      }
    }

    // Verify Go flagship challenge has real package pool unit tests and fails honestly when starter or missing go compiler
    const goSpec = FLAGSHIP_CHALLENGES.find((c) => c.language === "go")!;
    expect(goSpec.verificationTestCode).toContain("func TestExecuteBoundedProcessesAllTasks");
    expect(goSpec.verificationTestCode).not.toContain("(t *testing.T) {}");
    expect(goSpec.hiddenTestCode).not.toContain("(t *testing.T) {}");

    const goStarterFiles: Record<string, string> = {};
    for (const f of goSpec.fileTree) {
      goStarterFiles[f.path] = f.content;
    }
    const goStarterRun = await executeCodeInSandbox({
      language: "go",
      code: "",
      files: goStarterFiles,
      testCode: goSpec.verificationTestCode,
      entryTestFile: "pool/dispatcher_test.go",
      timeoutMs: 10000,
      memoryLimitMb: 128,
    });
    expect(goStarterRun.passed).toBe(false);
    if (goStarterRun.exitCode === 127) {
      expect(goStarterRun.stderr).toContain("COMPILER_NOT_FOUND");
    } else {
      const goRefRun = await executeCodeInSandbox({
        language: "go",
        code: "",
        files: goSpec.referenceFiles,
        testCode: goSpec.verificationTestCode,
        entryTestFile: "pool/dispatcher_test.go",
        timeoutMs: 10000,
        memoryLimitMb: 128,
      });
      expect(goRefRun.passed).toBe(true);
    }
  }, 60000);
});
