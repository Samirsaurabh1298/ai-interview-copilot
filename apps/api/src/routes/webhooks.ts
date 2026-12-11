import type { FastifyPluginAsync } from "fastify";
import {
  CreateWebhookSubscriptionRequestSchema,
  type AuthUserContext,
} from "@ai-copilot/contracts";
import type { WebhookService } from "../services/webhook.js";
import type { AuthService } from "../services/auth.js";
import { isTenantOrAuthForbiddenError } from "../services/auth.js";

export const webhooksRoutes: FastifyPluginAsync<{
  webhookService: WebhookService;
  authService?: AuthService;
}> = async (fastify, opts) => {
  const { webhookService, authService } = opts;

  function authorizeWebhookAccess(
    request: { auth?: AuthUserContext; query?: unknown },
    adminOnly: boolean
  ): { auth: AuthUserContext; orgId: string } {
    const auth = request.auth;
    if (!auth) {
      throw new Error("UNAUTHORIZED");
    }
    const query = request.query as { organizationId?: string } | undefined;
    const orgId = query?.organizationId || auth.organizationId;
    if (authService) {
      authService.assertCompanyMember(auth);
      authService.assertTenantAccess(auth, orgId);
    }
    if (adminOnly && !["owner", "admin"].includes(auth.role)) {
      throw new Error(`ROLE_FORBIDDEN:${auth.role}`);
    }
    return { auth, orgId };
  }

  // 1. Create Webhook Subscription (Owner/Admin only)
  fastify.post("/subscriptions", async (request, reply) => {
    const auth = (request as { auth?: AuthUserContext }).auth;
    if (!auth) {
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
    }
    const parse = CreateWebhookSubscriptionRequestSchema.safeParse(request.body);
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
      if (!["owner", "admin"].includes(auth.role)) {
        return reply.status(403).send({
          error: "FORBIDDEN",
          message: `Role '${auth.role}' is not authorized to configure webhooks`,
        });
      }

      const subscription = await webhookService.createSubscription(parse.data);
      return reply.status(201).send(subscription);
    } catch (err: unknown) {
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({
          error: "FORBIDDEN",
          message: err instanceof Error ? err.message : "Forbidden",
        });
      }
      if (err instanceof Error && err.message.includes("not found")) {
        return reply.status(400).send({ error: "SUBSCRIPTION_CREATION_FAILED", message: err.message });
      }
      throw err;
    }
  });

  // 2. List Webhook Subscriptions for Organization
  fastify.get("/subscriptions", async (request, reply) => {
    try {
      const { orgId } = authorizeWebhookAccess(
        request as { auth?: AuthUserContext; query?: unknown },
        false
      );
      const subscriptions = webhookService.listSubscriptions(orgId);
      return reply.status(200).send({ subscriptions, total: subscriptions.length });
    } catch (err: unknown) {
      if (err instanceof Error && err.message === "UNAUTHORIZED") {
        return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
      }
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({
          error: "FORBIDDEN",
          message: err instanceof Error ? err.message : "Forbidden",
        });
      }
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication failed" });
    }
  });

  // 3. Delete Webhook Subscription
  fastify.delete("/subscriptions/:subscriptionId", async (request, reply) => {
    const { subscriptionId } = request.params as { subscriptionId: string };
    try {
      const { orgId } = authorizeWebhookAccess(
        request as { auth?: AuthUserContext; query?: unknown },
        true
      );
      const deleted = await webhookService.deleteSubscription(orgId, subscriptionId);
      if (!deleted) {
        return reply.status(404).send({
          error: "NOT_FOUND",
          message: `Webhook subscription '${subscriptionId}' not found`,
        });
      }
      return reply.status(204).send();
    } catch (err: unknown) {
      if (err instanceof Error && err.message === "UNAUTHORIZED") {
        return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
      }
      if (err instanceof Error && err.message.startsWith("ROLE_FORBIDDEN:")) {
        return reply.status(403).send({
          error: "FORBIDDEN",
          message: `Role '${err.message.split(":")[1]}' is not authorized to delete webhooks`,
        });
      }
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({
          error: "FORBIDDEN",
          message: err instanceof Error ? err.message : "Forbidden",
        });
      }
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication failed" });
    }
  });

  // 4. Test Webhook Dispatch (Ping test endpoint)
  fastify.post("/subscriptions/:subscriptionId/test", async (request, reply) => {
    const { subscriptionId } = request.params as { subscriptionId: string };
    try {
      const { orgId } = authorizeWebhookAccess(
        request as { auth?: AuthUserContext; query?: unknown },
        false
      );
      const sub = webhookService.getSubscription(orgId, subscriptionId);
      if (!sub) {
        return reply.status(404).send({
          error: "NOT_FOUND",
          message: `Webhook subscription '${subscriptionId}' not found in organization`,
        });
      }

      const testEvent = {
        eventId: "test_ping_" + Date.now(),
        eventType: "test.ping" as const,
        timestamp: new Date(),
        organizationId: orgId,
        data: {
          message: "Webhook delivery test ping from AI Interview Copilot",
          subscriptionId: sub.id,
          targetUrl: sub.targetUrl,
          format: sub.format,
        },
      };

      const deliveryLogs = await webhookService.dispatch(testEvent);
      const log = deliveryLogs.find((l) => l.subscriptionId === subscriptionId);

      return reply.status(200).send({
        success: log?.success ?? false,
        deliveryLog: log,
      });
    } catch (err: unknown) {
      if (err instanceof Error && err.message === "UNAUTHORIZED") {
        return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
      }
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({
          error: "FORBIDDEN",
          message: err instanceof Error ? err.message : "Forbidden",
        });
      }
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication failed" });
    }
  });

  // 5. Query Webhook Delivery Logs
  fastify.get("/logs", async (request, reply) => {
    const query = request.query as { organizationId?: string; subscriptionId?: string };
    try {
      const { orgId } = authorizeWebhookAccess(
        request as { auth?: AuthUserContext; query?: unknown },
        false
      );
      const logs = webhookService.listDeliveryLogs(orgId, query?.subscriptionId);
      return reply.status(200).send({ logs, total: logs.length });
    } catch (err: unknown) {
      if (err instanceof Error && err.message === "UNAUTHORIZED") {
        return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
      }
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({
          error: "FORBIDDEN",
          message: err instanceof Error ? err.message : "Forbidden",
        });
      }
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication failed" });
    }
  });
};

