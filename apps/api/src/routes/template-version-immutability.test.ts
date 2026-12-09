import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { createAuthedTestOrg } from "../test-helpers/auth-helper.js";

describe("C-2: Immutable Assessment Version Snapshots & Template Lock", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    const config = loadConfig();
    config.NODE_ENV = "test";
    config.DEFAULT_AI_PROVIDER = "mock";
    config.RUNNER_EXECUTION_ENABLED = true;
    app = await buildApp(config);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it("blocks edits to published templates with 409 TEMPLATE_PUBLISHED_IMMUTABLE", async () => {
    const { organization, token } = await createAuthedTestOrg(app, {
      name: "Immutable Versioning Corp",
    });

    const createRes = await app.inject({
      method: "POST",
      url: "/api/v1/templates",
      headers: { Authorization: `Bearer ${token}` },
      payload: {
        organizationId: organization.id,
        title: "Immutable Coding Assessment",
        description: "Test template immutability once published.",
        targetRole: "Backend Engineer",
        language: "typescript",
        starterCode: "export function solve(x: number) { return 0; }",
        verificationTestCode: 'test("v1", () => { if (solve(2) !== 4) throw new Error("fail"); });',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const tmpl = createRes.json();

    const pubV1Res = await app.inject({
      method: "POST",
      url: `/api/v1/templates/${tmpl.id}/versions`,
      headers: { Authorization: `Bearer ${token}` },
      payload: {
        organizationId: organization.id,
        versionType: "major",
        changelogNotes: "Initial published release v1",
      },
    });
    expect(pubV1Res.statusCode).toBe(201);
    const v1 = pubV1Res.json();

    // POST /invitations without versionId -> 400 VERSION_REQUIRED
    const missingVersionInv = await app.inject({
      method: "POST",
      url: "/api/v1/invitations",
      headers: { Authorization: `Bearer ${token}` },
      payload: {
        organizationId: organization.id,
        templateId: tmpl.id,
        candidateName: "Missing Ver Candidate",
        candidateEmail: "missing.ver@example.com",
      },
    });
    expect(missingVersionInv.statusCode).toBe(400);
    expect(missingVersionInv.json().error).toBe("VERSION_REQUIRED");

    // Invite with versionId -> 201 and candidate starts
    const invRes = await app.inject({
      method: "POST",
      url: "/api/v1/invitations",
      headers: { Authorization: `Bearer ${token}` },
      payload: {
        organizationId: organization.id,
        templateId: tmpl.id,
        versionId: v1.id,
        candidateName: "Alice Versioned",
        candidateEmail: "alice.ver@example.com",
      },
    });
    expect(invRes.statusCode).toBe(201);

    // Admin tries to edit published template -> 409 TEMPLATE_PUBLISHED_IMMUTABLE
    const editRes = await app.inject({
      method: "PATCH",
      url: `/api/v1/templates/${tmpl.id}`,
      headers: { Authorization: `Bearer ${token}` },
      payload: {
        verificationTestCode: 'test("tampered", () => {});',
      },
    });
    expect(editRes.statusCode).toBe(409);
    expect(editRes.json().error).toBe("TEMPLATE_PUBLISHED_IMMUTABLE");
  });

  it("grades candidate A using v1 snapshot even after v2 is published with different hidden tests", async () => {
    const { organization, token } = await createAuthedTestOrg(app, {
      name: "Snapshot Isolation Corp",
    });

    const createRes = await app.inject({
      method: "POST",
      url: "/api/v1/templates",
      headers: { Authorization: `Bearer ${token}` },
      payload: {
        organizationId: organization.id,
        title: "Snapshot Grading Challenge",
        description: "Grades strictly against the candidate's invited version snapshot.",
        targetRole: "Systems Engineer",
        language: "typescript",
        starterCode: "export function compute(x: number) { return x; }",
        verificationTestCode:
          'test("only_in_v1_hidden", () => { if (compute(3) !== 9) throw new Error("v1 assertion failed"); });',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const tmpl = createRes.json();

    const pubV1 = await app.inject({
      method: "POST",
      url: `/api/v1/templates/${tmpl.id}/versions`,
      headers: { Authorization: `Bearer ${token}` },
      payload: {
        organizationId: organization.id,
        versionType: "major",
        changelogNotes: "Release v1 with x*x contract",
      },
    });
    expect(pubV1.statusCode).toBe(201);
    const v1 = pubV1.json();

    const invRes = await app.inject({
      method: "POST",
      url: "/api/v1/invitations",
      headers: { Authorization: `Bearer ${token}` },
      payload: {
        organizationId: organization.id,
        templateId: tmpl.id,
        versionId: v1.id,
        candidateName: "Candidate A",
        candidateEmail: "cand.a@example.com",
      },
    });
    expect(invRes.statusCode).toBe(201);
    const invA = invRes.json();

    const acceptA = await app.inject({
      method: "POST",
      url: `/api/v1/invitations/accept/${invA.invitationToken}`,
      payload: { agreedToIntegrityPolicy: true },
    });
    expect(acceptA.statusCode).toBe(200);
    const { sessionId: sessionAId, candidateToken } = acceptA.json();

    // Publish v2 with completely different test assertions
    const pubV2 = await app.inject({
      method: "POST",
      url: `/api/v1/templates/${tmpl.id}/versions`,
      headers: { Authorization: `Bearer ${token}` },
      payload: {
        organizationId: organization.id,
        versionType: "minor",
        changelogNotes: "Release v2 with different test assertions",
        verificationTestCode:
          'test("only_in_v2_hidden", () => { if (compute(3) !== 999) throw new Error("v2 assertion failed"); });',
      },
    });
    expect(pubV2.statusCode).toBe(201);
    const v2 = pubV2.json();
    expect(v2.contentHash).not.toBe(v1.contentHash);

    // Candidate A submits a solution satisfying v1 (and failing v2)
    const submitRes = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${sessionAId}/submit`,
      headers: { Authorization: `Bearer ${candidateToken}` },
      payload: {
        finalCode: "export function compute(x: number) { return x * x; }",
        technicalExplanation: "Implemented squaring behavior specified in v1.",
      },
    });
    expect(submitRes.statusCode).toBe(200);
    const submitBody = submitRes.json();
    expect(submitBody.artifact.testExecutionLog.passed).toBe(true);
    expect(
      submitBody.artifact.testExecutionLog.tests.some(
        (t: { name: string }) => t.name === "only_in_v1_hidden"
      )
    ).toBe(true);
    expect(submitBody.artifact.templateContentHash).toBe(v1.contentHash);

    // Report shows v1's versionId and templateContentHash matching v1
    const reportRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${sessionAId}/report`,
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(reportRes.statusCode).toBe(200);
    const report = reportRes.json();
    expect(report.verificationSeal.templateVersionId).toBe(v1.id);
    expect(report.verificationSeal.templateContentHash).toBe(v1.contentHash);

    const verifyRes = await app.inject({
      method: "GET",
      url: `/api/v1/versions/${v1.id}/verify`,
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(verifyRes.statusCode).toBe(200);
    expect(verifyRes.json().verified).toBe(true);
    expect(verifyRes.json().contentHash).toBe(v1.contentHash);
  });

  it("supports creating and publishing versions for all claimed languages including rust", async () => {
    const { organization, token } = await createAuthedTestOrg(app, {
      name: "Polyglot Version Corp",
    });

    for (const language of ["typescript", "javascript", "python", "go", "java", "cpp", "rust"]) {
      const createRes = await app.inject({
        method: "POST",
        url: "/api/v1/templates",
        headers: { Authorization: `Bearer ${token}` },
        payload: {
          organizationId: organization.id,
          title: `Polyglot ${language} Assessment`,
          description: `Verification publish test for ${language} repository task.`,
          targetRole: "Software Engineer",
          language,
          starterCode: "// starter",
          verificationTestCode: "// tests",
        },
      });
      expect(createRes.statusCode).toBe(201);
      const tmpl = createRes.json();

      const pubRes = await app.inject({
        method: "POST",
        url: `/api/v1/templates/${tmpl.id}/versions`,
        headers: { Authorization: `Bearer ${token}` },
        payload: {
          organizationId: organization.id,
          versionType: "major",
          changelogNotes: `Publish ${language} v1`,
        },
      });
      expect(pubRes.statusCode).toBe(201);
      expect(pubRes.json().snapshot.language).toBe(language);
    }
  });
});
