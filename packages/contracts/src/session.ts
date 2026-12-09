import { z } from "zod";
import { ToolPolicySchema } from "./assessment.js";
import { SingleTestResultSchema } from "./validation.js";
import { AccommodationMultiplierSchema } from "./compliance.js";
import {
  SessionState,
  AssessmentSessionStateSchema,
  normalizeSessionState,
  type AssessmentSessionState,
} from "./session-fsm.js";

export {
  SessionState,
  AssessmentSessionStateSchema,
  normalizeSessionState,
  type AssessmentSessionState,
};

export const AssessmentSessionStatusSchema = z.preprocess((val) => {
  if (typeof val === "string") {
    try {
      return normalizeSessionState(val);
    } catch {
      return val;
    }
  }
  return val;
}, AssessmentSessionStateSchema);

export type AssessmentSessionStatus = AssessmentSessionState;

export const WorkspaceSnapshotSchema = z.object({
  currentCode: z.string(),
  files: z.record(z.string(), z.string()).optional(),
  activeTaskId: z.string().optional(),
  lastSavedAt: z.coerce.date().default(() => new Date()),
  lastTestPassedCount: z.number().int().optional(),
  lastTestTotalCount: z.number().int().optional(),
  revision: z.number().int().default(0),
  clientMutationId: z.string().optional(),
  recentMutations: z
    .record(
      z.object({
        code: z.string(),
        revision: z.number().int(),
        lastSavedAt: z.coerce.date(),
      })
    )
    .optional(),
});
export type WorkspaceSnapshot = z.infer<typeof WorkspaceSnapshotSchema>;

export const AssessmentSessionSchema = z.object({
  id: z.string(),
  organizationId: z.string(),
  templateId: z.string(),
  versionId: z.string().optional(),
  invitationId: z.string().optional(),
  candidateEmail: z.string().email(),
  candidateName: z.string().min(2).max(100),
  status: AssessmentSessionStatusSchema.default(SessionState.CREATED),
  stateVersion: z.number().int().default(1),
  finalizingAt: z.coerce.date().optional(),
  finalizingBy: z.string().optional(),
  lastPersistedRevision: z.number().int().default(0),
  startedAt: z.coerce.date(),
  expiresAt: z.coerce.date(),
  submittedAt: z.coerce.date().optional(),
  pausedAt: z.coerce.date().optional(),
  totalPausedMs: z.number().int().default(0),
  pauseReason: z.string().optional(),
  durationMinutes: z.number().int().min(15).max(720).default(60),
  gracePeriodSeconds: z.number().int().min(0).max(300).default(60),
  accommodationMultiplier: AccommodationMultiplierSchema.optional(),
  accommodationApplied: z.boolean().optional(),
  disclosureReceiptId: z.string().optional(),
  allocatedAiBudgetUsd: z.number().min(0.05).max(5.0).default(0.25),
  consumedAiBudgetUsd: z.number().min(0).default(0),
  toolPolicy: ToolPolicySchema,
  workspaceSnapshot: WorkspaceSnapshotSchema,
  terminationReason: z.string().optional(),
  createdAt: z.coerce.date().default(() => new Date()),
  updatedAt: z.coerce.date().default(() => new Date()),
});
export type AssessmentSession = z.infer<typeof AssessmentSessionSchema>;

export const CreateSessionRequestSchema = z.object({
  organizationId: z.string(),
  templateId: z.string(),
  candidateEmail: z.string().email(),
  candidateName: z.string().min(2).max(100),
  invitationId: z.string().optional(),
  versionId: z.string().optional(),
  durationMinutes: z.number().int().min(15).max(720).optional(),
  accommodationMultiplier: AccommodationMultiplierSchema.optional(),
  disclosureReceiptId: z.string().optional(),
  customAiBudgetUsd: z.number().min(0.05).max(5.0).optional(),
});
export type CreateSessionRequest = z.infer<typeof CreateSessionRequestSchema>;

export const SessionHeartbeatResponseSchema = z.object({
  sessionId: z.string(),
  status: AssessmentSessionStatusSchema,
  stateVersion: z.number().int().optional(),
  remainingSeconds: z.number().int(),
  isExpired: z.boolean(),
  inGracePeriod: z.boolean(),
  isPaused: z.boolean().default(false),
  pauseReason: z.string().optional(),
  consumedBudgetUsd: z.number(),
  remainingBudgetUsd: z.number(),
  budgetWarning: z.boolean(),
  serverTimestamp: z.string().optional(),
});
export type SessionHeartbeatResponse = z.infer<typeof SessionHeartbeatResponseSchema>;

export const UpdateWorkspaceRequestSchema = z.object({
  code: z.string(),
  testResults: z.array(SingleTestResultSchema).optional(),
  clientRevision: z.number().int().nonnegative().optional(),
  baseRevision: z.number().int().nonnegative(),
  clientMutationId: z.string().min(1),
});
export type UpdateWorkspaceRequest = z.infer<typeof UpdateWorkspaceRequestSchema>;

export const SubmitSessionRequestSchema = z.object({
  finalCode: z.string(),
  explanation: z.string().min(1, "Candidate explanation of solution is required"),
  testResults: z.array(SingleTestResultSchema).optional(),
});
export type SubmitSessionRequest = z.infer<typeof SubmitSessionRequestSchema>;

export const PauseSessionRequestSchema = z.object({
  reason: z.string().max(250).optional(),
});
export type PauseSessionRequest = z.infer<typeof PauseSessionRequestSchema>;

export const ResumeSessionRequestSchema = z.object({
  notes: z.string().max(250).optional(),
});
export type ResumeSessionRequest = z.infer<typeof ResumeSessionRequestSchema>;
