import crypto from "node:crypto";
import type {
  CandidateInvitation,
  CreateInvitationRequest,
  DisclosedAiSectionMode,
  DisclosureReceipt,
  TaskAIPolicyMode,
  VerifyInvitationResponse,
  AcceptInvitationResponse,
} from "@ai-copilot/contracts";
import { scrubTaskForCandidate, SessionState, normalizeSessionState } from "@ai-copilot/contracts";
import type { AssessmentTemplateService } from "./template.js";
import type { OrganizationService } from "./organization.js";
import type { AuthService } from "./auth.js";
import type { AssessmentSessionService } from "./session.js";
import type { AssessmentVersioningService } from "./versioning.js";
import { InvitationRepository } from "../repositories/invitation.repo.js";
import { ComplianceRepository } from "../repositories/compliance.repo.js";
import type { EmailDeliveryService } from "./email.js";

function extractDisclosedAiModes(snapshot: {
  title: string;
  tasks?:
    | Array<{
        id: string;
        title: string;
        aiPolicy?:
          | {
              mode?: string | undefined;
              candidateDisclosure?: string | undefined;
              disclosureNotice?: string | undefined;
            }
          | undefined;
      }>
    | undefined;
}): DisclosedAiSectionMode[] {
  if (!snapshot.tasks || snapshot.tasks.length === 0) {
    return [
      {
        taskId: "default",
        title: snapshot.title,
        mode: "full_copilot",
        candidateDisclosure: "Company-managed AI copilot active.",
      },
    ];
  }
  return snapshot.tasks.map((t) => {
    const mode = (t.aiPolicy?.mode ?? "full_copilot") as TaskAIPolicyMode;
    return {
      taskId: t.id,
      title: t.title,
      mode,
      candidateDisclosure:
        t.aiPolicy?.candidateDisclosure ??
        t.aiPolicy?.disclosureNotice ??
        `AI Policy Mode: ${mode}`,
    };
  });
}

export class InvitationNotFoundError extends Error {
  constructor(message = "Candidate invitation not found") {
    super(message);
    this.name = "InvitationNotFoundError";
  }
}

export class InvitationExpiredError extends Error {
  constructor(message = "Candidate invitation has expired") {
    super(message);
    this.name = "InvitationExpiredError";
  }
}

export class InvitationInvalidStateError extends Error {
  constructor(message = "Candidate invitation is not in a valid state") {
    super(message);
    this.name = "InvitationInvalidStateError";
  }
}

export class CandidateInvitationService {
  // Key: invitationId -> CandidateInvitation
  private invitationsById = new Map<string, CandidateInvitation>();
  // Key: token -> invitationId
  private tokenToId = new Map<string, string>();
  // Key: orgId -> Set<invitationId>
  private orgInvitations = new Map<string, Set<string>>();
  // Key: sessionId -> DisclosureReceipt (LOOP 14.0.1)
  private receiptsBySessionId = new Map<string, DisclosureReceipt>();
  private pendingWrites = new Set<Promise<unknown>>();
  private repo: InvitationRepository;
  private complianceRepo: ComplianceRepository;
  private signingSecret: string;
  private versioningService?: AssessmentVersioningService;

  constructor(
    private templateService: AssessmentTemplateService,
    private orgService: OrganizationService,
    private authService: AuthService,
    private sessionService?: AssessmentSessionService,
    private emailService?: EmailDeliveryService,
    private baseUrl?: string,
    repo?: InvitationRepository,
    complianceRepo?: ComplianceRepository,
    signingSecret?: string
  ) {
    this.repo = repo ?? new InvitationRepository();
    this.complianceRepo = complianceRepo ?? new ComplianceRepository();
    if (signingSecret) {
      this.signingSecret = signingSecret;
    } else if (process.env.JWT_SECRET) {
      this.signingSecret = process.env.JWT_SECRET;
    } else if (process.env.NODE_ENV === "test") {
      this.signingSecret = crypto.randomBytes(32).toString("hex");
    } else {
      throw new Error(
        "CandidateInvitationService requires signingSecret or JWT_SECRET outside NODE_ENV=test."
      );
    }
  }

  private trackWrite<T>(promise: Promise<T>): Promise<T> {
    const tracked = promise.finally(() => {
      this.pendingWrites.delete(tracked);
    });
    this.pendingWrites.add(tracked);
    return tracked;
  }

