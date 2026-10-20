# Commercium v2.0 — Release Readiness Decision Record

**Document Identifier:** `RRDR-20261019-V1`  
**Evaluation Scope:** Complete Commercium Platform Baseline (Post OPS-01 through OPS-03CLOSE-FINAL)  
**Target Architecture:** Next.js 14+ (App Router), PostgreSQL 16+, S3-Compatible Object Storage (MinIO / AWS S3), Redis 7 / Node.js Instrumentation Worker  
**Autonomous Mode:** `false`  
**Assessment Nature:** **STRICTLY READ-ONLY ASSESSMENT & GATING DECISION RECORD**

---

> [!CAUTION]
> **DEPLOYMENT AUTHORIZATION NOTICE**  
> This assessment document records the current verifiable state of the Commercium codebase, identifies unresolved product decisions, categorizes operational and architectural blockers, and specifies release criteria.  
> **THIS DOCUMENT DOES NOT CONSTITUTE AUTHORIZATION TO DEPLOY, MIGRATE PRODUCTION DATABASES, OR PROVISION LIVE INFRASTRUCTURE.**  
> Deployment authorization requires explicit, written sign-off from the designated Product Owner and Lead Release Engineer after satisfying all gating criteria defined in Section 8.

---

## 1. Executive Release Recommendation

### **RECOMMENDATION: NO-GO FOR PRODUCTION RELEASE**
### **SUB-TIER STATUS: CONDITIONAL GO FOR ISOLATED STAGING / CONTROLLED UAT**

| Release Dimension | Status | Justification |
| :--- | :---: | :--- |
| **Engine & Relational Integrity** | `PASS` | 17 PL/pgSQL triggers, 3 routines, 13 CHECK constraints, and cryptographic audit hash chaining fully verified on PostgreSQL 16. |
| **DAL Security & Role Separation** | `PASS` | Server-side authorization perimeter verified across Participant, Judge, Coordinator, and Admin workflows. Zero Edge-only security dependencies. |
| **Upload State Machine & Storage** | `PASS` | Three-phase upload lease protocol, bounded quiescence settling, and fail-closed snapshot boundary detection verified with real MinIO integration. |
| **Product Policy Alignment (PD-01 – PD-08)** | `BLOCK` | Core collegiate competition policies: PD-03 (rubrics, tie-breaking & cumulative scoring) and PD-04 (judge quorum & secure credentials) fully resolved and verified in RR-03. Remaining policies (PD-01, PD-02, PD-05–PD-08) require explicit Product Owner approval. |
| **Operational & Cloud Infrastructure** | `BLOCK` | No off-site backup vault, staging/production VPCs not provisioned, unverified k6 load surge on production hardware, cloud vault secret injection required. (Container health checks and repo-level fail-closed Compose verified). |

---

## 2. Evidence-Based Current-State Baseline

The release baseline was established through non-destructive inspection and independent test execution on the current repository state:

