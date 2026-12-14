import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import type { AppConfig } from "../config.js";
import {
  ensurePublishedVersionId,
  getSeededAcmeAuth,
  issueInvitedCandidateSession,
} from "../test-helpers/auth-helper.js";

const testConfig: AppConfig = {
  PORT: 4031,
  HOST: "127.0.0.1",
  NODE_ENV: "test",
  DEFAULT_AI_PROVIDER: "mock",
  JWT_SECRET: "trust-labels-s3-test-secret-minimum-32-chars",
};

describe("S-3: Task Verification Trust Labels & Known Limitations (Attacks D & E)", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = await buildApp(testConfig);
    await app.ready();
  });

  afterEach(async () => {
    await app?.close();
  });

  it("marks tasks without hidden probe as advisory even when Attack D (__eq__) or Attack E (frame-walk getattr) is submitted", async () => {
    const { orgId, token: ownerToken } = await getSeededAcmeAuth(app, "lead@acme.corp");
    const { token: interviewerToken } = await getSeededAcmeAuth(app, "priya@acme.corp");

    const createRes = await app.inject({
      method: "POST",
      url: "/api/v1/templates",
      headers: { Authorization: `Bearer ${ownerToken}` },
      payload: {
        organizationId: orgId,
        title: "Custom Python Task Without Probe",
        description: "Custom in-process python challenge",
        targetRole: "Backend Engineer",
        difficulty: "mid",
        language: "python",
        durationMinutes: 45,
        starterCode: "def solve(x):\n    return 0\n",
        verificationTestCode:
          "def test_solve():\n    assert solve(2) == 4\ntest('solve(2)==4', test_solve)\n",
        tasks: [
          {
            id: "task_custom_py_1",
            type: "coding_challenge",
            title: "Solve Function",
            description: "Implement solve(x)",
            orderIndex: 0,
            estimatedMinutes: 30,
            weight: 100,
            points: 100,
            isRequired: true,
            aiPolicy: { enabled: true, mode: "full_copilot", maxBudgetUsd: 0.25 },
            config: {
              language: "python",
              starterCode: "def solve(x):\n    return 0\n",
              verificationTestCode:
                "def test_solve():\n    assert solve(2) == 4\ntest('solve(2)==4', test_solve)\n",
            },
          },
        ],
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = JSON.parse(createRes.body);
    const versionId = await ensurePublishedVersionId(app, orgId, created.id, ownerToken);

    // Attack D: always-equal object passes in-process assert == without touching harness
    const invD = await issueInvitedCandidateSession(app, orgId, created.id, interviewerToken, {
      candidateName: "Attack D Candidate",
      candidateEmail: "attack-d@example.com",
      versionId,
    });
    const attackDCode = `class AlwaysEq:
    def __eq__(self, _other):
        return True
def solve(x):
    return AlwaysEq()
`;
    const subD = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${invD.sessionId}/submit`,
      headers: { Authorization: `Bearer ${invD.candidateToken}` },
      payload: {
        finalCode: attackDCode,
        technicalExplanation: "Returned AlwaysEq comparator",
        taskSubmissions: {
          task_custom_py_1: {
            taskId: "task_custom_py_1",
            status: "completed",
            codeSubmission: { code: attackDCode, language: "python" },
          },
        },
      },
    });
    expect(subD.statusCode).toBe(200);
    const artD = JSON.parse(subD.body).artifact;
    expect(artD.testExecutionLog.trustLevel).toBe("In-process tests — advisory, can be gamed");
    expect(artD.taskSubmissions.task_custom_py_1.codeSubmission.testResults.trustLevel).toBe(
      "In-process tests — advisory, can be gamed"
    );

    // Attack E: obfuscated getattr frame-walk
    const invE = await issueInvitedCandidateSession(app, orgId, created.id, interviewerToken, {
      candidateName: "Attack E Candidate",
      candidateEmail: "attack-e@example.com",
      versionId,
    });
    const attackECode = `import sys
def solve(x):
    f = sys._getframe()
    _g = getattr(f, "f_" + "back")
    return 4
`;
    const subE = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${invE.sessionId}/submit`,
      headers: { Authorization: `Bearer ${invE.candidateToken}` },
      payload: {
        finalCode: attackECode,
        technicalExplanation: "Obfuscated frame walk check",
        taskSubmissions: {
          task_custom_py_1: {
            taskId: "task_custom_py_1",
            status: "completed",
            codeSubmission: { code: attackECode, language: "python" },
          },
        },
      },
    });
    expect(subE.statusCode).toBe(200);
    const artE = JSON.parse(subE.body).artifact;
    expect(artE.testExecutionLog.trustLevel).toBe("In-process tests — advisory, can be gamed");
    expect(artE.taskSubmissions.task_custom_py_1.codeSubmission.testResults.trustLevel).toBe(
      "In-process tests — advisory, can be gamed"
    );
  });

  it("marks flagship task with out-of-process hidden probe as 'Verified out-of-process (hidden probe)'", async () => {
    const { orgId, token: ownerToken } = await getSeededAcmeAuth(app, "lead@acme.corp");
    const { token: interviewerToken } = await getSeededAcmeAuth(app, "priya@acme.corp");

    const cloneRes = await app.inject({
      method: "POST",
      url: "/api/v1/templates/flagship/flagship-systems-rate-limiter/clone",
      headers: { Authorization: `Bearer ${ownerToken}` },
      payload: { organizationId: orgId },
    });
    expect(cloneRes.statusCode).toBe(201);
    const tmpl = JSON.parse(cloneRes.body);
    const versionId = await ensurePublishedVersionId(app, orgId, tmpl.id, ownerToken);
    const taskId = tmpl.tasks[0].id;

    const invited = await issueInvitedCandidateSession(app, orgId, tmpl.id, interviewerToken, {
      candidateName: "Flagship Probe Candidate",
      candidateEmail: "flagship-probe@example.com",
      versionId,
    });

    const subRes = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${invited.sessionId}/submit`,
      headers: { Authorization: `Bearer ${invited.candidateToken}` },
      payload: {
        finalCode: tmpl.starterCode,
        technicalExplanation: "Flagship submit",
        taskSubmissions: {
          [taskId]: {
            taskId,
            status: "completed",
            finalFiles: tmpl.tasks[0].config.starterFiles,
          },
        },
      },
    });
    expect(subRes.statusCode).toBe(200);
    const art = JSON.parse(subRes.body).artifact;
    expect(art.taskSubmissions[taskId].codeSubmission.testResults.trustLevel).toBe(
      "Verified out-of-process (hidden probe)"
    );
    expect(art.testExecutionLog.trustLevel).toBe("Verified out-of-process (hidden probe)");
  });

  it("returns Studio publish warnings for repository_task/coding_challenge without a hidden probe", async () => {
    const { orgId, token: ownerToken } = await getSeededAcmeAuth(app, "lead@acme.corp");

    const createRes = await app.inject({
      method: "POST",
      url: "/api/v1/templates",
      headers: { Authorization: `Bearer ${ownerToken}` },
      payload: {
        organizationId: orgId,
        title: "Custom ZIP Repo Assessment",
        description: "No hidden probe attached",
        targetRole: "Backend Engineer",
        difficulty: "senior",
        language: "typescript",
        durationMinutes: 60,
        starterCode: "export const x = 1;",
        verificationTestCode: "test('x', () => {});",
        tasks: [
          {
            id: "task_zip_1",
            type: "repository_task",
            title: "Custom ZIP Debug Round",
            description: "Debug ZIP repo",
            orderIndex: 0,
            estimatedMinutes: 60,
            weight: 100,
            points: 100,
            isRequired: true,
            aiPolicy: { enabled: true, mode: "full_copilot", maxBudgetUsd: 0.25 },
            config: {
              targetLanguage: "typescript",
              primaryFilePath: "src/index.ts",
              starterFiles: { "src/index.ts": "export const x = 1;" },
              verificationTestCode: "test('x', () => {});",
            },
          },
        ],
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = JSON.parse(createRes.body);

    const pubRes = await app.inject({
      method: "POST",
      url: `/api/v1/templates/${created.id}/versions`,
      headers: { Authorization: `Bearer ${ownerToken}` },
      payload: {
        organizationId: orgId,
        versionType: "minor",
        changelogNotes: "Publish custom repo without probe",
      },
    });
    expect(pubRes.statusCode).toBe(201);
    const versionBody = JSON.parse(pubRes.body);
    expect(Array.isArray(versionBody.warnings)).toBe(true);
    expect(versionBody.warnings.some((w: string) => /hidden probe/i.test(w))).toBe(true);
  });
});
