import type { FastifyPluginAsync } from "fastify";
import {
  CreateInvitationRequestSchema,
  AcceptInvitationRequestSchema,
} from "@ai-copilot/contracts";
import type { CandidateInvitationService } from "../services/invitation.js";
import {
  InvitationNotFoundError,
  InvitationExpiredError,
  InvitationInvalidStateError,
} from "../services/invitation.js";
import type { AuthService } from "../services/auth.js";
import type { AssessmentVersioningService } from "../services/versioning.js";
import {
  TenantAccessDeniedError,
  AuthorizationError,
  isTenantOrAuthForbiddenError,
} from "../services/auth.js";

export class TokenBruteForceGuard {
  private failedAttempts: Map<string, number[]> = new Map();
  private maxAttempts: number;
  private windowMs: number;

  constructor(maxAttempts = 10, windowMs = 60_000) {
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
  }

  public isRateLimited(key: string): boolean {
    const now = Date.now();
    const timestamps = (this.failedAttempts.get(key) || []).filter(
      (ts) => now - ts < this.windowMs
    );
    this.failedAttempts.set(key, timestamps);
    return timestamps.length >= this.maxAttempts;
  }

  public recordFailure(key: string): void {
    const now = Date.now();
    const timestamps = (this.failedAttempts.get(key) || []).filter(
      (ts) => now - ts < this.windowMs
    );
    timestamps.push(now);
    this.failedAttempts.set(key, timestamps);
  }

  public reset(key: string): void {
    this.failedAttempts.delete(key);
  }
}

export const defaultTokenGuard = new TokenBruteForceGuard();

