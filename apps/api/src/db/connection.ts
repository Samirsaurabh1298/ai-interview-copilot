import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePglite, type PgliteDatabase } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import * as schema from "./schema.js";
import { sql } from "drizzle-orm";

const { Pool } = pg;

export type AppDatabase = NodePgDatabase<typeof schema> | PgliteDatabase<typeof schema>;

let pool: pg.Pool | null = null;
let pgliteInstance: PGlite | null = null;
let dbInstance: AppDatabase | null = null;
let activeEngine: "postgres" | "pglite" = "pglite";
let initPromise: Promise<AppDatabase> | null = null;
let schemaInitialized = false;

/**
 * Initializes the database connection pool or embedded engine.
 * Supports standard PostgreSQL URLs (postgres:// or postgresql://)
 * as well as embedded in-memory/file PGlite (for tests or zero-daemon environments).
 * Uses a promise mutex to ensure concurrent invocations reuse the same engine initialization.
 */
export async function initDatabase(databaseUrl?: string): Promise<AppDatabase> {
  if (dbInstance && schemaInitialized) {
    return dbInstance;
  }

  if (initPromise) {
    return initPromise;
  }

  initPromise = (async () => {
    try {
      if (!dbInstance) {
        const url = databaseUrl || process.env.DATABASE_URL;

        if (url && (url.startsWith("postgres://") || url.startsWith("postgresql://"))) {
          // 1. Production PostgreSQL with Connection Pooling
          pool = new Pool({
            connectionString: url,
            max: 20,
            idleTimeoutMillis: 30000,
            connectionTimeoutMillis: 5000,
          });

          dbInstance = drizzle(pool, { schema });
          activeEngine = "postgres";
        } else {
          // 2. Embedded PostgreSQL 16 engine via PGlite (WASM)
          const dataDir = url?.startsWith("pglite://") ? url.replace("pglite://", "") : undefined;
          pgliteInstance = new PGlite(dataDir);
          dbInstance = drizzlePglite(pgliteInstance, { schema });
          activeEngine = "pglite";
        }
      }

      // Separate production migrations from boot-time DDL (LOOP 12.0.1):
      // Embedded PGlite / NODE_ENV=test auto-syncs schema on boot; external PostgreSQL in non-test environments
      // fails fast if Drizzle migrations have not been applied.
      if (!schemaInitialized) {
        const isTestEnv = process.env.NODE_ENV === "test";
        if (activeEngine === "pglite" || isTestEnv) {
          await ensureSchema(dbInstance);
        } else {
          await verifyProductionSchema(dbInstance);
        }
        schemaInitialized = true;
      }

      return dbInstance;
    } catch (err) {
      if (pool) {
        await pool.end().catch(() => {});
        pool = null;
      }
      if (pgliteInstance) {
        await pgliteInstance.close().catch(() => {});
        pgliteInstance = null;
      }
      dbInstance = null;
      schemaInitialized = false;
      throw err;
    } finally {
      initPromise = null;
    }
  })();

  return initPromise;
}

/**
 * Returns the active Drizzle database client.
 * Auto-initializes if not yet started.
 */
export async function getDb(): Promise<AppDatabase> {
  if (!dbInstance || !schemaInitialized) {
    return await initDatabase();
  }
  return dbInstance;
}

/**
 * Synchronizes schema tables to guarantee persistence readiness.
 */
