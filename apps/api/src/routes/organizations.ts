import type { FastifyPluginAsync } from "fastify";
import {
  CreateOrganizationRequestSchema,
  InviteMemberRequestSchema,
  UpdateMemberRoleRequestSchema,
  UpdateRetentionPolicyRequestSchema,
} from "@ai-copilot/contracts";
import {
  OrganizationService,
  TenantNotFoundError,
  MembershipConflictError,
  MemberNotFoundError,
  TenantOperationForbiddenError,
} from "../services/organization.js";
import type { AuthService } from "../services/auth.js";
import {
  TenantAccessDeniedError,
  AuthorizationError,
  isTenantOrAuthForbiddenError,
} from "../services/auth.js";

export const organizationsRoutes: FastifyPluginAsync<{
  orgService: OrganizationService;
  authService?: AuthService;
}> = async (fastify, opts) => {
  const { orgService, authService } = opts;

  // 0. List Organizations (Scoped strictly to caller's own organization)
  fastify.get("/", async (request, reply) => {
    const auth = (request as { auth?: ReturnType<AuthService["parseAuthHeader"]> }).auth;
    if (!auth) {
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
    }
    if (authService) {
      try {
        authService.assertCompanyMember(auth);
      } catch (err) {
        return reply.status(403).send({
          error: "FORBIDDEN",
          message: err instanceof Error ? err.message : "Forbidden",
        });
      }
    }
    const org = orgService.getOrganizationById(auth.organizationId);
    const list = org ? [org] : [];
    return reply.status(200).send({ organizations: list, total: list.length });
  });

  // 1. Create Organization (Authenticated provisioning secret or platform owner/admin)
  fastify.post("/", async (request, reply) => {
    const auth = (request as { auth?: ReturnType<AuthService["parseAuthHeader"]> }).auth;
    if (auth && !["owner", "admin"].includes(auth.role)) {
      return reply.status(403).send({
        error: "FORBIDDEN",
        message: `Role '${auth.role}' is not authorized to provision organizations`,
      });
    }

    const parse = CreateOrganizationRequestSchema.safeParse(request.body);
    if (!parse.success) {
      return reply.status(400).send({
        error: "VALIDATION_FAILED",
        issues: parse.error.issues,
      });
    }

    try {
      const result = await orgService.createOrganizationAsync(parse.data);
      return reply.status(201).send(result);
    } catch (err) {
      if (err instanceof MembershipConflictError) {
        return reply.status(409).send({
          error: "ORGANIZATION_SLUG_CONFLICT",
          message: err.message,
        });
      }
      throw err;
    }
  });

  // 2. Get Organization by ID (Tenant & Company Member Guarded)
  fastify.get("/:orgId", async (request, reply) => {
    const { orgId } = request.params as { orgId: string };
    const auth = (request as { auth?: ReturnType<AuthService["parseAuthHeader"]> }).auth;
    if (!auth) {
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
    }
    try {
      if (authService) {
        authService.assertCompanyMember(auth);
        authService.assertTenantAccess(auth, orgId);
      }
    } catch (err) {
      return reply.status(403).send({
        error: "FORBIDDEN",
        message: err instanceof Error ? err.message : "Forbidden",
      });
    }

    const org = orgService.getOrganizationById(orgId);
    if (!org) {
      return reply.status(404).send({
        error: "ORGANIZATION_NOT_FOUND",
        message: `Organization with id '${orgId}' not found`,
      });
    }
    return reply.status(200).send(org);
  });

  // 3. Resolve Organization by Slug (Tenant & Company Member Guarded)
  fastify.get("/by-slug/:slug", async (request, reply) => {
    const { slug } = request.params as { slug: string };
    const auth = (request as { auth?: ReturnType<AuthService["parseAuthHeader"]> }).auth;
    if (!auth) {
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
    }
    const org = orgService.getOrganizationBySlug(slug);
    if (!org) {
      return reply.status(404).send({
        error: "ORGANIZATION_NOT_FOUND",
        message: `Organization with slug '${slug}' not found`,
      });
    }
    try {
      if (authService) {
        authService.assertCompanyMember(auth);
        authService.assertTenantAccess(auth, org.id);
      }
    } catch (err) {
      return reply.status(403).send({
        error: "FORBIDDEN",
        message: err instanceof Error ? err.message : "Forbidden",
      });
    }
    return reply.status(200).send(org);
  });

  // 4. Invite / Add Member (Tenant & Role Guarded)
  fastify.post("/:orgId/members", async (request, reply) => {
    const { orgId } = request.params as { orgId: string };
    const auth = (request as { auth?: ReturnType<AuthService["parseAuthHeader"]> }).auth;
    if (!auth) {
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
    }
    const parse = InviteMemberRequestSchema.safeParse(request.body);
    if (!parse.success) {
      return reply.status(400).send({
        error: "VALIDATION_FAILED",
        issues: parse.error.issues,
      });
    }

    try {
      if (authService) {
        authService.assertTenantAccess(auth, orgId);
        if (!["owner", "admin"].includes(auth.role)) {
          return reply.status(403).send({
            error: "FORBIDDEN",
            message: `Role '${auth.role}' is not authorized to add members`,
          });
        }
      }

      const member = await orgService.inviteMemberAsync(orgId, parse.data);
      return reply.status(201).send(member);
    } catch (err) {
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      if (err instanceof TenantNotFoundError) {
        return reply.status(404).send({ error: "ORGANIZATION_NOT_FOUND", message: err.message });
      }
      if (err instanceof MembershipConflictError) {
        return reply.status(409).send({ error: "MEMBER_ALREADY_EXISTS", message: err.message });
      }
      throw err;
    }
  });

  // 5. List Members (Tenant Guarded)
  fastify.get("/:orgId/members", async (request, reply) => {
    const { orgId } = request.params as { orgId: string };
    const auth = (request as { auth?: ReturnType<AuthService["parseAuthHeader"]> }).auth;
    if (!auth) {
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
    }
    try {
      if (authService) {
        authService.assertTenantAccess(auth, orgId);
        authService.assertCompanyMember(auth);
      }

      const members = orgService.listMembers(orgId);
      return reply.status(200).send({ members, total: members.length });
    } catch (err) {
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      if (err instanceof TenantNotFoundError) {
        return reply.status(404).send({ error: "ORGANIZATION_NOT_FOUND", message: err.message });
      }
      throw err;
    }
  });

  // 6. Update Member Role (Tenant & Role Guarded)
  fastify.patch("/:orgId/members/:memberId", async (request, reply) => {
    const { orgId, memberId } = request.params as { orgId: string; memberId: string };
    const auth = (request as { auth?: ReturnType<AuthService["parseAuthHeader"]> }).auth;
    if (!auth) {
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
    }
    const parse = UpdateMemberRoleRequestSchema.safeParse(request.body);
    if (!parse.success) {
      return reply.status(400).send({
        error: "VALIDATION_FAILED",
        issues: parse.error.issues,
      });
    }

    try {
      if (authService) {
        authService.assertTenantAccess(auth, orgId);
        if (!["owner", "admin"].includes(auth.role)) {
          return reply.status(403).send({
            error: "FORBIDDEN",
            message: `Role '${auth.role}' is not authorized to update member roles`,
          });
        }
      }

      const updated = await orgService.updateMemberRoleAsync(orgId, memberId, parse.data.role);
      return reply.status(200).send(updated);
    } catch (err) {
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      if (err instanceof TenantNotFoundError) {
        return reply.status(404).send({ error: "ORGANIZATION_NOT_FOUND", message: err.message });
      }
      if (err instanceof MemberNotFoundError) {
        return reply.status(404).send({ error: "MEMBER_NOT_FOUND", message: err.message });
      }
      if (err instanceof TenantOperationForbiddenError) {
        return reply.status(403).send({ error: "FORBIDDEN_OPERATION", message: err.message });
      }
      throw err;
    }
  });

  // 7. Remove Member (Tenant & Role Guarded)
  fastify.delete("/:orgId/members/:memberId", async (request, reply) => {
    const { orgId, memberId } = request.params as { orgId: string; memberId: string };
    const auth = (request as { auth?: ReturnType<AuthService["parseAuthHeader"]> }).auth;
    if (!auth) {
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
    }
    try {
      if (authService) {
        authService.assertTenantAccess(auth, orgId);
        if (!["owner", "admin"].includes(auth.role)) {
          return reply.status(403).send({
            error: "FORBIDDEN",
            message: `Role '${auth.role}' is not authorized to remove members`,
          });
        }
      }

      await orgService.removeMemberAsync(orgId, memberId);
      return reply.status(204).send();
    } catch (err) {
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      if (err instanceof TenantNotFoundError) {
        return reply.status(404).send({ error: "ORGANIZATION_NOT_FOUND", message: err.message });
      }
      if (err instanceof MemberNotFoundError) {
        return reply.status(404).send({ error: "MEMBER_NOT_FOUND", message: err.message });
      }
      if (err instanceof TenantOperationForbiddenError) {
        return reply.status(403).send({ error: "FORBIDDEN_OPERATION", message: err.message });
      }
      throw err;
    }
  });

  // 8. Update Organization Data Retention Policy (Owner / Admin Only)
  fastify.patch("/:orgId/retention", async (request, reply) => {
    const { orgId } = request.params as { orgId: string };
    const auth = (request as { auth?: ReturnType<AuthService["parseAuthHeader"]> }).auth;
    if (!auth) {
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
    }
    const parse = UpdateRetentionPolicyRequestSchema.safeParse(request.body);
    if (!parse.success) {
      return reply.status(400).send({
        error: "VALIDATION_FAILED",
        issues: parse.error.issues,
      });
    }

    try {
      if (authService) {
        authService.assertTenantAccess(auth, orgId);
        if (!["owner", "admin"].includes(auth.role)) {
          return reply.status(403).send({
            error: "FORBIDDEN",
            message: `Role '${auth.role}' is not authorized to configure organization data retention policy`,
          });
        }
      }

      const updated = await orgService.updateRetentionDaysAsync(orgId, parse.data.dataRetentionDays);
      return reply.status(200).send(updated);
    } catch (err) {
      if (isTenantOrAuthForbiddenError(err)) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err instanceof Error ? err.message : "Forbidden" });
      }
      if (err instanceof TenantNotFoundError) {
        return reply.status(404).send({ error: "ORGANIZATION_NOT_FOUND", message: err.message });
      }
      throw err;
    }
  });
};

