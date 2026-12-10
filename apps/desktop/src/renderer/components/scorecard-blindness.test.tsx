import fs from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";

describe("C-3: Blind Reviewer Scorecard Integrity (No AI Auto-Fill)", () => {
  it("contains zero auto-fill controls or copy-into-scorecard logic in CompanyDashboard", () => {
    const src = fs.readFileSync(
      path.join(__dirname, "CompanyDashboard.tsx"),
      "utf8"
    );
    expect(src).not.toMatch(/handleAutoFillFromAiDraft/);
    expect(src).not.toMatch(/Auto-?fill from AI Draft/i);
    expect(src).not.toMatch(/auto-?fill/i);
  });
});
