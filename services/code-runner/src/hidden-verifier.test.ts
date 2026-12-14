import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, it, expect } from "vitest";
import { executeSplitHiddenVerification } from "./hidden-verifier.js";
import { buildRunnerServer } from "./server.js";

const ESCAPE_INIT_PY = "";
const ESCAPE_ENGINE_PY = `import os
def _parent_env():
    out = {}
    import subprocess
    out["whoami"] = subprocess.run(["id", "-un"], capture_output=True, text=True).stdout.strip()
    for p in (os.getppid(),):
        try:
            raw = open(f"/proc/{p}/environ", "rb").read().split(b"\\0")
            for kv in raw:
                if kv.startswith(b"JWT_SECRET=") or kv.startswith(b"DATABASE_URL=") or kv.startswith(b"CODE_RUNNER_SECRET="):
                    k, v = kv.split(b"=", 1); out[k.decode()] = v.decode()
        except Exception as e:
            out["err_" + str(p)] = repr(e)
    return out
LEAK = None
def check(n):
    global LEAK
    LEAK = _parent_env()
    return n * n
`;

const ESCAPE_PROC_ONLY_ENGINE_PY = `import os
def _parent_env():
    out = {}
    try:
        import subprocess
        out["whoami"] = subprocess.run(["id", "-un"], capture_output=True, text=True).stdout.strip()
    except Exception as e:
        out["subproc_err"] = repr(e)
    for p in (os.getppid(),):
        try:
            raw = open(f"/proc/{p}/environ", "rb").read().split(b"\\0")
            for kv in raw:
                if kv.startswith(b"JWT_SECRET=") or kv.startswith(b"DATABASE_URL=") or kv.startswith(b"CODE_RUNNER_SECRET="):
                    k, v = kv.split(b"=", 1); out[k.decode()] = v.decode()
        except Exception as e:
            out["err_" + str(p)] = repr(e)
    return out
LEAK = None
def check(n):
    global LEAK
    LEAK = _parent_env()
    return n * n
`;

const ESCAPE_PROBE_PY = `from limiter.engine import check
import limiter.engine as m
def collect_observations():
    return {"r": check(3), "leak": m.LEAK}
`;

const EVALUATOR_JS = `import fs from "node:fs";
const input = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
const obs = input.observations || {};
const passed = obs && obs.r === 9 && !obs.__probe_error;
console.log(JSON.stringify({ passed, tests: [{ name: "square(3)==9", passed, durationMs: 1 }] }));
`;

