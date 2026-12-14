import crypto from "node:crypto";
import fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import { AIOrchestrationService, MockAIProvider } from "@ai-copilot/ai-core";
import { AnthropicProvider } from "@ai-copilot/ai-provider-anthropic";
import { GoogleGeminiProvider } from "@ai-copilot/ai-provider-google";
import { OpenAIProvider } from "@ai-copilot/ai-provider-openai";
import { GroqProvider } from "@ai-copilot/ai-provider-groq";
import { answersRoutes } from "./routes/answers.js";
import { providersRoutes } from "./routes/providers.js";
import { extractionRoutes } from "./routes/extraction.js";
import { validationRoutes } from "./routes/validation.js";
import { usageRoutes } from "./routes/usage.js";
import { assessmentRoutes } from "./routes/assessment.js";
import { organizationsRoutes } from "./routes/organizations.js";
import { authRoutes } from "./routes/auth.js";
import { templatesRoutes } from "./routes/templates.js";
import { repositoryImportRoutes } from "./routes/repository-import.js";
import { versionsRoutes } from "./routes/versions.js";
import { invitationsRoutes } from "./routes/invitations.js";
import { sessionsRoutes } from "./routes/sessions.js";
import { sessionEventsRoutes } from "./routes/session-events.js";
import { replayRoutes } from "./routes/replay.js";
import { calibrationRoutes } from "./routes/calibration.js";
import { reportsRoutes } from "./routes/reports.js";
import { webhooksRoutes } from "./routes/webhooks.js";
import { analyticsRoutes } from "./routes/analytics.js";
import { practiceRoutes } from "./routes/practice.js";
import { captureRoutes } from "./routes/capture.js";
import { proctorRoutes } from "./routes/proctor.js";
import { UsageLedgerService } from "./services/ledger.js";
import { AIUsageGatewayService } from "./services/gateway.js";
import { OrganizationService } from "./services/organization.js";
import { AuthService, AuthenticationError, TokenRevokedError } from "./services/auth.js";
import { RunnerExecutionCoordinator } from "./services/runner-coordinator.js";
import { AssessmentTemplateService } from "./services/template.js";
import { AssessmentVersioningService } from "./services/versioning.js";
import { CandidateInvitationService } from "./services/invitation.js";
import { AssessmentSessionService } from "./services/session.js";
import { SessionEventsService } from "./services/session-events.js";
import { SessionReplayService } from "./services/replay.js";
import { DefensePromptsService } from "./services/defense-prompts.js";
import { SubmissionService } from "./services/submission.js";
import { CalibrationService } from "./services/calibration.js";
import { ReportService } from "./services/report.js";
import { WebhookService } from "./services/webhook.js";
import { AICostAnalyticsService } from "./services/analytics.js";
import { PracticeStudioService } from "./services/practice.js";
import { ScreenCaptureIngestService } from "./services/capture.js";
import { IntegrityService } from "./services/integrity.js";
import { MagicLinkService } from "./services/magic-link.js";
import { EmailDeliveryService } from "./services/email.js";
import { SessionExpiryProcessor } from "./services/session-expiry-processor.js";
import { ComplianceRepository } from "./repositories/compliance.repo.js";
import { DataRetentionProcessor } from "./services/data-retention-processor.js";
import { ComplianceAuditService } from "./services/compliance-audit.js";
import { complianceRoutes } from "./routes/compliance.js";
import type { AppConfig } from "./config.js";
import {
  acquireSingleInstanceAdvisoryLock,
  checkDatabaseHealth,
  initDatabase,
  type AdvisoryLockHandle,
} from "./db/connection.js";

export interface BuildAppOptions {
  skipAdvisoryLock?: boolean;
}

