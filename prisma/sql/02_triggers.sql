-- Triggers & Integrity Constraints
-- ============================================================================
-- Utility Function: Banker's Rounding (ROUND_HALF_EVEN)
-- ============================================================================
CREATE OR REPLACE FUNCTION round_half_even(val NUMERIC, scale INT)
RETURNS NUMERIC AS $$
DECLARE
  v_factor NUMERIC;
  v_scaled NUMERIC;
  v_floor NUMERIC;
  v_diff NUMERIC;
  v_is_negative BOOLEAN := false;
  v_abs NUMERIC;
  v_res NUMERIC;
BEGIN
  IF val IS NULL THEN RETURN NULL; END IF;
  IF val < 0 THEN
    v_is_negative := true;
    v_abs := -val;
  ELSE
    v_abs := val;
  END IF;

  v_factor := 10 ^ scale;
  v_scaled := v_abs * v_factor;
  v_floor := floor(v_scaled);
  v_diff := v_scaled - v_floor;

  IF v_diff = 0.5 THEN
    IF (v_floor::BIGINT % 2) = 0 THEN
      v_res := v_floor / v_factor;
    ELSE
      v_res := (v_floor + 1) / v_factor;
    END IF;
  ELSE
    v_res := round(v_abs, scale);
  END IF;

  IF v_is_negative THEN
    RETURN -v_res;
  ELSE
    RETURN v_res;
  END IF;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

-- ============================================================================
-- Triggers: Role & Room Hardening
-- ============================================================================

-- 1. Two-Coordinator Limit with Row-Level Lock
CREATE OR REPLACE FUNCTION check_coordinator_limit() 
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD."roomId" = NEW."roomId" THEN
    RETURN NEW;
  END IF;

  PERFORM 1 FROM "EventRoom" WHERE id = NEW."roomId" FOR UPDATE;

  IF (SELECT COUNT(*) FROM "CoordinatorAssignment" WHERE "roomId" = NEW."roomId") >= 2 THEN
    RAISE EXCEPTION 'Room % already has the maximum permitted 2 coordinators', NEW."roomId";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS enforce_two_coordinators_limit ON "CoordinatorAssignment";
CREATE TRIGGER enforce_two_coordinators_limit
BEFORE INSERT OR UPDATE OF "roomId" ON "CoordinatorAssignment"
FOR EACH ROW EXECUTE FUNCTION check_coordinator_limit();

-- 2. Role Eligibility on Assignments
CREATE OR REPLACE FUNCTION check_coordinator_role() RETURNS TRIGGER AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "User" 
    WHERE id = NEW."userId" AND role = 'COORDINATOR' AND "isActive" = true
  ) THEN
    RAISE EXCEPTION 'User % is not eligible for coordinator assignment (role != COORDINATOR or isActive is false)', NEW."userId";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS enforce_coordinator_role ON "CoordinatorAssignment";
CREATE TRIGGER enforce_coordinator_role
BEFORE INSERT OR UPDATE OF "userId" ON "CoordinatorAssignment"
FOR EACH ROW EXECUTE FUNCTION check_coordinator_role();

CREATE OR REPLACE FUNCTION check_judge_role() RETURNS TRIGGER AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "User" 
    WHERE id = NEW."judgeId" AND role = 'JUDGE' AND "isActive" = true
  ) THEN
    RAISE EXCEPTION 'User % is not eligible for judge assignment (role != JUDGE or isActive is false)', NEW."judgeId";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS enforce_judge_role ON "JudgeAssignment";
CREATE TRIGGER enforce_judge_role
BEFORE INSERT OR UPDATE OF "judgeId" ON "JudgeAssignment"
FOR EACH ROW EXECUTE FUNCTION check_judge_role();

-- ============================================================================
-- Triggers: Scoring Rules & Evaluation Immutability
-- ============================================================================

