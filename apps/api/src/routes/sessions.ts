import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {
  CreateSessionRequestSchema,
  UpdateWorkspaceRequestSchema,
  SubmitSessionRequestSchema,
  DefensePromptSchema,
  DefenseResponseItemSchema,
  GenerateDefensePromptsRequestSchema,
  TaskSubmissionResultSchema,
} from "@ai-copilot/contracts";
import type { AssessmentSessionService } from "../services/session.js";
import {
  SessionNotFoundError,
  SessionExpiredError,
  SessionInvalidStateError,
  SessionLockedError,
  SessionStaleRevisionError,
  MutationIdConflictError,
  InvalidStateTransitionError,
} from "../services/session.js";
import type { AuthService } from "../services/auth.js";
import { isTenantOrAuthForbiddenError } from "../services/auth.js";
import type { AuthUserContext } from "@ai-copilot/contracts";
import type { SubmissionService } from "../services/submission.js";
import { SubmissionNotFoundError } from "../services/submission.js";
import type { DefensePromptsService } from "../services/defense-prompts.js";

export const sessionsRoutes: FastifyPluginAsync<{
  sessionService: AssessmentSessionService;
  authService?: AuthService;
  submissionService?: SubmissionService;
  defensePromptsService?: DefensePromptsService;
  appEnv?: string;
}> = async (fastify, opts) => {
  const { sessionService, authService, submissionService, defensePromptsService } = opts;

  // 1. Create Assessment Session (Company Members Only)
  fastify.post("/", async (request, reply) => {
    const auth = (request as { auth?: AuthUserContext }).auth;
    if (!auth) {
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
    }
    const parse = CreateSessionRequestSchema.safeParse(request.body);
    if (!parse.success) {
      return reply.status(400).send({
        error: "VALIDATION_FAILED",
        issues: parse.error.issues,
      });
    }

    try {
      if (authService) {
        authService.assertTenantAccess(auth, parse.data.organizationId);
        authService.assertCompanyMember(auth);
      }
      if (!["owner", "admin", "interviewer"].includes(auth.role)) {
        return reply.status(403).send({
          error: "FORBIDDEN",
          message: `Role '${auth.role}' is not authorized to create sessions`,
        });
      }

      const effectiveAppEnv = (process.env.APP_ENV ?? opts.appEnv ?? "").trim().toLowerCase();
      if (
        (effectiveAppEnv === "pilot" || effectiveAppEnv === "production") &&
        (!parse.data.versionId || !parse.data.versionId.trim())
      ) {
        return reply.status(400).send({
          error: "VERSION_REQUIRED",
          message:
            "An immutable published versionId is required when creating sessions in pilot or production environments.",
        });
      }

      const session = await sessionService.createSession(parse.data);
      return reply.status(201).send(session);
    } catch (err: unknown) {
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      const message = err instanceof Error ? err.message : "Failed to create assessment session";
      if (message.includes("does not exist") || message.includes("version")) {
        return reply.status(400).send({ error: "SESSION_CREATION_FAILED", message });
      }
      throw err;
    }
  });

  // 2. Get Session by ID
  fastify.get("/:sessionId", async (request, reply) => {
    const auth = (request as { auth?: AuthUserContext }).auth;
    if (!auth) {
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
    }
    const { sessionId } = request.params as { sessionId: string };
    try {
      const session = sessionService.getSession(sessionId);

      if (authService) {
        authService.assertTenantAccess(auth, session.organizationId);
        authService.assertSessionAccess(auth, sessionId);
      }

      if (auth.role === "reviewer" || auth.role === "interviewer") {
        const {
          accommodationMultiplier: _m,
          accommodationApplied: _a,
          ...blindSession
        } = session;
        return reply.status(200).send(blindSession);
      }

      return reply.status(200).send(session);
    } catch (err: unknown) {
      if (err instanceof SessionNotFoundError) {
        return reply.status(404).send({ error: "SESSION_NOT_FOUND", message: err.message });
      }
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      throw err;
    }
  });

  // 3. Candidate Session Heartbeat & Expiration Watchdog
  fastify.get("/:sessionId/heartbeat", async (request, reply) => {
    const auth = (request as { auth?: AuthUserContext }).auth;
    if (!auth) {
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
    }
    const { sessionId } = request.params as { sessionId: string };
    try {
      const session = sessionService.getSession(sessionId);
      if (authService) {
        authService.assertTenantAccess(auth, session.organizationId);
        authService.assertSessionAccess(auth, sessionId);
      }
      const heartbeat = await sessionService.heartbeat(sessionId);
      return reply.status(200).send(heartbeat);
    } catch (err: unknown) {
      if (err instanceof SessionNotFoundError) {
        return reply.status(404).send({ error: "SESSION_NOT_FOUND", message: err.message });
      }
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      throw err;
    }
  });

  // 4. Autosave Workspace Code
  fastify.patch("/:sessionId/workspace", async (request, reply) => {
    const auth = (request as { auth?: AuthUserContext }).auth;
    if (!auth) {
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
    }
    const { sessionId } = request.params as { sessionId: string };
    const parse = UpdateWorkspaceRequestSchema.safeParse(request.body);
    if (!parse.success) {
      return reply.status(400).send({
        error: "VALIDATION_FAILED",
        issues: parse.error.issues,
      });
    }

    try {
      const session = sessionService.getSession(sessionId);
      if (authService) {
        authService.assertTenantAccess(auth, session.organizationId);
        authService.assertSessionAccess(auth, sessionId);
      }

      const updated = await sessionService.updateWorkspaceCodeAsync(sessionId, parse.data);
      return reply.status(200).send({
        sessionId: updated.id,
        lastSavedAt: updated.workspaceSnapshot.lastSavedAt,
        status: updated.status,
        revision: updated.lastPersistedRevision,
        clientMutationId: updated.workspaceSnapshot.clientMutationId,
      });
    } catch (err: unknown) {
      const errName = (err as any)?.name;
      if (err instanceof SessionNotFoundError || errName === "SessionNotFoundError") {
        return reply.status(404).send({ error: "SESSION_NOT_FOUND", message: (err as any).message });
      }
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      if (err instanceof SessionExpiredError || err instanceof SessionLockedError || errName === "SessionExpiredError" || errName === "SessionLockedError") {
        return reply.status(410).send({ error: "SESSION_EXPIRED", message: (err as any).message });
      }
      if (err instanceof MutationIdConflictError || errName === "MutationIdConflictError") {
        return reply.status(409).send({ error: "MUTATION_ID_CONFLICT", message: (err as any).message });
      }
      if (err instanceof SessionStaleRevisionError || errName === "SessionStaleRevisionError") {
        return reply.status(409).send({ error: "STALE_REVISION", message: (err as any).message });
      }
      if (err instanceof SessionInvalidStateError || err instanceof InvalidStateTransitionError || errName === "SessionInvalidStateError" || errName === "InvalidStateTransitionError") {
        return reply.status(409).send({ error: "INVALID_STATE", message: (err as any).message });
      }
      throw err;
    }
  });

  // 5. Submit Session Solution & Immutable Artifact Bundling (Task 14)
  fastify.post("/:sessionId/submit", async (request, reply) => {
    const { sessionId } = request.params as { sessionId: string };
    const rawBody = (request.body as Record<string, unknown>) || {};
    const explanationText =
      (typeof rawBody.technicalExplanation === "string" && rawBody.technicalExplanation) ||
      (typeof rawBody.explanation === "string" && rawBody.explanation) ||
      "";

    const normalizedBody = {
      ...rawBody,
      explanation: explanationText || "Candidate submitted assessment solution.",
    };

    const parse = SubmitSessionRequestSchema.safeParse(normalizedBody);
    if (!parse.success) {
      return reply.status(400).send({
        error: "VALIDATION_FAILED",
        issues: parse.error.issues,
      });
    }

    let validatedDefensePrompts: z.infer<typeof DefensePromptSchema>[] | undefined;
    if (rawBody.defensePrompts !== undefined) {
      const promptParse = z.array(DefensePromptSchema).safeParse(rawBody.defensePrompts);
      if (!promptParse.success) {
        return reply.status(400).send({
          error: "VALIDATION_FAILED",
          issues: promptParse.error.issues,
        });
      }
      validatedDefensePrompts = promptParse.data;
    }

    let validatedDefenseResponses: z.infer<typeof DefenseResponseItemSchema>[] | undefined;
    if (rawBody.defenseResponses !== undefined) {
      const defParse = z.array(DefenseResponseItemSchema).safeParse(rawBody.defenseResponses);
      if (!defParse.success) {
        return reply.status(400).send({
          error: "VALIDATION_FAILED",
          issues: defParse.error.issues,
        });
      }
      validatedDefenseResponses = defParse.data;
    }

    let validatedTaskSubmissions: Record<string, z.infer<typeof TaskSubmissionResultSchema>> | undefined;
    if (rawBody.taskSubmissions !== undefined) {
      const taskParse = z.record(z.string(), TaskSubmissionResultSchema).safeParse(rawBody.taskSubmissions);
      if (taskParse.success) {
        validatedTaskSubmissions = taskParse.data;
      } else {
        validatedTaskSubmissions = rawBody.taskSubmissions as Record<
          string,
          z.infer<typeof TaskSubmissionResultSchema>
        >;
      }
    }

    try {
      const auth = (request as { auth?: AuthUserContext }).auth;
      if (!auth) {
        return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
      }
      const session = sessionService.getSession(sessionId);
      if (authService) {
        authService.assertTenantAccess(auth, session.organizationId);
        authService.assertSessionAccess(auth, sessionId);
      }

      if (submissionService) {
        const artifact = await submissionService.submitAssessment(sessionId, {
          finalCode: parse.data.finalCode,
          technicalExplanation: normalizedBody.explanation,
          ...(validatedTaskSubmissions ? { taskSubmissions: validatedTaskSubmissions } : {}),
          ...(validatedDefensePrompts ? { defensePrompts: validatedDefensePrompts } : {}),
          ...(validatedDefenseResponses ? { defenseResponses: validatedDefenseResponses } : {}),
        });

        return reply.status(200).send({
          submissionId: artifact.id,
          sessionId: artifact.sessionId,
          status: "submitted",
          submittedAt: artifact.submittedAt,
          submissionFingerprint: artifact.submissionFingerprint,
          artifact,
        });
      }

      const submitted = await sessionService.submitSession(sessionId, parse.data);
      return reply.status(200).send({
        sessionId: submitted.id,
        status: submitted.status,
        submittedAt: submitted.submittedAt,
      });
    } catch (err: unknown) {
      const errName = (err as any)?.name;
      if (err instanceof SessionNotFoundError || errName === "SessionNotFoundError") {
        return reply.status(404).send({ error: "SESSION_NOT_FOUND", message: (err as any).message });
      }
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      if (err instanceof SessionExpiredError || err instanceof SessionLockedError || errName === "SessionExpiredError" || errName === "SessionLockedError") {
        return reply.status(410).send({ error: "SESSION_EXPIRED", message: (err as any).message });
      }
      if (err instanceof SessionStaleRevisionError || errName === "SessionStaleRevisionError") {
        return reply.status(409).send({ error: "STALE_REVISION", message: (err as any).message });
      }
      if (err instanceof SessionInvalidStateError || err instanceof InvalidStateTransitionError || errName === "SessionInvalidStateError" || errName === "InvalidStateTransitionError") {
        return reply.status(409).send({ error: "INVALID_STATE", message: (err as any).message });
      }
      throw err;
    }
  });

  // 4b. Generate Diff-Anchored Post-Fix Defense Prompts (LOOP 13.0.2, server overhead)
  fastify.post(
    "/:sessionId/defense-prompts",
    { preHandler: authService ? [authService.requireAuth()] : [] },
    async (request, reply) => {
      const { sessionId } = request.params as { sessionId: string };
      const parse = GenerateDefensePromptsRequestSchema.safeParse(request.body ?? {});
      if (!parse.success) {
        return reply.status(400).send({
          error: "VALIDATION_FAILED",
          issues: parse.error.issues,
        });
      }

      if (!defensePromptsService) {
        return reply.status(501).send({
          error: "DEFENSE_PROMPTS_NOT_CONFIGURED",
          message: "Dynamic defense prompt generator is not configured on this server.",
        });
      }

      try {
        const session = sessionService.getSession(sessionId);
        const auth = (request as { auth?: ReturnType<AuthService["parseAuthHeader"]> }).auth;
        if (authService && auth) {
          authService.assertTenantAccess(auth, session.organizationId);
          authService.assertSessionAccess(auth, sessionId);
        }

        const result = await defensePromptsService.generateDefensePrompts(sessionId, parse.data);
        return reply.status(200).send(result);
      } catch (err: unknown) {
        const errName = (err as any)?.name;
        if (err instanceof SessionNotFoundError || errName === "SessionNotFoundError") {
          return reply.status(404).send({
            error: "SESSION_NOT_FOUND",
            message: err instanceof Error ? err.message : "Session not found",
          });
        }
        if (isTenantOrAuthForbiddenError(err)) {
          return reply.status(403).send({
            error: "FORBIDDEN",
            message: err instanceof Error ? err.message : "Forbidden",
          });
        }
        if (
          err instanceof SessionExpiredError ||
          err instanceof SessionLockedError ||
          errName === "SessionExpiredError" ||
          errName === "SessionLockedError"
        ) {
          return reply.status(410).send({
            error: "SESSION_EXPIRED",
            message: err instanceof Error ? err.message : "Session expired",
          });
        }
        if (err instanceof SessionInvalidStateError || errName === "SessionInvalidStateError") {
          return reply.status(409).send({
            error: "INVALID_STATE",
            message: err instanceof Error ? err.message : "Invalid session state",
          });
        }
        throw err;
      }
    }
  );

  // 5b. Retrieve Immutable Submission Artifact (Task 14)
  fastify.get("/:sessionId/submission", async (request, reply) => {
    const auth = (request as { auth?: AuthUserContext }).auth;
    if (!auth) {
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
    }
    const { sessionId } = request.params as { sessionId: string };
    try {
      const session = sessionService.getSession(sessionId);

      if (authService) {
        authService.assertTenantAccess(auth, session.organizationId);
        authService.assertSessionAccess(auth, sessionId);
      }

      if (!submissionService) {
        return reply.status(501).send({ error: "SUBMISSION_SERVICE_NOT_CONFIGURED" });
      }

      const artifact = submissionService.getSubmission(sessionId);
      return reply.status(200).send({ artifact });
    } catch (err: unknown) {
      if (err instanceof SessionNotFoundError || err instanceof SubmissionNotFoundError) {
        return reply.status(404).send({ error: "SUBMISSION_NOT_FOUND", message: err.message });
      }
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      throw err;
    }
  });

  // 6. Proctor Controls: Pause Session (Task 15 & LOOP 10.0.1 Invariant 4)
  fastify.post("/:sessionId/pause", async (request, reply) => {
    const { sessionId } = request.params as { sessionId: string };
    const body = (request.body as { reason?: string }) || {};

    try {
      const session = sessionService.getSession(sessionId);

      if (!request.headers.authorization) {
        return reply.status(401).send({
          error: "UNAUTHORIZED",
          message: "Authorization token required to pause candidate sessions",
        });
      }

      let initiatedBy = "proctor";
      if (authService) {
        const auth = authService.parseAuthHeader(request.headers.authorization);
        authService.assertTenantAccess(auth, session.organizationId);
        if (!["owner", "admin", "interviewer"].includes(auth.role)) {
          return reply.status(403).send({
            error: "FORBIDDEN",
            message: `Role '${auth.role}' is not authorized to pause candidate sessions`,
          });
        }
        initiatedBy = auth.memberId || auth.userId || auth.email || "proctor";
      }

      const paused = await sessionService.pauseSession(sessionId, body.reason, initiatedBy);
      return reply.status(200).send(paused);
    } catch (err: unknown) {
      if (err instanceof SessionNotFoundError) {
        return reply.status(404).send({ error: "SESSION_NOT_FOUND", message: err.message });
      }
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      if (err instanceof SessionInvalidStateError || err instanceof InvalidStateTransitionError) {
        return reply.status(409).send({ error: "INVALID_STATE", message: err.message });
      }
      throw err;
    }
  });

  // 6b. Proctor Controls: Resume Session & Extend Deadline (Task 15 & LOOP 10.0.1 Invariant 4)
  fastify.post("/:sessionId/resume", async (request, reply) => {
    const { sessionId } = request.params as { sessionId: string };

    try {
      const session = sessionService.getSession(sessionId);

      if (!request.headers.authorization) {
        return reply.status(401).send({
          error: "UNAUTHORIZED",
          message: "Authorization token required to resume candidate sessions",
        });
      }

      let initiatedBy = "proctor";
      if (authService) {
        const auth = authService.parseAuthHeader(request.headers.authorization);
        authService.assertTenantAccess(auth, session.organizationId);
        if (!["owner", "admin", "interviewer"].includes(auth.role)) {
          return reply.status(403).send({
            error: "FORBIDDEN",
            message: `Role '${auth.role}' is not authorized to resume candidate sessions`,
          });
        }
        initiatedBy = auth.memberId || auth.userId || auth.email || "proctor";
      }

      const resumed = await sessionService.resumeSession(sessionId, initiatedBy);
      return reply.status(200).send(resumed);
    } catch (err: unknown) {
      if (err instanceof SessionNotFoundError) {
        return reply.status(404).send({ error: "SESSION_NOT_FOUND", message: err.message });
      }
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      if (err instanceof SessionInvalidStateError || err instanceof InvalidStateTransitionError) {
        return reply.status(409).send({ error: "INVALID_STATE", message: err.message });
      }
      throw err;
    }
  });

  // 6c. Candidate Data Erasure & Privacy Compliance (LOOP 10.0.1 / LOOP 15.0.3 Hardening)
  // Immediate hard-deletion is restricted to organization owner/admin so candidates cannot wipe
  // misconduct, proctor, or AI telemetry evidence mid-review. Candidates use POST /:sessionId/erasure-request.
  fastify.delete("/:sessionId/data", async (request, reply) => {
    const { sessionId } = request.params as { sessionId: string };

    try {
      const session = sessionService.getSession(sessionId);

      if (!request.headers.authorization) {
        return reply.status(401).send({
          error: "UNAUTHORIZED",
          message: "Authorization token required to request candidate data erasure",
        });
      }

      if (authService) {
        const auth = authService.parseAuthHeader(request.headers.authorization);
        authService.assertTenantAccess(auth, session.organizationId);
        if (auth.role !== "owner" && auth.role !== "admin") {
          return reply.status(403).send({
            error: "FORBIDDEN",
            message:
              "Direct hard erasure requires company owner or admin authorization. Candidates may submit a formal erasure request via POST /erasure-request.",
          });
        }
      }

      const erasureResult = await sessionService.deleteSessionData(sessionId);
      return reply.status(200).send(erasureResult);
    } catch (err: unknown) {
      if (err instanceof SessionNotFoundError) {
        return reply.status(404).send({ error: "SESSION_NOT_FOUND", message: err.message });
      }
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      throw err;
    }
  });

  // 6d. Candidate Privacy Erasure Request Intake (Non-destructive audit log for employer fulfillment)
  fastify.post("/:sessionId/erasure-request", async (request, reply) => {
    const auth = (request as { auth?: AuthUserContext }).auth;
    if (!auth) {
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
    }
    const { sessionId } = request.params as { sessionId: string };
    try {
      const session = sessionService.getSession(sessionId);
      authService?.assertTenantAccess(auth, session.organizationId);
      if (auth.role === "candidate" && auth.sessionId !== sessionId) {
        return reply.status(403).send({
          error: "FORBIDDEN",
          message: "Candidates may only request privacy erasure for their own active session.",
        });
      }
      return reply.status(202).send({
        accepted: true,
        status: "ERASURE_REQUEST_LOGGED",
        sessionId,
        requestedByRole: auth.role,
        requestedAt: new Date().toISOString(),
        message:
          "Privacy erasure request recorded. Assessment integrity records remain preserved until fulfilled by an organization administrator.",
      });
    } catch (err: unknown) {
      if (err instanceof SessionNotFoundError) {
        return reply.status(404).send({ error: "SESSION_NOT_FOUND", message: err.message });
      }
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      throw err;
    }
  });

  // 7. Terminate Session (Admin / Interviewer emergency control)
  fastify.post("/:sessionId/terminate", async (request, reply) => {
    const auth = (request as { auth?: AuthUserContext }).auth;
    if (!auth) {
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
    }
    const { sessionId } = request.params as { sessionId: string };
    const body = (request.body as { reason?: string }) || {};
    const reason = body.reason || "Terminated by interviewer";

    try {
      const session = sessionService.getSession(sessionId);

      if (authService) {
        authService.assertTenantAccess(auth, session.organizationId);
      }
      if (!["owner", "admin", "interviewer"].includes(auth.role)) {
        return reply.status(403).send({
          error: "FORBIDDEN",
          message: `Role '${auth.role}' is not authorized to terminate candidate sessions`,
        });
      }

      const terminated = await sessionService.terminateSession(sessionId, reason);
      return reply.status(200).send(terminated);
    } catch (err: unknown) {
      if (err instanceof SessionNotFoundError) {
        return reply.status(404).send({ error: "SESSION_NOT_FOUND", message: err.message });
      }
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      throw err;
    }
  });

  // 8. List Sessions for Organization (Tenant & Company Member Guarded)
  fastify.get("/", async (request, reply) => {
    const auth = (request as { auth?: AuthUserContext }).auth;
    if (!auth) {
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
    }
    const query = request.query as { organizationId?: string };
    const orgId = query?.organizationId || auth.organizationId;

    try {
      if (authService) {
        authService.assertCompanyMember(auth);
        authService.assertTenantAccess(auth, orgId);
      }
    } catch (err: unknown) {
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication failed" });
    }

    const sessions = sessionService.listSessionsForOrg(orgId);
    return reply.status(200).send({ sessions, total: sessions.length });
  });

  // 9. Switch Active Task (Server-Authoritative Task State for AI Policy Binding)
  fastify.post("/:sessionId/active-task", async (request, reply) => {
    const auth = (request as { auth?: AuthUserContext }).auth;
    if (!auth) {
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
    }
    const { sessionId } = request.params as { sessionId: string };
    const bodyParse = z.object({ taskId: z.string().min(1) }).safeParse(request.body);
    if (!bodyParse.success) {
      return reply.status(400).send({
        error: "VALIDATION_FAILED",
        issues: bodyParse.error.issues,
      });
    }

    try {
      const session = sessionService.getSession(sessionId);
      if (authService) {
        authService.assertTenantAccess(auth, session.organizationId);
        authService.assertSessionAccess(auth, sessionId);
      }
      const updated = await sessionService.setActiveTask(sessionId, bodyParse.data.taskId);
      return reply.status(200).send({
        sessionId: updated.id,
        activeTaskId: updated.workspaceSnapshot.activeTaskId,
      });
    } catch (err: unknown) {
      if (err instanceof SessionNotFoundError) {
        return reply.status(404).send({ error: "SESSION_NOT_FOUND", message: err.message });
      }
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      if (err instanceof SessionLockedError) {
        return reply.status(410).send({ error: "SESSION_EXPIRED", message: err.message });
      }
      return reply.status(404).send({
        error: "TASK_NOT_FOUND",
        message: err instanceof Error ? err.message : "Task switch failed",
      });
    }
  });
};

