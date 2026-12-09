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
}

export function preparePythonHarnessWorkspace(opts: {
  tmpDir: string;
  request: CodeValidationRequest;
  hasFiles: boolean;
  markers: MarkerPair;
}): { ok: true; scriptPath: string } | { ok: false; response: CodeValidationResponse } {
  const startTime = Date.now();
  const { tmpDir, request, hasFiles, markers } = opts;
  const codeText = request.code ?? "";
  const scriptPath = path.join(tmpDir, "runner.py");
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
            sandboxed: true,
            error: err.message,
          },
        };
      }
      throw err;
    }
  }

  const harnessCode = `
import time
import sys
import json
import os

# Expose materialized workspace directory on sys.path for multi-file imports
sys.path.insert(0, os.getcwd())

# === Security Sandbox Trap Layer ===
class BlockedSecurityModule:
    def __getattr__(self, name):
        raise RuntimeError("SecurityException: Access to network or subprocess modules is prohibited in sandbox.")

for mod in ["_socket", "socket", "ssl", "urllib", "urllib.request", "requests", "http", "http.client", "http2", "subprocess", "multiprocessing"]:
    sys.modules[mod] = BlockedSecurityModule()

try:
    os.system = lambda *a, **k: (_ for _ in ()).throw(RuntimeError("SecurityException: Process execution is prohibited."))
    os.popen = lambda *a, **k: (_ for _ in ()).throw(RuntimeError("SecurityException: Process execution is prohibited."))
    for __exec_fn in ("execl", "execle", "execlp", "execlpe", "execv", "execve", "execvp", "execvpe", "spawnl", "spawnle", "spawnlp", "spawnlpe", "spawnv", "spawnve", "spawnvp", "spawnvpe", "fork", "forkpty"):
        if hasattr(os, __exec_fn):
            setattr(os, __exec_fn, lambda *a, **k: (_ for _ in ()).throw(RuntimeError("SecurityException: Process execution is prohibited.")))
except Exception:
    pass

__real_exit = sys.exit
__can_exit = False
def safe_exit(code=0):
    if not __can_exit:
        raise RuntimeError("SecurityException: Calling sys.exit() directly inside assessment solution is prohibited.")
    __real_exit(code)
sys.exit = safe_exit

__tests = []
def test(name, fn):
    __tests.append((name, fn))

# === Candidate Code ===
${codeText}

# === Test Suite ===
${pyTestEntryAbsPath
    ? `with open(${JSON.stringify(pyTestEntryAbsPath)}, "r", encoding="utf-8") as __tf:
    exec(compile(__tf.read(), ${JSON.stringify(pyTestEntryAbsPath)}, "exec"), globals())`
    : request.testCode
  }

# === Test Execution Harness ===
results = []
all_passed = True

for name, fn in __tests:
    start = time.perf_counter()
    try:
        fn()
        dur = round((time.perf_counter() - start) * 1000, 2)
        results.append({"name": name, "passed": True, "durationMs": dur})
    except Exception as e:
        all_passed = False
        dur = round((time.perf_counter() - start) * 1000, 2)
        results.append({"name": name, "passed": False, "durationMs": dur, "error": str(e)})

print(${JSON.stringify(markers.resultsStartMarker)} + json.dumps(results) + ${JSON.stringify(markers.resultsEndMarker)})
__can_exit = True
sys.exit(0 if (all_passed and len(results) > 0) else 1)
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
          sandboxed: true,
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

const __tests: { name: string; fn: () => void | Promise<void> }[] = [];
const __registerTest = (name: string, fn: () => void | Promise<void>) => {
  __tests.push({ name, fn });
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
  for (const t of __tests) {
    const start = performance.now();
    try {
      await t.fn();
      results.push({ name: t.name, passed: true, durationMs: Math.round(performance.now() - start) });
    } catch (err) {
      allPassed = false;
      results.push({
        name: t.name,
        passed: false,
        durationMs: Math.round(performance.now() - start),
        error: err instanceof Error ? err.message : String(err)
      });
    }
  }
  if (__ipcSend) {
    __ipcSend({ type: "COPILOT_TEST_RESULTS", results });
  } else {
    console.log(${JSON.stringify(markers.resultsStartMarker)} + JSON.stringify(results) + ${JSON.stringify(markers.resultsEndMarker)});
  }
  __canExit = true;
  process.exit(allPassed && results.length > 0 ? 0 : 1);
}

run().catch((err) => {
  console.error(err);
  __canExit = true;
  process.exit(1);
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
        sandboxed: true,
        error: transpileResult.diagnosticError ?? "TypeScript syntax compilation failed.",
      },
    };
  }

  return { ok: true, entryMjsPath: transpileResult.entryMjsPath };
}

export function parseMarkerResults(
  stdout: string,
  markers: MarkerPair
): { tests: SingleTestResult[]; cleanedStdout: string } {
  let tests: SingleTestResult[] = [];
  const escapedStart = markers.resultsStartMarker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const escapedEnd = markers.resultsEndMarker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const markerRegex = new RegExp(`${escapedStart}(.*?)${escapedEnd}`);
  const match = stdout.match(markerRegex);
  if (match && match[1]) {
    try {
      tests = JSON.parse(match[1]);
    } catch {
      // Fallback if parsing fails
    }
  }
  return {
    tests,
    cleanedStdout: stdout.replace(markerRegex, "").trim(),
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

  try {
    let scriptPath: string;
    let binary: string;
    let args: string[];
    let useIpc = false;

    const hasFiles = Boolean(request.files && Object.keys(request.files).length > 0);
    const resultNonce = crypto.randomBytes(16).toString("hex");
    const markers: MarkerPair = {
      resultsStartMarker: `###RESULTS_${resultNonce}_START###`,
      resultsEndMarker: `###RESULTS_${resultNonce}_END###`,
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
            sandboxed: true,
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
          sandboxed: true,
          error: "COMPILER_NOT_FOUND: Python binary not found",
        };
      }
      const prepared = preparePythonHarnessWorkspace({
        tmpDir,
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
    } else {
      throw new Error(`Unsupported sandbox language: ${request.language}`);
    }

    const executionResult = await runProcessIsolated({
      binary,
      args,
      cwd: tmpDir,
      timeoutMs: request.timeoutMs,
      useIpc,
      env: {
        PATH: process.env.PATH || "",
        NODE_ENV: "test",
        PYTHONIOENCODING: "utf-8",
      },
    });

    const durationMs = Date.now() - startTime;
    const parsedFromMarker = parseMarkerResults(executionResult.stdout, markers);
    const tests: SingleTestResult[] = useIpc
      ? executionResult.ipcResults ?? []
      : parsedFromMarker.tests;

    const allTestsPassed = tests.length > 0 && tests.every((t) => t.passed);

    return {
      success: true,
      passed: executionResult.exitCode === 0 && allTestsPassed,
      exitCode: executionResult.exitCode,
      stdout: parsedFromMarker.cleanedStdout,
      stderr: executionResult.stderr.trim(),
      durationMs,
      tests,
      sandboxed: true,
      error: executionResult.error,
    };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore temporary cleanup errors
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
}): Promise<ProcessResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let killedByTimeout = false;
    let ipcResults: SingleTestResult[] | undefined;

    const child = spawn(opts.binary, opts.args, {
      cwd: opts.cwd,
      env: opts.env,
      stdio: opts.useIpc ? ["ignore", "pipe", "pipe", "ipc"] : ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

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

