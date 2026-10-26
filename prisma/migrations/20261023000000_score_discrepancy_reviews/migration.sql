-- Migration: 20261023000000_score_discrepancy_reviews
-- Package: Cross-Judge Score-Discrepancy Analytics End-to-End

-- 1. Create Enum
DO $$ BEGIN
  CREATE TYPE "DiscrepancyReviewStatus" AS ENUM ('PENDING', 'REVIEWED', 'DISMISSED');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- 2. Create Table: ScoreDiscrepancyReview
CREATE TABLE IF NOT EXISTS "ScoreDiscrepancyReview" (
  "id" TEXT NOT NULL,
  "roundId" TEXT NOT NULL,
  "teamId" TEXT NOT NULL,
  "criterionId" TEXT,
  "status" "DiscrepancyReviewStatus" NOT NULL DEFAULT 'PENDING',
  "reviewedByUserId" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "reviewedAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "ruleVersionId" TEXT NOT NULL,
  "evaluationRevisionSnapshot" TEXT NOT NULL DEFAULT '{}',
  "createdAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ScoreDiscrepancyReview_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ScoreDiscrepancyReview_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "Round"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ScoreDiscrepancyReview_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ScoreDiscrepancyReview_criterionId_fkey" FOREIGN KEY ("criterionId") REFERENCES "EvaluationCriterion"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ScoreDiscrepancyReview_reviewedByUserId_fkey" FOREIGN KEY ("reviewedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- 3. Indexes
CREATE INDEX IF NOT EXISTS "ScoreDiscrepancyReview_roundId_teamId_idx" ON "ScoreDiscrepancyReview"("roundId", "teamId");
CREATE INDEX IF NOT EXISTS "ScoreDiscrepancyReview_reviewedByUserId_idx" ON "ScoreDiscrepancyReview"("reviewedByUserId");
CREATE INDEX IF NOT EXISTS "ScoreDiscrepancyReview_roundId_status_idx" ON "ScoreDiscrepancyReview"("roundId", "status");

-- 4. Check Constraints
ALTER TABLE "ScoreDiscrepancyReview" DROP CONSTRAINT IF EXISTS "check_discrepancy_review_reason_length";
ALTER TABLE "ScoreDiscrepancyReview" ADD CONSTRAINT "check_discrepancy_review_reason_length" CHECK (char_length(trim("reason")) >= 3 AND char_length("reason") <= 2000);
