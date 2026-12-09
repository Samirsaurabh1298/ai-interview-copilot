import type {
  AIRequest,
  AIResponse,
  ProvidersResponse,
  QuestionExtractionResponse,
  CodeValidationRequest,
  CodeValidationResponse,
  ToolPolicy,
  SessionBudgetStatus,
  CandidateSubmission,
  AssessmentScorecard,
  Organization,
  OrganizationMember,
  InviteMemberRequest,
  AuthUserContext,
  CandidateTokenRequest,
  AssessmentTemplate,
  CreateTemplateRequest,
  UpdateTemplateRequest,
  AssessmentVersion,
  PublishVersionRequest,
  CandidateInvitation,
  CreateInvitationRequest,
  VerifyInvitationResponse,
  AcceptInvitationResponse,
  AssessmentSession,
  CreateSessionRequest,
  SessionHeartbeatResponse,
  UpdateWorkspaceRequest,
  SubmitSessionRequest,
  SubmitAssessmentRequest,
  IngestEventsRequest,
  IngestEventsResponse,
  GetSessionEventsResponse,
  SessionEvent,
  SessionReplayTimeline,
  SubmissionArtifact,
  SubmitAssessmentResponse,
  GetSubmissionResponse,
  DefensePrompt,
  GenerateDefensePromptsRequest,
  GenerateDefensePromptsResponse,
  ReviewerEvaluation,
  SubmitReviewerEvaluationRequest,
  CalibrationConsensus,
  HiringDecisionReport,
  AiCostAnalytics,
  WebhookSubscription,
  CreateWebhookSubscriptionRequest,
  WebhookDeliveryLog,
  PracticeChallenge,
  PracticeSubmissionRequest,
  PracticeFeedbackCard,
  PracticeTrack,
  PracticeDifficulty,
  ProgrammingLanguage,
  ScreenCaptureIngestRequest,
  ExtractedChallengeResponse,
  IntegrityScoreReport,
  IntegrityIncident,
  CreateProctorIncidentRequest,
  AccommodationMultiplier,
  DataRetentionDays,
  DisclosureReceipt,
  OverrideAuditReport,
  RetentionPurgeLog,
} from "@ai-copilot/contracts";

const rawEnvApiBase = (
  import.meta as unknown as { env?: Record<string, string | undefined> }
).env?.VITE_API_BASE_URL;
let API_BASE_URL = (rawEnvApiBase || "http://localhost:4000/api/v1").replace(/\/+$/, "");

export class ApiClient {
  private static readonly STORAGE_KEY = "ai_copilot_auth_jwt";
  private static authToken: string | null =
    typeof window !== "undefined" && window.sessionStorage
      ? window.sessionStorage.getItem("ai_copilot_auth_jwt")
      : null;

  public static setAuthToken(token: string | null): void {
    this.authToken = token;
    if (typeof window !== "undefined" && window.sessionStorage) {
      if (token) {
        window.sessionStorage.setItem(this.STORAGE_KEY, token);
      } else {
        window.sessionStorage.removeItem(this.STORAGE_KEY);
      }
    }
  }

  public static getAuthToken(): string | null {
    return this.authToken;
  }

  private static authHeaders(token?: string): Record<string, string> {
    const resolved = token ?? this.authToken;
    return resolved ? { Authorization: `Bearer ${resolved}` } : {};
  }

  public static async checkHealth(): Promise<boolean> {
    try {
      const originBase = API_BASE_URL.replace(/\/api\/v1\/?$/, "");
      const res = await fetch(`${originBase}/health`);
      return res.ok;
    } catch {
      return false;
    }
  }

