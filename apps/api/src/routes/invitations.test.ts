import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { buildApp } from "../app.js";
import type { FastifyInstance } from "fastify";
import type { AppConfig } from "../config.js";
import { getSeededAcmeAuth, ensurePublishedVersionId } from "../test-helpers/auth-helper.js";

const testConfig: AppConfig = {
  PORT: 4002,
  HOST: "127.0.0.1",
  NODE_ENV: "test",
  DEFAULT_AI_PROVIDER: "mock",
  JWT_SECRET: "test-secret-key-minimum-32-characters-long-12345",
};

describe("Candidate Invitation & Onboarding Routes (Task 10)", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = await buildApp(testConfig);
    await app.ready();
  });

  afterEach(async () => {
    await app?.close();
  });

  it("allows interviewer to issue candidate invitation with secure token", async () => {
    const { orgId, token: ownerToken } = await getSeededAcmeAuth(app, "lead@acme.corp");
    const { token: interviewerToken } = await getSeededAcmeAuth(app, "priya@acme.corp");

    const tmplRes = await app.inject({
      method: "GET",
      url: `/api/v1/templates?organizationId=${orgId}`,
      headers: { authorization: `Bearer ${interviewerToken}` },
    });
    const { templates } = JSON.parse(tmplRes.body);
    const templateId = templates[0].id;
    const versionId = await ensurePublishedVersionId(app, orgId, templateId, ownerToken);

    // 2. Issue invitation
    const inviteRes = await app.inject({
      method: "POST",
      url: "/api/v1/invitations",
      headers: { Authorization: `Bearer ${interviewerToken}` },
      payload: {
        organizationId: orgId,
        templateId,
        versionId,
        candidateName: "Jordan Lee",
        candidateEmail: "jordan.lee@example.com",
        expiresInDays: 7,
      },
    });

    expect(inviteRes.statusCode).toBe(201);
    const invitation = JSON.parse(inviteRes.body);
    expect(invitation.id).toMatch(/^inv_/);
    expect(invitation.candidateEmail).toBe("jordan.lee@example.com");
    expect(invitation.invitationToken.length).toBe(64); // 32 bytes hex
    expect(invitation.status).toBe("pending");
  });

  it("rejects invitation creation if member has reviewer role (RBAC)", async () => {
    const { orgId, token: ownerToken } = await getSeededAcmeAuth(app, "lead@acme.corp");
    const { token: reviewerToken } = await getSeededAcmeAuth(app, "marcus@acme.corp");

    const tmplRes = await app.inject({
      method: "GET",
      url: `/api/v1/templates?organizationId=${orgId}`,
      headers: { authorization: `Bearer ${reviewerToken}` },
    });
    const { templates } = JSON.parse(tmplRes.body);
    const templateId = templates[0].id;
    const versionId = await ensurePublishedVersionId(app, orgId, templateId, ownerToken);

    const inviteRes = await app.inject({
      method: "POST",
      url: "/api/v1/invitations",
      headers: { Authorization: `Bearer ${reviewerToken}` },
      payload: {
        organizationId: orgId,
        templateId,
        versionId,
        candidateName: "Alex Mercer",
        candidateEmail: "alex@example.com",
      },
    });

    expect(inviteRes.statusCode).toBe(403);
    const err = JSON.parse(inviteRes.body);
    expect(err.error).toBe("FORBIDDEN");
  });

  it("verifies invitation token and returns candidate challenge brief", async () => {
    const { orgId, token: ownerToken } = await getSeededAcmeAuth(app);

    const tmplRes = await app.inject({
      method: "GET",
      url: `/api/v1/templates?organizationId=${orgId}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    const { templates } = JSON.parse(tmplRes.body);
    const templateId = templates[0].id;
    const versionId = await ensurePublishedVersionId(app, orgId, templateId, ownerToken);

    // Create invitation
    const inviteRes = await app.inject({
      method: "POST",
      url: "/api/v1/invitations",
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        organizationId: orgId,
        templateId,
        versionId,
        candidateName: "Samir Dev",
        candidateEmail: "samir@example.com",
      },
    });
    const { invitationToken } = JSON.parse(inviteRes.body);

    // Verify token (public invite endpoint)
    const verifyRes = await app.inject({
      method: "GET",
      url: `/api/v1/invitations/verify/${invitationToken}`,
    });

    expect(verifyRes.statusCode).toBe(200);
    const details = JSON.parse(verifyRes.body);
    expect(details.templateTitle).toBe("Frontend Engineer: Support Triage Queue");
    expect(details.durationMinutes).toBe(60);
    expect(details.organizationName).toBe("Acme Corp (Engineering)");
  });

  it("accepts invitation with integrity agreement and provisions candidate assessment session", async () => {
    const { orgId, token: ownerToken } = await getSeededAcmeAuth(app);

    const tmplRes = await app.inject({
      method: "GET",
      url: `/api/v1/templates?organizationId=${orgId}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    const { templates } = JSON.parse(tmplRes.body);
    const templateId = templates[0].id;
    const versionId = await ensurePublishedVersionId(app, orgId, templateId, ownerToken);

    const inviteRes = await app.inject({
      method: "POST",
      url: "/api/v1/invitations",
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        organizationId: orgId,
        templateId,
        versionId,
        candidateName: "Taylor Swift",
        candidateEmail: "taylor@example.com",
      },
    });
    const { invitationToken } = JSON.parse(inviteRes.body);

    // Accept invitation (public invite acceptance endpoint)
    const acceptRes = await app.inject({
      method: "POST",
      url: `/api/v1/invitations/accept/${invitationToken}`,
      payload: { agreedToIntegrityPolicy: true },
    });

    expect(acceptRes.statusCode).toBe(200);
    const session = JSON.parse(acceptRes.body);
    expect(session.sessionId).toMatch(/^sess_/);
    expect(session.candidateToken).toBeDefined();
    expect(session.starterCode).toBeDefined();
    expect(session.verificationTestCode).toBeDefined();
    expect(session.durationMinutes).toBe(60);
    expect(session.invitation.status).toBe("started");
  });
});

