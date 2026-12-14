import { z } from "zod";

export const ProgrammingLanguageSchema = z.enum([
  "typescript",
  "javascript",
  "python",
  "go",
  "java",
  "cpp",
  "rust",
]);
export type ProgrammingLanguage = z.infer<typeof ProgrammingLanguageSchema>;

export const CodeValidationRequestSchema = z
  .object({
    sessionId: z.string().optional(),
    language: ProgrammingLanguageSchema,
    code: z.string().optional().default(""),
    files: z.record(z.string(), z.string()).optional(),
    entryTestFile: z.string().optional(),
    testCode: z.string().min(1, "Test code cannot be empty"),
    timeoutMs: z.number().int().min(500).max(15000).default(5000),
    memoryLimitMb: z.number().int().min(32).max(512).default(128),
  })
  .refine(
    (req) =>
      req.code.trim().length > 0 ||
      (req.files !== undefined && Object.keys(req.files).length > 0),
    {
      message: "Either code or a non-empty files map must be provided",
      path: ["code"],
    }
  );

export type CodeValidationRequest = z.infer<typeof CodeValidationRequestSchema>;

export const SingleTestResultSchema = z.object({
  name: z.string(),
  passed: z.boolean(),
  durationMs: z.number().nonnegative(),
  error: z.string().optional(),
});

export type SingleTestResult = z.infer<typeof SingleTestResultSchema>;

export const CodeValidationResponseSchema = z.object({
  success: z.boolean(),
  passed: z.boolean(),
  exitCode: z.number().int(),
  stdout: z.string(),
  stderr: z.string(),
  durationMs: z.number().nonnegative(),
  tests: z.array(SingleTestResultSchema).default([]),
  sandboxed: z.boolean(),
  error: z.string().optional(),
});

export type CodeValidationResponse = z.infer<typeof CodeValidationResponseSchema>;

export const SplitHiddenCheckLanguageSchema = z.enum([
  "typescript",
  "javascript",
  "python",
]);
export type SplitHiddenCheckLanguage = z.infer<typeof SplitHiddenCheckLanguageSchema>;

export const SplitHiddenCheckRequestSchema = z.object({
  sessionId: z.string().optional(),
  language: SplitHiddenCheckLanguageSchema,
  files: z.record(z.string(), z.string()),
  probeCode: z.string().min(1, "Probe code cannot be empty"),
  probeEntryFile: z.string().optional(),
  evaluatorScript: z.string().min(1, "Evaluator script cannot be empty"),
  timeoutMs: z.number().int().min(500).max(15000).optional(),
  memoryLimitMb: z.number().int().min(32).max(512).optional(),
});
export type SplitHiddenCheckRequest = z.infer<typeof SplitHiddenCheckRequestSchema>;

export const SplitHiddenCheckResponseSchema = z.object({
  success: z.boolean(),
  passed: z.boolean(),
  tests: z.array(SingleTestResultSchema).default([]),
  durationMs: z.number().nonnegative(),
  observations: z.unknown().optional(),
  status: z.enum(["SUCCESS", "FAILURE", "NOT_RUN", "UNAVAILABLE"]).optional(),
  error: z.string().optional(),
});
export type SplitHiddenCheckResponse = z.infer<typeof SplitHiddenCheckResponseSchema>;


