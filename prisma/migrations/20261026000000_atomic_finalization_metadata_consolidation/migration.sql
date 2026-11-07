-- ============================================================================
-- Migration: 20261026000000_atomic_finalization_metadata_consolidation
-- Optimizes finalize_submission_attempt stored procedure by consolidating
-- verified storage metadata persistence directly into the single atomic procedure.
--
-- RATIONALE & SAFETY:
-- 1. Previously, UploadStateMachine executed an intermediate UPDATE on UploadAttempt
--    from Node.js to store quarantineSourceVersionId, verifiedChecksumSha256,
--    verifiedSizeBytes, and storageReceiptTimestampUtc prior to invoking
--    finalize_submission_attempt.
-- 2. That intermediate UPDATE acquired an exclusive row lock, committed, and then
--    finalize_submission_attempt acquired FOR UPDATE on the same row again.
-- 3. This doubled database connection checkouts, round-trips, and row locks under load.
-- 4. By accepting optional verified metadata parameters directly into
--    finalize_submission_attempt, all state transitions and metadata updates on
--    UploadAttempt occur in a single atomic SQL transaction.
-- 5. Backward compatibility is strictly preserved via DEFAULT NULL arguments.
-- ============================================================================

DROP FUNCTION IF EXISTS finalize_submission_attempt(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT);

CREATE OR REPLACE FUNCTION finalize_submission_attempt(
  p_attempt_id TEXT,
  p_lease_token TEXT,
  p_submission_id TEXT,
  p_destination_key TEXT,
  p_accepted_version_id TEXT,
  p_file_name TEXT,
  p_mime_type TEXT,
  p_source_version_id TEXT DEFAULT NULL,
  p_verified_sha256 TEXT DEFAULT NULL,
  p_verified_size BIGINT DEFAULT NULL,
  p_receipt_time TIMESTAMPTZ DEFAULT NULL
)
RETURNS TABLE (
  o_version_id TEXT,
  o_version_number INT,
  o_version_status "SubmissionVersionStatus",
  o_is_current BOOLEAN
)
LANGUAGE plpgsql AS $$
DECLARE
  v_round_id TEXT;
  v_round_status "RoundStatus";
  v_deadline TIMESTAMPTZ;
  v_grace_seconds INT;
  v_allow_late BOOLEAN;
  v_attempt_status "UploadAttemptStatus";
  v_attempt_lease TEXT;
  v_lease_expires TIMESTAMPTZ;
  v_source_version_id TEXT;
  v_verified_sha256 TEXT;
  v_verified_size BIGINT;
  v_receipt_time TIMESTAMPTZ;
  v_current_version_id TEXT;
  v_current_submitted TIMESTAMPTZ;
  v_current_attempt_id TEXT;
  v_next_vnum INT;
  v_candidate_status "SubmissionVersionStatus";
  v_final_status "SubmissionVersionStatus";
  v_new_version_id TEXT := gen_random_uuid()::TEXT;
  v_is_current BOOLEAN := false;
  v_is_newer BOOLEAN := false;
