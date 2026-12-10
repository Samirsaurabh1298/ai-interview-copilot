import crypto from "node:crypto";
import { z } from "zod";
import dotenv from "dotenv";

dotenv.config();

const TEST_EPHEMERAL_SECRETS: Record<string, string> = {};

function getTestEphemeralSecret(name: string): string {
  if (!TEST_EPHEMERAL_SECRETS[name]) {
    TEST_EPHEMERAL_SECRETS[name] = crypto.randomBytes(32).toString("hex");
  }
  return TEST_EPHEMERAL_SECRETS[name]!;
}

const KNOWN_INSECURE_SECRET_PATTERNS = [
  "default-secure-",
  "local-development-secret",
  "change-me",
  "changeme",
  "replace-with",
  "password",
  "qwerty",
  "123456",
  "letmein",
  "admin123",
  "enterprise-secret-key",
];

function computeShannonEntropy(value: string): number {
  const counts = new Map<string, number>();
  for (const ch of value) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

export function isWeakOrPlaceholderSecret(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length < 32) return true;
  const lower = trimmed.toLowerCase();
  if (KNOWN_INSECURE_SECRET_PATTERNS.some((pattern) => lower.includes(pattern))) {
    return true;
  }
  // Reject repeated characters or short repeating patterns (e.g. "aaaa...", "abcabc...")
  if (/^(.{1,16})\1+$/.test(trimmed)) {
    return true;
  }
  const uniqueChars = new Set(trimmed).size;
  if (uniqueChars < 10) {
    return true;
  }
  return computeShannonEntropy(trimmed) < 3.0;
}

const EnvSchema = z.object({
  PORT: z.coerce.number().default(4000),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_ENV: z.string().optional(),
  FLAGSHIP_SEED_PATH: z.string().optional(),
  DEFAULT_AI_PROVIDER: z.enum(["openai", "anthropic", "google", "groq", "grok", "mock"]).default("groq"),
  DEFAULT_AI_MODEL: z.string().default("qwen/qwen3.8-27b"),
  OPENAI_API_KEY: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().optional(),
  GROQ_API_KEY: z.string().optional(),
  CODE_RUNNER_URL: z.string().url().default("http://localhost:4100"),
  CODE_RUNNER_SECRET: z.string().optional(),
  RUNNER_EXECUTION_ENABLED: z
    .string()
    .optional()
    .transform((val) => {
      if (val !== undefined) return val === "true" || val === "1";
      return process.env.NODE_ENV === "test";
    }),
  JWT_SECRET: z.string().optional(),
  ADMIN_PROVISIONING_SECRET: z.string().optional(),
  ALLOW_DEMO_LOGIN: z.string().optional(),
  DATABASE_URL: z.string().optional(),
  APP_BASE_URL: z.string().default("http://localhost:5173"),
  EMAIL_PROVIDER: z.enum(["smtp", "resend", "console", "test"]).optional(),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_SECURE: z
    .string()
    .optional()
    .transform((val) => val === "true" || val === "1"),
  EMAIL_FROM: z.string().default("AI Interview Copilot <noreply@ai-copilot.local>"),
  RESEND_API_KEY: z.string().optional(),
  EXPIRY_SWEEP_INTERVAL_MS: z.coerce.number().default(5000),
  RUNNER_MAX_CONCURRENT_JOBS: z.coerce.number().int().min(1).max(100).default(8),
  RUNNER_QUEUE_TIMEOUT_MS: z.coerce.number().int().min(50).max(60000).default(5000),
});

export type AppConfig = Omit<z.infer<typeof EnvSchema>, "JWT_SECRET" | "CODE_RUNNER_SECRET"> & {
  JWT_SECRET: string;
  CODE_RUNNER_SECRET?: string;
};

export function loadConfig(): AppConfig {
  const result = EnvSchema.safeParse(process.env);
  if (!result.success) {
    console.error("Configuration validation failed:", result.error.format());
    throw new Error("Invalid environment configuration");
  }

  const data = result.data;
  const isTest = data.NODE_ENV === "test";

  let jwtSecret = data.JWT_SECRET;
  if (!jwtSecret) {
    if (isTest) {
      jwtSecret = getTestEphemeralSecret("JWT_SECRET");
    } else {
      throw new Error(
        "Startup blocked: JWT_SECRET environment variable must be set (>= 32 chars) outside NODE_ENV=test."
      );
    }
  } else if (!isTest && isWeakOrPlaceholderSecret(jwtSecret)) {
    throw new Error(
      "Startup blocked: JWT_SECRET must be a strong non-default secret (>= 32 chars)."
    );
  }

  let runnerSecret = data.CODE_RUNNER_SECRET;
  if (!runnerSecret) {
    if (isTest) {
      runnerSecret = getTestEphemeralSecret("CODE_RUNNER_SECRET");
    } else {
      throw new Error(
        "Startup blocked: CODE_RUNNER_SECRET environment variable must be set (>= 32 chars) outside NODE_ENV=test."
      );
    }
  } else if (!isTest && isWeakOrPlaceholderSecret(runnerSecret)) {
    throw new Error(
      "Startup blocked: CODE_RUNNER_SECRET must be a strong non-default secret (>= 32 chars)."
    );
  }

  let provisioningSecret = data.ADMIN_PROVISIONING_SECRET;
  if (!provisioningSecret && isTest) {
    provisioningSecret = getTestEphemeralSecret("ADMIN_PROVISIONING_SECRET");
  }

  return {
    ...data,
    JWT_SECRET: jwtSecret,
    CODE_RUNNER_SECRET: runnerSecret,
    ...(provisioningSecret ? { ADMIN_PROVISIONING_SECRET: provisioningSecret } : {}),
  };
}