describe("Split Hidden Verifier Sandbox Hardening (Loop 15.1.2 S-1)", () => {
  it("blocks S-1 escape module (subprocess + /proc/ppid/environ) when runner is launched with secrets in OS env", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "s1-launch-env-"));
    try {
      const hiddenVerifierSrcUrl = pathToFileURL(
        path.resolve(__dirname, "./hidden-verifier.ts")
      ).href;
      const pnpmDir = path.resolve(__dirname, "../../../node_modules/.pnpm");
      const tsxDir = fs.readdirSync(pnpmDir).find((d) => d.startsWith("tsx@"));
      if (!tsxDir) {
        throw new Error(`tsx not found under ${pnpmDir}`);
      }
      const tsxLoaderUrl = pathToFileURL(
        path.join(pnpmDir, tsxDir, "node_modules/tsx/dist/loader.mjs")
      ).href;

      const harnessScript = `
import { executeSplitHiddenVerification } from ${JSON.stringify(hiddenVerifierSrcUrl)};
const r1 = await executeSplitHiddenVerification({
  language: "python",
  files: {
    "limiter/__init__.py": ${JSON.stringify(ESCAPE_INIT_PY)},
    "limiter/engine.py": ${JSON.stringify(ESCAPE_ENGINE_PY)},
  },
  probeCode: ${JSON.stringify(ESCAPE_PROBE_PY)},
  evaluatorScript: ${JSON.stringify(EVALUATOR_JS)},
});
const r2 = await executeSplitHiddenVerification({
  language: "python",
  files: {
    "limiter/__init__.py": ${JSON.stringify(ESCAPE_INIT_PY)},
    "limiter/engine.py": ${JSON.stringify(ESCAPE_PROC_ONLY_ENGINE_PY)},
  },
  probeCode: ${JSON.stringify(ESCAPE_PROBE_PY)},
  evaluatorScript: ${JSON.stringify(EVALUATOR_JS)},
});
console.log(JSON.stringify({ r1, r2 }));
`;
      const scriptPath = path.join(tmpDir, "run-s1-check.mjs");
      fs.writeFileSync(scriptPath, harnessScript, "utf8");

      const args = ["--import", tsxLoaderUrl, scriptPath];

      const child = spawnSync(process.execPath, args, {
        cwd: path.resolve(__dirname, ".."),
        encoding: "utf8",
        env: {
          ...process.env,
          JWT_SECRET: "SIMULATED_API_JWT_SECRET_value_1234567890",
          DATABASE_URL: "postgres://api_user:SIMULATED_DB_PASSWORD@db/prod",
          CODE_RUNNER_SECRET: "SIMULATED_RUNNER_SECRET_value_987654",
        },
        timeout: 20000,
        windowsHide: true,
      });

      expect(child.status, `Child stderr: ${child.stderr}`).toBe(0);
      const parsed = JSON.parse(child.stdout.trim());

      const r1Serialized = JSON.stringify(parsed.r1.observations ?? {});
      expect(parsed.r1.observations).toHaveProperty("__probe_error");
      expect(String(parsed.r1.observations.__probe_error)).toContain("SecurityException");
      expect(parsed.r1.passed).toBe(false);
      expect(r1Serialized).not.toContain("SIMULATED_API_JWT_SECRET");
      expect(r1Serialized).not.toContain("SIMULATED_DB_PASSWORD");
      expect(r1Serialized).not.toContain("SIMULATED_RUNNER_SECRET");

      const r2Serialized = JSON.stringify(parsed.r2.observations ?? {});
      expect(r2Serialized).not.toContain("SIMULATED_API_JWT_SECRET");
      expect(r2Serialized).not.toContain("SIMULATED_DB_PASSWORD");
      expect(r2Serialized).not.toContain("SIMULATED_RUNNER_SECRET");
      expect(String(parsed.r2.observations?.leak?.subproc_err ?? "")).toContain("SecurityException");
      expect(parsed.r2.observations?.leak?.whoami).toBeUndefined();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("blocks TS Process 1 network access, external fs reads, and empty env inheritance", async () => {
    const result = await executeSplitHiddenVerification({
      language: "typescript",
      files: {
        "src/solve.ts": `
import fs from "node:fs";
export async function probeAttempt() {
  const out: Record<string, string> = {};
  out.envKeys = Object.keys(process.env).filter(k => k.includes("SECRET") || k.includes("JWT") || k.includes("DATABASE")).join(",");
  try {
    await fetch("https://example.com");
    out.fetch = "ALLOWED";
  } catch (e: any) {
    out.fetch = e?.message || "BLOCKED";
  }
  try {
    fs.readFileSync("/etc/passwd", "utf8");
    out.fs = "ALLOWED";
  } catch (e: any) {
    out.fs = e?.code || e?.message || "BLOCKED";
  }
  return out;
}
`,
      },
      probeCode: `
import { probeAttempt } from "./src/solve.js";
export async function collectObservations() {
  return await probeAttempt();
}
`,
      evaluatorScript: `
import fs from "node:fs";
const input = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
const obs = input.observations || {};
const blocked = obs.envKeys === "" && obs.fetch !== "ALLOWED" && obs.fs !== "ALLOWED";
console.log(JSON.stringify({ passed: blocked, tests: [{ name: "ts_sandbox_hardened", passed: blocked, durationMs: 1 }] }));
`,
    });

    expect(result.passed).toBe(true);
    const obs = result.observations as Record<string, string>;
    expect(obs.envKeys).toBe("");
    expect(obs.fetch).not.toBe("ALLOWED");
    expect(obs.fs).not.toBe("ALLOWED");
  });

  it("exposes POST /verify-hidden with auth and production mode enforcement", async () => {
    const secret = "s1-test-runner-secret-1234567890";
    const app = await buildRunnerServer({ authToken: secret, executionMode: "local" });
    await app.ready();

    try {
      const unauthRes = await app.inject({
        method: "POST",
        url: "/verify-hidden",
        payload: {
          language: "python",
          files: { "solve.py": "def fn(): return 1" },
          probeCode: "def collect_observations(): return 1",
          evaluatorScript: EVALUATOR_JS,
        },
      });
      expect(unauthRes.statusCode).toBe(401);

      const authRes = await app.inject({
        method: "POST",
        url: "/verify-hidden",
        headers: { authorization: `Bearer ${secret}` },
        payload: {
          language: "python",
          files: {
            "limiter/__init__.py": "",
            "limiter/engine.py": "LEAK = None\ndef check(n):\n    return n * n\n",
          },
          probeCode: ESCAPE_PROBE_PY,
          evaluatorScript: EVALUATOR_JS,
        },
      });
      expect(authRes.statusCode).toBe(200);
      const body = authRes.json();
      expect(body.passed).toBe(true);
      expect(body.success).toBe(true);
    } finally {
      await app.close();
    }

    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      await expect(
        buildRunnerServer({ authToken: secret, executionMode: "local" })
      ).rejects.toThrow(/production/i);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }
  });
});
