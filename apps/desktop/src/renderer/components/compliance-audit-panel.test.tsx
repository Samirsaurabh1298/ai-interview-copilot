import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import type { Organization, OverrideAuditReport } from "@ai-copilot/contracts";
import { ComplianceAuditPanel } from "./ComplianceAuditPanel.js";

const mockOrg: Organization = {
  id: "org_compliance_ui",
  slug: "compliance-ui",
  name: "Compliance UI Corp",
  plan: "enterprise",
  dataRetentionDays: 90,
  settings: {
    defaultAiBudgetUsd: 0.25,
    enforcePatchReview: true,
    allowedProviders: ["openai", "groq"],
    maxConcurrentSessions: 10,
  },
  createdAt: new Date("2026-11-01T00:00:00Z"),
  updatedAt: new Date("2026-11-01T00:00:00Z"),
};

const mockAuditReport: OverrideAuditReport = {
  organizationId: "org_compliance_ui",
  organizationName: "Compliance UI Corp",
  dataRetentionDays: 90,
  generatedAt: new Date("2026-11-30T10:00:00Z"),
  summary: {
    totalTemplatesAnalyzed: 1,
    totalEvaluatedSessions: 12,
    overallOverrideRatePct: 58.3,
    overallMeanScoreDelta: 4.25,
    overallCalibrationVarianceRatePct: 16.7,
    overallFairnessParityDelta: -1.5,
    disclosureReceiptsCount: 15,
    recentPurgeLogs: [
      {
        id: "rpurge_1",
        organizationId: "org_compliance_ui",
        retentionDays: 90,
        purgedSessionsCount: 3,
        cutoffTimestamp: new Date("2026-09-01T00:00:00Z"),
        triggeredBy: "scheduled_sweeper",
        executedAt: new Date("2026-11-30T00:00:00Z"),
      },
    ],
  },
  templates: [
    {
      templateId: "tmpl_checkout",
      templateTitle: "Checkout Inventory Pipeline",
      evaluatedSessionsCount: 12,
      humanOverrideSessionsCount: 7,
      humanOverrideRatePct: 58.3,
      meanScoreDelta: 4.25,
      meanAbsoluteScoreDelta: 6.1,
      multiReviewerSessionsCount: 6,
      calibrationVarianceSessionsCount: 1,
      calibrationVarianceRatePct: 16.7,
      zeroAiCandidatesCount: 4,
      zeroAiMeanScore: 78.5,
      aiAssistedCandidatesCount: 8,
      aiAssistedMeanScore: 80,
      fairnessParityDelta: -1.5,
    },
  ],
};

describe("ComplianceAuditPanel UI", () => {
  it("renders override telemetry, fairness parity, retention controls, and export actions", () => {
    const onRefresh = vi.fn();
    const onUpdateRetention = vi.fn();
    const onTriggerRetentionSweep = vi.fn();
    const onExportJson = vi.fn();
    const onExportHtml = vi.fn();

    render(
      <ComplianceAuditPanel
        organization={mockOrg}
        auditReport={mockAuditReport}
        isLoading={false}
        isUpdatingRetention={false}
        isRunningSweep={false}
        error={null}
        onRefresh={onRefresh}
        onUpdateRetention={onUpdateRetention}
        onTriggerRetentionSweep={onTriggerRetentionSweep}
        onExportJson={onExportJson}
        onExportHtml={onExportHtml}
      />
    );

    expect(screen.getByTestId("compliance-audit-panel")).toBeDefined();
    expect(screen.getByText("58.3%")).toBeDefined();
    expect(screen.getByText("+4.25")).toBeDefined();
    expect(screen.getByText("Checkout Inventory Pipeline")).toBeDefined();
    expect(screen.getByText(/scheduled_sweeper/)).toBeDefined();

    fireEvent.change(screen.getByLabelText("Organization Data Retention Days"), {
      target: { value: "30" },
    });
    expect(onUpdateRetention).toHaveBeenCalledWith(30);

    fireEvent.click(screen.getByText("Run Retention Purge"));
    expect(onTriggerRetentionSweep).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText("Export JSON Audit"));
    expect(onExportJson).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText("Export HTML Audit"));
    expect(onExportHtml).toHaveBeenCalledTimes(1);
  });
});
