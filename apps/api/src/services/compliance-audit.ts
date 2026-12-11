import type {
  AssessmentSession,
  OverrideAuditReport,
  TemplateOverrideAuditMetrics,
} from "@ai-copilot/contracts";
import type { OrganizationService } from "./organization.js";
import { TenantNotFoundError } from "./organization.js";
import type { AssessmentSessionService } from "./session.js";
import type { AssessmentTemplateService } from "./template.js";
import type { CalibrationService } from "./calibration.js";
import type { SessionEventsService } from "./session-events.js";
import { ComplianceRepository } from "../repositories/compliance.repo.js";

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

interface SessionAuditSample {
  sessionId: string;
  templateId: string;
  finalHumanScore: number;
  aiDraftScore: number;
  scoreDelta: number;
  hasHumanOverride: boolean;
  isMultiReviewer: boolean;
  hasCalibrationVariance: boolean;
  isZeroAi: boolean;
}

export class ComplianceAuditService {
  private readonly complianceRepo: ComplianceRepository;

  constructor(
    private readonly orgService: OrganizationService,
    private readonly sessionService: AssessmentSessionService,
    private readonly templateService: AssessmentTemplateService,
    private readonly calibrationService: CalibrationService,
    private readonly eventsService: SessionEventsService,
    complianceRepo?: ComplianceRepository
  ) {
    this.complianceRepo = complianceRepo ?? new ComplianceRepository();
  }

