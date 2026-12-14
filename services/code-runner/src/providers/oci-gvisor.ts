import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import type {
  CodeValidationRequest,
  CodeValidationResponse,
  LanguageRuntimeProfile,
  SingleTestResult,
  SplitHiddenCheckRequest,
  SplitHiddenCheckResponse,
} from "@ai-copilot/contracts";
import { LANGUAGE_RUNTIME_PROFILES } from "@ai-copilot/contracts";
import type { ExecutionProvider, ExecutionEnvironmentInfo } from "./types.js";
import {
  materializeWorkspaceFiles,
  WorkspaceValidationError,
} from "../workspace-materializer.js";
import {
  prepareJsTsHarnessWorkspace,
  preparePythonHarnessWorkspace,
  parseMarkerResults,
  type MarkerPair,
} from "../runner.js";
import {
  prepareSplitHiddenCandidateWorkspace,
  parseSplitProbeObservations,
  runSplitEvaluatorProcess,
} from "../hidden-verifier.js";
import { prepareGoWorkspace, parseGoTestOutput } from "../compilers.js";

export class OciGvisorExecutionProvider implements ExecutionProvider {
  public readonly name = "oci-gvisor";
  private cachedEnvInfo: ExecutionEnvironmentInfo | null = null;

  public async isAvailable(): Promise<boolean> {
    const env = await this.getEnvironmentInfo();
    return env.status === "ready";
  }

  public async getEnvironmentInfo(forceRefresh: boolean = false): Promise<ExecutionEnvironmentInfo> {
    if (this.cachedEnvInfo && !forceRefresh) {
      return this.cachedEnvInfo;
    }

    const kernelVersion = os.release();
    const runtimeName = os.type();
    const runtimeVersion = os.version ? os.version() : os.release();

    const imageDigests: Record<string, string> = {};
    for (const [lang, profile] of Object.entries(LANGUAGE_RUNTIME_PROFILES)) {
      imageDigests[lang] = profile.imageDigest;
    }

    // 1. Probe for container engines: Podman or Docker
    let containerEngine: "podman" | "docker" | "none" = "none";
    let containerEngineVersion: string | null = null;
    let gvisorVersion: string | null = null;

    // Check Podman
    try {
      const podmanCheck = spawnSync("podman", ["--version"], {
        encoding: "utf8",
        timeout: 3000,
        windowsHide: true,
      });
      if (podmanCheck.status === 0 && podmanCheck.stdout) {
        containerEngine = "podman";
        containerEngineVersion = podmanCheck.stdout.trim();
      }
    } catch {}

    // Check Docker if podman not found
    if (containerEngine === "none") {
      try {
        const dockerCheck = spawnSync("docker", ["--version"], {
          encoding: "utf8",
          timeout: 3000,
          windowsHide: true,
        });
        if (dockerCheck.status === 0 && dockerCheck.stdout) {
          containerEngine = "docker";
          containerEngineVersion = dockerCheck.stdout.trim();
        }
      } catch {}
    }

    // If no engine installed
    if (containerEngine === "none") {
      const result: ExecutionEnvironmentInfo = {
        runtimeName,
        runtimeVersion,
        kernelVersion,
        containerEngine: "none",
        containerEngineVersion: null,
        gvisorVersion: null,
        cgroupsV2Supported: false,
        networkIsolationEnforced: false,
        status: "blocked",
        blockReason:
          "Neither Podman nor Docker is installed or accessible in the execution environment.",
        imageDigests,
      };
      this.cachedEnvInfo = result;
      return result;
    }

    // Check for gVisor (runsc)
    try {
      const runscCheck = spawnSync("runsc", ["--version"], {
        encoding: "utf8",
        timeout: 3000,
        windowsHide: true,
      });
      if (runscCheck.status === 0 && runscCheck.stdout) {
        gvisorVersion = runscCheck.stdout.split("\n")[0] || runscCheck.stdout.trim();
      }
    } catch {}

    // Test whether container engine is currently running and able to spawn containers
    try {
      const probeRun = spawnSync(
        containerEngine,
        ["info", "--format", "{{.Host.CgroupVersion}}"],
        {
          encoding: "utf8",
          timeout: 4000,
          windowsHide: true,
        }
      );

      if (probeRun.status !== 0) {
        // Known failure mode on Windows host with restricted virtualization GPO (Error 0x80070569)
        const errorMsg = probeRun.stderr || probeRun.error?.message || "Container engine daemon is stopped.";
        const result: ExecutionEnvironmentInfo = {
          runtimeName,
          runtimeVersion,
          kernelVersion,
          containerEngine,
          containerEngineVersion,
          gvisorVersion,
          cgroupsV2Supported: false,
          networkIsolationEnforced: false,
          status: "blocked",
          blockReason: `Container daemon unreachable or virtualization denied: ${errorMsg.trim()}`,
          imageDigests,
        };
        this.cachedEnvInfo = result;
        return result;
      }

      const cgroupVer = probeRun.stdout.trim();
      const cgroupsV2Supported = cgroupVer === "2" || cgroupVer.includes("v2");

      const result: ExecutionEnvironmentInfo = {
        runtimeName,
        runtimeVersion,
        kernelVersion,
        containerEngine,
        containerEngineVersion,
        gvisorVersion,
        cgroupsV2Supported,
        networkIsolationEnforced: true,
        status: gvisorVersion ? "ready" : "fallback_local",
        blockReason: gvisorVersion
          ? undefined
          : "gVisor (runsc) OCI runtime is not configured; running under standard container isolation.",
        imageDigests,
      };
      this.cachedEnvInfo = result;
      return result;
    } catch (err) {
      const result: ExecutionEnvironmentInfo = {
        runtimeName,
        runtimeVersion,
        kernelVersion,
        containerEngine,
        containerEngineVersion,
        gvisorVersion: null,
        cgroupsV2Supported: false,
        networkIsolationEnforced: false,
        status: "blocked",
        blockReason: `Failed to probe container runtime: ${err instanceof Error ? err.message : String(err)}`,
        imageDigests,
      };
      this.cachedEnvInfo = result;
      return result;
    }
  }

