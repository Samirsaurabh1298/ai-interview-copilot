import crypto from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SingleTestResult } from "@ai-copilot/contracts";
import { detectPythonBinary } from "./compilers.js";
import { prepareTranspiledJsWorkspace } from "./ts-transpiler.js";
import { materializeWorkspaceFiles, WorkspaceValidationError } from "./workspace-materializer.js";

export interface SplitHiddenCheckRequest {
  language: "typescript" | "javascript" | "python";
  files: Record<string, string>;
  /**
   * Untrusted probe code executed in Process 1 alongside candidate modules.
   * Must ONLY invoke candidate functions with server inputs and return serializable
   * JSON observations — NEVER include expected values, assertions, or verdict logic.
   */
  probeCode: string;
  probeEntryFile?: string;
  /**
   * Trusted comparator script executed in an isolated Process 2 (with ZERO candidate
   * modules or candidate filesystem access). Receives JSON `{ observations }` on stdin
   * and prints JSON `{ tests: SingleTestResult[], passed: boolean }` to stdout.
   */
  evaluatorScript: string;
  timeoutMs?: number;
  memoryLimitMb?: number;
}

export interface SplitHiddenCheckResponse {
  success: boolean;
  passed: boolean;
  tests: SingleTestResult[];
  durationMs: number;
  observations?: unknown;
  error?: string;
}

function runSubprocess(opts: {
  binary: string;
  args: string[];
  cwd: string;
  timeoutMs: number;
  stdinData?: string;
}): Promise<{ exitCode: number; stdout: string; stderr: string; error?: string }> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const child = spawn(opts.binary, opts.args, {
      cwd: opts.cwd,
      env: {
        PATH: process.env.PATH || "",
        NODE_ENV: "test",
        PYTHONIOENCODING: "utf-8",
      },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    if (opts.stdinData !== undefined && child.stdin) {
      child.stdin.write(opts.stdinData);
      child.stdin.end();
    } else if (child.stdin) {
      child.stdin.end();
    }

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore
      }
    }, opts.timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < 131072) stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 65536) stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ exitCode: 1, stdout, stderr: stderr || err.message, error: err.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) {
        resolve({ exitCode: 124, stdout, stderr, error: `Timed out after ${opts.timeoutMs}ms` });
      } else {
        resolve({ exitCode: code ?? 1, stdout, stderr });
      }
    });
  });
}

/**
 * R-1 Structural Split Verifier:
 * - Process 1 runs candidate code + server input probe ONLY (zero expected values or verdict channel).
 * - Process 2 runs trusted comparator script in a separate empty directory against observations.
 */
