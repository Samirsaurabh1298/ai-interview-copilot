import crypto from "node:crypto";
import {
  type AssessmentSession,
  type CreateSessionRequest,
  type SessionHeartbeatResponse,
  type UpdateWorkspaceRequest,
  type SubmitSessionRequest,
  SessionState,
  normalizeSessionState,
  transitionSessionState,
  InvalidStateTransitionError,
  SessionLockedError,
} from "@ai-copilot/contracts";
import type { AssessmentTemplateService } from "./template.js";
import type { AssessmentVersioningService } from "./versioning.js";
import type { OrganizationService } from "./organization.js";
import type { AIUsageGatewayService } from "./gateway.js";
import type { SessionEventsService } from "./session-events.js";
import { SessionRepository } from "../repositories/session.repo.js";
import { InvitationRepository } from "../repositories/invitation.repo.js";
import { ComplianceRepository } from "../repositories/compliance.repo.js";

import {
  SessionNotFoundError,
  SessionExpiredError,
  SessionInvalidStateError,
  SessionStaleRevisionError,
  MutationIdConflictError,
} from "./session-errors.js";

export * from "./session-errors.js";
export { computeCanonicalRequestHash } from "../repositories/session.repo.js";

export class AssessmentSessionService {
  // Key: sessionId -> AssessmentSession
  private sessions = new Map<string, AssessmentSession>();
  // Key: orgId -> Set<sessionId>
  private sessionsByOrg = new Map<string, Set<string>>();
  private repo: SessionRepository;
  private invitationRepo: InvitationRepository;
  private complianceRepo: ComplianceRepository;
  private invitationService?: { redactBySessionId(sessionId: string): number };
  private versioningService?: AssessmentVersioningService;
  private eventsService?: SessionEventsService | undefined;

  constructor(
    private templateService: AssessmentTemplateService,
    private orgService: OrganizationService,
    private gateway: AIUsageGatewayService,
    eventsService?: SessionEventsService,
    repo?: SessionRepository,
    invitationRepo?: InvitationRepository,
    complianceRepo?: ComplianceRepository
  ) {
    this.eventsService = eventsService;
    this.repo = repo ?? new SessionRepository();
    this.invitationRepo = invitationRepo ?? new InvitationRepository();
    this.complianceRepo = complianceRepo ?? new ComplianceRepository();
  }

  public getRepo(): SessionRepository {
    return this.repo;
  }

  public setEventsService(eventsService: SessionEventsService): void {
    this.eventsService = eventsService;
  }

  public setInvitationService(invitationService: { redactBySessionId(sessionId: string): number }): void {
    this.invitationService = invitationService;
  }

  public setVersioningService(versioningService: AssessmentVersioningService): void {
    this.versioningService = versioningService;
  }

  public async loadFromDatabase(orgId?: string): Promise<void> {
    try {
      const list = orgId ? await this.repo.listByOrg(orgId) : await this.repo.listAll();
      for (const s of list) {
        this.sessions.set(s.id, s);
        let orgSet = this.sessionsByOrg.get(s.organizationId);
        if (!orgSet) {
          orgSet = new Set();
          this.sessionsByOrg.set(s.organizationId, orgSet);
        }
        orgSet.add(s.id);
        this.gateway.initializeSession(
          s.id,
          s.toolPolicy,
          s.startedAt,
          s.consumedAiBudgetUsd
        );
      }
    } catch (err) {
      console.error("[AssessmentSessionService] Failed to load from database:", err);
    }
  }