  public async execute(
    request: CodeValidationRequest,
    profile: LanguageRuntimeProfile
  ): Promise<CodeValidationResponse> {
    const env = await this.getEnvironmentInfo();
    if (env.status === "blocked") {
      return {
        success: false,
        passed: false,
        exitCode: 1,
        stdout: "",
        stderr: `OCI_EXECUTION_BLOCKED: ${env.blockReason}`,
        durationMs: 0,
        tests: [],
        sandboxed: true,
        error: env.blockReason,
      };
    }

    if (!profile.digestVerified && process.env.ALLOW_UNVERIFIED_RUNNER_DIGESTS !== "true") {
      const msg =
        "UNVERIFIED_IMAGE_DIGEST: Container image digest has not been built/verified via Staging Gate 2.";
      return {
        success: false,
        passed: false,
        exitCode: 1,
        stdout: "",
        stderr: `OCI_EXECUTION_BLOCKED: ${msg}`,
        durationMs: 0,
        tests: [],
        sandboxed: true,
        error: msg,
      };
    }

    const startTime = Date.now();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-copilot-oci-"));
    const lang = (request.language || "typescript").toLowerCase().trim();
    const resultNonce = crypto.randomBytes(16).toString("hex");
    const ipcNonce = crypto.randomBytes(16).toString("hex");
    const markers: MarkerPair = {
      resultsStartMarker: `###RESULTS_${resultNonce}_START###`,
      resultsEndMarker: `###RESULTS_${resultNonce}_END###`,
      ipcNonce,
    };

    try {
      const hasFiles = Boolean(request.files && Object.keys(request.files).length > 0);
      let materializedRelFiles: string[] = [];

      if (hasFiles && request.files && lang !== "go") {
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

      let containerCmd: string[];
      if (lang === "typescript" || lang === "javascript") {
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
        containerCmd = [
          "node",
          "--permission",
          "--allow-fs-read=/workspace",
          "--allow-fs-write=/workspace",
          "--disallow-code-generation-from-strings",
          "--no-addons",
          "--no-warnings",
          `--max-old-space-size=${Math.min(request.memoryLimitMb || profile.memoryLimitMb, 512)}`,
          `/workspace/${path.basename(prepared.entryMjsPath)}`,
        ];
      } else if (lang === "python") {
        const prepared = preparePythonHarnessWorkspace({
          tmpDir,
          request,
          hasFiles,
          markers,
        });
        if (!prepared.ok) {
          return prepared.response;
        }
        containerCmd = ["python3", "-u", "/workspace/runner.py"];
      } else if (lang === "go") {
        const prepErr = prepareGoWorkspace(tmpDir, request);
        if (prepErr) {
          return prepErr;
        }
        containerCmd = [
          "sh",
          "-lc",
          "GOPROXY=off GONOSUMDB=* GOCACHE=/tmp/.gocache GOPATH=/tmp/.gopath go test -v ./...",
        ];
      } else if (lang === "java") {
        fs.writeFileSync(path.join(tmpDir, "Solution.java"), request.code ?? "", "utf8");
        fs.writeFileSync(path.join(tmpDir, "SolutionTest.java"), request.testCode, "utf8");
        containerCmd = [
          "sh",
          "-lc",
          "javac -d /tmp /workspace/Solution.java /workspace/SolutionTest.java && java -cp /tmp SolutionTest",
        ];
      } else if (lang === "cpp") {
        fs.writeFileSync(path.join(tmpDir, "solution.cpp"), request.code ?? "", "utf8");
        fs.writeFileSync(path.join(tmpDir, "test.cpp"), request.testCode, "utf8");
        containerCmd = [
          "sh",
          "-lc",
          "g++ -std=c++20 -O2 /workspace/solution.cpp /workspace/test.cpp -o /tmp/test_bin && /tmp/test_bin",
        ];
      } else if (lang === "rust") {
        fs.writeFileSync(
          path.join(tmpDir, "Cargo.toml"),
          '[package]\nname = "solution"\nversion = "0.1.0"\nedition = "2021"\n',
          "utf8"
        );
        fs.mkdirSync(path.join(tmpDir, "src"), { recursive: true });
        fs.writeFileSync(
          path.join(tmpDir, "src", "lib.rs"),
          `${request.code ?? ""}\n\n#[cfg(test)]\nmod tests {\n${request.testCode}\n}`,
          "utf8"
        );
        containerCmd = [
          "sh",
          "-lc",
          "CARGO_HOME=/tmp/.cargo cargo test --offline --quiet",
        ];
      } else {
        throw new Error(`Unsupported OCI sandbox language: ${request.language}`);
      }

      // Construct hardened OCI run arguments
      const args: string[] = [
        "run",
        "--rm",
        "--network=none", // Strict dropped network namespace
        `--memory=${profile.memoryLimitMb}m`,
        `--cpus=${profile.cpuQuota}`,
        `--pids-limit=${profile.pidLimit}`,
        "--read-only", // Read-only root filesystem
        "--tmpfs=/tmp:rw,exec,nosuid,size=64m",
        "--user=1000:1000", // Non-root execution
        "-v",
        `${tmpDir}:/workspace:rw`,
        "-w",
        "/workspace",
      ];

      if (env.gvisorVersion) {
        args.splice(1, 0, "--runtime=runsc");
      }
      if (lang === "python") {
        args.splice(1, 0, "-i");
      }

      args.push(profile.imageDigest, ...containerCmd);

      // Execute container with strict execution timeout
      const child = spawnSync(env.containerEngine, args, {
        encoding: "utf8",
        timeout: profile.executionTimeoutMs + profile.compilationTimeoutMs,
        windowsHide: true,
        ...(lang === "python"
          ? { input: JSON.stringify({ s: markers.resultsStartMarker, e: markers.resultsEndMarker }) + "\n" }
          : {}),
      });

      const durationMs = Date.now() - startTime;
      const rawStdout = child.stdout || "";
      const stderr = child.stderr || "";

      let tests: SingleTestResult[] = [];
      let cleanedStdout = rawStdout.trim();
      let tamperRejected = false;
      if (lang === "typescript" || lang === "javascript" || lang === "python") {
        const parsed = parseMarkerResults(rawStdout, markers, child.status ?? 1);
        tests = parsed.tests;
        cleanedStdout = parsed.cleanedStdout;
        tamperRejected = Boolean(parsed.tamperRejected);
      } else if (lang === "go") {
        tests = parseGoTestOutput(rawStdout);
      }

      const testsOk =
        !tamperRejected &&
        (lang === "typescript" || lang === "javascript" || lang === "python"
          ? tests.length > 0 && tests.every((t) => t.passed)
          : tests.length === 0 || tests.every((t) => t.passed));

      return {
        success: child.status === 0,
        passed: child.status === 0 && testsOk,
        exitCode: child.status ?? 1,
        stdout: cleanedStdout,
        stderr: stderr.trim(),
        durationMs,
        tests,
        sandboxed: true,
        error: child.error?.message,
      };
    } finally {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {}
    }
  }

  public async executeSplitHidden(
    request: SplitHiddenCheckRequest,
    profile: LanguageRuntimeProfile
  ): Promise<SplitHiddenCheckResponse> {
    const startTime = Date.now();
    const env = await this.getEnvironmentInfo();
    if (env.status === "blocked") {
      return {
        success: false,
        passed: false,
        tests: [],
        durationMs: 0,
        status: "UNAVAILABLE",
        error: env.blockReason,
      };
    }

    if (!profile.digestVerified && process.env.ALLOW_UNVERIFIED_RUNNER_DIGESTS !== "true") {
      return {
        success: false,
        passed: false,
        tests: [],
        durationMs: 0,
        status: "UNAVAILABLE",
        error:
          "UNVERIFIED_IMAGE_DIGEST: Container image digest has not been built/verified via Staging Gate 2.",
      };
    }

    const candidateDir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-copilot-oci-probe-"));
    const evalDir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-copilot-oci-eval-"));
    try {
      const markers = {
        probeStart: `###PROBE_${crypto.randomBytes(16).toString("hex")}_START###`,
        probeEnd: `###PROBE_${crypto.randomBytes(16).toString("hex")}_END###`,
      };

      const prepared = prepareSplitHiddenCandidateWorkspace({
        candidateDir,
        req: request,
        markers,
        forContainer: true,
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

      const args: string[] = [
        "run",
        "--rm",
        "-i",
        "--network=none",
        `--memory=${Math.min(request.memoryLimitMb || profile.memoryLimitMb, 512)}m`,
        `--cpus=${profile.cpuQuota}`,
        `--pids-limit=${profile.pidLimit}`,
        "--read-only",
        "--tmpfs=/tmp:rw,exec,nosuid,size=64m",
        "--user=1000:1000",
        "-v",
        `${candidateDir}:/workspace:rw`,
        "-w",
        "/workspace",
      ];
      if (env.gvisorVersion) {
        args.splice(1, 0, "--runtime=runsc");
      }
      args.push(profile.imageDigest, ...prepared.containerCmd);

      const child = spawnSync(env.containerEngine, args, {
        encoding: "utf8",
        timeout: request.timeoutMs ?? 8000,
        windowsHide: true,
        input: prepared.probeStdin,
      });

      if (child.error || (child.status ?? 1) !== 0) {
        return {
          success: true,
          passed: false,
          tests: [],
          durationMs: Date.now() - startTime,
          status: "FAILURE",
          error: child.error?.message || child.stderr?.trim() || `Probe exited with code ${child.status}`,
        };
      }

      const parsedObs = parseSplitProbeObservations(child.stdout || "", markers);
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
        evaluatorScript: request.evaluatorScript,
        startTime,
      });
    } finally {
      try {
        fs.rmSync(candidateDir, { recursive: true, force: true });
      } catch {}
      try {
        fs.rmSync(evalDir, { recursive: true, force: true });
      } catch {}
    }
  }
}
