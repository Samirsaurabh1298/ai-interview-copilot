import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import type { FastifyInstance } from "fastify";
import type { AcceptInvitationResponse } from "@ai-copilot/contracts";
import { buildApp } from "../apps/api/src/app.js";
import { loadConfig } from "../apps/api/src/config.js";
import { FLAGSHIP_CHALLENGES } from "../apps/api/src/seeds/flagship-challenges.js";
import { ApiClient } from "../apps/desktop/src/renderer/services/apiClient.js";
import { CandidateOnboarding } from "../apps/desktop/src/renderer/components/CandidateOnboarding.js";
import { AssessmentWorkspace } from "../apps/desktop/src/renderer/components/AssessmentWorkspace.js";
import { SessionReplayPlayer } from "../apps/desktop/src/renderer/components/SessionReplayPlayer.js";

describe("LOOP 13.0.3 End-to-End Critical Journey: Recruiter -> Candidate -> Reviewer", () => {
  let app: FastifyInstance;
  let apiBaseUrl: string;
  let useInjectTransport = false;
  const nativeFetch = globalThis.fetch;

  beforeAll(async () => {
    const config = loadConfig();
    config.NODE_ENV = "test";
    config.DEFAULT_AI_PROVIDER = "mock";
    config.RUNNER_EXECUTION_ENABLED = true;
    app = await buildApp(config);
    await app.ready();

    try {
      const address = await app.listen({ port: 0, host: "127.0.0.1" });
      apiBaseUrl = `${address.replace(/\/$/, "")}/api/v1`;
      // Probe loopback fetch within sandbox; fall back seamlessly to Fastify HTTP injector if loopback socket is blocked
      const probe = await nativeFetch(`${apiBaseUrl}/health`).catch(() => null);
      if (!probe || !probe.ok) {
        useInjectTransport = true;
      }
    } catch {
      useInjectTransport = true;
      apiBaseUrl = "http://127.0.0.1:49999/api/v1";
    }

    if (useInjectTransport) {
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const parsed = new URL(rawUrl);
        const pathWithQuery = `${parsed.pathname}${parsed.search}`;
        const headers: Record<string, string> = {};
        if (init?.headers) {
          const h = new Headers(init.headers);
          h.forEach((v, k) => {
            headers[k] = v;
          });
        }
        const injected = await app.inject({
          method: (init?.method || "GET") as any,
          url: pathWithQuery,
          headers,
          ...(typeof init?.body === "string" ? { payload: init.body } : {}),
        });
        return new Response(injected.body, {
          status: injected.statusCode,
          headers: injected.headers as Record<string, string>,
        });
      }) as typeof fetch;
    }

    ApiClient.setBaseUrl(apiBaseUrl);
  });

  afterAll(async () => {
    cleanup();
    globalThis.fetch = nativeFetch;
    await app.close();
  });

  it("completes Magic Link login -> Flagship clone & publish -> Invite -> Onboarding consent -> Multi-file edit & flawed AI reject -> Dynamic defense submit -> Reviewer scorecard & 90s Session Replay", async () => {
    // 1. Setup Organization + Reviewer member, then Recruiter Magic Link login
    const ownerEmail = `recruiter_${Date.now()}@e2e.test`;
    const reviewerEmail = `reviewer_${Date.now()}@e2e.test`;

    const provSecret = (app as unknown as { provisioningSecret?: string }).provisioningSecret || "";
    const orgRes = await fetch(`${apiBaseUrl}/organizations`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-provisioning-secret": provSecret,
      },
      body: JSON.stringify({
        name: "E2E Engineering Corp",
        slug: `e2e-corp-${Date.now()}`,
        ownerEmail,
        ownerName: "Elena Recruiter",
      }),
    });
    expect(orgRes.status).toBe(201);
    const { organization: org } = (await orgRes.json()) as {
      organization: { id: string; name: string };
    };

    const reqMagic = await fetch(`${apiBaseUrl}/auth/magic-link/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ organizationId: org.id, email: ownerEmail }),
    });
    expect(reqMagic.status).toBe(200);
    const { debugToken: recruiterMagicToken } = (await reqMagic.json()) as {
      debugToken: string;
    };
    expect(recruiterMagicToken).toBeTruthy();

    const verifyMagic = await fetch(`${apiBaseUrl}/auth/magic-link/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: recruiterMagicToken }),
    });
    expect(verifyMagic.status).toBe(200);
    const { token: recruiterJwt } = (await verifyMagic.json()) as { token: string };

    // Invite second reviewer for blind scoring
    const addReviewer = await fetch(`${apiBaseUrl}/organizations/${org.id}/members`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${recruiterJwt}`,
      },
      body: JSON.stringify({
        name: "Marcus Reviewer",
        email: reviewerEmail,
        role: "reviewer",
      }),
    });
    expect(addReviewer.status).toBe(201);

    // 2. Import Flagship Multi-File Checkout Challenge -> Publish Immutable Version -> Create Invite
    const cloneRes = await fetch(
      `${apiBaseUrl}/templates/flagship/flagship-backend-checkout-pipeline/clone`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${recruiterJwt}`,
        },
        body: JSON.stringify({ organizationId: org.id }),
      }
    );
    expect(cloneRes.status).toBe(201);
    const clonedTemplate = (await cloneRes.json()) as { id: string; title: string };

    const versionRes = await fetch(`${apiBaseUrl}/templates/${clonedTemplate.id}/versions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${recruiterJwt}`,
      },
      body: JSON.stringify({
        organizationId: org.id,
        templateId: clonedTemplate.id,
        versionType: "minor",
        changelogNotes: "Flagship E2E release",
      }),
    });
    expect(versionRes.status).toBe(201);
    const version = (await versionRes.json()) as { id: string };

    const invRes = await fetch(`${apiBaseUrl}/invitations`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${recruiterJwt}`,
      },
      body: JSON.stringify({
        organizationId: org.id,
        templateId: clonedTemplate.id,
        versionId: version.id,
        candidateName: "Maya Candidate",
        candidateEmail: "maya@candidate-e2e.test",
        expiresInDays: 7,
      }),
    });
    expect(invRes.status).toBe(201);
    const { invitationToken } = (await invRes.json()) as { invitationToken: string };

    // 3. Candidate Onboarding Consent via live <CandidateOnboarding />
    let bootstrappedSession: AcceptInvitationResponse | null = null;
    const { unmount: unmountOnboarding } = render(
      <CandidateOnboarding
        invitationToken={invitationToken}
        onAssessmentStarted={(data) => {
          bootstrappedSession = data;
        }}
        onCancel={() => {}}
      />
    );

    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "Multi-File Checkout & Inventory Pipeline" })
      ).toBeInTheDocument();
    });

    const beginBtn = screen.getByRole("button", { name: /Begin Assessment/i });
    expect(beginBtn).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    expect(beginBtn).toBeEnabled();
    fireEvent.click(beginBtn);

    await waitFor(() => {
      expect(bootstrappedSession).not.toBeNull();
    });
    unmountOnboarding();

    const sessionData = bootstrappedSession!;
    const checkoutSpec = FLAGSHIP_CHALLENGES.find(
      (c) => c.slug === "flagship-backend-checkout-pipeline"
    )!;

    // 4. Candidate Multi-File Workspace: Inspect read-only file, Trigger flawed_junior AI -> REJECT, Apply manual fix -> Dynamic Defense Submit
    render(<AssessmentWorkspace sessionData={sessionData} onExitSession={() => {}} />);

    // Read-only types contract is locked
    fireEvent.click(screen.getByRole("button", { name: /src\/types\.ts/i }));
    await waitFor(() => {
      expect(screen.getByText(/Read-Only File:/i)).toBeInTheDocument();
    });

    // Propose with flawed_junior AI & explicitly REJECT flawed suggestion
    fireEvent.click(screen.getByRole("button", { name: /Propose with AI/i }));
    await waitFor(() => {
      expect(screen.getByText("Review Proposed Solution Patch")).toBeInTheDocument();
    });
    fireEvent.click(
      screen.getByRole("button", { name: /Reject Patch \(Keep Current Code\)/i })
    );

    // Apply clean manual multi-file fixes across inventory.ts, pricing.ts, and checkout.ts
    const editRepoFile = (tabLabel: RegExp, content: string) => {
      fireEvent.click(screen.getByRole("button", { name: tabLabel }));
      const editors = document.querySelectorAll("textarea[spellcheck='false']");
      const editor = editors[0] as HTMLTextAreaElement;
      expect(editor).toBeTruthy();
      fireEvent.change(editor, { target: { value: content } });
    };

    editRepoFile(/src\/inventory\.ts/i, checkoutSpec.referenceFiles["src/inventory.ts"]!);
    editRepoFile(/src\/pricing\.ts/i, checkoutSpec.referenceFiles["src/pricing.ts"]!);
    editRepoFile(/src\/checkout\.ts/i, checkoutSpec.referenceFiles["src/checkout.ts"]!);

    // Open Submit Solution -> generates live dynamic diff-anchored defense questions from backend
    fireEvent.click(screen.getByRole("button", { name: /Submit Solution/i }));
    await waitFor(() => {
      expect(
        screen.getByText("Submit Solution & Post-Fix Technical Defense")
      ).toBeInTheDocument();
      expect(screen.getAllByPlaceholderText(/Explain the exact behavior/i).length).toBeGreaterThanOrEqual(2);
    });

    fireEvent.change(screen.getByPlaceholderText(/Root cause identified/i), {
      target: {
        value:
          "Fixed inventory off-by-one boundary, added try/catch stock release on discount error, and clamped stacked coupons.",
      },
    });

    const defenseInputs = screen.getAllByPlaceholderText(/Explain the exact behavior/i);
    for (const [idx, box] of defenseInputs.entries()) {
      fireEvent.change(box, {
        target: {
          value: `Defense #${idx + 1}: Rejected unsafe AI shortcut because it leaked reserved stock on invalid coupons.`,
        },
      });
    }

    fireEvent.click(screen.getByRole("button", { name: /Generate Official Scorecard/i }));

    await waitFor(
      () => {
        expect(screen.getByText("SUBMITTED (LOCKED)")).toBeInTheDocument();
      },
      { timeout: 15000 }
    );
    cleanup();

    // 5. Reviewer Magic Link Login -> Blind Scorecard Evaluation -> 90-Second Session Replay
    const revMagicReq = await fetch(`${apiBaseUrl}/auth/magic-link/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ organizationId: org.id, email: reviewerEmail }),
    });
    const { debugToken: revDebug } = (await revMagicReq.json()) as { debugToken: string };
    const revVerify = await fetch(`${apiBaseUrl}/auth/magic-link/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: revDebug }),
    });
    const { token: reviewerJwt } = (await revVerify.json()) as { token: string };

    const evalRes = await fetch(
      `${apiBaseUrl}/sessions/${sessionData.sessionId}/evaluations`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${reviewerJwt}`,
        },
        body: JSON.stringify({
          recommendation: "strong_hire",
          summaryRationale: "Candidate rejected flawed AI checkout patch and fixed rollback cleanly.",
          scores: [
            { dimensionId: "code-comprehension", name: "Code Comprehension", rating: 4, rationale: "Traced multi-file checkout rollback cleanly." },
            { dimensionId: "problem-framing", name: "Problem Framing", rating: 4, rationale: "Framed boundary and exception paths clearly." },
            { dimensionId: "ai-collaboration", name: "AI Collaboration", rating: 4, rationale: "Focused query and explicit diff rejection." },
            { dimensionId: "critical-evaluation", name: "Critical Evaluation", rating: 4, rationale: "Caught inventory leak trap in flawed AI suggestion." },
            { dimensionId: "debugging-implementation", name: "Debugging & Quality", rating: 4, rationale: "All multi-file defects fixed accurately." },
            { dimensionId: "testing-verification", name: "Testing Discipline", rating: 4, rationale: "Verified rollback & boundary edge cases." },
            { dimensionId: "explanation-judgment", name: "Explanation & Judgment", rating: 4, rationale: "Clear defense answers anchored to diffs." },
          ],
        }),
      }
    );
    expect(evalRes.status).toBe(201);

    // Invite second reviewer/interviewer who hasn't scored yet to verify blind masking
    const peerEmail = `peer_${Date.now()}@e2e.test`;
    const addPeer = await fetch(`${apiBaseUrl}/organizations/${org.id}/members`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${recruiterJwt}`,
      },
      body: JSON.stringify({
        name: "Peer Interviewer",
        email: peerEmail,
        role: "interviewer",
      }),
    });
    expect(addPeer.status).toBe(201);
    const peerTokRes = await fetch(`${apiBaseUrl}/auth/magic-link/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ organizationId: org.id, email: peerEmail }),
    });
    const { debugToken: peerDebug } = (await peerTokRes.json()) as { debugToken: string };
    const peerVerify = await fetch(`${apiBaseUrl}/auth/magic-link/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: peerDebug }),
    });
    const { token: peerJwt } = (await peerVerify.json()) as { token: string };

    // Blind scorecard invariant: unsubmitted peer interviewer is masked from seeing Reviewer's ratings
    const blindRes = await fetch(
      `${apiBaseUrl}/sessions/${sessionData.sessionId}/evaluations`,
      {
        headers: { Authorization: `Bearer ${peerJwt}` },
      }
    );
    expect(blindRes.status).toBe(200);
    const blindBody = (await blindRes.json()) as {
      isMasked: boolean;
      evaluations: unknown[];
    };
    expect(blindBody.isMasked).toBe(true);
    expect(blindBody.evaluations).toHaveLength(0);

    // Owner/recruiter can inspect unmasked evaluation committee summary
    const ownerEvalRes = await fetch(
      `${apiBaseUrl}/sessions/${sessionData.sessionId}/evaluations`,
      {
        headers: { Authorization: `Bearer ${recruiterJwt}` },
      }
    );
    expect(ownerEvalRes.status).toBe(200);
    const ownerEvalBody = (await ownerEvalRes.json()) as {
      isMasked: boolean;
      evaluations: Array<{ recommendation: string }>;
    };
    expect(ownerEvalBody.isMasked).toBe(false);
    expect(ownerEvalBody.evaluations[0]?.recommendation).toBe("strong_hire");

    // Verify Reviewer can inspect synchronized 90s Session Replay over live API
    const replayTimeline = await ApiClient.getSessionReplay(
      sessionData.sessionId,
      reviewerJwt
    );
    expect(replayTimeline.sessionId).toBe(sessionData.sessionId);
    expect(replayTimeline.keyframes.length).toBeGreaterThanOrEqual(2);
    expect(
      replayTimeline.inflectionPoints.some((p) => p.kind === "ai_patch_rejected")
    ).toBe(true);

    render(<SessionReplayPlayer timeline={replayTimeline} />);
    const rejectChip = screen.getByRole("button", {
      name: /AI Patch Rejected/i,
    });
    fireEvent.click(rejectChip);
    expect(screen.getByText(/Patch Decision: REJECTED/i)).toBeInTheDocument();
  });
});