  public async generateOverrideAuditReport(organizationId: string): Promise<OverrideAuditReport> {
    const org = this.orgService.getOrganizationById(organizationId);
    if (!org) {
      throw new TenantNotFoundError(`Organization '${organizationId}' does not exist`);
    }

    // Merge cached + DB sessions so purged/persisted state is accurate
    const sessionMap = new Map<string, AssessmentSession>();
    for (const s of this.sessionService.listSessionsForOrg(organizationId)) {
      sessionMap.set(s.id, s);
    }
    try {
      const dbSessions = await this.sessionService.getRepo().listByOrg(organizationId);
      for (const s of dbSessions) {
        if (!sessionMap.has(s.id)) {
          sessionMap.set(s.id, s);
        }
      }
    } catch {
      // Ignore if DB unavailable in isolated unit tests
    }

    const samplesByTemplate = new Map<string, SessionAuditSample[]>();
    const allSamples: SessionAuditSample[] = [];
    const nonIndependentSessions: Array<{
      sessionId: string;
      templateId: string;
      status: "no independent evaluation";
    }> = [];
    const nonIndependentCountByTemplate = new Map<string, number>();

    for (const session of sessionMap.values()) {
      if (this.eventsService.getEvents(session.id).length === 0) {
        await this.eventsService.loadFromDatabase(session.id);
      }

      let { evaluations } = await this.calibrationService.getEvaluations(session.id);
      if (evaluations.length === 0) {
        await this.calibrationService.loadFromDatabase(session.id);
        ({ evaluations } = await this.calibrationService.getEvaluations(session.id));
      }

      if (evaluations.length === 0) {
        continue;
      }

      // C-3 & R-5 Override Audit Integrity: Compute agreement strictly from evaluations submitted
      // BEFORE the reviewer first viewed the AI draft (aiDraftViewedAt). Never fall back to
      // post-draft-view evaluations; report sessions with zero independent evaluations explicitly.
      const independentEvaluations = evaluations.filter((ev) => {
        const viewedAt =
          ev.aiDraftViewedAt ?? this.calibrationService.getAiDraftViewedAt(session.id, ev.reviewerId);
        if (!viewedAt) return true;
        return new Date(ev.updatedAt ?? ev.createdAt).getTime() <= new Date(viewedAt).getTime();
      });

      if (independentEvaluations.length === 0) {
        nonIndependentSessions.push({
          sessionId: session.id,
          templateId: session.templateId,
          status: "no independent evaluation",
        });
        nonIndependentCountByTemplate.set(
          session.templateId,
          (nonIndependentCountByTemplate.get(session.templateId) ?? 0) + 1
        );
        continue;
      }

      const aiDraft = await this.calibrationService.generateAiDraftScorecard(session.id);
      const scoringEvaluations = independentEvaluations;

      const humanScoreSum = scoringEvaluations.reduce((sum, ev) => sum + ev.weightedTotalScore, 0);
      const finalHumanScore = round2(humanScoreSum / scoringEvaluations.length);
      const aiDraftScore = round2(aiDraft.weightedTotalScore);
      const scoreDelta = round2(finalHumanScore - aiDraftScore);

      // Human override measured strictly across independent (pre-draft-view) evaluations
      let hasDimensionRatingDiff = false;
      for (const aiDim of aiDraft.dimensions) {
        if (aiDim.isNotApplicable) continue;
        const ratings = independentEvaluations
          .map((ev) => ev.scores.find((s) => s.dimensionId === aiDim.dimensionId)?.rating)
          .filter((r): r is 1 | 2 | 3 | 4 => typeof r === "number");
        if (ratings.length > 0) {
          const avgRating = ratings.reduce((a, b) => a + b, 0) / ratings.length;
          if (Math.abs(avgRating - aiDim.rating) >= 0.25) {
            hasDimensionRatingDiff = true;
            break;
          }
        }
      }
      const hasHumanOverride = Math.abs(scoreDelta) >= 0.01 || hasDimensionRatingDiff;

      const isMultiReviewer = evaluations.length >= 2;
      let hasCalibrationVariance = false;
      if (isMultiReviewer) {
        const consensus = await this.calibrationService.getCalibrationConsensus(session.id);
        hasCalibrationVariance = consensus.requiresDiscussion;
      }

      const isZeroAi = aiDraft.dimensions.some((d) => d.isNotApplicable === true);

      const sample: SessionAuditSample = {
        sessionId: session.id,
        templateId: session.templateId,
        finalHumanScore,
        aiDraftScore,
        scoreDelta,
        hasHumanOverride,
        isMultiReviewer,
        hasCalibrationVariance,
        isZeroAi,
      };

      allSamples.push(sample);
      const existingList = samplesByTemplate.get(session.templateId) ?? [];
      existingList.push(sample);
      samplesByTemplate.set(session.templateId, existingList);
    }

    const templateMetrics: TemplateOverrideAuditMetrics[] = [];
    for (const [templateId, samples] of samplesByTemplate.entries()) {
      const template = this.templateService.getTemplateById(organizationId, templateId);
      const templateTitle = template?.title ?? templateId;
      const evaluatedSessionsCount = samples.length;
      const humanOverrideSessionsCount = samples.filter((s) => s.hasHumanOverride).length;
      const humanOverrideRatePct = round2(
        (humanOverrideSessionsCount / evaluatedSessionsCount) * 100
      );
      const meanScoreDelta = round2(
        samples.reduce((sum, s) => sum + s.scoreDelta, 0) / evaluatedSessionsCount
      );
      const meanAbsoluteScoreDelta = round2(
        samples.reduce((sum, s) => sum + Math.abs(s.scoreDelta), 0) / evaluatedSessionsCount
      );

      const multiReviewerSamples = samples.filter((s) => s.isMultiReviewer);
      const multiReviewerSessionsCount = multiReviewerSamples.length;
      const calibrationVarianceSessionsCount = multiReviewerSamples.filter(
        (s) => s.hasCalibrationVariance
      ).length;
      const calibrationVarianceRatePct =
        multiReviewerSessionsCount > 0
          ? round2((calibrationVarianceSessionsCount / multiReviewerSessionsCount) * 100)
          : 0;

      const zeroAiSamples = samples.filter((s) => s.isZeroAi);
      const aiAssistedSamples = samples.filter((s) => !s.isZeroAi);
      const zeroAiMeanScore =
        zeroAiSamples.length > 0
          ? round2(zeroAiSamples.reduce((sum, s) => sum + s.finalHumanScore, 0) / zeroAiSamples.length)
          : null;
      const aiAssistedMeanScore =
        aiAssistedSamples.length > 0
          ? round2(
              aiAssistedSamples.reduce((sum, s) => sum + s.finalHumanScore, 0) /
                aiAssistedSamples.length
            )
          : null;
      const fairnessParityDelta =
        zeroAiMeanScore !== null && aiAssistedMeanScore !== null
          ? round2(zeroAiMeanScore - aiAssistedMeanScore)
          : null;

      templateMetrics.push({
        templateId,
        templateTitle,
        evaluatedSessionsCount,
        humanOverrideSessionsCount,
        humanOverrideRatePct,
        meanScoreDelta,
        meanAbsoluteScoreDelta,
        multiReviewerSessionsCount,
        calibrationVarianceSessionsCount,
        calibrationVarianceRatePct,
        zeroAiCandidatesCount: zeroAiSamples.length,
        zeroAiMeanScore,
        aiAssistedCandidatesCount: aiAssistedSamples.length,
        aiAssistedMeanScore,
        fairnessParityDelta,
        noIndependentEvaluationCount: nonIndependentCountByTemplate.get(templateId) ?? 0,
      });
    }

    templateMetrics.sort((a, b) => a.templateTitle.localeCompare(b.templateTitle));

    const totalEvaluatedSessions = allSamples.length;
    const totalOverrides = allSamples.filter((s) => s.hasHumanOverride).length;
    const allMultiReviewer = allSamples.filter((s) => s.isMultiReviewer);
    const allVariance = allMultiReviewer.filter((s) => s.hasCalibrationVariance);
    const allZeroAi = allSamples.filter((s) => s.isZeroAi);
    const allAiAssisted = allSamples.filter((s) => !s.isZeroAi);

    const zeroAiOverall =
      allZeroAi.length > 0
        ? round2(allZeroAi.reduce((sum, s) => sum + s.finalHumanScore, 0) / allZeroAi.length)
        : null;
    const aiAssistedOverall =
      allAiAssisted.length > 0
        ? round2(
            allAiAssisted.reduce((sum, s) => sum + s.finalHumanScore, 0) / allAiAssisted.length
          )
        : null;

    const receipts = await this.complianceRepo
      .listDisclosureReceiptsByOrg(organizationId)
      .catch(() => []);
    const recentPurgeLogs = await this.complianceRepo
      .listRetentionPurgeLogsByOrg(organizationId, 20)
      .catch(() => []);

    return {
      organizationId: org.id,
      organizationName: org.name,
      dataRetentionDays: org.dataRetentionDays ?? 90,
      generatedAt: new Date(),
      summary: {
        totalTemplatesAnalyzed: templateMetrics.length,
        totalEvaluatedSessions,
        overallOverrideRatePct:
          totalEvaluatedSessions > 0
            ? round2((totalOverrides / totalEvaluatedSessions) * 100)
            : 0,
        overallMeanScoreDelta:
          totalEvaluatedSessions > 0
            ? round2(allSamples.reduce((sum, s) => sum + s.scoreDelta, 0) / totalEvaluatedSessions)
            : 0,
        overallCalibrationVarianceRatePct:
          allMultiReviewer.length > 0
            ? round2((allVariance.length / allMultiReviewer.length) * 100)
            : 0,
        overallFairnessParityDelta:
          zeroAiOverall !== null && aiAssistedOverall !== null
            ? round2(zeroAiOverall - aiAssistedOverall)
            : null,
        disclosureReceiptsCount: receipts.length,
        noIndependentEvaluationSessionsCount: nonIndependentSessions.length,
        nonIndependentSessions,
        recentPurgeLogs,
      },
      templates: templateMetrics,
    };
  }

