# Commercium v2.0 — Backup, Restore, and Disaster Recovery Runbook

**Operational Guide for Database & Object-Storage Recovery, Snapshot Safety, and Migration Upgrades**  
Work Package Reference: `OPS-03` / `OPS-03CLOSE`  
Target Systems: PostgreSQL 16+, S3-Compatible Object Storage (MinIO / AWS S3)

---

## 1. Scope & Backup Inventory

### 1.1 What is Backed Up
1. **PostgreSQL Relational Database & Engine State:**
   * **Full Schema & Data:** All 25 Prisma models across all application tables (including `BackupQuiescenceLease`).
   * **Database Triggers:** All 17 active PL/pgSQL triggers (two-coordinator limit, judge eligibility, criteria immutability, room activation, active room coordinator protection, etc.).
   * **Stored Routines & Procedures:** `round_half_even` (Banker's rounding), `finalize_submission_attempt` (atomic upload promotion), and `append_audit_log_entry` (cryptographic audit log chaining).
   * **CHECK Constraints:** All 13 named engine-level CHECK constraints (chronology, bounds, lifecycle, singleton audit head).
   * **Prisma Migration History:** The `_prisma_migrations` table containing the active 5-stage canonical migration chain and checksums.
   * **Audit Log & Singleton Head:** Complete immutable cryptographic audit trail and `AuditChainHead` singleton row (`id = 1`).
2. **Version-Aware Object Storage (S3 / MinIO):**
   * **Historical Object Versions:** Complete version stack for each key, preserving previous versions and deletion states.
   * **Delete Markers:** Preserves historical object deletions and deletion markers.
   * **Accepted Submission Binaries:** `accepted/submissions/${submissionId}/${attemptId}_${sha256}.bin`
   * **Case Documents:** `cases/${roundId}/${caseDocumentId}_${filename}`
   * **Quarantine Payloads:** Active and pending attempt binaries undergoing verification.
   * **Authenticated Manifest:** JSON metadata records containing exact object keys, version IDs, sizes, Content-Types, streaming SHA-256 digests, and HMAC-SHA-256 signatures.

### 1.2 What is Excluded
* **Ephemeral In-Flight Verification Leases:** Active 90-second row-level leases (`leaseToken`, `leaseExpiresAtUtc`) are intentionally transient and expire safely.
* **Transient Redis Cache & Rate-Limit Counters:** Redis fixed-window rate limit counters and transient job states (can be reconstructed or re-queued).
* **Temporary Scratch Files:** OS-level `/tmp` artifacts or client browser state.

---

## 2. Prerequisites & Environment Configuration

### 2.1 Required Tools
* **PostgreSQL Client Tools:** `pg_dump` and `pg_restore` (version 16+ matching server version) or Docker container `ledgermind-postgres` / `commercium-postgres`.
* **Node.js Runtime & TypeScript:** Node.js 18+ with `npx tsx` installed.
* **S3 Credentials & Endpoint:** Access credentials with Read/Write/List permissions for S3/MinIO.

### 2.2 Environment Variables & Cryptographic Key Management
```bash
# Database Target URL
DATABASE_URL="postgresql://postgres:password@localhost:5432/commercium?schema=public"

# S3 / MinIO Configuration
S3_ENDPOINT="http://localhost:9000"
S3_REGION="us-east-1"
S3_ACCESS_KEY_ID="minioadmin"
S3_SECRET_ACCESS_KEY="minioadminpassword"
S3_ACCEPTED_BUCKET="commercium-accepted"
S3_QUARANTINE_BUCKET="commercium-quarantine"
S3_FORCE_PATH_STYLE="true"

# Dedicated Manifest Authentication Key (REQUIRED)
BACKUP_MANIFEST_SIGNING_KEY="<cryptographically_secure_random_key_64_chars>"
```

> [!IMPORTANT]
> **Cryptographic Manifest Authentication:**
> All backup manifests (`<dump>_manifest.json`, `storage_manifest.json`, `snapshot_manifest.json`) are cryptographically authenticated using **HMAC-SHA-256** over a canonical JSON serialization of their payload.
> * **Key Separation:** The `BACKUP_MANIFEST_SIGNING_KEY` must be provisioned securely via environment variables or secret vaults. It is **never** written into manifest files, database dumps, logs, or backup directories.
> * **Fail-Closed Verification:** Restoration strictly rejects any backup if the signing key is missing, if the manifest lacks a signature, or if the HMAC-SHA-256 signature does not match the canonical manifest payload.
> * **Consequences of Key Loss:** If the `BACKUP_MANIFEST_SIGNING_KEY` is lost, the backup artifacts cannot be restored through the standard tooling, as the manifest authentication will fail closed. Maintain secure off-site escrow of this key in a hardware security module (HSM) or enterprise secrets manager (e.g. AWS Secrets Manager, HashiCorp Vault).

---

## 3. Creating Backups

### 3.1 Coordinated Atomic Database & Storage Snapshot (Recommended)
To prevent cross-service skew between PostgreSQL and Object Storage, execute the coordinated snapshot utility:

```bash
# Using Commercium Coordinated Snapshot Runner
npm run backup:snapshot

# Or direct invocation
npx tsx scripts/backup-coordinated.ts
```

* **Snapshot Quiescence Protocol:**
  1. **Dedicated Quiescence Table:** Quiescence leases are maintained in the dedicated `_backup_quiescence_lease` table (migration `20261016000000_backup_quiescence_lease`), completely isolated from rate-limiting counters, rate-limit evictions, and application caches.
  2. **Active Heartbeat Renewal Strategy:** Employs a short bounded lease TTL (default 20 seconds) with an unref background heartbeat renewing every one-third of the interval (e.g. 5–6 seconds) using atomic `ownerToken` fencing.
  3. **Crash Safety:** If the coordinator or backup runner crashes or terminates abruptly, the lease naturally expires within 20 seconds without operator intervention, unblocking application traffic automatically.
  4. **In-Flight Upload Settling & Mutation Defense:** Waits for any in-flight `VERIFYING` upload attempts to settle cleanly before taking the snapshot lock. Rejects new upload reservations and upload promotions with `503 Service Unavailable` (`QuiescenceActiveError`). Background attempt sweeps and scheduled case releases are safely deferred.
  5. **Quarantine Isolation:** Outstanding presigned upload URLs issued prior to quiescence write strictly to the `quarantineBucket`. Finalization/promotion into the accepted bucket and DB commits are blocked by `assertNotQuiesced()`, preventing cross-service skew.
  6. **Multi-Checkpoint Ownership Verification:** The coordinator checks `assertValid()` at multiple execution stages: pre-flight, post-DB dump, post-Storage backup, and pre-manifest commit. If the lease was lost, expired, or stolen by a competing process, it immediately throws `QuiescenceLostError` (500) and halts execution.
  7. **Fail-Closed Manifest Safety:** In case of failure or lease loss, any partially written `snapshot_manifest.json` is purged, and an `incomplete_snapshot_manifest.json` with status `ABORTED` is emitted. Restoration utilities require a valid, HMAC-SHA-256-signed `snapshot_manifest.json` and fail closed when presented with an incomplete or aborted backup.
  8. **Clean Release:** Releases quiescence immediately in a `finally` block upon completion or failure, stopping the renewal heartbeat and removing the active lease record.

### 3.2 Standalone Database Backup (`pg_dump` Custom Archive)
```bash
npm run backup:db
```
* **Format:** PostgreSQL Custom Archive (`-Fc`). Compressed, supports selective restore, table reordering, and parallel workers (`-j`).
* **Companion Manifest:** A JSON manifest (`<dump_file>_manifest.json`) is generated automatically and signed with HMAC-SHA-256, capturing archive size, SHA-256 hash, table row counts, and current audit chain head state.

### 3.3 Standalone Version-Aware Object Storage Backup
```bash
npm run backup:storage
```
* **Version Awareness:** Utilizes `ListObjectVersionsCommand` to enumerate all historical object versions and delete markers.
* **Preservation:** Saves each version separately on disk without collisions, recording chronological `versionOrder`, `versionId`, `isLatest`, `isDeleteMarker`, byte lengths, and streaming SHA-256 hashes.
* **Integrity Manifest:** Outputs `storage_manifest.json` containing the authoritative list of object versions, signed with HMAC-SHA-256.

---

## 4. Restoration & Fail-Closed Safety Perimeter

> [!CAUTION]
> **Safety Perimeter & Anti-Destruction Invariant:**
> Restore tools enforce strict, fail-closed destination checks to prevent accidental data loss:
> 1. **Protected Database Targets:** Refuses to restore over `commercium`, `commercium_clean`, or `commercium_test` unless `--allow-overwrite` (`allowOverwrite=true`) is explicitly passed.
> 2. **Non-Empty Database Targets:** Refuses to restore into an existing database that already contains tables unless `--allow-overwrite` is explicitly passed.
> 3. **Protected Storage Buckets:** Refuses to restore into `commercium-accepted`, `commercium-quarantine`, or configured production buckets unless `--allow-overwrite` is explicitly passed.
> 4. **Non-Empty Storage Buckets:** Refuses to restore into an existing bucket that already contains objects or versions unless `--allow-overwrite` is explicitly passed.

### 4.1 Database Restoration (`pg_restore`)
```bash
# Using Commercium Restore Utility
npx tsx scripts/restore-db.ts \
  --file="backups/db/backup_commercium_<timestamp>.dump" \
  --target="postgresql://postgres:password@localhost:5432/commercium_restored?schema=public"
```

* **Authenticity Verification:** Verifies the HMAC-SHA-256 signature of `<dump>_manifest.json` and matches the dump file's SHA-256 checksum **before** connecting to the database or running `pg_restore`.
* **Execution:** Restores schema, data, triggers, procedures, and check constraints via `pg_restore -Fc --clean --if-exists --exit-on-error`.

### 4.2 Version-Aware Object Storage Restoration
```bash
# Using Commercium Storage Restore Utility
npx tsx scripts/restore-storage.ts \
  --dir="backups/storage/storage_backup_<timestamp>" \
  --database-url="postgresql://postgres:password@localhost:5432/commercium_restored?schema=public"
```

* **Deterministic Historical Replay:** Replays all versions in strict chronological order (`versionOrder` ascending from oldest to newest) using `PutObjectCommand`. Replays delete markers using `DeleteObjectCommand`.
* **Version Mapping:** S3 and MinIO generate new version IDs upon object creation; the restore utility records the exact source-to-destination version mapping (`versionMapping: Record<string, string>`).
* **Post-Restore Verification:** Verifies byte lengths and streams SHA-256 digests from target storage for every restored version.
* **Cross-Service Reconciliation:** When `--database-url` is supplied, cross-references all `SubmissionVersion` and `CaseDocument` rows in the database, verifying that referenced keys exist in target storage with matching byte lengths and SHA-256 digests.

---

## 5. Post-Restoration Validation & Invariant Verification

Execute the canonical Commercium verification scripts against the restored database:

```bash
# 1. Verify Prisma models and schema reflection
DATABASE_URL="postgresql://postgres:password@localhost:5432/commercium_restored?schema=public" npx tsx scripts/verify-schema.ts

# 2. Verify all 17 triggers, 3 routines, 13 check constraints, and audit chain
DATABASE_URL="postgresql://postgres:password@localhost:5432/commercium_restored?schema=public" npx tsx scripts/verify-migrations.ts
```

### What is Verified:
1. **17 Triggers Active:** Confirms `trg_room_activation`, `trg_active_room_coordinator_removal`, `enforce_coordinator_role`, `enforce_two_coordinators_limit`, etc.
2. **3 Stored Routines:** Confirms `round_half_even`, `finalize_submission_attempt`, and `append_audit_log_entry`.
3. **13 CHECK Constraints:** Confirms event chronology, attempt bounds, score non-negativity, and singleton head ID.
4. **Audit Chain Continuity:** Validates that `AuditChainHead.sequenceNumber` equals `MAX(AuditLog.sequenceNumber)` with zero sequence gaps or duplicate hashes.

---

## 6. Migration-Upgrade Procedure (Applying New Migrations)

When upgrading a prior database schema to the latest version:

1. **Take Pre-Migration Coordinated Snapshot:**
   ```bash
   npm run backup:snapshot
   ```
2. **Deploy Pending Active Migrations:**
   ```bash
   npx prisma migrate deploy
   ```
3. **Confirm Migration Status:**
   ```bash
   npx prisma migrate status
   # Must output: "Database schema is up to date!"
   ```
4. **Verify Database Invariants:**
   ```bash
   npx tsx scripts/verify-migrations.ts
   ```

### Tested Upgrade Guarantees:
* Upgrades from prior schema (migrations 1–4) to current schema (migration 5: `20261016000000_backup_quiescence_lease`) preserve all existing records and schema state without data loss.
* Columns added with defaults (`EventRoom.isActive = false`, `CaseDocument.releasedAtUtc = null`) and operational tables (`_backup_quiescence_lease`) are applied safely to existing records.
* New triggers (`trg_room_activation`, `trg_active_room_coordinator_removal`) activate immediately to protect operational rooms.

---

## 7. Failure Recovery & Troubleshooting

| Failure Scenario | Root Cause | Remediation |
| :--- | :--- | :--- |
| `SAFETY VIOLATION: Manifest authenticity verification failed` | Manifest signature mismatch or wrong `BACKUP_MANIFEST_SIGNING_KEY`. | Ensure `BACKUP_MANIFEST_SIGNING_KEY` matches the key used when taking the backup. If manifest was altered, restore original manifest from secure escrow. |
| `SAFETY VIOLATION: Target database is not empty` | Destination database already contains tables. | Specify a fresh recovery database, or pass `--allow-overwrite` if overwriting an existing test target is explicitly intended. |
| `SAFETY VIOLATION: Target bucket is a protected persistent storage bucket` | Attempting to restore into `commercium-accepted` or `commercium-quarantine`. | Supply a dedicated disaster recovery bucket (e.g. via `bucketMapping`), or pass `--allow-overwrite` only after taking live services offline. |
| `QuiescenceActiveError: 503 Service Unavailable` | Client attempted upload reservation or promotion during snapshot quiescence. | Client should retry after 5 seconds. Quiescence mode automatically clears as soon as the snapshot completes (or after 20s TTL without renewal). |
| `QuiescenceAcquisitionError: 409 Conflict` | Another backup coordinator is already running an active quiescence lease. | Wait for the existing backup coordinator to finish, or verify that another node is not running concurrent backups. |
| `QuiescenceLostError: 500 Internal Server Error` | Quiescence lease was lost, expired, or stolen during backup execution. | The backup runner aborts immediately, deletes partial artifacts, and outputs `incomplete_snapshot_manifest.json`. Investigate network delays or lock contention and re-run. |
| `Cross-Service Reconciliation: Missing Key` | Database backup is newer than the storage backup (cross-service skew). | Use `npm run backup:snapshot` to capture coordinated atomic backups under managed quiescence. |

---

## 8. Current Limitations & Storage Provider Compatibility

1. **MinIO / AWS S3 Versioning Parity:** Both AWS S3 and MinIO support `ListObjectVersionsCommand` and chronological version replay. However, S3/MinIO assign destination-generated version IDs on `PutObject`; destination version IDs will not match source version IDs. The restore utility records this mapping (`versionMapping`) and preserves the relative ordering and `IsLatest` pointer.
2. **Local Storage Disclaimer:** Backups created in `./backups/db` and `./backups/storage` reside on the host file system. Local backups do NOT constitute an off-site disaster recovery solution.
3. **Quiescence Lock Multi-Instance Behavior:** The `SnapshotCoordinator` persists its quiescence state in the dedicated PostgreSQL `_backup_quiescence_lease` table with a bounded TTL and heartbeat renewal. All app instances connected to the database respect this quiescence immediately. In multi-region active-active architectures without shared DB, regional DNS failover should be used.

---

## 9. Disaster Recovery Current State, Gaps, and Owner Decision Architecture

### 9.1 Verifiable Current State
* **What is Backed Up:**
  1. Full PostgreSQL 16 relational database (all 25 Prisma models, 17 PL/pgSQL triggers, 3 routines, 13 CHECK constraints, and the cryptographic audit trail) via custom format archives (`pg_dump -Fc`).
  2. Full version-aware S3 object storage tree (all chronological versions, delete markers, and metadata) via `ListObjectVersionsCommand`.
  3. Authenticated manifest files (`snapshot_manifest.json`, `database_manifest.json`, `storage_manifest.json`) protected by HMAC-SHA-256 signatures.
* **Where It is Stored:**
  * Strictly on the local host filesystem within `./backups/db/` and `./backups/storage/`.
* **What Restoration Has Actually Been Tested:**
  * Successful restoration and reconciliation verified exclusively against local, isolated disposable PostgreSQL databases and local MinIO buckets (tested in `tests/ops/backup_restore_and_migration_upgrade.test.ts` and `tests/ops/long_running_snapshot_consistency.test.ts`).

### 9.2 Outstanding Gaps (Not Implemented / Not Verified)
* **Zero Off-Site Replication:** No automated off-site synchronization, cloud vault replication, or cross-region mirroring is implemented or active. Host-level hardware failure or volume loss will destroy both live systems and local backup files simultaneously.
* **Absence of Continuous WAL Archiving (PITR):** PostgreSQL Write-Ahead Log (WAL) continuous archiving (e.g. via `archive_command`, `wal-g`, or `pgBackRest`) is not configured. Point-in-time recovery between snapshots is not currently possible.
* **Signing Key Escrow:** `BACKUP_MANIFEST_SIGNING_KEY` currently relies on local environment injection. Enterprise escrow in a Hardware Security Module (HSM) or dedicated key vault with dual-custody access is not provisioned.
* **Untested Cloud S3 Recovery:** Storage restoration has been validated only against MinIO; behavior under AWS S3 IAM bucket policies, KMS encryption, and Object Lock has not been independently verified.

### 9.3 Candidate Designs & Owner Decisions Required
The following architecture choices and trade-offs require explicit Product Owner justification and approval prior to production infrastructure provisioning:

| Decision Dimension | Candidate Design Option A (Standard) | Candidate Design Option B (High-Resilience) | Trade-Offs & Approval Context |
| :--- | :--- | :--- | :--- |
| **Backup Destination** | Single-region dedicated S3 backup bucket with restricted IAM roles. | Cross-region replicated S3 buckets across geographically isolated cloud regions. | Option B increases storage and inter-region data transfer costs; requires owner budget approval. |
| **Immutability Policy** | Standard S3 Versioning with bucket lifecycle transition to Glacier. | S3 Object Lock in Compliance Mode (WORM) with strict legal hold retention. | Compliance Mode prevents even root/admin deletion during retention; requires operational policy approval. |
| **Recovery Point Objective (RPO)** | **RPO $\le 24$ hours:** Coordinated snapshots taken once daily; low operational overhead, zero WAL archiving costs. | **RPO $\le 5$ minutes:** Daily snapshots combined with continuous WAL archiving to S3; requires dedicated WAL archiver process and monitoring. | Candidate RPO $< 5\text{ min}$ requires ongoing infrastructure maintenance and is not pre-approved. |
| **Recovery Time Objective (RTO)** | **RTO $\le 2$ hours:** Manual operator execution of restoration runbook scripts. | **RTO $\le 30$ minutes:** Automated orchestrator failover with pre-warmed standby database. | Requires timed disaster-recovery drill on real cloud infrastructure to certify. |
| **Signing Key Custody** | Stored in managed enterprise vault (e.g. AWS Secrets Manager / Vault) with single-officer access. | Multi-party split-key escrow or dedicated HSM with multi-signature authorization. | Higher security vs. operational complexity during emergency disaster recovery. |

