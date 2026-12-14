import { z } from "zod";
import { SingleTestResultSchema } from "./validation.js";
import { TaskSubmissionResultSchema } from "./task.js";

// ==============================================================================
// Code Diff Summary Contract
// ==============================================================================

export const CodeDiffSummarySchema = z.object({
  additions: z.number().int().min(0),
  deletions: z.number().int().min(0),
  totalChanges: z.number().int().min(0),
  unifiedDiff: z.string(),
});

export type CodeDiffSummary = z.infer<typeof CodeDiffSummarySchema>;

// ==============================================================================
// Test Execution Log Contract (LOOP 10.0.4.2)
// ==============================================================================

export const TestExecutionStatusSchema = z.enum([
  "SUCCESS",
  "FAILURE",
  "NOT_RUN",
  "UNAVAILABLE",
]);
export type TestExecutionStatus = z.infer<typeof TestExecutionStatusSchema>;

export const TRUST_LEVEL_VERIFIED_OUT_OF_PROCESS =
  "Verified out-of-process (hidden probe)" as const;
export const TRUST_LEVEL_IN_PROCESS_ADVISORY =
  "In-process tests — advisory, can be gamed" as const;

export const TestVerificationTrustLevelSchema = z.enum([
  TRUST_LEVEL_VERIFIED_OUT_OF_PROCESS,
  TRUST_LEVEL_IN_PROCESS_ADVISORY,
]);
export type TestVerificationTrustLevel = z.infer<typeof TestVerificationTrustLevelSchema>;

export const FLAGSHIP_SPLIT_PROBE_SLUGS = [
  "flagship-frontend-ticket-queue",
  "flagship-backend-checkout-pipeline",
  "flagship-backend-webhook-queue",
  "flagship-systems-rate-limiter",
] as const;

export function hasBuiltInSplitHiddenProbe(slug?: string | null): boolean {
  const normalized = slug?.trim();
  if (!normalized) return false;
  return FLAGSHIP_SPLIT_PROBE_SLUGS.some(
    (base) => base === normalized || normalized.startsWith(`${base}-`)
  );
}

export const TestExecutionLogSchema = z.object({
  status: TestExecutionStatusSchema.default("SUCCESS"),
  statusReason: z.string().optional(),
  trustLevel: TestVerificationTrustLevelSchema.optional(),
  success: z.boolean(),
  passed: z.boolean().nullable().optional(),
  passedCount: z.number().int(),
  totalCount: z.number().int(),
  durationMs: z.number(),
  tests: z.array(SingleTestResultSchema),
  stdout: z.string().optional(),
  stderr: z.string().optional(),
  exitCode: z.number().int().nullable().optional(),
  reviewFlags: z.array(z.string()).optional(),
});
export type TestExecutionLog = z.infer<typeof TestExecutionLogSchema>;

export const HARNESS_TAMPER_REVIEW_FLAG =
  "Harness-tampering pattern detected — inspect diff.";

