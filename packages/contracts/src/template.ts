import { z } from "zod";
import { ToolPolicySchema } from "./assessment.js";
import { AssessmentTaskSchema } from "./task.js";

export const ChallengeDifficultySchema = z.enum(["junior", "mid", "senior", "staff"]);
export type ChallengeDifficulty = z.infer<typeof ChallengeDifficultySchema>;

export const TemplateStatusSchema = z.enum(["draft", "published", "archived"]);
export type TemplateStatus = z.infer<typeof TemplateStatusSchema>;

export const RubricLevelAnchorMapSchema = z.object({
  "1": z.string(),
  "2": z.string(),
  "3": z.string(),
  "4": z.string(),
});
export type RubricLevelAnchorMap = z.infer<typeof RubricLevelAnchorMapSchema>;

export const AssessmentTemplateSchema = z.object({
  id: z.string(),
  organizationId: z.string(),
  title: z.string().min(3).max(120),
  slug: z.string().min(2).max(60).regex(/^[a-z0-9-]+$/),
  description: z.string().min(10),
  targetRole: z.string().min(2).max(80),
  difficulty: ChallengeDifficultySchema.default("mid"),
  language: z.enum(["typescript", "javascript", "python", "go"]).default("typescript"),
  durationMinutes: z.number().int().min(15).max(240).default(60),
  attemptDurationMinutes: z.number().int().min(15).max(360).default(90),
  submissionDeadlineDays: z.number().int().min(1).max(30).default(7),
  defaultAiBudgetUsd: z.number().min(0.05).max(5.0).default(0.25),
  starterCode: z.string().default("// Default starter boilerplate"),
  solutionCode: z.string().optional(),
  verificationTestCode: z.string().default("// Verification test suite"),
  tasks: z.array(AssessmentTaskSchema).default([]),
  toolPolicy: ToolPolicySchema.default({
    allowedProvider: "openai",
    allowedModel: "gpt-4o-mini",
    maxBudgetUsd: 0.25,
    warningThresholdPercent: 80,
    timeLimitSeconds: 3600,
    allowInternetSearch: false,
    allowDocumentation: true,
  }),
  rubricDimensionWeights: z
    .record(z.string(), z.number().min(1).max(30))
    .default({
      "code-comprehension": 15,
      "problem-framing": 10,
      "ai-collaboration": 15,
      "critical-evaluation": 15,
      "debugging-implementation": 20,
      "testing-verification": 15,
      "explanation-judgment": 10,
    }),
  rubricAnchors: z.record(z.string(), RubricLevelAnchorMapSchema).optional(),
  status: TemplateStatusSchema.default("draft"),
  createdByMemberId: z.string().optional(),
  createdAt: z.coerce.date().default(() => new Date()),
  updatedAt: z.coerce.date().default(() => new Date()),
});
export type AssessmentTemplate = z.infer<typeof AssessmentTemplateSchema>;

export const CreateTemplateRequestSchema = z.object({
  organizationId: z.string(),
  title: z.string().min(3).max(120),
  slug: z
    .string()
    .min(2)
    .max(60)
    .regex(/^[a-z0-9-]+$/)
    .optional(),
  description: z.string().min(10),
  targetRole: z.string().min(2).max(80),
  difficulty: ChallengeDifficultySchema.optional().default("mid"),
  language: z.enum(["typescript", "javascript", "python", "go"]).optional().default("typescript"),
  durationMinutes: z.number().int().min(15).max(240).optional().default(60),
  attemptDurationMinutes: z.number().int().min(15).max(360).optional().default(90),
  submissionDeadlineDays: z.number().int().min(1).max(30).optional().default(7),
  defaultAiBudgetUsd: z.number().min(0.05).max(5.0).optional().default(0.25),
  starterCode: z.string().optional().default("// Default starter boilerplate"),
  solutionCode: z.string().optional(),
  verificationTestCode: z.string().optional().default("// Verification test suite"),
  tasks: z.array(AssessmentTaskSchema).optional().default([]),
  toolPolicy: ToolPolicySchema.optional(),
  rubricDimensionWeights: z.record(z.string(), z.number().min(1).max(30)).optional(),
  rubricAnchors: z.record(z.string(), RubricLevelAnchorMapSchema).optional(),
});
export type CreateTemplateRequest = z.input<typeof CreateTemplateRequestSchema>;
export type CreateTemplateOutput = z.infer<typeof CreateTemplateRequestSchema>;

export const UpdateTemplateRequestSchema = z.object({
  title: z.string().min(3).max(120).optional(),
  description: z.string().min(10).optional(),
  targetRole: z.string().min(2).max(80).optional(),
  difficulty: ChallengeDifficultySchema.optional(),
  language: z.enum(["typescript", "javascript", "python", "go"]).optional(),
  durationMinutes: z.number().int().min(15).max(240).optional(),
  attemptDurationMinutes: z.number().int().min(15).max(360).optional(),
  submissionDeadlineDays: z.number().int().min(1).max(30).optional(),
  defaultAiBudgetUsd: z.number().min(0.05).max(5.0).optional(),
  starterCode: z.string().optional(),
  solutionCode: z.string().optional(),
  verificationTestCode: z.string().optional(),
  tasks: z.array(AssessmentTaskSchema).optional(),
  toolPolicy: ToolPolicySchema.optional(),
  rubricDimensionWeights: z.record(z.string(), z.number().min(1).max(30)).optional(),
  status: TemplateStatusSchema.optional(),
});
export type UpdateTemplateRequest = z.input<typeof UpdateTemplateRequestSchema>;
export type UpdateTemplateOutput = z.infer<typeof UpdateTemplateRequestSchema>;

