# AI Coding Assessment Platform: Technical Architecture & System Overview

> **Baseline:** `HEAD = Loop 15.1.2` (Sandboxed Hidden Verifier `/verify-hidden`, Expiry Sweeper Lock Recovery, Trust Labels & Studio Warnings)  
> **Workspace Topology:** 12 Workspace Packages (`apps/*`, `packages/*`, `services/*`, `tasks/*`) + Standalone `e2e/` Harness  
> **Automated Verification:** Continuous verification defined in [GitHub Actions CI](./.github/workflows/ci.yml) (`unit-and-e2e` + `postgres-16-integration`) + **20-Candidate Concurrency Drill** (`pnpm run verify:load -- --self-hosted`) • **12 / 12 `tsc --noEmit` Green**  
> **Database Schema:** **19 Drizzle ORM Tables** across 9 Versioned Migrations (`apps/api/drizzle/0000`–`0008`)  
> **Supported Languages:** Authoring, snapshot publishing, and container/CI execution harnesses across TypeScript 5.6.3, JavaScript (Node 22), Python 3.12.7, Go 1.23.2, Java 21.0.5, C++ GCC 14.2.0, and Rust 1.81.0 (bundled Practice Studio flagships cover TypeScript/React, Node/TS, Python, and Go; compiled polyglot grading requires installed container/host toolchains)  
> **Supported AI Providers:** Groq LPU, OpenAI, Anthropic, Google Gemini (+ deterministic `mock` provider)  
> **Primary Production B2B Client:** React 19 Web Application (`apps/desktop/src/renderer`, served via HTTPS/Vite; optional Electron local/dev shell wrapper only)  
> **Node.js Runtime Target:** Node 22 Maintenance LTS (planned upgrade target: **Node 24 LTS**)  
> **Design Standard:** WCAG 2.2 AA Contrast & Keyboard Accessibility (Light & Dark Themes)  
> **Staging Runbook:** [deploy/STAGING_CUTOVER_RUNBOOK.md](./deploy/STAGING_CUTOVER_RUNBOOK.md) • **Release History:** [CHANGELOG.md](./CHANGELOG.md)
>
> *Evaluating this platform for engineering hiring, recruiting operations, or security/compliance? Read the non-technical **[Buyer & Executive Overview (BUYER.md)](./BUYER.md)** first.*

---

## Table of Contents