-- 3. Scoring Rule Immutability: Frozen when Round <> 'DRAFT'
CREATE OR REPLACE FUNCTION check_scoring_rule_version_immutability() RETURNS TRIGGER AS $$
DECLARE
  v_round_status "RoundStatus";
  v_rule_id TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_rule_id := NEW.id;
    SELECT status INTO v_round_status FROM "Round" WHERE id = NEW."roundId";
  ELSIF TG_OP = 'DELETE' THEN
    v_rule_id := OLD.id;
    SELECT status INTO v_round_status FROM "Round" WHERE id = OLD."roundId";
  ELSE -- UPDATE
    v_rule_id := OLD.id;
    SELECT status INTO v_round_status FROM "Round" WHERE id = OLD."roundId";

    -- Allow toggling isActive only while in DRAFT
    IF (OLD."criterionAggregation" = NEW."criterionAggregation" AND 
        OLD."judgeAggregation" = NEW."judgeAggregation" AND 
        OLD."roundingDecimals" = NEW."roundingDecimals" AND 
        OLD."roundId" = NEW."roundId" AND
        OLD."versionNumber" = NEW."versionNumber" AND
        OLD.id = NEW.id AND
        OLD."createdAtUtc" = NEW."createdAtUtc") THEN
      -- Permitted: toggling isActive
      IF v_round_status <> 'DRAFT' AND OLD."isActive" <> NEW."isActive" THEN
        RAISE EXCEPTION 'Cannot activate or deactivate scoring rule version once round is released (status = %)', v_round_status;
      END IF;
      RETURN NEW;
    END IF;
  END IF;

  IF v_round_status <> 'DRAFT' THEN
    RAISE EXCEPTION 'ScoringRuleVersion cannot be created, modified, or deleted once round is released (status = %)', v_round_status;
  END IF;

  IF EXISTS (SELECT 1 FROM "Evaluation" WHERE "scoringRuleVersionId" = v_rule_id) THEN
    RAISE EXCEPTION 'ScoringRuleVersion % cannot be modified or deleted once evaluations exist', v_rule_id;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_scoring_rule_immutability ON "ScoringRuleVersion";
CREATE TRIGGER trg_scoring_rule_immutability
BEFORE INSERT OR UPDATE OR DELETE ON "ScoringRuleVersion"
FOR EACH ROW EXECUTE FUNCTION check_scoring_rule_version_immutability();

-- 4. Evaluation Criterion Immutability: Frozen when Round <> 'DRAFT'
CREATE OR REPLACE FUNCTION check_criterion_immutability() RETURNS TRIGGER AS $$
DECLARE
  v_rule_id TEXT;
  v_round_status "RoundStatus";
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_rule_id := NEW."scoringRuleVersionId";
  ELSIF TG_OP = 'DELETE' THEN
    v_rule_id := OLD."scoringRuleVersionId";
  ELSE -- UPDATE
    IF OLD."scoringRuleVersionId" <> NEW."scoringRuleVersionId" THEN
      RAISE EXCEPTION 'Cannot reassign criterion % to different scoring rule version', OLD.id;
    END IF;
    v_rule_id := NEW."scoringRuleVersionId";
  END IF;

  SELECT r.status INTO v_round_status
  FROM "Round" r
  JOIN "ScoringRuleVersion" srv ON srv."roundId" = r.id
  WHERE srv.id = v_rule_id;

  IF v_round_status <> 'DRAFT' THEN
    RAISE EXCEPTION 'Criteria for scoring rule % cannot be modified once round is released (round status = %)', v_rule_id, v_round_status;
  END IF;

  IF EXISTS (SELECT 1 FROM "Evaluation" WHERE "scoringRuleVersionId" = v_rule_id) THEN
    RAISE EXCEPTION 'Criteria for scoring rule % cannot be modified once evaluations exist', v_rule_id;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_criterion_immutability ON "EvaluationCriterion";
CREATE TRIGGER trg_criterion_immutability
BEFORE INSERT OR UPDATE OR DELETE ON "EvaluationCriterion"
FOR EACH ROW EXECUTE FUNCTION check_criterion_immutability();

