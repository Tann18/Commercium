# Commercium v2.0 — Staging & User Acceptance Testing (UAT) Runbook

**Document Version:** 1.0.0
**Target Environment:** Staging / Isolated Pre-Production
**Authoritative Specification:** Commercium Collegiate Orchestration Platform

---

## 1. Executive Summary & Purpose

This runbook defines the end-to-end operational procedures for provisioning, deploying, verifying, and conducting User Acceptance Testing (UAT) on the **Commercium v2.0** platform prior to live collegiate competition deployment.

UAT is executed against an isolated staging environment with zero connection to production state, mirrors the complete 10-stage database migration chain, and verifies real browser automation across all four authorized roles:
1. **Contenders / Participants**
2. **Evaluators / Judges**
3. **Room Coordinators**
4. **Platform Administrators**

---

## 2. Staging Infrastructure Architecture

```
                                  +---------------------------------------+
                                  |         DNS / TLS Termination         |
                                  |          staging.commercium.io        |
                                  +-------------------+-------------------+
                                                      |
                                                      v
                                        +---------------------------+
                                        |  Next.js 14 App Service   |
                                        | (Port 3000 / Edge & DAL)  |
                                        +-------------+-------------+
                                                      |
               +----------------------+---------------+----------------------+----------------------+
               |                      |                                      |                      |
               v                      v                                      v                      v
     +--------------------+ +--------------------+                 +--------------------+ +--------------------+
     |   PostgreSQL 16    | |    Redis 7 +       |                 | MinIO / S3 Storage | | Background Worker  |
     |  (UTC, PL/pgSQL,   | |   BullMQ Queue     |                 | Quarantine/Accepted| | (Quiescence Lease, |
     |  Row-Locks, Audit) | | (Async Processing) |                 | Multipart Buckets  | | Audit Chain Sweep) |
     +--------------------+ +--------------------+                 +--------------------+ +--------------------+
```

### 2.1. Resource Specifications (Staging Node)
* **Compute:** 4 vCPU, 16 GB RAM minimum.
* **Database Engine:** PostgreSQL 16.2+ with `pgcrypto` extension and UTC timestamp enforcement.
* **Object Storage:** S3-compliant store (MinIO or AWS S3 staging bucket) with CORS configured for direct multipart presigned browser uploads.
* **Cache / Queue:** Redis 7.0+ for session revoking and BullMQ background task processing.

---

## 3. Environment Secrets Injection & Configuration

> [!CAUTION]
> **Confidentiality Policy:** Never commit secrets to version control. The template below uses dummy placeholder formats for demonstration. In staging environments, inject secrets via secure vault or container environment variables.

### 3.1. Staging Environment Variables (`.env.staging`)
```bash
# Platform & Network
NODE_ENV="production"
PORT=3000
NEXT_PUBLIC_APP_URL="https://staging.commercium.io"

# PostgreSQL Staging Connection (Strict UTC timestamptz)
DATABASE_URL="postgresql://commercium_staging_user:STAGING_DB_PASSWORD@staging-db.internal:5432/commercium_staging?sslmode=require"

# Redis Cache & Message Queue
REDIS_URL="redis://:STAGING_REDIS_PASSWORD@staging-redis.internal:6379/0"

# Cryptographic Session & Key Derivation (64-character hex strings)
SESSION_SECRET="e9b08f4c2847a61d8f4e2c01937485a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2"
MFA_ENCRYPTION_KEY="0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

# S3 / MinIO Object Storage Protocol
S3_ENDPOINT="https://staging-s3.internal:9000"
S3_REGION="us-east-1"
S3_ACCESS_KEY_ID="COMMERCIUM_STAGING_S3_KEY"
S3_SECRET_ACCESS_KEY="COMMERCIUM_STAGING_S3_SECRET"
S3_FORCE_PATH_STYLE="true"
S3_QUARANTINE_BUCKET="commercium-staging-quarantine"
S3_ACCEPTED_BUCKET="commercium-staging-accepted"

# Security & Throttling
RATE_LIMIT_WINDOW_SECONDS=60
RATE_LIMIT_MAX_ATTEMPTS=120
```

