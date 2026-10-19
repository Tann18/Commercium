-- ============================================================================
-- Commercium Database Migration: Initial Schema, Constraints, Triggers & Procedures
-- ============================================================================

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Drop existing types if recreating
DROP TYPE IF EXISTS "Role" CASCADE;
DROP TYPE IF EXISTS "RoundStatus" CASCADE;
DROP TYPE IF EXISTS "UploadAttemptStatus" CASCADE;
DROP TYPE IF EXISTS "SubmissionVersionStatus" CASCADE;
DROP TYPE IF EXISTS "EvaluationStatus" CASCADE;
DROP TYPE IF EXISTS "ResultPublicationStatus" CASCADE;
DROP TYPE IF EXISTS "CriterionAggregationType" CASCADE;
DROP TYPE IF EXISTS "JudgeAggregationType" CASCADE;
DROP TYPE IF EXISTS "JudgeAssignmentStatus" CASCADE;

-- CreateEnum
CREATE TYPE "Role" AS ENUM ('PARTICIPANT', 'COORDINATOR', 'JUDGE', 'ADMIN');
CREATE TYPE "RoundStatus" AS ENUM ('DRAFT', 'RELEASED', 'SUBMISSIONS_CLOSED', 'EVALUATION', 'FINALIZED', 'ARCHIVED');
CREATE TYPE "UploadAttemptStatus" AS ENUM ('RESERVED', 'UPLOADING', 'VERIFYING', 'FINALIZED', 'REJECTED', 'ABANDONED', 'EXPIRED');
CREATE TYPE "SubmissionVersionStatus" AS ENUM ('ACCEPTED', 'LATE', 'SUPERSEDED');
CREATE TYPE "EvaluationStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'FINALIZED', 'REOPENED');
CREATE TYPE "ResultPublicationStatus" AS ENUM ('DRAFT', 'VERIFIED', 'PUBLISHED');
CREATE TYPE "CriterionAggregationType" AS ENUM ('SUM', 'AVERAGE', 'WEIGHTED_AVERAGE');
CREATE TYPE "JudgeAggregationType" AS ENUM ('AVERAGE', 'TRIMMED_MEAN');
CREATE TYPE "JudgeAssignmentStatus" AS ENUM ('ACTIVE', 'RECUSED');

-- CreateTable: User
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "role" "Role" NOT NULL,
    "fullName" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "encryptedMfaKey" TEXT,
    "failedLoginCount" INTEGER NOT NULL DEFAULT 0,
    "lockedUntilUtc" TIMESTAMPTZ,
    "createdAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable: TeamMember
CREATE TABLE "TeamMember" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "roleInTeam" TEXT NOT NULL DEFAULT 'MEMBER',
    "createdAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TeamMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable: Session
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "ipAddress" TEXT NOT NULL,
    "userAgent" TEXT NOT NULL,
    "expiresAtUtc" TIMESTAMPTZ NOT NULL,
    "revokedAtUtc" TIMESTAMPTZ,
    "createdAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable: Event
CREATE TABLE "Event" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "startDateUtc" TIMESTAMPTZ NOT NULL,
    "endDateUtc" TIMESTAMPTZ NOT NULL,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "archivedAtUtc" TIMESTAMPTZ,
    "createdAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Event_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "check_event_chronology" CHECK ("startDateUtc" < "endDateUtc")
);

-- CreateTable: EventRoom
CREATE TABLE "EventRoom" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "archivedAtUtc" TIMESTAMPTZ,
    "createdAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventRoom_pkey" PRIMARY KEY ("id")
);

