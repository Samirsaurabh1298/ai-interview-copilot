import type { FastifyPluginAsync } from "fastify";
import type { AuthUserContext } from "@ai-copilot/contracts";
import type { AICostAnalyticsService } from "../services/analytics.js";
import type { AuthService } from "../services/auth.js";
import { isTenantOrAuthForbiddenError } from "../services/auth.js";

export const analyticsRoutes: FastifyPluginAsync<{
  analyticsService: AICostAnalyticsService;
  authService?: AuthService;
}> = async (fastify, opts) => {
  const { analyticsService, authService } = opts;

  function resolveAuthorizedOrgId(
    request: { auth?: AuthUserContext; query?: unknown }
  ): string | null {
    const auth = request.auth;
    if (!auth) return null;
    const query = request.query as { organizationId?: string } | undefined;
    const orgId = query?.organizationId || auth.organizationId;
    if (authService) {
      authService.assertCompanyMember(auth);
      authService.assertTenantAccess(auth, orgId);
    }
    return orgId;
  }

  // 1. Get Comprehensive AI Cost Analytics & Forecast
  fastify.get("/ai-costs", async (request, reply) => {
    const query = request.query as { organizationId?: string; period?: "7d" | "30d" | "all" };
    const period = query?.period ?? "30d";

    try {
      const orgId = resolveAuthorizedOrgId(request as { auth?: AuthUserContext; query?: unknown });
      if (!orgId) {
        return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
      }
      const analytics = analyticsService.getCostAnalytics(orgId, period);
      return reply.status(200).send(analytics);
    } catch (err: unknown) {
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({
          error: "FORBIDDEN",
          message: err instanceof Error ? err.message : "Forbidden",
        });
      }
      const message = err instanceof Error ? err.message : "Failed to compute cost analytics";
      return reply.status(400).send({ error: "ANALYTICS_FAILED", message });
    }
  });

  // 2. Get Burn Rate & Spend Runway Projections
  fastify.get("/burn-rate", async (request, reply) => {
    try {
      const orgId = resolveAuthorizedOrgId(request as { auth?: AuthUserContext; query?: unknown });
      if (!orgId) {
        return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
      }
      const analytics = analyticsService.getCostAnalytics(orgId, "30d");
      return reply.status(200).send({
        organizationId: orgId,
        allocatedMonthlyBudgetUsd: analytics.allocatedMonthlyBudgetUsd,
        totalCostUsd: analytics.totalCostUsd,
        projectedMonthlySpendUsd: analytics.projectedMonthlySpendUsd,
        runwayDaysRemaining: analytics.runwayDaysRemaining,
        isOverBudget: analytics.isOverBudget,
        dailyBurnRate: analytics.dailyBurnRate,
      });
    } catch (err: unknown) {
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({
          error: "FORBIDDEN",
          message: err instanceof Error ? err.message : "Forbidden",
        });
      }
      const message = err instanceof Error ? err.message : "Failed to compute burn rate";
      return reply.status(400).send({ error: "ANALYTICS_FAILED", message });
    }
  });

  // 3. Get Cost & Token Anomalies
  fastify.get("/anomalies", async (request, reply) => {
    try {
      const orgId = resolveAuthorizedOrgId(request as { auth?: AuthUserContext; query?: unknown });
      if (!orgId) {
        return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
      }
      const analytics = analyticsService.getCostAnalytics(orgId, "all");
      return reply.status(200).send({
        organizationId: orgId,
        anomalies: analytics.anomalies,
        total: analytics.anomalies.length,
      });
    } catch (err: unknown) {
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({
          error: "FORBIDDEN",
          message: err instanceof Error ? err.message : "Forbidden",
        });
      }
      const message = err instanceof Error ? err.message : "Failed to fetch anomalies";
      return reply.status(400).send({ error: "ANALYTICS_FAILED", message });
    }
  });
};