-- 5. Score Integrity & Range Checks
CREATE OR REPLACE FUNCTION check_evaluation_score_integrity()
RETURNS TRIGGER AS $$
DECLARE
  v_max_marks DECIMAL;
  v_criterion_rule_id TEXT;
  v_eval_rule_id TEXT;
  v_eval_status TEXT;
BEGIN
  PERFORM 1 FROM "Evaluation" WHERE id = NEW."evaluationId" FOR UPDATE;

  SELECT "scoringRuleVersionId", status::TEXT
  INTO v_eval_rule_id, v_eval_status
  FROM "Evaluation"
  WHERE id = NEW."evaluationId";

  IF v_eval_status NOT IN ('DRAFT', 'REOPENED') THEN
    RAISE EXCEPTION 'Evaluation % is in % status; scores cannot be modified unless draft or reopened', 
      NEW."evaluationId", v_eval_status;
  END IF;

  SELECT "maxMarks", "scoringRuleVersionId" 
  INTO v_max_marks, v_criterion_rule_id
  FROM "EvaluationCriterion" 
  WHERE id = NEW."criterionId";

  IF v_criterion_rule_id <> v_eval_rule_id THEN
    RAISE EXCEPTION 'Criterion % belongs to rule version %, but evaluation % is pinned to version %', 
      NEW."criterionId", v_criterion_rule_id, NEW."evaluationId", v_eval_rule_id;
  END IF;

  IF NEW."scoreAwarded" < 0.0 OR NEW."scoreAwarded" > v_max_marks THEN
    RAISE EXCEPTION 'Score awarded % out of valid range [0.0, %]', NEW."scoreAwarded", v_max_marks;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS enforce_score_integrity ON "EvaluationCriterionScore";
CREATE TRIGGER enforce_score_integrity
BEFORE INSERT OR UPDATE ON "EvaluationCriterionScore"
FOR EACH ROW EXECUTE FUNCTION check_evaluation_score_integrity();

CREATE OR REPLACE FUNCTION check_score_deletion_protection() RETURNS TRIGGER AS $$
DECLARE
  v_eval_status TEXT;
BEGIN
  PERFORM 1 FROM "Evaluation" WHERE id = OLD."evaluationId" FOR UPDATE;

  SELECT status::TEXT INTO v_eval_status
  FROM "Evaluation" WHERE id = OLD."evaluationId";

  IF v_eval_status NOT IN ('DRAFT', 'REOPENED') THEN
    RAISE EXCEPTION 'Cannot delete score for evaluation % in non-editable status %', OLD."evaluationId", v_eval_status;
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_score_deletion_protection ON "EvaluationCriterionScore";
CREATE TRIGGER trg_score_deletion_protection
BEFORE DELETE ON "EvaluationCriterionScore"
FOR EACH ROW EXECUTE FUNCTION check_score_deletion_protection();

-- 6. Criterion Score Reassignment Protection
CREATE OR REPLACE FUNCTION check_criterion_score_immutability() RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (OLD."evaluationId" <> NEW."evaluationId" OR OLD."criterionId" <> NEW."criterionId") THEN
    RAISE EXCEPTION 'EvaluationCriterionScore evaluationId and criterionId are immutable and cannot be reassigned';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_criterion_score_immutability ON "EvaluationCriterionScore";
CREATE TRIGGER trg_criterion_score_immutability
BEFORE UPDATE OF "evaluationId", "criterionId" ON "EvaluationCriterionScore"
FOR EACH ROW EXECUTE FUNCTION check_criterion_score_immutability();

-- 7. Cross-Round Evaluation Integrity
CREATE OR REPLACE FUNCTION check_evaluation_round_match() RETURNS TRIGGER AS $$
DECLARE
  v_sub_round_id TEXT;
  v_rule_round_id TEXT;