export async function buildApp(
  config: AppConfig,
  options: BuildAppOptions = {}
): Promise<FastifyInstance> {
  const app = fastify({
    logger:
      config.NODE_ENV === "test"
        ? false
        : {
          level: config.NODE_ENV === "production" ? "info" : "debug",
          redact: ["req.headers.authorization", "*.apiKey", "*.token"],
        },
  });

  await app.register(cors, {
    origin: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  });

  // Initialize Orchestration Engine
  const orchestrator = new AIOrchestrationService({
    defaultProviderId: config.DEFAULT_AI_PROVIDER,
    maxRetries: 2,
    timeoutMs: 35000,
  });

  // Always register deterministic Mock provider
  orchestrator.registerProvider(new MockAIProvider());

  // 1. Anthropic Claude 3.5 Sonnet
  let anthropicProvider: AnthropicProvider | undefined;
  if (config.ANTHROPIC_API_KEY) {
    try {
      anthropicProvider = new AnthropicProvider(config.ANTHROPIC_API_KEY);
      orchestrator.registerProvider(anthropicProvider);
      app.log.info("Anthropic Claude provider registered.");
    } catch (err) {
      app.log.error({ err }, "Failed to initialize Anthropic provider.");
    }
  }

  // 2. Google Gemini 2.0 Flash
  let googleProvider: GoogleGeminiProvider | undefined;
  if (config.GOOGLE_GENERATIVE_AI_API_KEY) {
    try {
      googleProvider = new GoogleGeminiProvider(config.GOOGLE_GENERATIVE_AI_API_KEY);
      orchestrator.registerProvider(googleProvider);
      app.log.info("Google Gemini provider registered.");
    } catch (err) {
      app.log.error({ err }, "Failed to initialize Google Gemini provider.");
    }
  }

  // 3. OpenAI GPT-4o
  let openaiProvider: OpenAIProvider | undefined;
  if (config.OPENAI_API_KEY) {
    try {
      openaiProvider = new OpenAIProvider(config.OPENAI_API_KEY);
      orchestrator.registerProvider(openaiProvider);
      app.log.info("OpenAI provider registered.");
    } catch (err) {
      app.log.error({ err }, "Failed to initialize OpenAI provider.");
    }
  }

  // 4. Groq LPU (Ultra-Fast)
  let groqProvider: GroqProvider | undefined;
  if (config.GROQ_API_KEY) {
    try {
      groqProvider = new GroqProvider(config.GROQ_API_KEY);
      orchestrator.registerProvider(groqProvider);
      // Register 'grok' alias for seamless user compatibility
      orchestrator.registerProvider({
        id: "grok",
        name: "Groq LPU (Ultra-Fast)",
        defaultModel: groqProvider.defaultModel,
        getCapabilities: () => groqProvider!.getCapabilities(),
        generate: (req, override) => groqProvider!.generate(req, override),
      });
      app.log.info("Groq LPU provider registered with grok alias.");
    } catch (err) {
      app.log.error({ err }, "Failed to initialize Groq provider.");
    }
  }

  // Initialize Database Persistence Layer
  await initDatabase(config.DATABASE_URL);
  const apiInstanceLock: AdvisoryLockHandle | null = options.skipAdvisoryLock
    ? null
    : await acquireSingleInstanceAdvisoryLock();

  // Ensure the API instance lock is released if startup fails partway through
  try {
    return await buildAppWithDatabase(app, config, orchestrator, {
      anthropicProvider,
      googleProvider,
      openaiProvider,
      groqProvider,
      apiInstanceLock,
      skipAdvisoryLock: Boolean(options.skipAdvisoryLock),
    });
  } catch (err) {
    if (apiInstanceLock) {
      await apiInstanceLock.release().catch(() => { });
    }
    throw err;
  }
}