1. [Executive Overview & Architecture](#1-executive-overview--architecture)
2. [Immutable Architectural Invariants](#2-immutable-architectural-invariants)
3. [Monorepo Topology & Package Directory](#3-monorepo-topology--package-directory)
4. [Core Subsystem Architecture](#4-core-subsystem-architecture)
   - [4.1 Auth & Tenancy](#41-auth--tenancy)
   - [4.2 Studio & Authoring](#42-studio--authoring)
   - [4.3 Candidate Runtime & FSM](#43-candidate-runtime--fsm)
   - [4.4 AI Policy & Guardrails](#44-ai-policy--guardrails)
   - [4.5 Runner Isolation](#45-runner-isolation)
   - [4.6 Telemetry & Proctoring](#46-telemetry--proctoring)
   - [4.7 Scoring & Calibration](#47-scoring--calibration)
   - [4.8 Integrations & Data Governance](#48-integrations--data-governance)
5. [End-to-End Persona Workflows](#5-end-to-end-persona-workflows)
6. [API Gateway Endpoints Contract](#6-api-gateway-endpoints-contract)
7. [Security, Privacy & Sandboxing Model](#7-security-privacy--sandboxing-model)
8. [Automated Verification & Test Matrix](#8-automated-verification--test-matrix)

---

## 1. Executive Overview & Architecture

The **AI Coding Assessment Platform** is an enterprise technical evaluation system built to measure how software engineers debug real codebases, collaborate critically with AI, verify edge cases, and explain engineering trade-offs.

### Engineering Problem Solved
- **Unrealistic "No-AI" Interviews:** Forbidding AI in coding rounds diverges from daily software engineering and incentivizes undetectable off-screen usage.
- **Unverified Copy-Paste Signal:** Allowing unrestricted external AI prevents evaluators from distinguishing deep comprehension from blind LLM output acceptance.

### Platform Architecture
An authenticated, company-managed AI assistant is embedded directly inside an instrumented, server-authoritative assessment workspace alongside multi-file debugging, per-task AI policy controls (including intentional `flawed_junior` AI simulation), diff-anchored post-fix comprehension defense, and human-accountable rubric calibration.

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                                 ENTERPRISE MONOREPO                                    │
├───────────────────────────────────┬────────────────────────────────────────────────────┤
│         RECRUITER / ADMIN         │                 CANDIDATE RUNTIME                  │
│  ┌─────────────────────────────┐  │  ┌──────────────────────────────────────────────┐  │
│  │  Company Dashboard & Studio │  │  │         Candidate Onboarding Gateway         │  │
│  │  - Multi-Tenant RBAC        │  │  │  - 32-Byte Invite Verify/Accept            │  │
│  │  - Multi-Task + ZIP Import  │  │  │  - Integrity Policy Consent                  │  │
│  │  - SHA-256 Template Locks   │  │  └──────────────────────┬───────────────────────┘  │
│  │  - Magic Link Email Auth    │  │                         │                          │
│  └──────────────┬──────────────┘  │                         ▼                          │
│                 │                 │  ┌──────────────────────────────────────────────┐  │
│                 ▼                 │  │         AssessmentWorkspace (7-State FSM)    │  │
│  ┌─────────────────────────────┐  │  │  - Server Clock / PostgreSQL clock_timestamp │  │
│  │ Transactional Invite Dispatch│─┼─►│  - Multi-File Virtual Repo + Read-Only Locks │  │
│  │ SMTP STARTTLS / Resend      │  │  │  - Policy-Locked AI + Explicit Diff Modal    │  │
│  └─────────────────────────────┘  │  │  - Idempotent CAS Autosave + Defense Prompts │  │
│                                   │  └──────────────────────┬───────────────────────┘  │
│                                   │                         │                          │
│                                   │                         ▼                          │
│  ┌─────────────────────────────┐  │  ┌──────────────────────────────────────────────┐  │
│  │  Calibration & Decision     │◄─┼──│    Two-Stage Sealed SubmissionArtifact      │  │
│  │  - Blind Multi-Reviewer     │  │  │  - SHA-256 Fingerprint + AST Diff            │  │
│  │  - Factual Integrity Logs   │  │  │  - TestExecutionStatus + Defense Responses   │  │
│  │  - Signed ATS Webhooks      │  │  └──────────────────────────────────────────────┘  │
│  └─────────────────────────────┘  │                                                    │
└───────────────────────────────────┴────────────────────────────────────────────────────┘
```

> **Pilot Deployment Topology (Single API Instance Guard):** This build runs a single Fastify API process protected by PostgreSQL session advisory locks (`pg_try_advisory_lock` across `buildApp`, `SessionExpiryProcessor`, and `DataRetentionProcessor`). Starting a second competing API instance against the same PostgreSQL database fails fast with `"Another API instance holds the lock. This build supports exactly one API instance; see Loop 16."` Multi-instance horizontal read-through scaling is scheduled for Loop 16.

---

## 2. Immutable Architectural Invariants

| ID | Invariant | System Guarantee | Implementation Enforcement |
| :-: | :--- | :--- | :--- |
| **AD #4** | **Company-Managed AI Budget** | AI token spend is strictly operational cost control and **never** penalizes or inflates candidate scores. | `scoring-engine` awards `isNotApplicable: true` (0 weight) with fair redistribution when candidates solve autonomously without AI queries. |
| **AD #5** | **Persistent Atomic Budget & Single-Instance Lock** | Concurrent AI calls cannot overspend a session's configured dollar cap even across API restarts. | DB-backed two-phase `reserveBudgetAsync` -> `commitUsageAsync` (`atomicRecordAiUsage`, returning `402 AI_BUDGET_EXHAUSTED` on overrun); single Fastify API instance enforced via PostgreSQL session advisory locks (`42151001`/`42151002`/`42151003`). |
| **AD #7** | **Explicit Diff Patch Review** | AI assistants can propose patches, never silently mutate the candidate's editor buffer. | `AssessmentWorkspace.tsx` renders proposed unified diffs in a decision modal requiring explicit accept or reject actions. |
| **AD #8** | **Fail-Closed Sandbox Gate** | Untrusted candidate code never runs unguarded in the Fastify API process or unsandboxed in production. | `RUNNER_EXECUTION_ENABLED` defaults to `false` outside `NODE_ENV=test` (`403 RUNNER_EXECUTION_DISABLED` / `NOT_RUN`); `services/code-runner` rejects `local`/`fallback` mode and weak secrets in `production`, drops CORS, returns `sandboxed: false` outside OCI/`runsc`, and targets rootless Linux OCI + gVisor (`runsc`). |
| **AD #9** | **Snapshot Immutability & Change Detection** | Published assessments cannot drift mid-cohort; records detect tampering and sign governance receipts. | Immutable `versionId` snapshot-based delivery and grading (`409` on published mutations); SHA-256 **change-detecting** digests across `assessment_versions`, `session_autosave_mutations`, and `submission_artifacts`; **HMAC-signed tamper-evident** decision reports, webhooks, and `disclosure_receipts`. |
| **AD #10** | **Human Reviewer Accountability** | Blind human scoring owns hiring outcomes; AI scoring draft is advisory and locked until human review. | Independent 7-dimension human rubric (`>15%` spread flag); read-only advisory `scorecard/ai-draft` unlocked (`403` otherwise) only after independent human submission; factual telemetry (`reviewStatus`, never 0–100 proctor scores). |

---

## 3. Monorepo Topology & Package Directory

Managed with **pnpm workspaces** and TypeScript project references across **12 workspace packages** (plus root `scripts/staging-load-drill.mjs` and standalone `e2e/` suite):

```
ai-interview-copilot/
├── apps/
│   ├── api/                                  # Fastify v5 REST Backend
│   │   ├── drizzle/                          # 9 versioned Drizzle SQL migrations (0000 - 0008)
│   │   └── src/
│   │       ├── db/                           # 19-table Drizzle schema & dual PostgreSQL/PGlite engine
│   │       ├── repositories/                 # Typed transactional, CAS & compliance repositories
│   │       ├── routes/                       # Fastify REST controllers (incl. replay & compliance routes)
│   │       ├── seeds/                        # 5 flagship multi-file repository challenges
│   │       └── services/                     # Auth, FSM, expiry & retention sweeps, replay, audit, email
│   └── desktop/                              # Primary React 19 Web App + Optional Local Dev Electron Shell
│       ├── scripts/start-electron.cjs        # Optional local/dev desktop wrapper launcher
│       └── src/
│           ├── main/ & preload/              # Optional Electron dev IPC bridge (non-production)
│           └── renderer/
│               ├── components/               # AssessmentWorkspace, CandidateOnboarding, CompanyDashboard,
│               │                             # CompanyAssessmentStudio, SessionReplayPlayer, ComplianceAuditPanel,
│               │                             # PracticeStudio, ScorecardModal, ProductBentoShowcase, ErrorBoundary
│               ├── hooks/                    # useAssessmentLifecycle FSM reducer
│               └── services/                 # ApiClient (VITE_API_BASE_URL aware) & Buffered TelemetryClient
├── deploy/
│   ├── STAGING_CUTOVER_RUNBOOK.md            # 4-gate PostgreSQL 16 + gVisor staging cutover guide
│   └── linux-runner/                         # Ubuntu 24.04 + Podman + gVisor setup, systemd unit,
│                                             # verify-security.sh & images/runtime-manifest.json
├── e2e/                                      # Headless end-to-end journey suite (1 E2E Test / 1 Suite)
├── packages/
│   ├── contracts/                            # Zod single-source-of-truth contracts, replay, compliance & FSM (4 Tests)
│   ├── ai-core/                              # Multi-provider orchestrator, policy prompts, defense builder & mock (6 Tests)
│   ├── ai-provider-anthropic/                # Claude adapter (3 Tests)
│   ├── ai-provider-google/                   # Gemini adapter (3 Tests)
│   ├── ai-provider-groq/                     # Groq LPU adapter (4 Tests)
│   ├── ai-provider-openai/                   # OpenAI adapter (3 Tests)
│   ├── context-engine/                       # AST symbol extraction & secret-excluding context packing (3 Tests)
│   └── scoring-engine/                       # 7-dimension rubric engine & N/A redistribution (6 Tests)
├── scripts/
│   └── staging-load-drill.mjs                # 20-candidate concurrent HTTP load & invariant drill (`pnpm run verify:load`)
├── services/
│   └── code-runner/                          # Isolated execution daemon, gVisor provider, ts-transpiler.ts &
│                                             # workspace-materializer.ts (33 Tests / 3 Suites)
└── tasks/
    └── frontend-ticket-queue/                # Pilot baseline triage challenge & test suite (4 Tests)
```

---

## 4. Core Subsystem Architecture

### 4.1 Auth & Tenancy
- **Global Default-Deny JWT Perimeter (`apps/api/src/app.ts`):** Every API route requires a valid non-revoked HMAC-SHA256 Bearer JWT via global `preHandler` except the explicit public allowlist (`GET /health`, `POST /api/v1/auth/magic-link/{request,verify}`, `POST /api/v1/auth/token`, `GET /api/v1/invitations/verify/:token`, `POST /api/v1/invitations/accept/:token`). `POST /api/v1/organizations` requires an owner/admin JWT or timing-safe `x-provisioning-secret`.
- **Fail-Fast Secret Hygiene (`apps/api/src/config.ts`):** Outside `NODE_ENV=test`, startup blocks immediately unless `JWT_SECRET` and `CODE_RUNNER_SECRET` are explicitly configured (`>= 32` characters, rejecting known placeholder prefixes).
- **Multi-Tenant Isolation & Role Boundaries (RBAC):** Every organization receives a UUID tenant scope; all queries, mutations, sessions, evaluations, and webhooks enforce organization membership and anti-IDOR ownership validation across `owner` (sole-owner protection prevents self-revocation/demotion), `admin`, `interviewer`, `reviewer`, and `candidate` (strictly scoped to their single `sessionId`).
- **Passwordless Magic Link Authentication & SQL-Backed Revocation (`MagicLinkService`):**
  - `POST /api/v1/auth/magic-link/request` & `POST /api/v1/auth/magic-link/verify` issue 32-byte `crypto.randomBytes(32)` tokens stored in `magic_link_tokens` exclusively as SHA-256 hashes with atomic single-use `used_at` consumption and 15-minute TTL.
  - Anti-enumeration: request responses are uniform HTTP `200` regardless of account existence, rate-limited persistently in `auth_rate_limits` at 5 requests per 15-minute window per email (`429 RATE_LIMIT_EXCEEDED`).
  - `debugToken` is omitted completely (`undefined`) in production and external pilot (`APP_ENV=pilot`) environments; `/api/v1/auth/token` is strictly gated unless `ALLOW_DEMO_LOGIN === "true"` outside prod/pilot (rejecting `"false"` unambiguously with `403`).
  - Server-side revocation (`POST /api/v1/auth/logout`): inserts caller `jti` into `revoked_tokens` (immediate HTTP `401 TOKEN_REVOKED` for candidates and members alike via global `preHandler`), increments `organization_members.token_version`, and rejects non-candidate tokens lacking `memberId`.
- **Candidate-to-Company & Blind Reviewer Boundaries:** `assertCompanyMember` blocks candidate bearer tokens with HTTP `403 FORBIDDEN` across all company, flagship authoring, replay (`GET /sessions/:id/replay`), report (`GET /sessions/:id/report(/export)`), and compliance routes; blind reviewers (`reviewer`, `interviewer`) receive sanitized payloads excluding `accommodationMultiplier`, `accommodationNote`, and `accommodation_applied` telemetry.
- **Production Auth Hardening:** Timing-safe HMAC-SHA256 JWT verification (`crypto.timingSafeEqual`), no `/api/v1/context/*` filesystem-indexing endpoints, report export URL `?token=` disallowed outside non-production dev/test (`400 INSECURE_QUERY_TOKEN_PROHIBITED` in production), and Magic Link workspace sign-in in `CompanyDashboard.tsx`.

### 4.2 Studio & Authoring
- **Company Assessment Studio (`CompanyAssessmentStudio.tsx`):** Visual multi-task builder supporting field-level validation, reordering, duplication, candidate preview, and role-level settings (`title`, `targetRole`, `difficulty`, `durationMinutes`, `attemptDurationMinutes`, `submissionDeadlineDays`, `defaultAiBudgetUsd`).
- **3-Family Task Registry (`packages/contracts/src/task.ts`):**
  1. `question_set`: `mcq_single`, `mcq_multi`, and `short_text` items with hidden answer/criteria scrubbing via `scrubTaskForCandidate`.
  2. `coding_challenge`: Single-file coding tasks with polyglot language selection, public tests (`publicTestCode`), and hidden server-only verification suites (`hiddenTestCode`).
  3. `repository_task`: Multi-file virtual project snapshots (`starterFiles` / `fileTree`), `primaryFilePath`, read-only reference locks (`isReadOnly: true` / `readOnlyFiles`), and codebase verification tests.
- **Hardened Streaming ZIP Repository Import (`ZipIngestService`):** Zero-dependency PKZip parser (`POST /api/v1/templates/repository/upload-zip`) enforcing Zip Slip traversal rejection, absolute/Windows path blocking, Unix symlink (`0o120000`) rejection, compression-bomb ratio detection (50:1 max ratio checked prior to size limits), workspace-aligned size bounds (`256 KB/file`, `512 KB total`, max `50` files matching `workspace-materializer.ts`), `.env` / `.git` / `node_modules` stripping, and automatic `isReadOnly` tagging for test/config files.
- **Flagship Multi-File Catalog (`apps/api/src/seeds/flagship-challenges.ts`):** 5 vetted `repository_task` challenges with 3–5 files, `isReadOnly: true` contract files, real public/hidden test suites (including real `package pool` Go unit tests), calibrated 7-dimension rubric anchors, and domain-specific `flawed_junior` traps (`flagship-frontend-ticket-queue`, `flagship-backend-checkout-pipeline`, `flagship-backend-webhook-queue`, `flagship-python-rate-limiter`, `flagship-go-worker-pool`), exposed to company members via `GET /api/v1/templates/flagship` and `POST /api/v1/templates/flagship/:slug/clone`. Practice API endpoints strip canonical `solutionTemplate` payloads and enforce server-locked `aiPolicyMode` via `challengeId`.
- **Cryptographic Template Versioning & Accommodated Invitations:** Publishing locks an immutable canonical SHA-256 snapshot (`POST /api/v1/templates/:templateId/versions`). Candidate invitations (`POST /api/v1/invitations`) issue 32-byte tokens with decoupled invite windows (`expiresInDays`), optional accommodations (`accommodationMultiplier`, `accommodationNote` extending server `expires_at` while remaining hidden from blind reviewers), and EU AI Act Art. 50 `disclosure_receipts`.

### 4.3 Candidate Runtime & FSM
- **Explicit 7-State Lifecycle FSM (`packages/contracts/src/session-fsm.ts`):**
  - States: `CREATED`, `ACTIVE`, `PAUSED`, `GRACE_PERIOD`, `FINALIZING`, `SUBMITTED`, `TERMINATED`.
  - Frontend reducer `useAssessmentLifecycle.ts` synchronizes UI state with 5-second server heartbeats (`GET /api/v1/sessions/:sessionId/heartbeat`).
  - Active sessions entering timeout transition into `GRACE_PERIOD` (`isReadOnly: true`, AI & code edits locked, submission permitted) before server-authoritative finalization seals the last durable snapshot (`FINALIZING -> SUBMITTED`).

| Current State | Event | Target State | Actor | Guard / Effect |
| :--- | :--- | :--- | :---: | :--- |
| `CREATED` | `ACCEPT_INVITATION` | `ACTIVE` | Candidate | Within invite validity window |
| `ACTIVE` | `PROCTOR_PAUSE` | `PAUSED` | Proctor | Freezes countdown & locks workspace |
| `PAUSED` | `PROCTOR_RESUME` | `ACTIVE` | Proctor | Extends `expiresAt` by exact pause ms |
| `ACTIVE` | `SOFT_EXPIRY` | `GRACE_PERIOD` | System | `clock_timestamp() >= expires_at` |
| `ACTIVE` / `GRACE_PERIOD` | `START_FINALIZATION` | `FINALIZING` | Candidate / System | Acquires lease (`finalizing_by`, `state_version` CAS) |
| `FINALIZING` | `RECOVER_STUCK_FINALIZATION` | `FINALIZING` | System | Reclaims expired crash lease |
| `FINALIZING` | `FINALIZE_SUCCESS` | `SUBMITTED` | System | Transactional artifact seal (`UNIQUE(session_id)`) |
| `ACTIVE` / `PAUSED` / `GRACE_PERIOD` / `FINALIZING` | `TERMINATE` | `TERMINATED` | Proctor / System | Terminal lockout |

- **PostgreSQL `clock_timestamp()` Deadlines & CAS Concurrency:** Database-level conditional updates ensure autosaves (`PATCH /api/v1/sessions/:sessionId/workspace`) fail with HTTP `410 SESSION_EXPIRED` after `expires_at` or HTTP `409 INVALID_STATE` outside `ACTIVE`.
- **Durable Autosave Idempotency (`session_autosave_mutations`):** Requires `baseRevision` and `clientMutationId` (`400 VALIDATION_FAILED` if omitted). `UNIQUE(session_id, client_mutation_id)` + SHA-256 `computeCanonicalRequestHash` makes identical network retries idempotent while rejecting stale revisions or conflicting content reuse with HTTP `409`.
- **Background Expiry & Crash Recovery (`SessionExpiryProcessor`):** Sweeps expired sessions and reclaims stuck `FINALIZING` leases cleanly across API restarts.
- **Unified Practice Studio (`PracticeStudio.tsx`) & Pilot Showcase (`ProductBentoShowcase.tsx`):** Practice catalog supports single-file and multi-file `repository_task` challenges, **Weak AI Mode (`flawed_junior`)**, **Strict Exam Mode** countdown with auto-submit, and interactive stakeholder showcase mode.

### 4.4 AI Policy & Guardrails
- **4 Canonical Per-Task AI Policy Modes (`TaskAIPolicyModeSchema` & `TASK_AI_POLICY_GUARDRAILS`):**
  1. `prohibited`: UI copilot & input disabled (`maxCompletionTokens: 0`, `reasoningEffort: "low"`); `POST /api/v1/answers/generate` rejects with HTTP `403 AI_PROHIBITED_FOR_TASK`.
  2. `restricted_explainer`: AI answers architectural/syntax questions (`maxCompletionTokens: 900`, `reasoningEffort: "low"`); server strips generated code/diffs (`code: ""`, `codeChanges: []`).
  3. `full_copilot`: Collaborative explanations and unified diff proposals (`maxCompletionTokens: 1600`, `reasoningEffort: "medium"`) with mandatory explicit diff review (**AD #7**).
  4. `flawed_junior`: Weak-AI simulation mode enforcing `SYSTEM_FLAWED_JUNIOR_PROMPT`, **`maxCompletionTokens: 700` & `reasoningEffort: "low"`** budget guardrails for reasoning models (`$0.25` protection), and **server-side `allowedModel` locking** in `answers.ts` (blocking client `?model=` escalation) to test whether candidates critically catch shallow/buggy AI suggestions.
- **Per-Policy Completion & Reasoning Ceilings & Server-Side `taskId` Authority (`resolveTaskPolicyGuardrails`):** Enforces hard per-policy `maxCompletionTokens` and `reasoningEffort` caps server-side in `answers.ts` and `ai-core` so high-verbosity reasoning traces cannot silently exhaust the `$0.25` session cap. Candidate AI calls verify `query.taskId` against `session.workspaceSnapshot.activeTaskId` (mutated explicitly via `POST /api/v1/sessions/:sessionId/active-task`), rejecting cross-task policy cherry-picking with `403 TASK_NOT_ACTIVE`.
- **Dynamic Diff-Anchored Post-Fix Comprehension Defense (`DefensePromptsService`, `POST /api/v1/sessions/:sessionId/defense-prompts`):** Computes real starter-to-latest workspace file diffs alongside `ai_patch_decision` events, wraps untrusted code inside `<untrusted_code>` delimiters, runs as company overhead (zero deduction from the candidate's `$0.25` AI budget per **AD #4**), enforces a 4s timeout with deterministic diff-heuristic fallback, and seals both `defensePrompts` and `defenseResponses` into `submission_artifacts` and decision reports.
- **Prompt Injection Defense:** Candidate code and prompts are isolated inside `<untrusted_question>` and `<untrusted_code>` delimiters.

### 4.5 Runner Isolation
- **Fail-Closed Security Gate (`RUNNER_EXECUTION_ENABLED`):**
  - Configured in `apps/api/src/config.ts`: defaults to `false` in `development` and `production`, and `true` only in `NODE_ENV=test` unless explicitly enabled.
  - When closed, `POST /api/v1/code/validate` returns HTTP `403 RUNNER_EXECUTION_DISABLED` and `SubmissionService` records `TestExecutionStatus = NOT_RUN` (`passed: null`, `exitCode: null`), while `AssessmentWorkspace.tsx` renders a non-blocking policy notice and preserves `Submit Solution`.
- **Bounded Execution Queue & Concurrency Guard (`RunnerExecutionCoordinator`, `runner_execution_jobs`):**
  - PostgreSQL-backed `runner_execution_jobs` enforces a partial unique constraint (`uniq_runner_active_session` on active `QUEUED`/`RUNNING` per session) rejecting overlapping same-session submissions with HTTP **`429 RUN_ALREADY_IN_PROGRESS`**.
  - `BoundedSemaphore` (`RUNNER_MAX_CONCURRENT_JOBS`, `RUNNER_QUEUE_TIMEOUT_MS`) caps parallel container validations across the worker fleet and returns HTTP **`503 RUNNER_BUSY`** mapped to `TestExecutionStatus = UNAVAILABLE` under saturation, with startup recovery reclaiming stale crashed `RUNNING` leases.
- **Full TypeScript Transpiler, Sandboxed Hidden Verifier & Residual Risk Mitigations (`services/code-runner/src/ts-transpiler.ts`, `runner.ts`, `hidden-verifier.ts`, `compilers.ts`):**
  - Transpiles virtual workspaces into ES modules prior to execution (`enum`, parameter properties, multi-file relative imports).
  - Python main harness runs inside frame locals (`__copilot_main()`), isolates candidate/test code inside a fresh dict namespace (`__cand_ns`), splits result markers as UTF-8 byte halves across separate closures, and catches `BaseException`/`SystemExit` around candidate execution; TS/JS main harness receives `ipcNonce` solely over the first IPC message (`COPILOT_INIT_NONCE`), locks `process.send`/`process.channel` to `undefined`, and restricts `--allow-fs-read=<each file>`. Server-side validation checks exact ordered `test("...")` names extracted from `testCode`.
  - **Out-of-Process Split Verifier Isolation (`POST /verify-hidden`, `CodeRunnerClient.verifyHidden`, `OciGvisorExecutionProvider.executeSplitHidden`):** Fastify (`apps/api`) never executes candidate or hidden-probe code locally (`architecture-no-local-runner.test.ts` fails CI if any non-test `apps/api/src/**` file imports `executeCodeInSandbox` or `executeSplitHiddenVerification`), dispatching hidden probes via `RunnerExecutionCoordinator` -> `POST /verify-hidden` (mapping unreachable/busy runners to `TestExecutionStatus = UNAVAILABLE` without local host fallback) and matching built-in probes strictly by template `slug` (`findFlagshipHiddenProbe`). Inside the runner, Process 1 (untrusted candidate + input probe) receives full main-harness restrictions (Python `BlockedSecurityModule`, `os.*` traps, fresh namespace, `sys.addaudithook` `/proc`/`/sys` & workspace-root guards; TS/JS `--permission --allow-fs-read=<each file>` + network traps; empty child `env: {}`). To prevent `/proc/<ppid>/environ` reads of `CODE_RUNNER_SECRET`, OCI/gVisor mode runs Process 1 inside its own ephemeral rootless `runsc` container (`--network=none --read-only --user=1000:1000`, separate PID namespace), and local POSIX root mode drops privileges to an unprivileged UID (`RUNNER_PROBE_UID=65534` / `nobody`) while Process 2 (trusted `evaluatorScript`) runs afterward in its own empty directory with zero candidate files.
  - **Verification Trust Labels & Documented Known Limitations (Attacks D & E):** Every coding/repository task result and submission log records an explicit trust label: `"Verified out-of-process (hidden probe)"` vs `"In-process tests — advisory, can be gamed"` (with Studio publishing warnings whenever a `repository_task` or `coding_challenge` lacks a hidden probe). Tasks graded solely by in-process tests remain permanently vulnerable to **Attack D** (returning an always-equal `__eq__` comparator object; defeated by split JSON observation probes) and **Attack E** (obfuscated `getattr` frame-walks into closure state), so unprobed/custom ZIP tasks must be reviewed via code diff and dynamic defense answers. Compiled polyglot runners (`go`, `java`, `cpp`, `rust`) require `> 0` parsed assertions (`Go`, `Rust`) or post-suite cryptographic runtime sentinels (`Java`, `C++`) and return `COMPILER_NOT_FOUND` (exit `127`) when absent. Unsandboxed `local`/`fallback` modes are blocked in `NODE_ENV=production`, CORS is disabled on `services/code-runner`, and non-OCI execution always reports `sandboxed: false`.
- **Decoupled Runner Microservice & OCI/gVisor Digest Guard (`services/code-runner/src/server.ts`, `oci-gvisor.ts`, `runtime-policy.ts`):**
  - Endpoints: public `GET /health`, mutual-token authenticated (`CODE_RUNNER_SECRET`) `GET /environment`, `POST /validate`, and `POST /verify-hidden` (`executionMode`: `auto` | `oci` | `local`; `oci` fails closed with `OCI_EXECUTION_BLOCKED` and `production` forbids `local`/fallback).
  - `LANGUAGE_RUNTIME_PROFILES` (`packages/contracts/src/runtime-policy.ts`) is aligned 1:1 with `deploy/linux-runner/images/runtime-manifest.json` (`Node v22.11.0`, `Python 3.12.7`, `Go 1.23.2`, `OpenJDK 21.0.5`, `GCC 14.2.0`, `Rust 1.81.0`) and carries `digestVerified: false` until Gate 2 builds & verifies real container images (`OciGvisorExecutionProvider` refuses unverified digests unless explicitly overridden).
  - Execution worker runs with **zero DB credentials and zero AI provider keys**; end-to-end Linux `runsc` container validation is **pending Staging Gate 2** (not yet validated live).
- **Hardened Multi-File `workspace-materializer.ts`:** Validates multi-file virtual payloads (`files`, `entryTestFile`), enforcing POSIX path normalization, traversal/null-byte/drive-letter rejection, reserved harness filename protection (`runner.ts`, `runner.mjs`, `__sandbox_tests__.{ts,js,mjs}`, etc.), max `50` files, and `512 KB` total workspace byte cap.
- **Production Linux gVisor (`runsc`) & Honest Polyglot Execution ([deploy/linux-runner/images/runtime-manifest.json](./deploy/linux-runner/images/runtime-manifest.json)):** Targets Ubuntu 24.04 + rootless Podman + gVisor (`runsc`, `--network=none`, `--read-only`, non-root UID `1000:1000`) with **12 adversarial gates** in `deploy/linux-runner/verify-security.sh` across **Node.js v22.11.0 LTS / TypeScript 5.6.3**, **Python 3.12.7**, **Go 1.23.2**, **OpenJDK 21.0.5**, **GCC 14.2.0 (`g++ (Debian 14.2.0-6) 14.2.0`, GNU libc 2.36)**, and **Rust 1.81.0 (`rustc 1.81.0` / `cargo 1.81.0`)**. Compiled polyglot targets (`go`, `java`, `cpp`, `rust`) always execute through real compilers (`executePolyglotCompiler`, never heuristic syntax checks) and return explicit `COMPILER_NOT_FOUND` (`success: false`, `passed: false`, exit `127`) when toolchains are absent.
- **4-State `TestExecutionStatus` Contract:** `SUCCESS`, `FAILURE`, `NOT_RUN`, and `UNAVAILABLE` (runner unreachable or saturated preserves submission artifact without dropping candidate work).

### 4.6 Telemetry & Proctoring
- **Append-Only Monotonic Audit Stream (`SessionEventsService`):** Batch-ingested events (`POST /api/v1/sessions/:sessionId/events`) with client `sequenceNumber` deduplication and candidate `sessionId` anti-IDOR guards, covering candidate UI events (`session_started`, `code_snapshot`, `test_run`, `ai_query`, `ai_patch_proposed`, `ai_patch_decision`, `window_blur`, `window_focus`, `paste_detected`) and server lifecycle/proctor events (`proctor_flag`, `session_paused`, `session_resumed`, `session_soft_expired`, `session_finalization_started`, `session_auto_finalized_by_server`, `session_stuck_finalization_recovered`, `session_submitted`, `session_terminated`).
- **Factual Evidentiary `IntegrityService` (Zero 0–100 Scores):**
  - Reports transparent factual signals: `focusRatePercent`, `totalOffScreenDurationSeconds`, `unattributedPasteCount` & `unattributedPasteChars` (clipboard pastes `>50` chars not matching accepted AI diffs), `incidentFlagsCount`, and operational `reviewStatus` (`verified` | `review_recommended` | `unresolved_incident`).
  - Zero 0–100 composite integrity scores, zero risk bands, zero score deductions, and zero keystroke cadence monitoring.
- **Proctor Controls (`owner`, `admin`, `interviewer` only):** Authenticated emergency `POST /:sessionId/pause` and `POST /:sessionId/resume` extend `expires_at` by the exact paused millisecond delta and record monotonic audit events. Incident creation/resolution is tracked in `proctor_incidents`.

### 4.7 Scoring & Calibration
- **7-Dimension Rubric Engine (`packages/scoring-engine`):** Evaluates Code Comprehension (20%), Problem Framing (10%), AI Collaboration (15%), Critical Evaluation (15%), Debugging & Implementation (20%), Testing & Verification (15%), and Technical Explanation (5%).
- **Fair Dynamic Weight Redistribution:** When candidates work autonomously without AI queries (`aiQueriesCount === 0`) or when a task sets `aiPolicy.mode === "prohibited"`, AI dimensions receive `isNotApplicable: true` (0 weight) and their weights redistribute cleanly across the 5 technical dimensions so scores remain normalized to 100.
- **Blind Multi-Reviewer Calibration & Hiring Reports:** Evaluators submit independent scorecards (`POST /api/v1/sessions/:sessionId/evaluations`); peer scores stay masked until submission, automated spread variance (`>15%`) triggers calibration alerts, `GET .../scorecard/ai-draft` remains blocked (`409 SUBMIT_OWN_EVALUATION_FIRST`) until independent submission, viewing the draft persists `ai_draft_viewed_at` (`0008_tough_kid_colt.sql`) and locks subsequent evaluation overwrites (`409 EVALUATION_LOCKED_AFTER_AI_DRAFT`), and `ReportService` generates **HMAC-signed tamper-evident** HTML/PDF decision reports embedding **change-detecting** `submissionFingerprint` + `templateContentHash` digests.

### 4.8 Integrations & Data Governance
- **Dual-Engine Persistence (`apps/api/src/db/`):** Drizzle ORM over 19 normalized tables (`organizations`, `organization_members`, `assessment_templates`, `assessment_versions`, `candidate_invitations`, `assessment_sessions`, `session_events`, `submission_artifacts`, `reviewer_evaluations`, `usage_events`, `webhook_subscriptions`, `proctor_incidents`, `session_autosave_mutations`, `magic_link_tokens`, `auth_rate_limits`, `runner_execution_jobs`, `revoked_tokens`, `disclosure_receipts`, `retention_purge_logs`) supporting pooled PostgreSQL (`DATABASE_URL`) and embedded `@electric-sql/pglite` across 9 versioned SQL migrations (`apps/api/drizzle/0000`–`0008`). External PostgreSQL startup runs `verifyProductionSchema()` and fails fast on missing migrations without executing boot-time DDL. Direct `POST /api/v1/sessions` creation requires `versionId` (`400 VERSION_REQUIRED`) when `APP_ENV` is `pilot` or `production`.
- **Synchronized 90-Second Session Replay (`SessionReplayService`, `SessionReplayPlayer.tsx`):** `GET /api/v1/sessions/:sessionId/replay` (`assertCompanyMember` guarded) reconstructs chronological keyframes (`codeFiles`, AI interactions, test results) and clickable inflection markers (`ai_patch_accepted`, `ai_patch_rejected`, `first_tests_passed`, `unattributed_paste`, `session_paused`, `session_resumed`) while omitting internal `accommodation_applied` events.
- **EU AI Act Article 50 Compliance, Automated Retention & Override Audit:** Persists HMAC-signed **tamper-evident** `disclosure_receipts` across every assessment section's `disclosedAiModes` on candidate consent (sealed into JSON/HTML `ReportService` exports), executes periodic and manual `DataRetentionProcessor` purges per `organizations.dataRetentionDays` (`30 | 90 | 180 | 365`) logged to `retention_purge_logs`, and serves `owner`/`admin`-only Human-vs-AI Override, Calibration Variance, and Zero-AI Fairness Parity metrics (`GET /api/v1/organizations/:orgId/compliance/override-audit` + `ComplianceAuditPanel.tsx` JSON/HTML exports) strictly excluding post-draft evaluations and marking contaminated sessions `"no independent evaluation"`.
- **Transactional Email Delivery (`EmailDeliveryService`):** Pluggable `SmtpEmailProvider` (`nodemailer` TLS/STARTTLS transport with strict CRLF header injection sanitization), `ResendEmailProvider`, masked `ConsoleEmailProvider`, and `TestEmailProvider`.
- **ATS/HRIS Webhooks & AI Cost Analytics:** Organization-scoped webhook subscriptions (`POST /api/v1/webhooks/subscriptions`) signed with HMAC-SHA256 + retry backoff; real-time AI spend ledger, 30-day linear burn forecast, and anomaly detection (`/api/v1/analytics/*`).
- **Multimodal OCR Screen Capture Ingest:** `POST /api/v1/capture/extract-question` (10 MB payload guard, multi-provider vision extraction + offline heuristic fallback across all 7 languages) and Practice presets.
- **Candidate Data Erasure & Request Intake (`DELETE /api/v1/sessions/:sessionId/data`, `POST .../erasure-request`):** Direct hard-deletion is restricted strictly to `owner`/`admin` (blocking candidates from wiping proctor/session evidence mid-review; candidates submit non-destructive `erasure-request` audit notices instead). Authorized hard deletion cascades across session, events, submission artifacts, proctor incidents, and `disclosure_receipts` while scrubbing `candidate_invitations` PII (`candidateEmail`, `candidateName`, `accommodationNote`, invalidated `invitationToken`) across both PostgreSQL and in-memory `CandidateInvitationService` maps without silent `.catch(() => 0)` masking.
- **Runtime & Deployment Hygiene:** Primary B2B client runs as a React 19 Vite Web SPA (`VITE_API_BASE_URL` configurable for separate frontend hosting, with Electron restricted to optional local/dev usage); API runs on Node 22 Maintenance LTS (scheduled upgrade target: **Node 24 LTS**). See [deploy/STAGING_CUTOVER_RUNBOOK.md](./deploy/STAGING_CUTOVER_RUNBOOK.md).

---

## 5. End-to-End Persona Workflows

### Workflow 1: Company Admin / Recruiter
1. Sign in via single-use Magic Link (`POST /api/v1/auth/magic-link/request` -> email link -> `/magic-link/verify`).
2. Author a multi-task evaluation in **Company Assessment Studio** (`question_set`, `coding_challenge`, `repository_task` with optional ZIP upload and per-task AI policy: `prohibited`, `restricted_explainer`, `full_copilot`, or `flawed_junior`).
3. Publish an immutable SHA-256 version (`POST /api/v1/templates/:templateId/versions`) and dispatch a 32-byte cryptographic invitation email (`POST /api/v1/invitations`) specifying invite validity window and timed attempt duration.

### Workflow 2: Candidate Journey
1. Open `?invite=<token>` -> `CandidateOnboarding.tsx` verifies invitation metadata (`GET /api/v1/invitations/verify/:token`) without exposing hidden tests or answers.
2. Check the integrity agreement and click **Begin Assessment** -> provisions a server-authoritative `ACTIVE` session and isolates navigation tabs during the timed exam.
3. Collaborate inside `AssessmentWorkspace.tsx`: switch multi-file repository tabs, query policy-scoped AI, inspect proposed unified diffs (**Accept** or **Reject**), click **Run Tests** (executing in sandbox when enabled, or showing the fail-closed `RUNNER_EXECUTION_DISABLED` policy notice while preserving code), relying on idempotent 20s CAS autosave (`PATCH /workspace`).
4. Click **Submit Solution**, enter root-cause explanation + diff-anchored defense responses, and lock into `SUBMITTED` receipt view with SHA-256 `submissionFingerprint`.

### Workflow 3: Proctor & Technical Emergency Intervention
1. Open **Live Proctor & Integrity** in `CompanyDashboard.tsx`.
2. Review factual telemetry (`focusRatePercent`, off-screen dwell, unattributed pastes, `reviewStatus`) and log or resolve `proctor_incidents` (annotations only, no composite score penalties).
3. On technical disruptions, click **Pause Session** (`POST /pause`) -> freeze countdown; click **Resume Session** (`POST /resume`) -> extends `expiresAt` by exact paused duration.

### Workflow 4: Reviewer & Hiring Committee
1. Inspect AST diffs, test status (`SUCCESS` | `FAILURE` | `NOT_RUN` | `UNAVAILABLE`), and `defenseResponses`.
2. Submit blind 7-dimension ratings (`POST /evaluations`), resolve >15% variance flags on the **Calibration Board**, and export signed HTML/PDF Decision Reports (`GET /report/export`).

### Workflow 5: Local Developer Verification
```bash
pnpm install
pnpm --filter ./packages/* run build
pnpm --filter @ai-copilot/api build
pnpm run typecheck                    # Verifies tsc --noEmit across all 12 workspace projects (12/12 green)
pnpm test                             # Runs automated Vitest tests across workspace packages (use `pnpm -r --workspace-concurrency=1 run test` on Windows)
pnpm run test:e2e                     # Runs headless end-to-end journey suite (1/1 green)
pnpm run verify:load -- --self-hosted # Runs 20-candidate concurrent HTTP load & invariant drill
```
To test live **Run Tests** execution locally on a trusted machine, start the API with `RUNNER_EXECUTION_ENABLED=true` (leaving it `false` for pilot/untrusted sessions).

---

## 6. API Gateway Endpoints Contract

Fastify REST API (`apps/api`, default port `4000`):

| Group | Method & Route | Auth / RBAC | Purpose |
| :--- | :--- | :---: | :--- |
| **Health** | `GET /health` | Public | Server readiness & active AI providers |
| **Auth** | `POST /api/v1/auth/magic-link/request`, `POST /api/v1/auth/magic-link/verify`, `POST /api/v1/auth/logout`, `POST /api/v1/auth/token`, `GET /api/v1/auth/me` | Public / Bearer JWT | Passwordless login, JWT verification & dev-gated `/persona-token` |
| **Orgs** | `GET/POST /api/v1/organizations`, `GET .../organizations/:orgId`, `PATCH .../retention`, `GET/POST/PATCH/DELETE .../members` | Bearer JWT (`admin`, `owner`) | Multi-tenant orgs, retention windows & sole-owner guarded RBAC |
| **Templates & Versions** | `GET/POST/PATCH/DELETE /api/v1/templates`, `GET .../flagship`, `POST .../flagship/:slug/clone`, `POST .../publish`, `POST .../repository/upload-zip`, `GET/POST .../versions`, `GET /api/v1/versions/:id(/verify)` | Company Member (`admin`, `owner`) | Multi-task studio CRUD, flagship seed catalog, ZIP ingest & SHA-256 locking |
| **Invitations** | `GET/POST /api/v1/invitations`, `GET /api/v1/invitations/verify/:token`, `POST /api/v1/invitations/accept/:token`, `POST /api/v1/invitations/:id/revoke` | Company / Public Token | Accommodated invites, AI disclosure verification/receipts & session ignition |
| **Sessions & Submission** | `GET/POST /api/v1/sessions`, `GET /api/v1/sessions/:id`, `GET .../heartbeat`, `PATCH .../workspace`, `POST .../active-task`, `POST .../defense-prompts`, `POST .../submit`, `GET .../submission`, `POST .../erasure-request`, `DELETE .../data` | Scoped Candidate / Company (`owner`, `admin` for `DELETE`) | 7-state FSM runtime, CAS autosave, server active-task lock, dynamic defense, erasure intake & `owner`/`admin` hard erasure |
| **Replay & Telemetry** | `POST/GET /api/v1/sessions/:id/events`, `GET .../replay`, `POST .../pause`, `POST .../resume`, `POST .../terminate`, `GET .../integrity`, `GET/POST .../incidents`, `POST .../incidents/:incId/resolve` | Candidate (ingest) / Company (`assertCompanyMember`) | Monotonic telemetry stream, 90s session replay & pause/resume audit |
| **Compliance & Audit** | `GET /api/v1/organizations/:orgId/compliance/override-audit(/export)`, `GET .../disclosure-receipts`, `POST .../retention-sweep` | Company (`admin`, `owner` only) | Human-vs-AI override & Zero-AI parity audit, receipts & manual retention sweeps |
| **Calibration & Reports** | `GET/POST /api/v1/sessions/:id/evaluations`, `GET .../calibration`, `GET .../scorecard/ai-draft`, `GET .../report(/export)` | Reviewer / Interviewer / Admin (`assertCompanyMember`) | Blind 7-dimension calibration, read-only advisory AI draft after human submission (`403` before), and HMAC-signed reports |
| **AI & Usage** | `POST /api/v1/answers/generate`, `GET /api/v1/providers`, `POST /api/v1/questions/extract`, `GET /api/v1/usage(/sessions)` | Candidate (task-locked) / Bearer | Policy/model/task-locked AI copilot & atomic budget usage ledger |
| **Sandbox Gate** | `GET /api/v1/code/validate/status`, `POST /api/v1/code/validate` | Bearer JWT / Candidate | Runner gate status & gVisor/isolated test dispatch (`403` when gated) |
| **Webhooks & Analytics** | `GET/POST/DELETE /api/v1/webhooks/subscriptions`, `POST .../test`, `GET /api/v1/webhooks/logs`, `GET /api/v1/analytics/(ai-costs\|burn-rate\|anomalies)` | Company (`admin`, `owner`) | Signed ATS/HRIS webhooks & AI spend analytics |
| **Practice & Capture** | `GET /api/v1/practice/challenges(/:id)`, `POST /api/v1/practice/assist`, `POST /api/v1/practice/evaluate`, `POST /api/v1/practice/validate`, `POST /api/v1/capture/extract-question`, `GET /api/v1/capture/sample-presets` | Bearer JWT (per-IP rate-limited) | Solution-scrubbed practice catalog, challenge-locked AI assist, sandbox runs & OCR challenge import |

---

## 7. Security, Privacy & Sandboxing Model

1. **Secrets Isolation:** AI provider keys (`GROQ_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`), `JWT_SECRET`, `CODE_RUNNER_SECRET`, and `DATABASE_URL` reside solely in backend services, never bundled into Electron/renderer assets and stripped from sandbox runner child processes.
2. **Untrusted Execution Isolation:** Code execution defaults to fail-closed (`RUNNER_EXECUTION_ENABLED=false`) outside `NODE_ENV=test`. Designed for Linux rootless Podman + gVisor (`runsc`, `--network=none`, read-only rootfs, non-root UID, cgroups v2); `runtime-policy.ts` and `runtime-manifest.json` enforce `digestVerified: false` until production container images and `runsc` isolation pass Staging Gate 2 end-to-end.
3. **Tenant & Session Scoping:** JWT claims scope candidate access strictly to their single `sessionId`, reject company-route probes with HTTP `403`, and prevent cross-tenant `/assessment/*` policy/budget lookups.
4. **Data Protection (DPDP Act / GDPR):** Candidate sessions and artifacts support `owner`/`admin`-authorized hard deletion (`DELETE /api/v1/sessions/:sessionId/data`) plus immediate in-memory invitation/receipt eviction and token invalidation (blocking candidate mid-review evidence tampering while logging `POST .../erasure-request` intake), alongside PII masking in logs and blind evaluator views.

---

## 8. Automated Verification & CI Pipeline

Live test and PostgreSQL 16 integration verification are defined in **[.github/workflows/ci.yml](./.github/workflows/ci.yml)** (`unit-and-e2e` on Ubuntu 24.04 with Go, Java, GCC, and Rust toolchains + `postgres-16-integration` against PostgreSQL 16 + staging concurrency drill) rather than maintaining static test-count badges here.

| Package / Harness | Verification Scope | Local Command |
| :--- | :--- | :--- |
| `tasks/frontend-ticket-queue` | Priority sorting, immutability, undefined tag safety | `pnpm --filter @ai-copilot/frontend-ticket-queue test` |
| `packages/contracts` | Zod schemas: FSM, multi-file sandbox, replay, compliance (`disclosedAiModes`), shared secret strength, `sandboxed` truthfulness | `pnpm --filter @ai-copilot/contracts test` |
| `packages/ai-core` | Orchestrator routing, `flawed_junior` flagship traps & defense prompt parsing | `pnpm --filter @ai-copilot/ai-core test` |
| `packages/context-engine` | AST extraction, secret exclusion & token packing | `pnpm --filter @ai-copilot/context-engine test` |
| `services/code-runner` | Multi-file workspace materializer, traversal & ZIP inflation guards, frame-local Python & IPC-nonce JS isolation, hardened `/verify-hidden` split probe Process 1 (`BlockedSecurityModule`, `sys.addaudithook`, `--permission`, empty `env`), server test-name verification, compiled Go/Java/C++/Rust zero-test/sentinel guards, OCI/gVisor manifest guards | `pnpm --filter @ai-copilot/code-runner test` |
| `packages/ai-provider-*` (`groq`, `openai`, `anthropic`, `google`) | Provider adapters, JSON repair, cost tracking & reasoning guardrails | `pnpm --filter "@ai-copilot/ai-provider-*" test` |
| `packages/scoring-engine` | 7-dimension rubric & dynamic N/A weight redistribution | `pnpm --filter @ai-copilot/scoring-engine test` |
| `apps/api` | Zero-trust auth matrix, magic links/revocation, DB-backed persistent AI budget (`402`), PostgreSQL single-instance advisory locks, awaited DB writes (`CalibrationRepository.update` / 5xx propagation), per-file isolated PG test DBs (`API_LOCK_KEY`), post-draft `409` evaluation lock (`0008`), pilot `versionId` lock, external `FLAGSHIP_SEED_PATH` isolation, inflation-capped ZIP ingest, per-section EU AI Act receipts (`0007`), `nodemailer` SMTP sanitization, replay, dynamic defense & erasure redaction | `pnpm --filter @ai-copilot/api test` |
| `apps/desktop` | React 19 B2B Web App + Optional Dev Shell: `CandidateOnboarding` (per-section AI disclosure), `AssessmentWorkspace`, `PracticeStudio`, `CompanyAssessmentStudio` (`ApiClient` upload/auth), `SessionReplayPlayer`, `CompanyDashboard` (advisory draft after human score) & `ComplianceAuditPanel` | `pnpm --filter @ai-copilot/desktop test` |
| `e2e` | End-to-end journey: Magic Link -> Flagship clone/publish -> Invite -> Multi-section consent -> Multi-file fix & `flawed_junior` reject -> Defense submit -> Scorecard & Replay | `pnpm run test:e2e` |
| `verify:load` | 20-candidate concurrency, idempotent CAS autosave, runner `429`/`403` lock & artifact uniqueness drill | `pnpm run verify:load -- --self-hosted` |
| **Strict Typecheck** | Strict `tsc --noEmit` across all 12 workspace projects | `pnpm run typecheck` |
