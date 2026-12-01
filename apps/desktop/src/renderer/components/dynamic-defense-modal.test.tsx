import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import type {
  AcceptInvitationResponse,
  DefensePrompt,
} from "@ai-copilot/contracts";
import { AssessmentWorkspace } from "./AssessmentWorkspace.js";
import { ApiClient } from "../services/apiClient.js";

function makeWorkspaceSession(): AcceptInvitationResponse {
  return {
    invitation: {
      id: "inv_def_1",
      organizationId: "org_def_1",
      templateId: "tmpl_def_1",
      versionId: "ver_def_1",
      candidateEmail: "dev@example.com",
      candidateName: "Devon Engineer",
      invitationToken: "d".repeat(64),
      status: "pending",
      accommodationMultiplier: 1,
      expiresAt: new Date(Date.now() + 86_400_000),
      createdAt: new Date(),
    },
    sessionId: "sess_dynamic_def_1",
    candidateToken: "jwt_cand_dynamic_def",
    templateId: "tmpl_def_1",
    starterCode: "export function fix() { return 0; }",
    verificationTestCode: "test('ok', () => {});",
    durationMinutes: 60,
    tasks: [
      {
        id: "task_repo_def",
        type: "repository_task",
        title: "Queue Bugfix",
        description: "Fix priority sorting cleanly.",
        orderIndex: 0,
        estimatedMinutes: 45,
        weight: 100,
        points: 100,
        isRequired: true,
        aiPolicy: {
          enabled: true,
          mode: "flawed_junior",
          allowedModel: "gpt-4o-mini",
          maxBudgetUsd: 0.25,
          candidateDisclosure: "Flawed Junior AI enabled.",
        },
        config: {
          action: "debug",
          primaryFilePath: "src/queue.ts",
          fileTree: [
            {
              path: "src/queue.ts",
              content: "export function enqueue(q: string[]) { return q; }",
            },
          ],
          verificationTestCode: "test('enqueue', () => {});",
        },
      },
    ],
    toolPolicy: {
      allowedProvider: "openai",
      allowedModel: "gpt-4o-mini",
      maxBudgetUsd: 0.25,
      warningThresholdPercent: 80,
      timeLimitSeconds: 3600,
      allowInternetSearch: false,
      allowDocumentation: true,
    },
  };
}

describe("LOOP 13.0.2: Dynamic Diff-Anchored Defense Modal", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(ApiClient, "getSessionHeartbeat").mockResolvedValue({
      sessionId: "sess_dynamic_def_1",
      status: "ACTIVE",
      consumedBudgetUsd: 0.0,
      remainingBudgetUsd: 0.25,
      budgetWarning: false,
      remainingSeconds: 3500,
    } as any);
    vi.spyOn(ApiClient, "ingestSessionEvents").mockResolvedValue({
      acceptedCount: 1,
      latestSequenceNumber: 1,
    });
  });

  it("fetches dynamic diff-anchored prompts on Submit click, displays snippet anchors, and seals prompts + responses", async () => {
    const anchoredPrompts: DefensePrompt[] = [
      {
        id: "dyn_mod_1",
        category: "modified_file",
        anchorFile: "src/queue.ts",
        anchorSnippet: "+ return [...q, item];",
        question: "Why did you clone q via [...q, item] in src/queue.ts instead of q.push(item)?",
        generatedBy: "llm",
      },
      {
        id: "dyn_reject_2",
        category: "ai_rejected_patch",
        anchorFile: "src/queue.ts",
        anchorSnippet: "q.splice(0, q.length);",
        question: "Why did you reject the AI patch suggesting q.splice(0, q.length)?",
        generatedBy: "llm",
      },
    ];

    const genSpy = vi.spyOn(ApiClient, "generateDefensePrompts").mockResolvedValue({
      sessionId: "sess_dynamic_def_1",
      prompts: anchoredPrompts,
      generatedBy: "llm",
    });

    const submitSpy = vi.spyOn(ApiClient, "submitAssessment").mockResolvedValue({
      submissionId: "sub_dyn_1",
      sessionId: "sess_dynamic_def_1",
      status: "submitted",
      submittedAt: new Date(),
      submissionFingerprint: "a".repeat(64),
      artifact: {} as any,
    });

    render(
      <AssessmentWorkspace
        sessionData={makeWorkspaceSession()}
        onExitSession={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /Submit Solution/i }));

    await waitFor(() => {
      expect(genSpy).toHaveBeenCalledTimes(1);
      expect(
        screen.getByText(/Why did you clone q via \[\.\.\.q, item\] in src\/queue\.ts/i)
      ).toBeInTheDocument();
    });

    // Renders anchored snippet & AI badge cleanly
    expect(screen.getByText(/\+ return \[\.\.\.q, item\];/i)).toBeInTheDocument();
    expect(screen.getAllByText(/AI Anchored/i).length).toBe(2);

    const summaryBox = screen.getByPlaceholderText(/Root cause identified/i);
    fireEvent.change(summaryBox, {
      target: { value: "Preserved queue immutability across callers." },
    });

    const answerInputs = screen.getAllByPlaceholderText(/Explain the exact behavior/i);
    fireEvent.change(answerInputs[0]!, {
      target: { value: "Cloning prevents shared reference aliasing in React selectors." },
    });
    fireEvent.change(answerInputs[1]!, {
      target: { value: "Calling splice would destroy callers' existing queue arrays." },
    });

    fireEvent.click(screen.getByRole("button", { name: /Generate Official Scorecard/i }));

    await waitFor(() => {
      expect(submitSpy).toHaveBeenCalledTimes(1);
    });

    const payload = submitSpy.mock.calls[0]?.[1];
    expect(payload?.defensePrompts).toHaveLength(2);
    expect(payload?.defenseResponses).toHaveLength(2);
    expect(payload?.defenseResponses?.[0]?.anchorSnippet).toBe("+ return [...q, item];");
  });

  it("falls back immediately without blocking submission if dynamic defense prompt API fails", async () => {
    vi.spyOn(ApiClient, "generateDefensePrompts").mockRejectedValue(
      new Error("LLM defense service unavailable")
    );

    render(
      <AssessmentWorkspace
        sessionData={makeWorkspaceSession()}
        onExitSession={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /Submit Solution/i }));

    await waitFor(() => {
      expect(screen.getByText("Submit Solution & Post-Fix Technical Defense")).toBeInTheDocument();
      expect(screen.getAllByText(/Diff Heuristic/i).length).toBeGreaterThanOrEqual(1);
    });
  });
});