async function buildAppWithDatabase(
  app: FastifyInstance,
  config: AppConfig,
  orchestrator: AIOrchestrationService,
  deps: {
    anthropicProvider?: AnthropicProvider | undefined;
    googleProvider?: GoogleGeminiProvider | undefined;
    openaiProvider?: OpenAIProvider | undefined;
    groqProvider?: GroqProvider | undefined;
    apiInstanceLock: AdvisoryLockHandle | null;
    skipAdvisoryLock: boolean;
  }
): Promise<FastifyInstance> {
  const { anthropicProvider, googleProvider, openaiProvider, groqProvider, apiInstanceLock } = deps;

  let resolveSweeperHealthDetails:
    | ((authHeader: string | undefined) => Promise<{ lastSuccessfulSweepAt: string | null } | undefined>)
    | undefined;

  // Health check with database connectivity
  app.get("/health", async (request) => {
    const dbHealth = await checkDatabaseHealth();
    const sweeper = resolveSweeperHealthDetails
      ? await resolveSweeperHealthDetails(request.headers.authorization)
      : undefined;
    return {
      status: dbHealth.healthy ? "healthy" : "degraded",
      timestamp: new Date().toISOString(),
      version: "0.1.0",
      defaultProvider: config.DEFAULT_AI_PROVIDER,
      database: dbHealth,
      ...(sweeper ? { sweeper } : {}),
    };
  });

  const ledger = new UsageLedgerService();
  const gateway = new AIUsageGatewayService();
  const orgService = new OrganizationService();
  await orgService.loadFromDatabase();

  const authService = new AuthService(config.JWT_SECRET, orgService);
  const templateService = new AssessmentTemplateService();
  templateService.configureFlagshipSource({
    appEnv: config.APP_ENV,
    nodeEnv: config.NODE_ENV,
    flagshipSeedPath: config.FLAGSHIP_SEED_PATH,
  });
  await templateService.loadFromDatabase();

  const versioningService = new AssessmentVersioningService();
  await versioningService.loadFromDatabase();
  const sessionService = new AssessmentSessionService(
    templateService,
    orgService,
    gateway
  );
  gateway.setSessionRepository(sessionService.getRepo());
  sessionService.setVersioningService(versioningService);
  await sessionService.loadFromDatabase();

  const eventsService = new SessionEventsService(sessionService);
  sessionService.setEventsService(eventsService);

  // Initialize Transactional Email Delivery Service (LOOP 10.0.2)
  const emailService = new EmailDeliveryService({
    defaultFrom: config.EMAIL_FROM,
    ...(config.RESEND_API_KEY ? { resendApiKey: config.RESEND_API_KEY } : {}),
    ...(config.SMTP_HOST
      ? {
        smtpConfig: {
          host: config.SMTP_HOST,
          port: config.SMTP_PORT,
          ...(config.SMTP_USER ? { user: config.SMTP_USER } : {}),
          ...(config.SMTP_PASS ? { pass: config.SMTP_PASS } : {}),
          secure: config.SMTP_SECURE,
          from: config.EMAIL_FROM,
        },
      }
      : {}),
  });

  const submissionService = new SubmissionService(
    sessionService,
    templateService,
    eventsService
  );
  submissionService.setVersioningService(versioningService);
  await submissionService.loadFromDatabase();
  const calibrationService = new CalibrationService(
    sessionService,
    submissionService,
    eventsService,
    orgService
  );
  const complianceRepo = new ComplianceRepository();
  const reportService = new ReportService(
    sessionService,
    templateService,
    submissionService,
    calibrationService,
    eventsService,
    orgService,
    config.JWT_SECRET,
    complianceRepo
  );
  reportService.setVersioningService(versioningService);
  const webhookService = new WebhookService(orgService);
  const analyticsService = new AICostAnalyticsService(
    ledger,
    sessionService,
    templateService,
    orgService
  );
  const practiceService = new PracticeStudioService();
  const captureService = new ScreenCaptureIngestService({
    googleProvider,
    openaiProvider,
    anthropicProvider,
  });
  const invitationService = new CandidateInvitationService(
    templateService,
    orgService,
    authService,
    sessionService,
    emailService,
    config.APP_BASE_URL,
    undefined,
    complianceRepo,
    config.JWT_SECRET
  );
  sessionService.setInvitationService(invitationService);
  invitationService.setVersioningService(versioningService);
  const integrityService = new IntegrityService(eventsService, sessionService);
  const replayService = new SessionReplayService(
    sessionService,
    eventsService,
    submissionService,
    templateService
  );
  const magicLinkService = new MagicLinkService(orgService, emailService, config.APP_BASE_URL);
  authService.setMagicLinkRepository(magicLinkService.getRepo());
  const runnerCoordinator = new RunnerExecutionCoordinator({
    maxConcurrentJobs: config.RUNNER_MAX_CONCURRENT_JOBS,
    queueTimeoutMs: config.RUNNER_QUEUE_TIMEOUT_MS,
    allowLocalFallback: config.NODE_ENV === "test",
  });
  await runnerCoordinator.reclaimStaleJobs().catch(() => { });

  submissionService.setInvitationService(invitationService);
  submissionService.setRunnerCoordinator(runnerCoordinator);

  const defensePromptsService = new DefensePromptsService(
    sessionService,
    templateService,
    eventsService,
    orchestrator,
    config
  );
  defensePromptsService.setVersioningService(versioningService);
  submissionService.setDefensePromptsService(defensePromptsService);

  // Server-Authoritative Session Expiry Processor (LOOP 10.0.3)
  const expiryProcessor = new SessionExpiryProcessor(
    sessionService,
    submissionService,
    invitationService,
    eventsService,
    {
      sweepIntervalMs: config.EXPIRY_SWEEP_INTERVAL_MS,
      enabled: true,
    }
  );

  // Startup Recovery: Immediately sweep to finalize any sessions that expired during server downtime
  await expiryProcessor.sweep();

  // Automated Tenant Data Retention & Purge Sweeper (LOOP 14.0.1)
  const retentionProcessor = new DataRetentionProcessor(
    orgService,
    sessionService,
    complianceRepo,
    {
      sweepIntervalMs: 60 * 60 * 1000,
      enabled: true,
    }
  );
  const complianceAuditService = new ComplianceAuditService(
    orgService,
    sessionService,
    templateService,
    calibrationService,
    eventsService,
    complianceRepo
  );

  // Start background periodic sweeps (acquire single-instance processor advisory locks in PG mode)
  if (config.NODE_ENV !== "test" && process.env.VERCEL !== "1") {
    if (!deps.skipAdvisoryLock) {
      await expiryProcessor.acquireLock();
      await retentionProcessor.acquireLock();
    }
    expiryProcessor.start();
    retentionProcessor.start();
  }

  app.addHook("onClose", async () => {
    expiryProcessor.stop();
    retentionProcessor.stop();
    await expiryProcessor.releaseLock();
    await retentionProcessor.releaseLock();
    if (apiInstanceLock) {
      await apiInstanceLock.release();
    }
  });

  const runtimeProvisioningSecret =
    config.ADMIN_PROVISIONING_SECRET ||
    (config.NODE_ENV === "test"
      ? crypto.randomBytes(32).toString("hex")
      : process.env.ADMIN_PROVISIONING_SECRET);

  if (config.NODE_ENV !== "production" && config.APP_ENV !== "pilot") {
    // Seed default local/test organization cleanly in order (org row before invited members)
    await orgService.seedDefaultOrganizationsAsync();
  }

  app.decorate("orgService", orgService);
  app.decorate("authService", authService);
  app.decorate("provisioningSecret", runtimeProvisioningSecret);
  app.decorate("gateway", gateway);
  app.decorate("sessionService", sessionService);
  app.decorate("invitationService", invitationService);
  app.decorate("submissionService", submissionService);
  app.decorate("expiryProcessor", expiryProcessor);
  app.decorate("retentionProcessor", retentionProcessor);

  resolveSweeperHealthDetails = async (authHeader: string | undefined) => {
    if (!authHeader) return undefined;
    try {
      const authContext = authService.parseAuthHeader(authHeader);
      await authService.verifyTokenNotRevoked(authContext);
      if (authContext.role !== "owner" && authContext.role !== "admin") {
        return undefined;
      }
      const lastSweep = expiryProcessor.getLastSuccessfulSweepAt();
      return {
        lastSuccessfulSweepAt: lastSweep ? lastSweep.toISOString() : null,
      };
    } catch {
      return undefined;
    }
  };

  const normalizedAppEnv = (config.APP_ENV || "").trim().toLowerCase();
  const allowDemoTokenRoute =
    (config.NODE_ENV === "development" || config.NODE_ENV === "test") &&
    normalizedAppEnv !== "pilot" &&
    normalizedAppEnv !== "staging" &&
    normalizedAppEnv !== "production";

  function isPublicEndpoint(method: string, pathname: string): boolean {
    if (method === "OPTIONS") return true;
    if (method === "GET" && pathname === "/health") return true;
    if (method === "POST" && pathname === "/api/v1/auth/magic-link/request") return true;
    if (method === "POST" && pathname === "/api/v1/auth/magic-link/verify") return true;
    if (allowDemoTokenRoute && method === "POST" && pathname === "/api/v1/auth/token") return true;
    if (method === "GET" && /^\/api\/v1\/invitations\/verify\/[^/]+$/.test(pathname)) return true;
    if (method === "POST" && /^\/api\/v1\/invitations\/accept\/[^/]+$/.test(pathname)) return true;
    return false;
  }

  function hasValidProvisioningSecret(headerVal: string | string[] | undefined): boolean {
    const configured = runtimeProvisioningSecret;
    if (!configured || typeof headerVal !== "string") return false;
    const expected = Buffer.from(configured, "utf8");
    const provided = Buffer.from(headerVal, "utf8");
    return expected.length === provided.length && crypto.timingSafeEqual(expected, provided);
  }

  // Global Default-Deny preHandler enforcing JWT presence, signature, and DB revocation (LOOP 15.0.1)
  app.addHook("preHandler", async (request, reply) => {
    const pathname = request.url.split("?")[0] || "/";
    if (isPublicEndpoint(request.method, pathname)) {
      return;
    }

    if (
      request.method === "POST" &&
      pathname === "/api/v1/organizations" &&
      !request.headers.authorization &&
      hasValidProvisioningSecret(request.headers["x-provisioning-secret"])
    ) {
      return;
    }

    let authHeader = request.headers.authorization;
    if (
      !authHeader &&
      request.method === "GET" &&
      /^\/api\/v1\/sessions\/[^/]+\/report\/export$/.test(pathname) &&
      config.NODE_ENV !== "production"
    ) {
      const qToken = (request.query as { token?: string } | undefined)?.token;
      if (qToken) {
        authHeader = `Bearer ${qToken}`;
      }
    }

    if (!authHeader) {
      return reply.status(401).send({
        error: "UNAUTHORIZED",
        message: "Authentication required",
      });
    }

    try {
      const authContext = authService.parseAuthHeader(authHeader);
      await authService.verifyTokenNotRevoked(authContext);
      (request as { auth?: typeof authContext }).auth = authContext;
    } catch (err: unknown) {
      if (
        err instanceof TokenRevokedError ||
        (err instanceof Error && err.name === "TokenRevokedError")
      ) {
        return reply.status(401).send({
          error: "TOKEN_REVOKED",
          message:
            err instanceof Error
              ? err.message
              : "Authentication token has been revoked. Please sign in again.",
        });
      }
      if (err instanceof AuthenticationError || err instanceof Error) {
        return reply.status(401).send({
          error: "UNAUTHORIZED",
          message: err.message || "Authentication failed",
        });
      }
      return reply.status(401).send({
        error: "UNAUTHORIZED",
        message: "Authentication failed",
      });
    }
  });

  // Route registration
  await app.register(authRoutes, {
    prefix: "/api/v1/auth",
    authService,
    orgService,
    magicLinkService,
    enableDemoLoginRoute: allowDemoTokenRoute,
  });

  await app.register(organizationsRoutes, {
    prefix: "/api/v1/organizations",
    orgService,
    authService,
  });

  await app.register(complianceRoutes, {
    prefix: "/api/v1/organizations",
    complianceAuditService,
    retentionProcessor,
    complianceRepo,
    authService,
  });

  await app.register(templatesRoutes, {
    prefix: "/api/v1/templates",
    templateService,
    authService,
  });

  await app.register(repositoryImportRoutes, {
    prefix: "/api/v1/templates",
    authService,
  });

  await app.register(versionsRoutes, {
    prefix: "/api/v1",
    versioningService,
    templateService,
    authService,
  });

  await app.register(invitationsRoutes, {
    prefix: "/api/v1/invitations",
    invitationService,
    authService,
    versioningService,
  });

  await app.register(sessionsRoutes, {
    prefix: "/api/v1/sessions",
    sessionService,
    authService,
    submissionService,
    defensePromptsService,
    ...(config.APP_ENV ? { appEnv: config.APP_ENV } : {}),
  });

  await app.register(sessionEventsRoutes, {
    prefix: "/api/v1/sessions",
    eventsService,
    sessionService,
    authService,
  });

  await app.register(replayRoutes, {
    prefix: "/api/v1/sessions",
    replayService,
    sessionService,
    authService,
  });

  await app.register(calibrationRoutes, {
    prefix: "/api/v1/sessions",
    calibrationService,
    authService,
    sessionService,
  });

  await app.register(reportsRoutes, {
    prefix: "/api/v1/sessions",
    reportService,
    authService,
    sessionService,
  });

  await app.register(proctorRoutes, {
    prefix: "/api/v1/sessions",
    integrityService,
    sessionService,
    authService,
  });

  await app.register(webhooksRoutes, {
    prefix: "/api/v1/webhooks",
    webhookService,
    authService,
  });

  await app.register(analyticsRoutes, {
    prefix: "/api/v1/analytics",
    analyticsService,
    authService,
  });

  await app.register(practiceRoutes, {
    prefix: "/api/v1/practice",
    practiceService,
    runnerCoordinator,
    orchestrator,
    magicLinkService,
    config,
  });

  await app.register(captureRoutes, {
    prefix: "/api/v1/capture",
    captureService,
    practiceService,
  });

  await app.register(answersRoutes, {
    prefix: "/api/v1/answers",
    orchestrator,
    gateway,
    sessionService,
    templateService,
    authService,
    config,
  });

  await app.register(providersRoutes, {
    prefix: "/api/v1/providers",
    orchestrator,
    config,
    anthropicProvider,
    googleProvider,
    openaiProvider,
    groqProvider,
  });

  await app.register(extractionRoutes, {
    prefix: "/api/v1/questions",
    anthropicProvider,
    googleProvider,
    openaiProvider,
  });

  await app.register(validationRoutes, {
    prefix: "/api/v1/code",
    config,
    authService,
    sessionService,
    runnerCoordinator,
  });

  await app.register(usageRoutes, {
    prefix: "/api/v1/usage",
    ledger,
    authService,
  });

  await app.register(assessmentRoutes, {
    prefix: "/api/v1/assessment",
    gateway,
    ledger,
    sessionService,
    authService,
  });

  return app;
}
