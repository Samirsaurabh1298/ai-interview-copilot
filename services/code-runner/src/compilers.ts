import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import type {
  CodeValidationRequest,
  CodeValidationResponse,
  SingleTestResult,
  LanguageRuntimeProfile,
} from "@ai-copilot/contracts";
import {
  materializeWorkspaceFiles,
  resolveSafeTestFilePath,
  validateAndNormalizeRelativePath,
  WorkspaceValidationError,
} from "./workspace-materializer.js";

export function executePolyglotCompiler(
  request: CodeValidationRequest,
  profile: LanguageRuntimeProfile
): CodeValidationResponse {
  const lang = request.language.toLowerCase().trim();
  const startTime = Date.now();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `ai-copilot-compiler-${lang}-`));

  try {
    switch (lang) {
      case "go":
        return executeGoCompiler(request, profile, tmpDir, startTime);
      case "java":
        return executeJavaCompiler(request, profile, tmpDir, startTime);
      case "cpp":
        return executeCppCompiler(request, profile, tmpDir, startTime);
      case "rust":
        return executeRustCompiler(request, profile, tmpDir, startTime);
      default:
        return {
          success: false,
          passed: false,
          exitCode: 1,
          stdout: "",
          stderr: `Unsupported compiler language: ${request.language}`,
          durationMs: Date.now() - startTime,
          tests: [],
          sandboxed: false,
          error: `Unsupported compiler language: ${request.language}`,
        };
    }
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}