BEGIN
  SELECT ts."roundId" INTO v_sub_round_id
  FROM "SubmissionVersion" sv
  JOIN "TeamSubmission" ts ON ts.id = sv."submissionId"
  WHERE sv.id = NEW."submissionVersionId";

  SELECT srv."roundId" INTO v_rule_round_id
  FROM "ScoringRuleVersion" srv
  WHERE srv.id = NEW."scoringRuleVersionId";

  IF v_sub_round_id <> v_rule_round_id THEN
    RAISE EXCEPTION 'Evaluation submission round % does not match scoring rule round %', v_sub_round_id, v_rule_round_id;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_evaluation_round_match ON "Evaluation";
CREATE TRIGGER trg_evaluation_round_match
BEFORE INSERT OR UPDATE OF "submissionVersionId", "scoringRuleVersionId" ON "Evaluation"
FOR EACH ROW EXECUTE FUNCTION check_evaluation_round_match();

-- 8. Judge Assignment Eligibility Verification (Active Status Required)
CREATE OR REPLACE FUNCTION check_evaluation_judge_assignment() RETURNS TRIGGER AS $$
DECLARE
  v_team_id TEXT;
  v_round_id TEXT;
BEGIN
  SELECT ts."teamId", ts."roundId"
  INTO v_team_id, v_round_id
  FROM "SubmissionVersion" sv
  JOIN "TeamSubmission" ts ON ts.id = sv."submissionId"
  WHERE sv.id = NEW."submissionVersionId";

  IF NOT EXISTS (
    SELECT 1 FROM "JudgeAssignment" ja
    JOIN "JudgeTeamAssignment" jta ON jta."judgeAssignmentId" = ja.id
    WHERE ja."judgeId" = NEW."judgeId"
      AND ja."roundId" = v_round_id
      AND jta."teamId" = v_team_id
      AND jta.status = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'Judge % is not actively assigned to evaluate team % in round %', NEW."judgeId", v_team_id, v_round_id;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_evaluation_judge_assignment ON "Evaluation";
CREATE TRIGGER trg_evaluation_judge_assignment
BEFORE INSERT OR UPDATE OF "judgeId", "submissionVersionId" ON "Evaluation"
FOR EACH ROW EXECUTE FUNCTION check_evaluation_judge_assignment();

-- 9. EvaluationRevision Immutability
CREATE OR REPLACE FUNCTION enforce_evaluation_revision_immutability() RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'EvaluationRevision snapshots are immutable and cannot be updated or deleted';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_evaluation_revision_immutability ON "EvaluationRevision";
CREATE TRIGGER trg_evaluation_revision_immutability
BEFORE UPDATE OR DELETE ON "EvaluationRevision"
FOR EACH ROW EXECUTE FUNCTION enforce_evaluation_revision_immutability();

-- ============================================================================
-- Triggers: SubmissionVersion Immutability & currentVersionId Validation
-- ============================================================================

-- 10. Core Field Immutability on SubmissionVersion
CREATE OR REPLACE FUNCTION enforce_submission_version_immutability() RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD."submissionId" <> NEW."submissionId" OR
       OLD."uploadAttemptId" <> NEW."uploadAttemptId" OR
       OLD."versionNumber" <> NEW."versionNumber" OR
       OLD."acceptedObjectKey" <> NEW."acceptedObjectKey" OR
       OLD."acceptedVersionId" <> NEW."acceptedVersionId" OR
       OLD."fileName" <> NEW."fileName" OR
       OLD."fileSizeBytes" <> NEW."fileSizeBytes" OR
       OLD."mimeType" <> NEW."mimeType" OR
       OLD."checksumSha256" <> NEW."checksumSha256" OR
       OLD."submittedAtUtc" <> NEW."submittedAtUtc" OR
       OLD."timelinessStatus" <> NEW."timelinessStatus" THEN
      RAISE EXCEPTION 'Core fields of SubmissionVersion are immutable and cannot be updated';
    END IF;

    -- Permitted status transition: only ACCEPTED or LATE to SUPERSEDED
    IF OLD.status <> NEW.status THEN
      IF NOT (OLD.status IN ('ACCEPTED', 'LATE') AND NEW.status = 'SUPERSEDED') THEN
        RAISE EXCEPTION 'Illegal status transition on SubmissionVersion from % to %', OLD.status, NEW.status;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_submission_version_immutability ON "SubmissionVersion";
CREATE TRIGGER trg_submission_version_immutability
BEFORE UPDATE ON "SubmissionVersion"
FOR EACH ROW EXECUTE FUNCTION enforce_submission_version_immutability();

CREATE OR REPLACE FUNCTION enforce_submission_version_delete_protection() RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'SubmissionVersion records are append-only and cannot be deleted';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_submission_version_delete_protection ON "SubmissionVersion";
CREATE TRIGGER trg_submission_version_delete_protection
BEFORE DELETE ON "SubmissionVersion"
FOR EACH ROW EXECUTE FUNCTION enforce_submission_version_delete_protection();

-- 11. currentVersionId Must Belong to Submission AND Have Status ACCEPTED or LATE
CREATE OR REPLACE FUNCTION check_submission_version_match()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW."currentVersionId" IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM "SubmissionVersion" 
      WHERE id = NEW."currentVersionId" 
        AND "submissionId" = NEW.id
        AND status IN ('ACCEPTED', 'LATE')
    ) THEN
      RAISE EXCEPTION 'currentVersionId % does not belong to TeamSubmission % or is superseded', NEW."currentVersionId", NEW.id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS enforce_submission_version_match ON "TeamSubmission";
