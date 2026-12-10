import type { FastifyInstance } from "fastify";
import type {
  MembershipRole,
  Organization,
  OrganizationMember,
} from "@ai-copilot/contracts";
import type { OrganizationService } from "../services/organization.js";

export function getProvisioningHeaders(app: FastifyInstance): Record<string, string> {
  const secret = (app as unknown as { provisioningSecret?: string }).provisioningSecret;
  if (!secret) {
    throw new Error("Test provisioningSecret is not attached to Fastify instance");
  }
  return { "x-provisioning-secret": secret };
}

export async function getSeededAcmeAuth(
  app: FastifyInstance,
  email = "lead@acme.corp"
): Promise<{ orgId: string; organization: Organization; token: string }> {
  const orgService = (app as unknown as { orgService: OrganizationService }).orgService;
  const orgs = orgService.listOrganizations();
  const org = orgs[0];
  if (!org) {
    throw new Error("No seeded organization found");
  }

  const res = await app.inject({
    method: "POST",
    url: "/api/v1/auth/token",
    payload: { organizationId: org.id, email },
  });

  if (res.statusCode !== 200) {
    throw new Error(`Failed to login seeded member ${email}: ${res.statusCode} ${res.body}`);
  }

  const { token } = JSON.parse(res.body) as { token: string };
  return { orgId: org.id, organization: org, token };
}

export async function createAuthedTestOrg(
  app: FastifyInstance,
  input?: {
    name?: string;
    slug?: string;
    ownerEmail?: string;
    ownerName?: string;
    plan?: "pilot" | "standard" | "enterprise";
  }
): Promise<{
  organization: Organization;
  ownerMember: OrganizationMember;
  token: string;
}> {
  const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/organizations",
    headers: getProvisioningHeaders(app),
    payload: {
      name: input?.name ?? `Test Org ${unique}`,
      slug: input?.slug ?? `test-org-${unique}`,
      ownerEmail: input?.ownerEmail ?? `owner_${unique}@test.corp`,
      ownerName: input?.ownerName ?? "Test Owner",
      plan: input?.plan ?? "enterprise",
    },
  });

  if (res.statusCode !== 201) {
    throw new Error(`Failed to create authed test org: ${res.statusCode} ${res.body}`);
  }

  const { organization, ownerMember } = JSON.parse(res.body) as {
    organization: Organization;
    ownerMember: OrganizationMember;
  };

  const authRes = await app.inject({
    method: "POST",
    url: "/api/v1/auth/token",
    payload: {
      organizationId: organization.id,
      email: ownerMember.email,
    },
  });

  if (authRes.statusCode !== 200) {
    throw new Error(`Failed to exchange owner token: ${authRes.statusCode} ${authRes.body}`);
  }

  const { token } = JSON.parse(authRes.body) as { token: string };
  return { organization, ownerMember, token };
}

export async function createAuthedMember(
  app: FastifyInstance,
  orgId: string,
  ownerToken: string,
  input: { name: string; email: string; role: MembershipRole }
): Promise<{ member: OrganizationMember; token: string }> {
  const addRes = await app.inject({
    method: "POST",
    url: `/api/v1/organizations/${orgId}/members`,
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: input,
  });

  if (addRes.statusCode !== 201) {
    throw new Error(`Failed to add member ${input.email}: ${addRes.statusCode} ${addRes.body}`);
  }

  const member = JSON.parse(addRes.body) as OrganizationMember;
  const authRes = await app.inject({
    method: "POST",
    url: "/api/v1/auth/token",
    payload: { organizationId: orgId, email: input.email },
  });

  if (authRes.statusCode !== 200) {
    throw new Error(`Failed to exchange member token: ${authRes.statusCode} ${authRes.body}`);
  }

  const { token } = JSON.parse(authRes.body) as { token: string };
  return { member, token };
}

export async function ensurePublishedVersionId(
  app: FastifyInstance,
  orgId: string,
  templateId: string,
  token: string
): Promise<string> {
  const pubRes = await app.inject({
    method: "POST",
    url: `/api/v1/templates/${templateId}/versions`,
    headers: { Authorization: `Bearer ${token}` },
    payload: {
      organizationId: orgId,
      versionType: "patch",
      changelogNotes: "Test fixture published snapshot",
    },
  });
  if (pubRes.statusCode === 201) {
    return (JSON.parse(pubRes.body) as { id: string }).id;
  }
  const listRes = await app.inject({
    method: "GET",
    url: `/api/v1/templates/${templateId}/versions?organizationId=${orgId}`,
    headers: { Authorization: `Bearer ${token}` },
  });
  const versions = (JSON.parse(listRes.body) as { versions?: Array<{ id: string }> }).versions ?? [];
  if (!versions[0]?.id) {
    throw new Error(`Failed to publish/fetch version for ${templateId}: ${pubRes.statusCode} ${pubRes.body}`);
  }
  return versions[0].id;
}

export async function issueInvitedCandidateSession(
  app: FastifyInstance,
  orgId: string,
  templateId: string,
  memberToken: string,
  opts?: {
    candidateName?: string;
    candidateEmail?: string;
    versionId?: string;
    expiresInDays?: number;
  }
): Promise<{
  sessionId: string;
  candidateToken: string;
  versionId: string;
  invitationId: string;
  invitationToken: string;
}> {
  const versionId =
    opts?.versionId ?? (await ensurePublishedVersionId(app, orgId, templateId, memberToken));
  const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  const invRes = await app.inject({
    method: "POST",
    url: "/api/v1/invitations",
    headers: { Authorization: `Bearer ${memberToken}` },
    payload: {
      organizationId: orgId,
      templateId,
      versionId,
      candidateName: opts?.candidateName ?? "Test Candidate",
      candidateEmail: opts?.candidateEmail ?? `cand_${unique}@example.com`,
      expiresInDays: opts?.expiresInDays ?? 7,
    },
  });
  if (invRes.statusCode !== 201) {
    throw new Error(`Failed to create invitation: ${invRes.statusCode} ${invRes.body}`);
  }
  const invitation = JSON.parse(invRes.body) as { id: string; invitationToken: string };

  const acceptRes = await app.inject({
    method: "POST",
    url: `/api/v1/invitations/accept/${invitation.invitationToken}`,
    payload: { agreedToIntegrityPolicy: true },
  });
  if (acceptRes.statusCode !== 200) {
    throw new Error(`Failed to accept invitation: ${acceptRes.statusCode} ${acceptRes.body}`);
  }
  const accepted = JSON.parse(acceptRes.body) as {
    sessionId: string;
    candidateToken: string;
  };
  return {
    sessionId: accepted.sessionId,
    candidateToken: accepted.candidateToken,
    versionId,
    invitationId: invitation.id,
    invitationToken: invitation.invitationToken,
  };
}
