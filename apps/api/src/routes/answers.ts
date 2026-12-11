import type { FastifyPluginAsync } from "fastify";
import {
  AIRequestSchema,
  resolveTaskPolicyGuardrails,
  type AIResponse,
  type AuthUserContext,
  type ReasoningEffort,
} from "@ai-copilot/contracts";
import type { AIOrchestrationService } from "@ai-copilot/ai-core";
import { AIProviderError } from "@ai-copilot/ai-core";
import type { AppConfig } from "../config.js";
import {
  AIBudgetExhaustedError,
  type AIUsageGatewayService,
} from "../services/gateway.js";
import {
  type AssessmentSessionService,
  SessionExpiredError,
  SessionInvalidStateError,
  SessionNotFoundError,
} from "../services/session.js";
import type { AssessmentTemplateService } from "../services/template.js";
import {
  isTenantOrAuthForbiddenError,
  type AuthService,
} from "../services/auth.js";

function inferProviderForModel(model: string, defaultProvider?: string): string | undefined {
  const m = model.toLowerCase();
  if (m.startsWith("mock")) return "mock";
  if (defaultProvider === "mock") return "mock";
  if (m.startsWith("claude-")) return "anthropic";
  if (m.startsWith("gemini-")) return "google";
  if (m.startsWith("qwen/") || m.startsWith("openai/gpt-oss")) return "groq";
  if (m.startsWith("gpt-")) return "openai";
  return defaultProvider;
}

