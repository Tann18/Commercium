# Commercium Backend-to-UI Integration Contracts & API Specification

This document defines the authoritative API contracts, security perimeter invariants, authentication semantics, and workflow protocols for frontend engineers integrating with the **Commercium Integrated Event Management Platform** backend.

---

## 1. Security Perimeter & Authentication Model

### 1.1. Invariant: Server-Only Authorization (DAL)
* **Middleware Boundary:** Next.js Edge Middleware (`src/middleware.ts`) provides preliminary path routing and optimistic redirects. It is **NOT** the security boundary.
* **Sole Authorization Authority:** The Server-Only Data Access Layer (`src/server/dal/*`) and Route Handlers cryptographically verify the session identity for every operation.
* **Derived Identity:** The backend **never** accepts `teamId`, `judgeId`, `role`, or `roomId` from untrusted client payloads. The acting identity is resolved exclusively from the cryptographically hashed session token in the session cookie.

### 1.2. Session Cookies
Authentication is established via `POST /api/auth/login`. Upon successful validation, the server issues two `Set-Cookie` headers:
1. `session_token`:
   * **HttpOnly:** `true` (inaccessible to JavaScript)
   * **Secure:** `true` in production (`false` in development)
   * **SameSite:** `Lax`
   * **Path:** `/`
   * **TTL:** 24 hours
2. `user_role`:
   * **HttpOnly:** `false` (accessible to client for optimistic navigation and role-based UI switching)
   * **Values:** `PARTICIPANT` | `COORDINATOR` | `JUDGE` | `ADMIN`
   * **Path:** `/`

### 1.3. Standard Error Envelope
All API endpoints return JSON error responses conforming to:
```json
{
  "status": "ERROR_CODE",
  "message": "Human-readable descriptive error explanation."
}
```
HTTP Status Codes:
* `400 Bad Request`: Validation failure, missing required parameter, or bad format.
* `401 Unauthorized`: Missing, expired, or invalid session token.
* `403 Forbidden`: Authenticated identity lacks permission for the requested entity or room.
* `404 Not Found`: Target entity not found or inaccessible within caller's room scope.
* `409 Conflict`: Business invariant collision (e.g., modifying finalized evaluation without reopening, concurrent publication attempt).
* `423 Locked`: User account locked due to excessive failed login attempts (15-minute lock).
* `429 Too Many Requests`: Rate limit exceeded on IP or endpoint.
* `503 Service Unavailable`: System quiesced for backup snapshot or backend dependency down.

---

## 2. Authentication Endpoints

### 2.1. Login / Credential Verification
* **Endpoint:** `POST /api/auth/login`
* **Content-Type:** `application/json`
* **Request Body:**
  ```json
  {
    "username": "user@commercium.io",
    "password": "Password123!",
    "mfaCode": "123456" // Optional, required when status is MFA_REQUIRED
  }
  ```
* **Success Response (No MFA / MFA Verified):** `200 OK`
  ```json
  {
    "status": "AUTHENTICATED",
    "role": "ADMIN",
    "userId": "usr_c83f...",
    "fullName": "Chief Competition Administrator"
  }
  ```
* **MFA Prompt Response:** `200 OK`
  ```json
  {
    "status": "MFA_REQUIRED",
    "requiresMfa": true,
    "userId": "usr_c83f..."
  }
  ```
* **Account Locked Response:** `423 Locked`
  ```json
  {
    "status": "LOCKED",
    "lockoutExpiresAt": "2026-10-26T03:30:00.000Z",
    "message": "Account locked due to 5 consecutive failed attempts. Locked for 15 minutes."
  }
  ```

---

## 3. Participant Portal Endpoints

