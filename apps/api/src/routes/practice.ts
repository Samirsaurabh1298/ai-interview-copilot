import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import {
  AIRequestSchema,
  CodeValidationRequestSchema,
  PracticeDifficultySchema,
  PracticeSubmissionRequestSchema,
  PracticeTrackSchema,
  ProgrammingLanguageSchema,
  resolveTaskPolicyGuardrails,
} from "@ai-copilot/contracts";
import type { AIOrchestrationService } from "@ai-copilot/ai-core";
import type { AppConfig } from "../config.js";
import type { PracticeStudioService } from "../services/practice.js";
import type { MagicLinkService } from "../services/magic-link.js";
import {
  RunAlreadyInProgressError,
  RunnerBusyError,
  type RunnerExecutionCoordinator,
} from "../services/runner-coordinator.js";

export interface PracticeRouteOptions {
  practiceService: PracticeStudioService;
  runnerCoordinator?: RunnerExecutionCoordinator;
  orchestrator?: AIOrchestrationService;
  magicLinkService?: MagicLinkService;
  config?: AppConfig;
}

export const practiceRoutes: FastifyPluginAsync<PracticeRouteOptions> = async (
  fastify: FastifyInstance,
  options: PracticeRouteOptions
) => {
  const { practiceService, runnerCoordinator, orchestrator, magicLinkService, config } = options;
  const executionEnabled =
    config?.RUNNER_EXECUTION_ENABLED ?? (process.env.NODE_ENV === "test");

  // List practice challenges (optionally filtered by track / difficulty / language)
  fastify.get("/challenges", async (request, reply) => {
    const query = request.query as { track?: string; difficulty?: string; language?: string };

    let track;
    if (query.track) {
      const parsedTrack = PracticeTrackSchema.safeParse(query.track);
      if (parsedTrack.success) track = parsedTrack.data;
    }

    let difficulty;
    if (query.difficulty) {
      const parsedDiff = PracticeDifficultySchema.safeParse(query.difficulty);
      if (parsedDiff.success) difficulty = parsedDiff.data;
    }

    let language;
    if (query.language) {
      const parsedLang = ProgrammingLanguageSchema.safeParse(query.language);
      if (parsedLang.success) language = parsedLang.data;
    }

    const challenges = practiceService.listChallenges(track, difficulty, language);
    return reply.status(200).send({
      challenges,
      total: challenges.length,
    });
  });

  // Get single challenge by ID or slug
  fastify.get("/challenges/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const challenge = practiceService.getChallengeById(id);

    if (!challenge) {
      return reply.status(404).send({
        error: "NOT_FOUND",
        message: `Practice challenge '${id}' not found`,
      });
    }

    return reply.status(200).send({ challenge });
  });

  // Evaluate candidate practice submission and generate diagnostic card
  fastify.post("/evaluate", async (request, reply) => {
    const parseResult = PracticeSubmissionRequestSchema.safeParse(request.body);
    if (!parseResult.success) {
      const firstIssue = parseResult.error.errors[0];
      const firstErrorMessage = firstIssue
        ? `${firstIssue.path.length > 0 ? firstIssue.path.join(".") + ": " : ""}${firstIssue.message}`
        : "Invalid practice submission payload";
      request.log.warn({ issues: parseResult.error.format() }, "Practice submission validation failed");
      return reply.status(400).send({
        error: "VALIDATION_ERROR",
        message: firstErrorMessage,
        issues: parseResult.error.format(),
      });
    }

    const feedback = practiceService.evaluatePracticeSubmission(parseResult.data);
    return reply.status(200).send({ feedback });
  });

  // Isolated Practice Studio sandbox validation (per-IP rate limited & execution-gate protected)
  fastify.post("/validate", async (request, reply) => {
    const parseResult = CodeValidationRequestSchema.safeParse(request.body);
    if (!parseResult.success) {
      return reply.status(400).send({
        error: "Validation failed",
        details: parseResult.error.format(),
      });
    }

    if (!executionEnabled) {
      return reply.status(403).send({
        error: "RUNNER_EXECUTION_DISABLED",
        testExecutionStatus: "NOT_RUN",
        message:
          "Untrusted candidate code execution is disabled pending verified isolated Linux gVisor worker deployment.",
        securityGate: "RUNNER_EXECUTION_DISABLED",
        canSubmit: true,
      });
    }

    if (magicLinkService) {
      const rate = await magicLinkService
        .getRepo()
        .incrementAndCheckRateLimit(`practice_validate:${request.ip || "local"}`, 30, 15 * 60);
      if (!rate.allowed) {
        return reply.status(429).send({
          error: "RATE_LIMIT_EXCEEDED",
          message: "Practice validation rate limit exceeded. Please wait before retrying.",
        });
      }
    }

    if (!runnerCoordinator) {
      return reply.status(503).send({
        error: "RUNNER_BUSY",
        testExecutionStatus: "UNAVAILABLE",
        message: "Practice runner coordinator is unavailable.",
      });
    }

    try {
      const result = await runnerCoordinator.executeValidation({
        request: parseResult.data,
        sessionId: `practice_ip:${request.ip || "local"}`,
      });
      return reply.status(200).send(result);
    } catch (err: unknown) {
      if (err instanceof RunAlreadyInProgressError || (err as { code?: string })?.code === "RUN_ALREADY_IN_PROGRESS") {
        return reply.status(429).send({
          error: "RUN_ALREADY_IN_PROGRESS",
          message: "A practice test run is already in progress.",
        });
      }
      if (err instanceof RunnerBusyError || (err as { code?: string })?.code === "RUNNER_BUSY") {
        return reply.status(503).send({
          error: "RUNNER_BUSY",
          testExecutionStatus: "UNAVAILABLE",
          message: "Code runner is currently saturated; please retry shortly.",
        });
      }
      request.log.error({ err }, "Practice sandbox execution error");
      return reply.status(500).send({
        error: "SANDBOX_ERROR",
        message: "Internal sandbox execution error.",
      });
    }
  });

  // Rate-limited, token-capped Practice Studio AI assistant (isolated from enterprise session budgets)
  fastify.post("/assist", async (request, reply) => {
    const parseResult = AIRequestSchema.safeParse(request.body);
    if (!parseResult.success) {
      return reply.status(400).send({
        error: "Validation failed",
        details: parseResult.error.format(),
      });
    }

    if (!orchestrator) {
      return reply.status(503).send({
        error: "PROVIDER_UNAVAILABLE",
        message: "AI orchestrator is unavailable.",
      });
    }

    if (magicLinkService) {
      const rate = await magicLinkService
        .getRepo()
        .incrementAndCheckRateLimit(`practice_assist:${request.ip || "local"}`, 25, 15 * 60);
      if (!rate.allowed) {
        return reply.status(429).send({
          error: "RATE_LIMIT_EXCEEDED",
          message: "Practice AI assistant rate limit exceeded. Please wait before retrying.",
        });
      }
    }

    const query = request.query as { challengeId?: string } | undefined;
    const challengeId =
      query?.challengeId ||
      (typeof (request.body as { challengeId?: unknown } | undefined)?.challengeId === "string"
        ? (request.body as { challengeId: string }).challengeId
        : undefined);
    const challenge = challengeId ? practiceService.getChallengeById(challengeId) : undefined;
    const requestedMode =
      parseResult.data.policyMode === "prohibited"
        ? "restricted_explainer"
        : (parseResult.data.policyMode ?? "full_copilot");
    const mode =
      challenge?.aiPolicyMode && challenge.aiPolicyMode !== "prohibited"
        ? challenge.aiPolicyMode
        : challenge?.aiPolicyMode === "prohibited"
        ? "restricted_explainer"
        : requestedMode;
    const guardrails = resolveTaskPolicyGuardrails(mode, {
      maxCompletionTokens: 900,
      reasoningEffort: "low",
    });

    try {
      const response = await orchestrator.generateAnswer(
        {
          ...parseResult.data,
          policyMode: mode,
          maxCompletionTokens: guardrails.maxCompletionTokens,
          reasoningEffort: guardrails.reasoningEffort,
        },
        {
          maxCompletionTokens: guardrails.maxCompletionTokens,
          reasoningEffort: guardrails.reasoningEffort,
        }
      );
      return reply.status(200).send(response);
    } catch (err: unknown) {
      request.log.error({ err }, "Practice AI assist error");
      return reply.status(502).send({
        error: "AI_GENERATION_FAILED",
        message: "Failed to generate practice AI assistance.",
      });
    }
  });
};