CREATE TRIGGER enforce_submission_version_match
BEFORE INSERT OR UPDATE OF "currentVersionId" ON "TeamSubmission"
FOR EACH ROW EXECUTE FUNCTION check_submission_version_match();

-- ============================================================================
-- Triggers: Result Publication Immutability & Transition Verification
-- ============================================================================
CREATE OR REPLACE FUNCTION check_published_result_immutability() RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'PUBLISHED' THEN
      RAISE EXCEPTION 'Published results are immutable and cannot be deleted';
    END IF;
    RETURN OLD;
  ELSE -- UPDATE
    IF OLD.status = 'PUBLISHED' THEN
      RAISE EXCEPTION 'Published results are immutable and cannot be modified';
    END IF;

    -- Enforce transition rules into PUBLISHED
    IF NEW.status = 'PUBLISHED' THEN
      IF OLD.status <> 'VERIFIED' THEN
        RAISE EXCEPTION 'ResultPublication must transition from VERIFIED to PUBLISHED, not from %', OLD.status;
      END IF;
      IF OLD."resultsSnapshot" <> NEW."resultsSnapshot" OR OLD."revisionNumber" <> NEW."revisionNumber" THEN
        RAISE EXCEPTION 'Cannot alter results snapshot or revision number during publication transition';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_published_result_immutability ON "ResultPublication";
CREATE TRIGGER trg_published_result_immutability
BEFORE UPDATE OR DELETE ON "ResultPublication"
FOR EACH ROW EXECUTE FUNCTION check_published_result_immutability();

