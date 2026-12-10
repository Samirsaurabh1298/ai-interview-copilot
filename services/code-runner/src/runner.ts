import crypto from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  LANGUAGE_RUNTIME_PROFILES,
  type CodeValidationRequest,
  type CodeValidationResponse,
  type SingleTestResult,
} from "@ai-copilot/contracts";
import {
  materializeWorkspaceFiles,
  resolveSafeTestFilePath,
  validateAndNormalizeRelativePath,
  WorkspaceValidationError,
} from "./workspace-materializer.js";
import { prepareTranspiledJsWorkspace } from "./ts-transpiler.js";
import { executePolyglotCompiler, detectPythonBinary } from "./compilers.js";

export interface MarkerPair {
  resultsStartMarker: string;
  resultsEndMarker: string;
  ipcNonce: string;
}

export function preparePythonHarnessWorkspace(opts: {
  tmpDir: string;
  harnessDir?: string;
  request: CodeValidationRequest;
  hasFiles: boolean;
  markers?: MarkerPair;
}): { ok: true; scriptPath: string } | { ok: false; response: CodeValidationResponse } {
  const startTime = Date.now();
  const { tmpDir, harnessDir, request, hasFiles } = opts;
  const codeText = request.code ?? "";
  const scriptPath = path.join(harnessDir ?? tmpDir, "runner.py");
  let pyTestEntryAbsPath: string | null = null;

  if (hasFiles && request.entryTestFile) {
    try {
      pyTestEntryAbsPath = resolveSafeTestFilePath(tmpDir, request.entryTestFile);
      fs.writeFileSync(pyTestEntryAbsPath, request.testCode, "utf8");
    } catch (err: unknown) {
      if (err instanceof WorkspaceValidationError) {
        return {
          ok: false,
          response: {
            success: false,
            passed: false,
            exitCode: 1,
            stdout: "",
            stderr: err.message,
            durationMs: Date.now() - startTime,
            tests: [],
            sandboxed: false,
            error: err.message,
          },
        };
      }
      throw err;
    }
  }

  const candidateFilePath = path.join(tmpDir, "__candidate_code__.py");
  fs.writeFileSync(candidateFilePath, codeText, "utf8");

  // NOTE: Result markers are NEVER embedded in runner.py; they are read once from stdin
  // into closure variables, stdin is closed, and runner.py unlinks itself before candidate runs.
  const harnessCode = `
import time
import sys
import json
import os
import builtins
import importlib

# Expose materialized workspace directory on sys.path for multi-file imports
sys.path.insert(0, os.getcwd())

def __copilot_create_harness():
    __nonce_line = sys.stdin.readline().strip()
    try:
        sys.stdin.close()
    except Exception:
        pass
    try:
        os.close(0)
    except Exception:
        pass
    __parsed_nonces = json.loads(__nonce_line) if __nonce_line else {}
    del __nonce_line
    __start_marker = __parsed_nonces.get("s", "")
    __end_marker = __parsed_nonces.get("e", "")
    del __parsed_nonces

    __real_unlink = os.unlink
    try:
        if os.path.exists(__file__):
            __real_unlink(__file__)
    except Exception:
        pass

    __tests_store = []
    __append = list.append
    __perf = time.perf_counter
    __dumps = json.dumps
    __print = builtins.print
    __len = builtins.len
    __str = builtins.str
    __round = builtins.round

    def register_test(name, fn):
        __append(__tests_store, (name, fn))

    def run_all():
        results = []
        all_passed = True
        for name, fn in __tests_store:
            t0 = __perf()
            try:
                fn()
                dur = __round((__perf() - t0) * 1000, 2)
                __append(results, {"name": name, "passed": True, "durationMs": dur})
            except Exception as e:
                all_passed = False
                dur = __round((__perf() - t0) * 1000, 2)
                __append(results, {"name": name, "passed": False, "durationMs": dur, "error": __str(e)})
        __print(__start_marker + __dumps(results) + __end_marker, flush=True)
        return all_passed and __len(results) > 0

    return register_test, run_all

__copilot_register_test, __copilot_run_all = __copilot_create_harness()

# === Security Sandbox Trap Layer ===
class BlockedSecurityModule:
    def __getattr__(self, name):
        raise RuntimeError("SecurityException: Access to network or subprocess modules is prohibited in sandbox.")

for mod in [
    "_socket", "socket", "ssl", "urllib", "urllib.request", "requests",
    "http", "http.client", "http2", "subprocess", "multiprocessing",
    "_posixsubprocess", "posix", "nt", "ctypes", "_ctypes",
]:
    sys.modules[mod] = BlockedSecurityModule()

def __blocked_reload(*a, **k):
    raise RuntimeError("SecurityException: Module reloading is prohibited in sandbox.")
try:
    importlib.reload = __blocked_reload
except Exception:
    pass

try:
    os.system = lambda *a, **k: (_ for _ in ()).throw(RuntimeError("SecurityException: Process execution is prohibited."))
    os.popen = lambda *a, **k: (_ for _ in ()).throw(RuntimeError("SecurityException: Process execution is prohibited."))
    for __exec_fn in (
        "_exit", "kill", "abort",
        "execl", "execle", "execlp", "execlpe",
        "execv", "execve", "execvp", "execvpe",
        "spawnl", "spawnle", "spawnlp", "spawnlpe",
        "spawnv", "spawnve", "spawnvp", "spawnvpe",
        "fork", "forkpty",
    ):
        if hasattr(os, __exec_fn):
            setattr(os, __exec_fn, lambda *a, **k: (_ for _ in ()).throw(RuntimeError("SecurityException: Process exit or spawn is prohibited.")))
except Exception:
    pass

__real_exit = sys.exit
__can_exit = False
def safe_exit(code=0):
    if not __can_exit:
        raise RuntimeError("SecurityException: Calling sys.exit() directly inside assessment solution is prohibited.")
    __real_exit(code)
sys.exit = safe_exit

# Execute candidate code FIRST before locking test registration into namespace
with open(${JSON.stringify(candidateFilePath)}, "r", encoding="utf-8") as __cf:
    exec(compile(__cf.read(), "__candidate_code__.py", "exec"), globals())

# Bind locked test registration AFTER candidate code so def test(...) in candidate code cannot hijack it
test = __copilot_register_test

# === Test Suite ===
${pyTestEntryAbsPath
    ? `with open(${JSON.stringify(pyTestEntryAbsPath)}, "r", encoding="utf-8") as __tf:
    exec(compile(__tf.read(), ${JSON.stringify(pyTestEntryAbsPath)}, "exec"), globals())`
    : `exec(compile(${JSON.stringify(request.testCode)}, "__test_suite__.py", "exec"), globals())`
  }

__passed_ok = __copilot_run_all()
__can_exit = True
__real_exit(0 if __passed_ok else 1)
`;
  fs.writeFileSync(scriptPath, harnessCode, "utf8");
  return { ok: true, scriptPath };
}