-- CreateTable: CoordinatorAssignment
CREATE TABLE "CoordinatorAssignment" (
    "id" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "assignedAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CoordinatorAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable: Team
CREATE TABLE "Team" (
    "id" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "teamCode" TEXT NOT NULL,
    "teamName" TEXT NOT NULL,
    "institution" TEXT,
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "createdAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Team_pkey" PRIMARY KEY ("id")
);

-- CreateTable: Round
CREATE TABLE "Round" (
    "id" TEXT NOT NULL,
    "status" "RoundStatus" NOT NULL DEFAULT 'DRAFT',
    "roomId" TEXT NOT NULL,
    "roundNumber" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "scheduledReleaseUtc" TIMESTAMPTZ NOT NULL,
    "deadlineUtc" TIMESTAMPTZ NOT NULL,
    "gracePeriodSeconds" INTEGER NOT NULL DEFAULT 60,
    "allowLateSubmissions" BOOLEAN NOT NULL DEFAULT false,
    "maxFileSizeBytes" BIGINT NOT NULL DEFAULT 52428800,
    "allowedMimeTypes" TEXT[],
    "createdAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Round_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "check_round_grace_non_negative" CHECK ("gracePeriodSeconds" >= 0),
    CONSTRAINT "check_round_max_bytes_positive" CHECK ("maxFileSizeBytes" > 0),
    CONSTRAINT "check_round_chronology" CHECK ("scheduledReleaseUtc" < "deadlineUtc")
);

-- CreateTable: CaseDocument
CREATE TABLE "CaseDocument" (
    "id" TEXT NOT NULL,
    "roundId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "objectKey" TEXT NOT NULL,
    "fileSizeBytes" BIGINT NOT NULL,
    "checksumSha256" TEXT NOT NULL,
    "scheduledReleaseUtc" TIMESTAMPTZ NOT NULL,
    "isRevoked" BOOLEAN NOT NULL DEFAULT false,
    "createdAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CaseDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable: TeamSubmission
CREATE TABLE "TeamSubmission" (
    "id" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "roundId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "currentVersionId" TEXT,
    "createdAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TeamSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateTable: UploadAttempt
CREATE TABLE "UploadAttempt" (
    "id" TEXT NOT NULL,
    "submissionId" TEXT NOT NULL,
    "quarantineKey" TEXT NOT NULL,
    "expectedMimeType" TEXT NOT NULL,
    "maxBytes" BIGINT NOT NULL,
    "status" "UploadAttemptStatus" NOT NULL DEFAULT 'RESERVED',
    "rejectionReason" TEXT,
    "clientIp" TEXT NOT NULL,
    "quarantineSourceVersionId" TEXT,
    "acceptedDestinationVersionId" TEXT,
    "verifiedChecksumSha256" TEXT,
    "verifiedSizeBytes" BIGINT,
    "storageReceiptTimestampUtc" TIMESTAMPTZ,
    "leaseToken" TEXT,
    "leaseExpiresAtUtc" TIMESTAMPTZ,
    "expiresAtUtc" TIMESTAMPTZ NOT NULL,
    "verifiedAtUtc" TIMESTAMPTZ,
    "createdAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UploadAttempt_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "check_attempt_max_bytes_positive" CHECK ("maxBytes" > 0)
);

-- CreateTable: SubmissionVersion
CREATE TABLE "SubmissionVersion" (
    "id" TEXT NOT NULL,
    "submissionId" TEXT NOT NULL,
    "uploadAttemptId" TEXT NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "acceptedObjectKey" TEXT NOT NULL,
    "acceptedVersionId" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "fileSizeBytes" BIGINT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "checksumSha256" TEXT NOT NULL,
    "status" "SubmissionVersionStatus" NOT NULL,
    "timelinessStatus" "SubmissionVersionStatus" NOT NULL DEFAULT 'ACCEPTED',
    "submittedAtUtc" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "SubmissionVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable: JudgeAssignment
CREATE TABLE "JudgeAssignment" (
    "id" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "roundId" TEXT NOT NULL,
    "judgeId" TEXT NOT NULL,
    "assignedAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JudgeAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable: JudgeTeamAssignment
CREATE TABLE "JudgeTeamAssignment" (
    "id" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "judgeAssignmentId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "status" "JudgeAssignmentStatus" NOT NULL DEFAULT 'ACTIVE',
    "recusedAtUtc" TIMESTAMPTZ,
    "recusedByUserId" TEXT,
    "recusalReason" TEXT,

    CONSTRAINT "JudgeTeamAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable: ScoringRuleVersion
CREATE TABLE "ScoringRuleVersion" (
    "id" TEXT NOT NULL,
    "roundId" TEXT NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "criterionAggregation" "CriterionAggregationType" NOT NULL DEFAULT 'SUM',
    "judgeAggregation" "JudgeAggregationType" NOT NULL DEFAULT 'AVERAGE',
    "roundingDecimals" INTEGER NOT NULL DEFAULT 2,
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "createdAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScoringRuleVersion_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "check_rounding_decimals_range" CHECK ("roundingDecimals" >= 0 AND "roundingDecimals" <= 4)
);

-- CreateTable: EvaluationCriterion
CREATE TABLE "EvaluationCriterion" (
    "id" TEXT NOT NULL,
    "scoringRuleVersionId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "maxMarks" DECIMAL(5,2) NOT NULL,
    "weight" DECIMAL(5,2) NOT NULL DEFAULT 1.0,
    "orderIndex" INTEGER NOT NULL,

    CONSTRAINT "EvaluationCriterion_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "check_criterion_max_marks_positive" CHECK ("maxMarks" > 0.0),
    CONSTRAINT "check_criterion_weight_non_negative" CHECK ("weight" >= 0.0)
);

-- CreateTable: Evaluation
CREATE TABLE "Evaluation" (
    "id" TEXT NOT NULL,
    "submissionVersionId" TEXT NOT NULL,
    "judgeId" TEXT NOT NULL,
    "scoringRuleVersionId" TEXT NOT NULL,
    "status" "EvaluationStatus" NOT NULL DEFAULT 'DRAFT',
    "currentRevision" INTEGER NOT NULL DEFAULT 1,
    "totalScore" DECIMAL(8,4),
    "judgeFeedback" TEXT,
    "finalizedAtUtc" TIMESTAMPTZ,
    "reopenedAtUtc" TIMESTAMPTZ,
    "reopenedByUserId" TEXT,
    "reopenedReason" TEXT,
    "createdAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Evaluation_pkey" PRIMARY KEY ("id")
);

-- CreateTable: EvaluationRevision
CREATE TABLE "EvaluationRevision" (
    "id" TEXT NOT NULL,
    "evaluationId" TEXT NOT NULL,
    "revisionNumber" INTEGER NOT NULL,
    "status" "EvaluationStatus" NOT NULL,
    "totalScore" DECIMAL(8,4),
    "scoresSnapshot" JSONB NOT NULL,
    "feedback" TEXT,
    "recordedAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recordedBy" TEXT NOT NULL,

    CONSTRAINT "EvaluationRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable: EvaluationCriterionScore
CREATE TABLE "EvaluationCriterionScore" (
    "id" TEXT NOT NULL,
    "evaluationId" TEXT NOT NULL,
    "criterionId" TEXT NOT NULL,
    "scoreAwarded" DECIMAL(5,2) NOT NULL,
    "notes" TEXT,

    CONSTRAINT "EvaluationCriterionScore_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "check_score_non_negative" CHECK ("scoreAwarded" >= 0.0)
);

-- CreateTable: ResultPublication
CREATE TABLE "ResultPublication" (
    "id" TEXT NOT NULL,
    "roundId" TEXT NOT NULL,
    "revisionNumber" INTEGER NOT NULL,
    "status" "ResultPublicationStatus" NOT NULL DEFAULT 'DRAFT',
    "resultsSnapshot" JSONB NOT NULL,
    "verifiedByUserId" TEXT,
    "verifiedAtUtc" TIMESTAMPTZ,
    "publishedByUserId" TEXT,
    "publishedAtUtc" TIMESTAMPTZ,
    "createdAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ResultPublication_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "check_publication_separation_of_duties" CHECK (
      "verifiedByUserId" IS NULL OR "publishedByUserId" IS NULL OR "verifiedByUserId" <> "publishedByUserId"
    ),
    CONSTRAINT "check_publication_lifecycle" CHECK (
      (status = 'DRAFT')
      OR (status = 'VERIFIED' AND "verifiedByUserId" IS NOT NULL AND "verifiedAtUtc" IS NOT NULL)
      OR (status = 'PUBLISHED' AND "verifiedByUserId" IS NOT NULL AND "verifiedAtUtc" IS NOT NULL 
          AND "publishedByUserId" IS NOT NULL AND "publishedAtUtc" IS NOT NULL 
          AND "verifiedByUserId" <> "publishedByUserId")
    )
);

-- CreateTable: AuditLog
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "actorUsername" TEXT NOT NULL,
    "actorRole" "Role" NOT NULL,
    "action" TEXT NOT NULL,
    "targetEntity" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "previousValues" JSONB,
    "newValues" JSONB,
    "reason" TEXT,
    "ipAddress" TEXT NOT NULL,
    "sequenceNumber" BIGINT NOT NULL DEFAULT 0,
    "previousLogHash" TEXT,
    "entryHash" TEXT NOT NULL,
    "createdAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable: AuditChainHead (Singleton)
CREATE TABLE "AuditChainHead" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "currentHeadHash" TEXT NOT NULL,
    "sequenceNumber" BIGINT NOT NULL DEFAULT 0,
    "updatedAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditChainHead_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "check_singleton_head_id" CHECK ("id" = 1)
);

-- Initialize singleton head row
INSERT INTO "AuditChainHead" ("id", "currentHeadHash", "sequenceNumber", "updatedAtUtc")
VALUES (1, '0000000000000000000000000000000000000000000000000000000000000000', 0, CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;

-- CreateTable: ActivityFlag
CREATE TABLE "ActivityFlag" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "durationMs" INTEGER,
    "createdAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ActivityFlag_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "check_duration_ms_non_negative" CHECK ("durationMs" IS NULL OR "durationMs" >= 0)
);

-- ============================================================================
-- Indexes & Composite Constraints
-- ============================================================================
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");
CREATE INDEX "TeamMember_teamId_idx" ON "TeamMember"("teamId");
CREATE UNIQUE INDEX "TeamMember_userId_teamId_key" ON "TeamMember"("userId", "teamId");
CREATE UNIQUE INDEX "TeamMember_userId_key" ON "TeamMember"("userId");
CREATE UNIQUE INDEX "Session_tokenHash_key" ON "Session"("tokenHash");
CREATE INDEX "Session_userId_expiresAtUtc_idx" ON "Session"("userId", "expiresAtUtc");
CREATE UNIQUE INDEX "EventRoom_eventId_name_key" ON "EventRoom"("eventId", "name");
CREATE UNIQUE INDEX "CoordinatorAssignment_roomId_userId_key" ON "CoordinatorAssignment"("roomId", "userId");
CREATE UNIQUE INDEX "Team_teamCode_key" ON "Team"("teamCode");
CREATE INDEX "Team_roomId_idx" ON "Team"("roomId");
CREATE UNIQUE INDEX "Team_id_roomId_key" ON "Team"("id", "roomId");
CREATE UNIQUE INDEX "Round_id_roomId_key" ON "Round"("id", "roomId");
CREATE UNIQUE INDEX "Round_roomId_roundNumber_key" ON "Round"("roomId", "roundNumber");
CREATE UNIQUE INDEX "CaseDocument_objectKey_key" ON "CaseDocument"("objectKey");
CREATE INDEX "CaseDocument_roundId_scheduledReleaseUtc_idx" ON "CaseDocument"("roundId", "scheduledReleaseUtc");
CREATE UNIQUE INDEX "TeamSubmission_currentVersionId_key" ON "TeamSubmission"("currentVersionId");
CREATE INDEX "TeamSubmission_roomId_idx" ON "TeamSubmission"("roomId");
CREATE UNIQUE INDEX "TeamSubmission_roundId_teamId_key" ON "TeamSubmission"("roundId", "teamId");
CREATE UNIQUE INDEX "UploadAttempt_quarantineKey_key" ON "UploadAttempt"("quarantineKey");
CREATE UNIQUE INDEX "UploadAttempt_id_submissionId_key" ON "UploadAttempt"("id", "submissionId");
CREATE INDEX "UploadAttempt_submissionId_status_idx" ON "UploadAttempt"("submissionId", "status");
CREATE INDEX "UploadAttempt_status_expiresAtUtc_idx" ON "UploadAttempt"("status", "expiresAtUtc");
CREATE UNIQUE INDEX "SubmissionVersion_uploadAttemptId_key" ON "SubmissionVersion"("uploadAttemptId");
CREATE UNIQUE INDEX "SubmissionVersion_acceptedObjectKey_key" ON "SubmissionVersion"("acceptedObjectKey");
CREATE UNIQUE INDEX "SubmissionVersion_id_submissionId_key" ON "SubmissionVersion"("id", "submissionId");
CREATE UNIQUE INDEX "SubmissionVersion_uploadAttemptId_submissionId_key" ON "SubmissionVersion"("uploadAttemptId", "submissionId");
CREATE UNIQUE INDEX "SubmissionVersion_submissionId_versionNumber_key" ON "SubmissionVersion"("submissionId", "versionNumber");
CREATE UNIQUE INDEX "JudgeAssignment_id_roomId_key" ON "JudgeAssignment"("id", "roomId");
CREATE UNIQUE INDEX "JudgeAssignment_roundId_judgeId_key" ON "JudgeAssignment"("roundId", "judgeId");
CREATE INDEX "JudgeTeamAssignment_roomId_idx" ON "JudgeTeamAssignment"("roomId");
CREATE UNIQUE INDEX "JudgeTeamAssignment_judgeAssignmentId_teamId_key" ON "JudgeTeamAssignment"("judgeAssignmentId", "teamId");
CREATE UNIQUE INDEX "ScoringRuleVersion_roundId_versionNumber_key" ON "ScoringRuleVersion"("roundId", "versionNumber");
CREATE UNIQUE INDEX "idx_single_active_scoring_rule" ON "ScoringRuleVersion" ("roundId") WHERE "isActive" = true;
CREATE UNIQUE INDEX "EvaluationCriterion_scoringRuleVersionId_orderIndex_key" ON "EvaluationCriterion"("scoringRuleVersionId", "orderIndex");
CREATE UNIQUE INDEX "Evaluation_submissionVersionId_judgeId_key" ON "Evaluation"("submissionVersionId", "judgeId");
CREATE UNIQUE INDEX "EvaluationRevision_evaluationId_revisionNumber_key" ON "EvaluationRevision"("evaluationId", "revisionNumber");
CREATE UNIQUE INDEX "EvaluationCriterionScore_evaluationId_criterionId_key" ON "EvaluationCriterionScore"("evaluationId", "criterionId");
CREATE UNIQUE INDEX "ResultPublication_roundId_revisionNumber_key" ON "ResultPublication"("roundId", "revisionNumber");
CREATE UNIQUE INDEX "AuditLog_sequenceNumber_key" ON "AuditLog"("sequenceNumber");
CREATE INDEX "AuditLog_targetEntity_targetId_idx" ON "AuditLog"("targetEntity", "targetId");
CREATE INDEX "AuditLog_createdAtUtc_idx" ON "AuditLog"("createdAtUtc");
CREATE INDEX "ActivityFlag_teamId_createdAtUtc_idx" ON "ActivityFlag"("teamId", "createdAtUtc");

-- ============================================================================
-- Foreign Keys
-- ============================================================================
ALTER TABLE "TeamMember" ADD CONSTRAINT "TeamMember_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TeamMember" ADD CONSTRAINT "TeamMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EventRoom" ADD CONSTRAINT "EventRoom_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CoordinatorAssignment" ADD CONSTRAINT "CoordinatorAssignment_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "EventRoom"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CoordinatorAssignment" ADD CONSTRAINT "CoordinatorAssignment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Team" ADD CONSTRAINT "Team_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "EventRoom"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Round" ADD CONSTRAINT "Round_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "EventRoom"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CaseDocument" ADD CONSTRAINT "CaseDocument_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "Round"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TeamSubmission" ADD CONSTRAINT "TeamSubmission_roundId_roomId_fkey" FOREIGN KEY ("roundId", "roomId") REFERENCES "Round"("id", "roomId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TeamSubmission" ADD CONSTRAINT "TeamSubmission_teamId_roomId_fkey" FOREIGN KEY ("teamId", "roomId") REFERENCES "Team"("id", "roomId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TeamSubmission" ADD CONSTRAINT "TeamSubmission_currentVersionId_fkey" FOREIGN KEY ("currentVersionId") REFERENCES "SubmissionVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "UploadAttempt" ADD CONSTRAINT "UploadAttempt_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "TeamSubmission"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SubmissionVersion" ADD CONSTRAINT "SubmissionVersion_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "TeamSubmission"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SubmissionVersion" ADD CONSTRAINT "SubmissionVersion_uploadAttemptId_submissionId_fkey" FOREIGN KEY ("uploadAttemptId", "submissionId") REFERENCES "UploadAttempt"("id", "submissionId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "JudgeAssignment" ADD CONSTRAINT "JudgeAssignment_roundId_roomId_fkey" FOREIGN KEY ("roundId", "roomId") REFERENCES "Round"("id", "roomId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "JudgeAssignment" ADD CONSTRAINT "JudgeAssignment_judgeId_fkey" FOREIGN KEY ("judgeId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "JudgeTeamAssignment" ADD CONSTRAINT "JudgeTeamAssignment_judgeAssignmentId_roomId_fkey" FOREIGN KEY ("judgeAssignmentId", "roomId") REFERENCES "JudgeAssignment"("id", "roomId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "JudgeTeamAssignment" ADD CONSTRAINT "JudgeTeamAssignment_teamId_roomId_fkey" FOREIGN KEY ("teamId", "roomId") REFERENCES "Team"("id", "roomId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ScoringRuleVersion" ADD CONSTRAINT "ScoringRuleVersion_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "Round"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EvaluationCriterion" ADD CONSTRAINT "EvaluationCriterion_scoringRuleVersionId_fkey" FOREIGN KEY ("scoringRuleVersionId") REFERENCES "ScoringRuleVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Evaluation" ADD CONSTRAINT "Evaluation_submissionVersionId_fkey" FOREIGN KEY ("submissionVersionId") REFERENCES "SubmissionVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Evaluation" ADD CONSTRAINT "Evaluation_judgeId_fkey" FOREIGN KEY ("judgeId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Evaluation" ADD CONSTRAINT "Evaluation_scoringRuleVersionId_fkey" FOREIGN KEY ("scoringRuleVersionId") REFERENCES "ScoringRuleVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Evaluation" ADD CONSTRAINT "Evaluation_reopenedByUserId_fkey" FOREIGN KEY ("reopenedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "EvaluationRevision" ADD CONSTRAINT "EvaluationRevision_evaluationId_fkey" FOREIGN KEY ("evaluationId") REFERENCES "Evaluation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EvaluationCriterionScore" ADD CONSTRAINT "EvaluationCriterionScore_evaluationId_fkey" FOREIGN KEY ("evaluationId") REFERENCES "Evaluation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EvaluationCriterionScore" ADD CONSTRAINT "EvaluationCriterionScore_criterionId_fkey" FOREIGN KEY ("criterionId") REFERENCES "EvaluationCriterion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ResultPublication" ADD CONSTRAINT "ResultPublication_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "Round"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ResultPublication" ADD CONSTRAINT "ResultPublication_verifiedByUserId_fkey" FOREIGN KEY ("verifiedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ResultPublication" ADD CONSTRAINT "ResultPublication_publishedByUserId_fkey" FOREIGN KEY ("publishedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ActivityFlag" ADD CONSTRAINT "ActivityFlag_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

