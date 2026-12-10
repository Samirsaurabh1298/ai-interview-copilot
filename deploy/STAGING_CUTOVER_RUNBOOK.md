# Staging Cutover & Launch Verification Runbook (RC1 / Loop 14.0.3)

This runbook documents the **4 sequential launch gates** required to promote **RC1** (`HEAD = Loop 14.0.3`) from embedded local PGlite / fail-closed dev mode onto real staging **PostgreSQL 16** and an isolated **Linux gVisor (`runsc`) Code Runner**.

> **Environment Assumptions:**
> - **Node.js:** `v22.x` LTS (Maintenance LTS; upgrade plan targeting **Node 24 LTS** before Q3 production hardening).
> - **Primary B2B Client:** React 19 Web Application (`http://localhost:5173` / staging HTTPS origin). Electron shell in `apps/desktop` is an optional local/dev wrapper only.
> - **Migrations:** 7 sequential Drizzle SQL migrations (`apps/api/drizzle/0000`–`0006`) across **19 normalized tables**.
> - **Single API Instance Constraint:** Run **exactly one** `apps/api` instance against PostgreSQL 16 (and one background `SessionExpiryProcessor` / `DataRetentionProcessor`). Startup acquires PostgreSQL session advisory locks (`pg_try_advisory_lock`); a second instance fails fast with `"Another API instance holds the lock. This build supports exactly one API instance; see Loop 16."` Multi-instance API scaling ships in Loop 16.

---

## Gate 1: Cold-Boot PostgreSQL 16 Schema & Migration Integrity

Boot-time DDL (`ensureSchema()`) is strictly disabled when connecting to an external `postgres://` or `postgresql://` `DATABASE_URL` outside `NODE_ENV=test`. External API startup enforces `verifyProductionSchema()` and fails fast if any migration is missing.

### Exact Commands
```bash
# 1. Start or point to an empty PostgreSQL 16 database instance
export DATABASE_URL="postgresql://postgres:<password>@<pg-host>:5432/ai_copilot_staging"
export NODE_ENV="production"
export APP_ENV="pilot"

# 2. Apply all 7 Drizzle migrations (0000 through 0006)
pnpm --filter @ai-copilot/api exec drizzle-kit migrate

# 3. Verify Drizzle snapshot parity (optional pre-flight assertion)
pnpm --filter @ai-copilot/api exec drizzle-kit check

# 4. Build workspace packages and start API with fail-closed runner gate initially
export RUNNER_EXECUTION_ENABLED="false"
export JWT_SECRET="<32+-char-random-secret>"
export CODE_RUNNER_SECRET="<32+-char-runner-secret>"
pnpm --filter ./packages/* run build
pnpm --filter @ai-copilot/api build
pnpm --filter @ai-copilot/api start
```

### Pass Criteria
- `drizzle-kit migrate` applies `0000`–`0006` cleanly with zero errors.
- API logs show `Server listening at http://0.0.0.0:4000` with **zero boot-time DDL** executed by Node and `verifyProductionSchema()` passing all 19 tables, required columns, and partial/unique indexes.
- `GET /health` returns HTTP `200` with `"healthy": true` and `"engine": "postgres"`.

---

## Gate 2: Live Stage B Linux gVisor Code Runner Verification

Deploy the decoupled execution worker on a dedicated **Ubuntu 24.04 LTS** VM (no `DATABASE_URL`, no AI provider keys) using [deploy/linux-runner/setup-host.sh](./linux-runner/setup-host.sh) and validate all security boundaries before flipping `RUNNER_EXECUTION_ENABLED=true`.

### Exact Commands
```bash
# 1. On the dedicated Linux runner host: install Podman, gVisor (runsc), build 7 runtime images
cd deploy/linux-runner
sudo bash setup-host.sh

# 2. Run the 12-gate adversarial container security probe
sudo bash verify-security.sh

# 3. Verify mutual authentication from the API host
curl -i -s -X POST "https://<runner-host>:4100/validate" \
  -H "Content-Type: application/json" \
  -d '{"language":"typescript","code":"export const x=1;","testCode":""}'
# Expect HTTP 401 UNAUTHORIZED without CODE_RUNNER_SECRET

curl -i -s "https://<runner-host>:4100/environment" \
  -H "Authorization: Bearer ${CODE_RUNNER_SECRET}"
# Expect HTTP 200 with verified runsc / toolchain versions

# 4. Verify all 5 flagship repositories (including Go `go test`, Python, and TypeScript):
#    starter code MUST fail; reference solutions MUST pass 100%
RUNNER_EXECUTION_ENABLED=true \
CODE_RUNNER_URL="https://<runner-host>:4100" \
CODE_RUNNER_SECRET="${CODE_RUNNER_SECRET}" \
pnpm --filter @ai-copilot/api exec vitest run src/routes/loop-13-3-flagship-catalog.test.ts

# 5. Flip API feature gate and restart API service
export RUNNER_EXECUTION_ENABLED="true"
export CODE_RUNNER_URL="https://<runner-host>:4100"
```