async function ensureSchema(db: AppDatabase): Promise<void> {
  const ddlScript = `
    CREATE TABLE IF NOT EXISTS organizations (
      id VARCHAR(128) PRIMARY KEY,
      slug VARCHAR(50) UNIQUE NOT NULL,
      name VARCHAR(100) NOT NULL,
      plan VARCHAR(20) NOT NULL DEFAULT 'pilot',
      data_retention_days INTEGER NOT NULL DEFAULT 90,
      settings JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_organizations_slug ON organizations (slug);

    CREATE TABLE IF NOT EXISTS organization_members (
      id VARCHAR(128) PRIMARY KEY,
      organization_id VARCHAR(128) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      user_id VARCHAR(128) NOT NULL,
      email VARCHAR(255) NOT NULL,
      name VARCHAR(100) NOT NULL,
      role VARCHAR(30) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'active',
      token_version INTEGER NOT NULL DEFAULT 1,
      invited_by_member_id VARCHAR(128),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_org_members_org_role ON organization_members (organization_id, role);
    CREATE INDEX IF NOT EXISTS idx_org_members_email_status ON organization_members (email, status);
    DROP INDEX IF EXISTS uniq_org_members_org_email;
    CREATE UNIQUE INDEX IF NOT EXISTS uniq_org_members_org_email
      ON organization_members (organization_id, email)
      WHERE status <> 'removed';
    CREATE UNIQUE INDEX IF NOT EXISTS uniq_org_members_org_user ON organization_members (organization_id, user_id);

    CREATE TABLE IF NOT EXISTS assessment_templates (
      id VARCHAR(128) PRIMARY KEY,
      organization_id VARCHAR(128) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      title VARCHAR(120) NOT NULL,
      slug VARCHAR(60) NOT NULL,
      description TEXT NOT NULL,
      target_role VARCHAR(80) NOT NULL,
      difficulty VARCHAR(20) NOT NULL DEFAULT 'mid',
      language VARCHAR(30) NOT NULL DEFAULT 'typescript',
      duration_minutes INTEGER NOT NULL DEFAULT 60,
      attempt_duration_minutes INTEGER NOT NULL DEFAULT 90,
      submission_deadline_days INTEGER NOT NULL DEFAULT 7,
      default_ai_budget_usd NUMERIC(6, 4) NOT NULL DEFAULT 0.2500,
      starter_code TEXT NOT NULL,
      solution_code TEXT,
      verification_test_code TEXT NOT NULL,
      tasks JSONB NOT NULL DEFAULT '[]'::jsonb,
      tool_policy JSONB NOT NULL,
      rubric_dimension_weights JSONB NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'draft',
      created_by_member_id VARCHAR(128),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE UNIQUE INDEX IF NOT EXISTS uniq_templates_org_slug ON assessment_templates (organization_id, slug);
    CREATE INDEX IF NOT EXISTS idx_templates_org_status ON assessment_templates (organization_id, status);

    CREATE TABLE IF NOT EXISTS assessment_versions (
      id VARCHAR(128) PRIMARY KEY,
      template_id VARCHAR(128) NOT NULL REFERENCES assessment_templates(id) ON DELETE CASCADE,
      organization_id VARCHAR(128) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      version_number VARCHAR(20) NOT NULL,
      content_hash CHAR(64) NOT NULL,
      changelog_notes TEXT,
      snapshot JSONB NOT NULL,
      is_locked BOOLEAN NOT NULL DEFAULT TRUE,
      published_by_member_id VARCHAR(128),
      published_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE UNIQUE INDEX IF NOT EXISTS uniq_versions_template_version ON assessment_versions (template_id, version_number);
    CREATE INDEX IF NOT EXISTS idx_versions_template_id ON assessment_versions (template_id);
    CREATE INDEX IF NOT EXISTS idx_versions_org_id ON assessment_versions (organization_id);

    CREATE TABLE IF NOT EXISTS candidate_invitations (
      id VARCHAR(128) PRIMARY KEY,
      organization_id VARCHAR(128) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      template_id VARCHAR(128) NOT NULL REFERENCES assessment_templates(id) ON DELETE CASCADE,
      version_id VARCHAR(128) REFERENCES assessment_versions(id),
      candidate_email VARCHAR(255) NOT NULL,
      candidate_name VARCHAR(100) NOT NULL,
      invitation_token VARCHAR(128) UNIQUE NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      accommodation_multiplier NUMERIC(4, 2) NOT NULL DEFAULT 1.00,
      accommodation_note TEXT,
      expires_at TIMESTAMPTZ NOT NULL,
      session_id VARCHAR(128),
      invited_by_member_id VARCHAR(128),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      accepted_at TIMESTAMPTZ,
      started_at TIMESTAMPTZ
    );

    CREATE INDEX IF NOT EXISTS idx_invitations_token ON candidate_invitations (invitation_token);
    CREATE INDEX IF NOT EXISTS idx_invitations_org_status ON candidate_invitations (organization_id, status);
    CREATE INDEX IF NOT EXISTS idx_invitations_candidate_email ON candidate_invitations (candidate_email);

    CREATE TABLE IF NOT EXISTS assessment_sessions (
      id VARCHAR(128) PRIMARY KEY,
      organization_id VARCHAR(128) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      template_id VARCHAR(128) NOT NULL REFERENCES assessment_templates(id) ON DELETE RESTRICT,
      version_id VARCHAR(128) REFERENCES assessment_versions(id),
      invitation_id VARCHAR(128) REFERENCES candidate_invitations(id),
      candidate_email VARCHAR(255) NOT NULL,
      candidate_name VARCHAR(100) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'CREATED',
      state_version INTEGER NOT NULL DEFAULT 1,
      finalizing_at TIMESTAMPTZ,
      finalizing_by VARCHAR(128),
      last_persisted_revision INTEGER NOT NULL DEFAULT 0,
      started_at TIMESTAMPTZ NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      submitted_at TIMESTAMPTZ,
      paused_at TIMESTAMPTZ,
      total_paused_ms INTEGER NOT NULL DEFAULT 0,
      pause_reason TEXT,
      termination_reason TEXT,
      duration_minutes INTEGER NOT NULL DEFAULT 60,
      grace_period_seconds INTEGER NOT NULL DEFAULT 60,
      accommodation_multiplier NUMERIC(4, 2) NOT NULL DEFAULT 1.00,
      accommodation_applied BOOLEAN NOT NULL DEFAULT FALSE,
      disclosure_receipt_id VARCHAR(128),
      allocated_ai_budget_usd NUMERIC(6, 4) NOT NULL DEFAULT 0.2500,
      consumed_ai_budget_usd NUMERIC(8, 5) NOT NULL DEFAULT 0.00000,
      tool_policy JSONB NOT NULL,
      workspace_snapshot JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_org_status ON assessment_sessions (organization_id, status);
    CREATE INDEX IF NOT EXISTS idx_sessions_candidate_email ON assessment_sessions (candidate_email);

    CREATE TABLE IF NOT EXISTS session_events (
      id VARCHAR(128) PRIMARY KEY,
      session_id VARCHAR(128) NOT NULL REFERENCES assessment_sessions(id) ON DELETE CASCADE,
      sequence_number INTEGER NOT NULL,
      type VARCHAR(40) NOT NULL,
      timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      payload JSONB NOT NULL DEFAULT '{}'::jsonb
    );

    CREATE UNIQUE INDEX IF NOT EXISTS uniq_session_events_seq ON session_events (session_id, sequence_number);
    CREATE INDEX IF NOT EXISTS idx_session_events_session_id ON session_events (session_id);

    CREATE TABLE IF NOT EXISTS submission_artifacts (
      id VARCHAR(128) PRIMARY KEY,
      session_id VARCHAR(128) UNIQUE NOT NULL REFERENCES assessment_sessions(id) ON DELETE CASCADE,
      organization_id VARCHAR(128) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      template_id VARCHAR(128) NOT NULL,
      candidate_name VARCHAR(100) NOT NULL,
      candidate_email VARCHAR(255) NOT NULL,
      submitted_at TIMESTAMPTZ NOT NULL,
      final_code TEXT NOT NULL,
      starter_code TEXT NOT NULL,
      code_diff JSONB NOT NULL,
      test_execution_log JSONB NOT NULL,
      technical_explanation TEXT NOT NULL,
      telemetry_summary JSONB NOT NULL,
      template_content_hash CHAR(64) NOT NULL,
      submission_fingerprint CHAR(64) NOT NULL,
      task_submissions JSONB DEFAULT '{}'::jsonb
    );

    CREATE INDEX IF NOT EXISTS idx_submissions_org_id ON submission_artifacts (organization_id);
    CREATE INDEX IF NOT EXISTS idx_submissions_session_id ON submission_artifacts (session_id);

    -- Safe idempotent migrations for existing databases
    ALTER TABLE assessment_templates ADD COLUMN IF NOT EXISTS tasks JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE assessment_templates ADD COLUMN IF NOT EXISTS attempt_duration_minutes INTEGER NOT NULL DEFAULT 90;
    ALTER TABLE assessment_templates ADD COLUMN IF NOT EXISTS submission_deadline_days INTEGER NOT NULL DEFAULT 7;
    ALTER TABLE submission_artifacts ADD COLUMN IF NOT EXISTS task_submissions JSONB DEFAULT '{}'::jsonb;
    ALTER TABLE submission_artifacts ADD COLUMN IF NOT EXISTS server_acknowledged_revision INTEGER;
    ALTER TABLE submission_artifacts ADD COLUMN IF NOT EXISTS finalized_by VARCHAR(128);
    ALTER TABLE submission_artifacts ADD COLUMN IF NOT EXISTS multi_file_changes JSONB;
    ALTER TABLE submission_artifacts ADD COLUMN IF NOT EXISTS defense_prompts JSONB;
    ALTER TABLE submission_artifacts ADD COLUMN IF NOT EXISTS defense_responses JSONB;

    -- LOOP 10.0.4 Explicit State Machine Migrations
    ALTER TABLE assessment_sessions ADD COLUMN IF NOT EXISTS state_version INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE assessment_sessions ADD COLUMN IF NOT EXISTS finalizing_at TIMESTAMPTZ;
    ALTER TABLE assessment_sessions ADD COLUMN IF NOT EXISTS finalizing_by VARCHAR(128);
    ALTER TABLE assessment_sessions ADD COLUMN IF NOT EXISTS last_persisted_revision INTEGER NOT NULL DEFAULT 0;
    CREATE INDEX IF NOT EXISTS idx_sessions_finalizing ON assessment_sessions (status, finalizing_at);

    CREATE TABLE IF NOT EXISTS reviewer_evaluations (
      id VARCHAR(128) PRIMARY KEY,
      session_id VARCHAR(128) NOT NULL REFERENCES assessment_sessions(id) ON DELETE CASCADE,
      organization_id VARCHAR(128) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      reviewer_id VARCHAR(128) NOT NULL,
      reviewer_name VARCHAR(100) NOT NULL,
      reviewer_email VARCHAR(255) NOT NULL,
      scores JSONB NOT NULL,
      weighted_total_score NUMERIC(5, 2) NOT NULL,
      recommendation VARCHAR(20) NOT NULL,
      summary_rationale TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE UNIQUE INDEX IF NOT EXISTS uniq_evaluations_session_reviewer ON reviewer_evaluations (session_id, reviewer_id);
    CREATE INDEX IF NOT EXISTS idx_evaluations_session_id ON reviewer_evaluations (session_id);
    CREATE INDEX IF NOT EXISTS idx_evaluations_org_id ON reviewer_evaluations (organization_id);

    CREATE TABLE IF NOT EXISTS usage_events (
      id VARCHAR(128) PRIMARY KEY,
      organization_id VARCHAR(128),
      session_id VARCHAR(128),
      user_id VARCHAR(128),
      provider VARCHAR(50) NOT NULL,
      model VARCHAR(100) NOT NULL,
      operation VARCHAR(40) NOT NULL,
      input_units INTEGER NOT NULL DEFAULT 0,
      output_units INTEGER NOT NULL DEFAULT 0,
      estimated_cost_usd NUMERIC(8, 5) NOT NULL DEFAULT 0.00000,
      status VARCHAR(20) NOT NULL DEFAULT 'success',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_usage_events_session ON usage_events (session_id);
    CREATE INDEX IF NOT EXISTS idx_usage_events_org ON usage_events (organization_id);

    CREATE TABLE IF NOT EXISTS webhook_subscriptions (
      id VARCHAR(128) PRIMARY KEY,
      organization_id VARCHAR(128) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      target_url VARCHAR(2048) NOT NULL,
      secret VARCHAR(128) NOT NULL,
      event_types JSONB NOT NULL,
      format VARCHAR(20) NOT NULL DEFAULT 'standard',
      status VARCHAR(20) NOT NULL DEFAULT 'active',
      failure_count INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_webhooks_org_status ON webhook_subscriptions (organization_id, status);

    CREATE TABLE IF NOT EXISTS proctor_incidents (
      id VARCHAR(128) PRIMARY KEY,
      session_id VARCHAR(128) NOT NULL REFERENCES assessment_sessions(id) ON DELETE CASCADE,
      organization_id VARCHAR(128) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      severity VARCHAR(20) NOT NULL DEFAULT 'warning',
      category VARCHAR(50) NOT NULL DEFAULT 'manual_flag',
      description TEXT NOT NULL,
      proctor_name VARCHAR(100),
      metadata JSONB DEFAULT '{}'::jsonb,
      is_resolved BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_proctor_incidents_session ON proctor_incidents (session_id);
    CREATE INDEX IF NOT EXISTS idx_proctor_incidents_org ON proctor_incidents (organization_id);

    -- LOOP 10.0.4.2.4 Durable Autosave Idempotency
    CREATE TABLE IF NOT EXISTS session_autosave_mutations (
      id VARCHAR(128) PRIMARY KEY,
      session_id VARCHAR(128) NOT NULL REFERENCES assessment_sessions(id) ON DELETE CASCADE,
      client_mutation_id VARCHAR(128) NOT NULL,
      base_revision INTEGER NOT NULL,
      server_revision INTEGER NOT NULL,
      request_hash CHAR(64) NOT NULL,
      committed_snapshot JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE UNIQUE INDEX IF NOT EXISTS uniq_session_mutation ON session_autosave_mutations (session_id, client_mutation_id);
    CREATE INDEX IF NOT EXISTS idx_session_mutations_session ON session_autosave_mutations (session_id);

    -- LOOP 12.0.1 Distributed Auth & Rate Limit Tables + Member JWT Token Version
    ALTER TABLE organization_members ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE reviewer_evaluations ADD COLUMN IF NOT EXISTS ai_draft_viewed_at TIMESTAMPTZ;

    CREATE TABLE IF NOT EXISTS magic_link_tokens (
      token_hash VARCHAR(128) PRIMARY KEY,
      member_id VARCHAR(128) NOT NULL REFERENCES organization_members(id) ON DELETE CASCADE,
      org_id VARCHAR(128) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      email VARCHAR(255) NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      used_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_magic_link_tokens_member ON magic_link_tokens (member_id);
    CREATE INDEX IF NOT EXISTS idx_magic_link_tokens_org ON magic_link_tokens (org_id);
    CREATE INDEX IF NOT EXISTS idx_magic_link_tokens_expires ON magic_link_tokens (expires_at);

    CREATE TABLE IF NOT EXISTS auth_rate_limits (
      key VARCHAR(255) PRIMARY KEY,
      window_start TIMESTAMPTZ NOT NULL,
      request_count INTEGER NOT NULL DEFAULT 1,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- LOOP 12.0.2 Bounded Runner Execution Jobs & Per-Session In-Flight Lock
    CREATE TABLE IF NOT EXISTS runner_execution_jobs (
      id VARCHAR(128) PRIMARY KEY,
      session_id VARCHAR(128),
      org_id VARCHAR(128),
      status VARCHAR(20) NOT NULL,
      payload_hash CHAR(64) NOT NULL,
      result_json JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      started_at TIMESTAMPTZ,
      completed_at TIMESTAMPTZ
    );

    CREATE INDEX IF NOT EXISTS idx_runner_jobs_session_status ON runner_execution_jobs (session_id, status);
    CREATE INDEX IF NOT EXISTS idx_runner_jobs_session_created ON runner_execution_jobs (session_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_runner_jobs_org ON runner_execution_jobs (org_id);
    CREATE INDEX IF NOT EXISTS idx_runner_jobs_created ON runner_execution_jobs (created_at);
    CREATE UNIQUE INDEX IF NOT EXISTS uniq_runner_active_session
      ON runner_execution_jobs (session_id)
      WHERE session_id IS NOT NULL AND status IN ('QUEUED', 'RUNNING');

    CREATE TABLE IF NOT EXISTS revoked_tokens (
      jti VARCHAR(128) PRIMARY KEY,
      expires_at TIMESTAMPTZ NOT NULL,
      revoked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_revoked_tokens_expires ON revoked_tokens (expires_at);

    -- LOOP 14.0.1 Regulatory Compliance Migrations & Tables
    ALTER TABLE organizations ADD COLUMN IF NOT EXISTS data_retention_days INTEGER NOT NULL DEFAULT 90;
    ALTER TABLE candidate_invitations ADD COLUMN IF NOT EXISTS accommodation_multiplier NUMERIC(4, 2) NOT NULL DEFAULT 1.00;
    ALTER TABLE candidate_invitations ADD COLUMN IF NOT EXISTS accommodation_note TEXT;
    ALTER TABLE assessment_sessions ADD COLUMN IF NOT EXISTS accommodation_multiplier NUMERIC(4, 2) NOT NULL DEFAULT 1.00;
    ALTER TABLE assessment_sessions ADD COLUMN IF NOT EXISTS accommodation_applied BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE assessment_sessions ADD COLUMN IF NOT EXISTS disclosure_receipt_id VARCHAR(128);

    CREATE TABLE IF NOT EXISTS disclosure_receipts (
      id VARCHAR(128) PRIMARY KEY,
      organization_id VARCHAR(128) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      invitation_id VARCHAR(128) NOT NULL REFERENCES candidate_invitations(id) ON DELETE CASCADE,
      session_id VARCHAR(128),
      candidate_email VARCHAR(255) NOT NULL,
      candidate_name VARCHAR(100) NOT NULL,
      policy_version_id VARCHAR(128) NOT NULL,
      disclosed_ai_mode VARCHAR(40) NOT NULL,
      disclosed_ai_modes JSONB,
      employer_human_review_notice TEXT NOT NULL,
      employer_notice_hash CHAR(64) NOT NULL,
      receipt_signature CHAR(64) NOT NULL,
      consented_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE disclosure_receipts ADD COLUMN IF NOT EXISTS disclosed_ai_modes JSONB;
    CREATE INDEX IF NOT EXISTS idx_disclosure_receipts_org ON disclosure_receipts (organization_id);
    CREATE INDEX IF NOT EXISTS idx_disclosure_receipts_invitation ON disclosure_receipts (invitation_id);
    CREATE INDEX IF NOT EXISTS idx_disclosure_receipts_session ON disclosure_receipts (session_id);

    CREATE TABLE IF NOT EXISTS retention_purge_logs (
      id VARCHAR(128) PRIMARY KEY,
      organization_id VARCHAR(128) NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      retention_days INTEGER NOT NULL,
      purged_sessions_count INTEGER NOT NULL DEFAULT 0,
      cutoff_timestamp TIMESTAMPTZ NOT NULL,
      triggered_by VARCHAR(30) NOT NULL DEFAULT 'scheduled_sweeper',
      executed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_retention_purge_logs_org ON retention_purge_logs (organization_id);
    CREATE INDEX IF NOT EXISTS idx_retention_purge_logs_executed ON retention_purge_logs (executed_at);
  `;

  if (pgliteInstance) {
    await pgliteInstance.exec(ddlScript);
  } else if (pool) {
    await pool.query(ddlScript);
  }
}

