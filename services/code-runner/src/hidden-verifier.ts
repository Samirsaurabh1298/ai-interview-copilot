import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  SingleTestResult,
  SplitHiddenCheckRequest,
  SplitHiddenCheckResponse,
} from "@ai-copilot/contracts";
import { detectPythonBinary } from "./compilers.js";
import { prepareTranspiledJsWorkspace } from "./ts-transpiler.js";
import { materializeWorkspaceFiles, WorkspaceValidationError } from "./workspace-materializer.js";

export type { SplitHiddenCheckRequest, SplitHiddenCheckResponse };

const binaryPathCache = new Map<string, string>();

function resolveBinaryPath(binary: string): string {
  if (path.isAbsolute(binary)) return binary;
  const cached = binaryPathCache.get(binary);
  if (cached) return cached;

  try {
    const locator = process.platform === "win32" ? "where" : "which";
    const res = spawnSync(locator, [binary], {
      encoding: "utf8",
      timeout: 2000,
      windowsHide: true,
    });
    if (res.status === 0 && res.stdout) {
      const firstMatch = res.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.length > 0 && fs.existsSync(line));
      if (firstMatch) {
        binaryPathCache.set(binary, firstMatch);
        return firstMatch;
      }
    }
  } catch {
    // Fallback cleanly to raw binary name
  }

  return binary;
}

function getUnprivilegedPosixIds(): { uid: number; gid: number } | undefined {
  if (process.platform === "win32" || typeof process.getuid !== "function" || process.getuid() !== 0) {
    return undefined;
  }
  const uid = parseInt(process.env.RUNNER_PROBE_UID || "65534", 10);
  const gid = parseInt(process.env.RUNNER_PROBE_GID || "65534", 10);
  if (Number.isFinite(uid) && uid > 0 && Number.isFinite(gid) && gid > 0) {
    return { uid, gid };
  }
  return { uid: 65534, gid: 65534 };
}

function chownTreeBestEffort(targetPath: string, uid: number, gid: number): void {
  try {
    fs.chownSync(targetPath, uid, gid);
    const stat = fs.statSync(targetPath);
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(targetPath)) {
        chownTreeBestEffort(path.join(targetPath, entry), uid, gid);
      }
    }
  } catch {
    // Best-effort POSIX permission separation
  }
}