export function prepareJsTsHarnessWorkspace(opts: {
  tmpDir: string;
  request: CodeValidationRequest;
  materializedRelFiles: string[];
  language: "typescript" | "javascript";
  markers: MarkerPair;
}): { ok: true; entryMjsPath: string } | { ok: false; response: CodeValidationResponse } {
  const startTime = Date.now();
  const { tmpDir, request, materializedRelFiles, language, markers } = opts;
  const hasFiles = materializedRelFiles.length > 0;
  const codeText = request.code ?? "";
  const hasStaticImports =
    /^\s*import\s+/m.test(codeText) || /^\s*import\s+/m.test(request.testCode);
  const useModuleImportMode =
    hasFiles && (hasStaticImports || Boolean(request.entryTestFile) || codeText.trim().length === 0);

  let testEntryRelFile: string;
  try {
    const defaultTestFile = language === "javascript" ? "__sandbox_tests__.js" : "__sandbox_tests__.ts";
    const candidateEntry = useModuleImportMode
      ? request.entryTestFile || defaultTestFile
      : defaultTestFile;
    testEntryRelFile = validateAndNormalizeRelativePath(candidateEntry, {
      allowReservedTestFile: true,
    });
    // Validate target path resolution within workspace root
    resolveSafeTestFilePath(tmpDir, testEntryRelFile);
  } catch (err: unknown) {
    if (err instanceof WorkspaceValidationError) {
      return {
        ok: false,
        response: {
          success: false,
          passed: false,
          exitCode: 1,
          stdout: "",
          stderr: err.message,
          durationMs: Date.now() - startTime,
          tests: [],
          sandboxed: false,
          error: err.message,
        },
      };
    }
    throw err;
  }

  const testCodeContent = useModuleImportMode
    ? request.testCode
    : `${codeText}\n\n${request.testCode}`;

  const harnessCode = `
// === Security Sandbox Trap Layer ===
const __ipcSend = typeof process.send === "function" ? process.send.bind(process) : null;
try {
  Object.defineProperty(process, "send", {
    value: undefined,
    writable: false,
    configurable: false,
  });
} catch {}

const __blockedNetwork = (api: string) => {
  throw new Error("SecurityException: Outbound network calls (" + api + ") are prohibited inside assessment sandbox.");
};

globalThis.fetch = (() => __blockedNetwork("fetch")) as any;
if (typeof WebSocket !== "undefined") {
  globalThis.WebSocket = function() { __blockedNetwork("WebSocket"); } as any;
}

try {
  const http = await import("node:http");
  (http.default as any).request = () => __blockedNetwork("http.request");
  (http.default as any).get = () => __blockedNetwork("http.get");
} catch {}

try {
  const http2 = await import("node:http2");
  (http2.default as any).connect = () => __blockedNetwork("http2.connect");
  (http2.default as any).createServer = () => __blockedNetwork("http2.createServer");
} catch {}

try {
  const https = await import("node:https");
  (https.default as any).request = () => __blockedNetwork("https.request");
  (https.default as any).get = () => __blockedNetwork("https.get");
} catch {}

try {
  const net = await import("node:net");
  (net.default as any).connect = () => __blockedNetwork("net.connect");
  (net.default as any).createConnection = () => __blockedNetwork("net.createConnection");
  (net.default as any).Socket.prototype.connect = function() { __blockedNetwork("net.Socket.connect"); };
} catch {}

try {
  const tls = await import("node:tls");
  (tls.default as any).connect = () => __blockedNetwork("tls.connect");
  (tls.default as any).TLSSocket.prototype.connect = function() { __blockedNetwork("tls.TLSSocket.connect"); };
} catch {}

try {
  const dgram = await import("node:dgram");
  (dgram.default as any).createSocket = () => __blockedNetwork("dgram.createSocket");
} catch {}

try {
  const dns = await import("node:dns");
  (dns.default as any).lookup = () => __blockedNetwork("dns.lookup");
  (dns.default as any).resolve = () => __blockedNetwork("dns.resolve");
  if ((dns.default as any).promises) {
    (dns.default as any).promises.lookup = () => __blockedNetwork("dns.promises.lookup");
    (dns.default as any).promises.resolve = () => __blockedNetwork("dns.promises.resolve");
  }
} catch {}

// Prevent candidate code from hijacking process.exit before test suite finishes
const __realProcessExit = process.exit.bind(process);
let __canExit = false;
process.exit = ((code?: number) => {
  if (!__canExit) {
    throw new Error("SecurityException: Calling process.exit() directly inside assessment solution is prohibited.");
  }
  return __realProcessExit(code);
}) as any;

const __arrayPush = Function.prototype.call.bind(Array.prototype.push);
const __jsonStringify = JSON.stringify;
const __perfNow = performance.now.bind(performance);
const __ipcNonce = ${JSON.stringify(markers.ipcNonce)};
try {
  Object.freeze(Object.prototype);
  Object.freeze(Array.prototype);
  Object.freeze(JSON);
} catch {}

const __tests: { name: string; fn: () => void | Promise<void> }[] = [];
const __registerTest = (name: string, fn: () => void | Promise<void>) => {
  __arrayPush(__tests, { name, fn });
};
Object.defineProperty(globalThis, "test", {
  value: __registerTest,
  writable: false,
  configurable: false,
});

// === Isolated Test Module Import & Execution ===
async function run() {
  const { pathToFileURL } = await import("node:url");
  await import(pathToFileURL("__SANDBOX_TEST_ENTRY_PATH__").href);
  const results: any[] = [];
  let allPassed = true;
  for (let i = 0; i < __tests.length; i++) {
    const t = __tests[i]!;
    const start = __perfNow();
    try {
      await t.fn();
      __arrayPush(results, { name: t.name, passed: true, durationMs: Math.round(__perfNow() - start) });
    } catch (err) {
      allPassed = false;
      __arrayPush(results, {
        name: t.name,
        passed: false,
        durationMs: Math.round(__perfNow() - start),
        error: err instanceof Error ? err.message : String(err)
      });
    }
  }
  if (__ipcSend) {
    __ipcSend({ type: "COPILOT_TEST_RESULTS", nonce: __ipcNonce, results });
  } else {
    console.log(${JSON.stringify(markers.resultsStartMarker)} + __jsonStringify(results) + ${JSON.stringify(markers.resultsEndMarker)});
  }
  __canExit = true;
  __realProcessExit(allPassed && results.length > 0 ? 0 : 1);
}

run().catch((err) => {
  console.error(err);
  __canExit = true;
  __realProcessExit(1);
});
`;

  const transpileResult = prepareTranspiledJsWorkspace({
    tmpDir,
    materializedRelFiles,
    harnessCode,
    testEntryRelFile,
    testCodeContent,
    language,
  });

  if (!transpileResult.ok) {
    return {
      ok: false,
      response: {
        success: true,
        passed: false,
        exitCode: 1,
        stdout: "",
        stderr: transpileResult.diagnosticError ?? "TypeScript syntax compilation failed.",
        durationMs: Date.now() - startTime,
        tests: [],
        sandboxed: false,
        error: transpileResult.diagnosticError ?? "TypeScript syntax compilation failed.",
      },
    };
  }

  return { ok: true, entryMjsPath: transpileResult.entryMjsPath };
}