### 3.1. Participant Overview
* **Endpoint:** `GET /api/participant/overview`
* **Authorization:** Requires `PARTICIPANT` role.
* **Success Response:** `200 OK`
  ```json
  {
    "participant": {
      "id": "usr_123",
      "fullName": "Jane Doe",
      "email": "lead_team-a01@commercium.io"
    },
    "team": {
      "id": "team_abc",
      "name": "Team Alpha 01",
      "teamCode": "T-A01",
      "roomId": "room_xyz",
      "roomName": "Case Room 1",
      "members": [
        { "id": "m_1", "fullName": "Jane Doe", "email": "jane@example.com", "isLead": true }
      ]
    },
    "activeRound": {
      "id": "round_01",
      "roundNumber": 1,
      "title": "Preliminary Round",
      "status": "RELEASED",
      "scheduledReleaseUtc": "2026-10-26T00:00:00.000Z",
      "deadlineUtc": "2026-10-26T12:00:00.000Z",
      "gracePeriodSeconds": 300,
      "allowLateSubmissions": true,
      "maxFileSizeBytes": 52428800,
      "allowedMimeTypes": ["application/pdf", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
      "caseDocument": {
        "id": "case_999",
        "title": "Case Brief - Global Logistics",
        "fileName": "case_brief.pdf",
        "fileSizeBytes": "2048576"
      }
    }
  }
  ```

### 3.2. Participant Rounds
* **Endpoint:** `GET /api/participant/rounds`
* **Success Response:** `200 OK`
  ```json
  {
    "rounds": [
      {
        "id": "round_01",
        "roundNumber": 1,
        "title": "Preliminary Round",
        "status": "RELEASED",
        "isQualified": true,
        "submissionStatus": "ACCEPTED",
        "deadlineUtc": "2026-10-26T12:00:00.000Z"
      }
    ]
  }
  ```

### 3.3. Participant Announcements
* **Endpoint:** `GET /api/participant/announcements`
* **Success Response:** `200 OK`
  ```json
  {
    "announcements": [
      {
        "id": "ann_01",
        "title": "Clarification: Section 3 Assumptions",
        "body": "All financial models should assume standard inflation of 2.5%.",
        "scopeType": "ROOM",
        "roomName": "Case Room 1",
        "publishedAtUtc": "2026-10-26T01:30:00.000Z",
        "authorName": "Elena Rostova (Lead Coordinator)"
      }
    ]
  }
  ```

### 3.4. Browser-Activity Telemetry
* **Endpoint:** `POST /api/participant/telemetry`
* **Invariant:** Strictly privacy-conscious and non-punitive. Events are advisory for coordinators and **never** alter scores or qualification.
* **Request Body:**
  ```json
  {
    "roundId": "round_01",
    "eventType": "VISIBILITY_HIDDEN", // 'VISIBILITY_HIDDEN' | 'VISIBILITY_VISIBLE' | 'WINDOW_BLUR' | 'WINDOW_FOCUS'
    "durationMs": 4250,
    "clientNonce": "nonce_9a8b7c6d",
    "clientTimestamp": "2026-10-26T02:00:00.000Z"
  }
  ```
* **Success Response:** `200 OK`
  ```json
  {
    "success": true,
    "flagId": "act_888",
    "eventType": "VISIBILITY_HIDDEN"
  }
  ```

---

## 4. Three-Phase Upload Protocol

The platform strictly prohibits streaming large binaries through the Node.js server. The UI must execute the following 3-phase upload protocol:

```
+------------+                  +------------------+                  +---------------+
| UI Client  |                  | Next.js Backend  |                  | MinIO / S3    |
+------------+                  +------------------+                  +---------------+
      |                                  |                                    |
      | 1. POST /api/submissions/reserve |                                    |
      |--------------------------------->|                                    |
      |                                  | (Validates round, deadline, MIME,  |
      |                                  |  allocates upload lease)           |
      |    Returns presigned S3 PUT URL  |                                    |
      |<---------------------------------|                                    |
      |                                                                       |
      | 2. Out-of-band PUT file binary to presigned uploadUrl                 |
      |---------------------------------------------------------------------->|
      |    HTTP 200 OK                                                        |
      |<----------------------------------------------------------------------|
      |                                                                       |
      | 3. POST /api/submissions/finalize                                     |
      |--------------------------------->|                                    |
      |                                  | (Verifies SHA-256 & magic bytes,   |
      |                                  |  promotes from quarantine to       |
      |                                  |  accepted bucket, commits PL/pgSQL)|
      |    Returns version & status      |                                    |
      |<---------------------------------|                                    |
```

