// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import {
  TRUST_LEVEL_VERIFIED_OUT_OF_PROCESS,
  TRUST_LEVEL_IN_PROCESS_ADVISORY,
} from "@ai-copilot/contracts";
import { TestTrustBadge } from "./TestTrustBadge.js";

describe("S-3: Reviewer UI Test Verification Trust Labels", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders 'Verified out-of-process (hidden probe)' badge clearly", () => {
    const { getByText } = render(
      <TestTrustBadge trustLevel={TRUST_LEVEL_VERIFIED_OUT_OF_PROCESS} />
    );
    expect(getByText("Verified out-of-process (hidden probe)")).toBeTruthy();
  });

  it("renders 'In-process tests — advisory, can be gamed' badge when unprobed or undefined", () => {
    const { getByText, rerender } = render(
      <TestTrustBadge trustLevel={TRUST_LEVEL_IN_PROCESS_ADVISORY} />
    );
    expect(getByText("In-process tests — advisory, can be gamed")).toBeTruthy();

    rerender(<TestTrustBadge />);
    expect(getByText("In-process tests — advisory, can be gamed")).toBeTruthy();
  });
});
