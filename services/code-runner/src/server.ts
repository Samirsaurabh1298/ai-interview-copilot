import crypto from "node:crypto";
import fastify, { FastifyRequest, FastifyReply } from "fastify";
import {
  CodeValidationRequestSchema,
  SplitHiddenCheckRequestSchema,
  isWeakOrPlaceholderSecret,
  LANGUAGE_RUNTIME_PROFILES,
} from "@ai-copilot/contracts";
import { executeCodeInSandbox } from "./runner.js";
import { executeSplitHiddenVerification } from "./hidden-verifier.js";
import { OciGvisorExecutionProvider } from "./providers/oci-gvisor.js";
import { BoundedSemaphore, RunnerBusyError } from "./semaphore.js";

export interface RunnerServerOptions {
  authToken?: string | undefined;
  allowUnauthenticated?: boolean | undefined;
  maxConcurrentJobs?: number | undefined;
  queueTimeoutMs?: number | undefined;
  executionMode?: "auto" | "oci" | "local" | undefined;
  allowLocalFallback?: boolean | undefined;
  ociProvider?: OciGvisorExecutionProvider | undefined;
}

export async function buildRunnerServer(options?: RunnerServerOptions) {
  const ociProvider = options?.ociProvider ?? new OciGvisorExecutionProvider();
  const executionMode =
    options?.executionMode ??
    ((process.env.RUNNER_EXECUTION_MODE as "auto" | "oci" | "local" | undefined) || "auto");
  const allowLocalFallback =
    options?.allowLocalFallback ??
    (process.env.ALLOW_LOCAL_SANDBOX_FALLBACK === "true" ||
      process.env.NODE_ENV === "test");
  const maxConcurrentJobs =
    options?.maxConcurrentJobs ??
    Math.max(1, parseInt(process.env.RUNNER_MAX_CONCURRENT_JOBS || "8", 10) || 8);
  const queueTimeoutMs =
    options?.queueTimeoutMs ??
    Math.max(50, parseInt(process.env.RUNNER_QUEUE_TIMEOUT_MS || "5000", 10) || 5000);
  const semaphore = new BoundedSemaphore(maxConcurrentJobs, queueTimeoutMs);
  const configuredSecret =
    options?.authToken ??
    process.env.CODE_RUNNER_SECRET ??
    process.env.CODE_RUNNER_AUTH_TOKEN;
  const allowUnauth =
    options?.allowUnauthenticated ??
    (!configuredSecret && process.env.NODE_ENV === "test");

  if (process.env.NODE_ENV === "production") {
    if (executionMode === "local") {
      throw new Error(
        "Code Runner Server cannot start in production with RUNNER_EXECUTION_MODE='local' (unsandboxed host execution is forbidden)."
      );
    }
    if (allowLocalFallback) {
      throw new Error(
        "Code Runner Server cannot start in production with ALLOW_LOCAL_SANDBOX_FALLBACK enabled (unsandboxed fallback is forbidden)."
      );
    }
  }

  if (!allowUnauth && !configuredSecret) {
    throw new Error(
      "Code Runner Server cannot start unauthenticated: CODE_RUNNER_SECRET or CODE_RUNNER_AUTH_TOKEN must be configured."
    );
  }

  if (
    !allowUnauth &&
    configuredSecret &&
    process.env.NODE_ENV !== "test" &&
    isWeakOrPlaceholderSecret(configuredSecret)
  ) {
    throw new Error(
      "Code Runner Server cannot start: CODE_RUNNER_SECRET must be a strong non-default secret (>= 32 chars)."
    );
  }

  const app = fastify({
    logger: {
      level: process.env.NODE_ENV === "test" ? "silent" : "info",
    },
  });

  const authenticate = async (request: FastifyRequest, reply: FastifyReply) => {
    if (allowUnauth && !configuredSecret) {
      return;
    }
    const authHeader = request.headers.authorization;
    const runnerHeader = request.headers["x-runner-token"];
    const bearer = authHeader?.startsWith("Bearer ")
      ? authHeader.slice(7)
      : undefined;
    const token =
      bearer || (typeof runnerHeader === "string" ? runnerHeader : undefined);

    const expectedBuf = configuredSecret ? Buffer.from(configuredSecret, "utf8") : null;
    const tokenBuf = token ? Buffer.from(token, "utf8") : null;
    const tokenValid =
      Boolean(tokenBuf && expectedBuf) &&
      tokenBuf!.length === expectedBuf!.length &&
      crypto.timingSafeEqual(tokenBuf!, expectedBuf!);

    if (!token || (configuredSecret && !tokenValid) || (!configuredSecret && !allowUnauth)) {
      return reply.status(401).send({
        error: "Unauthorized",
        message: "Invalid or missing runner authentication token",
      });
    }
  };

  app.get("/health", async () => ({
    status: "healthy",
    service: "code-runner",
    timestamp: new Date().toISOString(),
  }));

  app.get("/environment", { preHandler: authenticate }, async () => {
    return ociProvider.getEnvironmentInfo();
  });

  app.post("/validate", { preHandler: authenticate }, async (request, reply) => {
    const parseResult = CodeValidationRequestSchema.safeParse(request.body);
    if (!parseResult.success) {
      return reply.status(400).send({
        error: "Validation failed",
        details: parseResult.error.format(),
      });
    }

    try {
      const release = await semaphore.acquire(queueTimeoutMs);
      try {
        const lang = (parseResult.data.language || "typescript").toLowerCase().trim();
        const profile =
          LANGUAGE_RUNTIME_PROFILES[lang as keyof typeof LANGUAGE_RUNTIME_PROFILES] ??
          LANGUAGE_RUNTIME_PROFILES.typescript;

        let result;
        if (executionMode === "oci") {
          result = await ociProvider.execute(parseResult.data, profile);
        } else if (executionMode === "local") {
          result = await executeCodeInSandbox(parseResult.data);
        } else if (await ociProvider.isAvailable()) {
          result = await ociProvider.execute(parseResult.data, profile);
        } else if (allowLocalFallback) {
          result = await executeCodeInSandbox(parseResult.data);
        } else {
          const envInfo = await ociProvider.getEnvironmentInfo();
          result = {
            success: false,
            passed: false,
            exitCode: 126,
            stdout: "",
            stderr: `OCI_EXECUTION_BLOCKED: ${envInfo.blockReason || "Container sandbox (Podman/Docker + runsc) is unavailable and local fallback is disabled."}`,
            durationMs: 0,
            tests: [],
            sandboxed: false,
            error: envInfo.blockReason || "OCI_EXECUTION_BLOCKED",
          };
        }
        return reply.status(200).send(result);
      } finally {
        release();
      }
    } catch (err: unknown) {
      if (err instanceof RunnerBusyError) {
        return reply.status(503).send({
          error: "RUNNER_BUSY",
          status: "UNAVAILABLE",
          message: err.message,
        });
      }
      request.log.error({ err }, "Sandbox execution error");
      return reply.status(500).send({
        error: "Execution failed",
        message: err instanceof Error ? err.message : "Internal sandbox failure",
      });
    }
  });

  app.post("/verify-hidden", { preHandler: authenticate }, async (request, reply) => {
    const parseResult = SplitHiddenCheckRequestSchema.safeParse(request.body);
    if (!parseResult.success) {
      return reply.status(400).send({
        error: "Validation failed",
        details: parseResult.error.format(),
      });
    }

    try {
      const release = await semaphore.acquire(queueTimeoutMs);
      try {
        const profile =
          LANGUAGE_RUNTIME_PROFILES[parseResult.data.language] ||
          LANGUAGE_RUNTIME_PROFILES.typescript;

        let result;
        if (executionMode === "oci") {
          result = await ociProvider.executeSplitHidden(parseResult.data, profile);
        } else if (executionMode === "local") {
          result = await executeSplitHiddenVerification(parseResult.data);
        } else if (await ociProvider.isAvailable()) {
          result = await ociProvider.executeSplitHidden(parseResult.data, profile);
        } else if (allowLocalFallback) {
          result = await executeSplitHiddenVerification(parseResult.data);
        } else {
          const envInfo = await ociProvider.getEnvironmentInfo();
          result = {
            success: false,
            passed: false,
            tests: [],
            durationMs: 0,
            status: "UNAVAILABLE" as const,
            error:
              envInfo.blockReason ||
              "OCI_EXECUTION_BLOCKED: Container sandbox (Podman/Docker + runsc) is unavailable and local fallback is disabled.",
          };
        }
        return reply.status(200).send(result);
      } finally {
        release();
      }
    } catch (err: unknown) {
      if (err instanceof RunnerBusyError) {
        return reply.status(503).send({
          error: "RUNNER_BUSY",
          status: "UNAVAILABLE",
          message: err.message,
        });
      }
      request.log.error({ err }, "Split hidden verification error");
      return reply.status(500).send({
        error: "Execution failed",
        message: err instanceof Error ? err.message : "Internal sandbox failure",
      });
    }
  });

  return app;
}

if (process.env.NODE_ENV !== "test" && process.env.RUNNER_STANDALONE === "true") {
  const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 4100;
  buildRunnerServer().then((app) => {
    app.listen({ port: PORT, host: "0.0.0.0" }, (err, address) => {
      if (err) {
        console.error(err);
        process.exit(1);
      }
      console.log(`Code Runner Sandbox listening at ${address}`);
    });
  });
}