/**
 * Verifies required PostgreSQL schema tables & columns exist without executing DDL mutations on boot.
 * Used when connecting to an external DATABASE_URL PostgreSQL instance outside NODE_ENV=test.
 */
export async function verifyProductionSchema(db: AppDatabase): Promise<void> {
  const requiredTables = [
    "organizations",
    "organization_members",
    "assessment_templates",
    "assessment_versions",
    "candidate_invitations",
    "assessment_sessions",
    "session_events",
    "submission_artifacts",
    "reviewer_evaluations",
    "usage_events",
    "webhook_subscriptions",
    "proctor_incidents",
    "session_autosave_mutations",
    "magic_link_tokens",
    "auth_rate_limits",
    "runner_execution_jobs",
    "revoked_tokens",
    "disclosure_receipts",
    "retention_purge_logs",
  ];

  const tablesResult = await db.execute(
    sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`
  );
  const existingTables = new Set(
    (tablesResult.rows as Array<{ table_name?: string }>).map((r) => r.table_name)
  );
  const missingTables = requiredTables.filter((t) => !existingTables.has(t));
  if (missingTables.length > 0) {
    throw new Error(
      `Database schema migrations have not been applied for external PostgreSQL database (missing tables: ${missingTables.join(", ")}). Run Drizzle migrations ('pnpm --filter @ai-copilot/api exec drizzle-kit migrate') before starting the API server.`
    );
  }

  const requiredColumns: Array<[string, string]> = [
    ["organization_members", "token_version"],
    ["assessment_templates", "tasks"],
    ["assessment_templates", "attempt_duration_minutes"],
    ["assessment_templates", "submission_deadline_days"],
    ["assessment_sessions", "state_version"],
    ["assessment_sessions", "finalizing_at"],
    ["assessment_sessions", "finalizing_by"],
    ["assessment_sessions", "last_persisted_revision"],
    ["submission_artifacts", "server_acknowledged_revision"],
    ["submission_artifacts", "finalized_by"],
    ["submission_artifacts", "multi_file_changes"],
    ["submission_artifacts", "defense_prompts"],
    ["submission_artifacts", "defense_responses"],
    ["organizations", "data_retention_days"],
    ["candidate_invitations", "accommodation_multiplier"],
    ["candidate_invitations", "accommodation_note"],
    ["assessment_sessions", "accommodation_multiplier"],
    ["assessment_sessions", "accommodation_applied"],
    ["assessment_sessions", "disclosure_receipt_id"],
    ["disclosure_receipts", "disclosed_ai_modes"],
    ["reviewer_evaluations", "ai_draft_viewed_at"],
  ];

  const colsResult = await db.execute(
    sql`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'`
  );
  const existingCols = new Set(
    (colsResult.rows as Array<{ table_name?: string; column_name?: string }>).map(
      (r) => `${r.table_name}.${r.column_name}`
    )
  );
  const missingCols = requiredColumns
    .map(([t, c]) => `${t}.${c}`)
    .filter((key) => !existingCols.has(key));
  if (missingCols.length > 0) {
    throw new Error(
      `Database schema migrations have not been applied (missing columns: ${missingCols.join(", ")}). Run Drizzle migrations before starting the API server.`
    );
  }

  const requiredIndexes = [
    "uniq_runner_active_session",
    "uniq_session_mutation",
    "uniq_org_members_org_email",
  ];
  const idxResult = await db.execute(
    sql`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`
  );
  const existingIdx = new Set(
    (idxResult.rows as Array<{ indexname?: string }>).map((r) => r.indexname)
  );
  const missingIdx = requiredIndexes.filter((idx) => !existingIdx.has(idx));
  if (missingIdx.length > 0) {
    throw new Error(
      `Database schema migrations are incomplete (missing indexes: ${missingIdx.join(", ")}). Run Drizzle migrations before starting the API server.`
    );
  }
}