### Phase 1: Reserve Upload Lease
* **Endpoint:** `POST /api/submissions/reserve`
* **Request Body:**
  ```json
  {
    "roundId": "round_01",
    "fileName": "presentation_final.pdf",
    "expectedMimeType": "application/pdf",
    "fileSizeBytes": 12450000
  }
  ```
* **Success Response:** `200 OK`
  ```json
  {
    "attemptId": "att_4444-5555",
    "uploadUrl": "https://s3.domain/quarantine/round_01/team_abc/att_4444.bin?X-Amz-Signature=...",
    "quarantineKey": "quarantine/round_01/team_abc/att_4444.bin",
    "expiresAtUtc": "2026-10-26T02:15:00.000Z",
    "maxBytes": "52428800"
  }
  ```

### Phase 2: Client Binary PUT (Out-of-Band)
* **Target:** `uploadUrl` returned from Phase 1
* **Method:** `PUT`
* **Headers:**
  * `Content-Type`: Matching `expectedMimeType`
* **Body:** Binary file payload directly to storage.

### Phase 3: Finalize & Promote Upload
* **Endpoint:** `POST /api/submissions/finalize`
* **Request Body:**
  ```json
  {
    "attemptId": "att_4444-5555",
    "fileName": "presentation_final.pdf",
    "mimeType": "application/pdf",
    "expectedChecksumSha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" // Optional
  }
  ```
* **Success Response:** `200 OK`
  ```json
  {
    "status": "COMMITTED",
    "versionId": "ver_01",
    "versionNumber": 1,
    "timelinessStatus": "ACCEPTED", // 'ACCEPTED' | 'LATE'
    "receiptTimestampUtc": "2026-10-26T02:05:00.000Z"
  }
  ```

---

## 5. Coordinator Operations Endpoints

### 5.1. Coordinator Room Submissions Tracker
* **Endpoint:** `GET /api/coordinator/submissions?roundId=round_01&page=1&limit=25`
* **Authorization:** `COORDINATOR` assigned to room or `ADMIN`.
* **Success Response:** `200 OK`
  ```json
  {
    "roundId": "round_01",
    "roundTitle": "Preliminary Round",
    "metrics": {
      "totalTeams": 20,
      "acceptedCount": 16,
      "lateCount": 2,
      "pendingCount": 1,
      "missingCount": 1
    },
    "pagination": { "total": 20, "page": 1, "limit": 25, "totalPages": 1 },
    "items": [
      {
        "teamId": "team_abc",
        "teamCode": "T-A01",
        "teamName": "Team Alpha 01",
        "hasSubmission": true,
        "submissionId": "sub_1",
        "currentVersionId": "ver_01",
        "versionNumber": 1,
        "status": "ACCEPTED",
        "timelinessStatus": "ACCEPTED",
        "receiptTimeUtc": "2026-10-26T02:05:00.000Z",
        "delayMinutes": 0,
        "fileSizeBytes": "12450000",
        "fileName": "presentation_final.pdf",
        "downloadAvailable": true
      }
    ]
  }
  ```

### 5.2. Publish Coordinator Announcement
* **Endpoint:** `POST /api/coordinator/announcements`
* **Request Body:**
  ```json
  {
    "roomId": "room_xyz",
    "title": "Audio Setup Inspection in 10 Minutes",
    "body": "All team leads please verify that your microphone inputs are calibrated."
  }
  ```
* **Success Response:** `201 Created`

---

## 6. Judge Desk Endpoints

### 6.1. Judge Assigned Teams & Evaluation Sheet
* **Endpoint:** `GET /api/evaluations/[teamId]?roundId=round_01`
* **Authorization:** `JUDGE` assigned to this team and round.
* **Success Response:** `200 OK`
  ```json
  {
    "evaluationId": "eval_777",
    "status": "DRAFT", // 'DRAFT' | 'SUBMITTED' | 'FINALIZED' | 'REOPENED'
    "isRecused": false,
    "team": { "id": "team_abc", "name": "Team Alpha 01", "code": "T-A01" },
    "submission": {
      "versionId": "ver_01",
      "fileName": "presentation_final.pdf",
      "downloadUrl": "https://s3.domain/accepted/..."
    },
    "criteria": [
      { "id": "c1", "name": "Technical Depth", "maxMarks": 40, "weight": 1.0, "currentScore": 36 },
      { "id": "c2", "name": "Presentation Delivery", "maxMarks": 30, "weight": 1.0, "currentScore": 27 },
      { "id": "c3", "name": "Q&A Defensibility", "maxMarks": 30, "weight": 1.0, "currentScore": 25 }
    ]
  }
  ```