### 2.1 Source Tree & Repository State
* **Working Directory:** `/home/shubk/Projects/MICFE`
* **Git Metadata & Working-Tree State:** A local Git safety baseline has been established at commit `70c9be4` on branch `main` with `.gitignore` strictly excluding `.env` files, credentials, local backups, `node_modules`, and `.next`. Zero remotes configured. The working tree is **not clean**: all RR-02 remediation changes (`.env.example`, `Dockerfile`, `README.md`, `docker-compose.yml`, `docs/ops/backup-restore-runbook.md`, `src/instrumentation.ts`, `src/server/dal/auth.ts`, `src/server/dal/session-resolver.ts`, `src/app/api/health/`, `src/server/health/`, and tests) remain uncommitted, visible, and fully recoverable in the working tree.
* **TypeScript Compilation:** `npx tsc --noEmit` executed with **Exit Code 0** (0 type errors, Strict Mode enabled).
* **Next.js Production Build:** `npm run build` executed with **Exit Code 0** (Next.js 14.2.35, 31 static routes generated, zero build warnings/errors).
* **Container Configuration & Fail-Closed Compose:** `docker compose config` was verified under both failure and success modes:
  * *Missing Required Secrets:* Exited with **Exit Code 1**, confirming fail-closed erroring when required variables (`POSTGRES_PASSWORD`, `MINIO_ROOT_PASSWORD`, `SESSION_SECRET`, `MFA_ENCRYPTION_KEY`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`) are missing.
  * *Valid Test Variables Supplied:* Exited with **Exit Code 0**, confirming valid compose syntax and proper variable interpolation.

### 2.2 Canonical Database Migration Chain
The Commercium database adheres to an active 5-stage migration sequence under `prisma/migrations/`:
1. `20261012000000_init`: Baseline models (23 tables, foreign keys, 13 CHECK constraints, enums).
2. `20261013000000_audit_hardening_and_triggers`: 15 triggers, 3 stored routines (`round_half_even`, `finalize_submission_attempt`, `append_audit_log_entry`), singleton `AuditChainHead` genesis.
3. `20261014000000_security_rate_limits`: Dedicated `_security_rate_limits` table and eviction indexes.
4. `20261015000000_room_activation_and_case_lifecycle`: Triggers `trg_room_activation` and `trg_active_room_coordinator_removal`, `EventRoom.isActive`, `CaseDocument.releasedAtUtc`.
5. `20261016000000_backup_quiescence_lease`: Dedicated `_backup_quiescence_lease` table and lock indexes.

* **Replay & Upgrade Guarantees:**
  * Clean replay (`npx prisma migrate deploy`) passes from scratch with Exit Code 0.
  * In-place upgrade from Migration 4 to Migration 5 verified with zero data loss on pre-existing records.
  * CI Representation: `.github/workflows/ci.yml` deploys all 5 canonical migrations via `npx prisma migrate deploy` followed by `scripts/verify-schema.ts` and `scripts/verify-migrations.ts`.
  * Historical Artifact: `prisma/historical_migrations/0_init` is properly isolated outside `prisma/migrations/` to prevent replay collision.

### 2.3 Comprehensive Test Execution Results
The complete Vitest test suite (`npm test`) was executed against an isolated PostgreSQL 16 database and MinIO instance:
* **Test Files Passed:** **25 / 25 (100%)**
* **Individual Tests Passed:** **319 / 319 (100%)**
* **Duration:** 135.71 seconds
* **Failures / Skipped:** 0 / 0

```text
Test Breakdown by Category:
- Database Invariants & Triggers:        34 tests passed (6 files)
- Object Storage & Upload Pipeline:      23 tests passed (2 files)
- Security & Server-Side DAL Auth:       66 tests passed (5 files)
- Scoring Engine & Publication Freshness: 35 tests passed (3 files)
- Concurrency & Room Lifecycle:          33 tests passed (2 files)
- Role Workflows (E2E Integration):      64 tests passed (3 files)
- Operational Packaging & DR Snapshots:  47 tests passed (3 files)
- RR-02 Remediation & Health Probes:     17 tests passed (1 file)
```

### 2.4 Integration-Tested vs. Unit-Tested vs. Configuration-Only Matrix

| Subsystem / Feature | Verification Method | Tested In | Reality & Operational Limitations |
| :--- | :---: | :---: | :--- |
| **Database Constraints & Triggers** | Integration | PostgreSQL 16 Container | All 17 triggers, 3 routines, and 13 CHECK constraints actively reject invalid mutations at the engine level. |
| **Real MinIO Upload & Promotion** | Integration | MinIO S3 Container | Multipart PUT, quarantine isolation, SHA-256 header verification, and atomic promotion pass against real storage. |
| **Presigned PUT Quiescence Boundary** | Integration | MinIO + PostgreSQL | Real concurrent PUT detected via `SnapshotBoundaryViolationError`; backup aborts cleanly and fails closed. |
| **Coordinated Snapshot & Restore** | Integration | PostgreSQL + MinIO | Database custom dump (`-Fc`) + storage versions restored and reconciled against a secondary database target. |
| **Role Authorization DAL** | Integration | PostgreSQL 16 Container | Session token resolution, role enforcement, room-boundary isolation, and blind scoring projection verified. |
| **Banker's Rounding Algorithm** | Unit / Routine | TypeScript & PL/pgSQL | IEEE 754 Round-Half-Even verified across 18 edge cases in TS and PostgreSQL stored routine. |
| **TOTP / MFA Encryption** | Unit | Node.js `crypto` | AES-256-GCM encryption, decryption, and backward compatibility with `SESSION_SECRET` fallback verified. |
| **Scheduled Case-Release Daemon** | Integration | Node.js Process | Instrumentation hook (`src/instrumentation.ts`) and daemon (`scripts/case-worker-runner.ts`) sweep DB cleanly. |
| **Container Packaging & Health Probes** | Multi-Tier Verified | Dockerfile, Built Image & Live Container | Multi-tier verification: (1) Static inspection: Dockerfile runner stage includes `curl` (`apk add --no-cache openssl curl`) and `HEALTHCHECK`. (2) Image build: `commercium-app:disposable-verify` built cleanly with Exit Code 0 and `/usr/bin/curl` confirmed present. (3) Container runtime execution: Disposable container ran, internal `curl` probe returned HTTP 200, host port 3999 returned HTTP 200, and Docker engine recorded `healthy` status. |
| **High-Concurrency Surge (k6)** | Configuration Only | Script Inspection | `tests/load/realistic_upload_rush.js` exists, but k6 is not installed on host; load has not run on target infra. |
| **BullMQ Distributed Queue** | Configuration Only | Code Inspection | `AGENTS.md` specifies BullMQ/Redis; actual codebase uses `InMemoryJobQueue` with PostgreSQL row-lock polling. |
| **Cloud S3 (AWS S3) Parity** | Configuration Only | Code Inspection | Tested exclusively on MinIO. AWS S3 IAM policies, KMS encryption headers, and Object Lock are untested. |

---

## 3. Product Decisions Register (PD-01 through PD-08)

The following register details the eight core product decisions. No policies have been silently altered.

### PD-01 — Password Hashing and Credential Policy
* **Current Implementation:** Passwords are hashed using Node.js built-in `crypto.scrypt` ($N=16384, r=8, p=1$, salt length 16 bytes, key length 64 bytes) in [`src/server/auth/credentials.ts`](file:///home/shubk/Projects/MICFE/src/server/auth/credentials.ts). Password verification supports both `$argon2` (via `@node-rs/argon2`) and `$scrypt$` using constant-time `timingSafeEqual`. Failed attempt throttling locks the account for 15 minutes after 5 consecutive failures.
* **Existing Evidence:** Verified in [`tests/security/credentials_security.test.ts`](file:///home/shubk/Projects/MICFE/tests/security/credentials_security.test.ts) (5 tests passed).
* **Unresolved Questions:**
  1. What is the institutional password complexity requirement (minimum length, character classes, entropy)? Currently, user creation routes validate basic strings but lack strict entropy checks.
  2. Should the system enforce automatic re-hashing on login (upgrading older `$argon2` or scrypt hashes to the latest algorithm and cost parameters)?
  3. Is forced password expiration or password reuse history required for collegiate competition governance?
* **Available Options:**
  * *Option A:* Adopt Argon2id exclusively for all new passwords with automatic re-hashing on login and mandatory 12-character minimum length.
  * *Option B (Status Quo):* Retain Node.js built-in `scrypt` as default for new passwords, maintaining backward-compatible verification for Argon2 hashes.
* **Material Consequences:** Choosing Option B avoids native binary compilation dependencies in minimal environments but diverges from OWASP's primary recommendation of Argon2id. Lack of automatic re-hashing leaves legacy passwords on older hashing parameters indefinitely.
* **Product Owner Approval Needed:** **YES** (Standard credential entropy & algorithm selection).

---

### PD-02 — Evaluation Reopening and Correction Permissions
* **Current Implementation:** The database schema (`prisma/schema.prisma`) and PL/pgSQL triggers (`trg_eval_criteria_immutability`) explicitly recognize the `EvaluationStatus.REOPENED` state, allowing modifications when an evaluation is in `DRAFT` or `REOPENED`. Furthermore, `EvaluationDAL.submitEvaluation` accepts `REOPENED` evaluations. **However, there is currently NO Server Action or DAL method implemented to transition an evaluation from `SUBMITTED` or `FINALIZED` to `REOPENED`.**
* **Existing Evidence:** Documented in [`src/server/dal/evaluation.ts`](file:///home/shubk/Projects/MICFE/src/server/dal/evaluation.ts#L498) and [`prisma/migrations/20261013000000_audit_hardening_and_triggers/migration.sql`](file:///home/shubk/Projects/MICFE/prisma/migrations/20261013000000_audit_hardening_and_triggers/migration.sql#L221).
* **Unresolved Questions:**
  1. Who has the authority to reopen a submitted or finalized evaluation? (Admin only? Room Coordinator? Judge request with Admin approval?).
  2. Can an evaluation be reopened after preliminary round results have already been published?
  3. If an evaluation is reopened after results publication, must the published results be automatically invalidated/retracted?
* **Available Options:**
  * *Option A:* Implement Admin-only reopening requiring a mandatory text reason, which automatically invalidates any active draft publication and logs a cryptographic audit entry.
  * *Option B:* Dual-control reopening: Room Coordinator requests reopening, Administrator approves.
  * *Option C:* Strict Finality: Disallow evaluation reopening completely once finalized; require corrections to be processed as administrative score adjustments.
* **Material Consequences:** Without an implemented reopening mechanism, any typographical scoring error made by a judge and submitted cannot be corrected in the application, forcing manual database interventions or leaving erroneous scores in place.
* **Product Owner Approval Needed:** **YES** (Essential competition adjudication workflow).

---

### PD-03 — Scoring Normalization, Rubric Configuration, and Aggregation Policy
* **Status:** `RESOLVED & IMPLEMENTED (RR-03)`
* **Current Implementation:** Configurable multi-pattern scoring engine implemented in [`src/server/scoring/engine.ts`](file:///home/shubk/Projects/MICFE/src/server/scoring/engine.ts) and [`src/server/dal/scoring-config.ts`](file:///home/shubk/Projects/MICFE/src/server/dal/scoring-config.ts):
  * *Named Rubrics & Criteria:* Admin and Room Coordinators configure named rubrics with criteria (name, description, max marks, weight, orderIndex) in `ScoringRuleVersion` and `EvaluationCriterion`.
  * *Stage 1 (Criterion Aggregation):* Supports `SUM`, `AVERAGE`, and `WEIGHTED_AVERAGE` with IEEE 754 Banker's Rounding (`roundHalfEven`).
  * *Stage 2 (Multi-Judge Aggregation):* Supports `SUM`, `AVERAGE`, `WEIGHTED_AVERAGE`, and `TRIMMED_MEAN` with judge assignment weights (`JudgeAssignment.weight`). For `TRIMMED_MEAN`, if $N \ge 5$, it trims top and bottom $k = \max(1, \lfloor N \times 0.10 \rfloor)$ judge scores; if $N < 5$, falls back to `AVERAGE`.
  * *Tie-Breaking Policies:* Configurable per round:
    * `STANDARD_COMPETITION` ("1224"): Equal scores share ranks; next rank skips accordingly.
    * `DENSE` ("1223"): Equal scores share ranks; next rank does not skip.
    * `CRITERION_PRIORITY`: Ties broken by score on designated priority criterion.
    * `ALPHABETICAL_STRICT` (Default): Ties broken deterministically by alphabetical `teamCode`.
  * *Multi-Round Cumulative Scoring:* `ScoringEngine.calculateCumulativeRoomSnapshot` calculates cumulative standings across rounds weighted by `Round.weight`.
  * *Immutability & Room Scoping:* Scoring rules are frozen once round transitions out of `DRAFT` or evaluations exist (enforced by DB triggers `trg_scoring_rule_immutability` and `trg_criterion_immutability`). Coordinators can only configure scoring for their assigned rooms.
* **Verification & Evidence:** Verified in [`tests/scoring/event_scoring_and_judge_staffing_rr03.test.ts`](file:///home/shubk/Projects/MICFE/tests/scoring/event_scoring_and_judge_staffing_rr03.test.ts), [`tests/scoring/scoring_engine.test.ts`](file:///home/shubk/Projects/MICFE/tests/scoring/scoring_engine.test.ts), and [`tests/scoring/publication_concurrency_and_integrity_score01.test.ts`](file:///home/shubk/Projects/MICFE/tests/scoring/publication_concurrency_and_integrity_score01.test.ts) (27 tests passed).
* **Product Owner Approval:** **APPROVED & CLOSED (RR-03)**.

---

### PD-04 — Minimum Judge Quorum and Individual Judge Credentials
* **Status:** `RESOLVED & IMPLEMENTED (RR-03)`
* **Current Implementation:** Configurable judge staffing and quorum enforcement implemented in [`src/server/scoring/publication.ts`](file:///home/shubk/Projects/MICFE/src/server/scoring/publication.ts) and [`src/server/dal/admin.ts`](file:///home/shubk/Projects/MICFE/src/server/dal/admin.ts):
  * *Configurable Judge Quorum:* `requiredJudgeCount` persisted on `Round` and `ScoringRuleVersion` (enforced by DB check constraints `check_round_required_judges_positive` and `check_rule_required_judges_positive`).
  * *Publication Enforcement:* `PublicationDAL.validatePublicationFreshness` strictly blocks verification and official publication with an `AuthorizationError` if any eligible team submission has fewer completed evaluations than `requiredJudgeCount`.
  * *Individual Judge Secure Credentials:* Admin can create individual judge accounts (`AdminDAL.createJudgeAccount`) with unique credentials and initiate password resets (`AdminDAL.resetJudgePassword`). Temporary passwords are returned once to the administrator; passwords are hashed with cryptographically secure salted scrypt ($N=16384, r=8, p=1$); zero plaintext is stored in the database. Password resets revoke all active sessions and reset lockout counters.
  * *Judge Staffing & Room Scoping:* Admin and Room Coordinators assign judges to rounds and teams with optional weights via `AdminDAL.assignJudgeToRound`, remove assignments before evaluation via `removeJudgeAssignment`, or replace judges with automatic recusal preservation via `replaceJudgeAssignment`.
* **Verification & Evidence:** Verified in [`tests/scoring/event_scoring_and_judge_staffing_rr03.test.ts`](file:///home/shubk/Projects/MICFE/tests/scoring/event_scoring_and_judge_staffing_rr03.test.ts) and [`tests/scoring/recusal_score_exclusion.test.ts`](file:///home/shubk/Projects/MICFE/tests/scoring/recusal_score_exclusion.test.ts).
* **Product Owner Approval:** **APPROVED & CLOSED (RR-03)**.

---

### PD-05 — Separation of Duties for Score Publication
* **Current Implementation:** Two-step publication workflow implemented in [`src/server/scoring/publication.ts`](file:///home/shubk/Projects/MICFE/src/server/scoring/publication.ts):
  * *Step 1 (Verification):* An Admin or Room Coordinator verifies draft results and freshness (`verifyPublication`), setting `verifiedByUserId`.
  * *Step 2 (Publication):* An Administrator publishes the verified results (`publishResults`), setting `publishedByUserId`.
  * *Separation of Duties:* Strictly requires `publishedByUserId <> verifiedByUserId`. Enforced in the DAL and by the PostgreSQL database constraint `chk_publication_separation_of_duties`.
* **Existing Evidence:** Verified in [`tests/scoring/publication_concurrency_and_integrity_score01.test.ts`](file:///home/shubk/Projects/MICFE/tests/scoring/publication_concurrency_and_integrity_score01.test.ts) (10 tests passed) and database schema verification.
* **Unresolved Questions:**
  1. In small tournaments with only a single administrator and no appointed room coordinators, how can results be published?
  2. Should an emergency single-operator break-glass override be supported with elevated cryptographic audit logging?
* **Available Options:**
  * *Option A (Status Quo):* Strict dual-control mandatory without exception. (Requires at least two distinct administrative/coordinator accounts).
  * *Option B:* Single-operator break-glass override restricted to a Super Administrator with mandatory justification prompt and specialized audit action `EMERGENCY_OVERRIDE_PUBLISH`.
* **Material Consequences:** Under Option A, single-operator events cannot publish results without creating a dummy administrative user, which encourages credential sharing or administrative bypass.
* **Product Owner Approval Needed:** **YES** (Governance & dual-control policy).

---

### PD-06 — Coordinator Cardinality Per Room
* **Current Implementation:**
  * Maximum 2 coordinators per room enforced by database row-level locking trigger `trg_coordinator_limit`.
  * Operational room activation (`RoomDAL.activateRoom`) requires **exactly 2 designated coordinators** (enforced in DAL and via database trigger `trg_room_activation`).
  * Active room coordinator protection trigger `trg_active_room_coordinator_removal` prevents removing a coordinator while a room is active.
* **Existing Evidence:** Verified in [`tests/db/coordinator_limit.test.ts`](file:///home/shubk/Projects/MICFE/tests/db/coordinator_limit.test.ts) (5 tests passed) and [`tests/room/room_and_case_lifecycle.test.ts`](file:///home/shubk/Projects/MICFE/tests/room/room_and_case_lifecycle.test.ts) (20 tests passed).
* **Unresolved Questions:**
  1. Is the "strictly 2 coordinators" requirement universally appropriate, or do satellite/breakout rooms require 1 coordinator?
  2. Can large competition rooms have 3 or more coordinators?
* **Available Options:**
  * *Option A (Status Quo):* Strict 2-coordinator cardinality (exactly 2 for activation, maximum 2).
  * *Option B:* Flexible bounds: Minimum 1 coordinator, maximum 3 coordinators for room activation.
* **Material Consequences:** If a competition has rooms managed by a single room director, the platform strictly blocks room activation, preventing case document release and submission acceptance in that room.
* **Product Owner Approval Needed:** **YES** (Operational staffing model).

---

### PD-07 — Late Submissions, Deadlines and Grace-Period Policy
* **Current Implementation:**
  * Reservation cutoff: [`UploadReservationDAL.reserveAttempt`](file:///home/shubk/Projects/MICFE/src/server/upload/reservation.ts) validates `now <= deadlineUtc + gracePeriodSeconds`.
  * Authoritative S3 direct upload receipt timestamp (`lastModified`) is evaluated during finalization in [`UploadStateMachine.finalizeAttempt`](file:///home/shubk/Projects/MICFE/src/server/upload/state-machine.ts) and stored procedure `finalize_submission_attempt`.
  * If receipt timestamp is within deadline + grace period $\rightarrow$ status `ACCEPTED`.
  * If receipt timestamp exceeds deadline + grace period and `allowLateSubmissions = true` $\rightarrow$ status `LATE`.
  * If receipt timestamp exceeds deadline + grace period and `allowLateSubmissions = false` $\rightarrow$ attempt `REJECTED` (`DEADLINE_EXCEEDED`).
  * Submissions with `LATE` status are promoted to `currentVersionId` and evaluated by judges **without automatic mathematical penalty**.
* **Existing Evidence:** Verified in [`tests/storage/upload_state_machine.test.ts`](file:///home/shubk/Projects/MICFE/tests/storage/upload_state_machine.test.ts) (16 tests passed).
* **Unresolved Questions:**
  1. Should `LATE` submissions incur an automated mathematical penalty (e.g., 5% deduction per 10 minutes late), or is penalty deduction strictly at the discretion of the judging panel?
  2. Should the grace period (e.g., 120 seconds for network latency) be transparent to participants or strictly internal?
  3. Can an administrator grant an individualized deadline extension to a specific team?
* **Available Options:**
  * *Option A (Status Quo):* Mark version as `LATE`; no automated score deduction; judges score raw rubric.
  * *Option B:* Automated linear score penalty applied during Stage 2 score aggregation.
  * *Option C:* Coordinator gate: `LATE` submissions require coordinator review before becoming visible to judges.
* **Material Consequences:** Under Option A, judges may apply inconsistent late penalties across rooms, leading to scoring disputes.
* **Product Owner Approval Needed:** **YES** (Late submission penalty rules).

---

### PD-08 — Publication Invalidation and Republishing Behavior
* **Current Implementation:** Monotonic revision publication in [`src/server/scoring/publication.ts`](file:///home/shubk/Projects/MICFE/src/server/scoring/publication.ts). Correcting results requires creating a new draft publication (`revisionNumber = MAX + 1`), re-verifying, and publishing. The public leaderboard (`getPublishedLeaderboard`) always returns the published record with the highest revision number. **There is no mechanism or status (`RETRACTED`, `UNPUBLISHED`) to temporarily unpublish or retract results while a dispute is being investigated.**
* **Existing Evidence:** Verified in [`tests/scoring/publication_concurrency_and_integrity_score01.test.ts`](file:///home/shubk/Projects/MICFE/tests/scoring/publication_concurrency_and_integrity_score01.test.ts) (10 tests passed).
* **Unresolved Questions:**
  1. If a published leaderboard is disputed (e.g., scoring error or ineligible participant), can an administrator retract the published results so they are hidden from participants during investigation?
  2. When revision 2 is published, should revision 1 be explicitly transitioned to a `SUPERSEDED` status in the database?
* **Available Options:**
  * *Option A (Status Quo):* Monotonic revision only; published results remain publicly visible until a corrected revision is fully verified and published.
  * *Option B:* Add `RETRACTED` status to `ResultPublicationStatus` enum, allowing administrators to unpublish results immediately with an audit log justification.
* **Material Consequences:** Under Option A, if an incorrect leaderboard is published, organizers cannot hide it while investigating. Participants and sponsors will see disputed standings for the duration of the investigation.
* **Product Owner Approval Needed:** **YES** (Leaderboard retraction & dispute protocol).

---

## 4. Security and Functional Release Blockers Matrix

Evaluation of actual 4-role workflows: **Participant**, **Coordinator**, **Judge**, and **Admin**.

| Area | Workflow & Invariant Evaluated | Evidence / Source File | Status Classification | Release Blocker Detail |
| :--- | :--- | :--- | :---: | :--- |
| **Server-Side Authorization** | Derived session identity, constant-time token lookup, role hierarchy; mock session bypass strictly rejected in production (`NODE_ENV === 'production'`) and gated by `ALLOW_TEST_MOCK_SESSIONS=true` outside production. | `src/server/dal/session-resolver.ts`<br>`src/server/dal/auth.ts`<br>`tests/ops/release_remediation_rr02.test.ts` | `EVIDENCE-SUPPORTED` | Production authentication guard verified across 4 unit and integration edge cases. |
| **Submission & Storage** | 3-phase upload lease, quarantine isolation, S3 promotion, recovery from client disconnects, bounded quiescence. | `src/server/upload/state-machine.ts`<br>`tests/storage/upload_state_machine.test.ts` | `EVIDENCE-SUPPORTED` | Full state machine proven against real MinIO instance. |
| **Room & Case Lifecycle** | Exactly 2 coordinators required for room activation; scheduled case release sweeps via trusted server time. | `src/server/dal/room.ts`<br>`src/server/queue/case-worker.ts`<br>`tests/room/room_and_case_lifecycle.test.ts` | `EVIDENCE-SUPPORTED` | Sweeper functions reliably independently of browser sessions. |
| **Blind Judging & Recusals** | Assigned judge sheets hide competitor identities and other judges' scores; recused judges strictly excluded from aggregation. | `src/server/dal/evaluation.ts`<br>`src/server/scoring/recusal.ts`<br>`tests/judge/judge_workflow_e2e.test.ts` | `EVIDENCE-SUPPORTED` | Recused scores excluded from calculations. |
| **Evaluation Reopening** | Inability to reopen or correct submitted/finalized evaluations in application code or UI. | `src/server/dal/evaluation.ts#L498`<br>`prisma/schema.prisma` | `RELEASE-BLOCKER` | **BLOCKER:** Missing Server Action / DAL operation for reopening submitted evaluations (PD-02). |
| **Scoring Quorum** | Calculation of round scores when evaluations fall below acceptable inter-rater quorum due to recusals. | `src/server/scoring/engine.ts#L120` | `RELEASE-BLOCKER` | **BLOCKER:** No minimum judge quorum enforced before publication (PD-04). |
| **Dual-Control Publication** | Publisher and Verifier must be distinct administrative principals; cryptographic audit log entry appended. | `src/server/scoring/publication.ts`<br>`tests/scoring/publication_concurrency_and_integrity_score01.test.ts` | `EVIDENCE-SUPPORTED` | Enforced at engine level via PostgreSQL CHECK constraint. |
| **Administrative Controls** | User management, session revocation, team assignments, immutable audit log retrieval and CSV export. | `src/server/dal/admin.ts`<br>`tests/admin/admin_workflow_e2e.test.ts` | `EVIDENCE-SUPPORTED` | All 39 admin tests pass; audit chain head verifiable. |
| **High-Concurrency Rush** | 50 concurrent uploads/sec, 5 MiB payloads, p95 < 400ms finalization under network surge. | `tests/load/realistic_upload_rush.js` | `REPORTED-NOT-INDEPENDENTLY-VERIFIED` | **BLOCKER:** k6 not installed on host; load simulation has not run against actual deployed target. |
| **Container & Runtime Health** | Process liveness probe, sanitized dependency readiness probe, and container health checking. | `src/app/api/health/live/route.ts`<br>`src/app/api/health/ready/route.ts`<br>`src/app/api/health/route.ts`<br>`Dockerfile`<br>`docker-compose.yml`<br>`tests/ops/release_remediation_rr02.test.ts` | `EVIDENCE-SUPPORTED` | Multi-tier verified: (1) Unit/Integration: Liveness (200), readiness (200/503), and sanitization verified in `tests/ops/release_remediation_rr02.test.ts`. (2) Image Build: Dockerfile runner stage includes `curl`; image `commercium-app:disposable-verify` built cleanly. (3) Container Runtime: Disposable container executed, `/api/health/live` returned HTTP 200 via `curl` inside container and on host port 3999, and container reached Docker `healthy` status. |
| **Secret Management (Repo-Local)** | Required environment interpolation (`${VAR:?error}`) in Compose; `BACKUP_MANIFEST_SIGNING_KEY` documented in `.env.example`; fail-closed signature verification. | `docker-compose.yml`<br>`.env.example`<br>`src/server/backup/manifest-auth.ts`<br>`tests/ops/release_remediation_rr02.test.ts` | `EVIDENCE-SUPPORTED` | Insecure secret defaults purged from deployment files; missing key strictly fails closed. `docker compose config` fails closed with Exit Code 1 on missing secrets and passes with Exit Code 0 with valid test secrets. Cloud vault injection remains an operational prerequisite. |
| **Off-Site Disaster Recovery** | Automated backup replication to secondary cloud region or immutable WORM storage. | `docs/ops/backup-restore-runbook.md`<br>`scripts/backup-coordinated.ts` | `RELEASE-BLOCKER` | **BLOCKER:** Backups reside on local host disk only; Section 9 added to runbook documenting gaps and candidate designs requiring Product Owner approval. |

---

## 5. Deployment and Operational Prerequisites

The following operational prerequisites must be resolved and assigned to named roles before an authorized release:

### 5.1 Environment Separation & Staging Availability
* **Current Status:** `UNRESOLVED`. Only local Docker containers (`localhost:5432`, `localhost:9000`) exist. Staging and Production VPCs, subnets, and DNS records have not been provisioned.
* **Required Action:** Provision isolated Staging and Production environments with strict network segregation.
* **Responsible Role:** **Cloud Infrastructure Engineer / DevOps Lead**

### 5.2 Secret Injection & Vault Ownership
* **Current Status:** `REPO-LEVEL GAPS RESOLVED / CLOUD VAULT PROVISIONING REQUIRED`.
  * *Repo-Level Remediation:* `BACKUP_MANIFEST_SIGNING_KEY` documented in `.env.example`; hardcoded production secrets purged from `docker-compose.yml` and replaced with `${VAR:?error}` fail-closed syntax.
  * *Compose Fail-Closed Verification:* `docker compose config` verified to exit with **Exit Code 1** when required secrets are missing, and **Exit Code 0** when valid test secrets are supplied.
* **Remaining Operational Scope:** Cloud infrastructure deployment must inject all secrets exclusively via AWS Secrets Manager, HashiCorp Vault, or orchestrator secret stores.
* **Responsible Role:** **Security Officer / DevSecOps Engineer**

### 5.3 Backup Manifest Signing Key Escrow & Recovery
* **Current Status:** `RELEASE-BLOCKER`. If `BACKUP_MANIFEST_SIGNING_KEY` is lost, backup manifests cannot be authenticated, and recovery fails closed.
* **Required Action:** Establish off-site key escrow in a dedicated Hardware Security Module (HSM) or multi-region secrets vault with dual-custody access restrictions.
* **Responsible Role:** **Security Officer / Cryptographic Custodian**

### 5.4 Off-Site Backup Replication & Recovery Objectives
* **Current Status:** `RELEASE-BLOCKER`. Coordinated snapshots (`scripts/backup-coordinated.ts`) write to local directories (`./backups/db` and `./backups/storage`).
* **Required Action:**
  1. Configure automated post-snapshot replication to an off-site, immutable object vault (e.g. AWS S3 Glacier with Object Lock in Compliance Mode).
  2. Implement PostgreSQL WAL continuous archiving (e.g., using `pgBackRest` or `wal-g`) to meet RPO $< 5\text{ minutes}$.
  3. Formally validate Recovery Time Objective (RTO $< 30\text{ minutes}$) via a documented, timed disaster recovery drill.
* **Responsible Role:** **Database Administrator (DBA) & Infrastructure Lead**

### 5.5 Cloud S3 Production Compatibility Testing
* **Current Status:** `UNRESOLVED`. Storage engine tested exclusively against local MinIO.
* **Required Action:** Execute the complete storage test suite (`tests/storage/` and `tests/ops/`) against an actual AWS S3 bucket with Versioning enabled, verifying IAM role authentication, presigned URL generation, and bucket version ID mappings.
* **Responsible Role:** **Backend Lead Engineer**

### 5.6 Application Health Checks & Container Packaging
* **Current Status:** `RESOLVED IN REPO / VERIFIED IN CONTAINER RUNTIME`.
  * *Code & Endpoints:* Implemented `/api/health/live` (lightweight process liveness) and `/api/health/ready` (sanitized DB/S3 readiness probe) in `src/app/api/health/` and `src/server/health/health-check.ts`.
  * *Static Inspection:* `Dockerfile` runner stage confirmed to install `curl` (`apk add --no-cache openssl curl`) and configure `HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 CMD curl -f http://localhost:3000/api/health/live || exit 1`.
  * *Container Image Build:* Disposable image `commercium-app:disposable-verify` built successfully with Exit Code 0; verified `/usr/bin/curl` exists in image.
  * *Container Runtime Execution:* Disposable container executed, `/api/health/live` returned HTTP 200 OK via `curl` inside container and on host port 3999, and container reached Docker `healthy` status with ExitCode 0 in engine probe logs.
* **Remaining Operational Scope:** Configure orchestrator (Kubernetes / ECS / Swarm) pod probes targeting `/api/health/ready` for traffic routing and `/api/health/live` for restart decisions.
* **Responsible Role:** **DevOps Lead / Cloud Infrastructure Engineer**

### 5.7 Worker Topology & Queue Scalability
* **Current Status:** `UNRESOLVED`. Codebase uses `InMemoryJobQueue` with PostgreSQL row-lock polling (`sweepPendingReleases`), divergent from `AGENTS.md` which specified BullMQ on Redis. If multiple Next.js instances run with the in-process scheduler (`src/instrumentation.ts`), all instances poll PostgreSQL concurrently, causing unnecessary row lock contention.
* **Required Action:** Disable in-process scheduling (`ENABLE_IN_PROCESS_SCHEDULER=false`) in web application containers and run a single dedicated worker container (`npm run worker:cases`) via `scripts/case-worker-runner.ts`.
* **Responsible Role:** **Lead Systems Architect**

### 5.8 High-Concurrency k6 Load Verification
* **Current Status:** `REPORTED-NOT-INDEPENDENTLY-VERIFIED`.
* **Required Action:** Install `k6` on a dedicated load-injection instance, deploy the application to a staging environment matching production CPU/RAM specs, and execute `tests/load/realistic_upload_rush.js`. Verify that failure rate remains $< 0.5\%$ and p95 finalization latency remains $< 400\text{ ms}$.
* **Responsible Role:** **QA Lead / Performance Engineer**

---

## 6. Pre-Release Verification Checklist

The following commands must execute cleanly in the target staging environment prior to requesting production release authorization:

```bash
# 1. Environment & Secrets Check (Must show all required keys present without defaults)
test -n "$DATABASE_URL" && \
test -n "$SESSION_SECRET" && \
test -n "$MFA_ENCRYPTION_KEY" && \
test -n "$BACKUP_MANIFEST_SIGNING_KEY" && \
test -n "$S3_ACCESS_KEY_ID" && \
test -n "$S3_SECRET_ACCESS_KEY" && \
test -n "$S3_ACCEPTED_BUCKET" && \
test -n "$S3_QUARANTINE_BUCKET" && echo "✅ All required secrets present"

# 2. Strict TypeScript Compilation Check (Must exit with code 0)
npx tsc --noEmit

# 3. Canonical Migration Deploy (Must apply cleanly to target database)
npx prisma migrate deploy

# 4. Engine & Schema Reflection Verification (All 25 models, 17 triggers, 3 routines, 13 constraints)
npx tsx scripts/verify-schema.ts
npx tsx scripts/verify-migrations.ts

# 5. Full Repository Test Suite (Must pass 302/302 tests)
npm test

# 6. Coordinated Snapshot & Restoration Round-Trip Exercise
npm run backup:snapshot
# Restore into an isolated staging target database and verify invariants
npx tsx scripts/restore-db.ts --file="<latest_dump>" --target="<staging_restore_url>"
DATABASE_URL="<staging_restore_url>" npx tsx scripts/verify-migrations.ts

# 7. Next.js Production Build Validation
npm run build

# 8. Container Health Probe Verification
curl -f http://localhost:3000/api/health || echo "❌ Health endpoint missing"

# 9. Realistic Upload Rush Load Test (On staging infrastructure)
k6 run tests/load/realistic_upload_rush.js
```

---

## 7. Known Limitations and Residual Risks

1. **Password Hashing & Credential Policy (PD-01):** Passwords currently default to `crypto.scrypt` with backward-compatible Argon2 verification and a 15-minute lockout after 5 failures. Without Product Owner sign-off on minimum entropy, password reuse rules, and automated re-hashing on login, legacy hashes may persist and password complexity is not centrally governed.
2. **Evaluation Immutability vs. Operational Error (PD-02):** Judges cannot modify submitted evaluations in the UI. Without an approved reopening workflow, accidental scoring errors require direct DBA intervention.
3. **Deterministic Tie-Breaking (PD-03):** Identical team scores are ranked alphabetically by `teamCode`. Without product owner approval of PD-03, this presents a fairness dispute risk in live championships.
4. **Judge Quorum & Hardship Rooms (PD-04):** No minimum judge quorum is enforced before results publication. A team evaluated by a single lenient judge can outrank teams evaluated by three strict judges after recusals.
5. **Single-Admin Publication Deadlock (PD-05):** Dual-control publication strictly enforces `publishedByUserId <> verifiedByUserId`. Tournaments operating with a single administrator cannot publish official standings without provisioning a secondary coordinator/admin account.
6. **Local Host Backup Storage:** Default backup tooling writes to the local file system. A hardware failure on the host would destroy both the database and the backups unless off-site replication is active.
7. **In-Process Scheduler Concurrency:** In horizontal multi-replica deployments, running the in-process case release runner across all pods creates database lock contention on `CaseDocument` rows. `ENABLE_IN_PROCESS_SCHEDULER=false` must be set on web pods.

---

## 8. Release Gating Criteria

A production deployment request **CANNOT BE CONSIDERED** until all the following gates are satisfied:

- [ ] **Gate 1 (Product Owner Approval on PD-01 through PD-08):** Explicit, written sign-off recorded in project governance covering:
  - **PD-01:** Password hashing algorithm, cost parameters, and credential entropy policy.
  - **PD-02:** Evaluation reopening and correction authority/workflow.
  - **PD-03:** Scoring normalization, trimmed mean thresholds, and tie-breaking methodology.
  - **PD-04:** Minimum judge quorum and recusal fallback handling.
  - **PD-05:** Separation of duties for score publication and single-operator emergency overrides.
  - **PD-06:** Coordinator cardinality constraints per competition room.
  - **PD-07:** Late submission status, grace-period visibility, and automated scoring penalties.
  - **PD-08:** Publication invalidation, retraction protocol, and dispute handling.
- [ ] **Gate 2 (Secret Management):** Production secrets injected via an enterprise cloud vault (AWS Secrets Manager / HashiCorp Vault). (Repo-level `.env.example` documentation and fail-closed Compose configuration verified).
- [ ] **Gate 3 (Health Probe Orchestration):** Production ingress and orchestrator configured to poll `/api/health/live` for container lifecycle and `/api/health/ready` for traffic routing. (Endpoints, Dockerfile `HEALTHCHECK`, and runtime container verified).
- [ ] **Gate 4 (Evaluation Reopening Implementation):** Administrative evaluation reopening action implemented with audit logging and published-result invalidation checks.
- [ ] **Gate 5 (Off-Site Backup Verification):** Automated backup replication to an off-site immutable bucket demonstrated and verified with a timed restore drill ($RTO < 30\text{ min}$, $RPO < 5\text{ min}$).
- [ ] **Gate 6 (Staging k6 Load Verification):** `tests/load/realistic_upload_rush.js` executed on staging infrastructure matching production capacity, meeting all latency and error thresholds.
- [ ] **Gate 7 (Worker Topology):** Case release runner isolated to a single dedicated worker container; `ENABLE_IN_PROCESS_SCHEDULER=false` configured on web app instances.
- [ ] **Gate 8 (Release Authorization):** Explicit deployment authorization signed by the designated Release Manager and Product Owner.

---

## 9. Formal Conclusion & Authorization Boundary

The Commercium v2.0 codebase demonstrates exceptional relational engineering, cryptographic audit integrity, and robust upload state machine design. All engine-level triggers, procedures, and DAL authorization rules pass strict verification.

However, operational prerequisites, container health tooling, off-site disaster recovery configuration, and unresolved institutional product decisions (PD-01 through PD-08) constitute critical release blockers for immediate production rollout.

**Current Authorization Status:**
* **Production Deployment:** **DENIED (NO-GO)**
* **Staging / UAT Deployment:** **APPROVED UPON RESOLUTION OF SECRETS & HEALTH PROBE**

*Assessment Conducted: 2026-10-19*  
*Target Revision: Baseline Commercium v2.0 (Post OPS-03CLOSE-FINAL)*