export function runHiddenSubprocess(opts: {
  binary: string;
  args: string[];
  cwd: string;
  timeoutMs: number;
  stdinData?: string;
  dropPrivileges?: boolean;
  extraChownDirs?: string[];
}): Promise<{ exitCode: number; stdout: string; stderr: string; error?: string }> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const resolvedBinary = resolveBinaryPath(opts.binary);
    const privIds = opts.dropPrivileges ? getUnprivilegedPosixIds() : undefined;
    if (privIds) {
      chownTreeBestEffort(opts.cwd, privIds.uid, privIds.gid);
      for (const dir of opts.extraChownDirs ?? []) {
        chownTreeBestEffort(dir, privIds.uid, privIds.gid);
      }
    }

    const child = spawn(resolvedBinary, opts.args, {
      cwd: opts.cwd,
      env: {},
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      ...(privIds ? { uid: privIds.uid, gid: privIds.gid } : {}),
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

function buildPythonProbeDriverSource(opts: {
  probeScriptPath: string;
  candidateWorkspacePath: string;
}): string {
  return `
import sys, os, json, builtins, importlib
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

    __probe_source = ""
    with open(${JSON.stringify(opts.probeScriptPath)}, "r", encoding="utf-8") as __pf:
        __probe_source = __pf.read()

    __json_dumps = json.dumps
    __print = builtins.print
    __realpath = os.path.realpath
    __sep = os.sep
    __cand_real = __realpath(${JSON.stringify(opts.candidateWorkspacePath)})
    __allowed_roots = [__cand_real]
    for __root in (getattr(sys, "prefix", None), getattr(sys, "base_prefix", None), getattr(sys, "exec_prefix", None)):
        if __root:
            __allowed_roots.append(__realpath(__root))
    for __sp in list(sys.path):
        if __sp:
            __allowed_roots.append(__realpath(__sp))
    __allowed_roots = tuple(dict.fromkeys(__allowed_roots))
    __O_WRONLY = getattr(os, "O_WRONLY", 1)
    __O_RDWR = getattr(os, "O_RDWR", 2)
    __O_CREAT = getattr(os, "O_CREAT", 64)
    __O_TRUNC = getattr(os, "O_TRUNC", 512)
    __O_APPEND = getattr(os, "O_APPEND", 1024)

    # === Security Sandbox Trap Layer (matches main harness + audit isolation) ===
    class BlockedSecurityModule:
        def __getattr__(self, name):
            raise RuntimeError("SecurityException: Access to network or subprocess modules is prohibited in sandbox.")

    for __mod in [
        "_socket", "socket", "ssl", "urllib", "urllib.request", "requests",
        "http", "http.client", "http2", "subprocess", "multiprocessing",
        "_posixsubprocess", "posix", "nt", "ctypes", "_ctypes",
    ]:
        sys.modules[__mod] = BlockedSecurityModule()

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
    def __safe_exit(code=0):
        if not __can_exit:
            raise RuntimeError("SecurityException: Calling sys.exit() directly inside assessment solution is prohibited.")
        __real_exit(code)
    sys.exit = __safe_exit

    def __copilot_audit(event, args):
        if event in (
            "subprocess.Popen",
            "os.system",
            "os.posix_spawn",
            "os.exec",
            "os.fork",
            "socket.connect",
            "socket.getaddrinfo",
        ):
            raise RuntimeError("SecurityException: Network or subprocess execution is prohibited in sandbox.")
        if event == "open" and len(args) >= 1 and args[0] is not None:
            __p = args[0]
            if isinstance(__p, (bytes, bytearray)):
                __p = __p.decode("utf-8", errors="replace")
            if isinstance(__p, str):
                __norm = __p.replace("\\\\", "/")
                if __norm.startswith("/proc") or __norm.startswith("/sys") or "/proc/" in __norm:
                    raise PermissionError("SecurityException: Access to /proc and /sys is prohibited in sandbox.")
                __r = __realpath(__p)
                __mode = args[1] if len(args) >= 2 and isinstance(args[1], str) else ""
                __flags = args[2] if len(args) >= 3 and isinstance(args[2], int) else 0
                __is_write = any(ch in __mode for ch in ("w", "a", "x", "+")) or bool(__flags & (__O_WRONLY | __O_RDWR | __O_CREAT | __O_TRUNC | __O_APPEND))
                if __is_write:
                    if not (__r == __cand_real or __r.startswith(__cand_real + __sep)):
                        raise PermissionError("SecurityException: File writes outside workspace are prohibited in sandbox.")
                else:
                    if not any(__r == __ar or __r.startswith(__ar + __sep) for __ar in __allowed_roots):
                        raise PermissionError("SecurityException: File reads outside workspace are prohibited in sandbox.")

    sys.addaudithook(__copilot_audit)

    __ns = {"__name__": "__probe__", "__builtins__": builtins}
    __probe_output = None
    try:
        exec(compile(__probe_source, "__copilot_probe__.py", "exec"), __ns)
        __collect = __ns.get("collect_observations")
        if callable(__collect):
            __probe_output = __collect()
    except BaseException as __exc:
        __probe_output = {"__probe_error": f"{type(__exc).__name__}: {__exc}"}
    __print(__s_bytes.decode("utf-8") + __json_dumps(__probe_output) + __e_bytes.decode("utf-8"), flush=True)
    __can_exit = True

__probe_main()
`;
}

function buildJsTsProbeHarnessSource(): string {
  return `
import fs from "node:fs";
import { pathToFileURL } from "node:url";

const __stdinLine = fs.readFileSync(0, "utf8").trim();
const __cfg = __stdinLine ? JSON.parse(__stdinLine) : {};

const __blockedNetwork = (api: string) => {
  throw new Error("SecurityException: Outbound network calls (" + api + ") are prohibited inside assessment sandbox.");
};

globalThis.fetch = (() => __blockedNetwork("fetch")) as any;
if (typeof WebSocket !== "undefined") {
  globalThis.WebSocket = function() { __blockedNetwork("WebSocket"); } as any;
}
for (const [modName, fnNames] of [
  ["node:http", ["request", "get"]],
  ["node:https", ["request", "get"]],
  ["node:http2", ["connect", "createServer"]],
  ["node:net", ["connect", "createConnection"]],
  ["node:tls", ["connect"]],
  ["node:dgram", ["createSocket"]],
  ["node:dns", ["lookup", "resolve"]],
] as const) {
  try {
    const m: any = await import(modName);
    for (const fn of fnNames) {
      if (m.default) m.default[fn] = () => __blockedNetwork(modName + "." + fn);
    }
    if (m.default?.Socket?.prototype) {
      m.default.Socket.prototype.connect = function() { __blockedNetwork("net.Socket.connect"); };
    }
    if (m.default?.TLSSocket?.prototype) {
      m.default.TLSSocket.prototype.connect = function() { __blockedNetwork("tls.TLSSocket.connect"); };
    }
  } catch {}
}

try {
  Object.defineProperty(process, "env", {
    value: Object.freeze({}),
    writable: false,
    configurable: false,
  });
} catch {}

const __realExit = process.exit.bind(process);
let __canExit = false;
process.exit = ((code?: number) => {
  if (!__canExit) {
    throw new Error("SecurityException: Calling process.exit() directly inside assessment solution is prohibited.");
  }
  return __realExit(code);
}) as any;

const __jsonStringify = JSON.stringify;
try {
  Object.freeze(Object.prototype);
  Object.freeze(Array.prototype);
  Object.freeze(JSON);
} catch {}

try {
  Object.defineProperty(process, "send", { value: undefined, writable: false, configurable: false });
  Object.defineProperty(process, "channel", { value: undefined, writable: false, configurable: false });
} catch {}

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
  console.log((__cfg.s || "") + __jsonStringify(obs) + (__cfg.e || ""));
  __canExit = true;
}
runProbe().catch((err) => {
  console.log((__cfg.s || "") + __jsonStringify({ __probe_error: String(err) }) + (__cfg.e || ""));
  __canExit = true;
  __realExit(1);
});
`;
}

export type PreparedSplitCandidateWorkspace =
  | {
      ok: true;
      language: "python" | "typescript" | "javascript";
      localBinary: string;
      localArgs: string[];
      containerCmd: string[];
      probeStdin: string;
    }
  | {
      ok: false;
      success: boolean;
      error: string;
    };

export function prepareSplitHiddenCandidateWorkspace(opts: {
  candidateDir: string;
  pyDriverDir?: string | undefined;
  req: SplitHiddenCheckRequest;
  markers: { probeStart: string; probeEnd: string };
  forContainer?: boolean;
}): PreparedSplitCandidateWorkspace {
  try {
    materializeWorkspaceFiles(opts.candidateDir, opts.req.files);
  } catch (err: unknown) {
    return {
      ok: false,
      success: false,
      error: err instanceof WorkspaceValidationError ? err.message : "Invalid workspace files",
    };
  }

  const probeStdin = JSON.stringify({ s: opts.markers.probeStart, e: opts.markers.probeEnd }) + "\n";

  if (opts.req.language === "python") {
    const pyBin = opts.forContainer ? "python3" : detectPythonBinary();
    if (!pyBin) {
      return {
        ok: false,
        success: false,
        error: "COMPILER_NOT_FOUND: Python binary not found",
      };
    }

    const probeRel = opts.req.probeEntryFile || "__copilot_probe__.py";
    const probeScriptAbs = path.join(opts.candidateDir, probeRel);
    fs.writeFileSync(probeScriptAbs, opts.req.probeCode, "utf8");

    if (opts.forContainer) {
      const driverAbs = path.join(opts.candidateDir, "__copilot_driver__.py");
      fs.writeFileSync(
        driverAbs,
        buildPythonProbeDriverSource({
          probeScriptPath: `/workspace/${probeRel.replace(/\\/g, "/")}`,
          candidateWorkspacePath: "/workspace",
        }),
        "utf8"
      );
      return {
        ok: true,
        language: "python",
        localBinary: pyBin,
        localArgs: ["-u", driverAbs],
        containerCmd: ["python3", "-u", "/workspace/__copilot_driver__.py"],
        probeStdin,
      };
    }

    const driverDir = opts.pyDriverDir ?? opts.candidateDir;
    const driverAbs = path.join(driverDir, "probe_driver.py");
    fs.writeFileSync(
      driverAbs,
      buildPythonProbeDriverSource({
        probeScriptPath: probeScriptAbs,
        candidateWorkspacePath: opts.candidateDir,
      }),
      "utf8"
    );
    return {
      ok: true,
      language: "python",
      localBinary: pyBin,
      localArgs: ["-u", driverAbs],
      containerCmd: ["python3", "-u", driverAbs],
      probeStdin,
    };
  }

  const probeEntryRel =
    opts.req.probeEntryFile ||
    (opts.req.language === "javascript" ? "__copilot_probe__.js" : "__copilot_probe__.ts");
  const relFiles = Object.keys(opts.req.files);
  const transpiled = prepareTranspiledJsWorkspace({
    tmpDir: opts.candidateDir,
    materializedRelFiles: relFiles,
    harnessCode: buildJsTsProbeHarnessSource(),
    testEntryRelFile: probeEntryRel,
    testCodeContent: opts.req.probeCode,
    language: opts.req.language,
  });
  if (!transpiled.ok) {
    return {
      ok: false,
      success: true,
      error: transpiled.diagnosticError || "Probe compilation failed",
    };
  }

  const allowedReads = transpiled.allowedReadFiles ?? [transpiled.entryMjsPath];
  const containerAllowedReads = allowedReads.map((f) => {
    const rel = path.relative(opts.candidateDir, f).replace(/\\/g, "/");
    return `/workspace/${rel}`;
  });
  const memMb = opts.req.memoryLimitMb ?? 64;

  return {
    ok: true,
    language: opts.req.language,
    localBinary: process.execPath,
    localArgs: [
      "--permission",
      ...allowedReads.map((f) => `--allow-fs-read=${f}`),
      "--disallow-code-generation-from-strings",
      "--no-addons",
      "--no-warnings",
      `--max-old-space-size=${memMb}`,
      transpiled.entryMjsPath,
    ],
    containerCmd: [
      "node",
      "--permission",
      ...containerAllowedReads.map((f) => `--allow-fs-read=${f}`),
      "--disallow-code-generation-from-strings",
      "--no-addons",
      "--no-warnings",
      `--max-old-space-size=${memMb}`,
      `/workspace/${path.relative(opts.candidateDir, transpiled.entryMjsPath).replace(/\\/g, "/")}`,
    ],
    probeStdin,
  };
}

export function parseSplitProbeObservations(
  probeStdout: string,
  markers: { probeStart: string; probeEnd: string }
): { ok: true; observations: unknown } | { ok: false; error: string } {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matches = Array.from(
    probeStdout.matchAll(new RegExp(`${esc(markers.probeStart)}(.*?)${esc(markers.probeEnd)}`, "g"))
  );
  if (matches.length !== 1 || !matches[0]?.[1]) {
    return {
      ok: false,
      error: "Probe output channel missing or tampered",
    };
  }

  try {
    return { ok: true, observations: JSON.parse(matches[0][1]) };
  } catch {
    return {
      ok: false,
      error: "Probe observations payload was invalid JSON",
    };
  }
}

export async function runSplitEvaluatorProcess(opts: {
  evalDir: string;
  observations: unknown;
  evaluatorScript: string;
  startTime: number;
}): Promise<SplitHiddenCheckResponse> {
  // Phase 2: Separate trusted evaluator process in empty evalDir (no candidate files, empty env!)
  const evalPath = path.join(opts.evalDir, "evaluator.mjs");
  fs.writeFileSync(evalPath, opts.evaluatorScript, "utf8");
  const evalRes = await runHiddenSubprocess({
    binary: process.execPath,
    args: ["--no-warnings", evalPath],
    cwd: opts.evalDir,
    timeoutMs: 5000,
    stdinData: JSON.stringify({ observations: opts.observations }) + "\n",
    dropPrivileges: false,
  });

  if (evalRes.error) {
    return {
      success: false,
      passed: false,
      tests: [],
      durationMs: Date.now() - opts.startTime,
      observations: opts.observations,
      status: "FAILURE",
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
      durationMs: Date.now() - opts.startTime,
      observations: opts.observations,
      status: allPassed ? "SUCCESS" : "FAILURE",
    };
  } catch {
    return {
      success: false,
      passed: false,
      tests: [],
      durationMs: Date.now() - opts.startTime,
      observations: opts.observations,
      status: "FAILURE",
      error: evalRes.stderr || "Trusted evaluator returned invalid verdict JSON",
    };
  }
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
    const markers = {
      probeStart: `###PROBE_${crypto.randomBytes(16).toString("hex")}_START###`,
      probeEnd: `###PROBE_${crypto.randomBytes(16).toString("hex")}_END###`,
    };

    const prepared = prepareSplitHiddenCandidateWorkspace({
      candidateDir,
      pyDriverDir,
      req,
      markers,
      forContainer: false,
    });
    if (!prepared.ok) {
      return {
        success: prepared.success,
        passed: false,
        tests: [],
        durationMs: Date.now() - startTime,
        status: "FAILURE",
        error: prepared.error,
      };
    }

    const res = await runHiddenSubprocess({
      binary: prepared.localBinary,
      args: prepared.localArgs,
      cwd: candidateDir,
      timeoutMs,
      stdinData: prepared.probeStdin,
      dropPrivileges: true,
      ...(pyDriverDir ? { extraChownDirs: [pyDriverDir] } : {}),
    });

    if (res.error || res.exitCode !== 0) {
      return {
        success: true,
        passed: false,
        tests: [],
        durationMs: Date.now() - startTime,
        status: "FAILURE",
        error: res.error || res.stderr || `Probe exited with code ${res.exitCode}`,
      };
    }

    const parsedObs = parseSplitProbeObservations(res.stdout, markers);
    if (!parsedObs.ok) {
      return {
        success: true,
        passed: false,
        tests: [],
        durationMs: Date.now() - startTime,
        status: "FAILURE",
        error: parsedObs.error,
      };
    }

    return await runSplitEvaluatorProcess({
      evalDir,
      observations: parsedObs.observations,
      evaluatorScript: req.evaluatorScript,
      startTime,
    });
  } finally {
    fs.rmSync(candidateDir, { recursive: true, force: true });
    fs.rmSync(evalDir, { recursive: true, force: true });
    if (pyDriverDir) fs.rmSync(pyDriverDir, { recursive: true, force: true });
  }
}
