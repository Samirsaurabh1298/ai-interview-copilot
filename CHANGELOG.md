# Changelog & Milestone Traceability

Chronological delivery history for the **AI Coding Assessment Platform** on `main` (`https://github.com/Samirsaurabh1298/ai-interview-copilot.git`).

---

## Release Milestones

### Loop 15.1.0: Assessment Integrity, Persistent DB Budget & Honesty Corrections (`C-1`–`C-4`, `I-1`–`I-8`)
- **fix(loop-15.1.0):** Completed all Critical (`C-1`–`C-4`) and Important (`I-1`–`I-8`) remediation items:
  - **C-1 (`8510123`):** Eliminated raw prototype/IPC escape vectors in JS & Python harnesses, enforced compiler-backed Go/Java/C++/Rust assertions + sentinel checks (`COMPILER_NOT_FOUND` on absent toolchains), and marked non-OCI execution advisory.
  - **C-2 (`f2a790e`):** Widened `ProgrammingLanguageSchema` (`template.ts` & `version.ts`) across all 7 languages (`typescript`, `javascript`, `python`, `go`, `java`, `cpp`, `rust`) with snapshot immutability verification.
  - **C-3 (`ca83df0`):** Enforced independent blind human scorecard submission before `GET /sessions/:id/scorecard/ai-draft` unlocks read-only (`403` prior), removing `handleAutoFillFromAiDraft` from `CompanyDashboard.tsx`.
  - **C-4 (`3cfa595`):** Persisted two-phase AI budget (`reserveBudgetAsync` / `commitUsageAsync` / `atomicRecordAiUsage` -> `402 AI_BUDGET_EXHAUSTED`) across API restarts, awaited previously fire-and-forget session/invitation/submission DB writes, and guarded single-API-instance deployments with PostgreSQL session advisory locks (`42151001`–`42151003`).
  - **I-1 (`1a00caf`):** Added `FLAGSHIP_SEED_PATH` external catalog loader (`apps/api/src/seeds/flagship-challenges.ts`) so `GET /templates/flagship` returns `[]` + notice (and `/clone` returns `404`) in `pilot`/`production` when unconfigured, keeping bundled flagships Practice Studio-only.
  - **I-2 (`98762d5`):** Removed `POST /api/v1/auth/candidate-token` and `ApiClient.createCandidateToken`; migrated dev bootstrap and fixtures to `issueInvitedCandidateSession`.
  - **I-3 (`2347c14`):** Shared `isWeakOrPlaceholderSecret()` in `@ai-copilot/contracts`, widened `CodeValidationResponseSchema.sandboxed`, blocked `local`/`fallback` mode and weak secrets in `production` inside `services/code-runner/src/server.ts`, dropped CORS on code-runner, and forced `sandboxed: false` across local paths.
  - **I-4 (`787b2f9`):** Bounded PKZip inflation in `ZipIngestService` (`maxOutputLength: maxSingleFileBytes` -> HTTP `413 ZIP_FILE_TOO_LARGE`, `ZIP_SIZE_MISMATCH` on header mismatches).
  - **I-5 (`2f6f42c`):** Added `ApiClient.uploadRepositoryZip()` in `CompanyAssessmentStudio.tsx`, removing hardcoded `http://127.0.0.1:4000` and `localStorage['auth_token']`.
  - **I-6 (`e26c01e`):** Captured `disclosedAiModes[]` across *all* assessment sections on `VerifyInvitationResponse` & `disclosure_receipts` (`0007_natural_zaran.sql`), updating `CandidateOnboarding.tsx`, Drizzle `ensureSchema`/`verifyProductionSchema`, and HMAC signing.
  - **I-7 (`3d24867`, `f3c82ae`):** Added explicit `describe.skipIf` compiler presence branches (`60_000` ms compiled timeouts) in `oci-gvisor.test.ts`/`runner.test.ts`, added 2-job Ubuntu + PostgreSQL 16 workflow [`.github/workflows/ci.yml`](./.github/workflows/ci.yml), fixed Windows sequential test script docs, and fixed root `jsdom` + E2E onboarding heading selector.
  - **I-8 (`0ab5227`):** Replaced raw socket SMTP client in `apps/api/src/services/email.ts` with `nodemailer` + strict CRLF header injection sanitization (`email.test.ts` verified against mock `SMTPServer`).
  - **docs(loop-15.1.0):** Reconciled `BUYER.md` (buyer tone, `Pilot Limitations`, signed webhook wording, non-EEOC fairness wording), `PROJECT_OVERVIEW.md` (AD #5/#8/#9/#10 honesty, 8 migrations, `.github/workflows/ci.yml` pointer), and `README.md`.
  - **Local Windows Baseline Verified:** `12/12` `tsc --noEmit` green, `380` workspace tests passed + `7` skipped (`6` absent/incomplete Windows compilers in `services/code-runner`, `1` live `DATABASE_URL` check in `apps/api`) with loopback `email.test.ts` (`6/6`), `1/1` E2E (`critical-journey.e2e.test.tsx`), and `verify:load -- --self-hosted` (`20` candidates, `0` invariant errors). Live PostgreSQL 16 + full Linux/Go/Java/GCC/Rust suite runs in [`.github/workflows/ci.yml`](./.github/workflows/ci.yml).

### Loop 15.0.3: Round 2 Security Audit Hardening, Dual Erasure Sync & Runtime Honesty
- **security(loop-15.0.3):** Inverted `POST /api/v1/auth/token` to strict default-deny (`403` unless `ALLOW_DEMO_LOGIN === "true"` AND `NODE_ENV` is `development`/`test` AND `APP_ENV` is not `pilot`/`staging`/`production`; unmounted outside dev/test), added Shannon entropy + repeat/pattern checks in `isWeakOrPlaceholderSecret()`, removed hardcoded fallback secret in `invitation.ts`, removed empty `catch {}` in `apps/api/src/routes/assessment.ts` so cross-tenant reads return `403`, restricted `DELETE /sessions/:id/data` to `owner`/`admin` + added non-destructive `POST /sessions/:id/erasure-request`, synchronized `redactBySessionId()` across PostgreSQL and in-memory `CandidateInvitationService` (including `invitationToken` invalidation and removal of silent `.catch(() => 0)` masking), hardened Go/Rust/Java/C++ zero-test & early-exit sentinel detection + JS/Python prototype/namespace locking, raised cold-cache compiler test timeouts in `runner.test.ts`, aligned `runtime-policy.ts` 1:1 with `runtime-manifest.json` (`digestVerified: false` guard), and updated `BUYER.md` / `PROJECT_OVERVIEW.md` / `README.md` for runtime honesty (**355 / 355** unit/integration tests + **1 / 1** E2E = **356 / 356**, `12/12` `typecheck`).

### Loop 15.0.1 – 15.0.2: Zero-Trust Auth Perimeter, Runner Isolation & Challenge Integrity Hardening
- **security(loop-15.0.1):** Enforced global default-deny Bearer JWT authentication (`preHandler` in `app.ts`), fail-fast startup secret validation (`JWT_SECRET`, `CODE_RUNNER_SECRET`), strict `ALLOW_DEMO_LOGIN === "true"` check, non-candidate `memberId` claim enforcement, removed `/api/v1/context/*` & `POST /api/v1/assessment/session`, blocked candidates from `/report(/export)` (`403`), wired Magic Link UI authentication + `ApiClient` JWT headers across `CompanyDashboard.tsx` & `PracticeStudio.tsx`, and added `security-zero-trust-matrix.test.ts`.
- **security(loop-15.0.2):** Replaced static brace-counting polyglot verification with real compiler execution (`COMPILER_NOT_FOUND` when missing), isolated TS/JS test registries via IPC reporting + non-writable `globalThis.test`, added verified `python3`/`python` probing, wired `OciGvisorExecutionProvider` per-language container commands into `services/code-runner/src/server.ts`, authored real `package pool` Go tests on `flagship-go-worker-pool`, removed `solutionTemplate` leakage from practice endpoints, locked `/practice/assist` policy by `challengeId`, enforced server-authoritative `activeTaskId` (`POST /sessions/:id/active-task` + `403 TASK_NOT_ACTIVE`), extended `deleteSessionData` to redact `candidate_invitations` PII and delete `disclosure_receipts`, and aligned ZIP limits (`50` files / `512 KB`). Verified **353 / 353** unit/integration tests across 59 files (12 packages) + **1 / 1** E2E + `12/12` `typecheck` + `verify:load -- --self-hosted` (0 invariant errors).

### Loop 14.0.3: Pilot RC1 Freeze, Doc/Metric Reconciliation & Staging Cutover Harness
- **chore(loop-14.0.3):** Pilot RC1 Freeze — built zero-dependency 20-candidate concurrency & invariant load drill (`scripts/staging-load-drill.mjs`, `pnpm run verify:load -- --self-hosted`), authored 4-gate [deploy/STAGING_CUTOVER_RUNBOOK.md](./deploy/STAGING_CUTOVER_RUNBOOK.md), added `VITE_API_BASE_URL` frontend config support in `apiClient.ts`, reconciled exact test/package sums (**344 / 344** workspace unit/integration tests across 58 files / 12 packages + **1 / 1** E2E = **345** total checks), backfilled Loop 12.0.2/12.0.3 specs (`TASK_AI_POLICY_GUARDRAILS`, `runner_execution_jobs`, `ts-transpiler.ts`, exact `runtime-manifest.json` GCC 14.2.0 / Rust 1.81.0 pins), standardized §6 Auth/RBAC labels, and positioned React 19 Web as primary production client (Electron marked optional local/dev wrapper; Node 24 LTS upgrade target documented).

### Loop 14.0.1 – 14.0.2: EU AI Act Article 50 Compliance, Accommodations, Retention Sweeps & Pre-Staging Hardening
- **feat(loop-14.0.2):** Pre-Staging Hardening Audit & Doc Sync — verified all 7 Drizzle SQL migrations (`0000`–`0006`) across 19 schema tables with zero drift (`drizzle-kit check`), confirmed external production PostgreSQL disables boot-time DDL auto-sync (`verifyProductionSchema` extended with `accommodation_note`), verified `RUNNER_EXECUTION_ENABLED=false` default, `POST /auth/logout` token revocation, blind reviewer accommodation isolation, zero candidate budget billing for defense prompts, no-stub replay/defense/flagship behavior, and synchronized `README.md`, `PROJECT_OVERVIEW.md`, and `CHANGELOG.md`.
- **feat(loop-14.0.1):** Regulatory Compliance Suite — added cryptographic `disclosure_receipts` on candidate consent (sealed into JSON/HTML decision reports), server-computed `accommodationMultiplier` deadlines redacted from blind reviewer APIs, `DataRetentionProcessor` (`dataRetentionDays`: `30|90|180|365`) with anonymized `retention_purge_logs`, `owner`/`admin`-only `GET /organizations/:orgId/compliance/override-audit` + JSON/HTML exports, and `ComplianceAuditPanel.tsx` in `CompanyDashboard.tsx`.

### Loop 12.0.1 – 13.0.3: Auth/Runner Scalability, 90s Session Replay, Dynamic Defense & Flagship Multi-File Catalog
- `c6c6ff4` — **feat(loop-13.0.3):** seed 5 flagship multi-file `repository_task` templates (`flagship-challenges.ts`) with `flawed_junior` traps verified against starter failures & reference passes in `services/code-runner`, plus `e2e/critical-journey.e2e.test.tsx`.
- `cf356fb` — **feat(loop-13.0.2):** upgrade post-fix comprehension defense to dynamic diff- and patch-anchored questions (`DefensePromptsService`, `POST /sessions/:id/defense-prompts`) running as company overhead with `<untrusted_code>` tags and `<4s` deterministic heuristic fallback.
- `04df4c4` — **feat(loop-12.0.3,13.0.1):** harden `revoked_tokens` JWT revocation & runner lease reclaim, plus build 90-second synchronized `SessionReplayTimeline` (`GET /sessions/:id/replay`) and keyboard-accessible `SessionReplayPlayer.tsx`.
- `5d0769b` — **feat(loop-12.0.2):** add SQL-backed `runner_execution_jobs` bounded queue with `uniq_runner_active_session` per-session lock, `429` backpressure, Groq reasoning guardrails, and TypeScript workspace transpiler.
- `84aa3b6` — **feat(loop-12.0.1):** add PostgreSQL-backed `magic_link_tokens`, persistent `auth_rate_limits`, and `organization_members.token_version` revocation.

### Loop 11.0.1 – 11.0.3: Multi-File Sandbox, Weak-AI Simulation & Post-Fix Defense
- `2454bde` — **feat(loop-11.0.3):** unify `PracticeStudio` onto multi-file workspaces, weak-AI simulation (`flawed_junior`), strict timed exam mode, and post-fix comprehension defense.
- `e730e73` — **feat(loop-11.0.2):** add `flawed_junior` AI policy mode with server-side model locking and diff-anchored post-fix defense responses sealed into `submission_artifacts`.
- `44313da` — **feat(loop-11.0.1):** extend `CodeValidationRequestSchema` for multi-file virtual repos, build hardened `workspace-materializer.ts`, and wire `repository_task` test verification into `AssessmentWorkspace` and `SubmissionService`.

### Loop 10.0.4 – 10.0.4.2.4: Explicit Lifecycle FSM, Clock Authority & Durable Autosave Idempotency
- `1cef74c` / `c1761e8` / `20f2714` — **fix(test):** resolve TypeScript type mismatches across session expiry, concurrency, and FSM reliability test suites.
- `c651482` — **feat(loop-10.0.4.2.4):** durable autosave idempotency (`session_autosave_mutations`), database-enforced `UNIQUE(session_id, client_mutation_id)`, and SHA-256 canonical request hashing.
- `c0f9f2c` — **feat(loop-10.0.4.2.3):** server revision authority, mandatory `baseRevision` and `clientMutationId`, and idempotent retry recovery.
- `add10c0` — **feat(loop-10.0.4.2.2):** strict autosave revision CAS transitions and stale revision HTTP 409 rejections.
- `ef87a33` — **feat(loop-10.0.4.2.1):** PostgreSQL `clock_timestamp()` deadline enforcement and concurrency guards.
- `7fc552d` — **feat(loop-10.0.4.2):** SQL deadline locking, strict `FINALIZING -> SUBMITTED` transition contracts, and 4-state `TestExecutionStatus` (`SUCCESS`, `FAILURE`, `NOT_RUN`, `UNAVAILABLE`).
- `80fb6a5` — **feat(loop-10.0.4.1):** FSM reliability acceptance suite, worker lease fencing, and transactional artifact sealing.
- `fa05767` — **feat(loop-10.0.4):** formal 7-state lifecycle FSM (`CREATED`, `ACTIVE`, `PAUSED`, `GRACE_PERIOD`, `FINALIZING`, `SUBMITTED`, `TERMINATED`), atomic DB CAS transitions, and frontend `useAssessmentLifecycle` reducer.

### Loop 10.0.3 & Showcase: Server Expiry Sweep & Design Partner Bento UI
- `d31374e` / `dc06f34` — **feat(showcase):** add interactive `ProductBentoShowcase` component for stakeholder and pilot walkthroughs.
- `26f3e25` — **feat(loop-10.0.3):** `SessionExpiryProcessor` background sweep, crash lease recovery, and finalization reliability.
- `e7e4dc4` — **fix(assessment):** auto-close candidate workspace on timeout and fix timer restart edge case.

### Loop 10 – 10.0.2: Pilot Readiness, Runner Gate, Magic Link Auth & Email Delivery
- `123e280` — **feat(loop-10.0.2):** pluggable transactional email service (SMTP STARTTLS, Resend, Console, Test), candidate-to-company authorization boundaries, and server pause/resume audit trail.
- `1f1210c` — **fix(desktop):** display `Run Tests` button contextually only for coding/repository tasks.
- `760cee6` — **feat(loop-10.0.1):** remove composite 0–100 proctor scores/risk bands and keystroke cadence telemetry, gate magic-link debug tokens, and add candidate data erasure (`DELETE /api/v1/sessions/:sessionId/data`).
- `9d72b0a` — **feat(loop-10):** fail-closed `RUNNER_EXECUTION_ENABLED` gate, passwordless single-use Magic Link auth, and decoupled invite window vs attempt duration.

### Loop 8 – 9.1: Scoring Fairness, OCI/gVisor Runner, ZIP Import & Adversarial Verification
- `b44964b` — **feat(loop-9.1):** Ubuntu 24.04 + rootless Podman/gVisor (`runsc`) deployment bundle, mutual `CODE_RUNNER_SECRET` auth, and 12-gate adversarial security verification script.
- `d32cd3a` — **feat(loop-9):** decoupled standalone runner service, per-language runtime envelopes, polyglot compiler drivers, and streaming PKZip parser (`ZipIngestService`) with Zip Slip / bomb protection.
- `11e340e` — **feat(loop-8):** scoring fairness with N/A weight redistribution, non-punitive evidentiary proctoring redesign, Drizzle migration `0001_careless_killraven.sql`, and production auth hardening.

### Loop 6 – 7: Multi-Task Studio, PostgreSQL/PGlite Persistence & Proctor Control Room
- `c3fefba` — **feat(loop-7):** real-time proctoring control room, passive telemetry metrics, and incident workflow.
- `c1c4c7c` / `317fbe0` — **fix(practice/persistence):** polyglot verification fixes and `taskSubmissions` mapping in `SubmissionRepository`.
- `cd95146` / `abe1329` — **feat(loop-6):** Company Assessment Studio (`question_set`, `coding_challenge`, `repository_task`) and multi-task workspace integration.
- `2c9cf36` — **feat(api):** dual-engine PostgreSQL (`pg.Pool`) + embedded `PGlite` persistence with Drizzle ORM (`LOOP 6.1`).

### Foundation & Core Platform (Tasks 1–22)
- `6392d17` — **feat(polyglot):** multi-language domain support (TypeScript, JavaScript, Python, Go, Java, C++, Rust) and top-level React `ErrorBoundary`.
- `3eefcb5` — **feat(capture):** multimodal screen capture & OCR question ingest (Task 22).
- `c3b9ec3` — **feat(practice):** interactive Practice Studio catalog and instant 7-dimension diagnostic feedback (Task 21).
- `3fda684` — **feat(analytics):** AI cost analytics ledger, burn rate projection, and anomaly detection (Task 20).
- `b8962fe` — **feat(webhooks):** signed HMAC-SHA256 ATS/HRIS webhooks with retry backoff (Task 19).
- `213aa37` — **feat(security):** multi-tenant IDOR protection and brute-force rate-limiting penetration suite (Task 18).
- `3873048` — **feat(reports):** evidence-linked hiring decision reports, tamper seals, and HTML/PDF export (Task 17).
- `f0a85ed` / `317fbc0` — **feat(calibration):** blind multi-reviewer scorecard calibration and spread alerts (Task 16).
- `a4fc469` — **feat(proctor):** session pause/resume with deadline credit extension and crash recovery (Task 15).
- `afb44dc` — **feat(submission):** immutable SHA-256 artifact bundling (Task 14).
- `727b7ba` / `2073260` / `60609e9` — **feat(telemetry/workspace/session):** monotonic telemetry events, 20s autosave, and server deadlines (Tasks 11–13).
- `d836869` / `9c2a355` / `676e90f` / `71dcb50` / `4e68df4` — **feat(org/auth/templates/invitations):** multi-tenancy, RBAC, immutable SHA-256 template versions, and 32-byte candidate invitations (Tasks 6–10).
- `9c04d20` / `493726b` / `87a9863` / `185b1b1` — **feat:** monorepo scaffold, token-score decoupling (AD #4), explicit patch review (AD #7), isolated sandbox (AD #8), and two-phase budget reservation (AD #5).
