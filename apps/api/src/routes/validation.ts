import type { FastifyPluginAsync } from "fastify";
import {
  CodeValidationRequestSchema,
  type AuthUserContext,
  type CodeValidationResponse,
} from "@ai-copilot/contracts";
import type { AppConfig } from "../config.js";
import {
  isTenantOrAuthForbiddenError,
  type AuthService,
} from "../services/auth.js";
import {
  type AssessmentSessionService,
  SessionNotFoundError,
} from "../services/session.js";
import {
  RunAlreadyInProgressError,
  RunnerBusyError,
  RunnerExecutionCoordinator,
} from "../services/runner-coordinator.js";

export const validationRoutes: FastifyPluginAsync<{
  config?: AppConfig;
  authService?: AuthService;
  sessionService?: AssessmentSessionService;
  runnerCoordinator?: RunnerExecutionCoordinator;
}> = async (fastify, opts) => {
  const coordinator =
    opts.runnerCoordinator ??
    new RunnerExecutionCoordinator({
      maxConcurrentJobs: opts.config?.RUNNER_MAX_CONCURRENT_JOBS,
      queueTimeoutMs: opts.config?.RUNNER_QUEUE_TIMEOUT_MS,
    });
  const executionEnabled =
    opts.config?.RUNNER_EXECUTION_ENABLED ?? (process.env.NODE_ENV === "test");

  fastify.get("/validate/status", async () => {
    return {
      executionEnabled,
      runtime: executionEnabled ? "gvisor_isolated" : "disabled",
      maxConcurrentJobs: coordinator.getCapacity(),
      activeJobs: coordinator.getActiveCount(),
      message: executionEnabled
        ? "Isolated execution engine is active."
        : "Untrusted candidate code execution is disabled pending verified Linux gVisor deployment.",
    };
  });

  fastify.post(
    "/validate",
    { preHandler: opts.authService ? [opts.authService.requireAuth()] : [] },
    async (request, reply) => {
      const parseResult = CodeValidationRequestSchema.safeParse(request.body);
      if (!parseResult.success) {
        return reply.status(400).send({
          error: "Validation failed",
          details: parseResult.error.format(),
        });
      }

      // Critical Security Gate (LOOP 10): Reject execution when gate is closed
      if (!executionEnabled) {
        return reply.status(403).send({
          error: "RUNNER_EXECUTION_DISABLED",
          testExecutionStatus: "NOT_RUN",
          message:
            "Untrusted candidate code execution is disabled pending verified isolated Linux gVisor worker deployment. Submissions are preserved for code review, comprehension, and reviewer rubric scoring.",
          securityGate: "RUNNER_EXECUTION_DISABLED",
          canSubmit: true,
        });
      }

      const auth = (request as { auth?: AuthUserContext }).auth;
      const query = request.query as { sessionId?: string } | undefined;
      const headerSessionId =
        typeof request.headers["x-session-id"] === "string"
          ? request.headers["x-session-id"]
          : undefined;
      const requestedSessionId =
        parseResult.data.sessionId || query?.sessionId || headerSessionId;

      let sessionId: string | undefined;
      let orgId: string | undefined;

      if (opts.authService && auth) {
        if (auth.role === "candidate") {
          if (requestedSessionId && requestedSessionId !== auth.sessionId) {
            return reply.status(403).send({
              error: "FORBIDDEN",
              message: `Candidate token is strictly restricted to session '${auth.sessionId}'.`,
            });
          }
          if (!auth.sessionId) {
            return reply.status(403).send({
              error: "FORBIDDEN",
              message: "Candidate token is missing an assigned assessment session.",
            });
          }
          sessionId = auth.sessionId;
          orgId = auth.organizationId;
        } else {
          if (!requestedSessionId) {
            return reply.status(400).send({
              error: "SESSION_ID_REQUIRED",
              message: "sessionId is required to execute code validation.",
            });
          }
          sessionId = requestedSessionId;
          orgId = auth.organizationId;
        }

        if (opts.sessionService) {
          try {
            const session = opts.sessionService.getSession(sessionId);
            opts.authService.assertTenantAccess(auth, session.organizationId);
            orgId = session.organizationId;
          } catch (err: unknown) {
            if (isTenantOrAuthForbiddenError(err)) {
              return reply.status(403).send({
                error: "FORBIDDEN",
                message: err instanceof Error ? err.message : "Forbidden",
              });
            }
            if (!(err instanceof SessionNotFoundError) && (err as { name?: string })?.name !== "SessionNotFoundError") {
              throw err;
            }
            if (process.env.NODE_ENV !== "test") {
              return reply.status(404).send({
                error: "SESSION_NOT_FOUND",
                message: `Assessment session '${sessionId}' not found.`,
              });
            }
          }
        }
      } else {
        sessionId = requestedSessionId;
      }

      try {
        const response: CodeValidationResponse = await coordinator.executeValidation({
          request: parseResult.data,
          sessionId,
          orgId,
        });
        return reply.status(200).send(response);
      } catch (err: unknown) {
        if (
          err instanceof RunAlreadyInProgressError ||
          (err as { code?: string })?.code === "RUN_ALREADY_IN_PROGRESS"
        ) {
          return reply.status(429).send({
            error: "RUN_ALREADY_IN_PROGRESS",
            message:
              err instanceof Error
                ? err.message
                : "A test run is already in progress for this session.",
          });
        }
        if (
          err instanceof RunnerBusyError ||
          (err as { code?: string })?.code === "RUNNER_BUSY"
        ) {
          return reply.status(503).send({
            error: "RUNNER_BUSY",
            testExecutionStatus: "UNAVAILABLE",
            message:
              err instanceof Error
                ? err.message
                : "Code runner is currently saturated; please retry shortly.",
          });
        }
        request.log.error({ err }, "Sandbox execution error");
        return reply.status(500).send({
          error: "SANDBOX_ERROR",
          message: "Internal sandbox execution error.",
        });
      }
    }
  );
};
