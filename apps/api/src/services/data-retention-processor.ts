import crypto from "node:crypto";
import type { RetentionPurgeLog } from "@ai-copilot/contracts";
import type { OrganizationService } from "./organization.js";
import type { AssessmentSessionService } from "./session.js";
import { ComplianceRepository } from "../repositories/compliance.repo.js";

export interface DataRetentionOptions {
  sweepIntervalMs?: number;
  enabled?: boolean;
}

export class DataRetentionProcessor {
  private timer: NodeJS.Timeout | null = null;
  private isSweeping = false;
  private readonly sweepIntervalMs: number;
  private readonly enabled: boolean;
  private readonly complianceRepo: ComplianceRepository;

  constructor(
    private readonly orgService: OrganizationService,
    private readonly sessionService: AssessmentSessionService,
    complianceRepo?: ComplianceRepository,
    options: DataRetentionOptions = {}
  ) {
    this.complianceRepo = complianceRepo ?? new ComplianceRepository();
    this.sweepIntervalMs = options.sweepIntervalMs ?? 60 * 60 * 1000;
    this.enabled = options.enabled ?? true;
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
    } finally {
      this.isSweeping = false;
    }

    return logs;
  }
}
