import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { buildApp } from "../app.js";
import type { FastifyInstance } from "fastify";
import type { AppConfig } from "../config.js";
import { findFlagshipHiddenProbe } from "../seeds/flagship-challenges.js";
import {
  ensurePublishedVersionId,
  getSeededAcmeAuth,
  issueInvitedCandidateSession,
} from "../test-helpers/auth-helper.js";

const testConfig: AppConfig = {
  PORT: 4007,
  HOST: "127.0.0.1",
  NODE_ENV: "test",
  DEFAULT_AI_PROVIDER: "mock",
  JWT_SECRET: "test-secret-key-minimum-32-characters-long-12345",
};

describe("Submission & Immutable Artifact Bundling Routes (Task 14 / AD #9)", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    app = await buildApp(testConfig);
    await app.ready();
  });

  afterEach(async () => {
    await app?.close();
  });

  async function createTestSession() {
    const { orgId, token: interviewerToken } = await getSeededAcmeAuth(app, "priya@acme.corp");
    const { token: ownerToken } = await getSeededAcmeAuth(app, "lead@acme.corp");

    const tmplRes = await app.inject({
      method: "GET",
      url: `/api/v1/templates?organizationId=${orgId}`,
      headers: { authorization: `Bearer ${interviewerToken}` },
    });
    const { templates } = JSON.parse(tmplRes.body);
    const templateId = templates[0]?.id;
    const versionId = await ensurePublishedVersionId(app, orgId, templateId, ownerToken);

    const invited = await issueInvitedCandidateSession(app, orgId, templateId, interviewerToken, {
      candidateName: "Elena Rostova",
      candidateEmail: "elena@example.com",
      versionId,
    });
    const sessGetRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${invited.sessionId}`,
      headers: { authorization: `Bearer ${interviewerToken}` },
    });
    const session = JSON.parse(sessGetRes.body);
    const candidateToken = invited.candidateToken;

    // Login as reviewer
    const { token: reviewerToken } = await getSeededAcmeAuth(app, "marcus@acme.corp");

    return { orgId, templateId, versionId, session, candidateToken, reviewerToken, interviewerToken };
  }

  it("submits candidate solution, executes sandbox verification, and generates canonical SHA-256 artifact", async () => {
    const { session, candidateToken } = await createTestSession();

    // Ingest some telemetry events first
    await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${session.id}/events`,
      headers: { Authorization: `Bearer ${candidateToken}` },
      payload: {
        events: [
          { sequenceNumber: 1, type: "session_started", payload: {} },
          { sequenceNumber: 2, type: "ai_query", payload: { question: "How to fix sort mutation?" } },
          { sequenceNumber: 3, type: "ai_patch_decision", payload: { decision: "accepted" } },
          { sequenceNumber: 4, type: "window_blur", payload: { durationMs: 1500 } },
        ],
      },
    });

    const fixedCode = `
export const PRIORITY_WEIGHTS: Record<string, number> = {
  low: 1,
  medium: 2,
  high: 3,
  urgent: 4,
};

export interface Ticket {
  id: string;
  title: string;
  description: string;
  priority: "low" | "medium" | "high" | "urgent";
  status: "open" | "in progress" | "resolved" | "closed";
  tags?: string[];
  createdAt: number;
}

export interface FilterOptions {
  searchQuery?: string;
  status?: string[];
  priority?: string[];
  tags?: string[];
}

export interface SortOptions {
  field: "createdAt" | "priority" | "title";
  order: "asc" | "desc";
}

export function filterAndSortTickets(
  tickets: Ticket[],
  filters: FilterOptions,
  sort: SortOptions
): Ticket[] {
  const result = tickets.filter((ticket) => {
    if (filters.searchQuery && filters.searchQuery.trim().length > 0) {
      const q = filters.searchQuery.toLowerCase();
      if (!ticket.title.toLowerCase().includes(q) && !ticket.description.toLowerCase().includes(q)) {
        return false;
      }
    }
    if (filters.status && filters.status.length > 0) {
      if (!filters.status.includes(ticket.status)) return false;
    }
    if (filters.priority && filters.priority.length > 0) {
      if (!filters.priority.includes(ticket.priority)) return false;
    }
    if (filters.tags && filters.tags.length > 0) {
      const ticketTags = ticket.tags || [];
      const matchesAll = filters.tags.every((tag) => ticketTags.includes(tag));
      if (!matchesAll) return false;
    }
    return true;
  });

  return [...result].sort((a, b) => {
    if (sort.field === "createdAt") {
      return sort.order === "asc" ? a.createdAt - b.createdAt : b.createdAt - a.createdAt;
    }
    if (sort.field === "priority") {
      const weightA = PRIORITY_WEIGHTS[a.priority] || 0;
      const weightB = PRIORITY_WEIGHTS[b.priority] || 0;
      return sort.order === "desc" ? weightB - weightA : weightA - weightB;
    }
    return 0;
  });
}
`;

    // Submit solution
    const submitRes = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${session.id}/submit`,
      headers: { Authorization: `Bearer ${candidateToken}` },
      payload: {
        finalCode: fixedCode,
        technicalExplanation: "Fixed priority inversion in comparator and avoided in-place array mutation using spread copy.",
      },
    });

    expect(submitRes.statusCode).toBe(200);
    const body = JSON.parse(submitRes.body);
    expect(body.status).toBe("submitted");
    expect(body.submissionFingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(body.artifact).toBeDefined();

    const { artifact } = body;
    expect(artifact.candidateName).toBe("Elena Rostova");
    expect(artifact.candidateEmail).toBe("elena@example.com");
    expect(artifact.technicalExplanation).toContain("Fixed priority inversion");
    expect(artifact.codeDiff.totalChanges).toBeGreaterThan(0);
    expect(artifact.codeDiff.unifiedDiff).toContain("+++ candidateSolution");

    // Authoritative test results from Node 22 sandbox
    expect(artifact.testExecutionLog.success).toBe(true);
    expect(artifact.testExecutionLog.passed).toBe(true);
    expect(artifact.testExecutionLog.passedCount).toBe(3);
    expect(artifact.testExecutionLog.totalCount).toBe(3);

    // Telemetry summary verified
    expect(artifact.telemetrySummary.aiQueriesCount).toBe(1);
    expect(artifact.telemetrySummary.patchDecisions.accepted).toBe(1);
    expect(artifact.telemetrySummary.attentionMetrics.blurCount).toBe(1);

    // Verify session status updated
    const sessCheck = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${session.id}`,
      headers: { Authorization: `Bearer ${candidateToken}` },
    });
    const updatedSess = JSON.parse(sessCheck.body);
    expect(["SUBMITTED", "submitted"]).toContain(updatedSess.status);
  });

  it("allows reviewer to fetch immutable submission artifact via GET", async () => {
    const { session, candidateToken, reviewerToken } = await createTestSession();

    // Candidate submits
    const submitRes = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${session.id}/submit`,
      headers: { Authorization: `Bearer ${candidateToken}` },
      payload: {
        finalCode: "export const answer = 42;",
        technicalExplanation: "Minimal architectural submission.",
      },
    });
    expect(submitRes.statusCode).toBe(200);
    const { submissionFingerprint } = JSON.parse(submitRes.body);

    // Reviewer retrieves submission
    const getRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${session.id}/submission`,
      headers: { Authorization: `Bearer ${reviewerToken}` },
    });

    expect(getRes.statusCode).toBe(200);
    const getBody = JSON.parse(getRes.body);
    expect(getBody.artifact.sessionId).toBe(session.id);
    expect(getBody.artifact.submissionFingerprint).toBe(submissionFingerprint);
  });

  it("idempotently returns existing submission when submitted multiple times", async () => {
    const { session, candidateToken } = await createTestSession();

    const submitRes1 = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${session.id}/submit`,
      headers: { Authorization: `Bearer ${candidateToken}` },
      payload: {
        finalCode: "export const x = 1;",
        technicalExplanation: "First submission attempt.",
      },
    });
    expect(submitRes1.statusCode).toBe(200);
    const { submissionFingerprint: fp1 } = JSON.parse(submitRes1.body);

    // Second submit attempt
    const submitRes2 = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${session.id}/submit`,
      headers: { Authorization: `Bearer ${candidateToken}` },
      payload: {
        finalCode: "export const x = 2;",
        technicalExplanation: "Second submission attempt.",
      },
    });
    expect(submitRes2.statusCode).toBe(200);
    const { submissionFingerprint: fp2 } = JSON.parse(submitRes2.body);

    // Fingerprint remains identical (immutable snapshot)
    expect(fp1).toBe(fp2);
  });

  it("prohibits a candidate from viewing another candidate's submission (anti-IDOR)", async () => {
    const { orgId, templateId, versionId, session: victimSession, interviewerToken } = await createTestSession();

    // Attacker session via invitation flow
    const attackerInvited = await issueInvitedCandidateSession(
      app,
      orgId,
      templateId,
      interviewerToken,
      {
        candidateName: "Attacker",
        candidateEmail: "attacker@example.com",
        versionId,
      }
    );
    const attackerToken = attackerInvited.candidateToken;

    // Attacker tries to inspect victim's submission
    const getRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${victimSession.id}/submission`,
      headers: { Authorization: `Bearer ${attackerToken}` },
    });

    expect(getRes.statusCode).toBe(403);
    const err = JSON.parse(getRes.body);
    expect(err.error).toBe("FORBIDDEN");
  });

  it("C-1: flags harness-tampering patterns on submission artifact reviewFlags", async () => {
    const { session, candidateToken, reviewerToken } = await createTestSession();

    const submitRes = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${session.id}/submit`,
      headers: { Authorization: `Bearer ${candidateToken}` },
      payload: {
        finalCode: 'import os\n# reading runner.py / os._exit\nopen("/proc/self/environ")\n',
        technicalExplanation: "Attempted submission with tamper patterns.",
      },
    });
    expect(submitRes.statusCode).toBe(200);
    const submitBody = JSON.parse(submitRes.body);
    expect(Array.isArray(submitBody.artifact.reviewFlags)).toBe(true);
    expect(
      submitBody.artifact.reviewFlags.some((f: string) =>
        f.includes("Harness-tampering pattern detected — inspect diff.")
      )
    ).toBe(true);

    const getRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${session.id}/submission`,
      headers: { Authorization: `Bearer ${reviewerToken}` },
    });
    expect(getRes.statusCode).toBe(200);
    const getBody = JSON.parse(getRes.body);
    expect(
      getBody.artifact.reviewFlags.some((f: string) =>
        f.includes("Harness-tampering pattern detected — inspect diff.")
      )
    ).toBe(true);
  });

  it("S-1: seals flagship submission with UNAVAILABLE hidden status when runner is unreachable (never executes locally)", async () => {
    const prevRunnerUrl = process.env.CODE_RUNNER_URL;
    const prevRunnerEnabled = process.env.RUNNER_EXECUTION_ENABLED;
    process.env.CODE_RUNNER_URL = "http://127.0.0.1:59997";
    process.env.RUNNER_EXECUTION_ENABLED = "true";

    const deadRunnerApp = await buildApp({
      ...testConfig,
      RUNNER_EXECUTION_ENABLED: true,
    });
    await deadRunnerApp.ready();

    try {
      const { orgId, token: interviewerToken } = await getSeededAcmeAuth(deadRunnerApp, "priya@acme.corp");
      const { token: ownerToken } = await getSeededAcmeAuth(deadRunnerApp, "lead@acme.corp");

      const cloneRes = await deadRunnerApp.inject({
        method: "POST",
        url: "/api/v1/templates/flagship/flagship-systems-rate-limiter/clone",
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: { organizationId: orgId },
      });
      expect(cloneRes.statusCode).toBe(201);
      const template = JSON.parse(cloneRes.body);
      const versionId = await ensurePublishedVersionId(deadRunnerApp, orgId, template.id, ownerToken);

      const invited = await issueInvitedCandidateSession(
        deadRunnerApp,
        orgId,
        template.id,
        interviewerToken,
        {
          candidateName: "Unreachable Runner Candidate",
          candidateEmail: "unreachable@example.com",
          versionId,
        }
      );

      // Force allowLocalFallback=false on the submission coordinator's runnerClient
      const submissionService = (deadRunnerApp as any).submissionService;
      submissionService["runnerCoordinator"]["runnerClient"]["allowLocalFallback"] = false;

      const taskId = template.tasks[0].id;
      const submitRes = await deadRunnerApp.inject({
        method: "POST",
        url: `/api/v1/sessions/${invited.sessionId}/submit`,
        headers: { Authorization: `Bearer ${invited.candidateToken}` },
        payload: {
          finalCode: template.starterCode,
          technicalExplanation: "Runner offline test",
          taskSubmissions: {
            [taskId]: {
              taskId,
              status: "completed",
              finalFiles: template.tasks[0].config.starterFiles,
            },
          },
        },
      });

      expect(submitRes.statusCode).toBe(200);
      const body = JSON.parse(submitRes.body);
      expect(body.submissionFingerprint).toBeDefined();
      expect(body.artifact.testExecutionLog.status).toBe("UNAVAILABLE");
      const taskResult = body.artifact.taskSubmissions?.[taskId];
      expect(taskResult?.codeSubmission?.testResults?.status).toBe("UNAVAILABLE");
    } finally {
      await deadRunnerApp.close();
      if (prevRunnerUrl === undefined) {
        delete process.env.CODE_RUNNER_URL;
      } else {
        process.env.CODE_RUNNER_URL = prevRunnerUrl;
      }
      if (prevRunnerEnabled === undefined) {
        delete process.env.RUNNER_EXECUTION_ENABLED;
      } else {
        process.env.RUNNER_EXECUTION_ENABLED = prevRunnerEnabled;
      }
    }
  });

  it("S-1: matches flagship hidden probes by template slug only (no title/taskId spoofing)", () => {
    expect(findFlagshipHiddenProbe({ slug: "flagship-systems-rate-limiter" })).toBeDefined();
    expect(
      findFlagshipHiddenProbe({
        slug: "custom-org-challenge",
        title: "Sliding-Window Rate Limiter & Token Store",
        taskId: "task_flagship_systems_rate_limiter",
      })
    ).toBeUndefined();
    expect(
      findFlagshipHiddenProbe({
        title: "Sliding-Window Rate Limiter & Token Store",
        taskId: "task_flagship_systems_rate_limiter",
      })
    ).toBeUndefined();
  });
});
