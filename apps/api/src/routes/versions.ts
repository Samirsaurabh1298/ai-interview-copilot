import type { FastifyPluginAsync } from "fastify";
import { PublishVersionRequestSchema, type AuthUserContext, type AssessmentTemplate } from "@ai-copilot/contracts";
import type { AssessmentVersioningService } from "../services/versioning.js";
import { VersionNotFoundError } from "../services/versioning.js";
import type { AssessmentTemplateService } from "../services/template.js";
import type { AuthService } from "../services/auth.js";
import { findFlagshipHiddenProbe } from "../seeds/flagship-challenges.js";
import {
  TenantAccessDeniedError,
  AuthorizationError,
} from "../services/auth.js";

export function collectMissingHiddenProbeWarnings(template?: AssessmentTemplate): string[] {
  if (!template?.tasks) return [];
  const hasTemplateProbe = Boolean(findFlagshipHiddenProbe({ slug: template.slug }));
  const warnings: string[] = [];
  for (const task of template.tasks) {
    if (task.type === "repository_task" || task.type === "coding_challenge") {
      const taskHasProbe = hasTemplateProbe || Boolean((task.config as Record<string, unknown>)?.hiddenDataProbe);
      if (!taskHasProbe) {
        warnings.push(
          `Task "${task.title}" (${task.type}) has no out-of-process hidden probe; grading relies on advisory in-process tests that can be gamed.`
        );
      }
    }
  }
  return warnings;
}

export const versionsRoutes: FastifyPluginAsync<{
  versioningService: AssessmentVersioningService;
  templateService: AssessmentTemplateService;
  authService?: AuthService;
}> = async (fastify, opts) => {
  const { versioningService, templateService, authService } = opts;

  // 1. Publish Immutable Version
  fastify.post("/templates/:templateId/versions", async (request, reply) => {
    const auth = (request as { auth?: AuthUserContext }).auth;
    if (!auth) {
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
    }

    const { templateId } = request.params as { templateId: string };
    const query = request.query as { organizationId?: string };

    const rawBody = (request.body as Record<string, any>) || {};
    const orgId = rawBody.organizationId || query?.organizationId || auth.organizationId;

    const parse = PublishVersionRequestSchema.safeParse({
      ...rawBody,
      templateId,
      organizationId: orgId,
    });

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
          message: `Role '${auth.role}' lacks permission to publish assessment versions`,
        });
      }

      const version = await versioningService.publishVersion(parse.data, templateService);
      const liveTemplate = templateService.getTemplateById(parse.data.organizationId, parse.data.templateId);
      const warnings = collectMissingHiddenProbeWarnings(liveTemplate);
      return reply.status(201).send({
        ...version,
        ...(warnings.length > 0 ? { warnings } : {}),
      });
    } catch (err) {
      if (err instanceof TenantAccessDeniedError || err instanceof AuthorizationError) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err.message });
      }
      if (err instanceof VersionNotFoundError) {
        return reply.status(404).send({ error: "TEMPLATE_NOT_FOUND", message: err.message });
      }
      throw err;
    }
  });

  // 2. List Versions for a Template (Tenant & Company Member Guarded)
  fastify.get("/templates/:templateId/versions", async (request, reply) => {
    const auth = (request as { auth?: AuthUserContext }).auth;
    if (!auth) {
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
    }

    const { templateId } = request.params as { templateId: string };
    const query = request.query as { organizationId?: string };
    const orgId = query?.organizationId || auth.organizationId;

    try {
      if (authService) {
        authService.assertTenantAccess(auth, orgId);
        authService.assertCompanyMember(auth);
      }
    } catch (err) {
      if (err instanceof TenantAccessDeniedError || err instanceof AuthorizationError) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err.message });
      }
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication failed" });
    }

    const versions = versioningService.listVersionsForTemplate(templateId, orgId);
    return reply.status(200).send({ versions, total: versions.length });
  });

  // 3. Get Immutable Version by ID (Tenant & Company Member Guarded)
  fastify.get("/versions/:versionId", async (request, reply) => {
    const auth = (request as { auth?: AuthUserContext }).auth;
    if (!auth) {
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
    }

    const { versionId } = request.params as { versionId: string };
    const query = request.query as { organizationId?: string };
    const version = versioningService.getVersionById(versionId, query?.organizationId);

    if (!version) {
      return reply.status(404).send({
        error: "VERSION_NOT_FOUND",
        message: `Assessment version '${versionId}' not found`,
      });
    }

    try {
      if (authService) {
        authService.assertTenantAccess(auth, version.organizationId);
        authService.assertCompanyMember(auth);
      }
    } catch (err) {
      if (err instanceof TenantAccessDeniedError || err instanceof AuthorizationError) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err.message });
      }
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication failed" });
    }

    return reply.status(200).send(version);
  });

  // 4. Verify Cryptographic Integrity (Tenant & Company Member Guarded)
  fastify.get("/versions/:versionId/verify", async (request, reply) => {
    const auth = (request as { auth?: AuthUserContext }).auth;
    if (!auth) {
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
    }

    const { versionId } = request.params as { versionId: string };
    const query = request.query as { organizationId?: string };

    try {
      const version = versioningService.getVersionById(versionId, query?.organizationId);
      if (version && authService) {
        authService.assertTenantAccess(auth, version.organizationId);
        authService.assertCompanyMember(auth);
      }

      const verification = versioningService.verifyVersionIntegrity(versionId);
      return reply.status(200).send({
        ...verification,
        ...(version ? { versionId: version.id, templateId: version.templateId } : {}),
      });
    } catch (err) {
      if (err instanceof TenantAccessDeniedError || err instanceof AuthorizationError) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err.message });
      }
      if (err instanceof VersionNotFoundError) {
        return reply.status(404).send({ error: "VERSION_NOT_FOUND", message: err.message });
      }
      throw err;
    }
  });
};

