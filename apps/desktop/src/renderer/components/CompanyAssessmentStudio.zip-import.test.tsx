// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, fireEvent, waitFor, cleanup } from "@testing-library/react";
import type { AssessmentTemplate, Organization } from "@ai-copilot/contracts";
import { CompanyAssessmentStudio } from "./CompanyAssessmentStudio.js";
import { ApiClient } from "../services/apiClient.js";

const mockOrg: Organization = {
  id: "org_studio_zip",
  slug: "studio-zip",
  name: "Studio ZIP Corp",
  plan: "enterprise",
  dataRetentionDays: 90,
  settings: {
    defaultAiBudgetUsd: 0.25,
    enforcePatchReview: true,
    allowedProviders: ["openai"],
    maxConcurrentSessions: 10,
  },
  createdAt: new Date("2026-11-01T00:00:00Z"),
  updatedAt: new Date("2026-11-01T00:00:00Z"),
};

const mockRepoTemplate: AssessmentTemplate = {
  id: "tmpl_repo_zip_test",
  organizationId: "org_studio_zip",
  title: "ZIP Import Studio Challenge",
  slug: "zip-import-studio",
  description: "Verify repository ZIP upload via ApiClient.",
  targetRole: "Backend Engineer",
  difficulty: "mid",
  language: "typescript",
  durationMinutes: 60,
  attemptDurationMinutes: 60,
  submissionDeadlineDays: 7,
  defaultAiBudgetUsd: 0.25,
  starterCode: "export const ok = 1;",
  verificationTestCode: "test('ok', () => {});",
  tasks: [
    {
      id: "task_repo_1",
      type: "repository_task",
      title: "Repo Task",
      description: "Debug repo task",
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
        candidateDisclosure: "Flawed Junior AI active: verify every suggestion.",
      },
      config: {
        action: "debug",
        fileTree: [{ path: "src/index.ts", content: "export const a = 1;", isReadOnly: false }],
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
  rubricDimensionWeights: {
    "code-comprehension": 15,
    "problem-framing": 10,
    "ai-collaboration": 15,
    "critical-evaluation": 15,
    "debugging-implementation": 20,
    "testing-verification": 15,
    "explanation-judgment": 10,
  },
  status: "draft",
  createdAt: new Date("2026-11-01T00:00:00Z"),
  updatedAt: new Date("2026-11-01T00:00:00Z"),
};

describe("Loop 15.1.0 I-5: CompanyAssessmentStudio ZIP Import via ApiClient", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("rejects hardcoded 127.0.0.1 / localhost URLs or raw auth_token localStorage reads in renderer components", () => {
    const componentsDir = __dirname;
    const files = fs
      .readdirSync(componentsDir)
      .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.(ts|tsx)$/.test(f));

    for (const file of files) {
      const content = fs.readFileSync(path.join(componentsDir, file), "utf8");
      expect(content, `${file} must not hardcode 127.0.0.1`).not.toMatch(/127\.0\.0\.1/);
      expect(content, `${file} must not hardcode localhost URLs`).not.toMatch(
        /https?:\/\/localhost/i
      );
      expect(content, `${file} must not read localStorage auth_token`).not.toMatch(
        /localStorage\.getItem\(["']auth_token["']\)/
      );
    }
  });

  it("uploads repository ZIP through ApiClient.uploadRepositoryZip instead of hardcoded fetch", async () => {
    const uploadSpy = vi
      .spyOn(ApiClient as any, "uploadRepositoryZip")
      .mockResolvedValue({
        totalFiles: 1,
        totalBytes: 42,
        files: [{ path: "src/app.ts", content: "export const ok = 1;", isReadOnly: false }],
        skippedFiles: [],
      });

    const { container, findByText } = render(
      <CompanyAssessmentStudio
        organization={mockOrg}
        initialTemplate={mockRepoTemplate}
        onClose={() => {}}
        onSaved={() => {}}
      />
    );

    const fileInput = container.querySelector('input[type="file"][accept=".zip"]') as HTMLInputElement;
    expect(fileInput).toBeTruthy();

    const fakeZip = new File(["PK\x03\x04fake-zip"], "repo-sample.zip", {
      type: "application/zip",
    });
    fireEvent.change(fileInput, { target: { files: [fakeZip] } });

    await waitFor(() => {
      expect(uploadSpy).toHaveBeenCalledTimes(1);
    });
    const [b64Arg, filenameArg] = uploadSpy.mock.calls[0]! as [string, string];
    expect(typeof b64Arg).toBe("string");
    expect(b64Arg.length).toBeGreaterThan(0);
    expect(filenameArg).toBe("repo-sample.zip");
    expect(await findByText(/Imported 1 files from 'repo-sample\.zip'/i)).toBeTruthy();
  });

  it("S-3: warns when publishing a repository_task or coding_challenge without a hidden probe", async () => {
    const { findByText, getByText } = render(
      <CompanyAssessmentStudio
        organization={mockOrg}
        initialTemplate={mockRepoTemplate}
        onClose={() => {}}
        onSaved={() => {}}
      />
    );

    fireEvent.click(getByText("4. Publish Version"));
    expect(await findByText(/no out-of-process hidden probe/i)).toBeTruthy();
  });
});
