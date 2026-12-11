import { z } from "zod";
import { TaskAIPolicyModeSchema } from "./task.js";

// ==============================================================================
// Retention & Accommodation Enums (LOOP 14.0.1 Compliance)
// ==============================================================================

export const DataRetentionDaysSchema = z.union([
  z.literal(30),
  z.literal(90),
  z.literal(180),
  z.literal(365),
]);
export type DataRetentionDays = z.infer<typeof DataRetentionDaysSchema>;

export const AccommodationMultiplierSchema = z.union([
  z.literal(1),
  z.literal(1.25),
  z.literal(1.5),
  z.literal(2),
]);
export type AccommodationMultiplier = z.infer<typeof AccommodationMultiplierSchema>;

export const UpdateRetentionPolicyRequestSchema = z.object({
  dataRetentionDays: DataRetentionDaysSchema,
});
export type UpdateRetentionPolicyRequest = z.infer<typeof UpdateRetentionPolicyRequestSchema>;

// ==============================================================================
// Cryptographic AI Disclosure Receipt (EU AI Act Art. 50)
// ==============================================================================

export const DisclosedAiSectionModeSchema = z.object({
  taskId: z.string(),
  title: z.string(),
  mode: TaskAIPolicyModeSchema,
  candidateDisclosure: z.string(),
});
export type DisclosedAiSectionMode = z.infer<typeof DisclosedAiSectionModeSchema>;

export const DisclosureReceiptSchema = z.object({
  id: z.string(),
  organizationId: z.string(),
  invitationId: z.string(),
  sessionId: z.string().optional(),
  candidateEmail: z.string().email(),
  candidateName: z.string(),
  policyVersionId: z.string(),
  disclosedAiMode: TaskAIPolicyModeSchema,
  disclosedAiModes: z.array(DisclosedAiSectionModeSchema).optional(),
  employerHumanReviewNotice: z.string(),
  employerNoticeHash: z.string(),
  receiptSignature: z.string(),
  consentedAt: z.coerce.date(),
  createdAt: z.coerce.date(),
});
export type DisclosureReceipt = z.infer<typeof DisclosureReceiptSchema>;

// ==============================================================================
// Automated Data Retention & Purge Audit Log (GDPR / DPDP)
// ==============================================================================

export const RetentionPurgeLogSchema = z.object({
  id: z.string(),
  organizationId: z.string(),
  retentionDays: z.number().int(),
  purgedSessionsCount: z.number().int().nonnegative(),
  cutoffTimestamp: z.coerce.date(),
  triggeredBy: z.enum(["scheduled_sweeper", "manual_admin"]),
  executedAt: z.coerce.date(),
});
export type RetentionPurgeLog = z.infer<typeof RetentionPurgeLogSchema>;

// ==============================================================================
// Human-vs-AI Override & Calibration Audit Report
// ==============================================================================

export const TemplateOverrideAuditMetricsSchema = z.object({
  templateId: z.string(),
  templateTitle: z.string(),
  evaluatedSessionsCount: z.number().int().nonnegative(),
  humanOverrideSessionsCount: z.number().int().nonnegative(),
  humanOverrideRatePct: z.number().min(0).max(100),
  meanScoreDelta: z.number(),
  meanAbsoluteScoreDelta: z.number().min(0),
  multiReviewerSessionsCount: z.number().int().nonnegative(),
  calibrationVarianceSessionsCount: z.number().int().nonnegative(),
  calibrationVarianceRatePct: z.number().min(0).max(100),
  zeroAiCandidatesCount: z.number().int().nonnegative(),
  zeroAiMeanScore: z.number().nullable(),
  aiAssistedCandidatesCount: z.number().int().nonnegative(),
  aiAssistedMeanScore: z.number().nullable(),
  fairnessParityDelta: z.number().nullable(),
  noIndependentEvaluationCount: z.number().int().nonnegative().optional(),
});
export type TemplateOverrideAuditMetrics = z.infer<typeof TemplateOverrideAuditMetricsSchema>;

export const OverrideAuditReportSchema = z.object({
  organizationId: z.string(),
  organizationName: z.string(),
  dataRetentionDays: DataRetentionDaysSchema,
  generatedAt: z.coerce.date(),
  summary: z.object({
    totalTemplatesAnalyzed: z.number().int().nonnegative(),
    totalEvaluatedSessions: z.number().int().nonnegative(),
    overallOverrideRatePct: z.number().min(0).max(100),
    overallMeanScoreDelta: z.number(),
    overallCalibrationVarianceRatePct: z.number().min(0).max(100),
    overallFairnessParityDelta: z.number().nullable(),
    disclosureReceiptsCount: z.number().int().nonnegative(),
    noIndependentEvaluationSessionsCount: z.number().int().nonnegative().optional(),
    nonIndependentSessions: z
      .array(
        z.object({
          sessionId: z.string(),
          templateId: z.string(),
          status: z.literal("no independent evaluation"),
        })
      )
      .optional(),
    recentPurgeLogs: z.array(RetentionPurgeLogSchema),
  }),
  templates: z.array(TemplateOverrideAuditMetricsSchema),
});
export type OverrideAuditReport = z.infer<typeof OverrideAuditReportSchema>;
