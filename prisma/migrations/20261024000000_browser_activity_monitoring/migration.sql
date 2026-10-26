-- Migration: 20261024000000_browser_activity_monitoring
-- Package: Transparent Browser-Activity Monitoring and Incident Review

-- 1. Create Enum
DO $$ BEGIN
  CREATE TYPE "IncidentReviewStatus" AS ENUM ('PENDING', 'REVIEWED', 'DISMISSED');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- 2. Alter Table Round
ALTER TABLE "Round" ADD COLUMN IF NOT EXISTS "monitoringEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Round" ADD COLUMN IF NOT EXISTS "monitoringThreshold" INTEGER NOT NULL DEFAULT 3;

ALTER TABLE "Round" DROP CONSTRAINT IF EXISTS "check_round_monitoring_threshold";
ALTER TABLE "Round" ADD CONSTRAINT "check_round_monitoring_threshold" CHECK ("monitoringThreshold" >= 1 AND "monitoringThreshold" <= 100);

-- 3. Alter Table ActivityFlag
ALTER TABLE "ActivityFlag" ADD COLUMN IF NOT EXISTS "roundId" TEXT;
ALTER TABLE "ActivityFlag" ADD COLUMN IF NOT EXISTS "userId" TEXT;
ALTER TABLE "ActivityFlag" ADD COLUMN IF NOT EXISTS "clientTimestamp" TIMESTAMPTZ;
ALTER TABLE "ActivityFlag" ADD COLUMN IF NOT EXISTS "clientNonce" TEXT;
ALTER TABLE "ActivityFlag" ADD COLUMN IF NOT EXISTS "metadata" JSONB;

DO $$ BEGIN
  ALTER TABLE "ActivityFlag" ADD CONSTRAINT "ActivityFlag_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "Round"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "ActivityFlag" ADD CONSTRAINT "ActivityFlag_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

CREATE INDEX IF NOT EXISTS "ActivityFlag_roundId_teamId_createdAtUtc_idx" ON "ActivityFlag"("roundId", "teamId", "createdAtUtc");

-- 4. Create Table ActivityIncidentReview
CREATE TABLE IF NOT EXISTS "ActivityIncidentReview" (
  "id" TEXT NOT NULL,
  "roundId" TEXT NOT NULL,
  "teamId" TEXT NOT NULL,
  "status" "IncidentReviewStatus" NOT NULL DEFAULT 'PENDING',
  "reviewedByUserId" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "reviewedAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ActivityIncidentReview_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ActivityIncidentReview_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "Round"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ActivityIncidentReview_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ActivityIncidentReview_reviewedByUserId_fkey" FOREIGN KEY ("reviewedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ActivityIncidentReview_roundId_teamId_key" UNIQUE ("roundId", "teamId")
);

-- 5. Indexes for ActivityIncidentReview
CREATE INDEX IF NOT EXISTS "ActivityIncidentReview_roundId_status_idx" ON "ActivityIncidentReview"("roundId", "status");
CREATE INDEX IF NOT EXISTS "ActivityIncidentReview_reviewedByUserId_idx" ON "ActivityIncidentReview"("reviewedByUserId");

-- 6. Check Constraints on ActivityIncidentReview
ALTER TABLE "ActivityIncidentReview" DROP CONSTRAINT IF EXISTS "check_activity_incident_review_reason_length";
ALTER TABLE "ActivityIncidentReview" ADD CONSTRAINT "check_activity_incident_review_reason_length" CHECK (char_length(trim("reason")) >= 3 AND char_length("reason") <= 2000);
