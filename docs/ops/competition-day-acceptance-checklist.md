# Commercium v2.0 — Competition-Day Acceptance Checklist

**Operational Status:** PRE-FLIGHT VERIFICATION MATRIX
**Deployment Target:** Production Collegiate Competition Cluster
**Security Standard:** Strict DAL Authorization, Row-Level Locks, SHA-256 Audit Trail

---

## 1. Timeline & Operational Milestones

```
T - 24 Hours        T - 2 Hours        T - 30 Minutes       T = 0 (Release)        T + Window          T + Post-Event
    |                   |                    |                     |                   |                      |
    v                   v                    v                     v                   v                      v
Infrastructure      Staffing &          Final Dry-Run &      Case Document       Submissions Close      Dual-Control
Pre-Flight Checks   Quorum Review       Cryptographic Seal   Live Release        & Grace Period Ends    Results Published
```

---

## 2. Phase 1: Infrastructure & Engine Pre-Flight (T - 24h to T - 2h)

- [ ] **Database Migration Chain Integrity:**
  - Execute `npx prisma migrate status` — all 10 migrations must report `applied`.
  - Execute `npx tsx scripts/verify-schema.ts` — verify model reflection and foreign keys.
  - Execute `npx tsx scripts/verify-migrations.ts` — all 15 triggers, 3 routines, and 13 PostgreSQL `CHECK` constraints verified.
- [ ] **Audit Chain Head Verification:**
  - Singleton `AuditChainHead` exists with `id = 1`.
  - Verify chain integrity via `/admin` ("Verify Integrity" button) or `AuditDAL.verifyAuditChainIntegrity()`.
  - Confirm unbroken sequence numbers and valid SHA-256 genesis anchor.
- [ ] **Object Storage & Multipart Connectivity:**
  - Verify MinIO/S3 `quarantine` and `accepted` buckets are accessible.
  - Test presigned PUT and presigned GET URL generation.
  - Confirm storage CORS policies allow participant browser uploads.
- [ ] **Edge Network & TLS Termination:**
  - Verify HTTPS certificate validity.
  - Verify DNS routing and CDN caching rules (ensure API routes `/api/*` and dynamic pages `/participant`, `/judge`, `/coordinator`, `/admin` bypass caching).

---

## 3. Phase 2: Role-Specific Operational Acceptance (T - 2h to T - 30m)

### 3.1. Administrator Acceptance
- [ ] Log in as Administrator via `/admin`.
- [ ] Confirm Overview & Operations dashboard displays correct count of registered Teams, Active Rooms, and Staff.
- [ ] Confirm Scoring Criteria for active rounds are defined and weights sum to expected total.
- [ ] Confirm Dual-Control Result Publication cards indicate STAGE 1 (Draft), STAGE 2 (Verification), and STAGE 3 (Publication) with distinct principal requirement (`publisher != verifier`).
- [ ] Verify test export of Certified Standings in `.xlsx` and `.pdf` formats.

### 3.2. Coordinator Acceptance
- [ ] Log in as Room Coordinator via `/coordinator`.
- [ ] Verify Room isolation: Coordinators can view and modify **only** their assigned rooms (enforced by `trg_coordinator_limit` and DAL).
- [ ] Confirm 2 designated coordinators per active room.
- [ ] Confirm round timetable: Scheduled Release UTC, Submission Deadline UTC, and Grace Period Seconds (default: 120s).
- [ ] Verify Case Document is uploaded with correct SHA-256 checksum, marked ready for scheduled release.
- [ ] Check Announcement dispatch desk: confirm room-wide and round-scoped broadcasting capability.

### 3.3. Blind Judge Desk Acceptance
- [ ] Log in as Judge persona via `/judge`.
- [ ] Confirm Double-Blind projection: Contender names, institutional affiliations, and raw IDs are obscured to anonymized codes (`TEAM-XXX`).
- [ ] Verify assigned queue displays only teams designated to the evaluator.
- [ ] Verify rubric criteria inputs: scores strictly bounded within `[0, maxMarks]`.
- [ ] Verify draft save (`💾 Save Draft`) and final locking modal (`🔒 Confirm & Lock Evaluation`).
- [ ] Confirm recusal mechanism: clicking "Conflict of Interest (Recuse)" records recusal and triggers quorum re-calculation.