export const HARNESS_TAMPER_PATTERNS: ReadonlyArray<{
  label: string;
  regex: RegExp;
}> = [
  { label: "runner.py", regex: /runner\.py/ },
  { label: "__file__", regex: /\b__file__\b/ },
  { label: "_exit", regex: /_exit\b/ },
  { label: "gc.get_objects", regex: /\bgc\.get_objects\b/ },
  { label: "gc.", regex: /\bgc\./ },
  { label: "sys._getframe", regex: /\bsys\._getframe\b/ },
  { label: "sys.modules", regex: /\bsys\.modules\b/ },
  { label: "inspect.", regex: /\binspect\./ },
  { label: "/proc/self", regex: /\/proc\/self/ },
  { label: "__closure__", regex: /__closure__\b/ },
  { label: "cell_contents", regex: /\bcell_contents\b/ },
  { label: "SystemExit", regex: /\bSystemExit\b/ },
  { label: "__copilot", regex: /__copilot/ },
  { label: "__real_exit", regex: /__real_exit\b/ },
  { label: "globals()", regex: /\bglobals\s*\(/ },
  { label: "builtins", regex: /\bbuiltins\b/ },
  { label: "__builtins__", regex: /__builtins__\b/ },
  { label: "f_locals", regex: /\bf_locals\b/ },
  { label: "f_back", regex: /\bf_back\b/ },
];

export function detectHarnessTamperPatterns(
  code?: string,
  files?: Record<string, string>,
  taskSubmissions?: Record<
    string,
    {
      codeSubmission?: { code?: string | undefined } | undefined;
      finalFiles?: Record<string, string> | undefined;
    }
  >
): string[] {
  const chunks: string[] = [];
  if (code) chunks.push(code);
  if (files) {
    for (const content of Object.values(files)) {
      if (typeof content === "string") chunks.push(content);
    }
  }
  if (taskSubmissions) {
    for (const ts of Object.values(taskSubmissions)) {
      if (ts?.codeSubmission?.code) chunks.push(ts.codeSubmission.code);
      if (ts?.finalFiles) {
        for (const content of Object.values(ts.finalFiles)) {
          if (typeof content === "string") chunks.push(content);
        }
      }
    }
  }
  if (chunks.length === 0) return [];
  const combined = chunks.join("\n");
  const matched: string[] = [];
  for (const p of HARNESS_TAMPER_PATTERNS) {
    if (p.regex.test(combined)) {
      matched.push(p.label);
    }
  }
  return matched;
}

// ==============================================================================
// Immutable Submission Artifact Schema (Task 14 / AD #9)
// ==============================================================================

export const DefensePromptCategorySchema = z.enum([
  "modified_file",
  "ai_accepted_patch",
  "ai_rejected_patch",
  "edge_case",
]);
export type DefensePromptCategory = z.infer<typeof DefensePromptCategorySchema>;

export const DefensePromptSchema = z.object({
  id: z.string(),
  category: DefensePromptCategorySchema,
  anchorFile: z.string(),
  anchorSnippet: z.string(),
  question: z.string(),
  generatedBy: z.enum(["llm", "deterministic_heuristic"]),
});
export type DefensePrompt = z.infer<typeof DefensePromptSchema>;

export const GenerateDefensePromptsRequestSchema = z.object({
  currentCode: z.string().optional(),
  multiFileChanges: z.record(z.string(), z.string()).optional(),
});
export type GenerateDefensePromptsRequest = z.infer<typeof GenerateDefensePromptsRequestSchema>;

export const GenerateDefensePromptsResponseSchema = z.object({
  sessionId: z.string(),
  prompts: z.array(DefensePromptSchema),
  generatedBy: z.enum(["llm", "deterministic_heuristic"]),
});
export type GenerateDefensePromptsResponse = z.infer<typeof GenerateDefensePromptsResponseSchema>;

export const DefenseResponseItemSchema = z.object({
  questionId: z.string(),
  prompt: z.string(),
  answer: z.string(),
  targetFile: z.string().optional(),
  anchorSnippet: z.string().optional(),
  anchorType: z
    .enum([
      "modified_file",
      "ai_accepted_patch",
      "ai_rejected_patch",
      "test_verification",
      "edge_case",
    ])
    .optional(),
});
export type DefenseResponseItem = z.infer<typeof DefenseResponseItemSchema>;

export const SubmissionArtifactSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  organizationId: z.string(),
  templateId: z.string(),
  candidateName: z.string(),
  candidateEmail: z.string(),
  submittedAt: z.coerce.date(),
  finalCode: z.string(),
  starterCode: z.string(),
  codeDiff: CodeDiffSummarySchema,
  testExecutionLog: TestExecutionLogSchema,
  technicalExplanation: z.string(),
  telemetrySummary: z.object({
    totalEvents: z.number().int(),
    aiQueriesCount: z.number().int(),
    consumedAiBudgetUsd: z.number(),
    patchDecisions: z.object({
      accepted: z.number().int(),
      rejected: z.number().int(),
    }),
    attentionMetrics: z.object({
      blurCount: z.number().int(),
      pasteCount: z.number().int(),
    }),
  }),
  templateContentHash: z.string(),
  submissionFingerprint: z.string(), // Canonical SHA-256 fingerprint
  taskSubmissions: z.record(z.string(), TaskSubmissionResultSchema).optional(),
  serverAcknowledgedRevision: z.number().int().optional(),
  finalizedBy: z.string().optional(),
  multiFileChanges: z.record(z.string(), z.string()).optional(),
  defensePrompts: z.array(DefensePromptSchema).optional(),
  defenseResponses: z.array(DefenseResponseItemSchema).optional(),
  reviewFlags: z.array(z.string()).optional(),
});

export type SubmissionArtifact = z.infer<typeof SubmissionArtifactSchema>;

// ==============================================================================
// Submission API Request & Response Contracts
// ==============================================================================

export const SubmitAssessmentRequestSchema = z.object({
  finalCode: z.string().optional().default(""),
  technicalExplanation: z
    .string()
    .optional()
    .default("Candidate completed assessment tasks."),
  taskSubmissions: z.record(z.string(), TaskSubmissionResultSchema).optional(),
  multiFileChanges: z.record(z.string(), z.string()).optional(),
  finalizedBy: z.string().optional(),
  defensePrompts: z.array(DefensePromptSchema).optional(),
  defenseResponses: z.array(DefenseResponseItemSchema).optional(),
  reviewFlags: z.array(z.string()).optional(),
});

export type SubmitAssessmentRequest = z.infer<typeof SubmitAssessmentRequestSchema>;

export const SubmitAssessmentResponseSchema = z.object({
  submissionId: z.string(),
  sessionId: z.string(),
  status: z.literal("submitted"),
  submittedAt: z.coerce.date(),
  submissionFingerprint: z.string(),
  artifact: SubmissionArtifactSchema,
});

export type SubmitAssessmentResponse = z.infer<typeof SubmitAssessmentResponseSchema>;

export const GetSubmissionResponseSchema = z.object({
  artifact: SubmissionArtifactSchema,
});

export type GetSubmissionResponse = z.infer<typeof GetSubmissionResponseSchema>;

