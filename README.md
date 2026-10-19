# Commercium v2.0 Enterprise Event Orchestration Platform

Commercium is a high-concurrency, security-hardened collegiate competition and event management platform. Built with Next.js 14+ (App Router, Server Actions, Route Handlers), PostgreSQL 16 with PL/pgSQL database triggers, S3/MinIO direct multipart uploads, and cryptographic audit chains.

---

## 🏛️ Core Architecture & Invariant Enforcement

| Invariant / System Guarantee | Technical Enforcement Mechanism | Location |
| :--- | :--- | :--- |
| **Max Two Coordinators Per Room** | PostgreSQL `BEFORE INSERT/UPDATE` trigger with row-level lock (`SELECT ... FOR UPDATE`) | `prisma/sql/02_triggers.sql` |
| **Cross-Room Isolation** | Composite Foreign Keys `(roomId, roundId)` and `(roomId, teamId)` | `prisma/schema.prisma` |
| **Submission Version Anti-Hijacking** | Composite Foreign Key `(uploadAttemptId, submissionId)` on `SubmissionVersion` | `prisma/migrations/20261013000000_audit_hardening_and_triggers` |
| **3-Phase Upload Lease Protocol** | Phase 1 DB lease acquisition $\to$ Phase 2 S3 promotion outside tx $\to$ Phase 3 PL/pgSQL fence | `src/server/upload/state-machine.ts` |
| **Two-Stage Scoring Engine** | Weighted Criteria Aggregation + Trimmed Mean with Banker's Rounding (`round_half_even`) | `src/server/scoring/engine.ts` |
| **Separation of Duties (Dual-Control)** | Verified $\to$ Published transition requires `publishedByUserId <> verifiedByUserId` via DB check constraint | `prisma/migrations/20261013000000_audit_hardening_and_triggers` |
| **Tamper-Evident Audit Trail** | Cryptographic SHA-256 hash chain serialized via singleton `AuditChainHead` row lock | `prisma/sql/01_functions_and_procedures.sql` |
| **Credential Lockout & MFA** | Scrypt hashing, 5 consecutive attempt lockout (15-min), AES-256-GCM encrypted RFC 6238 TOTP | `src/server/auth/` |

---

## 📁 Repository Directory Structure

```text
├── .github/workflows/ci.yml         # Automated GitHub Actions test & migration verification
├── Dockerfile                       # Multi-stage production container build
├── docker-compose.yml               # PostgreSQL 16 + Redis 7 + MinIO S3 cluster
├── package.json                     # Node.js dependencies and test runner scripts
├── next.config.mjs                  # Next.js configuration and security headers
├── tsconfig.json                    # TypeScript compiler configuration with path aliases
├── AGENTS.md                        # AI agent guidelines & canonical migration governance
├── commercium_implementation_plan.md# Master architectural specification
├── Softwarepd.pdf                   # Original Commercium Product Requirements Document
│
├── prisma/
│   ├── schema.prisma                # Relational schema (23 models, composite keys, indexes)
│   ├── seed.ts                      # Idempotent database seeder (Admin, Judges, Teams, Criteria)
│   ├── migrations/                  # Canonical sequential migration chain
│   │   ├── 20261012000000_init/     # Versioned initial schema & 13 named CHECK constraints
│   │   └── 20261013000000_audit_hardening_and_triggers/ # Invariant triggers & PL/pgSQL procedures
│   ├── historical_migrations/
│   │   └── 0_init/                  # Preserved historical cumulative baseline artifact
│   └── sql/
│       ├── 01_functions_and_procedures.sql # PL/pgSQL procedures (round_half_even, finalize, audit)
│       └── 02_triggers.sql          # 15 hardening triggers (coordinator limit, immutability)
│
├── scripts/
│   ├── verify-migrations.ts         # Engine migration, constraint (all 13 CHECKs), and invariant validator
│   └── verify-schema.ts             # Schema, trigger, and procedure verification runner
│
├── src/
│   ├── middleware.ts                # Next.js Edge route guard & session redirector
│   ├── app/
│   │   ├── layout.tsx               # Root application layout with navigation
│   │   ├── page.tsx                 # System landing page & architecture overview
│   │   ├── login/page.tsx           # Multi-role authentication & TOTP verification UI
│   │   ├── participant/page.tsx     # Direct S3 upload dropzone & version history
│   │   ├── coordinator/page.tsx     # Live room monitoring & delay tracker
│   │   ├── judge/page.tsx           # Double-blind evaluation desk & criteria grading
│   │   ├── admin/page.tsx           # Lifecycle controls, dual-control publisher & audit explorer
│   │   ├── actions/
│   │   │   ├── auth.ts              # Server Actions: login, logout, getSessionUser
│   │   │   ├── submissions.ts       # Server Actions: reserveUpload, finalizeUpload
│   │   │   └── scoring.ts           # Server Actions: submitScore, recuseJudge, publish
│   │   └── api/
│   │       ├── auth/login/route.ts
│   │       ├── submissions/reserve/route.ts
│   │       ├── submissions/finalize/route.ts
│   │       ├── submissions/reconcile/route.ts
│   │       ├── evaluations/[teamId]/route.ts
│   │       ├── results/leaderboard/route.ts
│   │       └── results/publish/route.ts
│   │
│   └── server/
│       ├── db/client.ts             # Global Prisma Client singleton
│       ├── dal/                     # Server-Only Data Access Layer (Security Perimeter)
│       │   ├── auth.ts              # Authentication & multi-tier RBAC DAL
│       │   ├── session-resolver.ts  # Token hashing and session verification
│       │   ├── route-auth.ts        # NextRequest session resolution
│       │   └── evaluation.ts        # Blind evaluation projection DAL
│       ├── auth/                    # Scrypt password hashing & AES-256-GCM TOTP
│       ├── upload/                  # Decoupled 3-phase lease state machine & reservation
│       ├── storage/                 # S3 / MinIO storage driver with presigned URLs
│       ├── scoring/                 # Two-stage scoring engine, recusal DAL, publication DAL
│       └── queue/                   # Redis BullMQ worker for async post-processing
│
└── tests/
    ├── helpers/db.ts                # Database truncate & audit head setup
    ├── db/                          # Database trigger & invariant test suites
    │   ├── coordinator_limit.test.ts
    │   ├── cross_room_submission.test.ts
    │   ├── version_hijack.test.ts
    │   ├── role_eligibility.test.ts
    │   ├── score_bounds.test.ts
    │   └── advanced_invariants.test.ts
    ├── security/
    │   └── dal_authorization.test.ts# Server-only DAL security perimeter tests
    ├── storage/
    │   └── upload_state_machine.test.ts # 3-Phase lease commit test suite
    ├── scoring/
    │   └── scoring_engine.test.ts   # Two-stage aggregation & Banker's rounding tests
    └── load/
        └── realistic_upload_rush.js # k6 load test (800 VUs, arrival rates, recovery drills)
```