export const invitationsRoutes: FastifyPluginAsync<{
  invitationService: CandidateInvitationService;
  authService?: AuthService;
  versioningService?: AssessmentVersioningService;
  tokenGuard?: TokenBruteForceGuard;
}> = async (fastify, opts) => {
  const { invitationService, authService, versioningService } = opts;
  const guard = opts.tokenGuard || defaultTokenGuard;

  // 1. Create Candidate Invitation
  fastify.post("/", async (request, reply) => {
    const auth = (request as { auth?: ReturnType<AuthService["parseAuthHeader"]> }).auth;
    if (!auth) {
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
    }
    if (!["owner", "admin", "interviewer"].includes(auth.role)) {
      return reply.status(403).send({
        error: "FORBIDDEN",
        message: `Role '${auth.role}' is not authorized to issue candidate invitations`,
      });
    }

    const parse = CreateInvitationRequestSchema.safeParse(request.body);
    if (!parse.success) {
      return reply.status(400).send({
        error: "VALIDATION_FAILED",
        issues: parse.error.issues,
      });
    }

    try {
      if (authService) {
        authService.assertTenantAccess(auth, parse.data.organizationId);
      }

      if (!parse.data.versionId || parse.data.versionId.trim().length === 0) {
        return reply.status(400).send({
          error: "VERSION_REQUIRED",
          message: "An immutable published versionId is required to invite candidates. Publish a version first.",
        });
      }

      if (versioningService) {
        const ver = versioningService.getVersionById(parse.data.versionId, parse.data.organizationId);
        if (!ver || ver.templateId !== parse.data.templateId) {
          return reply.status(400).send({
            error: "INVALID_VERSION",
            message: `Published version '${parse.data.versionId}' was not found for template '${parse.data.templateId}'.`,
          });
        }
      }

      const memberId = auth.memberId;

      const invitation = await invitationService.createInvitation(parse.data, memberId);
      return reply.status(201).send(invitation);
    } catch (err: unknown) {
      if (isTenantOrAuthForbiddenError(err)) {
        const message = err instanceof Error ? err.message : "Forbidden";
        return reply.status(403).send({ error: "FORBIDDEN", message });
      }
      const message = err instanceof Error ? err.message : "Failed to create invitation";
      if (message.includes("does not exist") || message.includes("not found")) {
        return reply.status(400).send({ error: "INVITATION_CREATION_FAILED", message });
      }
      throw err;
    }
  });

  // 2. List Organization Invitations (Tenant & Company Member Guarded)
  fastify.get("/", async (request, reply) => {
    const auth = (request as { auth?: ReturnType<AuthService["parseAuthHeader"]> }).auth;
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
        const message = err instanceof Error ? err.message : "Forbidden";
        return reply.status(403).send({ error: "FORBIDDEN", message });
      }
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication failed" });
    }

    const rawInvitations = invitationService.listInvitations(orgId);
    // Blind reviewer protection: redact accommodation status/notes from reviewer/interviewer roles
    const role = auth.role;
    const invitations =
      role === "reviewer" || role === "interviewer"
        ? rawInvitations.map(({ accommodationMultiplier: _m, accommodationNote: _n, ...rest }) => rest)
        : rawInvitations;
    return reply.status(200).send({ invitations, total: invitations.length });
  });

  // 3. Verify Invitation Token (Candidate Onboarding Gateway with Rate Limiting)
  fastify.get("/verify/:token", async (request, reply) => {
    const { token } = request.params as { token: string };
    const clientKey = request.ip || "global-client";

    if (guard.isRateLimited(clientKey)) {
      return reply.status(429).send({
        error: "TOO_MANY_REQUESTS",
        message: "Too many failed invitation attempts. Rate limit exceeded, please wait.",
      });
    }

    try {
      const details = invitationService.verifyInvitation(token);
      guard.reset(clientKey);
      return reply.status(200).send(details);
    } catch (err: unknown) {
      if (err instanceof InvitationNotFoundError) {
        guard.recordFailure(clientKey);
        return reply.status(404).send({ error: "INVITATION_NOT_FOUND", message: err.message });
      }
      if (err instanceof InvitationExpiredError) {
        return reply.status(410).send({ error: "INVITATION_EXPIRED", message: err.message });
      }
      if (err instanceof InvitationInvalidStateError) {
        return reply.status(409).send({ error: "INVITATION_INVALID", message: err.message });
      }
      throw err;
    }
  });

  // 4. Accept Invitation & Bootstrap Candidate Assessment Workspace
  fastify.post("/accept/:token", async (request, reply) => {
    const { token } = request.params as { token: string };
    const clientKey = request.ip || "global-client";

    if (guard.isRateLimited(clientKey)) {
      return reply.status(429).send({
        error: "TOO_MANY_REQUESTS",
        message: "Too many failed invitation attempts. Rate limit exceeded, please wait.",
      });
    }

    const parse = AcceptInvitationRequestSchema.safeParse(request.body);
    if (!parse.success) {
      return reply.status(400).send({
        error: "VALIDATION_FAILED",
        issues: parse.error.issues,
      });
    }

    try {
      const sessionBootstrap = await invitationService.acceptInvitationAsync(token);
      guard.reset(clientKey);
      return reply.status(200).send(sessionBootstrap);
    } catch (err: unknown) {
      if (err instanceof InvitationNotFoundError) {
        guard.recordFailure(clientKey);
        return reply.status(404).send({ error: "INVITATION_NOT_FOUND", message: err.message });
      }
      if (err instanceof InvitationExpiredError) {
        return reply.status(410).send({ error: "INVITATION_EXPIRED", message: err.message });
      }
      if (err instanceof InvitationInvalidStateError) {
        return reply.status(409).send({ error: "INVITATION_INVALID", message: err.message });
      }
      throw err;
    }
  });

  // 5. Revoke Invitation
  fastify.post("/:invitationId/revoke", async (request, reply) => {
    const auth = (request as { auth?: ReturnType<AuthService["parseAuthHeader"]> }).auth;
    if (!auth) {
      return reply.status(401).send({ error: "UNAUTHORIZED", message: "Authentication required" });
    }
    const { invitationId } = request.params as { invitationId: string };
    const query = request.query as { organizationId?: string };
    const orgId = query?.organizationId || auth.organizationId;

    try {
      if (authService) {
        authService.assertTenantAccess(auth, orgId);
      }
      if (!["owner", "admin"].includes(auth.role)) {
        return reply.status(403).send({
          error: "FORBIDDEN",
          message: `Role '${auth.role}' cannot revoke invitations`,
        });
      }

      const revoked = await invitationService.revokeInvitation(orgId, invitationId);
      return reply.status(200).send(revoked);
    } catch (err: unknown) {
      if (err instanceof TenantAccessDeniedError || err instanceof AuthorizationError) {
        return reply.status(403).send({ error: "FORBIDDEN", message: err.message });
      }
      if (err instanceof InvitationNotFoundError) {
        return reply.status(404).send({ error: "INVITATION_NOT_FOUND", message: err.message });
      }
      throw err;
    }
  });
};

