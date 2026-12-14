import fs from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";

function collectProductionTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectProductionTsFiles(full));
    } else if (
      entry.isFile() &&
      entry.name.endsWith(".ts") &&
      !entry.name.endsWith(".test.ts") &&
      !entry.name.endsWith(".spec.ts")
    ) {
      results.push(full);
    }
  }
  return results;
}

describe("Architecture Guard: API must never import local code-runner execution functions (S-1)", () => {
  it("has zero non-test files under apps/api/src referencing executeCodeInSandbox or executeSplitHiddenVerification", () => {
    const apiSrcDir = path.resolve(__dirname, "..");
    const prodFiles = collectProductionTsFiles(apiSrcDir);
    const forbiddenPattern = /\b(?:executeCodeInSandbox|executeSplitHiddenVerification)\b/;

    const violations: string[] = [];
    for (const filePath of prodFiles) {
      const content = fs.readFileSync(filePath, "utf8");
      if (forbiddenPattern.test(content)) {
        violations.push(path.relative(apiSrcDir, filePath));
      }
    }

    expect(
      violations,
      `Forbidden direct runner execution import/call found in non-test API files: ${violations.join(", ")}`
    ).toEqual([]);
  });
});