  public async flush(): Promise<void> {
    if (this.pendingWrites.size === 0) return;
    await Promise.allSettled(Array.from(this.pendingWrites));
  }

  public setVersioningService(versioningService: AssessmentVersioningService): void {
    this.versioningService = versioningService;
  }

  public getComplianceRepo(): ComplianceRepository {
    return this.complianceRepo;
  }

  public getDisclosureReceiptBySessionId(sessionId: string): DisclosureReceipt | undefined {
    return this.receiptsBySessionId.get(sessionId);
  }

  public async loadFromDatabase(orgId?: string): Promise<void> {
    try {
      if (orgId) {
        const list = await this.repo.listByOrg(orgId);
        let orgSet = this.orgInvitations.get(orgId);
        if (!orgSet) {
          orgSet = new Set();
          this.orgInvitations.set(orgId, orgSet);
        }
        for (const inv of list) {
          this.invitationsById.set(inv.id, inv);
          this.tokenToId.set(inv.invitationToken, inv.id);
          orgSet.add(inv.id);
        }
      }
    } catch (err) {
      console.error("[CandidateInvitationService] Failed to load from database:", err);
    }
  }

  public async createInvitation(
    req: CreateInvitationRequest,
    invitedByMemberId?: string
  ): Promise<CandidateInvitation> {
    const org = this.orgService.getOrganizationById(req.organizationId);
    if (!org) {
      throw new Error(`Organization '${req.organizationId}' does not exist`);
    }

    const template = this.templateService.getTemplateById(req.organizationId, req.templateId);
    if (!template) {
      throw new Error(`Assessment template '${req.templateId}' does not exist in organization`);
    }

    const invitationId = "inv_" + crypto.randomBytes(6).toString("hex") + "_" + Date.now();
    const invitationToken = crypto.randomBytes(32).toString("hex");

    const expiresInDays = req.expiresInDays ?? 7;
    const expiresAt = new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000);
    const now = new Date();

    const invitation: CandidateInvitation = {
      id: invitationId,
      organizationId: req.organizationId,
      templateId: req.templateId,
      versionId: req.versionId,
      candidateEmail: req.candidateEmail.toLowerCase().trim(),
      candidateName: req.candidateName.trim(),
      invitationToken,
      status: "pending",
      accommodationMultiplier: req.accommodationMultiplier ?? 1,
      ...(req.accommodationNote ? { accommodationNote: req.accommodationNote } : {}),
      expiresAt,
      invitedByMemberId,
      createdAt: now,
    };

    // Durable write-through to PostgreSQL before registering in memory
    await this.repo.create(invitation);

    this.invitationsById.set(invitationId, invitation);
    this.tokenToId.set(invitationToken, invitationId);

    let orgSet = this.orgInvitations.get(req.organizationId);
    if (!orgSet) {
      orgSet = new Set();
      this.orgInvitations.set(req.organizationId, orgSet);
    }
    orgSet.add(invitationId);

    // Transactional candidate invitation email dispatch (non-blocking SMTP notification)
    const baseUrl = this.baseUrl || process.env.APP_BASE_URL || "http://localhost:5173";
    const assessmentUrl = `${baseUrl}/?invite=${invitationToken}`;

    if (this.emailService) {
      this.emailService
        .sendCandidateInvitation({
          to: invitation.candidateEmail,
          candidateName: invitation.candidateName,
          organizationName: org.name,
          roleTitle: template.targetRole || "Software Engineer",
          challengeTitle: template.title,
          assessmentUrl,
          durationMinutes: template.attemptDurationMinutes ?? template.durationMinutes ?? 90,
          deadlineDays: expiresInDays,
        })
        .catch((err) => {
          console.error("[CandidateInvitationService] Invitation email dispatch error:", err);
        });
    }

