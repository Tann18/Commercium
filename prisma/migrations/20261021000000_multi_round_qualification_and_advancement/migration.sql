-- Migration: 20261021000000_multi_round_qualification_and_advancement
-- Package: Multi-Round Qualification, Elimination and Team Advancement

-- 1. Create Enums
DO $$ BEGIN
  CREATE TYPE "AdvancementPolicyType" AS ENUM ('TOP_N', 'SCORE_THRESHOLD', 'PERCENTAGE_THRESHOLD', 'MANUAL_REVIEW', 'NO_AUTOMATIC_ADVANCEMENT');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  CREATE TYPE "CutoffTiePolicy" AS ENUM ('TIE_BREAKER_STRICT', 'ADVANCE_ALL_TIED', 'ELIMINATE_ALL_TIED');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  CREATE TYPE "QualificationDecisionStatus" AS ENUM ('PROVISIONAL', 'APPROVED', 'SUPERSEDED', 'OUTDATED');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  CREATE TYPE "TeamQualificationStatus" AS ENUM ('QUALIFIED', 'ELIMINATED', 'RECUSED_INELIGIBLE', 'DISQUALIFIED');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- 2. Create Table: RoundQualificationPolicy
CREATE TABLE IF NOT EXISTS "RoundQualificationPolicy" (
  "id" TEXT NOT NULL,
  "roundId" TEXT NOT NULL,
  "policyType" "AdvancementPolicyType" NOT NULL DEFAULT 'NO_AUTOMATIC_ADVANCEMENT',
  "topN" INTEGER,
  "scoreThreshold" DECIMAL(8, 4),
  "percentageThreshold" DECIMAL(5, 2),
  "cutoffTiePolicy" "CutoffTiePolicy" NOT NULL DEFAULT 'TIE_BREAKER_STRICT',
  "destinationRoundId" TEXT,
  "createdAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "RoundQualificationPolicy_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "RoundQualificationPolicy_roundId_key" UNIQUE ("roundId"),
  CONSTRAINT "RoundQualificationPolicy_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "Round"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "RoundQualificationPolicy_destinationRoundId_fkey" FOREIGN KEY ("destinationRoundId") REFERENCES "Round"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "RoundQualificationPolicy_destinationRoundId_idx" ON "RoundQualificationPolicy"("destinationRoundId");

-- 3. Create Table: RoundQualificationDecision
CREATE TABLE IF NOT EXISTS "RoundQualificationDecision" (
  "id" TEXT NOT NULL,
  "sourceRoundId" TEXT NOT NULL,
  "destinationRoundId" TEXT,
  "publicationRevisionNumber" INTEGER NOT NULL,
  "status" "QualificationDecisionStatus" NOT NULL DEFAULT 'PROVISIONAL',
  "policySnapshot" JSONB NOT NULL,
  "standingsSnapshot" JSONB NOT NULL,
  "approvedByUserId" TEXT,
  "approvedAtUtc" TIMESTAMPTZ,
  "createdAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "RoundQualificationDecision_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "RoundQualificationDecision_sourceRoundId_fkey" FOREIGN KEY ("sourceRoundId") REFERENCES "Round"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "RoundQualificationDecision_destinationRoundId_fkey" FOREIGN KEY ("destinationRoundId") REFERENCES "Round"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "RoundQualificationDecision_approvedByUserId_fkey" FOREIGN KEY ("approvedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "RoundQualificationDecision_sourceRoundId_status_idx" ON "RoundQualificationDecision"("sourceRoundId", "status");
CREATE INDEX IF NOT EXISTS "RoundQualificationDecision_destinationRoundId_idx" ON "RoundQualificationDecision"("destinationRoundId");

-- 4. Create Table: TeamQualificationRecord
CREATE TABLE IF NOT EXISTS "TeamQualificationRecord" (
  "id" TEXT NOT NULL,
  "decisionId" TEXT NOT NULL,
  "teamId" TEXT NOT NULL,
  "rank" INTEGER NOT NULL,
  "score" DECIMAL(8, 4),
  "status" "TeamQualificationStatus" NOT NULL,
  "isCutoffTied" BOOLEAN NOT NULL DEFAULT false,
  "advancedToRoundId" TEXT,
  "advancedAtUtc" TIMESTAMPTZ,
  "notes" TEXT,

  CONSTRAINT "TeamQualificationRecord_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TeamQualificationRecord_decisionId_teamId_key" UNIQUE ("decisionId", "teamId"),
  CONSTRAINT "TeamQualificationRecord_decisionId_fkey" FOREIGN KEY ("decisionId") REFERENCES "RoundQualificationDecision"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TeamQualificationRecord_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "TeamQualificationRecord_teamId_idx" ON "TeamQualificationRecord"("teamId");

-- 5. Engine CHECK Constraints
ALTER TABLE "RoundQualificationPolicy" DROP CONSTRAINT IF EXISTS "check_top_n_positive";
ALTER TABLE "RoundQualificationPolicy" ADD CONSTRAINT "check_top_n_positive" CHECK ("topN" IS NULL OR "topN" > 0);

ALTER TABLE "RoundQualificationPolicy" DROP CONSTRAINT IF EXISTS "check_percentage_threshold_range";
ALTER TABLE "RoundQualificationPolicy" ADD CONSTRAINT "check_percentage_threshold_range" CHECK ("percentageThreshold" IS NULL OR ("percentageThreshold" >= 0 AND "percentageThreshold" <= 100));

ALTER TABLE "RoundQualificationPolicy" DROP CONSTRAINT IF EXISTS "check_score_threshold_non_negative";
ALTER TABLE "RoundQualificationPolicy" ADD CONSTRAINT "check_score_threshold_non_negative" CHECK ("scoreThreshold" IS NULL OR "scoreThreshold" >= 0);
