import type { FastifyPluginAsync } from "fastify";
import type { SessionReplayService } from "../services/replay.js";
import type { AssessmentSessionService } from "../services/session.js";
import type { AuthService } from "../services/auth.js";
import { isTenantOrAuthForbiddenError } from "../services/auth.js";
import { SessionNotFoundError } from "../services/session.js";

export const replayRoutes: FastifyPluginAsync<{
  replayService: SessionReplayService;
  sessionService: AssessmentSessionService;
  authService?: AuthService;
}> = async (fastify, opts) => {
  const { replayService, sessionService, authService } = opts;

  fastify.get(
    "/:sessionId/replay",
    { preHandler: authService ? [authService.requireAuth()] : [] },
    async (request, reply) => {
      const { sessionId } = request.params as { sessionId: string };
      const auth = (request as { auth?: ReturnType<AuthService["parseAuthHeader"]> }).auth;

      try {
        if (authService && auth) {
          authService.assertCompanyMember(auth);
        }

        const session = sessionService.getSession(sessionId);

        if (authService && auth) {
          authService.assertTenantAccess(auth, session.organizationId);
        }

        const timeline = await replayService.buildReplayTimeline(sessionId);
        return reply.status(200).send(timeline);
      } catch (err: unknown) {
        if (err instanceof SessionNotFoundError || (err instanceof Error && err.name === "SessionNotFoundError")) {
          return reply.status(404).send({
            error: "SESSION_NOT_FOUND",
            message: err instanceof Error ? err.message : `Session '${sessionId}' not found.`,
          });
        }
        if (isTenantOrAuthForbiddenError(err)) {
          return reply.status(403).send({
            error: "FORBIDDEN",
            message: err instanceof Error ? err.message : "Forbidden",
          });
        }
        throw err;
      }
    }
  );
};