    return invitation;
  }

  public getInvitationByToken(token: string): CandidateInvitation {
    const invitationId = this.tokenToId.get(token);
    if (!invitationId) {
      throw new InvitationNotFoundError("Invalid invitation link or token");
    }

    const invitation = this.invitationsById.get(invitationId);
    if (!invitation) {
      throw new InvitationNotFoundError("Invitation not found");
    }

    if (new Date() > new Date(invitation.expiresAt) && invitation.status === "pending") {
      invitation.status = "expired";
      throw new InvitationExpiredError("This candidate assessment invitation has expired");
    }

    if (invitation.status === "revoked") {
      throw new InvitationInvalidStateError("This assessment invitation has been revoked by the company");
    }

    return invitation;
  }

  public verifyInvitation(token: string): VerifyInvitationResponse {
    const invitation = this.getInvitationByToken(token);

    if (invitation.sessionId && this.sessionService && invitation.status !== "completed") {
      try {
        const session = this.sessionService.getSession(invitation.sessionId);
        if (normalizeSessionState(session.status) === SessionState.SUBMITTED) {
          invitation.status = "completed";
          this.repo.update(invitation.id, { status: "completed" }).catch(() => { });
        }
      } catch {
        // ignore
      }
    }

    const org = this.orgService.getOrganizationById(invitation.organizationId);
    let snapshot: ReturnType<AssessmentTemplateService["getTemplateById"]> | ReturnType<AssessmentVersioningService["getSnapshotForSession"]>["snapshot"] | undefined;
    if (this.versioningService) {
      try {
        snapshot = this.versioningService.getSnapshotForSession(
          {
            organizationId: invitation.organizationId,
            templateId: invitation.templateId,
            versionId: invitation.versionId,
          },
          this.templateService
        ).snapshot;
      } catch {
        snapshot = undefined;
      }
    } else {
      snapshot = this.templateService.getTemplateById(
        invitation.organizationId,
        invitation.templateId
      );
    }

    if (!snapshot || !org) {
      throw new InvitationNotFoundError("Associated assessment challenge or organization not found");
    }

    const tasks = (snapshot.tasks && snapshot.tasks.length > 0 ? snapshot.tasks : []).map(scrubTaskForCandidate);
    const disclosedAiModes = extractDisclosedAiModes(snapshot);
    const disclosedAiMode: TaskAIPolicyMode = disclosedAiModes[0]?.mode ?? "full_copilot";
    const policyVersionId = invitation.versionId
      ? `${invitation.templateId}:${invitation.versionId}`
      : `${invitation.templateId}:v1`;
    const employerHumanReviewNotice = `All technical assessment submissions and AI interaction transcripts conducted for ${org.name} undergo mandatory human reviewer evaluation before any hiring decision is made (EU AI Act Article 50).`;
    const baseDuration = snapshot.attemptDurationMinutes ?? snapshot.durationMinutes ?? 90;
    const multiplier = invitation.accommodationMultiplier ?? 1;
    const effectiveAttemptDurationMinutes = Math.round(baseDuration * multiplier);

    return {
      invitation,
      templateTitle: snapshot.title,
      templateDescription: snapshot.description,
      targetRole: snapshot.targetRole,
      difficulty: snapshot.difficulty,
      durationMinutes: Math.round(snapshot.durationMinutes * multiplier),
      attemptDurationMinutes: effectiveAttemptDurationMinutes,
      submissionDeadlineDays: snapshot.submissionDeadlineDays ?? 7,
      tasks,
      toolPolicy: snapshot.toolPolicy,
      organizationName: org.name,
      disclosedAiMode,
      disclosedAiModes,
      policyVersionId,
      employerHumanReviewNotice,
    };
  }

  public async acceptInvitation(token: string): Promise<AcceptInvitationResponse> {
    const invitation = this.getInvitationByToken(token);

    if (invitation.status === "completed") {
      throw new InvitationInvalidStateError("This assessment session has already been completed and submitted");
    }

    if (invitation.sessionId && this.sessionService) {
      try {
        const session = this.sessionService.getSession(invitation.sessionId);
        if (normalizeSessionState(session.status) === SessionState.SUBMITTED) {
          invitation.status = "completed";
          await this.repo.update(invitation.id, { status: "completed" });
          throw new InvitationInvalidStateError("This assessment session has already been completed and submitted");
        }
      } catch (err) {
        if (err instanceof InvitationInvalidStateError) throw err;
      }
    }

    let template: ReturnType<AssessmentTemplateService["getTemplateById"]> | ReturnType<AssessmentVersioningService["getSnapshotForSession"]>["snapshot"] | undefined;
    if (this.versioningService) {
      try {
        template = this.versioningService.getSnapshotForSession(
          {
            organizationId: invitation.organizationId,
            templateId: invitation.templateId,
            versionId: invitation.versionId,
          },
          this.templateService
        ).snapshot;
      } catch {
        template = undefined;
      }
    } else {
      template = this.templateService.getTemplateById(
        invitation.organizationId,
        invitation.templateId
      );
    }

    if (!template) {
      throw new InvitationNotFoundError("Assessment challenge template not found");
    }

    const org = this.orgService.getOrganizationById(invitation.organizationId);
    const tasks = (template.tasks && template.tasks.length > 0 ? template.tasks : []).map(scrubTaskForCandidate);
    const baseDurationMinutes = template.attemptDurationMinutes ?? template.durationMinutes ?? 90;
    const multiplier = invitation.accommodationMultiplier ?? 1;
    const durationMinutes = Math.round(baseDurationMinutes * multiplier);
    const now = new Date();

    const disclosedAiModes = extractDisclosedAiModes(template);
    const disclosedAiMode: TaskAIPolicyMode = disclosedAiModes[0]?.mode ?? "full_copilot";
    const serializedModes = JSON.stringify(disclosedAiModes);
    const policyVersionId = invitation.versionId
      ? `${invitation.templateId}:${invitation.versionId}`
      : `${invitation.templateId}:v1`;
    const employerHumanReviewNotice = `All technical assessment submissions and AI interaction transcripts conducted for ${org?.name ?? "Employer"} undergo mandatory human reviewer evaluation before any hiring decision is made (EU AI Act Article 50).`;

    // Provision candidate session & cryptographic AI disclosure receipt if not already created
    let sessionId = invitation.sessionId;
    let disclosureReceipt: DisclosureReceipt | undefined = sessionId
      ? this.receiptsBySessionId.get(sessionId)
      : undefined;

    if (!sessionId) {
      const receiptId = "drcpt_" + crypto.randomBytes(8).toString("hex") + "_" + Date.now();
      if (this.sessionService) {
        const session = await this.sessionService.createSession({
          organizationId: invitation.organizationId,
          templateId: invitation.templateId,
          versionId: invitation.versionId,
          invitationId: invitation.id,
          candidateEmail: invitation.candidateEmail,
          candidateName: invitation.candidateName,
          durationMinutes: baseDurationMinutes,
          accommodationMultiplier: multiplier,
          disclosureReceiptId: receiptId,
        });
        sessionId = session.id;
      } else {
        sessionId = "sess_" + crypto.randomBytes(8).toString("hex") + "_" + Date.now();
      }

      const employerNoticeHash = crypto
        .createHash("sha256")
        .update(`${invitation.organizationId}|${policyVersionId}|${serializedModes}|${employerHumanReviewNotice}`)
        .digest("hex");
      const consentedAt = now;
      const receiptSignature = crypto
        .createHmac("sha256", this.signingSecret)
        .update(
          `${receiptId}|${invitation.id}|${sessionId}|${invitation.candidateEmail}|${policyVersionId}|${serializedModes}|${employerNoticeHash}|${consentedAt.toISOString()}`
        )
        .digest("hex");

      disclosureReceipt = {
        id: receiptId,
        organizationId: invitation.organizationId,
        invitationId: invitation.id,
        sessionId,
        candidateEmail: invitation.candidateEmail,
        candidateName: invitation.candidateName,
        policyVersionId,
        disclosedAiMode,
        disclosedAiModes,
        employerHumanReviewNotice,
        employerNoticeHash,
        receiptSignature,
        consentedAt,
        createdAt: now,
      };
      await this.complianceRepo.createDisclosureReceipt(disclosureReceipt);
      this.receiptsBySessionId.set(sessionId, disclosureReceipt);
    }

    const candidateToken = this.authService.createCandidateToken({
      candidateId: invitation.candidateName,
      candidateEmail: invitation.candidateEmail,
      organizationId: invitation.organizationId,
      sessionId,
      validitySeconds: durationMinutes * 60,
    });

    // Durable write-through to PostgreSQL before updating in-memory state
    const nextAcceptedAt = invitation.acceptedAt ?? now;
    const nextStartedAt = invitation.startedAt ?? now;
    await this.repo.update(invitation.id, {
      status: "started",
      sessionId,
      acceptedAt: nextAcceptedAt,
      startedAt: nextStartedAt,
    });

    invitation.status = "started";
    invitation.sessionId = sessionId;
    invitation.acceptedAt = nextAcceptedAt;
    invitation.startedAt = nextStartedAt;

    let session: any = null;
    if (sessionId && this.sessionService) {
      try {
        session = this.sessionService.getSession(sessionId);
      } catch {
        // session not indexed in memory
      }
    }

    const sessionStartedAt = session?.startedAt
      ? new Date(session.startedAt)
      : nextStartedAt;
    const sessionExpiresAt = session?.expiresAt
      ? new Date(session.expiresAt)
      : new Date(sessionStartedAt.getTime() + durationMinutes * 60 * 1000);
    const isSubmitted = session?.status
      ? normalizeSessionState(session.status) === SessionState.SUBMITTED
      : false;
    const remainingSeconds = isSubmitted
      ? 0
      : Math.max(0, Math.ceil((sessionExpiresAt.getTime() - Date.now()) / 1000));

    return {
      invitation,
      sessionId,
      candidateToken: candidateToken.token,
      templateId: invitation.templateId,
      starterCode: template.starterCode,
      verificationTestCode: template.verificationTestCode,
      toolPolicy: template.toolPolicy,
      durationMinutes: session?.durationMinutes ?? durationMinutes,
      attemptDurationMinutes: session?.durationMinutes ?? durationMinutes,
      submissionDeadlineDays: template.submissionDeadlineDays ?? 7,
      tasks,
      expiresAt: sessionExpiresAt.toISOString(),
      startedAt: sessionStartedAt.toISOString(),
      remainingSeconds,
      status: session?.status || invitation.status,
      isSubmitted,
      ...(disclosureReceipt ? { disclosureReceipt } : {}),
    };
  }

  public async acceptInvitationAsync(token: string): Promise<AcceptInvitationResponse> {
    const response = await this.acceptInvitation(token);
    if (!response.disclosureReceipt) {
      const dbReceipt = await this.complianceRepo
        .findDisclosureReceiptBySessionId(response.sessionId);
      if (dbReceipt) {
        this.receiptsBySessionId.set(response.sessionId, dbReceipt);
        return { ...response, disclosureReceipt: dbReceipt };
      }
    }
    return response;
  }

  public listInvitations(organizationId: string): CandidateInvitation[] {
    const orgSet = this.orgInvitations.get(organizationId);
    if (!orgSet) return [];

    const list: CandidateInvitation[] = [];
    const now = new Date();

    for (const id of orgSet) {
      const inv = this.invitationsById.get(id);
      if (inv) {
        if (now > new Date(inv.expiresAt) && inv.status === "pending") {
          inv.status = "expired";
        }
        list.push(inv);
      }
    }

    return list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  public async revokeInvitation(organizationId: string, invitationId: string): Promise<CandidateInvitation> {
    const invitation = this.invitationsById.get(invitationId);
    if (!invitation || invitation.organizationId !== organizationId) {
      throw new InvitationNotFoundError(`Invitation '${invitationId}' not found`);
    }

    await this.repo.update(invitationId, { status: "revoked" });
    invitation.status = "revoked";
    return invitation;
  }

  public async markInvitationCompleted(invitationId: string): Promise<void> {
    const invitation = this.invitationsById.get(invitationId);
    if (!invitation) return;
    await this.repo.update(invitationId, { status: "completed" });
    invitation.status = "completed";
  }

  public getInvitationBySessionId(sessionId: string): CandidateInvitation | undefined {
    for (const inv of this.invitationsById.values()) {
      if (inv.sessionId === sessionId) return inv;
    }
    return undefined;
  }

  public redactBySessionId(sessionId: string): number {
    this.receiptsBySessionId.delete(sessionId);
    let redactedCount = 0;
    for (const [id, inv] of this.invitationsById.entries()) {
      if (inv.sessionId === sessionId) {
        this.tokenToId.delete(inv.invitationToken);
        const invalidatedToken = `redacted_${crypto.randomBytes(16).toString("hex")}`;
        const redactedInv: CandidateInvitation = {
          ...inv,
          candidateEmail: `erased-${sessionId.slice(-10)}@redacted.invalid`,
          candidateName: "[REDACTED]",
          invitationToken: invalidatedToken,
        };
        delete redactedInv.accommodationNote;
        this.invitationsById.set(id, redactedInv);
        redactedCount += 1;
      }
    }
    return redactedCount;
  }
}

