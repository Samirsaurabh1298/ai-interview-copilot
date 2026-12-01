import type { FastifyPluginAsync } from "fastify";
import type { AuthService } from "../services/auth.js";
import { isTenantOrAuthForbiddenError } from "../services/auth.js";
import { TenantNotFoundError } from "../services/organization.js";
import type { ComplianceAuditService } from "../services/compliance-audit.js";
import type { DataRetentionProcessor } from "../services/data-retention-processor.js";
import type { ComplianceRepository } from "../repositories/compliance.repo.js";

export const complianceRoutes: FastifyPluginAsync<{
  complianceAuditService: ComplianceAuditService;
  retentionProcessor: DataRetentionProcessor;
  complianceRepo: ComplianceRepository;
  authService: AuthService;
}> = async (fastify, opts) => {
  const { complianceAuditService, retentionProcessor, complianceRepo, authService } = opts;

  function authorizeAdminOrOwner(authHeader: string | undefined, orgId: string) {
    if (!authHeader) {
      return { status: 401 as const, error: "UNAUTHORIZED", message: "Authorization header required" };
    }
    const auth = authService.parseAuthHeader(authHeader);
    authService.assertTenantAccess(auth, orgId);
    if (!["owner", "admin"].includes(auth.role)) {
      return {
        status: 403 as const,
        error: "FORBIDDEN",
        message: `Role '${auth.role}' is not authorized to access compliance and audit reports`,
      };
    }
    return { status: 200 as const, auth };
  }

  // 1. Human-vs-AI Override & Calibration Audit Report (Admin / Owner only)
  fastify.get("/:orgId/compliance/override-audit", async (request, reply) => {
    const { orgId } = request.params as { orgId: string };
    try {
      const check = authorizeAdminOrOwner(request.headers.authorization, orgId);
      if (check.status !== 200) {
        return reply.status(check.status).send({ error: check.error, message: check.message });
      }

      const report = await complianceAuditService.generateOverrideAuditReport(orgId);
      return reply.status(200).send(report);
    } catch (err) {
      if (isTenantOrAuthForbiddenError(err)) {
        return reply
          .status(403)
          .send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      if (err instanceof TenantNotFoundError) {
        return reply.status(404).send({ error: "ORGANIZATION_NOT_FOUND", message: err.message });
      }
      throw err;
    }
  });

  // 2. 1-Click Export Compliance Audit Report (HTML or JSON)
  fastify.get("/:orgId/compliance/override-audit/export", async (request, reply) => {
    const { orgId } = request.params as { orgId: string };
    const { format } = (request.query as { format?: string }) ?? {};
    try {
      const check = authorizeAdminOrOwner(request.headers.authorization, orgId);
      if (check.status !== 200) {
        return reply.status(check.status).send({ error: check.error, message: check.message });
      }

      const report = await complianceAuditService.generateOverrideAuditReport(orgId);
      if (format === "json") {
        return reply
          .header("Content-Type", "application/json; charset=utf-8")
          .header(
            "Content-Disposition",
            `attachment; filename="compliance-override-audit-${orgId}.json"`
          )
          .status(200)
          .send(report);
      }

      const html = complianceAuditService.exportOverrideAuditToHtml(report);
      return reply
        .header("Content-Type", "text/html; charset=utf-8")
        .header(
          "Content-Disposition",
          `attachment; filename="compliance-override-audit-${orgId}.html"`
        )
        .status(200)
        .send(html);
    } catch (err) {
      if (isTenantOrAuthForbiddenError(err)) {
        return reply
          .status(403)
          .send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      if (err instanceof TenantNotFoundError) {
        return reply.status(404).send({ error: "ORGANIZATION_NOT_FOUND", message: err.message });
      }
      throw err;
    }
  });

  // 3. List AI Disclosure Receipts (EU AI Act Art. 50 Audit, Admin / Owner only)
  fastify.get("/:orgId/compliance/disclosure-receipts", async (request, reply) => {
    const { orgId } = request.params as { orgId: string };
    try {
      const check = authorizeAdminOrOwner(request.headers.authorization, orgId);
      if (check.status !== 200) {
        return reply.status(check.status).send({ error: check.error, message: check.message });
      }
      const receipts = await complianceRepo.listDisclosureReceiptsByOrg(orgId);
      return reply.status(200).send({ receipts, total: receipts.length });
    } catch (err) {
      if (isTenantOrAuthForbiddenError(err)) {
        return reply
          .status(403)
          .send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      throw err;
    }
  });

  // 4. Manual Retention Purge Sweep Trigger (Admin / Owner only)
  fastify.post("/:orgId/compliance/retention-sweep", async (request, reply) => {
    const { orgId } = request.params as { orgId: string };
    try {
      const check = authorizeAdminOrOwner(request.headers.authorization, orgId);
      if (check.status !== 200) {
        return reply.status(check.status).send({ error: check.error, message: check.message });
      }

      const logs = await retentionProcessor.sweep("manual_admin", orgId);
      const totalPurged = logs.reduce((sum, l) => sum + l.purgedSessionsCount, 0);
      return reply.status(200).send({ logs, totalPurged });
    } catch (err) {
      if (isTenantOrAuthForbiddenError(err)) {
        return reply
          .status(403)
          .send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      throw err;
    }
  });
};
