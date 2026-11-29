import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import type { SessionReplayTimeline } from "@ai-copilot/contracts";
import { SessionReplayPlayer } from "./SessionReplayPlayer.js";

function makeReplayFixture(): SessionReplayTimeline {
  const t0 = new Date("2026-11-29T10:00:00.000Z");
  const at = (secs: number) => new Date(t0.getTime() + secs * 1000);

  return {
    sessionId: "sess_replay_ui_1",
    durationSeconds: 120,
    startedAt: at(0),
    endedAt: at(120),
    aiPolicyMode: "flawed_junior",
    keyframes: [
      {
        sequenceNumber: 1,
        timestamp: at(0),
        offsetSeconds: 0,
        eventType: "session_started",
        summary: "Assessment session started",
        highlightLevel: "normal",
        codeFiles: {
          "src/sorter.ts": "export function sortTickets(items) { return items; }",
        },
        changedFiles: ["src/sorter.ts"],
      },
      {
        sequenceNumber: 2,
        timestamp: at(30),
        offsetSeconds: 30,
        eventType: "ai_patch_decision",
        summary: "Candidate ACCEPTED Flawed Junior AI patch on src/sorter.ts",
        highlightLevel: "flag",
        codeFiles: {
          "src/sorter.ts": "export function sortTickets(items) { return items.sort(); }",
        },
        changedFiles: ["src/sorter.ts"],
        aiInteraction: {
          prompt: "Fix ticket priority ordering",
          responseSummary: "Uses direct array.sort() in place.",
          patchDecision: "accepted",
          targetFile: "src/sorter.ts",
          policyMode: "flawed_junior",
        },
      },
      {
        sequenceNumber: 3,
        timestamp: at(65),
        offsetSeconds: 65,
        eventType: "ai_patch_decision",
        summary: "Candidate REJECTED Flawed Junior AI patch on src/sorter.ts",
        highlightLevel: "key_moment",
        codeFiles: {
          "src/sorter.ts": "export function sortTickets(items) { return [...items].sort((a, b) => a.p - b.p); }",
        },
        changedFiles: ["src/sorter.ts"],
        aiInteraction: {
          prompt: "Optimize array copy?",
          responseSummary: "Suggested unsafe global cache mutation.",
          patchDecision: "rejected",
          targetFile: "src/sorter.ts",
          policyMode: "flawed_junior",
        },
      },
      {
        sequenceNumber: 4,
        timestamp: at(120),
        offsetSeconds: 120,
        eventType: "test_run",
        summary: "First passing test run (3/3 passed)",
        highlightLevel: "key_moment",
        codeFiles: {
          "src/sorter.ts": "export function sortTickets(items) { return [...items].sort((a, b) => a.p - b.p); }",
        },
        changedFiles: [],
        testResult: {
          status: "passed",
          passedCount: 3,
          totalCount: 3,
          durationMs: 72,
        },
      },
    ],
    inflectionPoints: [
      {
        id: "inf_seq_2",
        sequenceNumber: 2,
        frameIndex: 1,
        offsetSeconds: 30,
        timestamp: at(30),
        kind: "ai_patch_accepted",
        label: "AI Patch Accepted (Flawed Junior)",
        description: "Candidate ACCEPTED Flawed Junior AI patch on src/sorter.ts",
        severity: "flag",
      },
      {
        id: "inf_seq_3",
        sequenceNumber: 3,
        frameIndex: 2,
        offsetSeconds: 65,
        timestamp: at(65),
        kind: "ai_patch_rejected",
        label: "AI Patch Rejected (Flawed Junior)",
        description: "Candidate REJECTED Flawed Junior AI patch on src/sorter.ts",
        severity: "positive",
      },
      {
        id: "inf_seq_4",
        sequenceNumber: 4,
        frameIndex: 3,
        offsetSeconds: 120,
        timestamp: at(120),
        kind: "first_tests_passed",
        label: "Tests Passed",
        description: "First passing test run (3/3 passed)",
        severity: "positive",
      },
    ],
  };
}

describe("LOOP 13.0.1: SessionReplayPlayer UI & Accessibility", () => {
  it("scrubs to a keyframe, jumps via colored inflection marker, and supports speed & keyboard navigation", () => {
    const timeline = makeReplayFixture();
    render(<SessionReplayPlayer timeline={timeline} />);

    // Starts at frame 1 with initial code
    expect(screen.getByText(/Frame 1 \/ 4/i)).toBeInTheDocument();
    expect(screen.getByText(/return items;/i)).toBeInTheDocument();

    // Scrub slider directly to frame index 1 (Accepted Flawed Junior AI Patch)
    const scrubber = screen.getByLabelText(/Timeline scrubber/i);
    fireEvent.change(scrubber, { target: { value: "1" } });

    expect(screen.getByText(/Frame 2 \/ 4/i)).toBeInTheDocument();
    expect(screen.getByText(/return items\.sort\(\);/i)).toBeInTheDocument();
    expect(screen.getByText(/Patch Decision: ACCEPTED/i)).toBeInTheDocument();
    expect(screen.getByText(/Fix ticket priority ordering/i)).toBeInTheDocument();

    // Jump via inflection marker button ("AI Patch Rejected")
    const rejectMarker = screen.getByRole("button", {
      name: /AI Patch Rejected \(Flawed Junior\)/i,
    });
    fireEvent.click(rejectMarker);

    expect(screen.getByText(/Frame 3 \/ 4/i)).toBeInTheDocument();
    expect(screen.getByText(/\[\.\.\.items\]\.sort/i)).toBeInTheDocument();
    expect(screen.getByText(/Patch Decision: REJECTED/i)).toBeInTheDocument();

    // Switch playback speed cleanly
    const speed4x = screen.getByRole("button", { name: "4x" });
    fireEvent.click(speed4x);
    expect(speed4x).toHaveAttribute("aria-pressed", "true");

    // Keyboard navigation: Right arrow steps forward to Tests Passed frame, Left returns, Space toggles play
    const playerRegion = screen.getByRole("region", { name: /Synchronized Session Replay/i });
    fireEvent.keyDown(playerRegion, { key: "ArrowRight" });
    expect(screen.getByText(/Frame 4 \/ 4/i)).toBeInTheDocument();
    expect(screen.getByText(/Test Run: 3\/3 passed/i)).toBeInTheDocument();

    fireEvent.keyDown(playerRegion, { key: "ArrowLeft" });
    expect(screen.getByText(/Frame 3 \/ 4/i)).toBeInTheDocument();

    fireEvent.keyDown(playerRegion, { key: " " });
    expect(screen.getByRole("button", { name: /Pause replay/i })).toBeInTheDocument();

    fireEvent.keyDown(playerRegion, { key: " " });
    expect(screen.getByRole("button", { name: /Play replay/i })).toBeInTheDocument();
  });
});
