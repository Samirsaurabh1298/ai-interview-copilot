#!/usr/bin/env node
/**
 * LOOP 14.0.3: 20-Candidate Concurrency Load & Invariant Drill
 *
 * Zero-external-dependency Node 22 ESM harness executing against real Fastify HTTP routes:
 *   - Usage (against running target):
 *       API_BASE_URL=https://staging.example.com ADMIN_TOKEN=<jwt> ORG_ID=<org> pnpm run verify:load
 *   - Usage (self-hosted local verification):
 *       pnpm run verify:load -- --self-hosted
 */

import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

const args = new Set(process.argv.slice(2));
const SELF_HOSTED = args.has("--self-hosted");
const CANDIDATE_COUNT = Number(process.env.LOAD_DRILL_CANDIDATES || 20);

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

async function timedFetch(url, init, metricsBucket) {
  const start = performance.now();
  const res = await fetch(url, init);
  const elapsedMs = performance.now() - start;
  metricsBucket.latencies.push(elapsedMs);
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { rawText: text };
  }
  return { status: res.status, ok: res.ok, json, elapsedMs };
}

async function waitForHealth(baseUrl, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = "unknown";
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) return await res.json();
      lastErr = `HTTP ${res.status}`;
    } catch (err) {
      lastErr = `${err instanceof Error ? err.message : String(err)}${err?.cause?.code ? ` (${err.cause.code})` : ""}`;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for API health check at ${baseUrl}/health (last error: ${lastErr})`);
}

function startSelfHostedApi(port) {
  const distServer = path.join(ROOT_DIR, "apps", "api", "dist", "server.js");
  const srcServer = path.join(ROOT_DIR, "apps", "api", "src", "server.ts");
  const env = {
    ...process.env,
    NODE_ENV: "test",
    ALLOW_DEMO_LOGIN: "true",
    PORT: String(port),
    DEFAULT_AI_PROVIDER: "mock",
    RUNNER_EXECUTION_ENABLED: "true",
    RUNNER_MAX_CONCURRENT_JOBS: "8",
    RUNNER_QUEUE_TIMEOUT_MS: "5000",
    EXPIRY_SWEEP_INTERVAL_MS: "60000",
    JWT_SECRET: "staging-load-drill-secret-key-at-least-32-chars",
    CODE_RUNNER_SECRET: "staging-load-drill-runner-secret-at-least-32-chars",
    ADMIN_PROVISIONING_SECRET: "staging-load-drill-provisioning-secret-32-chars",
  };

  if (fs.existsSync(distServer)) {
    return spawn(process.execPath, [distServer], {
      cwd: path.join(ROOT_DIR, "apps", "api"),
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
  }

  const tsxCli = path.join(ROOT_DIR, "apps", "api", "node_modules", "tsx", "dist", "cli.mjs");
  return spawn(process.execPath, [tsxCli, srcServer], {
    cwd: path.join(ROOT_DIR, "apps", "api"),
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function main() {
  let childProc = null;
  let apiBase = (process.env.API_BASE_URL || "http://127.0.0.1:4000").replace(/\/+$/, "");

  if (SELF_HOSTED) {
    const port = await getFreePort();
    apiBase = `http://127.0.0.1:${port}`;
    childProc = startSelfHostedApi(port);
    let stderrLogs = "";
    childProc.stderr?.on("data", (chunk) => {
      stderrLogs += String(chunk);
    });
    try {
      await waitForHealth(apiBase, 25000);
    } catch (err) {
      childProc.kill("SIGTERM");
      throw new Error(`${err.message}\nAPI stderr:\n${stderrLogs.slice(-1200)}`);
    }
  }

  const metrics = {
    accept: { latencies: [], failures: 0 },
    autosave: { latencies: [], failures: 0 },
    validate: { latencies: [], failures: 0, status200: 0, status429: 0, status403: 0, status503: 0 },
    aiQuery: { latencies: [], failures: 0 },
    submit: { latencies: [], failures: 0, artifactsVerified: 0 },
  };
  const invariantErrors = [];

  try {
    const v1 = `${apiBase}/api/v1`;

    // Resolve organization + admin token (either provided via env or bootstrapped cleanly)
    let orgId = process.env.ORG_ID || "";
    let adminToken = process.env.ADMIN_TOKEN || "";

    if (!adminToken || !orgId) {
      const uniqueSuffix = Date.now().toString(36);
      const ownerEmail = `drill.owner.${uniqueSuffix}@load.test`;
      const provSecret =
        process.env.ADMIN_PROVISIONING_SECRET ||
        "staging-load-drill-provisioning-secret-32-chars";
      const orgRes = await timedFetch(
        `${v1}/organizations`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-provisioning-secret": provSecret,
          },
          body: JSON.stringify({
            name: `Load Drill Org ${uniqueSuffix}`,
            slug: `load-drill-${uniqueSuffix}`,
            ownerEmail,
            ownerName: "Load Drill Lead",
            plan: "enterprise",
          }),
        },
        metrics.accept
      );
      if (orgRes.status !== 201) {
        throw new Error(`Failed to provision drill org (${orgRes.status}): ${JSON.stringify(orgRes.json)}`);
      }
      orgId = orgRes.json.organization.id;

      const authRes = await timedFetch(
        `${v1}/auth/token`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ organizationId: orgId, email: ownerEmail }),
        },
        metrics.accept
      );
      if (authRes.status !== 200) {
        throw new Error(`Failed to issue admin token (${authRes.status}): ${JSON.stringify(authRes.json)}`);
      }
      adminToken = authRes.json.token;
    }

    // Check sandbox gate state
    const runnerStatusRes = await fetch(`${v1}/code/validate/status`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    }).then((r) => r.json());
    const executionEnabled = Boolean(runnerStatusRes?.executionEnabled);

    // Provision a flawed_junior coding challenge template + published version
    const taskId = `task_drill_${Date.now().toString(36)}`;
    const starterCode = `export function sumPositive(nums: number[]): number { return nums.reduce((a, b) => a + b, 0); }`;
    const fixedCode = `export function sumPositive(nums: number[]): number { return nums.filter((n) => n > 0).reduce((a, b) => a + b, 0); }`;
    const testCode = `
      const start = Date.now();
      while (Date.now() - start < 90) {}
      if (sumPositive([2, -1, 3]) !== 5) throw new Error('expected 5');
    `;

    const tmplRes = await fetch(`${v1}/templates`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        organizationId: orgId,
        title: `Staging Load Drill Challenge (${Date.now().toString(36)})`,
        description: "Concurrent load & invariant verification challenge.",
        targetRole: "Backend Engineer",
        difficulty: "mid",
        language: "typescript",
        durationMinutes: 60,
        attemptDurationMinutes: 60,
        defaultAiBudgetUsd: 0.25,
        starterCode,
        verificationTestCode: testCode,
        tasks: [
          {
            id: taskId,
            type: "coding_challenge",
            title: "Filter positive numbers under load",
            description: "Fix sumPositive to ignore non-positive entries.",
            orderIndex: 0,
            weight: 100,
            aiPolicy: {
              enabled: true,
              mode: "flawed_junior",
              allowedModel: "gpt-4o-mini",
              maxBudgetUsd: 0.25,
              maxCompletionTokens: 700,
              reasoningEffort: "low",
            },
            config: {
              language: "typescript",
              starterCode,
              verificationTestCode: testCode,
              timeLimitSeconds: 3600,
            },
          },
        ],
      }),
    });
    const tmplJson = await tmplRes.json();
    if (tmplRes.status !== 201) {
      throw new Error(`Failed to create drill template (${tmplRes.status}): ${JSON.stringify(tmplJson)}`);
    }
    const templateId = tmplJson.id;

    const verRes = await fetch(`${v1}/templates/${templateId}/versions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        organizationId: orgId,
        templateId,
        versionNumber: "1.0.0",
        changelogNotes: "RC1 load drill version",
      }),
    });
    const verJson = await verRes.json();
    if (verRes.status !== 201) {
      throw new Error(`Failed to publish template version (${verRes.status}): ${JSON.stringify(verJson)}`);
    }
    const versionId = verJson.id;

    // Issue 20 invitations before simultaneous candidate wave
    const invitations = [];
    for (let i = 0; i < CANDIDATE_COUNT; i++) {
      const invRes = await fetch(`${v1}/invitations`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          organizationId: orgId,
          templateId,
          versionId,
          candidateEmail: `load.candidate.${i}.${Date.now()}@example.com`,
          candidateName: `Load Candidate ${i + 1}`,
          expiresInDays: 7,
        }),
      });
      const inv = await invRes.json();
      if (invRes.status !== 201) {
        throw new Error(`Failed to create invitation ${i}: ${JSON.stringify(inv)}`);
      }
      invitations.push(inv);
    }

    const overallStart = performance.now();

    // Simultaneous 20-candidate concurrency wave
    await Promise.all(
      invitations.map(async (inv, idx) => {
        const prefix = `[Candidate #${idx + 1}]`;

        // (a) Invitation acceptance & ACTIVE session ignition
        const acc = await timedFetch(
          `${v1}/invitations/accept/${inv.invitationToken}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ agreedToIntegrityPolicy: true }),
          },
          metrics.accept
        );
        if (acc.status !== 200 || !acc.json?.sessionId || !acc.json?.candidateToken) {
          metrics.accept.failures += 1;
          invariantErrors.push(`${prefix} accept failed (${acc.status}): ${JSON.stringify(acc.json)}`);
          return;
        }
        const { sessionId, candidateToken } = acc.json;
        const authHeaders = {
          "Content-Type": "application/json",
          Authorization: `Bearer ${candidateToken}`,
        };

        // (b) Concurrent CAS autosaves + duplicate clientMutationId retry + stale baseRevision=0
        const mutId = `mut_drill_${idx}_r1`;
        const save1 = await timedFetch(
          `${v1}/sessions/${sessionId}/workspace`,
          {
            method: "PATCH",
            headers: authHeaders,
            body: JSON.stringify({
              code: fixedCode,
              baseRevision: 0,
              clientMutationId: mutId,
            }),
          },
          metrics.autosave
        );
        if (save1.status !== 200 || save1.json?.revision !== 1) {
          metrics.autosave.failures += 1;
          invariantErrors.push(`${prefix} initial CAS autosave failed: ${save1.status} rev=${save1.json?.revision}`);
        }

        const [dupRetry, staleAttempt] = await Promise.all([
          timedFetch(
            `${v1}/sessions/${sessionId}/workspace`,
            {
              method: "PATCH",
              headers: authHeaders,
              body: JSON.stringify({
                code: fixedCode,
                baseRevision: 0,
                clientMutationId: mutId,
              }),
            },
            metrics.autosave
          ),
          timedFetch(
            `${v1}/sessions/${sessionId}/workspace`,
            {
              method: "PATCH",
              headers: authHeaders,
              body: JSON.stringify({
                code: `${fixedCode}\n// stale edit`,
                baseRevision: 0,
                clientMutationId: `mut_drill_${idx}_stale`,
              }),
            },
            metrics.autosave
          ),
        ]);

        if (dupRetry.status !== 200 || dupRetry.json?.revision !== 1) {
          metrics.autosave.failures += 1;
          invariantErrors.push(`${prefix} duplicate clientMutationId incremented revision or failed: ${dupRetry.status} rev=${dupRetry.json?.revision}`);
        }
        if (staleAttempt.status !== 409) {
          metrics.autosave.failures += 1;
          invariantErrors.push(`${prefix} stale baseRevision expected 409, got ${staleAttempt.status}`);
        }

        // (c) Concurrent POST /code/validate spam from the SAME session
        const valCalls = await Promise.all([
          timedFetch(
            `${v1}/code/validate`,
            {
              method: "POST",
              headers: authHeaders,
              body: JSON.stringify({
                sessionId,
                language: "typescript",
                code: fixedCode,
                testCode,
                timeoutMs: 4000,
                memoryLimitMb: 128,
              }),
            },
            metrics.validate
          ),
          timedFetch(
            `${v1}/code/validate`,
            {
              method: "POST",
              headers: authHeaders,
              body: JSON.stringify({
                sessionId,
                language: "typescript",
                code: fixedCode,
                testCode,
                timeoutMs: 4000,
                memoryLimitMb: 128,
              }),
            },
            metrics.validate
          ),
        ]);

        for (const vc of valCalls) {
          if (vc.status === 200) metrics.validate.status200 += 1;
          else if (vc.status === 429) metrics.validate.status429 += 1;
          else if (vc.status === 403) metrics.validate.status403 += 1;
          else if (vc.status === 503) metrics.validate.status503 += 1;
          else {
            metrics.validate.failures += 1;
            invariantErrors.push(`${prefix} unexpected validate status ${vc.status}: ${JSON.stringify(vc.json)}`);
          }
        }

        if (executionEnabled) {
          const sameSessionSuccesses = valCalls.filter((v) => v.status === 200).length;
          if (sameSessionSuccesses > 1) {
            metrics.validate.failures += 1;
            invariantErrors.push(`${prefix} same-session concurrent validation allowed >1 simultaneous execution`);
          }
        } else {
          if (!valCalls.every((v) => v.status === 403 && v.json?.error === "RUNNER_EXECUTION_DISABLED")) {
            metrics.validate.failures += 1;
            invariantErrors.push(`${prefix} expected 403 RUNNER_EXECUTION_DISABLED when gated`);
          }
        }

        // (d) Concurrent flawed_junior AI queries + budget integrity check
        const aiCalls = await Promise.all([
          timedFetch(
            `${v1}/answers/generate?sessionId=${encodeURIComponent(sessionId)}&taskId=${encodeURIComponent(taskId)}`,
            {
              method: "POST",
              headers: authHeaders,
              body: JSON.stringify({
                task: "debug",
                question: `Review edge cases for sumPositive (${idx})`,
                code: fixedCode,
                language: "typescript",
              }),
            },
            metrics.aiQuery
          ),
          timedFetch(
            `${v1}/answers/generate?sessionId=${encodeURIComponent(sessionId)}&taskId=${encodeURIComponent(taskId)}`,
            {
              method: "POST",
              headers: authHeaders,
              body: JSON.stringify({
                task: "debug",
                question: `Should sumPositive handle negative zeros (${idx})?`,
                code: fixedCode,
                language: "typescript",
              }),
            },
            metrics.aiQuery
          ),
        ]);

        for (const ac of aiCalls) {
          if (ac.status !== 200 && ac.status !== 429) {
            metrics.aiQuery.failures += 1;
            invariantErrors.push(`${prefix} AI query unexpected status ${ac.status}: ${JSON.stringify(ac.json)}`);
          }
        }

        const hbRes = await fetch(`${v1}/sessions/${sessionId}/heartbeat`, {
          headers: authHeaders,
        });
        const hb = await hbRes.json();
        if (
          hbRes.status !== 200 ||
          typeof hb.consumedBudgetUsd !== "number" ||
          hb.consumedBudgetUsd < 0 ||
          hb.consumedBudgetUsd > 0.25 + 1e-6 ||
          hb.remainingBudgetUsd < -1e-6
        ) {
          metrics.aiQuery.failures += 1;
          invariantErrors.push(`${prefix} AI budget integrity violation: ${JSON.stringify(hb)}`);
        }

        // (e) Concurrent double-submit finalization & single canonical artifact check
        const submitBody = JSON.stringify({
          finalCode: fixedCode,
          technicalExplanation: "Filtered non-positive inputs prior to reduction while preserving purity.",
        });
        const [sub1, sub2] = await Promise.all([
          timedFetch(`${v1}/sessions/${sessionId}/submit`, { method: "POST", headers: authHeaders, body: submitBody }, metrics.submit),
          timedFetch(`${v1}/sessions/${sessionId}/submit`, { method: "POST", headers: authHeaders, body: submitBody }, metrics.submit),
        ]);

        for (const sr of [sub1, sub2]) {
          if (sr.status !== 200 && sr.status !== 409) {
            metrics.submit.failures += 1;
            invariantErrors.push(`${prefix} concurrent submit unexpected status ${sr.status}: ${JSON.stringify(sr.json)}`);
          }
        }

        const artifactRes = await fetch(`${v1}/sessions/${sessionId}/submission`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        });
        const artifactJson = await artifactRes.json();
        const canonicalFingerprint = artifactJson?.artifact?.submissionFingerprint;
        if (artifactRes.status !== 200 || !canonicalFingerprint) {
          metrics.submit.failures += 1;
          invariantErrors.push(`${prefix} missing canonical sealed submission artifact (${artifactRes.status})`);
        } else {
          for (const sr of [sub1, sub2]) {
            if (sr.status === 200 && sr.json?.submissionFingerprint && sr.json.submissionFingerprint !== canonicalFingerprint) {
              metrics.submit.failures += 1;
              invariantErrors.push(`${prefix} duplicate non-matching artifact fingerprint detected`);
            }
          }
          metrics.submit.artifactsVerified += 1;
        }
      })
    );

    if (executionEnabled && metrics.validate.status429 === 0) {
      invariantErrors.push("Expected at least one 429 RUN_ALREADY_IN_PROGRESS across concurrent same-session validate calls");
    }

    const totalWallMs = Number((performance.now() - overallStart).toFixed(2));
    const summaryRows = Object.entries(metrics).map(([stage, bucket]) => {
      const sorted = [...bucket.latencies].sort((a, b) => a - b);
      return {
        stage,
        requests: sorted.length,
        failures: bucket.failures,
        p50Ms: percentile(sorted, 50),
        p95Ms: percentile(sorted, 95),
        maxMs: sorted.length > 0 ? Number(sorted[sorted.length - 1].toFixed(2)) : 0,
      };
    });

    const report = {
      target: apiBase,
      selfHosted: SELF_HOSTED,
      candidates: CANDIDATE_COUNT,
      executionEnabled,
      totalWallMs,
      validateStatusCounts: {
        status200: metrics.validate.status200,
        status429_runInProgress: metrics.validate.status429,
        status503_runnerBusy: metrics.validate.status503,
        status403_runnerDisabled: metrics.validate.status403,
      },
      artifactsVerified: metrics.submit.artifactsVerified,
      invariantErrorsCount: invariantErrors.length,
      invariantErrors,
      stages: summaryRows,
    };

    console.log("\n=== STAGING 20-CANDIDATE LOAD DRILL SUMMARY ===");
    console.table(summaryRows);
    console.log(JSON.stringify(report, null, 2));

    if (invariantErrors.length > 0) {
      process.exitCode = 1;
    }
  } finally {
    if (childProc) {
      childProc.kill("SIGTERM");
    }
  }
}

main().catch((err) => {
  console.error("[staging-load-drill] FATAL:", err);
  process.exit(1);
});