  public static async getProviders(token?: string): Promise<ProvidersResponse> {
    const res = await fetch(`${API_BASE_URL}/providers`, {
      headers: this.authHeaders(token),
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch providers: ${res.statusText}`);
    }
    return (await res.json()) as ProvidersResponse;
  }

  public static async extractQuestion(
    imageBase64: string,
    userHint?: string,
    token?: string
  ): Promise<QuestionExtractionResponse> {
    const res = await fetch(`${API_BASE_URL}/questions/extract`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...this.authHeaders(token) },
      body: JSON.stringify({
        imageBase64,
        userHint,
      }),
    });
    if (!res.ok) {
      throw new Error(`Extraction failed: ${res.statusText}`);
    }
    return (await res.json()) as QuestionExtractionResponse;
  }

  public static async generateAnswer(
    request: AIRequest,
    providerId?: string,
    sessionId?: string,
    taskId?: string,
    token?: string
  ): Promise<AIResponse> {
    const params = new URLSearchParams();
    if (providerId) params.append("provider", providerId);
    if (sessionId) params.append("sessionId", sessionId);
    if (taskId) params.append("taskId", taskId);

    const queryString = params.toString() ? `?${params.toString()}` : "";
    const url = `${API_BASE_URL}/answers/generate${queryString}`;

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...this.authHeaders(token),
    };

    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(request),
    });

    if (!res.ok) {
      const errorData = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(
        errorData.message || errorData.error || `Generation failed: ${res.statusText}`
      );
    }

    return (await res.json()) as AIResponse;
  }

  public static async generatePracticeAnswer(
    request: AIRequest,
    token?: string,
    challengeId?: string
  ): Promise<AIResponse> {
    const qs = challengeId ? `?challengeId=${encodeURIComponent(challengeId)}` : "";
    const res = await fetch(`${API_BASE_URL}/practice/assist${qs}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...this.authHeaders(token) },
      body: JSON.stringify(request),
    });

    if (!res.ok) {
      const errorData = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(
        errorData.message || errorData.error || `Practice AI assist failed: ${res.statusText}`
      );
    }