/**
 * Health check probe to verify active database connectivity and latency.
 */
export async function checkDatabaseHealth(): Promise<{
  healthy: boolean;
  engine: "postgres" | "pglite";
  latencyMs: number;
  error?: string;
}> {
  const start = performance.now();
  try {
    const db = await getDb();
    await db.execute(sql`SELECT 1`);
    const latencyMs = Number((performance.now() - start).toFixed(2));
    return {
      healthy: true,
      engine: activeEngine,
      latencyMs,
    };
  } catch (err: unknown) {
    const latencyMs = Number((performance.now() - start).toFixed(2));
    return {
      healthy: false,
      engine: activeEngine,
      latencyMs,
      error: err instanceof Error ? err.message : "Unknown database error",
    };
  }
}

export const API_INSTANCE_ADVISORY_LOCK_KEY = 42151001;
export const EXPIRY_PROCESSOR_ADVISORY_LOCK_KEY = 42151002;
export const RETENTION_PROCESSOR_ADVISORY_LOCK_KEY = 42151003;
export const SINGLE_INSTANCE_LOCK_ERROR_MESSAGE =
  "Another API instance holds the lock. This build supports exactly one API instance; see Loop 16.";

/**
 * Resolves the advisory lock key for this API instance.
 * Allows isolated test files (`NODE_ENV === "test"`) to override `API_LOCK_KEY`
 * so parallel/sequential test databases never contend on one cluster-wide lock key.
 * Ignored in non-test environments.
 */
