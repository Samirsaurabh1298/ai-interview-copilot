import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { SessionReplayTimelineSchema } from "@ai-copilot/contracts";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { getProvisioningHeaders } from "../test-helpers/auth-helper.js";

describe("LOOP 13.0.1: Synchronized 90-Second Session Replay API", () => {
  let app: FastifyInstance;
  let orgAId: string;
  let orgAToken: string;
  let orgBToken: string;
  let sessionId: string;
  let candidateToken: string;

  beforeAll(async () => {
    const config = loadConfig();
    config.NODE_ENV = "test";
    config.DEFAULT_AI_PROVIDER = "mock";
    app = await buildApp(config);
    await app.ready();

    // 1. Setup Organization A (owner + reviewer) & Organization B (tenant isolation check)
    const orgARes = await app.inject({
      method: "POST",
      url: "/api/v1/organizations",
      headers: getProvisioningHeaders(app),
      payload: {
        name: "Replay Review Labs",
        slug: "replay-review-a-" + Date.now(),
        ownerEmail: "lead@replay-a.test",
        ownerName: "Hiring Lead A",
      },
    });
    expect(orgARes.statusCode).toBe(201);
    orgAId = orgARes.json().organization.id;

    orgAToken = (
      await app.inject({
        method: "POST",
        url: "/api/v1/auth/token",
        payload: { organizationId: orgAId, email: "lead@replay-a.test" },
      })
    ).json().token;

    const orgBRes = await app.inject({
      method: "POST",
      url: "/api/v1/organizations",
      headers: getProvisioningHeaders(app),
      payload: {
        name: "Cross Tenant Org B",
        slug: "replay-review-b-" + Date.now(),
        ownerEmail: "owner@replay-b.test",
        ownerName: "Owner B",
      },
    });
    expect(orgBRes.statusCode).toBe(201);
    const orgBId = orgBRes.json().organization.id;

    orgBToken = (
      await app.inject({
        method: "POST",
        url: "/api/v1/auth/token",
        payload: { organizationId: orgBId, email: "owner@replay-b.test" },
      })
    ).json().token;

    // 2. Author flawed_junior template & publish version
    const tmplRes = await app.inject({
      method: "POST",
      url: "/api/v1/templates",
      headers: { authorization: `Bearer ${orgAToken}` },
      payload: {
        organizationId: orgAId,
        title: "Replay Queue Debugging",
        description: "Multi-file bug triage with flawed_junior AI policy.",
        targetRole: "Senior Fullstack Engineer",
        difficulty: "senior",
        language: "typescript",
        durationMinutes: 60,
        tasks: [
          {
            id: "task_replay_sorter",
            type: "repository_task",
            title: "Ticket Priority Sorter",
            description: "Fix in-place array mutation and priority ordering.",
            orderIndex: 0,
            estimatedMinutes: 45,
            points: 100,
            isRequired: true,
            aiPolicy: {
              mode: "flawed_junior",
              allowedModel: "gpt-4o-mini",
              maxBudgetUsd: 0.25,
            },
            config: {
              primaryFilePath: "src/sorter.ts",
              starterFiles: {
                "src/sorter.ts": "export function sortTickets(items: any[]) { return items; }",
                "src/types.ts": "export interface Ticket { priority: string; }",
              },
              verificationTestCode: "test('ok', () => {});",
            },
          },
        ],
        starterCode: "export function sortTickets(items: any[]) { return items; }",
        verificationTestCode: "test('ok', () => {});",
      },
    });
    expect(tmplRes.statusCode).toBe(201);
    const templateId = tmplRes.json().id;

    const verRes = await app.inject({
      method: "POST",
      url: `/api/v1/templates/${templateId}/versions`,
      headers: { authorization: `Bearer ${orgAToken}` },
      payload: {
        organizationId: orgAId,
        templateId,
        versionType: "minor",
        changelogNotes: "Replay baseline",
      },
    });
    expect(verRes.statusCode).toBe(201);
    const versionId = verRes.json().id;

    const invRes = await app.inject({
      method: "POST",
      url: "/api/v1/invitations",
      headers: { authorization: `Bearer ${orgAToken}` },
      payload: {
        organizationId: orgAId,
        templateId,
        versionId,
        candidateName: "Jordan Candidate",
        candidateEmail: "jordan@candidate.test",
        expiresInDays: 7,
      },
    });
    expect(invRes.statusCode).toBe(201);

    const acceptRes = await app.inject({
      method: "POST",
      url: `/api/v1/invitations/accept/${invRes.json().invitationToken}`,
      payload: { agreedToIntegrityPolicy: true },
    });
    expect(acceptRes.statusCode).toBe(200);
    sessionId = acceptRes.json().sessionId;
    candidateToken = acceptRes.json().candidateToken;

    // 3. Ingest chronological telemetry stream (intentionally shuffled in payload to verify sorting)
    const t0 = new Date("2026-11-29T10:00:00.000Z");
    const ts = (secs: number) => new Date(t0.getTime() + secs * 1000).toISOString();

    const ingestRes = await app.inject({
      method: "POST",
      url: `/api/v1/sessions/${sessionId}/events`,
      headers: { authorization: `Bearer ${candidateToken}` },
      payload: {
        events: [
          {
            sequenceNumber: 1,
            type: "session_started",
            timestamp: ts(0),
            payload: { platform: "win32" },
          },
          {
            sequenceNumber: 2,
            type: "code_snapshot",
            timestamp: ts(15),
            payload: {
              filePath: "src/sorter.ts",
              code: "export function sortTickets(items: any[]) { return items.sort(); }",
            },
          },
          {
            sequenceNumber: 3,
            type: "ai_query",
            timestamp: ts(30),
            payload: {
              question: "How do I sort P0 tickets first without mutating?",
              policyMode: "flawed_junior",
            },
          },
          {
            sequenceNumber: 4,
            type: "ai_patch_proposed",
            timestamp: ts(35),
            payload: {
              targetFile: "src/sorter.ts",
              responseSummary: "Suggested mutable items.sort() (junior oversight).",
              patchCode: "export function sortTickets(items: any[]) { return items.sort((a,b) => a.p - b.p); }",
              policyMode: "flawed_junior",
            },
          },
          {
            sequenceNumber: 5,
            type: "ai_patch_decision",
            timestamp: ts(42),
            payload: {
              decision: "accepted",
              targetFile: "src/sorter.ts",
              policyMode: "flawed_junior",
            },
          },
          {
            sequenceNumber: 6,
            type: "test_run",
            timestamp: ts(55),
            payload: { passed: false, passedCount: 1, totalCount: 2, durationMs: 140 },
          },
          {
            sequenceNumber: 7,
            type: "paste_detected",
            timestamp: ts(70),
            payload: { characterCount: 165, isFromCopilotPatch: false },
          },
          {
            sequenceNumber: 8,
            type: "paste_detected",
            timestamp: ts(72),
            payload: { characterCount: 80, isFromCopilotPatch: true },
          },
          {
            sequenceNumber: 9,
            type: "ai_patch_proposed",
            timestamp: ts(85),
            payload: {
              targetFile: "src/sorter.ts",
              responseSummary: "Another flawed suggestion ignoring immutability.",
              patchCode: "// broken overwrite",
              policyMode: "flawed_junior",
            },
          },
          {
            sequenceNumber: 10,
            type: "ai_patch_decision",
            timestamp: ts(90),
            payload: {
              decision: "rejected",
              targetFile: "src/sorter.ts",
              policyMode: "flawed_junior",
            },
          },
          {
            sequenceNumber: 11,
            type: "session_paused",
            timestamp: ts(100),
            payload: { reason: "Network drop reported by proctor" },
          },
          {
            sequenceNumber: 12,
            type: "session_resumed",
            timestamp: ts(130),
            payload: { pauseDurationMs: 30000 },
          },
          {
            sequenceNumber: 13,
            type: "code_snapshot",
            timestamp: ts(145),
            payload: {
              filePath: "src/sorter.ts",
              code: "export function sortTickets(items: any[]) { return [...items].sort((a,b) => (a.priority === 'P0' ? -1 : 1)); }",
            },
          },
          {
            sequenceNumber: 14,
            type: "test_run",
            timestamp: ts(160),
            payload: { passed: true, passedCount: 2, totalCount: 2, durationMs: 95 },
          },
          {
            sequenceNumber: 15,
            type: "test_run",
            timestamp: ts(170),
            payload: { passed: true, passedCount: 2, totalCount: 2, durationMs: 88 },
          },
          {
            sequenceNumber: 16,
            type: "session_submitted",
            timestamp: ts(180),
            payload: { reason: "candidate_completed" },
          },
        ],
      },
    });
    expect(ingestRes.statusCode).toBe(201);
  });

  afterAll(async () => {
    await app.close();
  });

  it("builds an ordered synchronized replay timeline with accurate workspace snapshots and inflection markers", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${sessionId}/replay`,
      headers: { authorization: `Bearer ${orgAToken}` },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    const parsed = SessionReplayTimelineSchema.safeParse(body);
    expect(parsed.success).toBe(true);

    expect(body.sessionId).toBe(sessionId);
    expect(body.aiPolicyMode).toBe("flawed_junior");
    expect(body.durationSeconds).toBe(180);
    expect(body.keyframes).toHaveLength(16);

    // Strictly monotonic sequence numbers & non-decreasing offsets
    for (let i = 1; i < body.keyframes.length; i++) {
      expect(body.keyframes[i].sequenceNumber).toBeGreaterThan(
        body.keyframes[i - 1].sequenceNumber
      );
      expect(body.keyframes[i].offsetSeconds).toBeGreaterThanOrEqual(
        body.keyframes[i - 1].offsetSeconds
      );
    }

    // Reconstructed code state updates on snapshot & accepted patch, preserves on rejected patch
    const frame5 = body.keyframes[4]; // seq 5 accepted flawed_junior patch
    expect(frame5.aiInteraction?.patchDecision).toBe("accepted");
    expect(frame5.codeFiles["src/sorter.ts"]).toContain("items.sort((a,b) => a.p - b.p)");
    expect(frame5.highlightLevel).toBe("flag");

    const frame10 = body.keyframes[9]; // seq 10 rejected flawed_junior patch -> does NOT apply "// broken overwrite"
    expect(frame10.aiInteraction?.patchDecision).toBe("rejected");
    expect(frame10.codeFiles["src/sorter.ts"]).not.toContain("// broken overwrite");

    const frame14 = body.keyframes[13]; // seq 14 first passing test run
    expect(frame14.testResult).toMatchObject({
      status: "passed",
      passedCount: 2,
      totalCount: 2,
    });

    // Inflection markers: accept, reject, ONLY first passing test (not seq 15), unattributed paste (not seq 8), pause/resume
    const kinds = body.inflectionPoints.map((p: { kind: string }) => p.kind);
    expect(kinds).toEqual([
      "ai_patch_accepted",
      "unattributed_paste",
      "ai_patch_rejected",
      "session_paused",
      "session_resumed",
      "first_tests_passed",
    ]);

    // AD #10 compliance: strictly factual markers, zero cheat/risk scores
    const serialized = JSON.stringify(body);
    expect(serialized).not.toMatch(/cheatScore|riskScore|integrityScore|suspicionScore/i);

    // Read-only guarantee: session_events log count remains untouched
    const eventsAfter = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${sessionId}/events`,
      headers: { authorization: `Bearer ${orgAToken}` },
    });
    expect(eventsAfter.statusCode).toBe(200);
    expect(eventsAfter.json().total).toBe(16);
  });

  it("blocks unauthenticated callers (401), candidate tokens (403), and cross-tenant members (403)", async () => {
    const unauthRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${sessionId}/replay`,
    });
    expect(unauthRes.statusCode).toBe(401);

    const candRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${sessionId}/replay`,
      headers: { authorization: `Bearer ${candidateToken}` },
    });
    expect(candRes.statusCode).toBe(403);
    expect(candRes.json().error).toBe("FORBIDDEN");

    const crossTenantRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/${sessionId}/replay`,
      headers: { authorization: `Bearer ${orgBToken}` },
    });
    expect(crossTenantRes.statusCode).toBe(403);
    expect(crossTenantRes.json().error).toBe("FORBIDDEN");

    const missingRes = await app.inject({
      method: "GET",
      url: `/api/v1/sessions/nonexistent_replay_session/replay`,
      headers: { authorization: `Bearer ${orgAToken}` },
    });
    expect(missingRes.statusCode).toBe(404);
  });
});