-- ============================================================================
-- Stored Procedure: finalize_submission_attempt
-- Global Lock Order: Round -> TeamSubmission -> UploadAttempt
-- Validates lease using clock_timestamp() and derives timeliness directly from stored verified receipt
-- ============================================================================
CREATE OR REPLACE FUNCTION finalize_submission_attempt(
  p_attempt_id TEXT,
  p_lease_token TEXT,
  p_submission_id TEXT,
  p_destination_key TEXT,
  p_accepted_version_id TEXT,
  p_file_name TEXT,
  p_mime_type TEXT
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
  -- 1. Lock parent Round row (Global Lock Step 1)
  SELECT r.id, r.status, r."deadlineUtc", r."gracePeriodSeconds", r."allowLateSubmissions"
  INTO v_round_id, v_round_status, v_deadline, v_grace_seconds, v_allow_late
  FROM "Round" r
  JOIN "TeamSubmission" ts ON ts."roundId" = r.id
  WHERE ts.id = p_submission_id
  FOR UPDATE;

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

  -- 11. Finalize attempt
  UPDATE "UploadAttempt"
  SET status = 'FINALIZED',
      "acceptedDestinationVersionId" = p_accepted_version_id,
      "leaseToken" = NULL,
      "leaseExpiresAtUtc" = NULL,
      "verifiedAtUtc" = CURRENT_TIMESTAMP
  WHERE id = p_attempt_id;

  RETURN QUERY SELECT v_new_version_id, v_next_vnum, v_final_status, v_is_current;
END;
$$;

-- ============================================================================
-- Stored Procedure: append_audit_log_entry
-- Atomically acquires singleton lock on AuditChainHead (id=1), advances sequence & SHA-256 chain
-- ============================================================================
CREATE OR REPLACE FUNCTION append_audit_log_entry(
  p_user_id TEXT,
  p_actor_username TEXT,
  p_actor_role "Role",
  p_action TEXT,
  p_target_entity TEXT,
  p_target_id TEXT,
  p_previous_values JSONB,
  p_new_values JSONB,
  p_reason TEXT,
  p_ip_address TEXT
)
RETURNS TABLE (
  o_log_id TEXT,
  o_sequence_number BIGINT,
  o_entry_hash TEXT
)
LANGUAGE plpgsql AS $$
DECLARE
  v_head_id INT;
  v_prev_hash TEXT;
  v_next_seq BIGINT;
  v_new_id TEXT := gen_random_uuid()::TEXT;
  v_payload TEXT;
  v_entry_hash TEXT;
BEGIN
  -- 1. Acquire singleton row lock on AuditChainHead
  SELECT id, "currentHeadHash", "sequenceNumber"
  INTO v_head_id, v_prev_hash, v_next_seq
  FROM "AuditChainHead"
  WHERE id = 1
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO "AuditChainHead" (id, "currentHeadHash", "sequenceNumber", "updatedAtUtc")
    VALUES (1, '0000000000000000000000000000000000000000000000000000000000000000', 0, CURRENT_TIMESTAMP)
    RETURNING id, "currentHeadHash", "sequenceNumber"
    INTO v_head_id, v_prev_hash, v_next_seq;
  END IF;

  v_next_seq := v_next_seq + 1;

  -- 2. Build canonical payload string for cryptographic hashing
  v_payload := v_prev_hash || '|' ||
               v_next_seq::TEXT || '|' ||
               v_new_id || '|' ||
               COALESCE(p_user_id, '') || '|' ||
               p_actor_username || '|' ||
               p_actor_role::TEXT || '|' ||
               p_action || '|' ||
               p_target_entity || '|' ||
               p_target_id || '|' ||
               COALESCE(p_previous_values::TEXT, '') || '|' ||
               COALESCE(p_new_values::TEXT, '') || '|' ||
               COALESCE(p_reason, '') || '|' ||
               p_ip_address;

  v_entry_hash := encode(digest(v_payload, 'sha256'), 'hex');

  -- 3. Insert audit log record
  INSERT INTO "AuditLog" (
    id, "userId", "actorUsername", "actorRole", action,
    "targetEntity", "targetId", "previousValues", "newValues",
    reason, "ipAddress", "sequenceNumber", "previousLogHash", "entryHash", "createdAtUtc"
  ) VALUES (
    v_new_id, p_user_id, p_actor_username, p_actor_role, p_action,
    p_target_entity, p_target_id, p_previous_values, p_new_values,
    p_reason, p_ip_address, v_next_seq, v_prev_hash, v_entry_hash, CURRENT_TIMESTAMP
  );

  -- 4. Advance AuditChainHead
  UPDATE "AuditChainHead"
  SET "currentHeadHash" = v_entry_hash,
      "sequenceNumber" = v_next_seq,
      "updatedAtUtc" = CURRENT_TIMESTAMP
  WHERE id = 1;

  RETURN QUERY SELECT v_new_id, v_next_seq, v_entry_hash;
END;
$$;
