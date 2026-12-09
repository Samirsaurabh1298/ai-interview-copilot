import type { FastifyPluginAsync } from "fastify";
import {
  MemberLoginRequestSchema,
  CandidateTokenRequestSchema,
  RequestMagicLinkRequestSchema,
  VerifyMagicLinkRequestSchema,
} from "@ai-copilot/contracts";
import type { AuthService } from "../services/auth.js";
import type { OrganizationService } from "../services/organization.js";
import { MagicLinkService, MagicLinkError } from "../services/magic-link.js";

export const authRoutes: FastifyPluginAsync<{
  authService: AuthService;
  orgService: OrganizationService;
  magicLinkService?: MagicLinkService;
  enableDemoLoginRoute?: boolean;
}> = async (fastify, opts) => {
  const { authService, orgService, enableDemoLoginRoute = true } = opts;
  const magicLinkService =
    opts.magicLinkService || new MagicLinkService(orgService);

  // 1. Single-Use Magic Login Link Request (Company Admin / Member Production Auth)
  fastify.post("/magic-link/request", async (request, reply) => {
    const parse = RequestMagicLinkRequestSchema.safeParse(request.body);
    if (!parse.success) {
      return reply.status(400).send({
        error: "VALIDATION_FAILED",
        issues: parse.error.issues,
      });
    }

    try {
      const result = await magicLinkService.requestMagicLink(
        parse.data.email,
        parse.data.organizationId,
        request.ip
      );
      return reply.status(200).send(result);
    } catch (err: unknown) {
      if (err instanceof MagicLinkError) {
        return reply.status(err.statusCode).send({
          error: err.code,
          message: err.message,
        });
      }
      throw err;
    }
  });

  // 2. Single-Use Magic Login Link Verification (Burns token on use)
  fastify.post("/magic-link/verify", async (request, reply) => {
    const parse = VerifyMagicLinkRequestSchema.safeParse(request.body);
    if (!parse.success) {
      return reply.status(400).send({
        error: "VALIDATION_FAILED",
        issues: parse.error.issues,
      });
    }

    try {
      await magicLinkService.checkVerifyRateLimit(request.ip);
      const record = await magicLinkService.verifyAndConsumeToken(
        parse.data.token
      );
      const member = await orgService.getMemberByIdFromDb(record.memberId);

      if (!member || member.status !== "active") {
        return reply.status(401).send({
          error: "MEMBER_INACTIVE_OR_REMOVED",
          message:
            "The account associated with this login link is no longer active.",
        });
      }

      const tokenResponse = authService.createMemberToken(member);
      return reply.status(200).send(tokenResponse);
    } catch (err: unknown) {
      if (err instanceof MagicLinkError) {
        return reply.status(err.statusCode).send({
          error: err.code,
          message: err.message,
        });
      }
      throw err;
    }
  });

  // 3. Member Login / Token Exchange (Disabled by default; dev/test opt-in only)
  if (enableDemoLoginRoute) {
    fastify.post("/token", async (request, reply) => {
      const parse = MemberLoginRequestSchema.safeParse(request.body);
      if (!parse.success) {
        return reply.status(400).send({
          error: "VALIDATION_FAILED",
          issues: parse.error.issues,
        });
      }

      const { organizationId, email } = parse.data;

      // Default-closed: strictly blocked unless ALLOW_DEMO_LOGIN === "true" AND
      // NODE_ENV is explicitly "development" or "test" AND APP_ENV is not pilot/staging/production.
      const nodeEnv = (process.env.NODE_ENV || "").trim().toLowerCase();
      const appEnv = (process.env.APP_ENV || "").trim().toLowerCase();
      const isAllowedNodeEnv = nodeEnv === "development" || nodeEnv === "test";
      const isBlockedAppEnv =
        appEnv === "pilot" || appEnv === "staging" || appEnv === "production";
      const allowDemoLogin = process.env.ALLOW_DEMO_LOGIN === "true";

      if (!isAllowedNodeEnv || isBlockedAppEnv || !allowDemoLogin) {
        return reply.status(403).send({
          error: "DEMO_LOGIN_DISABLED_IN_PRODUCTION",
          message:
            "Direct persona token generation without credentials is disabled by default and prohibited outside local development/test with explicit opt-in.",
        });
      }

      const org =
        orgService.getOrganizationById(organizationId) ||
        (await orgService.getRepo().findById(organizationId));
      if (!org) {
        return reply.status(404).send({
          error: "ORGANIZATION_NOT_FOUND",
          message: `Organization '${organizationId}' not found`,
        });
      }

      await orgService.flush();
      const dbMember = await orgService.getRepo().findMemberByEmail(organizationId, email);
      const member =
        dbMember && dbMember.status === "active"
          ? dbMember
          : orgService
              .listMembers(organizationId)
              .find((m) => m.email.toLowerCase() === email.toLowerCase().trim() && m.status === "active");

      if (!member) {
        return reply.status(401).send({
          error: "INVALID_CREDENTIALS",
          message: `No active member with email '${email}' in organization '${org.name}'`,
        });
      }

      const tokenResponse = authService.createMemberToken(member);
      return reply.status(200).send(tokenResponse);
    });
  }

  // 4. Candidate Ephemeral Token Issuance (Admin/Interviewer permission required)
  fastify.post(
    "/candidate-token",
    { preHandler: [authService.requireRole(["owner", "admin", "interviewer"])] },
    async (request, reply) => {
      const parse = CandidateTokenRequestSchema.safeParse(request.body);
      if (!parse.success) {
        return reply.status(400).send({
          error: "VALIDATION_FAILED",
          issues: parse.error.issues,
        });
      }

      const auth = (request as any).auth;
      // Tenant boundary guard: Interviewer cannot issue tokens for a different organization
      authService.assertTenantAccess(auth, parse.data.organizationId);

      const tokenResponse = authService.createCandidateToken(parse.data);
      return reply.status(201).send(tokenResponse);
    }
  );

  // 5. Current Authenticated Identity Profile
  fastify.get(
    "/me",
    { preHandler: [authService.requireAuth()] },
    async (request, reply) => {
      const auth = (request as any).auth;
      return reply.status(200).send({ user: auth });
    }
  );

  // 6. Member & Candidate Logout + Server-Side JWT + Magic Link Revocation (LOOP 12.0.1 / 12.0.3)
  fastify.post(
    "/logout",
    { preHandler: [authService.requireAuth()] },
    async (request, reply) => {
      const auth = (request as any).auth;
      if (auth.jti) {
        await magicLinkService.revokeJwt(auth.jti);
      }
      if (auth.memberId) {
        await magicLinkService.revokeAllMemberTokens(auth.memberId);
        await orgService.incrementMemberTokenVersion(auth.memberId);
      }
      return reply
        .status(200)
        .send({ success: true, message: "Logged out successfully." });
    }
  );
};

