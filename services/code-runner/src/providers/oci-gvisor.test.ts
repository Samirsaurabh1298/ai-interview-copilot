import { describe, it, expect, beforeAll } from "vitest";
import { OciGvisorExecutionProvider } from "./oci-gvisor.js";
import { checkBinaryExists, executePolyglotCompiler } from "../compilers.js";
import { CodeRunnerClient } from "../client.js";
import { LANGUAGE_RUNTIME_PROFILES } from "@ai-copilot/contracts";

const hasGoToolchain = checkBinaryExists("go");
console.info(
  `[oci-gvisor.test] Go toolchain ${hasGoToolchain ? "DETECTED (running live go test branch)" : "ABSENT (running COMPILER_NOT_FOUND branch)"}`
);

describe("LOOP 9 — OCI / gVisor Runner & Security Verification", () => {
  const provider = new OciGvisorExecutionProvider();

  it("inspects execution environment and returns complete environment telemetry", async () => {
    const env = await provider.getEnvironmentInfo();

    expect(env.runtimeName).toBeDefined();
    expect(env.runtimeVersion).toBeDefined();
    expect(env.kernelVersion).toBeDefined();
    expect(["podman", "docker", "none"]).toContain(env.containerEngine);
    expect(["ready", "blocked", "fallback_local"]).toContain(env.status);

    // Verify all 7 language runtime profile image digests are indexed
    expect(env.imageDigests["typescript"]).toBe(LANGUAGE_RUNTIME_PROFILES.typescript.imageDigest);
    expect(env.imageDigests["python"]).toBe(LANGUAGE_RUNTIME_PROFILES.python.imageDigest);
    expect(env.imageDigests["go"]).toBe(LANGUAGE_RUNTIME_PROFILES.go.imageDigest);
    expect(env.imageDigests["java"]).toBe(LANGUAGE_RUNTIME_PROFILES.java.imageDigest);
    expect(env.imageDigests["cpp"]).toBe(LANGUAGE_RUNTIME_PROFILES.cpp.imageDigest);
    expect(env.imageDigests["rust"]).toBe(LANGUAGE_RUNTIME_PROFILES.rust.imageDigest);
  });

  it("accurately marks execution blocked if container virtualization is restricted by host GPO", async () => {
    const env = await provider.getEnvironmentInfo();

    // On this Windows test host, Podman/WSL machine cannot boot due to 0x80070569
    if (env.status === "blocked") {
      expect(env.blockReason).toBeDefined();
      expect(env.cgroupsV2Supported).toBe(false);

      const result = await provider.execute(
        {
          language: "typescript",
          code: "console.log('test');",
          testCode: "test('t', () => {});",
          timeoutMs: 3000,
          memoryLimitMb: 128,
        },
        LANGUAGE_RUNTIME_PROFILES.typescript
      );

      // Must fail honestly rather than faking execution
      expect(result.success).toBe(false);
      expect(result.passed).toBe(false);
      expect(result.stderr).toContain("OCI_EXECUTION_BLOCKED");
    }
  }, 15000);

  describe.skipIf(!hasGoToolchain)(
    "polyglot Go compiler [toolchain present — running real go test]",
    () => {
      beforeAll(() => {
        // Warm Go standard library build cache so subsequent test runs stay fast
        executePolyglotCompiler(
          {
            language: "go",
            code: "package main\nfunc Warm(a int) int { return a }",
            testCode: "package main\nimport \"testing\"\nfunc TestWarm(t *testing.T) { if Warm(1) != 1 { t.Fatal(\"fail\") } }",
            timeoutMs: 15000,
            memoryLimitMb: 128,
          },
          LANGUAGE_RUNTIME_PROFILES.go
        );
      }, 60_000);

      it("executes real Go unit tests accurately", () => {
        const goPass = executePolyglotCompiler(
          {
            language: "go",
            code: "package main\nfunc Add(a, b int) int { return a + b }",
            testCode: "package main\nimport \"testing\"\nfunc TestAdd(t *testing.T) { if Add(2, 3) != 5 { t.Fatal(\"fail\") } }",
            timeoutMs: 15000,
            memoryLimitMb: 128,
          },
          LANGUAGE_RUNTIME_PROFILES.go
        );
        expect(goPass.passed).toBe(true);
        expect(goPass.exitCode).toBe(0);
      }, 60_000);
    }
  );

  describe.skipIf(hasGoToolchain)(
    "polyglot Go compiler [toolchain absent — asserting COMPILER_NOT_FOUND]",
    () => {
      it("fails honestly with COMPILER_NOT_FOUND (exitCode 127)", () => {
        const goResult = executePolyglotCompiler(
          {
            language: "go",
            code: "package main\nfunc Add(a, b int) int { return a + b }",
            testCode: "package main\nimport \"testing\"\nfunc TestAdd(t *testing.T) {}",
            timeoutMs: 3000,
            memoryLimitMb: 128,
          },
          LANGUAGE_RUNTIME_PROFILES.go
        );
        expect(goResult.success).toBe(false);
        expect(goResult.exitCode).toBe(127);
        expect(goResult.stderr).toContain("COMPILER_NOT_FOUND");
        expect(goResult.passed).toBe(false);
      }, 60_000);
    }
  );

  it("instantiates CodeRunnerClient with typed environment inspection", async () => {
    const client = new CodeRunnerClient({ allowLocalFallback: true });
    const env = await client.getEnvironmentInfo();

    expect(env).toBeDefined();
    expect(env.runtimeName).toBeDefined();
    expect(typeof env.cgroupsV2Supported).toBe("boolean");
  });
});