export function parseMarkerResults(
  stdout: string,
  markers: MarkerPair,
  exitCode?: number
): { tests: SingleTestResult[]; cleanedStdout: string; tamperRejected?: boolean } {
  const escapedStart = markers.resultsStartMarker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const escapedEnd = markers.resultsEndMarker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const globalRegex = new RegExp(`${escapedStart}(.*?)${escapedEnd}`, "g");
  const matches = Array.from(stdout.matchAll(globalRegex));
  const cleanedStdout = stdout.replace(globalRegex, "").trim();

  if (matches.length !== 1) {
    return {
      tests: [],
      cleanedStdout,
      tamperRejected: matches.length > 1,
    };
  }

  let tests: SingleTestResult[] = [];
  const rawPayload = matches[0]?.[1];
  if (rawPayload) {
    try {
      const parsed = JSON.parse(rawPayload);
      if (Array.isArray(parsed)) {
        tests = parsed;
      }
    } catch {
      return { tests: [], cleanedStdout, tamperRejected: true };
    }
  }

  // Enforce strict exit-code <-> test result agreement:
  // exitCode === 0 requires non-empty passing suite; non-zero exitCode cannot report all-passed.
  if (exitCode !== undefined && tests.length > 0) {
    const allPassed = tests.every((t) => t.passed);
    if ((exitCode === 0 && !allPassed) || (exitCode !== 0 && allPassed)) {
      return { tests: [], cleanedStdout, tamperRejected: true };
    }
  }

  return {
    tests,
    cleanedStdout,
  };
}