  public async createSession(req: CreateSessionRequest): Promise<AssessmentSession> {
    const org = this.orgService.getOrganizationById(req.organizationId);
    if (!org) {
      throw new Error(`Organization '${req.organizationId}' does not exist`);
    }

    const template = this.versioningService
      ? this.versioningService.getSnapshotForSession(
          {
            organizationId: req.organizationId,
            templateId: req.templateId,
            versionId: req.versionId,
          },
          this.templateService
        ).snapshot
      : this.templateService.getTemplateById(req.organizationId, req.templateId);
    if (!template) {
      throw new Error(`Assessment template '${req.templateId}' does not exist in organization`);
    }

    const liveTemplateMeta = this.templateService.getTemplateById(req.organizationId, req.templateId);
    const sessionId = "sess_" + crypto.randomBytes(8).toString("hex") + "_" + Date.now();
    const baseDurationMinutes = req.durationMinutes ?? template.attemptDurationMinutes ?? template.durationMinutes;
    const accommodationMultiplier = req.accommodationMultiplier ?? 1;
    const accommodationApplied = accommodationMultiplier > 1;
    const durationMinutes = Math.round(baseDurationMinutes * accommodationMultiplier);
    const gracePeriodSeconds = 60; // 60 seconds grace period for network latency on final submit
    const startedAt = new Date();
    const expiresAt = new Date(startedAt.getTime() + durationMinutes * 60 * 1000);
    const customBudget =
      req.customAiBudgetUsd ??
      liveTemplateMeta?.defaultAiBudgetUsd ??
      template.toolPolicy.maxBudgetUsd ??
      0.25;

    const toolPolicy = {
      ...template.toolPolicy,
      maxBudgetUsd: customBudget,
      timeLimitSeconds: durationMinutes * 60,
    };

    const session: AssessmentSession = {
      id: sessionId,
      organizationId: req.organizationId,
      templateId: req.templateId,
      versionId: req.versionId,
      invitationId: req.invitationId,
      candidateEmail: req.candidateEmail.toLowerCase().trim(),
      candidateName: req.candidateName.trim(),
      status: SessionState.ACTIVE,
      stateVersion: 1,
      lastPersistedRevision: 0,
      startedAt,
      expiresAt,
      totalPausedMs: 0,
      durationMinutes,
      gracePeriodSeconds,
      accommodationMultiplier,
      accommodationApplied,
      ...(req.disclosureReceiptId ? { disclosureReceiptId: req.disclosureReceiptId } : {}),
      allocatedAiBudgetUsd: customBudget,
      consumedAiBudgetUsd: 0,
      toolPolicy,
      workspaceSnapshot: {
        currentCode: template.starterCode,
        ...(template.tasks && template.tasks[0]?.id
          ? { activeTaskId: template.tasks[0].id }
          : {}),
        lastSavedAt: startedAt,
        revision: 0,
      },
      createdAt: startedAt,
      updatedAt: startedAt,
    };

    // Durable write-through to PostgreSQL before registering in memory
    await this.repo.create(session);

    this.sessions.set(sessionId, session);

    let orgSet = this.sessionsByOrg.get(req.organizationId);
    if (!orgSet) {
      orgSet = new Set();
      this.sessionsByOrg.set(req.organizationId, orgSet);
    }
    orgSet.add(sessionId);

    // Initialize Gateway with strict budget and time boundaries
    this.gateway.initializeSession(sessionId, toolPolicy, startedAt, 0);

    if (accommodationApplied) {
      await this.eventsService?.recordEventDirect(sessionId, "accommodation_applied", {
        accommodation_applied: true,
        accommodationMultiplier,
        baseDurationMinutes,
        effectiveDurationMinutes: durationMinutes,
      });
    }

    return session;
  }

  public getSession(sessionId: string): AssessmentSession {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new SessionNotFoundError(`Session '${sessionId}' not found`);
    }

