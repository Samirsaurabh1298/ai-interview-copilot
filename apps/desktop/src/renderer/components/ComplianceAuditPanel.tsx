import React from "react";
import {
  Download,
  FileText,
  RefreshCw,
  Scale,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import type {
  DataRetentionDays,
  Organization,
  OverrideAuditReport,
} from "@ai-copilot/contracts";

interface ComplianceAuditPanelProps {
  organization: Organization | null;
  auditReport: OverrideAuditReport | null;
  isLoading: boolean;
  isUpdatingRetention: boolean;
  isRunningSweep: boolean;
  error: string | null;
  onRefresh: () => void;
  onUpdateRetention: (days: DataRetentionDays) => void;
  onTriggerRetentionSweep: () => void;
  onExportJson: () => void;
  onExportHtml: () => void;
}

const RETENTION_OPTIONS: DataRetentionDays[] = [30, 90, 180, 365];

export const ComplianceAuditPanel: React.FC<ComplianceAuditPanelProps> = ({
  organization,
  auditReport,
  isLoading,
  isUpdatingRetention,
  isRunningSweep,
  error,
  onRefresh,
  onUpdateRetention,
  onTriggerRetentionSweep,
  onExportJson,
  onExportHtml,
}) => {
  const activeRetention =
    auditReport?.dataRetentionDays ?? organization?.dataRetentionDays ?? 90;

  return (
    <div className="flex-1 p-6 overflow-y-auto space-y-6" data-testid="compliance-audit-panel">
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Header & 1-Click Exports */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Scale className="w-5 h-5 text-emerald-700 dark:text-emerald-400" />
              <span>Compliance &amp; Audit (EU AI Act Art. 50 / GDPR / Override Telemetry)</span>
            </h3>
            <p className="text-xs text-slate-600 dark:text-gray-300 mt-1">
              Inspect human-vs-AI advisory overrides, multi-reviewer calibration variance, zero-AI candidate fairness parity, and automated data retention sweeps.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onRefresh}
              disabled={isLoading || !organization}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-slate-800 dark:text-gray-100 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-gray-800 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? "animate-spin" : ""}`} />
              <span>Refresh Audit</span>
            </button>
            <button
              type="button"
              onClick={onExportJson}
              disabled={!auditReport}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-slate-800 dark:text-gray-100 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-gray-800 disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              <span>Export JSON Audit</span>
            </button>
            <button
              type="button"
              onClick={onExportHtml}
              disabled={!auditReport}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-indigo-700 hover:bg-indigo-600 text-white text-xs font-bold shadow-xs disabled:opacity-50"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Export HTML Audit</span>
            </button>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="p-3 rounded-xl border border-rose-300 bg-rose-50 dark:bg-rose-950/30 dark:border-rose-800 text-rose-800 dark:text-rose-200 text-xs font-medium"
          >
            {error}
          </div>
        )}

        {/* Automated Tenant Data Retention Policy Bar */}
        <div className="rounded-2xl border border-slate-200 dark:border-gray-800 bg-white dark:bg-[#0d131f] p-4 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-bold text-slate-900 dark:text-white">
              <ShieldCheck className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
              <span>GDPR / DPDP Automated Data Retention Policy</span>
            </div>
            <p className="text-xs text-slate-600 dark:text-gray-300">
              Completed and expired sessions older than the retention window are permanently cascade-erased while anonymized purge counts remain logged.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <label htmlFor="retention-window-select" className="text-xs font-semibold text-slate-700 dark:text-gray-200">
              Retention Window:
            </label>
            <select
              id="retention-window-select"
              aria-label="Organization Data Retention Days"
              value={activeRetention}
              disabled={isUpdatingRetention || !organization}
              onChange={(e) => onUpdateRetention(Number(e.target.value) as DataRetentionDays)}
              className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-xs font-semibold text-slate-900 dark:text-white"
            >
              {RETENTION_OPTIONS.map((days) => (
                <option key={days} value={days}>
                  {days} days
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={onTriggerRetentionSweep}
              disabled={isRunningSweep || !organization}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 text-rose-800 dark:text-rose-200 text-xs font-bold hover:bg-rose-100 disabled:opacity-50"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{isRunningSweep ? "Sweeping..." : "Run Retention Purge"}</span>
            </button>
          </div>
        </div>

        {/* Summary KPI Strip */}
        {auditReport ? (
          <>
            <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
              <div className="p-4 rounded-xl border border-slate-200 dark:border-gray-800 bg-white dark:bg-[#0d131f]">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-gray-400 block">
                  Evaluated Sessions
                </span>
                <span className="text-2xl font-black text-slate-900 dark:text-white font-mono mt-1 block">
                  {auditReport.summary.totalEvaluatedSessions}
                </span>
              </div>

              <div className="p-4 rounded-xl border border-slate-200 dark:border-gray-800 bg-white dark:bg-[#0d131f]">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-gray-400 block">
                  Human Override Rate
                </span>
                <span className="text-2xl font-black text-indigo-700 dark:text-indigo-400 font-mono mt-1 block">
                  {auditReport.summary.overallOverrideRatePct.toFixed(1)}%
                </span>
              </div>

              <div className="p-4 rounded-xl border border-slate-200 dark:border-gray-800 bg-white dark:bg-[#0d131f]">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-gray-400 block">
                  Mean Human-AI Delta
                </span>
                <span className="text-2xl font-black text-slate-900 dark:text-white font-mono mt-1 block">
                  {auditReport.summary.overallMeanScoreDelta >= 0 ? "+" : ""}
                  {auditReport.summary.overallMeanScoreDelta.toFixed(2)}
                </span>
              </div>

              <div className="p-4 rounded-xl border border-slate-200 dark:border-gray-800 bg-white dark:bg-[#0d131f]">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-gray-400 block">
                  Calibration Variance
                </span>
                <span className="text-2xl font-black text-amber-700 dark:text-amber-400 font-mono mt-1 block">
                  {auditReport.summary.overallCalibrationVarianceRatePct.toFixed(1)}%
                </span>
              </div>

              <div className="p-4 rounded-xl border border-slate-200 dark:border-gray-800 bg-white dark:bg-[#0d131f]">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-gray-400 block">
                  Disclosure Receipts
                </span>
                <span className="text-2xl font-black text-emerald-700 dark:text-emerald-400 font-mono mt-1 block">
                  {auditReport.summary.disclosureReceiptsCount}
                </span>
              </div>
            </div>

            {/* Per-Template Override & Zero-AI Fairness Parity Table */}
            <div className="rounded-2xl border border-slate-200 dark:border-gray-800 bg-white dark:bg-[#0d131f] overflow-hidden shadow-xs">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-gray-800 flex items-center justify-between">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-gray-200">
                  Per-Assessment Override &amp; Zero-AI Fairness Parity ({auditReport.templates.length})
                </h4>
                {auditReport.summary.overallFairnessParityDelta !== null && (
                  <span className="text-xs font-mono font-semibold text-slate-700 dark:text-gray-300">
                    Overall Zero-AI Parity Delta:{" "}
                    {auditReport.summary.overallFairnessParityDelta >= 0 ? "+" : ""}
                    {auditReport.summary.overallFairnessParityDelta.toFixed(2)} pts
                  </span>
                )}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-gray-900/60 border-b border-slate-200 dark:border-gray-800 text-slate-700 dark:text-gray-300">
                      <th className="py-2.5 px-4 font-bold">Template</th>
                      <th className="py-2.5 px-4 font-bold">Evaluated</th>
                      <th className="py-2.5 px-4 font-bold">Human Override Rate</th>
                      <th className="py-2.5 px-4 font-bold">Mean Delta (Human - AI)</th>
                      <th className="py-2.5 px-4 font-bold">Calibration Variance</th>
                      <th className="py-2.5 px-4 font-bold">Zero-AI Fairness Parity</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-gray-800">
                    {auditReport.templates.length === 0 ? (
                      <tr>
                        <td
                          colSpan={6}
                          className="py-8 text-center text-slate-600 dark:text-gray-400"
                        >
                          No evaluated assessment sessions recorded yet for this organization.
                        </td>
                      </tr>
                    ) : (
                      auditReport.templates.map((t) => (
                        <tr key={t.templateId} className="hover:bg-slate-50/70 dark:hover:bg-gray-900/30">
                          <td className="py-3 px-4">
                            <div className="font-bold text-slate-900 dark:text-white">
                              {t.templateTitle}
                            </div>
                            <div className="font-mono text-[11px] text-slate-500 dark:text-gray-400">
                              {t.templateId}
                            </div>
                          </td>
                          <td className="py-3 px-4 font-mono font-semibold text-slate-800 dark:text-gray-200">
                            {t.evaluatedSessionsCount}
                          </td>
                          <td className="py-3 px-4 font-mono text-slate-800 dark:text-gray-200">
                            {t.humanOverrideSessionsCount} / {t.evaluatedSessionsCount} (
                            {t.humanOverrideRatePct.toFixed(1)}%)
                          </td>
                          <td className="py-3 px-4 font-mono text-slate-800 dark:text-gray-200">
                            {t.meanScoreDelta >= 0 ? "+" : ""}
                            {t.meanScoreDelta.toFixed(2)} pts
                          </td>
                          <td className="py-3 px-4 font-mono text-slate-800 dark:text-gray-200">
                            {t.multiReviewerSessionsCount > 0
                              ? `${t.calibrationVarianceSessionsCount}/${t.multiReviewerSessionsCount} (${t.calibrationVarianceRatePct.toFixed(1)}%)`
                              : "Single reviewer only"}
                          </td>
                          <td className="py-3 px-4 font-mono text-slate-800 dark:text-gray-200">
                            {t.fairnessParityDelta !== null
                              ? `${t.fairnessParityDelta >= 0 ? "+" : ""}${t.fairnessParityDelta.toFixed(2)} pts (Zero-AI: ${t.zeroAiCandidatesCount}, AI: ${t.aiAssistedCandidatesCount})`
                              : `Zero-AI: ${t.zeroAiCandidatesCount}, AI: ${t.aiAssistedCandidatesCount}`}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Retention Purge Audit Logs */}
            <div className="rounded-2xl border border-slate-200 dark:border-gray-800 bg-white dark:bg-[#0d131f] overflow-hidden shadow-xs">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-gray-800">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-gray-200">
                  Automated Data Retention Purge History ({auditReport.summary.recentPurgeLogs.length})
                </h4>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-gray-900/60 border-b border-slate-200 dark:border-gray-800 text-slate-700 dark:text-gray-300">
                      <th className="py-2.5 px-4 font-bold">Executed At</th>
                      <th className="py-2.5 px-4 font-bold">Trigger</th>
                      <th className="py-2.5 px-4 font-bold">Policy Window</th>
                      <th className="py-2.5 px-4 font-bold">Sessions Purged</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-gray-800">
                    {auditReport.summary.recentPurgeLogs.length === 0 ? (
                      <tr>
                        <td
                          colSpan={4}
                          className="py-6 text-center text-slate-600 dark:text-gray-400"
                        >
                          No retention purge sweeps executed yet.
                        </td>
                      </tr>
                    ) : (
                      auditReport.summary.recentPurgeLogs.map((log) => (
                        <tr key={log.id}>
                          <td className="py-2.5 px-4 font-mono text-slate-800 dark:text-gray-200">
                            {new Date(log.executedAt).toLocaleString()}
                          </td>
                          <td className="py-2.5 px-4 font-mono text-slate-700 dark:text-gray-300">
                            {log.triggeredBy}
                          </td>
                          <td className="py-2.5 px-4 font-mono text-slate-700 dark:text-gray-300">
                            {log.retentionDays} days
                          </td>
                          <td className="py-2.5 px-4 font-mono font-bold text-slate-900 dark:text-white">
                            {log.purgedSessionsCount}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        ) : (
          <div className="p-10 rounded-2xl border border-slate-200 dark:border-gray-800 bg-white dark:bg-[#0d131f] text-center text-xs text-slate-600 dark:text-gray-300">
            {isLoading ? "Loading compliance and override audit telemetry..." : "Select Refresh Audit to load compliance telemetry."}
          </div>
        )}
      </div>
    </div>
  );
};
