import type { FastifyPluginAsync } from "fastify";
import type { UsageLedgerService } from "../services/ledger.js";
import type { AuthService } from "../services/auth.js";

export const usageRoutes: FastifyPluginAsync<{
  ledger: UsageLedgerService;
  authService?: AuthService;
}> = async (fastify, opts) => {
  const { ledger, authService } = opts;

  fastify.get("/", async (request, reply) => {
    const auth = (request as { auth?: ReturnType<AuthService["parseAuthHeader"]> }).auth;
    if (authService && (!auth || !["owner", "admin"].includes(auth.role))) {
      return reply.status(403).send({
        error: "FORBIDDEN",
        message: "Only organization owners and admins may inspect organization AI usage quota.",
      });
    }

    const summary = ledger.getAccountUsageSummary();
    return reply.status(200).send({
      quota: {
        plan: "pro_beta",
        monthlyAllowanceUsd: 25.0,
        remainingUsd: Math.max(0, 25.0 - summary.totalCostUsd),
      },
      usage: summary,
    });
  });

  fastify.get("/sessions", async (request, reply) => {
    const auth = (request as { auth?: ReturnType<AuthService["parseAuthHeader"]> }).auth;
    if (authService && (!auth || !["owner", "admin", "interviewer"].includes(auth.role))) {
      return reply.status(403).send({
        error: "FORBIDDEN",
        message: "Company member role required to view AI usage sessions.",
      });
    }

    const query = request.query as { userId?: string } | undefined;
    const userId = query?.userId ?? auth?.userId ?? "default_local_user";
    const sessions = ledger.listSessions(userId);
    return reply.status(200).send({
      sessions,
      count: sessions.length,
    });
  });
};
