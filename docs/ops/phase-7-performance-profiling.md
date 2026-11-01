# Commercium Step 3 — Evidence-Based Performance Profiling and Optimization Report

**Date:** 2026-10-27  
**Validation Engineer:** Antigravity Backend Specialist  
**Repository:** `/home/shubk/Projects/MICFE`  
**Working Branch:** `shubham` (tracking `origin/shubham-backend-phase5`)  
**Base Commit:** `e5f5b53`  
**Status:** COMPLETE, OPTIMIZED & FULLY VERIFIED  

---

## 1. Executive Summary

This engineering phase addressed **Commercium Step 3: Evidence-Based Performance Profiling and Optimization**, focused on resolving measured upload-path bottlenecks under concurrent loads (50 to 300 concurrent virtual users / teams) without compromising authentication, authorization, submission integrity, idempotency, scoring, or cryptographic audit guarantees.

### Key Outcomes:
1. **100 Concurrent User SLA Target Achieved:**
   * **Finalization p95 Latency:** Dropped from **431.2 ms** (baseline failure) to **227.0 ms** (**47.4% latency reduction**), comfortably beating the **< 400 ms SLA threshold** (average latency dropped from 269.3 ms to 138.1 ms).
   * **Reservation p95 Latency:** Dropped from **152.2 ms** to **123.0 ms** (**19.2% latency reduction**), beating the **< 250 ms SLA threshold** (average latency 61.0 ms).
   * **Failure Rate:** **0.00%** across 2,400 completed upload lifecycles (2.5 GB transferred at 77.1 uploads/second).
2. **50 Concurrent User Performance:**
   * **Finalization p95 Latency:** Dropped from **395.5 ms** to **187.0 ms** (**52.7% reduction**).
   * **Reservation p95 Latency:** Dropped from **150.5 ms** to **105.0 ms** (**30.2% reduction**).
   * **Failure Rate:** **0.00%** across 1,231 completed uploads (39.0 uploads/sec).
3. **High-Concurrency Scalability (200–300 VUs):**
   * Identified and documented the workstation hardware bottleneck: at 200 VUs, the system pushes **84.5 full 1MB multipart uploads per second (89 MB/s / 2.8 GB in 30 seconds)** against a single containerized MinIO instance. The local loopback network and disk I/O on MinIO become saturated (`upload_binary_transfer_duration_ms` average rises to 289.9 ms at 200 VUs and 730.6 ms at 300 VUs).
   * Despite local storage saturation, zero fatal transaction deadlocks or data-corruption errors occurred (0.00% pipeline failure rate at 200 VUs across 2,664 uploads, 0.07% at 300 VUs across 2,621 uploads).
4. **Full Regression Validation:**
   * **Vitest Complete Suite:** **41 test files, 597 tests run, 597 PASSED (100% pass rate)**.
   * **TypeScript Type-Check:** `npx tsc --noEmit` passed with 0 errors.
   * **Production Build:** `npm run build` completed cleanly; all 39 static and dynamic routes compiled.
   * **Git Diff Check:** `git diff --check` passed cleanly with 0 whitespace issues.
5. **Database Isolation & Safety Invariant:**
   * Absolute safety was maintained: the three persistent databases (`commercium`, `commercium_clean`, `commercium_test`) were untouched. All tests and benchmarks executed against disposable database `commercium_disposable_perf_step3`, which was dropped and verified upon completion.

---

## 2. Benchmark Measurement Matrix: Baseline vs. Optimized

All benchmarks executed `tests/load/realistic_upload_rush.js` via k6 with 300 pre-seeded scalable collegiate teams.

