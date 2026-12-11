import type { FastifyPluginAsync } from "fastify";
import {
  CreateTemplateRequestSchema,
  UpdateTemplateRequestSchema,
  type AuthUserContext,
} from "@ai-copilot/contracts";
import type { AssessmentTemplateService } from "../services/template.js";
import {
  TemplateNotFoundError,
  TemplateConflictError,
  TemplateImmutableError,
} from "../services/template.js";
import type { AuthService } from "../services/auth.js";
import { isTenantOrAuthForbiddenError } from "../services/auth.js";

export const templatesRoutes: FastifyPluginAsync<{
  templateService: AssessmentTemplateService;
  authService?: AuthService;
}> = async (fastify, opts) => {
  const { templateService, authService } = opts;

  function requireAuth(request: { auth?: AuthUserContext }): AuthUserContext | null {
    return request.auth ?? null;
  }

  // 1. Create Template
  fastify.post("/", async (request, reply) => {
    const auth = requireAuth(request as { auth?: AuthUserContext });
    if (!auth) {
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
    }

    const parse = CreateTemplateRequestSchema.safeParse(request.body);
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
          message: `Role '${auth.role}' lacks permission to create templates`,
        });
      }

      const template = await templateService.createTemplateAsync(parse.data);
      return reply.status(201).send(template);
    } catch (err) {
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      if (err instanceof TemplateConflictError) {
        return reply.status(409).send({ error: "TEMPLATE_SLUG_CONFLICT", message: err.message });
      }
      throw err;
    }
  });

  // 2. List Templates for an Organization (Tenant & Company Member Guarded)
  fastify.get("/", async (request, reply) => {
    const auth = requireAuth(request as { auth?: AuthUserContext });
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
    } catch (err) {
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication failed" });
    }

    const templates = templateService.listTemplates(orgId);
    return reply.status(200).send({ templates, total: templates.length });
  });

  // 2b. List Flagship Vetted Multi-File Repository Templates (Company Member Only)
  fastify.get("/flagship", async (request, reply) => {
    const auth = requireAuth(request as { auth?: AuthUserContext });
    if (!auth) {
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
    }
    try {
      if (authService) {
        authService.assertCompanyMember(auth);
      }
    } catch (err) {
      return reply.status(403).send({
        error: "FORBIDDEN",
        message: err instanceof Error ? err.message : "Forbidden",
      });
    }

    const { templates, notice } = templateService.listFlagshipTemplatesWithNotice();
    return reply.status(200).send({
      templates,
      total: templates.length,
      ...(notice ? { notice } : {}),
    });
  });

  // 2c. Import / Clone a Flagship Challenge into Organization's Assessment Studio
  fastify.post("/flagship/:slug/clone", async (request, reply) => {
    const auth = requireAuth(request as { auth?: AuthUserContext });
    if (!auth) {
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
    }

    const { slug } = request.params as { slug: string };
    const body = (request.body as { organizationId?: string } | undefined) ?? {};
    const query = request.query as { organizationId?: string } | undefined;
    const orgId = body.organizationId ?? query?.organizationId ?? auth.organizationId;

    try {
      if (authService) {
        authService.assertCompanyMember(auth);
        authService.assertTenantAccess(auth, orgId);
      }
      if (!["owner", "admin"].includes(auth.role)) {
        return reply.status(403).send({
          error: "FORBIDDEN",
          message: `Role '${auth.role}' lacks permission to import templates`,
        });
      }

      const cloned = await templateService.cloneFlagshipTemplateAsync(orgId, slug, auth.memberId);
      return reply.status(201).send(cloned);
    } catch (err) {
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      if (err instanceof TemplateNotFoundError) {
        return reply.status(404).send({ error: "FLAGSHIP_NOT_FOUND", message: err.message });
      }
      throw err;
    }
  });

  // 3. Get Template by ID (Tenant & Company Member Guarded)
  fastify.get("/:templateId", async (request, reply) => {
    const auth = requireAuth(request as { auth?: AuthUserContext });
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
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication failed" });
    }

    const template = templateService.getTemplateById(orgId, templateId);
    if (!template) {
      return reply.status(404).send({
        error: "TEMPLATE_NOT_FOUND",
        message: `Template '${templateId}' not found in organization '${orgId}'`,
      });
    }

    return reply.status(200).send(template);
  });

  // 4. Update Template
  fastify.patch("/:templateId", async (request, reply) => {
    const auth = requireAuth(request as { auth?: AuthUserContext });
    if (!auth) {
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
    }

    const { templateId } = request.params as { templateId: string };
    const query = request.query as { organizationId?: string };
    const orgId = query?.organizationId || auth.organizationId;

    const parse = UpdateTemplateRequestSchema.safeParse(request.body);
    if (!parse.success) {
      return reply.status(400).send({
        error: "VALIDATION_FAILED",
        issues: parse.error.issues,
      });
    }

    try {
      if (authService) {
        authService.assertTenantAccess(auth, orgId);
        authService.assertCompanyMember(auth);
      }
      if (!["owner", "admin"].includes(auth.role)) {
        return reply.status(403).send({
          error: "FORBIDDEN",
          message: `Role '${auth.role}' lacks permission to modify templates`,
        });
      }

      const updated = await templateService.updateTemplateAsync(orgId, templateId, parse.data);
      return reply.status(200).send(updated);
    } catch (err) {
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      if (err instanceof TemplateImmutableError) {
        return reply.status(409).send({
          error: "TEMPLATE_PUBLISHED_IMMUTABLE",
          message: err.message,
        });
      }
      if (err instanceof TemplateNotFoundError) {
        return reply.status(404).send({ error: "TEMPLATE_NOT_FOUND", message: err.message });
      }
      throw err;
    }
  });

  // 5. Publish Template
  fastify.post("/:templateId/publish", async (request, reply) => {
    const auth = requireAuth(request as { auth?: AuthUserContext });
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
      if (!["owner", "admin"].includes(auth.role)) {
        return reply.status(403).send({
          error: "FORBIDDEN",
          message: `Role '${auth.role}' lacks permission to publish templates`,
        });
      }

      const published = await templateService.publishTemplateAsync(orgId, templateId);
      return reply.status(200).send(published);
    } catch (err) {
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      if (err instanceof TemplateImmutableError) {
        return reply.status(409).send({
          error: "TEMPLATE_PUBLISHED_IMMUTABLE",
          message: err.message,
        });
      }
      if (err instanceof TemplateNotFoundError) {
        return reply.status(404).send({ error: "TEMPLATE_NOT_FOUND", message: err.message });
      }
      throw err;
    }
  });

  // 6. Delete Template
  fastify.delete("/:templateId", async (request, reply) => {
    const auth = requireAuth(request as { auth?: AuthUserContext });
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
      if (!["owner", "admin"].includes(auth.role)) {
        return reply.status(403).send({
          error: "FORBIDDEN",
          message: `Role '${auth.role}' lacks permission to delete templates`,
        });
      }

      templateService.deleteTemplate(orgId, templateId);
      return reply.status(204).send();
    } catch (err) {
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      if (err instanceof TemplateImmutableError) {
        return reply.status(409).send({
          error: "TEMPLATE_PUBLISHED_IMMUTABLE",
          message: err.message,
        });
      }
      if (err instanceof TemplateNotFoundError) {
        return reply.status(404).send({ error: "TEMPLATE_NOT_FOUND", message: err.message });
      }
      throw err;
    }
  });
};