---

## 4. Zero-Downtime Provisioning & Deployment Steps

### Step 1: Database Baseline Migration
Run canonical sequential migrations against the clean staging database:
```bash
# Verify connection and apply chronological 10-migration sequence
DATABASE_URL="$STAGING_DATABASE_URL" npx prisma migrate deploy

# Verify schema integrity, triggers, stored procedures, and audit head genesis
DATABASE_URL="$STAGING_DATABASE_URL" npx tsx scripts/verify-schema.ts
DATABASE_URL="$STAGING_DATABASE_URL" npx tsx scripts/verify-migrations.ts
```

### Step 2: Storage Bucket Initialization & CORS Policy
Ensure both quarantine and accepted buckets exist with presigned PUT permissions:
```bash
# MinIO CLI (mc) setup
mc alias set staging https://staging-s3.internal:9000 $S3_ACCESS_KEY_ID $S3_SECRET_ACCESS_KEY
mc mb staging/commercium-staging-quarantine --ignore-existing
mc mb staging/commercium-staging-accepted --ignore-existing

# Set CORS policy to allow browser direct uploads
mc anonymous set none staging/commercium-staging-quarantine
```

### Step 3: Deterministic Test Fixture Seeding
Populate staging with multi-room, multi-round, and rubric configurations:
```bash
DATABASE_URL="$STAGING_DATABASE_URL" npx tsx scripts/seed-e2e-fixtures.ts
```

### Step 4: System Health Verification
Verify platform readiness endpoints:
```bash
# Liveness probe (HTTP 200)
curl -fsS https://staging.commercium.io/api/health/live

# Readiness probe (DB connection, MinIO reachability, Redis ping)
curl -fsS https://staging.commercium.io/api/health/ready
```

---

## 5. Playwright Browser Automation Smoke Test

Before human UAT testers begin, execute the complete 8-journey automated browser suite against the deployed staging environment:

```bash
# Set base URL to staging
PLAYWRIGHT_BASE_URL="https://staging.commercium.io" \
DATABASE_URL="$STAGING_DATABASE_URL" \
npm run test:e2e
```

**Expected Result:**
```
Running 20 tests using 1 worker
  ✓ 1.1 Unauthenticated requests redirect to /login
  ✓ 1.2 Participant authentication lands on /participant and is blocked from staff roles
  ✓ 1.3 Judge authentication lands on /judge and cannot access admin dashboard
  ✓ 1.4 Coordinator authentication lands on /coordinator and cannot access judge desk
  ✓ 1.5 Administrator authentication lands on /admin and has platform oversight
  ✓ 2.1 Participant accesses portal, verifies team identity and active round release
  ✓ 2.2 Participant executes three-phase upload lease protocol with live storage promotion
  ✓ 3.1 Coordinator accesses assigned room and inspects submission tracker
  ✓ 3.2 Coordinator navigates to Case Management and inspects released case
  ✓ 3.3 Coordinator inspects Round Configuration tab and settings
  ✓ 4.1 Judge inspects assigned deliverable, enters rubric scores, saves draft and finalizes
  ✓ 5.1 Admin inspects operational metrics and room overview
  ✓ 5.2 Admin generates and downloads certified Excel and PDF reports
  ✓ 5.3 Admin reviews publication controls and dual-control protocol
  ✓ 6.1 Coordinator drafts and publishes a room-scoped announcement
  ✓ 6.2 Participant in assigned room sees the published announcement
  ✓ 6.3 Participant in an unrelated room cannot see private room announcement
  ✓ 7.1 Admin inspects qualification policy preview and team standings
  ✓ 8.1 Admin inspects cross-judge score discrepancies and verifies advisory invariant
  ✓ 8.2 Coordinator inspects browser-activity telemetry and verifies non-punitive review
20 passed (100%)
```

