import crypto from "node:crypto";
import type pg from "pg";
import type { RetentionPurgeLog } from "@ai-copilot/contracts";
import type { OrganizationService } from "./organization.js";
import type { AssessmentSessionService } from "./session.js";
import { ComplianceRepository } from "../repositories/compliance.repo.js";
import {
  acquireAdvisoryLock,
  getPgPool,
  RETENTION_PROCESSOR_ADVISORY_LOCK_KEY,
  type AdvisoryLockHandle,
} from "../db/connection.js";

export interface DataRetentionOptions {
  sweepIntervalMs?: number;
  enabled?: boolean;
}

export class DataRetentionProcessor {
  private timer: NodeJS.Timeout | null = null;
  private isSweeping = false;
  private advisoryLock: AdvisoryLockHandle | null = null;
  private poolOverride: pg.Pool | undefined;
  private readonly sweepIntervalMs: number;
  private readonly enabled: boolean;
  private readonly complianceRepo: ComplianceRepository;

  constructor(
    private readonly orgService: OrganizationService,
    private readonly sessionService: AssessmentSessionService,
    complianceRepo?: ComplianceRepository,
    options: DataRetentionOptions = {},
    poolOverride?: pg.Pool
  ) {
    this.complianceRepo = complianceRepo ?? new ComplianceRepository();
    this.sweepIntervalMs = options.sweepIntervalMs ?? 60 * 60 * 1000;
    this.enabled = options.enabled ?? true;
    this.poolOverride = poolOverride;
  }

  public async acquireLock(): Promise<void> {
    if (this.advisoryLock) return;
    const effectivePool = this.poolOverride ?? getPgPool();
    if (!effectivePool) return;
    this.advisoryLock = await acquireAdvisoryLock(
      effectivePool,
      RETENTION_PROCESSOR_ADVISORY_LOCK_KEY
    );
  }

  public async releaseLock(): Promise<void> {
    if (this.advisoryLock) {
      const lock = this.advisoryLock;
      this.advisoryLock = null;
      await lock.release();
    }
  }

  public start(): void {
    if (!this.enabled || this.timer) return;
    this.timer = setInterval(() => {
      void this.sweep("scheduled_sweeper");
    }, this.sweepIntervalMs);
    if (typeof this.timer.unref === "function") {
      this.timer.unref();
    }
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public async sweep(
    triggeredBy: "scheduled_sweeper" | "manual_admin" = "scheduled_sweeper",
    targetOrgId?: string
  ): Promise<RetentionPurgeLog[]> {
    if (this.isSweeping) return [];
    this.isSweeping = true;

    let sweepScopedLock: AdvisoryLockHandle | null = null;
    const effectivePool = this.poolOverride ?? getPgPool();
    if (!this.advisoryLock && effectivePool) {
      sweepScopedLock = await acquireAdvisoryLock(
        effectivePool,
        RETENTION_PROCESSOR_ADVISORY_LOCK_KEY
      );
    }

    const logs: RetentionPurgeLog[] = [];
    try {
      const orgs = targetOrgId
        ? (() => {
            const found = this.orgService.getOrganizationById(targetOrgId);
            return found ? [found] : [];
          })()
        : this.orgService.listOrganizations();

      for (const org of orgs) {
        const retentionDays = org.dataRetentionDays ?? 90;
        const cutoffTimestamp = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);

        const expiredFromDb = await this.sessionService
          .getRepo()
          .findExpiredSessionsForRetention(org.id, cutoffTimestamp);

        const expiredIds = new Set<string>(expiredFromDb.map((s) => s.id));

        // Also check cached sessions in memory in case a non-DB fixture exists
        for (const cached of this.sessionService.listSessionsForOrg(org.id)) {
          const activityTs = new Date(
            cached.submittedAt ?? cached.updatedAt ?? cached.createdAt
          ).getTime();
          const expiresTs = new Date(cached.expiresAt).getTime();
          const isTerminalStatus =
            cached.status === "SUBMITTED" ||
            cached.status === "GRACE_PERIOD" ||
            cached.status === "TERMINATED";
          if (
            activityTs < cutoffTimestamp.getTime() &&
            (isTerminalStatus || expiresTs < cutoffTimestamp.getTime())
          ) {
            expiredIds.add(cached.id);
          }
        }

        let purgedSessionsCount = 0;
        for (const sessionId of expiredIds) {
          try {
            const res = await this.sessionService.deleteSessionData(sessionId);
            if (res.recordsDeleted.session) {
              purgedSessionsCount += 1;
            }
          } catch (err) {
            console.error(
              `[DataRetentionProcessor] Failed to purge expired session '${sessionId}':`,
              err
            );
          }
        }

        if (purgedSessionsCount > 0 || triggeredBy === "manual_admin") {
          const logEntry: RetentionPurgeLog = {
            id: `rpurge_${crypto.randomBytes(6).toString("hex")}_${Date.now()}`,
            organizationId: org.id,
            retentionDays,
            purgedSessionsCount,
            cutoffTimestamp,
            triggeredBy,
            executedAt: new Date(),
          };
          await this.complianceRepo.createRetentionPurgeLog(logEntry);
          logs.push(logEntry);
        }
      }
    } catch (err) {
      console.error("[DataRetentionProcessor] Sweep cycle error:", err);
      throw err;
    } finally {
      if (sweepScopedLock) {
        await sweepScopedLock.release();
      }
      this.isSweeping = false;
    }

    return logs;
  }
}
