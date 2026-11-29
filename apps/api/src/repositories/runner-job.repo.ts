import { and, desc, eq, inArray, sql } from "drizzle-orm";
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

function isActiveSessionConflictError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const anyErr = err as {
    code?: string;
    constraint?: string;
    cause?: { code?: string; constraint?: string };
    message?: string;
  };
  const code = anyErr.code ?? anyErr.cause?.code;
  const constraint = anyErr.constraint ?? anyErr.cause?.constraint;
  if (constraint === "uniq_runner_active_session") {
    return true;
  }
  const msg = String(anyErr.message || "").toLowerCase();
  return code === "23505" && msg.includes("uniq_runner_active_session");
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
        createdAt: sql`clock_timestamp()`,
      });
      return { enqueued: true };
    } catch (err: unknown) {
      if (isActiveSessionConflictError(err)) {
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
    await db.insert(runnerExecutionJobs).values({
      id: params.id,
      sessionId: params.sessionId ?? null,
      orgId: params.orgId ?? null,
      status: "REJECTED",
      payloadHash: params.payloadHash,
      resultJson: params.reason,
      createdAt: sql`clock_timestamp()`,
      completedAt: sql`clock_timestamp()`,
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
      .where(and(eq(runnerExecutionJobs.id, jobId), eq(runnerExecutionJobs.status, "QUEUED")));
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
      .where(
        and(
          eq(runnerExecutionJobs.id, jobId),
          inArray(runnerExecutionJobs.status, ["QUEUED", "RUNNING"])
        )
      );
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
      .where(
        and(
          eq(runnerExecutionJobs.id, jobId),
          inArray(runnerExecutionJobs.status, ["QUEUED", "RUNNING"])
        )
      );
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
      .where(
        and(
          eq(runnerExecutionJobs.id, jobId),
          inArray(runnerExecutionJobs.status, ["QUEUED", "RUNNING"])
        )
      );
  }

  /**
   * Reclaims abandoned QUEUED/RUNNING runner jobs whose age exceeds staleAfterMs,
   * preventing pod crashes or transient DB errors from permanently locking a session.
   */
  public async reclaimStaleActiveJobs(
    sessionId?: string,
    staleAfterMs: number = 30000
  ): Promise<number> {
    const db = await getDb();
    const staleSecs = Math.max(1, Math.ceil(staleAfterMs / 1000));
    const whereConditions = [
      inArray(runnerExecutionJobs.status, ["QUEUED", "RUNNING"]),
      sql`COALESCE(${runnerExecutionJobs.startedAt}, ${runnerExecutionJobs.createdAt}) + (${staleSecs} * interval '1 second') < clock_timestamp()`,
    ];
    if (sessionId) {
      whereConditions.push(eq(runnerExecutionJobs.sessionId, sessionId));
    }

    const updated = await db
      .update(runnerExecutionJobs)
      .set({
        status: "FAILED",
        resultJson: { error: "STALE_JOB_RECLAIMED" },
        completedAt: sql`clock_timestamp()`,
      })
      .where(and(...whereConditions))
      .returning();

    return updated.length;
  }

  public async listJobsBySession(
    sessionId: string,
    limit: number = 50
  ): Promise<RunnerExecutionJobRecord[]> {
    const db = await getDb();
    return db
      .select()
      .from(runnerExecutionJobs)
      .where(eq(runnerExecutionJobs.sessionId, sessionId))
      .orderBy(desc(runnerExecutionJobs.createdAt))
      .limit(Math.max(1, Math.min(limit, 200)));
  }
}