    // Dynamic state transition based on server wall-clock
    this.checkAndUpdateExpiration(session);
    return session;
  }

  public async heartbeat(sessionId: string): Promise<SessionHeartbeatResponse> {
    const session = await this.getSessionAsync(sessionId);
    const now = Date.now();
    const isPaused = session.status === SessionState.PAUSED;
    const isSubmitted = session.status === SessionState.SUBMITTED;
    const isTerminated = session.status === SessionState.TERMINATED;

    let remainingSeconds = 0;
    if (isSubmitted || isTerminated) {
      remainingSeconds = 0;
    } else if (isPaused && session.pausedAt) {
      // When paused, remainingSeconds is frozen at the exact moment of pause
      const pauseAtMs = new Date(session.pausedAt).getTime();
      const expiresAtMs = new Date(session.expiresAt).getTime();
      remainingSeconds = Math.max(0, Math.ceil((expiresAtMs - pauseAtMs) / 1000));
    } else if (session.status === SessionState.GRACE_PERIOD || session.status === SessionState.FINALIZING) {
      remainingSeconds = 0;
    } else {
      const expiresAtMs = new Date(session.expiresAt).getTime();
      remainingSeconds = Math.max(0, Math.ceil((expiresAtMs - now) / 1000));
    }

    const expiresAtMs = new Date(session.expiresAt).getTime();
    const isExpired =
      !isPaused &&
      !isSubmitted &&
      (session.status === SessionState.GRACE_PERIOD ||
        session.status === SessionState.FINALIZING ||
        remainingSeconds <= 0);
    const inGracePeriod = !isPaused && !isSubmitted && session.status === SessionState.GRACE_PERIOD;

    const budgetStatus = this.gateway.getBudgetStatus(sessionId);
    session.consumedAiBudgetUsd = budgetStatus.consumedBudgetUsd;

    return {
      sessionId,
      status: session.status,
      remainingSeconds,
      isExpired,
      inGracePeriod,
      isPaused,
      pauseReason: session.pauseReason,
      consumedBudgetUsd: budgetStatus.consumedBudgetUsd,
      remainingBudgetUsd: budgetStatus.remainingBudgetUsd,
      budgetWarning: budgetStatus.isWarningTriggered,
      serverTimestamp: new Date(now).toISOString(),
    };
  }

  public async getSessionAsync(sessionId: string): Promise<AssessmentSession> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new SessionNotFoundError(`Session '${sessionId}' not found`);
    }
    await this.checkAndUpdateExpirationAsync(session);
    return session;
  }

  public async assertCanCodeAsync(sessionId: string): Promise<AssessmentSession> {
    const session = await this.getSessionAsync(sessionId);

    if (session.status === SessionState.PAUSED) {
      throw new SessionInvalidStateError("Workspace is temporarily locked: assessment session has been paused by the proctor");
    }

    if (session.status === SessionState.SUBMITTED) {
      throw new SessionInvalidStateError("Cannot modify workspace: candidate assessment is already submitted");
    }

    if (session.status === SessionState.TERMINATED) {
      throw new SessionInvalidStateError("Cannot modify workspace: candidate session was terminated");
    }

    if (session.status === SessionState.FINALIZING) {
      throw new SessionInvalidStateError("Workspace is locked: assessment finalization is currently in progress.");
    }

    if (session.status === SessionState.GRACE_PERIOD) {
      throw new SessionExpiredError("Assessment duration has elapsed. Workspace modifications are locked during grace period.");
    }

    if (session.status !== SessionState.ACTIVE) {
      throw new SessionInvalidStateError(`Cannot modify workspace: session status is '${session.status}'`);
    }

    const now = Date.now();
    const expiresAtMs = new Date(session.expiresAt).getTime();

    if (now > expiresAtMs) {
      const res = await this.repo.atomicTransitionState(session.id, [SessionState.ACTIVE], SessionState.GRACE_PERIOD);
      session.status = SessionState.GRACE_PERIOD;
      session.stateVersion = res.session?.stateVersion ?? (session.stateVersion || 1) + 1;
      throw new SessionExpiredError("Assessment duration has elapsed. Workspace modifications are locked.");
    }

    return session;
  }

  public async assertCanInvokeAIAsync(sessionId: string): Promise<AssessmentSession> {
    const session = await this.getSessionAsync(sessionId);

    if (session.status === SessionState.PAUSED) {
      throw new SessionInvalidStateError("AI assistance is temporarily unavailable: session has been paused by the proctor");
    }

    if (session.status === SessionState.GRACE_PERIOD) {
      throw new SessionExpiredError("Assessment editing deadline has elapsed. AI invocations are prohibited during grace period.");
    }

    if (session.status === SessionState.FINALIZING) {
      throw new SessionInvalidStateError("AI assistance unavailable: session is finalizing");
    }

    if (session.status !== SessionState.ACTIVE) {
      throw new SessionInvalidStateError(`AI assistance unavailable: session status is '${session.status}'`);
    }

    const now = Date.now();
    if (now > new Date(session.expiresAt).getTime()) {
      const res = await this.repo.atomicTransitionState(session.id, [SessionState.ACTIVE], SessionState.GRACE_PERIOD);
      session.status = SessionState.GRACE_PERIOD;
      session.stateVersion = res.session?.stateVersion ?? (session.stateVersion || 1) + 1;
      throw new SessionExpiredError("Assessment session duration has elapsed. AI invocations are prohibited.");
    }

    return session;
  }

  public assertCanCode(sessionId: string): AssessmentSession {
    const session = this.getSession(sessionId);

    if (session.status === SessionState.PAUSED) {
      throw new SessionInvalidStateError("Workspace is temporarily locked: assessment session has been paused by the proctor");
    }

    if (session.status === SessionState.SUBMITTED) {
      throw new SessionInvalidStateError("Cannot modify workspace: candidate assessment is already submitted");
    }

    if (session.status === SessionState.TERMINATED) {
      throw new SessionInvalidStateError("Cannot modify workspace: candidate session was terminated");
    }

    if (session.status === SessionState.FINALIZING) {
      throw new SessionInvalidStateError("Workspace is locked: assessment finalization is currently in progress.");
    }

    if (session.status === SessionState.GRACE_PERIOD) {
      throw new SessionExpiredError("Assessment duration has elapsed. Workspace modifications are locked during grace period.");
    }

    if (session.status !== SessionState.ACTIVE) {
      throw new SessionInvalidStateError(`Cannot modify workspace: session status is '${session.status}'`);
    }

    const now = Date.now();
    const expiresAtMs = new Date(session.expiresAt).getTime();

    if (now > expiresAtMs) {
      session.status = SessionState.GRACE_PERIOD;
      session.stateVersion = (session.stateVersion || 1) + 1;
      throw new SessionExpiredError("Assessment duration has elapsed. Workspace modifications are locked.");
    }

    return session;
  }

  public assertCanInvokeAI(sessionId: string): AssessmentSession {
    const session = this.getSession(sessionId);

    if (session.status === SessionState.PAUSED) {
      throw new SessionInvalidStateError("AI assistance is temporarily unavailable: session has been paused by the proctor");
    }

    if (session.status === SessionState.GRACE_PERIOD) {
      throw new SessionExpiredError("Assessment editing deadline has elapsed. AI invocations are prohibited during grace period.");
    }

    if (session.status === SessionState.FINALIZING) {
      throw new SessionInvalidStateError("AI assistance unavailable: session is finalizing");
    }

    if (session.status !== SessionState.ACTIVE) {
      throw new SessionInvalidStateError(`AI assistance unavailable: session status is '${session.status}'`);
    }

    const now = Date.now();
    if (now > new Date(session.expiresAt).getTime()) {
      session.status = SessionState.GRACE_PERIOD;
      session.stateVersion = (session.stateVersion || 1) + 1;
      throw new SessionExpiredError("Assessment session duration has elapsed. AI invocations are prohibited.");
    }

    return session;
  }

  public async updateWorkspaceCode(
    sessionId: string,
    req: UpdateWorkspaceRequest
  ): Promise<AssessmentSession> {
    const session = await this.assertCanCodeAsync(sessionId);
    const now = new Date();

    const nextRevision = (session.lastPersistedRevision ?? 0) + 1;
    const nextSnapshot = {
      ...session.workspaceSnapshot,
      currentCode: req.code,
      lastSavedAt: now,
      revision: nextRevision,
      ...(req.testResults
        ? {
            lastTestTotalCount: req.testResults.length,
            lastTestPassedCount: req.testResults.filter((t) => t.passed).length,
          }
        : {}),
    };

    // Durable write-through to PostgreSQL with atomic revision increment
    const persisted = await this.repo.updateWorkspaceSnapshot(sessionId, nextSnapshot);
    if (persisted) {
      session.lastPersistedRevision = persisted.lastPersistedRevision;
      session.workspaceSnapshot = persisted.workspaceSnapshot;
      session.updatedAt = persisted.updatedAt;
    } else {
      session.lastPersistedRevision = nextRevision;
      session.workspaceSnapshot = nextSnapshot;
      session.updatedAt = now;
    }

    return session;
  }

  public async updateWorkspaceCodeAsync(
    sessionId: string,
    req: UpdateWorkspaceRequest
  ): Promise<AssessmentSession> {
    const session = await this.assertCanCodeAsync(sessionId);

    const result = await this.repo.saveAutosaveMutationTransactional({
      sessionId,
      clientMutationId: req.clientMutationId,
      baseRevision: req.baseRevision,
      code: req.code,
      ...(req.testResults !== undefined ? { testResults: req.testResults } : {}),
    });

    session.lastPersistedRevision = result.serverRevision;
    session.workspaceSnapshot = result.snapshot;
    session.updatedAt = result.session.updatedAt;
    return session;
  }

  public async submitSession(
    sessionId: string,
    req: SubmitSessionRequest
  ): Promise<AssessmentSession> {
    const session = this.getSession(sessionId);

    if (session.status === SessionState.SUBMITTED) {
      return session; // Idempotent submit
    }

    if (session.status === SessionState.TERMINATED) {
      throw new SessionInvalidStateError("Terminated session cannot be submitted");
    }

    const submitDate = new Date();
    const nextSnapshot = {
      ...session.workspaceSnapshot,
      ...(req.finalCode ? { currentCode: req.finalCode, lastSavedAt: submitDate } : {}),
      ...(req.testResults
        ? {
            lastTestTotalCount: req.testResults.length,
            lastTestPassedCount: req.testResults.filter((t) => t.passed).length,
          }
        : {}),
    };

    // Durable write-through to PostgreSQL
    await this.repo.update(sessionId, {
      status: SessionState.SUBMITTED,
      submittedAt: submitDate,
      workspaceSnapshot: nextSnapshot,
    });

    session.status = SessionState.SUBMITTED;
    session.submittedAt = submitDate;
    session.updatedAt = submitDate;
    session.workspaceSnapshot = nextSnapshot;

    return session;
  }

  public async pauseSession(sessionId: string, reason?: string, initiatedBy?: string): Promise<AssessmentSession> {
    const session = this.getSession(sessionId);

    if (session.status === SessionState.PAUSED) {
      return session; // Idempotent
    }

    const guardContext = {
      nowMs: Date.now(),
      expiresAtMs: new Date(session.expiresAt).getTime(),
      gracePeriodMs: (session.gracePeriodSeconds ?? 60) * 1000,
      isProctorAuthorized: true,
    };

    transitionSessionState(
      session.status,
      {
        type: "PROCTOR_PAUSE",
        reason: reason || "Proctor incident pause",
        initiatedBy: initiatedBy || "proctor",
      },
      guardContext
    );

    const now = new Date();
    const pauseReason = reason || "Proctor incident pause";

    // Durable write-through with atomic transition
    const res = await this.repo.atomicTransitionState(
      sessionId,
      [SessionState.ACTIVE, SessionState.CREATED],
      SessionState.PAUSED,
      {
        pausedAt: now,
        pauseReason,
      }
    );
    if (res.session) {
      session.stateVersion = res.session.stateVersion;
    }

    session.status = SessionState.PAUSED;
    session.pausedAt = now;
    session.pauseReason = pauseReason;
    session.updatedAt = now;

    // Record server-authoritative audit trail event
    await this.eventsService?.recordEventDirect(sessionId, "session_paused", {
      reason: session.pauseReason,
      pausedAt: now.toISOString(),
      initiatedBy: initiatedBy || "proctor",
    });

    return session;
  }

  public async resumeSession(sessionId: string, initiatedBy?: string): Promise<AssessmentSession> {
    const session = this.getSession(sessionId);

    if (session.status !== SessionState.PAUSED) {
      throw new SessionInvalidStateError(`Cannot resume session that is not paused (current status: '${session.status}')`);
    }

    const guardContext = {
      nowMs: Date.now(),
      expiresAtMs: new Date(session.expiresAt).getTime(),
      gracePeriodMs: (session.gracePeriodSeconds ?? 60) * 1000,
      isProctorAuthorized: true,
    };

    transitionSessionState(
      session.status,
      {
        type: "PROCTOR_RESUME",
        initiatedBy: initiatedBy || "proctor",
      },
      guardContext
    );

    const now = Date.now();
    const pausedAtMs = session.pausedAt ? new Date(session.pausedAt).getTime() : now;
    const pauseDurationMs = Math.max(0, now - pausedAtMs);
    const nextTotalPausedMs = (session.totalPausedMs || 0) + pauseDurationMs;
    const nextExpiresAt = new Date(new Date(session.expiresAt).getTime() + pauseDurationMs);

    // Durable write-through to PostgreSQL
    const res = await this.repo.atomicTransitionState(
      sessionId,
      [SessionState.PAUSED],
      SessionState.ACTIVE,
      {
        totalPausedMs: nextTotalPausedMs,
        expiresAt: nextExpiresAt,
        pausedAt: null as any,
        pauseReason: null as any,
      }
    );
    if (res.session) {
      session.stateVersion = res.session.stateVersion;
    }

    session.totalPausedMs = nextTotalPausedMs;
    session.expiresAt = nextExpiresAt;
    session.pausedAt = undefined;
    session.pauseReason = undefined;
    session.status = SessionState.ACTIVE;
    session.updatedAt = new Date();

    // Record server-authoritative audit trail event
    await this.eventsService?.recordEventDirect(sessionId, "session_resumed", {
      resumedAt: new Date(now).toISOString(),
      pauseDurationMs,
      totalPausedMs: session.totalPausedMs,
      newExpiresAt: session.expiresAt.toISOString(),
      initiatedBy: initiatedBy || "proctor",
    });

    return session;
  }

  public async terminateSession(sessionId: string, reason: string, initiatedBy?: string): Promise<AssessmentSession> {
    const session = this.getSession(sessionId);

    const guardContext = {
      nowMs: Date.now(),
      expiresAtMs: new Date(session.expiresAt).getTime(),
      gracePeriodMs: (session.gracePeriodSeconds ?? 60) * 1000,
      isProctorAuthorized: true,
    };

    transitionSessionState(
      session.status,
      {
        type: "TERMINATE",
        reason,
        initiatedBy: initiatedBy || "proctor",
      },
      guardContext
    );

    // Durable write-through to PostgreSQL
    const res = await this.repo.atomicTransitionState(
      sessionId,
      [
        SessionState.CREATED,
        SessionState.ACTIVE,
        SessionState.PAUSED,
        SessionState.GRACE_PERIOD,
        SessionState.FINALIZING,
      ],
      SessionState.TERMINATED,
      {
        terminationReason: reason,
      }
    );
    if (res.session) {
      session.stateVersion = res.session.stateVersion;
    }

    session.status = SessionState.TERMINATED;
    session.terminationReason = reason;
    session.updatedAt = new Date();

    await this.eventsService?.recordEventDirect(sessionId, "session_terminated", {
      reason,
      terminatedAt: new Date().toISOString(),
      initiatedBy: initiatedBy || "proctor",
    });

    return session;
  }

  public async setActiveTask(
    sessionId: string,
    taskId: string
  ): Promise<AssessmentSession> {
    const session = this.getSession(sessionId);
    const normalized = normalizeSessionState(session.status);
    if (normalized === SessionState.SUBMITTED || normalized === SessionState.TERMINATED) {
      throw new SessionLockedError(
        `Session '${sessionId}' is already finalized (${session.status}).`
      );
    }

    const template = this.templateService.getTemplateById(
      session.organizationId,
      session.templateId
    );
    if (template?.tasks && template.tasks.length > 0) {
      const exists = template.tasks.some((t) => t.id === taskId);
      if (!exists) {
        throw new Error(`Task '${taskId}' does not exist in template '${template.id}'`);
      }
    }

    const previousTaskId = session.workspaceSnapshot.activeTaskId;
    session.workspaceSnapshot = {
      ...session.workspaceSnapshot,
      activeTaskId: taskId,
    };
    session.updatedAt = new Date();

    await this.repo.update(sessionId, {
      workspaceSnapshot: session.workspaceSnapshot,
      updatedAt: session.updatedAt,
    });

    if (previousTaskId !== taskId) {
      await this.eventsService?.recordEventDirect(sessionId, "task_switched", {
        fromTaskId: previousTaskId ?? null,
        toTaskId: taskId,
      });
    }

    return session;
  }

  public async deleteSessionData(sessionId: string): Promise<{
    success: boolean;
    sessionId: string;
    deletedAt: string;
    recordsDeleted: {
      session: boolean;
      submissionArtifacts: boolean;
      sessionEvents: boolean;
      proctorIncidents: boolean;
      candidateInvitationsRedacted: boolean;
      disclosureReceiptsDeleted: boolean;
    };
    retentionDisclaimer: {
      activeDatabase: string;
      disasterRecoveryBackups: string;
      externalAiProviders: string;
    };
  }> {
    const session = this.getSession(sessionId);

    // Redact / purge linked PII in memory cache AND persistent DB BEFORE removing parent session row
    this.invitationService?.redactBySessionId(sessionId);
    await Promise.all([
      this.invitationRepo.redactPiiBySessionId(sessionId),
      this.complianceRepo.deleteDisclosureReceiptsBySessionId(sessionId),
    ]);

    // Remove from in-memory index
    this.sessions.delete(sessionId);
    const orgSet = this.sessionsByOrg.get(session.organizationId);
    if (orgSet) {
      orgSet.delete(sessionId);
    }
    this.eventsService?.clearSession(sessionId);

    // Hard-delete in database (cascades to session_events, submission_artifacts, proctor_incidents)
    await this.repo.delete(sessionId);

    return {
      success: true,
      sessionId,
      deletedAt: new Date().toISOString(),
      recordsDeleted: {
        session: true,
        submissionArtifacts: true,
        sessionEvents: true,
        proctorIncidents: true,
        candidateInvitationsRedacted: true,
        disclosureReceiptsDeleted: true,
      },
      retentionDisclaimer: {
        activeDatabase: "Hard-deleted immediately from primary persistence engine",
        disasterRecoveryBackups:
          "Historical database snapshots retained in encrypted backup vault until automated 30-day rotation purge",
        externalAiProviders:
          "Prompts processed by external LLM inference providers (Groq, OpenAI, Anthropic, Google) are subject to third-party enterprise zero-data-retention or 30-day safety retention policies and cannot be purged on-demand via local API",
      },
    };
  }

  public listAllActiveSessions(): AssessmentSession[] {
    const list: AssessmentSession[] = [];
    for (const session of this.sessions.values()) {
      if (
        session.status === SessionState.ACTIVE ||
        session.status === SessionState.CREATED ||
        session.status === SessionState.PAUSED ||
        session.status === SessionState.GRACE_PERIOD ||
        session.status === SessionState.FINALIZING
      ) {
        list.push(session);
      }
    }
    return list;
  }

  public listSessionsForOrg(organizationId: string): AssessmentSession[] {
    const orgSet = this.sessionsByOrg.get(organizationId);
    if (!orgSet) return [];

    const list: AssessmentSession[] = [];
    for (const id of orgSet) {
      const sess = this.sessions.get(id);
      if (sess) {
        this.checkAndUpdateExpiration(sess);
        list.push(sess);
      }
    }

    return list.sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());
  }

  private async checkAndUpdateExpirationAsync(session: AssessmentSession): Promise<void> {
    if (session.status === SessionState.ACTIVE) {
      const now = Date.now();
      const expiresAtMs = new Date(session.expiresAt).getTime();
      if (now > expiresAtMs) {
        const res = await this.repo.atomicTransitionState(
          session.id,
          [SessionState.ACTIVE],
          SessionState.GRACE_PERIOD
        );
        session.status = SessionState.GRACE_PERIOD;
        session.stateVersion = res.session?.stateVersion ?? (session.stateVersion || 1) + 1;
      }
    }
  }

  private checkAndUpdateExpiration(session: AssessmentSession): void {
    if (session.status === SessionState.ACTIVE) {
      const now = Date.now();
      const expiresAtMs = new Date(session.expiresAt).getTime();
      if (now > expiresAtMs) {
        session.status = SessionState.GRACE_PERIOD;
        session.stateVersion = (session.stateVersion || 1) + 1;
      }
    }
  }
}
