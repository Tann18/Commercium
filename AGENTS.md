# AGENTS.md — AI Coding Assistant & Contributor Guidelines

Instructions, architectural invariants, and operational boundaries for AI coding agents collaborating on the **Commercium** codebase.

---

## 1. Project Mission & Identity

**Commercium v2.0** is an enterprise-grade collegiate competition and event orchestration platform designed for extreme concurrency, high-stakes judging, and cryptographic auditability.

* **Framework:** Next.js 14+ (App Router, Server Actions, Route Handlers)
* **Language:** TypeScript 5.x (Strict mode)
* **Database:** PostgreSQL 16 (UTC `timestamptz`, PL/pgSQL triggers, stored procedures)
* **ORM:** Prisma Client with composite relational constraints and raw PL/pgSQL routines
* **Storage:** S3-compatible object storage (MinIO / AWS S3) via direct presigned multipart protocols
* **Queue:** Redis 7 with BullMQ for asynchronous background processing

---

## 2. Canonical Database Migration Chain & Governance

The Commercium database follows a strict, sequential, and reproducible three-stage migration chain under `prisma/migrations/`:

### 2.1. Active Versioned Migrations
1. `prisma/migrations/20261012000000_init/`:
   * Baseline relational models (23 models, composite foreign keys, enum types, indexes).
   * All 13 named PostgreSQL `CHECK` constraints (event/round chronology, attempt byte bounds, score bounds, publication lifecycle/separation-of-duties, singleton head ID).
2. `prisma/migrations/20261013000000_audit_hardening_and_triggers/`:
   * 15 PL/pgSQL database triggers (two-coordinator limit with row lock, judge role eligibility, criteria/score immutability, version anti-hijack).
   * 3 core stored procedures (`round_half_even` Banker's Rounding, `finalize_submission_attempt` atomic lease promotion, `append_audit_log_entry` cryptographic hash chaining).
   * Genesis initialization of the singleton `AuditChainHead` row (`id = 1`, 64-zero SHA-256 hash, `sequenceNumber = 0`).
3. `prisma/migrations/20261014000000_security_rate_limits/`:
   * Dedicated rate-limiting storage table `_security_rate_limits` for atomic multi-instance fixed-window throttling.
   * Performance index on `resetAt` timestamp for window querying and eviction.
4. `prisma/migrations/20261015000000_room_activation_and_case_lifecycle/`:
   * Operational room activation trigger (`trg_room_activation`) requiring exactly 2 designated coordinators.
   * Active room coordinator protection trigger (`trg_active_room_coordinator_removal`) preventing coordinator removal while room is active.
   * `EventRoom.isActive` status and `CaseDocument.releasedAtUtc` tracking.
5. `prisma/migrations/20261016000000_backup_quiescence_lease/`:
   * Dedicated backup quiescence storage table `_backup_quiescence_lease` for atomic snapshot coordinator lease acquisition and active heartbeat renewal.
   * Performance index on `leaseExpiresAtUtc` timestamp for lock expiry verification.

### 2.2. Historical Artifacts
* `prisma/historical_migrations/0_init/`:
   * Historical cumulative baseline artifact preserved strictly outside the active `prisma/migrations/` directory.
   * Active migrations must execute chronologically through the five timestamped migrations. `0_init` must not be placed back into `prisma/migrations/` to prevent relation-collision errors on clean replays.

### 2.3. Deployment & Verification Commands
```bash
# Apply canonical migrations on an empty or target database
npx prisma migrate deploy

# Verify schema validation and model reflection
npx tsx scripts/verify-schema.ts

# Verify all 15 triggers, 3 routines, 13 check constraints, and audit invariants
npx tsx scripts/verify-migrations.ts
```

---

## 3. Core Architectural Invariants

### 3.1. Security Perimeter: Server-Only DAL
* **Middleware is NOT the security boundary**: `src/middleware.ts` performs Edge path pre-filtering and optimistic redirects only.
* **The Server-Only Data Access Layer (`src/server/dal/*`) is the sole authorization authority**: Every Server Action, Route Handler, and Server Component must query via the DAL.
* **Derived Session Identity**: Never accept `teamId`, `judgeId`, `role`, or `roomId` from untrusted client payloads. The acting identity must always be resolved from the cryptographically verified session token (`src/server/dal/session-resolver.ts`).

### 3.2. Three-Phase Upload Lease Protocol
Direct file streaming through the Node.js server is prohibited for large submissions:
* **Phase 1 (DB Lease Acquisition):** Generate a single-use presigned S3 upload URL with a strictly bounded TTL and monotonic version reservation.
* **Phase 2 (Out-of-Band S3 Upload):** Client uploads binary directly to S3/MinIO quarantine bucket.
* **Phase 3 (PL/pgSQL Fence & Atomic Promotion):** S3 object verification via ranged-byte header checks, followed by atomic PL/pgSQL promotion and monotonic version commit (`finalize_submission_attempt`).

### 3.3. Database Invariants Enforced at the Engine Level
1. **Coordinator Limit:** Maximum 2 coordinators per room, enforced via row-level locking trigger (`trg_coordinator_limit`).
2. **Role Eligibility:** Only verified users with `JUDGE` role may receive judging assignments (`trg_role_eligibility`).
3. **Score Bounds & Immutability:** Strict criterion score bounds and freeze on scoring criteria once a round transitions out of `DRAFT`.
4. **Dual-Control Publishing:** Final results publication requires `publishedByUserId <> verifiedByUserId`.
5. **Tamper-Evident Audit Chain:** Append-only SHA-256 cryptographic audit logs serialized with a row lock on singleton `AuditChainHead`.

### 3.4. Two-Stage Scoring Engine
* **Stage 1 (Criterion Aggregation):** Weighted sum per rubric.
* **Stage 2 (Room/Round Aggregation):** Trimmed mean with recusal score exclusion and IEEE 754 Banker's Rounding (`round_half_even`).

---

## 4. Engineering Workflows & Verification

### 4.1. Testing Requirements
* Unit and integration tests reside in `tests/` and are executed via Vitest:
  ```bash
  npm test
  ```
* High-concurrency load simulations are defined under `tests/load/realistic_upload_rush.js` using k6:
  ```bash
  k6 run tests/load/realistic_upload_rush.js
  ```

### 4.2. Confidentiality & Secrets Policy
* **Zero Credentials in Repository:** Never commit `.env` or production credentials.
* **Environment Templates:** Only `.env.example` containing non-secret localhost defaults may be distributed.