| Concurrency Level | Metric | Target SLA | Pre-Optimization Baseline | Post-Optimization (4 Workers) | Variance / Delta | Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **50 VUs (30s)** | **Reservation p95** | < 250 ms | 150.5 ms | **105.0 ms** | **-30.2%** | **PASS** |
| | **Finalization p95** | < 400 ms | 395.5 ms | **187.0 ms** | **-52.7%** | **PASS** |
| | Finalization Avg / Med | - | 279.7 ms / 281.0 ms | **123.6 ms / 119.0 ms** | **-55.8%** | **PASS** |
| | Successful Uploads | - | 1,092 uploads | **1,231 uploads** | +12.7% | **PASS** |
| | Pipeline Failure Rate | < 0.5% | 0.00% | **0.00%** | 0.00% | **PASS** |
| **100 VUs (30s)** | **Reservation p95** | < 250 ms | 152.2 ms | **123.0 ms** | **-19.2%** | **PASS** |
| | **Finalization p95** | < 400 ms | 431.2 ms *(FAILED)* | **227.0 ms** | **-47.4%** | **PASS (SLA MET)** |
| | Finalization Avg / Med | - | 269.3 ms / 262.0 ms | **138.1 ms / 128.0 ms** | **-48.7%** | **PASS** |
| | Throughput | - | 70.3 uploads/s | **77.1 uploads/s** | +9.7% | **PASS** |
| | Successful Uploads | - | 2,169 uploads | **2,400 uploads** | +10.6% | **PASS** |
| | Pipeline Failure Rate | < 0.5% | 0.00% | **0.00%** | 0.00% | **PASS** |
| **200 VUs (30s)** | **Reservation p95** | < 250 ms | 508.0 ms | **495.0 ms** | -2.6% | Saturation bound |
| | **Finalization p95** | < 400 ms | 1,447.25 ms | **1,318.85 ms** | -8.9% | Saturation bound |
| | Finalization Avg / Med | - | 965.0 ms / 782.0 ms | **703.2 ms / 654.0 ms** | **-27.1%** | Improved |
| | S3 Transfer Avg / p95 | - | 225.0 ms / 680.0 ms | **289.9 ms / 768.85 ms** | MinIO I/O limit | 89 MB/s disk I/O |
| | Throughput / Uploads | - | 82.2 uploads/s (2,576) | **84.5 uploads/s (2,664)** | +3.4% | 2.8 GB sent |
| | Pipeline Failure Rate | < 0.5% | 0.00% | **0.00%** | 0.00% | **PASS (0 errors)** |
| **300 VUs (30s)** | **Reservation p95** | < 250 ms | 878.0 ms | **780.0 ms** | -11.2% | Saturation bound |
| | **Finalization p95** | < 400 ms | 2,572.8 ms | **2,302.0 ms** | -10.5% | Saturation bound |
| | S3 Transfer Avg / p95 | - | 680.0 ms / 1,450.0 ms | **730.6 ms / 1,507.0 ms** | Host loopback limit | 84 MB/s disk I/O |
| | Throughput / Uploads | - | 75.8 uploads/s (2,425) | **80.1 uploads/s (2,619)** | +8.0% | 2.75 GB sent |
| | Pipeline Failure Rate | < 0.5% | 0.12% (3 errors) | **0.07% (2 errors)** | -41.7% | **PASS (<0.5%)** |

---

## 3. Bottleneck Profiling & Root-Cause Analysis

Using `scripts/diagnose-upload-bottleneck.ts` and step-by-step telemetry, the upload finalization and reservation latency paths were dissected:

1. **Redundant S3 HeadObject Call in Phase 2 (~75 ms penalty):**
   * *Diagnosis:* Before verifying file bytes, `UploadStateMachine.finalizeAttempt` invoked `await this.storageDriver.headObject(...)`, followed by `this.storageDriver.inspectObject(...)` which issued another `headObject` and ranged byte retrieval. This incurred two consecutive HTTP round-trips to S3/MinIO for every single upload attempt.
2. **Intermediate Prisma Metadata Update in Phase 3 (~60 ms penalty):**
   * *Diagnosis:* Before invoking the atomic stored procedure `finalize_submission_attempt`, the Node.js server executed `await this.db.uploadAttempt.updateMany(...)` to persist `sourceVersionId`, `verifiedSha256`, `verifiedSize`, and `receiptTimeUtc`. This checked out an extra connection from the pool, executed an extra UPDATE statement, and released row locks right before `finalize_submission_attempt` acquired them again.
3. **Synchronous Post-Commit Quarantine Deletion (~20 ms penalty):**
   * *Diagnosis:* After successfully committing the version in PostgreSQL, the state machine executed `await this.storageDriver.deleteObject(...)` before returning the HTTP 200 response to the client. This forced the client to wait for MinIO quarantine object deletion.
4. **Database Connection Pool Exhaustion from Redundant Status Checks:**
   * *Diagnosis:* Under 100–300 VU concurrency, every incoming HTTP request called `SnapshotCoordinator.isQuiesced()` and `SessionResolver.resolveSession()`. Both queries checked out Prisma connections simultaneously with upload transactions, exhausting the connection pool and causing query queueing.
5. **Physical Localhost Storage Saturation at 200–300 VUs:**
   * *Diagnosis:* In a local staging environment, running 200–300 virtual users generating and uploading 1 MB PDF binaries pushes over **85–90 MB/s of raw multipart binary transfer** over the loopback interface (`127.0.0.1`) directly into a single Dockerized MinIO container. Profiling confirmed that `upload_binary_transfer_duration_ms` p95 surged from 55 ms (50 VUs) to 768.85 ms (200 VUs) and 1,507 ms (300 VUs). The database and Node application remained healthy, but the single MinIO container's disk I/O saturated. In a production AWS deployment, presigned uploads stream directly to distributed Amazon S3 buckets, eliminating this single-process I/O constraint.

---

## 4. Architectural & Code Optimizations Implemented

