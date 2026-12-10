import { desc, eq } from "drizzle-orm";
import { getDb, type AppDatabase } from "../db/connection.js";
import { disclosureReceipts, retentionPurgeLogs } from "../db/schema.js";
import type {
  DisclosedAiSectionMode,
  DisclosureReceipt,
  RetentionPurgeLog,
  TaskAIPolicyMode,
} from "@ai-copilot/contracts";

export class ComplianceRepository {
  constructor(private dbProvider: () => Promise<AppDatabase> = getDb) {}

  public async createDisclosureReceipt(receipt: DisclosureReceipt): Promise<DisclosureReceipt> {
    const db = await this.dbProvider();
    await db.insert(disclosureReceipts).values({
      id: receipt.id,
      organizationId: receipt.organizationId,
      invitationId: receipt.invitationId,
      sessionId: receipt.sessionId ?? null,
      candidateEmail: receipt.candidateEmail,
      candidateName: receipt.candidateName,
      policyVersionId: receipt.policyVersionId,
      disclosedAiMode: receipt.disclosedAiMode,
      disclosedAiModes: receipt.disclosedAiModes ?? null,
      employerHumanReviewNotice: receipt.employerHumanReviewNotice,
      employerNoticeHash: receipt.employerNoticeHash,
      receiptSignature: receipt.receiptSignature,
      consentedAt: receipt.consentedAt,
      createdAt: receipt.createdAt,
    });
    return receipt;
  }

  public async findDisclosureReceiptBySessionId(
    sessionId: string
  ): Promise<DisclosureReceipt | null> {
    const db = await this.dbProvider();
    const rows = await db
      .select()
      .from(disclosureReceipts)
      .where(eq(disclosureReceipts.sessionId, sessionId))
      .limit(1);
    if (rows.length === 0 || !rows[0]) return null;
    return this.mapDisclosureReceipt(rows[0]);
  }

  public async findDisclosureReceiptByInvitationId(
    invitationId: string
  ): Promise<DisclosureReceipt | null> {
    const db = await this.dbProvider();
    const rows = await db
      .select()
      .from(disclosureReceipts)
      .where(eq(disclosureReceipts.invitationId, invitationId))
      .limit(1);
    if (rows.length === 0 || !rows[0]) return null;
    return this.mapDisclosureReceipt(rows[0]);
  }

  public async listDisclosureReceiptsByOrg(orgId: string): Promise<DisclosureReceipt[]> {
    const db = await this.dbProvider();
    const rows = await db
      .select()
      .from(disclosureReceipts)
      .where(eq(disclosureReceipts.organizationId, orgId))
      .orderBy(desc(disclosureReceipts.consentedAt));
    return rows.map((row) => this.mapDisclosureReceipt(row));
  }

  public async deleteDisclosureReceiptsBySessionId(sessionId: string): Promise<number> {
    const db = await this.dbProvider();
    const rows = await db
      .delete(disclosureReceipts)
      .where(eq(disclosureReceipts.sessionId, sessionId))
      .returning();
    return rows.length;
  }

  public async createRetentionPurgeLog(log: RetentionPurgeLog): Promise<RetentionPurgeLog> {
    const db = await this.dbProvider();
    await db.insert(retentionPurgeLogs).values({
      id: log.id,
      organizationId: log.organizationId,
      retentionDays: log.retentionDays,
      purgedSessionsCount: log.purgedSessionsCount,
      cutoffTimestamp: log.cutoffTimestamp,
      triggeredBy: log.triggeredBy,
      executedAt: log.executedAt,
    });
    return log;
  }

  public async listRetentionPurgeLogsByOrg(
    orgId: string,
    limit = 25
  ): Promise<RetentionPurgeLog[]> {
    const db = await this.dbProvider();
    const rows = await db
      .select()
      .from(retentionPurgeLogs)
      .where(eq(retentionPurgeLogs.organizationId, orgId))
      .orderBy(desc(retentionPurgeLogs.executedAt))
      .limit(limit);
    return rows.map((row) => ({
      id: row.id,
      organizationId: row.organizationId,
      retentionDays: row.retentionDays,
      purgedSessionsCount: row.purgedSessionsCount,
      cutoffTimestamp: new Date(row.cutoffTimestamp),
      triggeredBy: row.triggeredBy as RetentionPurgeLog["triggeredBy"],
      executedAt: new Date(row.executedAt),
    }));
  }

  private mapDisclosureReceipt(row: typeof disclosureReceipts.$inferSelect): DisclosureReceipt {
    return {
      id: row.id,
      organizationId: row.organizationId,
      invitationId: row.invitationId,
      ...(row.sessionId ? { sessionId: row.sessionId } : {}),
      candidateEmail: row.candidateEmail,
      candidateName: row.candidateName,
      policyVersionId: row.policyVersionId,
      disclosedAiMode: row.disclosedAiMode as TaskAIPolicyMode,
      ...(row.disclosedAiModes
        ? { disclosedAiModes: row.disclosedAiModes as DisclosedAiSectionMode[] }
        : {}),
      employerHumanReviewNotice: row.employerHumanReviewNotice,
      employerNoticeHash: row.employerNoticeHash,
      receiptSignature: row.receiptSignature,
      consentedAt: new Date(row.consentedAt),
      createdAt: new Date(row.createdAt),
    };
  }
}
