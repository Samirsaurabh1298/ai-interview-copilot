# AI Coding Assessment Platform: Enterprise B2B Technical Evaluation System

[![CI Verification](https://github.com/Samirsaurabh1298/ai-interview-copilot/actions/workflows/ci.yml/badge.svg)](./.github/workflows/ci.yml)
[![Typecheck](https://img.shields.io/badge/typecheck-12%2F12%20green-brightgreen.svg)](./.github/workflows/ci.yml)
[![Node.js](https://img.shields.io/badge/node-v22%20LTS%20(target%20v24%20LTS)-blue.svg)](https://nodejs.org)
[![pnpm](https://img.shields.io/badge/pnpm-v12.16.1-orange.svg)](https://pnpm.io)
[![Database](https://img.shields.io/badge/database-PostgreSQL%20%2B%20Drizzle%20ORM%20(19%20Tables)-336791.svg)](https://orm.drizzle.team)
[![Accessibility](https://img.shields.io/badge/WCAG-2.2%20AA%20Compliant-purple.svg)](https://www.w3.org/WAI/standards-guidelines/wcag/)

> **A production-grade B2B web engineering assessment platform (React 19 Web Application primary client) built to evaluate how software engineers debug real multi-file codebases, critically scrutinize AI assistance, and defend engineering decisions.**

---

## Documentation Map

- **For Engineering Leaders, Recruiting & Security Buyers (Business Case & Product Value):** [BUYER.md](./BUYER.md)
- **System Architecture & Subsystem Specs (`HEAD = Loop 15.1.2`):** [PROJECT_OVERVIEW.md](./PROJECT_OVERVIEW.md)
- **Staging Cutover & 4-Gate Launch Runbook:** [deploy/STAGING_CUTOVER_RUNBOOK.md](./deploy/STAGING_CUTOVER_RUNBOOK.md)
- **Chronological Release & Loop History:** [CHANGELOG.md](./CHANGELOG.md)

---

## Core Architectural Highlights

1. **Zero-Trust Auth, Multi-Tenant RBAC, Magic Links & Server Revocation:** Global default-deny Bearer JWT `preHandler`, fail-fast secret checks (`JWT_SECRET` / `CODE_RUNNER_SECRET` outside `NODE_ENV=test`), timing-safe HMAC-SHA256 JWTs, SQL-backed single-use 32-byte SHA-256 Magic Links (15-min TTL, anti-enumeration, persistent DB rate limiting in `auth_rate_limits`), database-backed `revoked_tokens` (`POST /api/v1/auth/logout`) + `token_version` invalidation, sole-owner guards, and `assertCompanyMember` boundaries blocking candidate tokens (`403 FORBIDDEN`) across all company routes and reports.
2. **Company Assessment Studio, External Flagship Seed Isolation & ZIP Authoring:** Visual multi-task builder supporting `question_set`, `coding_challenge`, and multi-file `repository_task` sections; in `pilot`/`production` bundled flagships stay Practice Studio-only unless loaded from `FLAGSHIP_SEED_PATH`; streaming PKZip imports (inflation-capped decompression), hidden test scrubbing, and snapshot-based SHA-256 change-detecting versioning.
3. **7-State Lifecycle FSM & Durable Autosave Idempotency:** Explicit server-authoritative FSM (`CREATED`, `ACTIVE`, `PAUSED`, `GRACE_PERIOD`, `FINALIZING`, `SUBMITTED`, `TERMINATED`), PostgreSQL `clock_timestamp()` deadlines, lease-fenced crash recovery (`SessionExpiryProcessor`), and `session_autosave_mutations` idempotency (`baseRevision`, `clientMutationId`, SHA-256 change-detecting request hashing).
4. **Per-Task AI Policies, Weak-AI Simulation & Dynamic Diff-Anchored Defense:** Enforces 4 canonical AI modes (`prohibited`, `restricted_explainer`, `full_copilot`, `flawed_junior`) with DB-backed cross-restart budget reservation, server-side `allowedModel`/provider locking, mandatory explicit candidate diff review (**AD #7**), XML prompt-injection isolation (`<untrusted_code>`), dynamically generated diff- and patch-anchored defense prompts (`POST /sessions/:id/defense-prompts`, company overhead outside candidate AI budgets with `<4s` deterministic heuristic fallback), and read-only advisory AI scoring drafts unlocked only after independent human scorecard submission.
5. **Fail-Closed Sandbox Gate, Bounded Queue & Linux gVisor Isolation:** `RUNNER_EXECUTION_ENABLED` defaults to `false` outside `NODE_ENV=test` (returning HTTP `403 RUNNER_EXECUTION_DISABLED` and `NOT_RUN`). DB-backed `runner_execution_jobs` enforces bounded queue backpressure (`uniq_runner_active_session` per-session lock, `429`), built-in `typescript` native/compiler stripping, multi-file `workspace-materializer.ts` guards, frame-local Python & runner-isolated `/verify-hidden` split-probe hidden verification (`apps/api` never runs candidate/probe code locally), IPC-nonce & per-file `--allow-fs-read` TS isolation, and Linux rootless Podman + gVisor (`runsc`) host isolation (with unsandboxed host `local`/`fallback` mode blocked in `production`, CORS removed from `code-runner`, and `sandboxed: false` flagged honestly). Automated test outputs carry explicit trust labels (`Verified out-of-process (hidden probe)` vs `In-process tests — advisory, can be gamed`), with Studio warnings for unprobed tasks.
6. **Synchronized 90-Second Session Replay & Factual Telemetry:** Chronological `SessionReplayTimeline` (`GET /sessions/:id/replay`, company-only) and interactive `SessionReplayPlayer.tsx` (`1x`/`2x`/`4x`, keyboard arrows, inflection markers for accepted/rejected patches, first test pass, pastes, pause/resume) paired with factual telemetry (`reviewStatus`) and **zero** 0–100 proctor scores or risk bands.
7. **Fair 7-Dimension Scoring & Blind Calibration:** AI token usage stays decoupled from competence scores (**AD #4**); autonomous zero-AI candidates and `prohibited` tasks receive `isNotApplicable: true` weight redistribution; blind multi-reviewer calibration flags `>15%` spread while humans own final hiring decisions (**AD #10**).
8. **EU AI Act Article 50 Compliance, Accommodations & Automated Retention:** HMAC-signed `disclosure_receipts` generated on consent across every assessment section's `disclosedAiModes` and sealed into hiring decision reports; server-computed `accommodationMultiplier` deadlines strictly redacted from blind reviewer endpoints; automated `DataRetentionProcessor` (`dataRetentionDays`: `30|90|180|365`) with anonymized `retention_purge_logs`; `nodemailer` SMTP transport with strict header CRLF sanitization; and `admin`/`owner`-only Human-vs-AI Override & Zero-AI Fairness Parity audit (`GET /organizations/:orgId/compliance/override-audit`) with 1-click JSON/HTML exports in `CompanyDashboard.tsx`.
9. **PostgreSQL / PGlite Persistence, Advisory Locks & Schema Safety:** 19 Drizzle tables across `0000`–`0008` migrations supporting pooled PostgreSQL and embedded `PGlite`; `verifyProductionSchema()` fails fast on unmigrated external production databases while embedded `PGlite` auto-initializes locally. Pilot API deployments run as a single Fastify instance guarded by PostgreSQL session advisory locks.

---

## Quick Start Guide

### 1. Prerequisites
- **Node.js**: `v22.x` Maintenance LTS (upgrade target: **Node 24 LTS**)
- **pnpm**: `v9.0.0` or higher (configured at `12.16.1`)

### 2. Install & Build Contracts
```bash
pnpm install
pnpm --filter @ai-copilot/contracts build
pnpm --filter @ai-copilot/code-runner build
pnpm --filter @ai-copilot/api build
```

### 3. Database Modes
- **Embedded Zero-Daemon Mode (Default):** Runs locally on WebAssembly PostgreSQL 16 (`PGlite`) with automatic DDL init.
- **Production PostgreSQL:** Set `DATABASE_URL` (e.g. `postgresql://postgres:password@localhost:5432/ai_copilot`) and apply Drizzle migrations (`apps/api/drizzle/`).

### 4. Run Locally
```bash
# Terminal 1: Fastify API Backend (Port 4000)
pnpm --filter @ai-copilot/api dev

# Terminal 2: Primary React 19 B2B Web App (Port 5173)
pnpm --filter @ai-copilot/desktop dev:renderer --host 0.0.0.0 --port 5173

# Terminal 3 (Optional Local/Dev Only): Desktop Electron Wrapper
pnpm --filter @ai-copilot/desktop start
```

Open **`http://localhost:5173`**. *(Note: `RUNNER_EXECUTION_ENABLED` defaults to `false` in `development`; set `RUNNER_EXECUTION_ENABLED=true` locally only when testing trusted challenges.)*

---

## Monorepo Verification

```bash
pnpm run typecheck                    # Strict tsc --noEmit across all 12 workspace projects
pnpm test                             # Linux/macOS full workspace test suite (on Windows use: pnpm -r --workspace-concurrency=1 run test)
pnpm run test:e2e                     # End-to-end journey test (e2e/critical-journey.e2e.test.tsx)
pnpm run verify:load -- --self-hosted # 20-candidate concurrency & invariant load drill (see CI workflow: .github/workflows/ci.yml)
```

---

## Supported Personas

- **Company Admin / Recruiter:** Configure tenant RBAC, sign in via Magic Links, author multi-task evaluations + ZIP repositories in Assessment Studio, lock SHA-256 versions, and send tracked email invitations.
- **Candidate:** Verify onboarding terms, solve question sets and multi-file repositories under server-authoritative deadlines, inspect/review AI diffs critically (including `flawed_junior` sessions), submit post-fix comprehension defenses, or train in Practice Studio.
- **Interviewer / Proctor:** Inspect factual focus/paste/dwell observations and telemetry timelines, annotate or resolve `proctor_incidents`, and pause/resume sessions with exact millisecond credit extension.
- **Reviewer / Hiring Manager:** Grade submissions blindly on 7 rubric dimensions, resolve >15% calibration spreads, inspect SHA-256 seals, and export evidence-linked HTML/PDF hiring reports.
- **Talent Ops & Leadership:** Integrate HMAC-SHA256 webhook events with external ATS/HRIS workflows and monitor token spend, 30-day burn forecasts, and anomaly alerts.