---

## 🚀 Quickstart & Local Setup

### 1. Start Infrastructure Services
```bash
docker-compose up -d postgres redis minio minio-init
```

### 2. Configure Environment Variables
Copy `.env.example` to `.env` and generate independent cryptographic keys for staging/production:
```bash
cp .env.example .env

# Generate independent cryptographically secure keys (32+ bytes / 64 hex chars):
# SESSION_SECRET:
openssl rand -hex 32
# MFA_ENCRYPTION_KEY:
openssl rand -hex 32
# BACKUP_MANIFEST_SIGNING_KEY:
openssl rand -hex 32
```
> [!IMPORTANT]
> In production environments, never reuse placeholder keys. Supply required secrets via secure environment injection or an enterprise secrets vault. In `docker-compose.yml`, required credentials (`POSTGRES_PASSWORD`, `MINIO_ROOT_PASSWORD`, `SESSION_SECRET`, `MFA_ENCRYPTION_KEY`, `DATABASE_URL`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`) must be exported in your environment or passed via `.env`.

### 3. Apply Versioned Migrations & Seed Data
```bash
# Apply canonical migrations across isolated or target database
npx prisma migrate deploy

# Verify schema reflection and database engine invariants
npx tsx scripts/verify-schema.ts
npx tsx scripts/verify-migrations.ts

# Seed default administrative & judge accounts
npx tsx prisma/seed.ts
```

### 4. Execute Test Suite
```bash
npm test
```

### 5. Run k6 Load Test Surge Drill
```bash
k6 run tests/load/realistic_upload_rush.js
```

---

## 🔒 Verified Database Triggers & Stored Procedures

1. `trg_coordinator_limit`: Enforces max 2 coordinators per room with row-level locks.
2. `trg_role_eligibility`: Enforces that only users with Role `JUDGE` can be assigned as judges.
3. `trg_scoring_rule_immutability`: Freezes scoring criteria permanently once a Round leaves `DRAFT`.
4. `trg_submission_version_immutability`: Blocks modifications to submitted version files and hashes.
5. `trg_audit_chain_integrity`: Serializes tamper-evident SHA-256 audit log appending.
6. `finalize_submission_attempt`: Atomic PL/pgSQL procedure enforcing clock lease validity and monotonic version assignment.
7. `round_half_even`: IEEE 754 Banker's Rounding implementation for fair score calculation.