export async function executeCodeInSandbox(
  request: CodeValidationRequest
): Promise<CodeValidationResponse> {
  const startTime = Date.now();
  const lang = (request.language || "typescript").toLowerCase().trim();

  // Compiled polyglot languages must run through real toolchains (never heuristic brace checks)
  if (lang === "go" || lang === "java" || lang === "cpp" || lang === "rust") {
    const profile =
      LANGUAGE_RUNTIME_PROFILES[lang as keyof typeof LANGUAGE_RUNTIME_PROFILES];
    return executePolyglotCompiler(request, profile);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-copilot-sandbox-"));
  let pyHarnessDir: string | undefined;

  try {
    let scriptPath: string;
    let binary: string;
    let args: string[];
    let useIpc = false;
    let stdinData: string | undefined;

    const hasFiles = Boolean(request.files && Object.keys(request.files).length > 0);
    const resultNonce = crypto.randomBytes(16).toString("hex");
    const ipcNonce = crypto.randomBytes(16).toString("hex");
    const markers: MarkerPair = {
      resultsStartMarker: `###RESULTS_${resultNonce}_START###`,
      resultsEndMarker: `###RESULTS_${resultNonce}_END###`,
      ipcNonce,
    };
    let materializedRelFiles: string[] = [];

    if (hasFiles && request.files) {
      try {
        materializedRelFiles = materializeWorkspaceFiles(tmpDir, request.files);
      } catch (err: unknown) {
        if (err instanceof WorkspaceValidationError) {
          return {
            success: false,
            passed: false,
            exitCode: 1,
            stdout: "",
            stderr: err.message,
            durationMs: Date.now() - startTime,
            tests: [],
            sandboxed: false,
            error: err.message,
          };
        }
        throw err;
      }
    }

    if (lang === "javascript" || lang === "typescript") {
      const prepared = prepareJsTsHarnessWorkspace({
        tmpDir,
        request,
        materializedRelFiles,
        language: lang as "typescript" | "javascript",
        markers,
      });
      if (!prepared.ok) {
        return prepared.response;
      }
      scriptPath = prepared.entryMjsPath;
      binary = process.execPath;
      useIpc = true;
      args = [
        "--permission",
        `--allow-fs-read=${tmpDir}`,
        `--allow-fs-write=${tmpDir}`,
        "--disallow-code-generation-from-strings",
        "--no-addons",
        "--no-warnings",
        `--max-old-space-size=${request.memoryLimitMb || 64}`,
        scriptPath,
      ];
    } else if (lang === "python") {
      const pythonBinary = detectPythonBinary();
      if (!pythonBinary) {
        return {
          success: false,
          passed: false,
          exitCode: 127,
          stdout: "",
          stderr:
            "COMPILER_NOT_FOUND: Python runtime ('python3' / 'python') is not installed in current execution environment.",
          durationMs: Date.now() - startTime,
          tests: [],
          sandboxed: false,
          error: "COMPILER_NOT_FOUND: Python binary not found",
        };
      }
      pyHarnessDir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-copilot-py-harness-"));
      const prepared = preparePythonHarnessWorkspace({
        tmpDir,
        harnessDir: pyHarnessDir,
        request,
        hasFiles,
        markers,
      });
      if (!prepared.ok) {
        return prepared.response;
      }
      scriptPath = prepared.scriptPath;
      binary = pythonBinary;
      args = ["-u", scriptPath];
      stdinData =
        JSON.stringify({ s: markers.resultsStartMarker, e: markers.resultsEndMarker }) + "\n";
    } else {
      throw new Error(`Unsupported sandbox language: ${request.language}`);
    }

    const executionResult = await runProcessIsolated({
      binary,
      args,
      cwd: tmpDir,
      timeoutMs: request.timeoutMs,
      useIpc,
      expectedIpcNonce: ipcNonce,
      ...(stdinData !== undefined ? { stdinData } : {}),
      env: {
        PATH: process.env.PATH || "",
        NODE_ENV: "test",
        PYTHONIOENCODING: "utf-8",
      },
    });

    const durationMs = Date.now() - startTime;
    const parsedFromMarker = parseMarkerResults(
      executionResult.stdout,
      markers,
      executionResult.exitCode
    );
    const tests: SingleTestResult[] = useIpc
      ? executionResult.ipcResults ?? []
      : parsedFromMarker.tests;

    const allTestsPassed =
      !parsedFromMarker.tamperRejected &&
      tests.length > 0 &&
      tests.every((t) => t.passed);

    return {
      success: true,
      passed: executionResult.exitCode === 0 && allTestsPassed,
      exitCode: executionResult.exitCode,
      stdout: parsedFromMarker.cleanedStdout,
      stderr: executionResult.stderr.trim(),
      durationMs,
      tests,
      sandboxed: false,
      error: executionResult.error,
    };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore temporary cleanup errors
    }
    if (pyHarnessDir) {
      try {
        fs.rmSync(pyHarnessDir, { recursive: true, force: true });
      } catch {
        // Ignore temporary cleanup errors
      }
    }
  }
}

