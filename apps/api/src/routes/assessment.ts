import type { FastifyPluginAsync } from "fastify";
import {
  CandidateSubmissionSchema,
  type CandidateSubmission,
} from "@ai-copilot/contracts";
import { AssessmentEvaluator } from "@ai-copilot/scoring-engine";
import type { AIUsageGatewayService } from "../services/gateway.js";
import type { UsageLedgerService } from "../services/ledger.js";
import { SessionNotFoundError, type AssessmentSessionService } from "../services/session.js";
import {
  isTenantOrAuthForbiddenError,
  type AuthService,
} from "../services/auth.js";

export const assessmentRoutes: FastifyPluginAsync<{
  gateway: AIUsageGatewayService;
  ledger: UsageLedgerService;
  sessionService?: AssessmentSessionService;
  authService?: AuthService;
}> = async (fastify, opts) => {
  const { gateway, ledger, sessionService, authService } = opts;
  const evaluator = new AssessmentEvaluator();

  function enforceSessionScope(request: { auth?: unknown }, targetSessionId?: string) {
    const auth = request.auth as ReturnType<AuthService["parseAuthHeader"]> | undefined;
    if (!authService || !auth) return;
    if (!targetSessionId) {
      authService.assertCompanyMember(auth);
      return;
    }
    authService.assertSessionAccess(auth, targetSessionId);
    if (sessionService) {
      try {
        const session = sessionService.getSession(targetSessionId);
        authService.assertTenantAccess(auth, session.organizationId);
      } catch (err: unknown) {
        if (err instanceof SessionNotFoundError) {
          // Standalone gateway test session without persisted assessment record
          return;
        }
        throw err;
      }
    }
  }

  fastify.get("/policy", async (request, reply) => {
    const query = request.query as { sessionId?: string } | undefined;
    try {
      enforceSessionScope(request as { auth?: unknown }, query?.sessionId);
    } catch (err: unknown) {
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({
          error: "FORBIDDEN",
          message: err instanceof Error ? err.message : "Forbidden",
        });
      }
      throw err;
    }
    const policy = gateway.getPolicy(query?.sessionId);
    return reply.status(200).send(policy);
  });

  fastify.get("/budget/:sessionId", async (request, reply) => {
    const params = request.params as { sessionId: string };
    try {
      enforceSessionScope(request as { auth?: unknown }, params.sessionId);
    } catch (err: unknown) {
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({
          error: "FORBIDDEN",
          message: err instanceof Error ? err.message : "Forbidden",
        });
      }
      throw err;
    }
    const budget = gateway.getBudgetStatus(params.sessionId);
    return reply.status(200).send(budget);
  });

  fastify.post("/evaluate", async (request, reply) => {
    const parseResult = CandidateSubmissionSchema.safeParse(request.body);
    if (!parseResult.success) {
      return reply.status(400).send({
        error: "INVALID_REQUEST_BODY",
        message: parseResult.error.message,
        issues: parseResult.error.issues,
      });
    }

    const submission: CandidateSubmission = parseResult.data;
    try {
      enforceSessionScope(request as { auth?: unknown }, submission.sessionId);
    } catch (err: unknown) {
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({
          error: "FORBIDDEN",
          message: err instanceof Error ? err.message : "Forbidden",
        });
      }
      throw err;
    }

    const sessionBudget = gateway.getBudgetStatus(submission.sessionId);
    const ledgerSummary = ledger.getAccountUsageSummary();

    const scorecard = evaluator.evaluateSubmission(submission, {
      totalCostUsd: sessionBudget.consumedBudgetUsd,
      aiPromptCount: ledgerSummary.totalRequests,
    });

    return reply.status(200).send(scorecard);
  });
};