export async function executeSplitHiddenVerification(
  req: SplitHiddenCheckRequest
): Promise<SplitHiddenCheckResponse> {
  const startTime = Date.now();
  const timeoutMs = req.timeoutMs ?? 8000;
  const candidateDir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-copilot-probe-"));
  const evalDir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-copilot-eval-"));
  const pyDriverDir =
    req.language === "python"
      ? fs.mkdtempSync(path.join(os.tmpdir(), "ai-copilot-pyprobe-"))
      : undefined;

  try {
    try {
      materializeWorkspaceFiles(candidateDir, req.files);
    } catch (err: unknown) {
      return {
        success: false,
        passed: false,
        tests: [],
        durationMs: Date.now() - startTime,
        error: err instanceof WorkspaceValidationError ? err.message : "Invalid workspace files",
      };
    }

    const probeStart = `###PROBE_${crypto.randomBytes(16).toString("hex")}_START###`;
    const probeEnd = `###PROBE_${crypto.randomBytes(16).toString("hex")}_END###`;

    let probeStdout = "";
    let probeStderr = "";
    let probeExit = 1;
    let probeErr: string | undefined;

    if (req.language === "python") {
      const pyBin = detectPythonBinary();
      if (!pyBin || !pyDriverDir) {
        return {
          success: false,
          passed: false,
          tests: [],
          durationMs: Date.now() - startTime,
          error: "COMPILER_NOT_FOUND: Python binary not found",
        };
      }
      const probeScriptAbs = path.join(candidateDir, req.probeEntryFile || "__copilot_probe__.py");
      fs.writeFileSync(probeScriptAbs, req.probeCode, "utf8");

      const driverAbs = path.join(pyDriverDir, "probe_driver.py");
      const driverSource = `
import sys, os, json, builtins
sys.path.insert(0, os.getcwd())

def __probe_main():
    __line = sys.stdin.readline().strip()
    try:
        sys.stdin.close()
    except Exception:
        pass
    try:
        os.close(0)
    except Exception:
        pass
    __cfg = json.loads(__line) if __line else {}
    __s_bytes = __cfg.get("s", "").encode("utf-8")
    __e_bytes = __cfg.get("e", "").encode("utf-8")
    del __line, __cfg
    try:
        if os.path.exists(__file__):
            os.unlink(__file__)
    except Exception:
        pass
    __ns = {"__name__": "__probe__", "__builtins__": builtins}
    __probe_output = None
    try:
        with open(${JSON.stringify(probeScriptAbs)}, "r", encoding="utf-8") as __pf:
            exec(compile(__pf.read(), "__copilot_probe__.py", "exec"), __ns)
        __collect = __ns.get("collect_observations")
        if callable(__collect):
            __probe_output = __collect()
    except BaseException as __exc:
        __probe_output = {"__probe_error": f"{type(__exc).__name__}: {__exc}"}
    builtins.print(__s_bytes.decode("utf-8") + json.dumps(__probe_output) + __e_bytes.decode("utf-8"), flush=True)

__probe_main()
`;
      fs.writeFileSync(driverAbs, driverSource, "utf8");
      const res = await runSubprocess({
        binary: pyBin,
        args: ["-u", driverAbs],
        cwd: candidateDir,
        timeoutMs,
        stdinData: JSON.stringify({ s: probeStart, e: probeEnd }) + "\n",
      });
      probeStdout = res.stdout;
      probeStderr = res.stderr;
      probeExit = res.exitCode;
      probeErr = res.error;
    } else {
      const probeEntryRel =
        req.probeEntryFile ||
        (req.language === "javascript" ? "__copilot_probe__.js" : "__copilot_probe__.ts");
      const harnessSource = `
import fs from "node:fs";
import { pathToFileURL } from "node:url";
const __stdinLine = fs.readFileSync(0, "utf8").trim();
const __cfg = __stdinLine ? JSON.parse(__stdinLine) : {};
async function runProbe() {
  let obs: unknown = null;
  try {
    const mod = await import(pathToFileURL("__SANDBOX_TEST_ENTRY_PATH__").href);
    if (typeof mod.collectObservations === "function") {
      obs = await mod.collectObservations();
    } else {
      obs = { __probe_error: "Missing collectObservations() export" };
    }
  } catch (err: any) {
    obs = { __probe_error: err instanceof Error ? err.message : String(err) };
  }
  console.log((__cfg.s || "") + JSON.stringify(obs) + (__cfg.e || ""));
}
runProbe().catch((err) => {
  console.log((__cfg.s || "") + JSON.stringify({ __probe_error: String(err) }) + (__cfg.e || ""));
  process.exit(1);
});
`;
      const relFiles = Object.keys(req.files);
      const transpiled = prepareTranspiledJsWorkspace({
        tmpDir: candidateDir,
        materializedRelFiles: relFiles,
        harnessCode: harnessSource,
        testEntryRelFile: probeEntryRel,
        testCodeContent: req.probeCode,
        language: req.language,
      });
      if (!transpiled.ok) {
        return {
          success: true,
          passed: false,
          tests: [],
          durationMs: Date.now() - startTime,
          error: transpiled.diagnosticError || "Probe compilation failed",
        };
      }
      const allowedReads = transpiled.allowedReadFiles ?? [transpiled.entryMjsPath];
      const res = await runSubprocess({
        binary: process.execPath,
        args: [
          "--permission",
          ...allowedReads.map((f) => `--allow-fs-read=${f}`),
          "--disallow-code-generation-from-strings",
          "--no-addons",
          "--no-warnings",
          `--max-old-space-size=${req.memoryLimitMb ?? 64}`,
          transpiled.entryMjsPath,
        ],
        cwd: candidateDir,
        timeoutMs,
        stdinData: JSON.stringify({ s: probeStart, e: probeEnd }) + "\n",
      });
      probeStdout = res.stdout;
      probeStderr = res.stderr;
      probeExit = res.exitCode;
      probeErr = res.error;
    }

    if (probeErr || probeExit !== 0) {
      return {
        success: true,
        passed: false,
        tests: [],
        durationMs: Date.now() - startTime,
        error: probeErr || probeStderr || `Probe exited with code ${probeExit}`,
      };
    }

    const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const matches = Array.from(
      probeStdout.matchAll(new RegExp(`${esc(probeStart)}(.*?)${esc(probeEnd)}`, "g"))
    );
    if (matches.length !== 1 || !matches[0]?.[1]) {
      return {
        success: true,
        passed: false,
        tests: [],
        durationMs: Date.now() - startTime,
        error: "Probe output channel missing or tampered",
      };
    }

    let observations: unknown;
    try {
      observations = JSON.parse(matches[0][1]);
    } catch {
      return {
        success: true,
        passed: false,
        tests: [],
        durationMs: Date.now() - startTime,
        error: "Probe observations payload was invalid JSON",
      };
    }

    // Phase 2: Separate trusted evaluator process in empty evalDir (no candidate files!)
    const evalPath = path.join(evalDir, "evaluator.mjs");
    fs.writeFileSync(evalPath, req.evaluatorScript, "utf8");
    const evalRes = await runSubprocess({
      binary: process.execPath,
      args: ["--no-warnings", evalPath],
      cwd: evalDir,
      timeoutMs: 5000,
      stdinData: JSON.stringify({ observations }) + "\n",
    });

    if (evalRes.error) {
      return {
        success: false,
        passed: false,
        tests: [],
        durationMs: Date.now() - startTime,
        observations,
        error: evalRes.error,
      };
    }

    try {
      const verdict = JSON.parse(evalRes.stdout.trim()) as {
        passed: boolean;
        tests: SingleTestResult[];
      };
      const allPassed =
        Boolean(verdict.passed) &&
        Array.isArray(verdict.tests) &&
        verdict.tests.length > 0 &&
        verdict.tests.every((t) => t.passed);
      return {
        success: true,
        passed: allPassed,
        tests: Array.isArray(verdict.tests) ? verdict.tests : [],
        durationMs: Date.now() - startTime,
        observations,
      };
    } catch {
      return {
        success: false,
        passed: false,
        tests: [],
        durationMs: Date.now() - startTime,
        observations,
        error: evalRes.stderr || "Trusted evaluator returned invalid verdict JSON",
      };
    }
  } finally {
    fs.rmSync(candidateDir, { recursive: true, force: true });
    fs.rmSync(evalDir, { recursive: true, force: true });
    if (pyDriverDir) fs.rmSync(pyDriverDir, { recursive: true, force: true });
  }
}