export const answersRoutes: FastifyPluginAsync<{
  orchestrator: AIOrchestrationService;
  gateway?: AIUsageGatewayService;
  sessionService?: AssessmentSessionService;
  templateService?: AssessmentTemplateService;
  authService?: AuthService;
  config?: AppConfig;
}> = async (fastify, opts) => {
  const { orchestrator, gateway, sessionService, templateService, authService, config } = opts;

  fastify.post(
    "/generate",
    { preHandler: authService ? [authService.requireAuth()] : [] },
    async (request, reply) => {
      const parseResult = AIRequestSchema.safeParse(request.body);
      if (!parseResult.success) {
        return reply.status(400).send({
          error: "Validation failed",
          details: parseResult.error.format(),
        });
      }

      const auth = (request as { auth?: AuthUserContext }).auth;
      const query = request.query as
        | {
          provider?: string;
          model?: string;
          sessionId?: string;
          taskId?: string;
        }
        | undefined;

      // 1. Strict Identity & Session Binding (NO cross-session IDOR or unauthenticated generation)
      let effectiveSessionId: string | undefined;
      if (authService && auth) {
        if (auth.role === "candidate") {
          if (query?.sessionId && query.sessionId !== auth.sessionId) {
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
          effectiveSessionId = auth.sessionId;
        } else {
          if (!query?.sessionId) {
            return reply.status(400).send({
              error: "SESSION_ID_REQUIRED",
              message: "sessionId query parameter is required.",
            });
          }
          effectiveSessionId = query.sessionId;
        }
      } else {
        effectiveSessionId = query?.sessionId;
      }

      if (!effectiveSessionId) {
        return reply.status(400).send({
          error: "SESSION_ID_REQUIRED",
          message: "An active assessment session is required.",
        });
      }

      // 2. Authoritative Session Lookup, Tenant Ownership & Lifecycle Check
      let session: ReturnType<AssessmentSessionService["getSession"]> | undefined;
      if (sessionService) {
        try {
          session = sessionService.getSession(effectiveSessionId);
          if (authService && auth) {
            authService.assertTenantAccess(auth, session.organizationId);
          }
          await sessionService.assertCanInvokeAIAsync(effectiveSessionId);
        } catch (err: unknown) {
          if (isTenantOrAuthForbiddenError(err)) {
            return reply.status(403).send({
              error: "FORBIDDEN",
              message: err instanceof Error ? err.message : "Forbidden",
            });
          }
          const errName = (err as any)?.name || (err as any)?.constructor?.name;
          if (err instanceof SessionExpiredError || errName === "SessionExpiredError") {
            return reply.status(410).send({
              error: "SESSION_EXPIRED",
              message: (err as Error).message,
            });
          }
          if (err instanceof SessionInvalidStateError || errName === "SessionInvalidStateError") {
            return reply.status(409).send({
              error: "INVALID_STATE",
              message: (err as Error).message,
            });
          }
          if (err instanceof SessionNotFoundError || errName === "SessionNotFoundError") {
            // Only permit standalone gateway-initialized sessions in test mode
            if (process.env.NODE_ENV === "test" && gateway?.hasSession(effectiveSessionId)) {
              session = undefined;
            } else {
              return reply.status(404).send({
                error: "SESSION_NOT_FOUND",
                message: `Assessment session '${effectiveSessionId}' not found.`,
              });
            }
          } else {
            throw err;
          }
        }
      }

      // 3. Authoritative Task-level AI Policy, Model & Provider Lock
      let aiRequestPayload = parseResult.data;
      let effectiveModel =
        auth?.role === "candidate" ? undefined : query?.model;
      let authoritativePolicyMode = parseResult.data.policyMode ?? "full_copilot";
      let taskMaxCompletionTokens = parseResult.data.maxCompletionTokens;
      let taskReasoningEffort: ReasoningEffort | undefined = parseResult.data.reasoningEffort;

      if (session && templateService) {
        const template = templateService.getTemplateById(
          session.organizationId,
          session.templateId
        );

        if (template?.tasks && template.tasks.length > 0) {
          if (!query?.taskId) {
            return reply.status(400).send({
              error: "TASK_ID_REQUIRED",
              message: "taskId query parameter is required for multi-task assessments.",
            });
          }

          const serverActiveTaskId =
            session.workspaceSnapshot?.activeTaskId || template.tasks[0]?.id;

          if (auth?.role === "candidate") {
            if (serverActiveTaskId && query.taskId !== serverActiveTaskId) {
              return reply.status(403).send({
                error: "TASK_NOT_ACTIVE",
                message: `Task '${query.taskId}' is not active for this session (active task: '${serverActiveTaskId}'). Switch active task via POST /api/v1/sessions/${session.id}/active-task first.`,
              });
            }
          }

          const task = template.tasks.find((t) => t.id === query.taskId);
          if (!task) {
            return reply.status(404).send({
              error: "TASK_NOT_FOUND",
              message: `Task '${query.taskId}' does not exist in this assessment.`,
            });
          }

          if (task.aiPolicy?.mode === "prohibited" || task.aiPolicy?.enabled === false) {
            return reply.status(403).send({
              error: "AI_PROHIBITED_FOR_TASK",
              message:
                task.aiPolicy?.disclosureNotice ||
                "AI assistance is strictly prohibited for this task.",
            });
          }

          authoritativePolicyMode = task.aiPolicy?.mode ?? "full_copilot";
          if (task.aiPolicy?.maxCompletionTokens !== undefined) {
            taskMaxCompletionTokens =
              taskMaxCompletionTokens !== undefined
                ? Math.min(taskMaxCompletionTokens, task.aiPolicy.maxCompletionTokens)
                : task.aiPolicy.maxCompletionTokens;
          }
          if (task.aiPolicy?.reasoningEffort !== undefined) {
            taskReasoningEffort = task.aiPolicy.reasoningEffort;
          }
          effectiveModel = task.aiPolicy?.allowedModel || template.toolPolicy?.allowedModel || "gpt-4o-mini";
        } else if (template?.toolPolicy?.allowedModel && auth?.role === "candidate") {
          effectiveModel = template.toolPolicy.allowedModel;
        }
      }

      // Candidate callers cannot escalate provider via ?provider= override
      let effectiveProvider: string | undefined;
      if (auth?.role === "candidate") {
        const policyProvider = inferProviderForModel(
          effectiveModel || config?.DEFAULT_AI_MODEL || "gpt-4o-mini",
          config?.DEFAULT_AI_PROVIDER
        );
        if (query?.provider && query.provider !== policyProvider) {
          return reply.status(403).send({
            error: "PROVIDER_OVERRIDE_FORBIDDEN",
            message: "Candidates cannot override the company-configured AI provider.",
          });
        }
        effectiveProvider = policyProvider;
      } else {
        effectiveProvider =
          query?.provider ||
          inferProviderForModel(
            effectiveModel || config?.DEFAULT_AI_MODEL || "gpt-4o-mini",
            config?.DEFAULT_AI_PROVIDER
          );
      }

      const rawEffectiveModel = effectiveModel;
      // If an implicitly inferred template provider isn't registered on this host (e.g. OpenAI key unset),
      // fall back safely to the host's configured default provider (or mock).
      // Explicit ?provider= overrides must fail cleanly so callers/tests receive 502 instead of silent fallback.
      if (!query?.provider) {
        try {
          orchestrator.getProvider(effectiveProvider);
        } catch {
          const hostDefault = config?.DEFAULT_AI_PROVIDER;
          let resolvedFallback = "mock";
          if (hostDefault) {
            try {
              orchestrator.getProvider(hostDefault);
              resolvedFallback = hostDefault;
            } catch {
              resolvedFallback = "mock";
            }
          }
          effectiveProvider = resolvedFallback;
          effectiveModel =
            resolvedFallback === "mock"
              ? undefined
              : config?.DEFAULT_AI_MODEL && inferProviderForModel(config.DEFAULT_AI_MODEL, resolvedFallback) === resolvedFallback
                ? config.DEFAULT_AI_MODEL
                : undefined;
        }
      }

      const resolvedModelForBudget =
        effectiveModel || rawEffectiveModel || config?.DEFAULT_AI_MODEL || "gpt-4o";

      const guardrails = resolveTaskPolicyGuardrails(authoritativePolicyMode, {
        maxCompletionTokens: taskMaxCompletionTokens,
        reasoningEffort: taskReasoningEffort,
      });

      aiRequestPayload = {
        ...aiRequestPayload,
        policyMode: authoritativePolicyMode,
        maxCompletionTokens: guardrails.maxCompletionTokens,
        reasoningEffort: guardrails.reasoningEffort,
      };

      const estimatedInputTokens = Math.max(
        300,
        Math.ceil(JSON.stringify(aiRequestPayload).length / 4)
      );

      let reservationId: string | undefined;

      try {
        if (gateway) {
          reservationId = await gateway.reserveBudgetAsync(
            effectiveSessionId,
            resolvedModelForBudget,
            {
              inputTokens: estimatedInputTokens,
              maxCompletionTokens: guardrails.maxCompletionTokens,
              reasoningEffort: guardrails.reasoningEffort,
            }
          );
        }

        let response: AIResponse = await orchestrator.generateAnswer(aiRequestPayload, {
          ...(effectiveProvider ? { providerId: effectiveProvider } : {}),
          ...(effectiveModel ? { modelOverride: effectiveModel } : {}),
          maxCompletionTokens: guardrails.maxCompletionTokens,
          reasoningEffort: guardrails.reasoningEffort,
        });

        if (authoritativePolicyMode === "restricted_explainer") {
          response = {
            ...response,
            code: "",
            codeChanges: [],
          };
        }

        if (gateway && reservationId) {
          const usageResult = await gateway.commitUsageAsync(
            effectiveSessionId,
            reservationId,
            response.model || resolvedModelForBudget,
            response.usage?.inputTokens ?? 250,
            response.usage?.outputTokens ?? 350
          );
          if (sessionService) {
            try {
              sessionService.getSession(effectiveSessionId).consumedAiBudgetUsd =
                usageResult.status.consumedBudgetUsd;
            } catch {
              // Practice / synthetic session not stored in sessionService
            }
          }
        } else if (gateway) {
          gateway.recordUsage(
            effectiveSessionId,
            response.model || resolvedModelForBudget,
            response.usage?.inputTokens ?? 250,
            response.usage?.outputTokens ?? 350
          );
        }

        return reply.status(200).send(response);
      } catch (err: unknown) {
        if (gateway && reservationId) {
          gateway.releaseReservation(effectiveSessionId, reservationId);
        }

        if (err instanceof AIBudgetExhaustedError) {
          return reply.status(402).send({
            error: "AI_BUDGET_EXHAUSTED",
            message: err.message,
          });
        }

        if (
          err instanceof AIProviderError &&
          (err.code === "QUOTA_EXHAUSTED" || err.code === "SESSION_EXPIRED")
        ) {
          const statusCode = err.code === "SESSION_EXPIRED" ? 403 : 429;
          return reply.status(statusCode).send({
            error: err.code,
            message: err.message,
          });
        }

        request.log.error({ err }, "Failed to generate answer");
        return reply.status(502).send({
          error: "AI_GENERATION_FAILED",
          message: "Failed to generate AI response. Please try again shortly.",
        });
      }
    }
  );
};
