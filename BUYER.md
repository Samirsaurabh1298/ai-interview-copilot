# AI Coding Assessment Platform — Buyer & Executive Overview

> **Evaluate how engineers actually work in the AI era:** debugging real multi-file codebases, catching subtle AI mistakes instead of blindly copy-pasting, and defending architectural decisions in plain English.
>
> *Looking for engineering architecture, database schemas, API contracts, and test verification? See [PROJECT_OVERVIEW.md](./PROJECT_OVERVIEW.md).*

---

## 1. The Hiring Problem We Solve

Modern technical hiring is caught between two broken extremes:

| Approach | What Happens in Practice | Cost to Your Hiring Funnel |
| :--- | :--- | :--- |
| **Banning AI ("No-AI" LeetCode / Codility)** | Candidates use off-screen ChatGPT/Cursor anyway, while top engineers disengage from unrealistic algorithm trivia. | High false-positive cheating, frustrated senior candidates, weak correlation to on-the-job debugging. |
| **Allowing Unmanaged AI (Take-Homes / Live Screen-Share)** | Candidates paste prompts into private tools and return working code you cannot attribute. | Hiring managers still spend 60 minutes in follow-up calls guessing whether the candidate actually understood the solution. |
| **AI Coding Assessment Platform (Governed AI Workspace)** | Candidates work inside a **browser-based, multi-file IDE** with an embedded company-controlled AI assistant, **intentional flawed-AI traps**, and **auto-generated defense questions anchored to their exact edits**. | Direct evidence of real codebase debugging, critical AI judgment, and rapid human review via a 90-second replay. |

---

## 2. Value by Stakeholder

### For VPs of Engineering & CTOs — *Real Signal, Less Senior Engineer Burnout*
- **Real Repository Debugging, Not Toy Puzzles:** Test candidates on 3–5 file repositories across TypeScript/React, Node.js, Python, and Go (plus custom challenges in Java, C++, and Rust when enabled in container runtimes), or upload your team's own anonymized repository via ZIP.
- **Catch Blind Copy-Pasters Automatically (`Flawed Junior` Trap):** Enable our deliberate weak-AI mode on debugging sections. The built-in assistant suggests plausible-looking fixes containing subtle edge-case or concurrency bugs—revealing whether a candidate blindly clicks *Accept* or inspects diffs critically before shipping.
- **Automated Diff-Anchored Defense:** When a candidate submits, the platform inspects the exact lines they changed and which AI patches they accepted or rejected, then generates targeted comprehension questions they must answer before final submission.
- **Review 60 Minutes of Work in 90 Seconds:** Hiring managers watch a synchronized **90-second Session Replay** (`1x` / `2x` / `4x`) that jumps straight to key inflection points—first passing tests, accepted/rejected AI patches, large unattributed pastes, and pauses.

### For Heads of Talent & Recruiting Operations — *Fast Launch, Fair Candidate Experience*
- **Zero Downloads for Candidates:** Runs cleanly in any modern browser (**WCAG 2.2 AA** accessible, light & dark modes) from a single time-bound invite link.
- **Launch in Minutes:** Clone any of **5 pre-built multi-file flagship assessments** out of the box, or mix conceptual MCQs, short-answer trade-offs, and multi-file repo tasks into one timed evaluation.
- **Practice Mode & Candidate Fairness:** Candidates who choose to solve challenges with **zero AI** are **never penalized**—scoring weights dynamically redistribute across technical fundamentals so strong autonomous engineers compete on a level playing field.
- **Signed Webhooks for ATS/HRIS Integration:** Passwordless Magic Link team login, role-based access (`Owner`, `Admin`, `Interviewer`, `Reviewer`), HMAC-signed ATS/HRIS webhook events, and 1-click cryptographically signed HTML/PDF decision reports.

