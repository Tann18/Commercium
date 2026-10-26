# Commercium v2.0 — Production Operational Readiness, Backup/Restore & Resilience Runbook

This runbook defines the operational readiness, health monitoring, off-site disaster recovery, key management, and load validation standards for deploying and operating the **Commercium Integrated Event Management Platform** in high-stakes production environments.

---

## 1. High-Availability Health Checks & Liveness/Readiness Probes

Commercium implements decoupled health probes following the Kubernetes Container Probe lifecycle specification:

### 1.1. Liveness Probe (`GET /api/health/live`)
* **Endpoint:** `GET /api/health/live`
* **Purpose:** Process liveness verification. Informs container orchestrators (Kubernetes, AWS ECS) whether the Node.js event loop is responsive.
* **Architecture:** Zero external dependencies (no database queries or storage API calls) to avoid cascade failure restart storms during downstream dependency degradation.
* **HTTP Response:** `200 OK`
  ```json
  {
    "status": "ok",
    "timestamp": "2026-10-26T03:00:00.000Z"
  }
  ```
* **Orchestrator Settings:**
  * `initialDelaySeconds`: 5
  * `periodSeconds`: 10
  * `timeoutSeconds`: 2
  * `failureThreshold`: 3

### 1.2. Readiness Probe (`GET /api/health/ready`)
* **Endpoint:** `GET /api/health/ready`
* **Purpose:** Traffic admission gate. Verifies whether downstream persistent infrastructure (PostgreSQL database and S3-compatible object storage) is reachable and operational.
* **Architecture:**
  * Bounded execution: Queries executed with a strict 2,500ms timeout race.
  * Information Disclosure Prevention: Zero credentials, hostnames, or internal stack traces leak in the response payload.
* **HTTP Response (Healthy):** `200 OK`
  ```json
  {
    "status": "ready",
    "timestamp": "2026-10-26T03:00:00.000Z",
    "services": {
      "database": "healthy",
      "storage": "healthy"
    }
  }
  ```
* **HTTP Response (Degraded):** `503 Service Unavailable`
  ```json
  {
    "status": "not_ready",
    "timestamp": "2026-10-26T03:00:00.000Z",
    "services": {
      "database": "unhealthy",
      "storage": "healthy"
    }
  }
  ```
* **Orchestrator Settings:**
  * `initialDelaySeconds`: 10
  * `periodSeconds`: 5
  * `timeoutSeconds`: 3
  * `failureThreshold`: 2

---

## 2. Off-Site Encrypted Backup & Disaster Recovery Drill Plan

### 2.1. Coordinated Quiescence Snapshot Architecture
Commercium coordinates PostgreSQL and S3 state via `_backup_quiescence_lease` to achieve Point-In-Time consistency:
1. **Lease Acquisition:** Snapshot coordinator acquires an exclusive row lock on `_backup_quiescence_lease` with a 300s TTL.
2. **Quiescence Fence:** Active upload finalizations and mutations settle; new upload phase 1 reservations return `503 Service Unavailable`.
3. **Storage Snapshot:** Direct MinIO/S3 object backup (`scripts/backup-storage.ts`) copying all accepted deliverables and version manifests.
4. **Database Dump:** Multi-threaded `pg_dump` with custom format (`.dump`) and SHA-256 integrity checksumming (`scripts/backup-db.ts`).
5. **Manifest Authentication:** HMAC-SHA256 digital signature generated over the combined canonical manifest (`manifest.json.sig`).

### 2.2. Execution Commands
```bash
# 1. Execute Coordinated Snapshot (DB + S3 Storage)
npm run backup:snapshot

# 2. Verify Snapshot Integrity & Cryptographic Signature
npx tsx scripts/verify-manifest.ts --manifest backups/snapshot_latest/manifest.json

# 3. Off-Site S3 Replication with Server-Side KMS Encryption (AWS CLI)
aws s3 sync backups/snapshot_latest/ s3://commercium-offsite-vault-prod/$(date +%Y-%m-%d)/ \
  --sse aws:kms \
  --sse-kms-key-id arn:aws:kms:us-east-1:123456789012:key/prod-backup-key
```

### 2.3. Quarterly Disaster Recovery Drill Protocol
1. **Target Isolation:** Provision a clean, isolated staging environment with zero connection to production.
2. **Restore Execution:**
   ```bash
   # Restore Database
   DATABASE_URL="postgresql://restore_user:***@restore-host:5432/commercium_restored" \
   npm run restore:db -- --dump backups/snapshot_latest/db/commercium.dump

   # Restore Storage
   S3_ENDPOINT="http://restore-minio:9000" \
   npm run restore:storage -- --backup backups/snapshot_latest/storage/
   ```
