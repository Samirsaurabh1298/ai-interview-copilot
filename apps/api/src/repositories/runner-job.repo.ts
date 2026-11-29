import { desc, eq, sql } from "drizzle-orm";
import { getDb } from "../db/connection.js";
import { runnerExecutionJobs } from "../db/schema.js";

export type RunnerJobStatus = "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "REJECTED";

export interface RunnerExecutionJobRecord {
  id: string;
  sessionId: string | null;
  orgId: string | null;
  status: string;
  payloadHash: string;
  resultJson: Record<string, unknown> | null;
  createdAt: Date;
  startedAt: Date | null;
  completedAt: Date | null;
}

function isUniqueConstraintError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const anyErr = err as { code?: string; cause?: { code?: string }; message?: string };
  if (anyErr.code === "23505" || anyErr.cause?.code === "23505") {
    return true;
  }
  const msg = String(anyErr.message || "").toLowerCase();
  return msg.includes("uniq_runner_active_session") || msg.includes("duplicate key value");
}

export class RunnerJobRepository {
  public async tryEnqueueJob(params: {
    id: string;
    sessionId?: string | undefined;
    orgId?: string | undefined;
    payloadHash: string;
  }): Promise<{ enqueued: true } | { enqueued: false }> {
    const db = await getDb();
    try {
      await db.insert(runnerExecutionJobs).values({
        id: params.id,
        sessionId: params.sessionId ?? null,
        orgId: params.orgId ?? null,
        status: "QUEUED",
        payloadHash: params.payloadHash,
      });
      return { enqueued: true };
    } catch (err: unknown) {
      if (isUniqueConstraintError(err)) {
        return { enqueued: false };
      }
      throw err;
    }
  }

  public async recordRejectedJob(params: {
    id: string;
    sessionId?: string | undefined;
    orgId?: string | undefined;
    payloadHash: string;
    reason: Record<string, unknown>;
  }): Promise<void> {
    const db = await getDb();
    const now = new Date();
    await db.insert(runnerExecutionJobs).values({
      id: params.id,
      sessionId: params.sessionId ?? null,
      orgId: params.orgId ?? null,
      status: "REJECTED",
      payloadHash: params.payloadHash,
      resultJson: params.reason,
      createdAt: now,
      completedAt: now,
    });
  }

  public async markRunning(jobId: string): Promise<void> {
    const db = await getDb();
    await db
      .update(runnerExecutionJobs)
      .set({
        status: "RUNNING",
        startedAt: sql`clock_timestamp()`,
      })
      .where(eq(runnerExecutionJobs.id, jobId));
  }

  public async markCompleted(jobId: string, resultJson: Record<string, unknown>): Promise<void> {
    const db = await getDb();
    await db
      .update(runnerExecutionJobs)
      .set({
        status: "COMPLETED",
        resultJson,
        completedAt: sql`clock_timestamp()`,
      })
      .where(eq(runnerExecutionJobs.id, jobId));
  }

  public async markFailed(jobId: string, errorJson: Record<string, unknown>): Promise<void> {
    const db = await getDb();
    await db
      .update(runnerExecutionJobs)
      .set({
        status: "FAILED",
        resultJson: errorJson,
        completedAt: sql`clock_timestamp()`,
      })
      .where(eq(runnerExecutionJobs.id, jobId));
  }

  public async markRejected(jobId: string, reasonJson: Record<string, unknown>): Promise<void> {
    const db = await getDb();
    await db
      .update(runnerExecutionJobs)
      .set({
        status: "REJECTED",
        resultJson: reasonJson,
        completedAt: sql`clock_timestamp()`,
      })
      .where(eq(runnerExecutionJobs.id, jobId));
  }

  public async listJobsBySession(sessionId: string): Promise<RunnerExecutionJobRecord[]> {
    const db = await getDb();
    return db
      .select()
      .from(runnerExecutionJobs)
      .where(eq(runnerExecutionJobs.sessionId, sessionId))
      .orderBy(desc(runnerExecutionJobs.createdAt));
  }
}