### Pass Criteria
- `verify-security.sh` passes **12 / 12** adversarial isolation checks (`--network=none`, `--read-only`, `--runtime=runsc`, non-root `1000:1000`, PID/memory ceilings).
- Unauthenticated `POST /validate` returns HTTP `401`.
- Executable TypeScript, Python, and Go flagship challenges fail on starter trees and pass 100% on reference solutions.
- `GET /api/v1/code/validate/status` reports `"executionEnabled": true` and `"runtime": "gvisor_isolated"`.

---

## Gate 3: 20-Candidate Concurrency Load & Invariant Drill

Execute the real-HTTP 20-candidate concurrent load drill against the staging API (`APP_ENV=pilot`). Because demo login (`/auth/token`) is disabled in staging, obtain an admin/owner JWT via Magic Link login first and pass `ADMIN_TOKEN` + `ORG_ID`.

### Exact Commands
```bash
# 1. Obtain ADMIN_TOKEN via Magic Link email verification, then execute live drill:
API_BASE_URL="https://staging-api.example.com" \
ORG_ID="<staging-org-id>" \
ADMIN_TOKEN="<owner-magic-link-jwt>" \
pnpm run verify:load

# Local CI / pre-cutover self-hosted baseline drill:
pnpm run verify:load -- --self-hosted
```

### Pass Criteria
- All 20 concurrent candidate journeys complete end-to-end with **`invariantErrorsCount: 0`** and process exit code `0`:
  - `POST /invitations/accept/:token`: 20 / 20 `ACTIVE` sessions provisioned.
  - `PATCH /sessions/:id/workspace`: `baseRevision: 0` advances once; duplicate `clientMutationId` returns idempotent `200` (`revision === 1`); stale `baseRevision` returns HTTP `409 STALE_REVISION`.
  - `POST /code/validate`: Same-session simultaneous calls enforce HTTP `429 RUN_ALREADY_IN_PROGRESS` (never running two sandbox validations concurrently for one session); global congestion returns `503 RUNNER_BUSY` (`UNAVAILABLE`).
  - `POST /answers/generate`: Policy-locked `flawed_junior` queries preserve `$0.25` budget bounds (`0 <= consumedBudgetUsd <= 0.25`).
  - `POST /sessions/:id/submit`: Concurrent double-submits yield zero HTTP `500` errors and **exactly 1** sealed submission artifact per session.

---

## Gate 4: End-to-End Human Dogfood Sign-Off Checklist

Before opening pilot traffic to external customers, one operator + one reviewer must complete a live walkthrough on the staging web UI:

1. **Magic Link Auth (`owner` / `admin`):** Request login email on staging (`POST /api/v1/auth/magic-link/request`), confirm real email delivery without `debugToken` in payload, verify link, and confirm `POST /api/v1/auth/logout` invalidates the old JWT (`401 TOKEN_REVOKED`).
2. **Flagship Invite & Accommodation:** Clone a `flawed_junior` flagship assessment, publish SHA-256 version `1.0.0`, and issue a `1.5x` accommodated candidate invitation with an internal note.
3. **Candidate Consent & AI Receipt:** Open invite URL in an isolated browser profile, verify EU AI Act Art. 50 AI mode + human-review notice, accept consent, solve in multi-file workspace (reject at least one `flawed_junior` patch, pass public tests, submit diff-anchored defense responses).
4. **Blind Review & 90-Second Replay:** Log in as a `reviewer` role -> verify accommodation multiplier/note are completely absent from session/replay/events -> inspect **Session Replay** (`1x`/`2x`/`4x`, inflection jumps) -> submit blind 7-dimension scorecard.
5. **Decision Report & Compliance Export:** Export signed HTML/PDF hiring decision report (confirm `disclosureReceipt` + tamper seal appear) -> open **Compliance & Audit** tab as `owner`/`admin` and confirm override telemetry + 1-click JSON/HTML exports work cleanly.
