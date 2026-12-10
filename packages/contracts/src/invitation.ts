import { z } from "zod";
import { ChallengeDifficultySchema } from "./template.js";
import { ToolPolicySchema } from "./assessment.js";
import { AssessmentTaskSchema, TaskAIPolicyModeSchema } from "./task.js";
import {
  AccommodationMultiplierSchema,
  DisclosedAiSectionModeSchema,
  DisclosureReceiptSchema,
} from "./compliance.js";

export const InvitationStatusSchema = z.enum([
  "pending",
  "accepted",
  "started",
  "completed",
  "expired",
  "revoked",
]);
export type InvitationStatus = z.infer<typeof InvitationStatusSchema>;

export const CandidateInvitationSchema = z.object({
  id: z.string(),
  organizationId: z.string(),
  templateId: z.string(),
  versionId: z.string().optional(),
  candidateEmail: z.string().email(),
  candidateName: z.string().min(2).max(100),
  invitationToken: z.string().min(32),
  status: InvitationStatusSchema.default("pending"),
  accommodationMultiplier: AccommodationMultiplierSchema.default(1),
  accommodationNote: z.string().max(500).optional(),
  expiresAt: z.coerce.date(),
  invitedByMemberId: z.string().optional(),
  sessionId: z.string().optional(),
  createdAt: z.coerce.date().default(() => new Date()),
  acceptedAt: z.coerce.date().optional(),
  startedAt: z.coerce.date().optional(),
});
export type CandidateInvitation = z.infer<typeof CandidateInvitationSchema>;

export const CreateInvitationRequestSchema = z.object({
  organizationId: z.string(),
  templateId: z.string(),
  versionId: z.string().optional(),
  candidateEmail: z.string().email(),
  candidateName: z.string().min(2).max(100),
  expiresInDays: z.number().int().min(1).max(30).default(7),
  accommodationMultiplier: AccommodationMultiplierSchema.optional(),
  accommodationNote: z.string().max(500).optional(),
});
export type CreateInvitationRequest = z.infer<typeof CreateInvitationRequestSchema>;

export const VerifyInvitationResponseSchema = z.object({
  invitation: CandidateInvitationSchema,
  templateTitle: z.string(),
  templateDescription: z.string(),
  targetRole: z.string(),
  difficulty: ChallengeDifficultySchema,
  durationMinutes: z.number(),
  attemptDurationMinutes: z.number().optional(),
  submissionDeadlineDays: z.number().optional(),
  tasks: z.array(AssessmentTaskSchema).default([]),
  toolPolicy: ToolPolicySchema,
  organizationName: z.string(),
  disclosedAiMode: TaskAIPolicyModeSchema.optional(),
  disclosedAiModes: z.array(DisclosedAiSectionModeSchema).optional(),
  policyVersionId: z.string().optional(),
  employerHumanReviewNotice: z.string().optional(),
});
export type VerifyInvitationResponse = z.infer<typeof VerifyInvitationResponseSchema>;

export const AcceptInvitationRequestSchema = z.object({
  agreedToIntegrityPolicy: z.literal(true, {
    errorMap: () => ({ message: "Candidate must agree to the academic integrity and AI collaboration policy" }),
  }),
});
export type AcceptInvitationRequest = z.infer<typeof AcceptInvitationRequestSchema>;

export const AcceptInvitationResponseSchema = z.object({
  invitation: CandidateInvitationSchema,
  sessionId: z.string(),
  candidateToken: z.string(),
  templateId: z.string(),
  starterCode: z.string(),
  verificationTestCode: z.string(),
  tasks: z.array(AssessmentTaskSchema).default([]),
  toolPolicy: ToolPolicySchema,
  durationMinutes: z.number(),
  attemptDurationMinutes: z.number().optional(),
  submissionDeadlineDays: z.number().optional(),
  expiresAt: z.string().optional(),
  startedAt: z.string().optional(),
  remainingSeconds: z.number().optional(),
  status: z.string().optional(),
  isSubmitted: z.boolean().optional(),
  disclosureReceipt: DisclosureReceiptSchema.optional(),
});
export type AcceptInvitationResponse = z.infer<typeof AcceptInvitationResponseSchema>;