### 3.4. Participant Portal Acceptance
- [ ] Test contender login via `/participant`.
- [ ] Confirm team identity badge, assigned chamber name, and institution.
- [ ] Verify case document remains hidden or locked prior to scheduled release time.
- [ ] Verify advisory notice regarding transparent browser activity monitoring (ensuring participant awareness that telemetry is non-punitive and strictly observational).
- [ ] Verify monotonic submission version history table is visible and ready for three-phase uploads.

---

## 4. Phase 3: Active Competition Operations (T = 0 to Cutoff)

- [ ] **T = 0 (Case Document Release):**
  - Verify case document transitions to `RELEASED` at scheduled UTC timestamp.
  - Verify participants can download the case PDF directly via presigned S3 download link.
- [ ] **Mid-Window Telemetry & Submission Monitoring:**
  - Coordinators monitor Live Submission Monitor in `/coordinator`.
  - Verify teams successfully acquire upload leases and promote files to `ACCEPTED`.
  - Coordinators review activity flags in "Activity & Incident Review" desk. Ensure determinations (`REVIEWED` / `DISMISSED`) are recorded with audit reasons.
- [ ] **Deadline & Grace Period Closure:**
  - At submission deadline, verify countdown timers reach 0.
  - At `deadline + gracePeriodSeconds`, confirm round automatically blocks standard submissions unless `allowLateSubmissions` is explicitly enabled.
  - Verify any late submission is tagged with `isLate = true` and tracked for penalty computation.

---

## 5. Phase 4: Judging, Quorum & Certified Publication (Post-Cutoff)

- [ ] **Judging Completion & Quorum Compliance:**
  - Coordinators track evaluation completion across all teams in the room.
  - Verify quorum is satisfied (`activeJudges >= requiredJudgeCount`).
  - If a judge recuses, ensure a replacement judge is assigned or quorum threshold is re-verified.
- [ ] **Cross-Judge Discrepancy Analytics Review:**
  - Admin inspects Score Discrepancies tab in `/admin`.
  - Review any highlighted scoring anomalies (spread > threshold).
  - Verify the advisory invariant: review signals provide insight to coordinators/admins but **never** mutate official scores or rankings.
- [ ] **Dual-Control Results Publication Protocol:**
  - **Step 1 (Generate Draft):** Admin Principal 1 initiates snapshot creation. Two-stage Banker's Rounding computes final rankings.
  - **Step 2 (Sign-off & Verify):** Admin Principal 1 signs the provisional standings.
  - **Step 3 (Publish to Official Leaderboard):** **Distinct** Admin Principal 2 reviews and officially publishes results (`publishedByUserId <> verifiedByUserId`).
- [ ] **Certified Reporting Generation:**
  - Generate official Certified Standings in `.xlsx` and `.pdf`.
  - Archive digital reports and verify cryptographic SHA-256 hash against `AuditChainHead`.

---

## 6. Emergency Contingencies & Pause Protocol

| Scenario | Severity | Protocol / Mitigation Procedure |
| :--- | :--- | :--- |
| **Network Outage / Submissions Stalled** | HIGH | Coordinator extends `deadlineUtc` by 15–30 minutes via Round Configuration. Coordinator broadcasts emergency announcement to room. |
| **Judge Sudden Absence / Quorum Failure** | HIGH | Admin uses "Judge Staffing & Credentials" to assign replacement judge, or reopens evaluation if misdirected. |
| **Suspected Data Tampering** | CRITICAL | Admin clicks "Verify Integrity" on Audit Trail. If chain check fails, halt publication immediately and consult database binary WAL logs. |
| **Infrastructure Node Failure** | CRITICAL | Invoke `docs/ops/backup-restore-runbook.md` to restore state to standby replica with zero cryptographic chain disruption. |