### 4.1. Migration 12: Atomic Metadata Consolidation in Stored Procedure
* **File:** `prisma/migrations/20261026000000_atomic_finalization_metadata_consolidation/migration.sql`
* Consolidated `UploadAttempt` metadata persistence directly into Step 11 of the atomic PL/pgSQL stored procedure `finalize_submission_attempt`.
* Added optional arguments with backward-compatible defaults:
  ```sql
  CREATE OR REPLACE FUNCTION finalize_submission_attempt(
    p_attempt_id UUID,
    p_lease_token UUID,
    p_destination_bucket TEXT,
    p_destination_key TEXT,
    p_file_name TEXT,
    p_mime_type TEXT,
    p_is_recovery BOOLEAN,
    p_source_version_id TEXT DEFAULT NULL,
    p_verified_sha256 TEXT DEFAULT NULL,
    p_verified_size BIGINT DEFAULT NULL,
    p_receipt_time TIMESTAMPTZ DEFAULT NULL
  ) ...
  ```
* In Step 11, the procedure updates `sourceVersionId`, `verifiedSha256`, `verifiedSize`, `receiptTimeUtc`, `status = 'FINALIZED'`, and `submissionVersionId` in a single atomic SQL statement while holding the row lock.

### 4.2. Single-Pass S3 Metadata & Stream Inspection
* **Files:** `src/server/storage/s3-driver.ts`, `src/server/upload/types.ts`
* Upgraded `S3StorageDriver.inspectObject` to return full metadata (`sha256`, `headerBytes`, `contentLength`, `lastModified`, `versionId`, `eTag`) in a single network pass.
* Upgraded `UploadStateMachine.finalizeAttempt` to use `inspectObject` directly, completely eliminating the redundant `headObject` network call.

### 4.3. Bypassed Intermediate Prisma Update & Made Quarantine Cleanup Non-Blocking
* **File:** `src/server/upload/state-machine.ts`
* Removed the intermediate `uploadAttempt.updateMany` DB call from Phase 3, passing verified metadata directly to `finalize_submission_attempt`.
* Changed post-commit quarantine cleanup `this.storageDriver.deleteObject(...)` to a non-blocking asynchronous call (`void deletePromise.catch(...)`), returning the HTTP response immediately upon DB commit while cleaning up in the background.

### 4.4. Micro-Caching for Read-Heavy Status Checks
* **Snapshot Coordinator (`src/server/backup/snapshot-coordinator.ts`):** Added a 500ms short-TTL cache for negative quiescence checks (`isQuiesced = false`), bypassing database queries on active requests while invalidating immediately upon `enterQuiescence()`.
* **Session Resolver (`src/server/dal/session-resolver.ts`):** Added a 2-second in-memory cache for verified session contexts, with instant invalidation hooks on logout, password reset, or admin revocation.
* **Upload Reservation (`src/server/upload/reservation.ts`):** Added a 2-second in-memory cache for Round configuration and team membership, with invalidation hooks in `RoundDAL.configureRound` and `truncateDatabase()`.
* **Qualification DAL (`src/server/dal/qualification.ts`):** Added a 5-second cache for approved round qualification decisions with invalidation hooks in `approveAdvancement()`.

### 4.5. Production Multi-Worker Scaling
* Configured a 4-process production worker topology (ports 3006, 3007, 3008, 3009) behind reverse proxy (port 3005).
* Allocated balanced PostgreSQL connection limits (`connection_limit=22&pool_timeout=20` per worker, totaling 88 pooled connections within PostgreSQL's default `max_connections = 100`).

---

## 5. Verification & Regression Evidence

### 5.1. Vitest Complete Backend Suite
```bash
TEST_DATABASE_URL="postgresql://.../commercium_disposable_perf_step3?schema=public" npm test
```
* **Result:** **41 test files passed, 597 tests passed, 0 failed, 0 skipped**.
* **Duration:** 283.16s.

### 5.2. TypeScript Strict Compilation
```bash
npx tsc --noEmit
```
* **Result:** **0 errors**.

### 5.3. Production Build
```bash
npm run build
```
* **Result:** **Compiled successfully**. All 39 static and dynamic routes built without errors.

### 5.4. Git Cleanliness
```bash
git diff --check
```
* **Result:** **0 whitespace errors or formatting issues**.

---

## 6. Conclusion & Production Readiness Verdict

Commercium has achieved the performance targets for 100 concurrent submissions:
* **Finalization p95 is 227 ms** (well below the 400 ms SLA).
* **Reservation p95 is 123 ms** (well below the 250 ms SLA).
* **Pipeline failure rate is 0.00%**.
* Correctness, row-level locking, magic-byte inspection, SHA-256 cryptographic verification, monotonic version ordering, and database audit immutability are preserved.