3. **Integrity Invariant Checks:**
   * Run `npx tsx scripts/verify-schema.ts` on the restored database.
   * Run `npx tsx scripts/verify-migrations.ts` to verify all 17 triggers and audit chain head.
   * Validate SHA-256 checksums of sample restored deliverables against database records.
4. **Acceptance Criteria:** RTO (Recovery Time Objective) < 30 minutes; RPO (Recovery Point Objective) < 15 minutes.

---

## 3. Cloud KMS & HashiCorp Vault Secret Management Plan

### 3.1. Critical Security Parameters
| Secret Name | Purpose | Target Entropy | Rotation Policy |
| :--- | :--- | :--- | :--- |
| `SESSION_SECRET` | Signing session token hashes & HMAC authentication | 256-bit (32 bytes hex) | 90 days with dual-key grace window |
| `MFA_ENCRYPTION_KEY` | AES-256-GCM encryption of user TOTP secret keys at rest | 256-bit (64 hex characters) | Key derivation with key-version ID prefix |
| `DATABASE_URL` | PostgreSQL credentials with SSL mode `verify-full` | High entropy | Dynamic database secrets (Vault engine) |
| `S3_SECRET_ACCESS_KEY` | Object storage IAM credentials | Bounded IAM policy | IAM role assumption via STS (AWS IRSA / ECS Task Role) |

### 3.2. Architecture with AWS KMS & HashiCorp Vault
* **Production Secret Injection:**
  * Raw secrets must **never** be checked into version control or embedded in container images.
  * In AWS ECS / EKS: Secrets are fetched at container startup via AWS Secrets Manager with KMS Envelope Encryption (`aws/secretsmanager`).
  * In Multi-Cloud / Self-Hosted: Secrets are mounted as in-memory tmpfs volumes via HashiCorp Vault Agent sidecar with auto-rotation.
* **Envelope Encryption for `MFA_ENCRYPTION_KEY`:**
  * Plaintext TOTP secrets stored in the database are encrypted using AES-256-GCM.
  * The local master key is wrapped by the AWS KMS Customer Managed Key (CMK):
    $$\text{Ciphertext} = \text{AES-GCM}(\text{Plaintext TOTP}, K_{\text{DEK}})$$
    $$K_{\text{DEK\_Wrapped}} = \text{KMS:Encrypt}(K_{\text{DEK}}, \text{CMK})$$

---

## 4. k6 Concurrency & Load-Testing Specifications

High-concurrency stress testing is defined in `tests/load/realistic_upload_rush.js` simulating high-pressure submission cutoffs.

### 4.1. Workload Scenarios
1. **Scenario 1: Deadline Upload Rush (`ramping-arrival-rate`)**
   * **Simulated Participants:** 300 to 1,000 teams uploading final deliverables simultaneously in the final 5 minutes of a round.
   * **Ramp Schedule:**
     * 00:00 - 01:00: Ramp to 20 uploads/sec (100 VUs).
     * 01:00 - 03:00: Peak rush sustained at 50 uploads/sec (up to 800 VUs).
     * 03:00 - 04:00: Taper to 10 uploads/sec.
   * **Operations:** Full 3-phase upload lease protocol (Phase 1 DB reserve $\to$ Phase 2 S3 stream $\to$ Phase 3 PL/pgSQL atomic promotion).

2. **Scenario 2: Disconnection & Reconnection Recovery (`constant-arrival-rate`)**
   * **Rate:** 5 recovery requests per second for 3 minutes.
   * **Operations:** Simulates transient network dropouts and tests reconnecting client state reconciliation via `POST /api/submissions/reconcile`.

### 4.2. Acceptance Thresholds & Service Level Objectives (SLOs)
| Metric | Acceptance Threshold | Description |
| :--- | :--- | :--- |
| `upload_pipeline_failure_rate` | `< 0.005` (< 0.5%) | End-to-end failure rate under maximum peak rush |
| `upload_reservation_duration_ms` | `p(95) < 250ms` | Phase 1 lease allocation response time |
| `upload_finalization_duration_ms` | `p(95) < 400ms` | Phase 3 atomic database commit & magic byte verification |
| `upload_reconciliation_duration_ms` | `p(95) < 500ms` | Out-of-band disconnection recovery latency |
| `dropped_iterations` | `count == 0` | Zero dropped or unhandled client requests |

### 4.3. Execution Command
```bash
# Execute realistic upload rush simulation against target staging cluster
k6 run --env API_BASE_URL=https://staging.commercium.io tests/load/realistic_upload_rush.js
```
