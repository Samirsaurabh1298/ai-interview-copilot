import { z } from "zod";
import { SessionEventTypeSchema } from "./events.js";
import { TaskAIPolicyModeSchema } from "./task.js";

export const ReplayHighlightLevelSchema = z.enum(["normal", "key_moment", "flag"]);
export type ReplayHighlightLevel = z.infer<typeof ReplayHighlightLevelSchema>;

export const ReplayInflectionKindSchema = z.enum([
  "ai_patch_accepted",
  "ai_patch_rejected",
  "first_tests_passed",
  "unattributed_paste",
  "session_paused",
  "session_resumed",
]);
export type ReplayInflectionKind = z.infer<typeof ReplayInflectionKindSchema>;

export const ReplayAIInteractionSchema = z.object({
  prompt: z.string().optional(),
  responseSummary: z.string().optional(),
  patchDecision: z.enum(["accepted", "rejected"]).optional(),
  targetFile: z.string().optional(),
  patchCode: z.string().optional(),
  policyMode: TaskAIPolicyModeSchema.optional(),
});
export type ReplayAIInteraction = z.infer<typeof ReplayAIInteractionSchema>;

export const ReplayTestResultSchema = z.object({
  status: z.enum(["passed", "failed", "error"]),
  passedCount: z.number().int().nonnegative(),
  totalCount: z.number().int().nonnegative(),
  durationMs: z.number().nonnegative().optional(),
});
export type ReplayTestResult = z.infer<typeof ReplayTestResultSchema>;

export const ReplayKeyframeSchema = z.object({
  sequenceNumber: z.number().int().min(1),
  timestamp: z.coerce.date(),
  offsetSeconds: z.number().nonnegative(),
  eventType: SessionEventTypeSchema,
  summary: z.string(),
  highlightLevel: ReplayHighlightLevelSchema,
  codeFiles: z.record(z.string(), z.string()),
  changedFiles: z.array(z.string()).default([]),
  aiInteraction: ReplayAIInteractionSchema.optional(),
  testResult: ReplayTestResultSchema.optional(),
});
export type ReplayKeyframe = z.infer<typeof ReplayKeyframeSchema>;

export const ReplayInflectionPointSchema = z.object({
  id: z.string(),
  sequenceNumber: z.number().int().min(1),
  frameIndex: z.number().int().min(0),
  offsetSeconds: z.number().nonnegative(),
  timestamp: z.coerce.date(),
  kind: ReplayInflectionKindSchema,
  label: z.string(),
  description: z.string(),
  severity: z.enum(["positive", "neutral", "attention", "flag"]),
});
export type ReplayInflectionPoint = z.infer<typeof ReplayInflectionPointSchema>;

export const SessionReplayTimelineSchema = z.object({
  sessionId: z.string(),
  durationSeconds: z.number().nonnegative(),
  startedAt: z.coerce.date(),
  endedAt: z.coerce.date(),
  aiPolicyMode: TaskAIPolicyModeSchema,
  keyframes: z.array(ReplayKeyframeSchema),
  inflectionPoints: z.array(ReplayInflectionPointSchema),
});
export type SessionReplayTimeline = z.infer<typeof SessionReplayTimelineSchema>;