### For InfoSec, Legal & HR Compliance — *EU AI Act & Privacy Built In*
- **Zero Auto-Rejection Bots:** AI and telemetry never auto-reject or assign 0–100 "suspicion risk scores." Human reviewers score a structured 7-dimension rubric independently first (blind calibration flags `>15%` reviewer disagreement automatically); an optional advisory AI scoring draft unlocks read-only only *after* a human submits their own scorecard.
- **EU AI Act Article 50 Transparency:** Every candidate receives explicit per-section AI-policy disclosure before starting, producing a **signed disclosure receipt** permanently embedded inside the final hiring report.
- **Bias & Fairness Governance:** Built-in compliance console exports **Human-vs-AI Override Audits** and **Zero-AI Fairness Parity** reports (JSON/HTML) comparing AI-assisted vs. zero-AI candidate outcomes for internal governance and EU AI Act readiness reviews.
- **Blind Disability Accommodations:** Recruiters can configure `1.5x` or custom extended time accommodations that adjust server-enforced deadlines while staying **strictly hidden** from blind reviewers.
- **DPDP / GDPR Data Hygiene:** Configurable automated data-retention purges (`30 / 90 / 180 / 365` days), `owner`/`admin`-authorized 1-click hard erasure per candidate session (preventing candidate evidence-tampering while logging candidate `erasure-request` intake; cascading across session artifacts, in-memory caches, and database records, while scrubbing invitation PII/tokens and disclosure receipts), masked logs, and zero invasive webcam monitoring or keystroke-cadence surveillance.
- **Strict Access Control & Gated Code Execution:** All company and candidate workspaces enforce token-based role authentication, with demo logins disabled outside local development. Untrusted candidate code execution is **disabled by default** until isolated zero-network container sandboxing is certified for your deployment, and automated test results serve as an **advisory engineering signal reviewed by humans** alongside code diffs and defense answers.

### For Finance & Procurement — *Predictable AI Unit Economics*
- **Hard Per-Candidate AI Cap (`$0.25` Default):** Server-enforced dollar budgets per candidate session guarantee zero runaway token bills—even on reasoning models—with real-time spend tracking, 30-day burn forecasts, and anomaly alerts across providers (**Groq LPU, OpenAI, Anthropic Claude, Google Gemini**).
- **Review Questions Charged to Company Overhead:** Post-submission defense prompt generation never deducts from the candidate's session budget.

---

## 3. How an Assessment Works (4 Steps)

1. **Author & Invite (< 5 Minutes)**  
   A recruiter or hiring manager selects a flagship challenge (or uploads a custom codebase ZIP), sets section rules (e.g., *Part 1: Architecture MCQ — AI Prohibited*, *Part 2: Bug Triage — Flawed AI Trap, `$0.25` cap*), adds any time accommodations, and sends a secure single-use email invite.
2. **Guided Onboarding & Disclosure Consent**  
   The candidate opens the link in their browser, sees transparent EU AI Act disclosures (which AI tools are enabled, spending rules, and human-review commitment), accepts, and begins on a server-enforced timer with durable background autosave.
3. **Multi-File Debugging & Explicit Diff Review**  
   The candidate navigates repository files, runs unit tests, and queries the built-in AI. **AI assistants cannot silently overwrite candidate code**—every AI suggestion opens a clear diff comparison where the candidate must consciously **Accept** or **Reject** changes.
4. **Diff-Anchored Defense → 90s Replay & Decision Report**  
   On clicking **Submit**, the candidate explains their root cause and answers tailored questions tied to their actual code edits. Reviewers audit the 90-second replay, complete blind rubric calibration, and export a signed decision report or trigger signed webhook events to your ATS/HRIS workflow.

---

## 4. Per-Section AI Governance Modes

Teams control AI policy granularly **section by section** within the same assessment:

| Policy Mode | Candidate Experience | Best Used For |
| :--- | :--- | :--- |
| **`prohibited`** | Copilot disabled; autonomous engineering only. | Architecture fundamentals, security reasoning, core concepts. |
| **`restricted_explainer`** | AI explains syntax and concepts; all generated code/patches are stripped server-side. | Checking whether candidates can translate understanding into working implementation. |
| **`full_copilot`** | AI suggests explanations & unified diffs requiring explicit Accept/Reject review. | Full-stack feature delivery & collaborative refactoring. |
| **`flawed_junior`** | AI acts like an overconfident junior engineer making subtle bugs on a locked lightweight model. | Senior/staff triage rounds testing code review rigor and skepticism. |

---

## 5. Seeded Flagship Multi-File Challenges (Ready Out of the Box)

| Role Focus | Stack | Real-World Bug Scenario | Built-In AI Test |
| :--- | :--- | :--- | :--- |
| **Frontend Engineer** | React / TypeScript | Support triage queue with priority inversion, in-place mutation side-effects & null-tag crashes. | Catches AI patches that silently mutate React state arrays. |
| **Backend Checkout** | Node.js / TypeScript | Floating-point cents rounding drift, concurrency/coupon edge cases & idempotency defects. | Tests whether candidate catches subtle rounding & race bugs in AI suggestions. |
| **Async Infrastructure** | Node.js / TypeScript | Webhook delivery queue with duplicate processing, backoff bugs & dead-letter failures. | Probes state-transition & retry-safety verification. |
| **Python Platform** | Python 3.12 | Sliding-window rate limiter race conditions & burst-boundary failures. | Tests attention to concurrency & time-window invariants. |
| **Systems / Concurrency** | Go 1.23 | Bounded worker pool channel deadlocks, context cancellation leaks & goroutine panics. | Evaluates strict Go concurrency review over AI guesses. |

*(Teams can also author and grade custom challenges in Java 21, C++ GCC 14, and Rust 1.81 in certified container environments, or import multi-file repositories directly via ZIP.)*

---

## 6. Current Readiness & Next Steps for Design Partners

- **Status:** **Pilot Release Candidate** (`React 19 Web Application` primary client, PostgreSQL 16 schema verified, strict role-based authentication, encrypted candidate email/SMTP support, cryptographic disclosure receipts, and continuous automated verification in [GitHub Actions CI](./.github/workflows/ci.yml) + 20-candidate concurrency drill).

### Pilot Limitations (Read Before Production Rollout)

- **Code execution gated pending sandbox certification:** Candidate test execution ships disabled by default so untrusted code never runs without container isolation until Linux sandbox certification is completed for your host environment.
- **Single API instance topology:** Pilot deployments run a single API server instance safeguarded by database locks; horizontal multi-instance scaling is planned post-pilot.
- **Webhook-only ATS/HRIS integration:** Outbound events use signed webhooks rather than turnkey native connectors (no prebuilt Greenhouse/Lever marketplace app yet).
- **Isolated sample challenge catalog:** Public practice templates are restricted to Practice Studio in pilot/production deployments; hiring teams import custom ZIP repositories or configure private deployment challenge seeds before live hiring rounds.
- **Custom ZIP & unprobed tasks are advisory in-process checks:** Custom ZIP tasks and coding challenges without an out-of-process hidden probe are graded by in-process tests that a determined candidate can game, so reviewers should rely on the code diff and the dynamic defense answers for those tasks (labeled explicitly in the reviewer scorecard).
- **Recommended Pilot Scope:** Start with 1–2 engineering roles using privately seeded challenges (`FLAGSHIP_SEED_PATH`) or 1 custom ZIP repo, run 5–10 real candidates with **90-second Replay** and **Blind Calibration**, and review the exported **Compliance & Override Audit** before rolling out to broader hiring funnels.

**Deep-Dive Documents:**
- Technical Architecture, Security Model & Test Matrix → [PROJECT_OVERVIEW.md](./PROJECT_OVERVIEW.md)
- Production Infrastructure Cutover Runbook → [deploy/STAGING_CUTOVER_RUNBOOK.md](./deploy/STAGING_CUTOVER_RUNBOOK.md)
