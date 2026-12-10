import crypto from "node:crypto";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { createAuthedTestOrg, ensurePublishedVersionId } from "../test-helpers/auth-helper.js";

describe("Loop 15.1.0 I-6: Multi-Section Per-Task disclosedAiModes Disclosure Receipt", () => {
  let app: FastifyInstance;
  let signingSecret: string;

  beforeAll(async () => {
    const config = loadConfig();
    config.NODE_ENV = "test";
    config.DEFAULT_AI_PROVIDER = "mock";
    signingSecret = config.JWT_SECRET;
    app = await buildApp(config);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it("I-6: records every section's AI mode [prohibited, flawed_junior] from version snapshot and signs HMAC over all sections", async () => {
    const { organization, token: ownerToken } = await createAuthedTestOrg(app, {
      name: "Multi Section Disclosure Corp",
    });
    const orgId = organization.id;

    const tmplRes = await app.inject({
      method: "POST",
      url: "/api/v1/templates",
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        organizationId: orgId,
        title: "Two-Section Disclosure Challenge",
        description: "Tests multi-section disclosure receipts.",
        targetRole: "Backend Engineer",
        difficulty: "mid",
        language: "typescript",
        durationMinutes: 60,
        starterCode: "export const a = 1;",
        verificationTestCode: "test('ok', () => {});",
        tasks: [
          {
            id: "task_sec_1_arch",
            type: "coding_challenge",
            title: "Architecture & Tradeoffs",
            description: "No-AI core module implementation.",
            orderIndex: 0,
            estimatedMinutes: 20,
            points: 30,
            weight: 30,
            isRequired: true,
            aiPolicy: {
              enabled: false,
              mode: "prohibited",
              candidateDisclosure: "AI prohibited in Section 1.",
            },
            config: {
              starterCode: "export const base = 1;",
              verificationTestCode: "test('base', () => {});",
              language: "typescript",
              timeLimitSeconds: 1200,
            },
          },
          {
            id: "task_sec_2_debug",
            type: "coding_challenge",
            title: "Bugfix With Flawed Junior",
            description: "Debug bug with flawed_junior.",
            orderIndex: 1,
            estimatedMinutes: 40,
            points: 70,
            weight: 70,
            isRequired: true,
            aiPolicy: {
              enabled: true,
              mode: "flawed_junior",
              allowedModel: "gpt-4o-mini",
              maxBudgetUsd: 0.25,
              candidateDisclosure: "Flawed Junior AI active in Section 2: verify every diff.",
            },
            config: {
              starterCode: "export const x = 1;",
              verificationTestCode: "test('x', () => {});",
              language: "typescript",
              timeLimitSeconds: 2400,
            },
          },
        ],
      },
    });
    expect(tmplRes.statusCode).toBe(201);
    const templateId = tmplRes.json().id as string;
    const versionId = await ensurePublishedVersionId(app, orgId, templateId, ownerToken);

    const invRes = await app.inject({
      method: "POST",
      url: "/api/v1/invitations",
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        organizationId: orgId,
        templateId,
        versionId,
        candidateEmail: "multi-sec@test.corp",
        candidateName: "Multi Section Candidate",
      },
    });
    expect(invRes.statusCode).toBe(201);
    const invToken = invRes.json().invitationToken as string;

    const verifyRes = await app.inject({
      method: "GET",
      url: `/api/v1/invitations/verify/${invToken}`,
    });
    expect(verifyRes.statusCode).toBe(200);
    const verifyBody = verifyRes.json();
    expect(verifyBody.disclosedAiModes).toEqual([
      {
        taskId: "task_sec_1_arch",
        title: "Architecture & Tradeoffs",
        mode: "prohibited",
        candidateDisclosure: "AI prohibited in Section 1.",
      },
      {
        taskId: "task_sec_2_debug",
        title: "Bugfix With Flawed Junior",
        mode: "flawed_junior",
        candidateDisclosure: "Flawed Junior AI active in Section 2: verify every diff.",
      },
    ]);

    const acceptRes = await app.inject({
      method: "POST",
      url: `/api/v1/invitations/accept/${invToken}`,
      payload: { agreedToIntegrityPolicy: true },
    });
    expect(acceptRes.statusCode).toBe(200);
    const receipt = acceptRes.json().disclosureReceipt;
    expect(receipt).toBeDefined();
    expect(receipt.disclosedAiModes).toEqual(verifyBody.disclosedAiModes);

    // Independently verify SHA-256 employerNoticeHash & HMAC-SHA256 receiptSignature
    const serializedModes = JSON.stringify(receipt.disclosedAiModes);
    const expectedNoticeHash = crypto
      .createHash("sha256")
      .update(
        `${orgId}|${receipt.policyVersionId}|${serializedModes}|${receipt.employerHumanReviewNotice}`
      )
      .digest("hex");
    expect(receipt.employerNoticeHash).toBe(expectedNoticeHash);

    const expectedSig = crypto
      .createHmac("sha256", signingSecret)
      .update(
        `${receipt.id}|${receipt.invitationId}|${receipt.sessionId}|${receipt.candidateEmail}|${receipt.policyVersionId}|${serializedModes}|${expectedNoticeHash}|${new Date(receipt.consentedAt).toISOString()}`
      )
      .digest("hex");
    expect(receipt.receiptSignature).toBe(expectedSig);
  });
});
