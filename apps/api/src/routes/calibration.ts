import type { FastifyPluginAsync } from "fastify";
import {
  SubmitReviewerEvaluationRequestSchema,
  type AuthUserContext,
} from "@ai-copilot/contracts";
import {
  EvaluationLockedAfterAiDraftError,
  type CalibrationService,
} from "../services/calibration.js";
import type { AuthService } from "../services/auth.js";
import { isTenantOrAuthForbiddenError } from "../services/auth.js";
import type { AssessmentSessionService } from "../services/session.js";
import { SessionNotFoundError } from "../services/session.js";

export const calibrationRoutes: FastifyPluginAsync<{
  calibrationService: CalibrationService;
  authService?: AuthService;
  sessionService?: AssessmentSessionService;
}> = async (fastify, opts) => {
  const { calibrationService, authService, sessionService } = opts;

  function authorizeEvaluator(request: { auth?: AuthUserContext }, sessionId: string): AuthUserContext {
    const auth = request.auth;
    if (!auth) {
      throw new Error("UNAUTHORIZED");
    }
    if (authService) {
      authService.assertCompanyMember(auth);
      if (sessionService) {
        const session = sessionService.getSession(sessionId);
        authService.assertTenantAccess(auth, session.organizationId);
      }
    }
    return auth;
  }

  // 1. Submit or update Reviewer Evaluation (Blind Scoring)
  fastify.post("/:sessionId/evaluations", async (request, reply) => {
    const { sessionId } = request.params as { sessionId: string };

    const parse = SubmitReviewerEvaluationRequestSchema.safeParse(request.body);
    if (!parse.success) {
      return reply.status(400).send({
        error: "VALIDATION_FAILED",
        message: "Invalid reviewer evaluation payload",
        issues: parse.error.issues,
      });
    }

    try {
      const auth = authorizeEvaluator(request as { auth?: AuthUserContext }, sessionId);
      if (!["owner", "admin", "interviewer", "reviewer"].includes(auth.role)) {
        return reply.status(403).send({
          error: "FORBIDDEN",
          message: `Role '${auth.role}' is not authorized to submit evaluations`,
        });
      }

      const evaluation = await calibrationService.submitEvaluation(sessionId, auth, parse.data);
      return reply.status(201).send(evaluation);
    } catch (err: unknown) {
      if (err instanceof Error && err.message === "UNAUTHORIZED") {
        return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
      }
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      if (err instanceof EvaluationLockedAfterAiDraftError) {
        return reply.status(409).send({
          error: "EVALUATION_LOCKED_AFTER_AI_DRAFT",
          message: err.message,
        });
      }
      if (err instanceof SessionNotFoundError || (err instanceof Error && err.name === "SessionNotFoundError")) {
        return reply.status(404).send({ error: "SESSION_NOT_FOUND", message: err instanceof Error ? err.message : "Session not found" });
      }
      if (err instanceof Error && err.message.startsWith("Assessment session not found")) {
        return reply.status(404).send({ error: "SESSION_NOT_FOUND", message: err.message });
      }
      if (err instanceof Error && err.message.startsWith("Invalid")) {
        return reply.status(400).send({ error: "EVALUATION_SUBMISSION_FAILED", message: err.message });
      }
      throw err;
    }
  });

  // 2. Get All Evaluations for a Session (Enforces Blind Reviewer Masking)
  fastify.get("/:sessionId/evaluations", async (request, reply) => {
    const { sessionId } = request.params as { sessionId: string };

    try {
      const requestingUser = authorizeEvaluator(request as { auth?: AuthUserContext }, sessionId);
      const result = await calibrationService.getEvaluations(sessionId, requestingUser);
      return reply.status(200).send(result);
    } catch (err: unknown) {
      if (err instanceof Error && err.message === "UNAUTHORIZED") {
        return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
      }
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      if (err instanceof EvaluationLockedAfterAiDraftError) {
        return reply.status(409).send({
          error: "EVALUATION_LOCKED_AFTER_AI_DRAFT",
          message: err.message,
        });
      }
      if (err instanceof SessionNotFoundError || (err instanceof Error && err.name === "SessionNotFoundError")) {
        return reply.status(404).send({ error: "SESSION_NOT_FOUND", message: err instanceof Error ? err.message : "Session not found" });
      }
      const message = err instanceof Error ? err.message : "Failed to fetch evaluations";
      return reply.status(400).send({ error: "FETCH_EVALUATIONS_FAILED", message });
    }
  });

  // 3. Get Calibration Consensus & Variance Analysis
  fastify.get("/:sessionId/calibration", async (request, reply) => {
    const { sessionId } = request.params as { sessionId: string };

    try {
      const requestingUser = authorizeEvaluator(request as { auth?: AuthUserContext }, sessionId);
      const consensus = await calibrationService.getCalibrationConsensus(sessionId, requestingUser);
      return reply.status(200).send(consensus);
    } catch (err: unknown) {
      if (err instanceof Error && err.message === "UNAUTHORIZED") {
        return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
      }
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      if (err instanceof EvaluationLockedAfterAiDraftError) {
        return reply.status(409).send({
          error: "EVALUATION_LOCKED_AFTER_AI_DRAFT",
          message: err.message,
        });
      }
      if (err instanceof SessionNotFoundError || (err instanceof Error && err.name === "SessionNotFoundError")) {
        return reply.status(404).send({ error: "SESSION_NOT_FOUND", message: err instanceof Error ? err.message : "Session not found" });
      }
      const message = err instanceof Error ? err.message : "Failed to compute calibration consensus";
      return reply.status(400).send({ error: "CALIBRATION_FAILED", message });
    }
  });

  // 4. Advisory AI Draft Baseline Scorecard (Unlocked ONLY AFTER reviewer submits independent score)
  fastify.get("/:sessionId/scorecard/ai-draft", async (request, reply) => {
    const { sessionId } = request.params as { sessionId: string };

    try {
      const auth = authorizeEvaluator(request as { auth?: AuthUserContext }, sessionId);
      const hasSubmitted = await calibrationService.hasReviewerSubmittedEvaluation(
        sessionId,
        auth.userId
      );
      if (!hasSubmitted) {
        return reply.status(409).send({
          error: "SUBMIT_OWN_EVALUATION_FIRST",
          message:
            "Submit your own independent rubric evaluation before viewing the advisory AI draft scorecard.",
        });
      }
      await calibrationService.recordAiDraftViewedAsync(sessionId, auth.userId);
      const draftScorecard = await calibrationService.generateAiDraftScorecard(sessionId);
      return reply.status(200).send(draftScorecard);
    } catch (err: unknown) {
      if (err instanceof Error && err.message === "UNAUTHORIZED") {
        return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
      }
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      if (err instanceof EvaluationLockedAfterAiDraftError) {
        return reply.status(409).send({
          error: "EVALUATION_LOCKED_AFTER_AI_DRAFT",
          message: err.message,
        });
      }
      if (err instanceof SessionNotFoundError || (err instanceof Error && err.name === "SessionNotFoundError")) {
        return reply.status(404).send({ error: "SESSION_NOT_FOUND", message: err instanceof Error ? err.message : "Session not found" });
      }
      const message = err instanceof Error ? err.message : "Failed to generate AI draft scorecard";
      return reply.status(400).send({ error: "AI_DRAFT_FAILED", message });
    }
  });
};