    return (await res.json()) as AIResponse;
  }

  public static async validateCode(
    request: CodeValidationRequest,
    token?: string
  ): Promise<CodeValidationResponse> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...this.authHeaders(token),
    };

    const res = await fetch(`${API_BASE_URL}/code/validate`, {
      method: "POST",
      headers,
      body: JSON.stringify(request),
    });

    if (!res.ok) {
      const errorData = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(
        errorData.message || errorData.error || `Validation failed: ${res.statusText}`
      );
    }

    return (await res.json()) as CodeValidationResponse;
  }

  public static async validatePracticeCode(
    request: CodeValidationRequest,
    token?: string
  ): Promise<CodeValidationResponse> {
    const res = await fetch(`${API_BASE_URL}/practice/validate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...this.authHeaders(token) },
      body: JSON.stringify(request),
    });

    if (!res.ok) {
      const errorData = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(
        errorData.message || errorData.error || `Practice validation failed: ${res.statusText}`
      );
    }

    return (await res.json()) as CodeValidationResponse;
  }

  public static async getAssessmentPolicy(
    sessionId?: string,
    token?: string
  ): Promise<ToolPolicy> {
    const url = sessionId
      ? `${API_BASE_URL}/assessment/policy?sessionId=${sessionId}`
      : `${API_BASE_URL}/assessment/policy`;
    const res = await fetch(url, { headers: this.authHeaders(token) });
    if (!res.ok) {
      throw new Error(`Failed to fetch policy: ${res.statusText}`);
    }
    return (await res.json()) as ToolPolicy;
  }

  public static async getBudgetStatus(
    sessionId: string,
    token?: string
  ): Promise<SessionBudgetStatus> {
    const res = await fetch(`${API_BASE_URL}/assessment/budget/${sessionId}`, {
      headers: this.authHeaders(token),
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch budget status: ${res.statusText}`);
    }
    return (await res.json()) as SessionBudgetStatus;
  }

  public static async evaluateAssessment(
    submission: CandidateSubmission,
    token?: string
  ): Promise<AssessmentScorecard> {
    const res = await fetch(`${API_BASE_URL}/assessment/evaluate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...this.authHeaders(token) },
      body: JSON.stringify(submission),
    });

    if (!res.ok) {
      const errorData = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(
        errorData.message || errorData.error || `Evaluation failed: ${res.statusText}`
      );
    }

    return (await res.json()) as AssessmentScorecard;
  }

  public static async getOrganizations(token?: string): Promise<{ organizations: Organization[]; total: number }> {
    const res = await fetch(`${API_BASE_URL}/organizations`, {
      headers: this.authHeaders(token),
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch organizations: ${res.statusText}`);
    }
    return (await res.json()) as { organizations: Organization[]; total: number };
  }

  public static async getTemplates(
    organizationId: string,
    token?: string
  ): Promise<{ templates: AssessmentTemplate[]; total: number }> {
    const res = await fetch(`${API_BASE_URL}/templates?organizationId=${organizationId}`, {
      headers: this.authHeaders(token),
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch templates: ${res.statusText}`);
    }
    return (await res.json()) as { templates: AssessmentTemplate[]; total: number };
  }

  public static async createTemplate(
    req: CreateTemplateRequest,
    token?: string
  ): Promise<AssessmentTemplate> {
    const res = await fetch(`${API_BASE_URL}/templates`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...this.authHeaders(token) },
      body: JSON.stringify(req),
    });
    if (!res.ok) {
      const errorData = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(errorData.message || errorData.error || `Failed to create template`);
    }
    return (await res.json()) as AssessmentTemplate;
  }

  public static async getTemplate(
    organizationId: string,
    templateId: string,
    token?: string
  ): Promise<AssessmentTemplate> {
    const res = await fetch(
      `${API_BASE_URL}/templates/${templateId}?organizationId=${organizationId}`,
      { headers: this.authHeaders(token) }
    );
    if (!res.ok) {
      throw new Error(`Failed to fetch template: ${res.statusText}`);
    }
    return (await res.json()) as AssessmentTemplate;
  }

  public static async updateTemplate(
    organizationId: string,
    templateId: string,
    req: UpdateTemplateRequest,
    token?: string
  ): Promise<AssessmentTemplate> {
    const res = await fetch(
      `${API_BASE_URL}/templates/${templateId}?organizationId=${organizationId}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...this.authHeaders(token) },
        body: JSON.stringify(req),
      }
    );
    if (!res.ok) {
      const errorData = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(errorData.message || errorData.error || `Failed to update template`);
    }
    return (await res.json()) as AssessmentTemplate;
  }

  public static async publishTemplate(
    organizationId: string,
    templateId: string,
    token?: string
  ): Promise<AssessmentTemplate> {
    const res = await fetch(
      `${API_BASE_URL}/templates/${templateId}/publish?organizationId=${organizationId}`,
      { method: "POST", headers: this.authHeaders(token) }
    );
    if (!res.ok) {
      throw new Error(`Failed to publish template: ${res.statusText}`);
    }
    return (await res.json()) as AssessmentTemplate;
  }

  public static async getTemplateVersions(
    organizationId: string,
    templateId: string,
    token?: string
  ): Promise<{ versions: AssessmentVersion[]; total: number }> {
    const res = await fetch(
      `${API_BASE_URL}/templates/${templateId}/versions?organizationId=${organizationId}`,
      { headers: this.authHeaders(token) }
    );
    if (!res.ok) {
      throw new Error(`Failed to fetch template versions: ${res.statusText}`);
    }
    return (await res.json()) as { versions: AssessmentVersion[]; total: number };
  }

  public static async publishVersion(
    req: PublishVersionRequest,
    token?: string
  ): Promise<AssessmentVersion> {
    const res = await fetch(
      `${API_BASE_URL}/templates/${req.templateId}/versions?organizationId=${req.organizationId}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", ...this.authHeaders(token) },
        body: JSON.stringify(req),
      }
    );
    if (!res.ok) {
      const errorData = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(errorData.message || errorData.error || `Failed to publish version`);
    }
    return (await res.json()) as AssessmentVersion;
  }

  public static async getMembers(
    organizationId: string,
    token?: string
  ): Promise<{ members: OrganizationMember[]; total: number }> {
    const res = await fetch(`${API_BASE_URL}/organizations/${organizationId}/members`, {
      headers: this.authHeaders(token),
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch organization members: ${res.statusText}`);
    }
    return (await res.json()) as { members: OrganizationMember[]; total: number };
  }

  public static async inviteMember(
    organizationId: string,
    req: InviteMemberRequest,
    token?: string
  ): Promise<OrganizationMember> {
    const res = await fetch(`${API_BASE_URL}/organizations/${organizationId}/members`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...this.authHeaders(token) },
      body: JSON.stringify(req),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(err.message || err.error || "Failed to invite member");
    }
    return (await res.json()) as OrganizationMember;
  }

  public static async requestMagicLink(
    organizationId: string,
    email: string
  ): Promise<{ sent: boolean; expiresInMinutes?: number; debugToken?: string }> {
    const res = await fetch(`${API_BASE_URL}/auth/magic-link/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ organizationId, email }),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
      throw new Error(err.message || err.error || "Failed to send magic login link");
    }
    return (await res.json()) as { sent: boolean; expiresInMinutes?: number; debugToken?: string };
  }

  public static async verifyMagicLink(
    token: string
  ): Promise<{ token: string; tokenType: string; user: AuthUserContext }> {
    const res = await fetch(`${API_BASE_URL}/auth/magic-link/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
      throw new Error(err.message || err.error || "Magic link verification failed");
    }
    return (await res.json()) as { token: string; tokenType: string; user: AuthUserContext };
  }

  public static async loginMember(
    organizationId: string,
    email: string
  ): Promise<{ token: string; tokenType: string; user: AuthUserContext }> {
    const res = await fetch(`${API_BASE_URL}/auth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ organizationId, email }),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(err.message || err.error || "Login token exchange failed");
    }
    return (await res.json()) as { token: string; tokenType: string; user: AuthUserContext };
  }

  public static async verifyToken(token: string): Promise<{ user: AuthUserContext }> {
    const res = await fetch(`${API_BASE_URL}/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      throw new Error(`Invalid authentication token: ${res.statusText}`);
    }
    return (await res.json()) as { user: AuthUserContext };
  }

  public static async createCandidateToken(
    req: CandidateTokenRequest,
    memberToken: string
  ): Promise<{ token: string; tokenType: string; expiresInSeconds: number; user: AuthUserContext }> {
    const res = await fetch(`${API_BASE_URL}/auth/candidate-token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${memberToken}`,
      },
      body: JSON.stringify(req),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
      throw new Error(err.message || err.error || "Failed to issue candidate token");
    }
    return (await res.json()) as {
      token: string;
      tokenType: string;
      expiresInSeconds: number;
      user: AuthUserContext;
    };
  }

  public static async createInvitation(
    req: CreateInvitationRequest,
    token?: string
  ): Promise<CandidateInvitation> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...this.authHeaders(token),
    };
    const res = await fetch(`${API_BASE_URL}/invitations`, {
      method: "POST",
      headers,
      body: JSON.stringify(req),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(err.message || err.error || "Failed to create candidate invitation");
    }
    return (await res.json()) as CandidateInvitation;
  }

  public static async listInvitations(
    organizationId: string,
    token?: string
  ): Promise<{ invitations: CandidateInvitation[]; total: number }> {
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;
    const res = await fetch(`${API_BASE_URL}/invitations?organizationId=${organizationId}`, {
      headers,
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch invitations: ${res.statusText}`);
    }
    return (await res.json()) as { invitations: CandidateInvitation[]; total: number };
  }

  public static async verifyInvitation(token: string): Promise<VerifyInvitationResponse> {
    const res = await fetch(`${API_BASE_URL}/invitations/verify/${token}`);
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(err.message || err.error || "Invalid or expired invitation");
    }
    return (await res.json()) as VerifyInvitationResponse;
  }

  public static async acceptInvitation(token: string): Promise<AcceptInvitationResponse> {
    const res = await fetch(`${API_BASE_URL}/invitations/accept/${token}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agreedToIntegrityPolicy: true }),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(err.message || err.error || "Failed to accept invitation");
    }
    return (await res.json()) as AcceptInvitationResponse;
  }

  public static async createSession(
    req: CreateSessionRequest,
    token?: string
  ): Promise<AssessmentSession> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE_URL}/sessions`, {
      method: "POST",
      headers,
      body: JSON.stringify(req),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(err.message || err.error || "Failed to create assessment session");
    }
    return (await res.json()) as AssessmentSession;
  }

  public static async getSession(sessionId: string, token?: string): Promise<AssessmentSession> {
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE_URL}/sessions/${sessionId}`, { headers });
    if (!res.ok) {
      throw new Error(`Failed to fetch session: ${res.statusText}`);
    }
    return (await res.json()) as AssessmentSession;
  }

  public static async listSessions(
    organizationId: string,
    token?: string
  ): Promise<{ sessions: AssessmentSession[]; total: number }> {
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE_URL}/sessions?organizationId=${organizationId}`, {
      headers,
    });
    if (!res.ok) {
      throw new Error(`Failed to list sessions: ${res.statusText}`);
    }
    return (await res.json()) as { sessions: AssessmentSession[]; total: number };
  }

  public static async getSessionHeartbeat(
    sessionId: string
  ): Promise<SessionHeartbeatResponse> {
    const res = await fetch(`${API_BASE_URL}/sessions/${sessionId}/heartbeat`);
    if (!res.ok) {
      throw new Error(`Failed to fetch session heartbeat: ${res.statusText}`);
    }
    return (await res.json()) as SessionHeartbeatResponse;
  }

  public static async autosaveWorkspace(
    sessionId: string,
    req: UpdateWorkspaceRequest,
    token?: string
  ): Promise<{ sessionId: string; lastSavedAt: Date; status: string; revision?: number; clientMutationId?: string }> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE_URL}/sessions/${sessionId}/workspace`, {
      method: "PATCH",
      headers,
      body: JSON.stringify(req),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(err.message || err.error || "Failed to autosave workspace");
    }
    return (await res.json()) as { sessionId: string; lastSavedAt: Date; status: string; revision?: number; clientMutationId?: string };
  }

  public static async setActiveTask(
    sessionId: string,
    taskId: string,
    token?: string
  ): Promise<{ sessionId: string; activeTaskId?: string }> {
    const res = await fetch(`${API_BASE_URL}/sessions/${sessionId}/active-task`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...this.authHeaders(token) },
      body: JSON.stringify({ taskId }),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
      throw new Error(err.message || err.error || "Failed to switch active task");
    }
    return (await res.json()) as { sessionId: string; activeTaskId?: string };
  }

  public static async submitAssessmentSession(
    sessionId: string,
    req: SubmitSessionRequest
  ): Promise<{ sessionId: string; status: string; submittedAt: Date }> {
    const res = await fetch(`${API_BASE_URL}/sessions/${sessionId}/submit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(err.message || err.error || "Failed to submit assessment session");
    }
    return (await res.json()) as { sessionId: string; status: string; submittedAt: Date };
  }

  public static async ingestSessionEvents(
    sessionId: string,
    req: IngestEventsRequest,
    token?: string
  ): Promise<IngestEventsResponse> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE_URL}/sessions/${sessionId}/events`, {
      method: "POST",
      headers,
      body: JSON.stringify(req),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(err.message || err.error || "Failed to ingest session events");
    }
    return (await res.json()) as IngestEventsResponse;
  }

  public static async getSessionEvents(
    sessionId: string,
    token?: string
  ): Promise<GetSessionEventsResponse> {
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE_URL}/sessions/${sessionId}/events`, {
      headers,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(err.message || err.error || "Failed to fetch session events");
    }
    return (await res.json()) as GetSessionEventsResponse;
  }

  public static async getSessionReplay(
    sessionId: string,
    token?: string
  ): Promise<SessionReplayTimeline> {
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE_URL}/sessions/${sessionId}/replay`, {
      headers,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(err.message || err.error || "Failed to fetch session replay timeline");
    }
    return (await res.json()) as SessionReplayTimeline;
  }

  public static async generateDefensePrompts(
    sessionId: string,
    req: GenerateDefensePromptsRequest = {},
    token?: string
  ): Promise<GenerateDefensePromptsResponse> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const fetchPromise = fetch(`${API_BASE_URL}/sessions/${sessionId}/defense-prompts`, {
      method: "POST",
      headers,
      body: JSON.stringify(req),
    });

    const timeoutPromise = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error("Defense prompt request timed out")), 4500);
    });

    const res = await Promise.race([fetchPromise, timeoutPromise]);
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(err.message || err.error || "Failed to generate defense prompts");
    }
    return (await res.json()) as GenerateDefensePromptsResponse;
  }

  public static async submitAssessment(
    sessionId: string,
    req: SubmitAssessmentRequest,
    token?: string
  ): Promise<SubmitAssessmentResponse> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE_URL}/sessions/${sessionId}/submit`, {
      method: "POST",
      headers,
      body: JSON.stringify(req),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(err.message || err.error || "Failed to submit assessment solution");
    }
    return (await res.json()) as SubmitAssessmentResponse;
  }

  public static async getSubmission(
    sessionId: string,
    token?: string
  ): Promise<GetSubmissionResponse> {
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE_URL}/sessions/${sessionId}/submission`, {
      headers,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(err.message || err.error || "Failed to fetch submission artifact");
    }
    return (await res.json()) as GetSubmissionResponse;
  }

  public static async pauseSession(
    sessionId: string,
    reason?: string,
    token?: string
  ): Promise<AssessmentSession> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE_URL}/sessions/${sessionId}/pause`, {
      method: "POST",
      headers,
      body: JSON.stringify({ reason }),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(err.message || err.error || "Failed to pause session");
    }
    return (await res.json()) as AssessmentSession;
  }

  public static async resumeSession(
    sessionId: string,
    token?: string
  ): Promise<AssessmentSession> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE_URL}/sessions/${sessionId}/resume`, {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(err.message || err.error || "Failed to resume session");
    }
    return (await res.json()) as AssessmentSession;
  }

  public static async submitReviewerEvaluation(
    sessionId: string,
    req: SubmitReviewerEvaluationRequest,
    token?: string
  ): Promise<ReviewerEvaluation> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE_URL}/sessions/${sessionId}/evaluations`, {
      method: "POST",
      headers,
      body: JSON.stringify(req),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(err.message || err.error || "Failed to submit evaluation");
    }
    return (await res.json()) as ReviewerEvaluation;
  }

  public static async getEvaluations(
    sessionId: string,
    token?: string
  ): Promise<{ evaluations: ReviewerEvaluation[]; isMasked: boolean }> {
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE_URL}/sessions/${sessionId}/evaluations`, {
      headers,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(err.message || err.error || "Failed to fetch evaluations");
    }
    return (await res.json()) as { evaluations: ReviewerEvaluation[]; isMasked: boolean };
  }

  public static async getCalibrationConsensus(
    sessionId: string,
    token?: string
  ): Promise<CalibrationConsensus> {
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE_URL}/sessions/${sessionId}/calibration`, {
      headers,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(err.message || err.error || "Failed to fetch calibration consensus");
    }
    return (await res.json()) as CalibrationConsensus;
  }

  public static async getAiDraftScorecard(
    sessionId: string,
    token?: string
  ): Promise<AssessmentScorecard> {
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE_URL}/sessions/${sessionId}/scorecard/ai-draft`, {
      headers,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(err.message || err.error || "Failed to generate AI draft scorecard");
    }
    return (await res.json()) as AssessmentScorecard;
  }

  public static async getHiringDecisionReport(
    sessionId: string,
    token?: string
  ): Promise<HiringDecisionReport> {
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE_URL}/sessions/${sessionId}/report`, {
      headers,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as {
        message?: string;
        error?: string;
      };
      throw new Error(err.message || err.error || "Failed to fetch hiring decision report");
    }
    return (await res.json()) as HiringDecisionReport;
  }

  public static getReportExportUrl(sessionId: string, token?: string): string {
    const url = `${API_BASE_URL}/sessions/${sessionId}/report/export`;
    return token ? `${url}?token=${encodeURIComponent(token)}` : url;
  }

  // ==============================================================================
  // Webhooks (Task 19)
  // ==============================================================================

  public static async getWebhookSubscriptions(
    orgId: string,
    token?: string
  ): Promise<{ subscriptions: WebhookSubscription[]; total: number }> {
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE_URL}/webhooks/subscriptions?organizationId=${encodeURIComponent(orgId)}`, {
      headers,
    });
    if (!res.ok) {
      throw new Error("Failed to fetch webhook subscriptions");
    }
    return (await res.json()) as { subscriptions: WebhookSubscription[]; total: number };
  }

  public static async createWebhookSubscription(
    req: CreateWebhookSubscriptionRequest,
    token?: string
  ): Promise<WebhookSubscription> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE_URL}/webhooks/subscriptions`, {
      method: "POST",
      headers,
      body: JSON.stringify(req),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { message?: string };
      throw new Error(err.message || "Failed to create webhook subscription");
    }
    return (await res.json()) as WebhookSubscription;
  }

  public static async deleteWebhookSubscription(
    orgId: string,
    subscriptionId: string,
    token?: string
  ): Promise<void> {
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(
      `${API_BASE_URL}/webhooks/subscriptions/${subscriptionId}?organizationId=${encodeURIComponent(orgId)}`,
      {
        method: "DELETE",
        headers,
      }
    );
    if (!res.ok) {
      throw new Error("Failed to delete webhook subscription");
    }
  }

  public static async testWebhookSubscription(
    orgId: string,
    subscriptionId: string,
    token?: string
  ): Promise<{ success: boolean; deliveryLog: WebhookDeliveryLog }> {
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(
      `${API_BASE_URL}/webhooks/subscriptions/${subscriptionId}/test?organizationId=${encodeURIComponent(orgId)}`,
      {
        method: "POST",
        headers,
      }
    );
    if (!res.ok) {
      throw new Error("Failed to dispatch test webhook");
    }
    return (await res.json()) as { success: boolean; deliveryLog: WebhookDeliveryLog };
  }

  // ==============================================================================
  // AI Cost Analytics & Forecasting (Task 20)
  // ==============================================================================

  public static async getAiCostAnalytics(
    orgId: string,
    period: "7d" | "30d" | "all" = "30d",
    token?: string
  ): Promise<AiCostAnalytics> {
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(
      `${API_BASE_URL}/analytics/ai-costs?organizationId=${encodeURIComponent(orgId)}&period=${period}`,
      { headers }
    );
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { message?: string };
      throw new Error(err.message || "Failed to fetch AI cost analytics");
    }
    return (await res.json()) as AiCostAnalytics;
  }

  // ==============================================================================
  // Candidate Practice Studio (Task 21)
  // ==============================================================================

  public static async listPracticeChallenges(
    track?: PracticeTrack,
    difficulty?: PracticeDifficulty,
    language?: ProgrammingLanguage,
    token?: string
  ): Promise<{ challenges: PracticeChallenge[]; total: number }> {
    const params = new URLSearchParams();
    if (track) params.append("track", track);
    if (difficulty) params.append("difficulty", difficulty);
    if (language) params.append("language", language);

    const qs = params.toString() ? `?${params.toString()}` : "";
    const res = await fetch(`${API_BASE_URL}/practice/challenges${qs}`, {
      headers: this.authHeaders(token),
    });
    if (res.status === 401) {
      throw new Error("UNAUTHORIZED: Sign in required to access Practice Copilot");
    }
    if (!res.ok) {
      throw new Error("Failed to load practice challenges catalog");
    }
    return (await res.json()) as { challenges: PracticeChallenge[]; total: number };
  }

  public static async getPracticeChallenge(
    id: string,
    token?: string
  ): Promise<{ challenge: PracticeChallenge }> {
    const res = await fetch(`${API_BASE_URL}/practice/challenges/${id}`, {
      headers: this.authHeaders(token),
    });
    if (!res.ok) {
      throw new Error(`Practice challenge '${id}' not found`);
    }
    return (await res.json()) as { challenge: PracticeChallenge };
  }

  public static async evaluatePracticeSubmission(
    req: PracticeSubmissionRequest,
    token?: string
  ): Promise<{ feedback: PracticeFeedbackCard }> {
    const res = await fetch(`${API_BASE_URL}/practice/evaluate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...this.authHeaders(token) },
      body: JSON.stringify(req),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { message?: string };
      throw new Error(err.message || "Failed to evaluate practice submission");
    }
    return (await res.json()) as { feedback: PracticeFeedbackCard };
  }

  // ==============================================================================
  // Screen Capture & Multimodal OCR Ingest (Task 22)
  // ==============================================================================

  public static async extractChallengeFromScreen(
    req: ScreenCaptureIngestRequest,
    token?: string
  ): Promise<ExtractedChallengeResponse> {
    const res = await fetch(`${API_BASE_URL}/capture/extract-question`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...this.authHeaders(token) },
      body: JSON.stringify(req),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
      throw new Error(err.message || err.error || "Failed to extract challenge from image");
    }
    return (await res.json()) as ExtractedChallengeResponse;
  }

  public static async getCaptureSamplePresets(token?: string): Promise<{
    presets: Array<{
      id: string;
      name: string;
      source: string;
      track: PracticeTrack;
      difficulty: PracticeDifficulty;
      thumbnailSvg: string;
      userHint: string;
    }>;
    total: number;
  }> {
    const res = await fetch(`${API_BASE_URL}/capture/sample-presets`, {
      headers: this.authHeaders(token),
    });
    if (!res.ok) {
      throw new Error("Failed to load screen capture sample presets");
    }
    return (await res.json()) as {
      presets: Array<{
        id: string;
        name: string;
        source: string;
        track: PracticeTrack;
        difficulty: PracticeDifficulty;
        thumbnailSvg: string;
        userHint: string;
      }>;
      total: number;
    };
  }

  // ==============================================================================
  // Real-Time Proctoring & Passive Integrity Pipeline (LOOP 7)
  // ==============================================================================

  public static async getIntegrityReport(
    sessionId: string,
    token?: string
  ): Promise<IntegrityScoreReport> {
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE_URL}/sessions/${sessionId}/integrity`, {
      method: "GET",
      headers,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { message?: string };
      throw new Error(err.message || "Failed to fetch session integrity report");
    }
    const data = (await res.json()) as { report: IntegrityScoreReport };
    return data.report;
  }

  public static async logProctorIncident(
    sessionId: string,
    req: CreateProctorIncidentRequest,
    token?: string
  ): Promise<{ incident: IntegrityIncident }> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE_URL}/sessions/${sessionId}/incidents`, {
      method: "POST",
      headers,
      body: JSON.stringify(req),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { message?: string };
      throw new Error(err.message || "Failed to log proctor incident");
    }
    return (await res.json()) as { incident: IntegrityIncident };
  }

  public static async getProctorIncidents(
    sessionId: string,
    token?: string
  ): Promise<{ incidents: IntegrityIncident[] }> {
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE_URL}/sessions/${sessionId}/incidents`, {
      method: "GET",
      headers,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { message?: string };
      throw new Error(err.message || "Failed to fetch proctor incidents");
    }
    return (await res.json()) as { incidents: IntegrityIncident[] };
  }

  public static setBaseUrl(url: string): void {
    API_BASE_URL = url.replace(/\/$/, "");
  }

  public static getBaseUrl(): string {
    return API_BASE_URL;
  }

  public static async listFlagshipTemplates(token?: string): Promise<{
    templates: AssessmentTemplate[];
    total: number;
  }> {
    const res = await fetch(`${API_BASE_URL}/templates/flagship`, {
      headers: this.authHeaders(token),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { message?: string };
      throw new Error(err.message || "Failed to load flagship templates");
    }
    return (await res.json()) as { templates: AssessmentTemplate[]; total: number };
  }

  public static async cloneFlagshipTemplate(
    organizationId: string,
    slug: string,
    token?: string
  ): Promise<AssessmentTemplate> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE_URL}/templates/flagship/${encodeURIComponent(slug)}/clone`, {
      method: "POST",
      headers,
      body: JSON.stringify({ organizationId }),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { message?: string };
      throw new Error(err.message || "Failed to import flagship template");
    }
    return (await res.json()) as AssessmentTemplate;
  }

  public static async resolveProctorIncident(
    sessionId: string,
    incidentId: string,
    token?: string
  ): Promise<{ incident: IntegrityIncident }> {
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE_URL}/sessions/${sessionId}/incidents/${incidentId}/resolve`, {
      method: "POST",
      headers,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { message?: string };
      throw new Error(err.message || "Failed to resolve proctor incident");
    }
    return (await res.json()) as { incident: IntegrityIncident };
  }

  // LOOP 14.0.1 Compliance, Accommodations & Retention Methods
  public static async updateOrganizationRetention(
    orgId: string,
    dataRetentionDays: DataRetentionDays,
    token?: string
  ): Promise<Organization> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE_URL}/organizations/${orgId}/retention`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ dataRetentionDays }),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { message?: string };
      throw new Error(err.message || "Failed to update retention policy");
    }
    return (await res.json()) as Organization;
  }

  public static async getComplianceOverrideAudit(
    orgId: string,
    token?: string
  ): Promise<OverrideAuditReport> {
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE_URL}/organizations/${orgId}/compliance/override-audit`, {
      headers,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { message?: string };
      throw new Error(err.message || "Failed to load compliance override audit");
    }
    return (await res.json()) as OverrideAuditReport;
  }

  public static async exportComplianceOverrideAudit(
    orgId: string,
    format: "json" | "html",
    token?: string
  ): Promise<string> {
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(
      `${API_BASE_URL}/organizations/${orgId}/compliance/override-audit/export?format=${format}`,
      { headers }
    );
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { message?: string };
      throw new Error(err.message || `Failed to export ${format.toUpperCase()} compliance audit`);
    }
    return await res.text();
  }

  public static async triggerRetentionSweep(
    orgId: string,
    token?: string
  ): Promise<{ logs: RetentionPurgeLog[]; totalPurged: number }> {
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE_URL}/organizations/${orgId}/compliance/retention-sweep`, {
      method: "POST",
      headers,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { message?: string };
      throw new Error(err.message || "Failed to trigger retention sweep");
    }
    return (await res.json()) as { logs: RetentionPurgeLog[]; totalPurged: number };
  }

  public static async listDisclosureReceipts(
    orgId: string,
    token?: string
  ): Promise<{ receipts: DisclosureReceipt[]; total: number }> {
    const headers: Record<string, string> = {};
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE_URL}/organizations/${orgId}/compliance/disclosure-receipts`, {
      headers,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { message?: string };
      throw new Error(err.message || "Failed to fetch AI disclosure receipts");
    }
    return (await res.json()) as { receipts: DisclosureReceipt[]; total: number };
  }
}


