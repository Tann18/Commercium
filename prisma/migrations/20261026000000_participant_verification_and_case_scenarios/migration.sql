-- Migration: 20261026000000_participant_verification_and_case_scenarios
-- Package: Coordinator Desk Verification & Case Scenarios Extension

-- 1. Alter CaseDocument table
ALTER TABLE "CaseDocument" ADD COLUMN IF NOT EXISTS "scenarioType" TEXT NOT NULL DEFAULT 'PRIMARY';
ALTER TABLE "CaseDocument" ADD COLUMN IF NOT EXISTS "sequenceOrder" INTEGER NOT NULL DEFAULT 1;

-- 2. Create ParticipantLoginVerification table
CREATE TABLE IF NOT EXISTS "ParticipantLoginVerification" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "roomId" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "expiresAtUtc" TIMESTAMPTZ NOT NULL,
  "usedAtUtc" TIMESTAMPTZ,
  "ipAddress" TEXT NOT NULL DEFAULT '127.0.0.1',
  "createdAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ParticipantLoginVerification_pkey" PRIMARY KEY ("id")
);

-- 3. Foreign Keys
DO $$ BEGIN
  ALTER TABLE "ParticipantLoginVerification" ADD CONSTRAINT "ParticipantLoginVerification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  ALTER TABLE "ParticipantLoginVerification" ADD CONSTRAINT "ParticipantLoginVerification_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "EventRoom"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- 4. Indexes
CREATE INDEX IF NOT EXISTS "ParticipantLoginVerification_userId_code_idx" ON "ParticipantLoginVerification"("userId", "code");
CREATE INDEX IF NOT EXISTS "ParticipantLoginVerification_roomId_usedAtUtc_idx" ON "ParticipantLoginVerification"("roomId", "usedAtUtc");
CREATE INDEX IF NOT EXISTS "ParticipantLoginVerification_expiresAtUtc_idx" ON "ParticipantLoginVerification"("expiresAtUtc");