  public exportOverrideAuditToHtml(report: OverrideAuditReport): string {
    const rowsHtml =
      report.templates.length > 0
        ? report.templates
            .map(
              (t) => `
        <tr>
          <td><strong>${escapeHtml(t.templateTitle)}</strong><br><span class="mono">${escapeHtml(t.templateId)}</span></td>
          <td>${t.evaluatedSessionsCount}</td>
          <td>${t.humanOverrideSessionsCount} (${t.humanOverrideRatePct.toFixed(1)}%)</td>
          <td>${t.meanScoreDelta >= 0 ? "+" : ""}${t.meanScoreDelta.toFixed(2)} pts</td>
          <td>${t.calibrationVarianceSessionsCount}/${t.multiReviewerSessionsCount} (${t.calibrationVarianceRatePct.toFixed(1)}%)</td>
          <td>${
            t.fairnessParityDelta !== null
              ? `${t.fairnessParityDelta >= 0 ? "+" : ""}${t.fairnessParityDelta.toFixed(2)} pts (Zero-AI: ${t.zeroAiCandidatesCount}, AI: ${t.aiAssistedCandidatesCount})`
              : `N/A (Zero-AI: ${t.zeroAiCandidatesCount}, AI: ${t.aiAssistedCandidatesCount})`
          }</td>
        </tr>`
            )
            .join("")
        : `<tr><td colspan="6" style="text-align:center;color:#64748b;">No independent human-evaluated sessions recorded yet${
          (report.summary.noIndependentEvaluationSessionsCount ?? 0) > 0
            ? ` (${report.summary.noIndependentEvaluationSessionsCount} session(s) excluded: no independent evaluation).`
            : "."
        }</td></tr>`;

    const nonIndepNoteHtml =
      (report.summary.noIndependentEvaluationSessionsCount ?? 0) > 0
        ? `<p class="meta"><strong>Excluded from Override Agreement:</strong> ${report.summary.noIndependentEvaluationSessionsCount} session(s) marked as <code>no independent evaluation</code> (all evaluations modified after viewing AI draft).</p>`
        : "";

    const purgeRowsHtml =
      report.summary.recentPurgeLogs.length > 0
        ? report.summary.recentPurgeLogs
            .map(
              (p) => `
        <tr>
          <td>${new Date(p.executedAt).toUTCString()}</td>
          <td>${escapeHtml(p.triggeredBy)}</td>
          <td>${p.retentionDays} days</td>
          <td>${p.purgedSessionsCount} session(s) erased</td>
        </tr>`
            )
            .join("")
        : `<tr><td colspan="4" style="text-align:center;color:#64748b;">No automated or manual purge sweeps recorded yet.</td></tr>`;

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Compliance &amp; Override Audit &bull; ${escapeHtml(report.organizationName)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin: 0; padding: 32px; background: #f8fafc; color: #0f172a; }
    .container { max-width: 980px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 32px; }
    h1 { margin: 0 0 6px 0; font-size: 22px; }
    h2 { font-size: 15px; margin: 24px 0 10px 0; text-transform: uppercase; letter-spacing: 0.4px; color: #334155; }
    .meta { font-size: 13px; color: #475569; margin-bottom: 20px; }
    .kpi-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 24px; }
    .kpi { border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px; background: #f8fafc; }
    .kpi-label { font-size: 11px; text-transform: uppercase; color: #64748b; font-weight: 700; }
    .kpi-val { font-size: 20px; font-weight: 800; color: #0f172a; margin-top: 4px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { border: 1px solid #e2e8f0; padding: 10px 12px; text-align: left; vertical-align: top; }
    th { background: #f1f5f9; color: #334155; font-weight: 700; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: #64748b; }
  </style>
</head>
<body>
  <div class="container">
    <h1>EU AI Act Article 50 &amp; GDPR Compliance Audit Report</h1>
    <div class="meta">
      Organization: <strong>${escapeHtml(report.organizationName)}</strong> (${escapeHtml(report.organizationId)}) &bull;
      Data Retention Window: <strong>${report.dataRetentionDays} days</strong> &bull;
      Generated: ${new Date(report.generatedAt).toUTCString()}
    </div>
    <div class="kpi-grid">
      <div class="kpi"><div class="kpi-label">Evaluated Sessions</div><div class="kpi-val">${report.summary.totalEvaluatedSessions}</div></div>
      <div class="kpi"><div class="kpi-label">Human Override Rate</div><div class="kpi-val">${report.summary.overallOverrideRatePct.toFixed(1)}%</div></div>
      <div class="kpi"><div class="kpi-label">Mean Human-AI Delta</div><div class="kpi-val">${report.summary.overallMeanScoreDelta >= 0 ? "+" : ""}${report.summary.overallMeanScoreDelta.toFixed(2)}</div></div>
      <div class="kpi"><div class="kpi-label">Disclosure Receipts</div><div class="kpi-val">${report.summary.disclosureReceiptsCount}</div></div>
    </div>
    <h2>Per-Template Override, Calibration Variance &amp; Zero-AI Fairness Parity</h2>
    <table>
      <thead>
        <tr>
          <th>Template</th>
          <th>Evaluated</th>
          <th>Human Override Rate</th>
          <th>Mean Score Delta (Human - AI)</th>
          <th>Multi-Reviewer Variance</th>
          <th>Zero-AI Fairness Parity</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
    ${nonIndepNoteHtml}
    <h2>Recent Automated Data Retention Purge Audit Log</h2>
    <table>
      <thead>
        <tr>
          <th>Executed At (UTC)</th>
          <th>Trigger</th>
          <th>Retention Policy</th>
          <th>Result</th>
        </tr>
      </thead>
      <tbody>${purgeRowsHtml}</tbody>
    </table>
  </div>
</body>
</html>`;
  }
}