export function resolveApiInstanceAdvisoryLockKey(): number {
  if (process.env.NODE_ENV === "test" && process.env.API_LOCK_KEY) {
    const parsed = Number.parseInt(process.env.API_LOCK_KEY, 10);
    if (Number.isSafeInteger(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return API_INSTANCE_ADVISORY_LOCK_KEY;
}

export interface AdvisoryLockHandle {
  release: () => Promise<void>;
}

/**
 * Returns the active pg.Pool when connected to external PostgreSQL, or null in PGlite mode.
 */
export function getPgPool(): pg.Pool | null {
  return pool;
}

/**
 * Attempts to acquire a PostgreSQL session advisory lock on a dedicated connection without throwing
 * when held by another worker (returns null if pg_try_advisory_lock returns false).
 * Database/connection errors still surface to the caller.
 */
export async function tryAcquireAdvisoryLock(
  targetPool: pg.Pool,
  lockKey: number
): Promise<AdvisoryLockHandle | null> {
  const client = await targetPool.connect();
  try {
    const result = await client.query<{ acquired: boolean }>(
      "SELECT pg_try_advisory_lock($1) AS acquired",
      [lockKey]
    );
    const acquired = Boolean(result.rows?.[0]?.acquired);
    if (!acquired) {
      await client.release();
      return null;
    }

    let released = false;
    return {
      release: async () => {
        if (released) return;
        released = true;
        try {
          await client.query("SELECT pg_advisory_unlock($1)", [lockKey]);
        } catch {
          // Connection may already be closed during pool shutdown
        } finally {
          await client.release();
        }
      },
    };
  } catch (err) {
    await client.release();
    throw err;
  }
}

/**
 * Acquires a PostgreSQL session advisory lock on a dedicated connection kept checked out
 * until release() is invoked. Rejects with SINGLE_INSTANCE_LOCK_ERROR_MESSAGE if held elsewhere.
 */
export async function acquireAdvisoryLock(
  targetPool: pg.Pool,
  lockKey: number
): Promise<AdvisoryLockHandle> {
  const handle = await tryAcquireAdvisoryLock(targetPool, lockKey);
  if (!handle) {
    throw new Error(SINGLE_INSTANCE_LOCK_ERROR_MESSAGE);
  }
  return handle;
}

/**
 * Acquires the process-wide single-instance advisory lock when PostgreSQL is configured.
 * Returns null under embedded PGlite.
 */
export async function acquireSingleInstanceAdvisoryLock(
  targetPool?: pg.Pool
): Promise<AdvisoryLockHandle | null> {
  const effectivePool = targetPool ?? pool;
  if (!effectivePool) {
    return null;
  }
  return acquireAdvisoryLock(effectivePool, resolveApiInstanceAdvisoryLockKey());
}

/**
 * Gracefully shuts down pool and database resources.
 */
export async function closeDatabase(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
  if (pgliteInstance) {
    await pgliteInstance.close();
    pgliteInstance = null;
  }
  dbInstance = null;
  schemaInitialized = false;
  initPromise = null;
}