### 6.2. Submit / Finalize Evaluation
* **Endpoint:** `POST /api/evaluations/[teamId]`
* **Request Body:**
  ```json
  {
    "evaluationId": "eval_777",
    "isDraft": false, // false to finalize, true to save in-progress draft
    "scores": [
      { "criterionId": "c1", "scoreAwarded": 36 },
      { "criterionId": "c2", "scoreAwarded": 27 },
      { "criterionId": "c3", "scoreAwarded": 25 }
    ],
    "feedback": "Outstanding quantitative model and well-defended assumptions."
  }
  ```
* **Success Response:** `200 OK`

### 6.3. Judge Recusal (Conflict of Interest)
* **Endpoint:** `POST /api/scoring/recusal`
* **Request Body:**
  ```json
  {
    "judgeAssignmentId": "ja_111",
    "teamId": "team_abc",
    "reason": "Former academic advisor of team member"
  }
  ```
* **Success Response:** `200 OK`

---

## 7. Admin Operations, Discrepancy & Publication Endpoints

### 7.1. Administrative Evaluation Reopening
* **Endpoint:** `POST /api/admin/evaluations/[evaluationId]/reopen`
* **Authorization:** `ADMIN` role only.
* **Request Body:**
  ```json
  {
    "reason": "Judge transcribed rubric criterion 2 improperly; resubmission requested."
  }
  ```
* **Success Response:** `200 OK`
  ```json
  {
    "evaluationId": "eval_777",
    "status": "REOPENED",
    "reopenedAtUtc": "2026-10-26T03:00:00.000Z",
    "reopenedBy": "Chief Competition Administrator"
  }
  ```
* **Invariant:** Reopening an evaluation invalidates any previously certified publication for that round, requiring revision and republication.

### 7.2. Dual-Control Result Publication
* **Endpoint:** `POST /api/results/publish`
* **Authorization:** `ADMIN` role only.
* **Invariant:** Final publication requires `publishedByUserId <> verifiedByUserId` (Dual Control).
* **Request Body:**
  ```json
  {
    "roundId": "round_01",
    "action": "DRAFT" // 'DRAFT' | 'VERIFY' | 'PUBLISH'
  }
  ```

### 7.3. Certified Excel & PDF Reports
* **Endpoints:**
  * `GET /api/admin/export/results?roundId=round_01&format=excel`
  * `GET /api/admin/export/results?roundId=round_01&format=pdf`
  * `GET /api/admin/export/audit-logs`
* **Response:** Binary stream with `Content-Disposition: attachment; filename="commercium_results_round1.xlsx"`

---

## 8. Runtime Environment Variables (Non-Secret Template)

The frontend build and development proxy rely on the following backend environment configuration:

| Variable | Type | Description |
| :--- | :--- | :--- |
| `DATABASE_URL` | PostgreSQL URI | Primary PostgreSQL connection string |
| `SESSION_SECRET` | String (32+ chars) | Cryptographic secret for signing session hashes |
| `MFA_ENCRYPTION_KEY` | Hex String (64 chars)| AES-256 key for TOTP secret encryption at rest |
| `S3_ENDPOINT` | HTTP URL | S3 or MinIO server endpoint (e.g. `http://localhost:9000`) |
| `S3_ACCESS_KEY_ID` | String | S3 storage access key identifier |
| `S3_SECRET_ACCESS_KEY`| String | S3 storage secret access key |
| `S3_QUARANTINE_BUCKET`| String | Bucket name for unverified Phase 2 uploads |
| `S3_ACCEPTED_BUCKET` | String | Bucket name for verified promoted submissions |
| `TRUST_PROXY` | Boolean | Enables reverse-proxy IP extraction from `x-forwarded-for` |
| `PORT` | Number | Port on which the Next.js server listens (default: `3000`) |