BEGIN
  -- 1. Lock parent Round row with FOR SHARE OF r to allow concurrent submissions in the same round
  SELECT r.id, r.status, r."deadlineUtc", r."gracePeriodSeconds", r."allowLateSubmissions"
  INTO v_round_id, v_round_status, v_deadline, v_grace_seconds, v_allow_late
  FROM "Round" r
  JOIN "TeamSubmission" ts ON ts."roundId" = r.id
  WHERE ts.id = p_submission_id
  FOR SHARE OF r;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Round not found for submission %', p_submission_id;
  END IF;

  -- Assert round state permits finalization (cannot finalize once round is in EVALUATION, FINALIZED, or ARCHIVED)
  IF v_round_status IN ('EVALUATION', 'FINALIZED', 'ARCHIVED') THEN
    RAISE EXCEPTION 'Submissions cannot be finalized in round state % (evaluations commenced or round concluded)', v_round_status;
  END IF;

  -- 2. Lock parent TeamSubmission row (Global Lock Step 2)
  SELECT "currentVersionId"
  INTO v_current_version_id
  FROM "TeamSubmission"
  WHERE id = p_submission_id
  FOR UPDATE;

  -- 3. Lock UploadAttempt row (Global Lock Step 3)
  SELECT status, "leaseToken", "leaseExpiresAtUtc", "quarantineSourceVersionId",
         "verifiedChecksumSha256", "verifiedSizeBytes", "storageReceiptTimestampUtc"
  INTO v_attempt_status, v_attempt_lease, v_lease_expires, v_source_version_id,
       v_verified_sha256, v_verified_size, v_receipt_time
  FROM "UploadAttempt"
  WHERE id = p_attempt_id AND "submissionId" = p_submission_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'UploadAttempt % does not exist or does not belong to submission %', p_attempt_id, p_submission_id;
  END IF;

  -- 4. Strictly validate active lease against clock_timestamp()
  IF v_attempt_lease IS NULL OR v_attempt_lease <> p_lease_token OR v_lease_expires <= clock_timestamp() OR v_attempt_status <> 'VERIFYING' THEN
    RAISE EXCEPTION 'Verification lease lost, expired, or state modified before atomic commit';
  END IF;

  -- If caller passed verified metadata directly, override and consolidate
  IF p_source_version_id IS NOT NULL THEN
    v_source_version_id := p_source_version_id;
    v_verified_sha256 := p_verified_sha256;
    v_verified_size := p_verified_size;
    v_receipt_time := p_receipt_time;
  END IF;

  -- 5. Validate stored verification evidence is complete
  IF v_source_version_id IS NULL OR v_verified_sha256 IS NULL OR v_verified_size IS NULL OR v_receipt_time IS NULL THEN
    RAISE EXCEPTION 'Missing stored verification evidence on attempt %', p_attempt_id;
  END IF;

  -- 6. Derive timeliness candidate status directly from authoritative round policy and receipt timestamp
  IF v_receipt_time <= (v_deadline + (v_grace_seconds || ' seconds')::INTERVAL) THEN
    v_candidate_status := 'ACCEPTED'::"SubmissionVersionStatus";
  ELSIF v_allow_late THEN
    v_candidate_status := 'LATE'::"SubmissionVersionStatus";
  ELSE
    RAISE EXCEPTION 'Upload receipt time % exceeds deadline cutoff and late submissions are disallowed', v_receipt_time;
  END IF;

  -- 7. Monotonically allocate next version number
  SELECT COALESCE(MAX("versionNumber"), 0) + 1
  INTO v_next_vnum
  FROM "SubmissionVersion"
  WHERE "submissionId" = p_submission_id;

  -- 8. Deterministic Version Ordering & Stable UUID Tie-Breaker
  IF v_current_version_id IS NULL THEN
    v_is_current := true;
    v_final_status := v_candidate_status;
  ELSE
    SELECT sv."submittedAtUtc", ua.id
    INTO v_current_submitted, v_current_attempt_id
    FROM "SubmissionVersion" sv
    JOIN "UploadAttempt" ua ON ua.id = sv."uploadAttemptId"
    WHERE sv.id = v_current_version_id;

    v_is_newer := (v_receipt_time > v_current_submitted) OR
                  (v_receipt_time = v_current_submitted AND p_attempt_id > v_current_attempt_id);

    IF v_is_newer THEN
      v_is_current := true;
      v_final_status := v_candidate_status;

      UPDATE "SubmissionVersion"
      SET status = 'SUPERSEDED'
      WHERE id = v_current_version_id;
    ELSE
      v_is_current := false;
      v_final_status := 'SUPERSEDED';
    END IF;
  END IF;

  -- 9. Insert immutable SubmissionVersion
  INSERT INTO "SubmissionVersion" (
    id, "submissionId", "uploadAttemptId", "versionNumber", "acceptedObjectKey",
    "acceptedVersionId", "fileName", "fileSizeBytes", "mimeType", "checksumSha256",
    status, "timelinessStatus", "submittedAtUtc"
  ) VALUES (
    v_new_version_id, p_submission_id, p_attempt_id, v_next_vnum, p_destination_key,
    p_accepted_version_id, p_file_name, v_verified_size, p_mime_type, v_verified_sha256,
    v_final_status, v_candidate_status, v_receipt_time
  );

  -- 10. Update currentVersionId if won election
  IF v_is_current THEN
    UPDATE "TeamSubmission"
    SET "currentVersionId" = v_new_version_id, "updatedAtUtc" = CURRENT_TIMESTAMP
    WHERE id = p_submission_id;
  END IF;

  -- 11. Finalize attempt with atomic metadata update
  UPDATE "UploadAttempt"
  SET status = 'FINALIZED',
      "acceptedDestinationVersionId" = p_accepted_version_id,
      "quarantineSourceVersionId" = v_source_version_id,
      "verifiedChecksumSha256" = v_verified_sha256,
      "verifiedSizeBytes" = v_verified_size,
      "storageReceiptTimestampUtc" = v_receipt_time,
      "leaseToken" = NULL,
      "leaseExpiresAtUtc" = NULL,
      "verifiedAtUtc" = CURRENT_TIMESTAMP
  WHERE id = p_attempt_id;

  RETURN QUERY SELECT v_new_version_id, v_next_vnum, v_final_status, v_is_current;
END;
$$;