---

## 6. UAT Role Test Accounts & Credentials

The seed fixture provisions the following test personas (default password for all: `Password123!`):

| Role | Username / Principal | Display Name / Context | Scope / Room Assignment |
| :--- | :--- | :--- | :--- |
| **Admin** | `admin@commercium.io` | Chief Competition Administrator | Platform Global Oversight |
| **Coordinator 1** | `coord1@commercium.io` | Elena Rostova (Lead Coordinator) | Chamber Alpha (FinTech) |
| **Coordinator 2** | `coord2@commercium.io` | Marcus Vance (Second Coordinator) | Chamber Alpha (FinTech) |
| **Coordinator 3** | `coord3@commercium.io` | Sophia Lin (Coordinator) | Chamber Beta (AI Systems) |
| **Judge 1** | `judge1@commercium.io` | Dr. Evaluation Judge 1 | Chamber Alpha & Beta Staffing |
| **Judge 2** | `judge2@commercium.io` | Dr. Evaluation Judge 2 | Chamber Alpha & Beta Staffing |
| **Judge 3** | `judge3@commercium.io` | Dr. Evaluation Judge 3 | Chamber Alpha & Beta Staffing |
| **Participant A1** | `lead_team-a01@commercium.io` | Quantum Ledger Lead | Chamber Alpha (TEAM-A01) |
| **Participant A2** | `lead_team-a02@commercium.io` | Nexus Protocol Lead | Chamber Alpha (TEAM-A02) |
| **Participant B1** | `lead_team-b01@commercium.io` | Cyber Citadel Lead | Chamber Beta (TEAM-B01) |

---

## 7. Pre-UAT and Post-UAT Defect Capture Form

When human stakeholders identify issues during testing, record findings using this standardized template:

```markdown
### UAT Finding Report
- **Finding ID:** UAT-DEFECT-[YYYYMMDD]-[001]
- **Severity:** [CRITICAL_BLOCKER | HIGH | MEDIUM | COSMETIC]
- **Persona / Role:** [Participant | Judge | Coordinator | Administrator]
- **Browser & OS:** [e.g. Chrome 124 on macOS 14 / Firefox 125 on Windows 11]
- **Component / Journey:** [e.g. Journey 2: 3-Phase S3 Upload / Journey 5: PDF Export]
- **Steps to Reproduce:**
  1. Log in as `lead_team-a01@commercium.io`
  2. Select Round 1 and choose file `design_deck.pdf`
  3. Click "Submit Solution"
- **Expected Behavior:** Confirmation banner displays and file is promoted to accepted storage.
- **Actual Behavior:** [Describe error or screenshot link]
- **Cryptographic / Audit Log Reference:** [Seq # in AuditChainHead if applicable]
```

---

## 8. Remaining Production Readiness Blockers

Prior to production competition go-live, the engineering team must satisfy these three explicit blockers:

1. **High-Concurrency k6 Load Rush on Scaled Cloud Infrastructure:**
   * Execute `tests/load/realistic_upload_rush.js` at peak concurrency (minimum 250 concurrent uploads in 60-second burst).
   * Verify zero 500 errors, zero S3 presigned lease lockups, and database connection pool saturation below 75%.
2. **Off-Site Encrypted Backup Vault Integration:**
   * Verify automated snapshot coordination lease (`_backup_quiescence_lease`) exports encrypted `.pgdump` and S3 object archives to an air-gapped, cross-region storage vault.
   * Conduct a drill testing recovery from clean metal using `docs/ops/backup-restore-runbook.md`.
3. **Cloud KMS Secret Rotation Procedure:**
   * Transition `SESSION_SECRET` and `MFA_ENCRYPTION_KEY` from environment files to a managed Cloud KMS (AWS KMS or HashiCorp Vault) with automated 90-day rotation and zero-downtime key versioning.