interface ProcessResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  ipcResults?: SingleTestResult[];
  error?: string;
}

function runProcessIsolated(opts: {
  binary: string;
  args: string[];
  cwd: string;
  timeoutMs: number;
  env: NodeJS.ProcessEnv;
  useIpc?: boolean;
  expectedIpcNonce?: string;
  stdinData?: string;
}): Promise<ProcessResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let killedByTimeout = false;
    let ipcResults: SingleTestResult[] | undefined;

    const stdinMode = opts.stdinData !== undefined ? "pipe" : "ignore";
    const child = spawn(opts.binary, opts.args, {
      cwd: opts.cwd,
      env: opts.env,
      stdio: opts.useIpc ? [stdinMode, "pipe", "pipe", "ipc"] : [stdinMode, "pipe", "pipe"],
      windowsHide: true,
    });

    if (opts.stdinData !== undefined && child.stdin) {
      child.stdin.write(opts.stdinData);
      child.stdin.end();
    }

    const timer = setTimeout(() => {
      killedByTimeout = true;
      try {
        child.kill("SIGKILL");
      } catch {
        // Process might have terminated
      }
    }, opts.timeoutMs);

    if (opts.useIpc) {
      child.on("message", (msg: unknown) => {
        if (
          msg &&
          typeof msg === "object" &&
          (msg as { type?: unknown }).type === "COPILOT_TEST_RESULTS" &&
          (!opts.expectedIpcNonce ||
            (msg as { nonce?: unknown }).nonce === opts.expectedIpcNonce) &&
          Array.isArray((msg as { results?: unknown }).results)
        ) {
          ipcResults = (msg as { results: SingleTestResult[] }).results;
        }
      });
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < 65536) {
        stdout += chunk.toString("utf8");
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 65536) {
        stderr += chunk.toString("utf8");
      }
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({
        exitCode: 1,
        stdout,
        stderr: stderr || err.message,
        ...(ipcResults ? { ipcResults } : {}),
        error: `Failed to spawn runner process: ${err.message}`,
      });
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      if (killedByTimeout) {
        resolve({
          exitCode: 124,
          stdout,
          stderr: stderr + "\nProcess timed out and was killed by sandbox watchdog.",
          ...(ipcResults ? { ipcResults } : {}),
          error: `Execution timed out after ${opts.timeoutMs}ms`,
        });
      } else {
        resolve({
          exitCode: code ?? 0,
          stdout,
          stderr,
          ...(ipcResults ? { ipcResults } : {}),
        });
      }
    });
  });
}