// 1. Go Compiler Runner (go test)
export function prepareGoWorkspace(
  tmpDir: string,
  request: CodeValidationRequest
): CodeValidationResponse | null {
  const startTime = Date.now();
  const hasFiles = Boolean(request.files && Object.keys(request.files).length > 0);
  if (hasFiles && request.files) {
    try {
      materializeWorkspaceFiles(tmpDir, request.files);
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

  if (!fs.existsSync(path.join(tmpDir, "go.mod"))) {
    fs.writeFileSync(
      path.join(tmpDir, "go.mod"),
      "module solution\n\ngo 1.23\n",
      "utf8"
    );
  }

  if (!hasFiles && request.code) {
    fs.writeFileSync(path.join(tmpDir, "solution.go"), request.code, "utf8");
  }

  if (request.entryTestFile) {
    try {
      const normalized = validateAndNormalizeRelativePath(request.entryTestFile, {
        allowReservedTestFile: true,
      });
      const testAbs = resolveSafeTestFilePath(tmpDir, normalized);
      fs.writeFileSync(testAbs, request.testCode, "utf8");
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
  } else if (request.testCode.trim()) {
    fs.writeFileSync(path.join(tmpDir, "solution_test.go"), request.testCode, "utf8");
  }

  return null;
}

export function parseGoTestOutput(stdout: string): SingleTestResult[] {
  const tests: SingleTestResult[] = [];
  for (const line of stdout.split("\n")) {
    const match = line.match(/^--- (PASS|FAIL):\s+(\S+)\s+\(([\d.]+)s\)/);
    if (match && match[1] && match[2] && match[3]) {
      const passed = match[1] === "PASS";
      const name = match[2];
      const dur = Math.round(parseFloat(match[3]) * 1000);
      tests.push({
        name,
        passed,
        durationMs: dur,
        ...(passed ? {} : { error: "Test assertion failed" }),
      });
    }
  }
  return tests;
}

function executeGoCompiler(
  request: CodeValidationRequest,
  profile: LanguageRuntimeProfile,
  tmpDir: string,
  startTime: number
): CodeValidationResponse {
  // Check if go compiler binary exists
  const hasGo = checkBinaryExists("go");
  if (!hasGo) {
    return {
      success: false,
      passed: false,
      exitCode: 127,
      stdout: "",
      stderr: "COMPILER_NOT_FOUND: Go compiler toolchain ('go') is not installed in current execution environment.",
      durationMs: Date.now() - startTime,
      tests: [],
      sandboxed: false,
      error: "COMPILER_NOT_FOUND: 'go' binary not found",
    };
  }

  const prepError = prepareGoWorkspace(tmpDir, request);
  if (prepError) {
    return prepError;
  }

  // Run go test -v ./... with network disabled (GOPROXY=off)
  const run = spawnSync("go", ["test", "-v", "./..."], {
    cwd: tmpDir,
    timeout: profile.compilationTimeoutMs + profile.executionTimeoutMs,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH || "",
      ...(process.env.HOME ? { HOME: process.env.HOME } : {}),
      GOPATH: path.join(tmpDir, ".gopath"),
      GOCACHE: path.join(tmpDir, ".gocache"),
      GOPROXY: "off",
      GONOSUMDB: "*",
    },
    windowsHide: true,
  });

  const durationMs = Date.now() - startTime;
  const stdout = run.stdout || "";
  const stderr = run.stderr || "";

  const tests = parseGoTestOutput(stdout);
  const noTestsExecuted = run.status === 0 && tests.length === 0;
  const passed = run.status === 0 && tests.length > 0 && tests.every((t) => t.passed);

  return {
    success: run.status === 0 && !noTestsExecuted,
    passed,
    exitCode: noTestsExecuted ? 1 : (run.status ?? 1),
    stdout: stdout.trim(),
    stderr: noTestsExecuted
      ? `${stderr.trim()}\nNO_TESTS_EXECUTED: Zero Go test cases ran (possible early process exit or missing Test functions).`.trim()
      : stderr.trim(),
    durationMs,
    tests,
    sandboxed: false,
    error: noTestsExecuted
      ? "NO_TESTS_EXECUTED: Zero Go test cases ran (possible early process exit)."
      : run.error?.message,
  };
}

// 2. Java Compiler Runner (javac + java with post-suite verification sentinel)
function executeJavaCompiler(
  request: CodeValidationRequest,
  profile: LanguageRuntimeProfile,
  tmpDir: string,
  startTime: number
): CodeValidationResponse {
  const hasJavac = checkBinaryExists("javac");
  if (!hasJavac) {
    return {
      success: false,
      passed: false,
      exitCode: 127,
      stdout: "",
      stderr: "COMPILER_NOT_FOUND: Java JDK compiler ('javac') is not installed in current execution environment.",
      durationMs: Date.now() - startTime,
      tests: [],
      sandboxed: false,
      error: "COMPILER_NOT_FOUND: 'javac' binary not found",
    };
  }

  const sentinel = `__COPILOT_JAVA_VERIFIED_${crypto.randomBytes(12).toString("hex")}__`;
  fs.writeFileSync(path.join(tmpDir, "Solution.java"), request.code, "utf8");
  fs.writeFileSync(path.join(tmpDir, "SolutionTest.java"), request.testCode, "utf8");
  fs.writeFileSync(
    path.join(tmpDir, "__CopilotJavaRunner.java"),
    `public class __CopilotJavaRunner {\n` +
      `  public static void main(String[] args) throws Exception {\n` +
      `    SolutionTest.main(args);\n` +
      `    System.out.println("${sentinel}");\n` +
      `  }\n` +
      `}\n`,
    "utf8"
  );

  // Compile
  const compile = spawnSync(
    "javac",
    ["-d", ".", "Solution.java", "SolutionTest.java", "__CopilotJavaRunner.java"],
    {
      cwd: tmpDir,
      timeout: profile.compilationTimeoutMs,
      encoding: "utf8",
      env: { PATH: process.env.PATH || "" },
      windowsHide: true,
    }
  );

  if (compile.status !== 0) {
    return {
      success: false,
      passed: false,
      exitCode: compile.status ?? 1,
      stdout: compile.stdout || "",
      stderr: compile.stderr || "Java compilation failed",
      durationMs: Date.now() - startTime,
      tests: [],
      sandboxed: false,
      error: "COMPILATION_ERROR: javac failed to compile solution",
    };
  }

  // Execute through verified runner wrapper so early System.exit(0) cannot emit sentinel
  const run = spawnSync("java", ["-cp", ".", "__CopilotJavaRunner"], {
    cwd: tmpDir,
    timeout: profile.executionTimeoutMs,
    encoding: "utf8",
    env: { PATH: process.env.PATH || "" },
    windowsHide: true,
  });

  const durationMs = Date.now() - startTime;
  const rawStdout = run.stdout || "";
  const sentinelVerified = rawStdout.includes(sentinel);
  const cleanedStdout = rawStdout.replaceAll(sentinel, "").trim();
  const earlyExit = run.status === 0 && !sentinelVerified;
  const passed = run.status === 0 && sentinelVerified;

  return {
    success: run.status === 0 && sentinelVerified,
    passed,
    exitCode: earlyExit ? 1 : (run.status ?? 1),
    stdout: cleanedStdout,
    stderr: earlyExit
      ? `${(run.stderr || "").trim()}\nEARLY_EXIT_DETECTED: Solution terminated JVM before test verification sentinel.`.trim()
      : (run.stderr || "").trim(),
    durationMs,
    tests: sentinelVerified
      ? [{ name: "SolutionTest", passed, durationMs }]
      : [],
    sandboxed: false,
    error: earlyExit
      ? "EARLY_EXIT_DETECTED: Solution terminated JVM before test verification sentinel."
      : run.error?.message,
  };
}

// 3. C++ Compiler Runner (g++ with entry wrapper sentinel)
function executeCppCompiler(
  request: CodeValidationRequest,
  profile: LanguageRuntimeProfile,
  tmpDir: string,
  startTime: number
): CodeValidationResponse {
  const hasGpp = checkBinaryExists("g++") || checkBinaryExists("clang++");
  const compiler = checkBinaryExists("g++") ? "g++" : "clang++";

  if (!hasGpp) {
    return {
      success: false,
      passed: false,
      exitCode: 127,
      stdout: "",
      stderr: "COMPILER_NOT_FOUND: C++ compiler ('g++' or 'clang++') is not installed in current execution environment.",
      durationMs: Date.now() - startTime,
      tests: [],
      sandboxed: false,
      error: "COMPILER_NOT_FOUND: C++ compiler not found",
    };
  }

  const sentinel = `__COPILOT_CPP_VERIFIED_${crypto.randomBytes(12).toString("hex")}__`;
  const solutionFile = path.join(tmpDir, "solution.cpp");
  const testFile = path.join(tmpDir, "test.cpp");
  const testObjFile = path.join(tmpDir, "test.o");
  const entryFile = path.join(tmpDir, "__copilot_entry.cpp");
  const binaryFile = path.join(tmpDir, process.platform === "win32" ? "test_bin.exe" : "test_bin");

  const mainTakesArgs = /int\s+main\s*\(\s*int\b/.test(request.testCode);
  const entryCode = mainTakesArgs
    ? `#include <cstdio>\nint __copilot_test_main(int argc, char** argv);\nint main(int argc, char** argv) {\n  int rc = __copilot_test_main(argc, argv);\n  if (rc == 0) std::printf("\\n%s\\n", "${sentinel}");\n  return rc;\n}\n`
    : `#include <cstdio>\nint __copilot_test_main();\nint main() {\n  int rc = __copilot_test_main();\n  if (rc == 0) std::printf("\\n%s\\n", "${sentinel}");\n  return rc;\n}\n`;

  fs.writeFileSync(solutionFile, request.code, "utf8");
  fs.writeFileSync(testFile, request.testCode, "utf8");
  fs.writeFileSync(entryFile, entryCode, "utf8");

  // Compile test.cpp with main renamed so candidate early exit(0) skips verification sentinel
  const compileTest = spawnSync(compiler, ["-std=c++20", "-O2", "-Dmain=__copilot_test_main", "-c", testFile, "-o", testObjFile], {
    cwd: tmpDir,
    timeout: profile.compilationTimeoutMs,
    encoding: "utf8",
    env: { PATH: process.env.PATH || "" },
    windowsHide: true,
  });

  if (compileTest.status !== 0) {
    return {
      success: false,
      passed: false,
      exitCode: compileTest.status ?? 1,
      stdout: compileTest.stdout || "",
      stderr: compileTest.stderr || "C++ test compilation failed",
      durationMs: Date.now() - startTime,
      tests: [],
      sandboxed: false,
      error: "COMPILATION_ERROR: C++ compiler failed to compile tests",
    };
  }

  const compile = spawnSync(compiler, ["-std=c++20", "-O2", solutionFile, testObjFile, entryFile, "-o", binaryFile], {
    cwd: tmpDir,
    timeout: profile.compilationTimeoutMs,
    encoding: "utf8",
    env: { PATH: process.env.PATH || "" },
    windowsHide: true,
  });

  if (compile.status !== 0) {
    return {
      success: false,
      passed: false,
      exitCode: compile.status ?? 1,
      stdout: compile.stdout || "",
      stderr: compile.stderr || "C++ compilation failed",
      durationMs: Date.now() - startTime,
      tests: [],
      sandboxed: false,
      error: "COMPILATION_ERROR: C++ compiler failed to compile solution",
    };
  }

  // Execute binary
  const run = spawnSync(binaryFile, [], {
    cwd: tmpDir,
    timeout: profile.executionTimeoutMs,
    encoding: "utf8",
    windowsHide: true,
  });

  const durationMs = Date.now() - startTime;
  const rawStdout = run.stdout || "";
  const sentinelVerified = rawStdout.includes(sentinel);
  const cleanedStdout = rawStdout.replaceAll(sentinel, "").trim();
  const earlyExit = run.status === 0 && !sentinelVerified;
  const passed = run.status === 0 && sentinelVerified;

  return {
    success: run.status === 0 && sentinelVerified,
    passed,
    exitCode: earlyExit ? 1 : (run.status ?? 1),
    stdout: cleanedStdout,
    stderr: earlyExit
      ? `${(run.stderr || "").trim()}\nEARLY_EXIT_DETECTED: Binary terminated before test verification sentinel.`.trim()
      : (run.stderr || "").trim(),
    durationMs,
    tests: sentinelVerified ? [{ name: "cpp_suite", passed, durationMs }] : [],
    sandboxed: false,
    error: earlyExit
      ? "EARLY_EXIT_DETECTED: Binary terminated before test verification sentinel."
      : run.error?.message,
  };
}

export function parseRustTestOutput(stdout: string): SingleTestResult[] {
  const tests: SingleTestResult[] = [];
  for (const line of stdout.split("\n")) {
    const match = line.trim().match(/^test\s+(\S+)\s+\.\.\.\s+(ok|FAILED)$/);
    if (match && match[1] && match[2]) {
      const passed = match[2] === "ok";
      tests.push({
        name: match[1],
        passed,
        durationMs: 0,
        ...(passed ? {} : { error: "Rust #[test] assertion failed" }),
      });
    }
  }
  return tests;
}

// 4. Rust Compiler Runner (cargo / rustc)
function executeRustCompiler(
  request: CodeValidationRequest,
  profile: LanguageRuntimeProfile,
  tmpDir: string,
  startTime: number
): CodeValidationResponse {
  const hasCargo = checkBinaryExists("cargo");
  if (!hasCargo) {
    return {
      success: false,
      passed: false,
      exitCode: 127,
      stdout: "",
      stderr: "COMPILER_NOT_FOUND: Rust toolchain ('cargo' / 'rustc') is not installed in current execution environment.",
      durationMs: Date.now() - startTime,
      tests: [],
      sandboxed: false,
      error: "COMPILER_NOT_FOUND: 'cargo' binary not found",
    };
  }

  // Initialize cargo project structure
  fs.writeFileSync(
    path.join(tmpDir, "Cargo.toml"),
    '[package]\nname = "solution"\nversion = "0.1.0"\nedition = "2021"\n',
    "utf8"
  );

  const srcDir = path.join(tmpDir, "src");
  fs.mkdirSync(srcDir, { recursive: true });
  fs.writeFileSync(path.join(srcDir, "lib.rs"), `${request.code}\n\n#[cfg(test)]\nmod tests {\n${request.testCode}\n}`, "utf8");

  // Run cargo test offline and require > 0 parsed #[test] assertions
  const run = spawnSync("cargo", ["test", "--offline"], {
    cwd: tmpDir,
    timeout: profile.compilationTimeoutMs + profile.executionTimeoutMs,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH || "",
      ...(process.env.HOME ? { HOME: process.env.HOME } : {}),
      ...(process.env.RUSTUP_HOME ? { RUSTUP_HOME: process.env.RUSTUP_HOME } : {}),
      CARGO_HOME: path.join(tmpDir, ".cargo"),
    },
    windowsHide: true,
  });

  const durationMs = Date.now() - startTime;
  const stdout = run.stdout || "";
  const stderr = run.stderr || "";
  const tests = parseRustTestOutput(stdout);
  const noTestsExecuted = run.status === 0 && tests.length === 0;
  const passed = run.status === 0 && tests.length > 0 && tests.every((t) => t.passed);

  return {
    success: run.status === 0 && !noTestsExecuted,
    passed,
    exitCode: noTestsExecuted ? 1 : (run.status ?? 1),
    stdout: stdout.trim(),
    stderr: noTestsExecuted
      ? `${stderr.trim()}\nNO_TESTS_EXECUTED: Zero Rust #[test] cases ran (possible early process::exit).`.trim()
      : stderr.trim(),
    durationMs,
    tests,
    sandboxed: false,
    error: noTestsExecuted
      ? "NO_TESTS_EXECUTED: Zero Rust #[test] cases ran (possible early process::exit)."
      : run.error?.message,
  };
}

export function checkBinaryExists(binary: string): boolean {
  try {
    const cmd = process.platform === "win32" ? "where" : "which";
    const check = spawnSync(cmd, [binary], {
      windowsHide: true,
      timeout: 2000,
      encoding: "utf8",
    });
    return check.status === 0;
  } catch {
    return false;
  }
}

export function detectPythonBinary(): string | null {
  for (const candidate of ["python3", "python"]) {
    try {
      const check = spawnSync(candidate, ["--version"], {
        windowsHide: true,
        timeout: 2000,
        encoding: "utf8",
      });
      const combined = `${check.stdout || ""}${check.stderr || ""}`;
      if (check.status === 0 && /python\s+\d/i.test(combined)) {
        return candidate;
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

