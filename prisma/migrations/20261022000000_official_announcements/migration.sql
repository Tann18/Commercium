-- Migration: 20261022000000_official_announcements
-- Package: Official Announcements End-to-End

-- 1. Create Enums
DO $$ BEGIN
  CREATE TYPE "AnnouncementStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- 2. Create Table: Announcement
CREATE TABLE IF NOT EXISTS "Announcement" (
  "id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "status" "AnnouncementStatus" NOT NULL DEFAULT 'DRAFT',
  "authorUserId" TEXT NOT NULL,
  "roomId" TEXT,
  "roundId" TEXT,
  "publishedAtUtc" TIMESTAMPTZ,
  "publishedByUserId" TEXT,
  "scheduledForUtc" TIMESTAMPTZ,
  "archivedAtUtc" TIMESTAMPTZ,
  "archivedByUserId" TEXT,
  "createdAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "Announcement_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Announcement_authorUserId_fkey" FOREIGN KEY ("authorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Announcement_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "EventRoom"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Announcement_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "Round"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Announcement_publishedByUserId_fkey" FOREIGN KEY ("publishedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "Announcement_archivedByUserId_fkey" FOREIGN KEY ("archivedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- 3. Indexes
CREATE INDEX IF NOT EXISTS "Announcement_status_publishedAtUtc_idx" ON "Announcement"("status", "publishedAtUtc");
CREATE INDEX IF NOT EXISTS "Announcement_roomId_roundId_status_idx" ON "Announcement"("roomId", "roundId", "status");
CREATE INDEX IF NOT EXISTS "Announcement_scheduledForUtc_status_idx" ON "Announcement"("scheduledForUtc", "status");

-- 4. Check Constraints
ALTER TABLE "Announcement" DROP CONSTRAINT IF EXISTS "check_announcement_round_requires_room";
ALTER TABLE "Announcement" ADD CONSTRAINT "check_announcement_round_requires_room" CHECK ("roundId" IS NULL OR "roomId" IS NOT NULL);

ALTER TABLE "Announcement" DROP CONSTRAINT IF EXISTS "check_announcement_title_length";
ALTER TABLE "Announcement" ADD CONSTRAINT "check_announcement_title_length" CHECK (char_length(trim("title")) >= 3 AND char_length("title") <= 200);

ALTER TABLE "Announcement" DROP CONSTRAINT IF EXISTS "check_announcement_body_length";
ALTER TABLE "Announcement" ADD CONSTRAINT "check_announcement_body_length" CHECK (char_length(trim("body")) >= 10 AND char_length("body") <= 10000);

ALTER TABLE "Announcement" DROP CONSTRAINT IF EXISTS "check_announcement_published_details";
ALTER TABLE "Announcement" ADD CONSTRAINT "check_announcement_published_details" CHECK ("status" <> 'PUBLISHED'::"AnnouncementStatus" OR ("publishedAtUtc" IS NOT NULL AND "publishedByUserId" IS NOT NULL));

ALTER TABLE "Announcement" DROP CONSTRAINT IF EXISTS "check_announcement_archived_details";
ALTER TABLE "Announcement" ADD CONSTRAINT "check_announcement_archived_details" CHECK ("status" <> 'ARCHIVED'::"AnnouncementStatus" OR ("archivedAtUtc" IS NOT NULL AND "archivedByUserId" IS NOT NULL));
