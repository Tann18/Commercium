-- CreateTable
CREATE TABLE "_backup_quiescence_lease" (
    "id" VARCHAR(64) NOT NULL,
    "ownerToken" VARCHAR(128) NOT NULL,
    "leaseExpiresAtUtc" TIMESTAMPTZ NOT NULL,
    "createdAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAtUtc" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "metadata" JSONB,

    CONSTRAINT "_backup_quiescence_lease_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idx_backup_quiescence_lease_expires" ON "_backup_quiescence_lease"("leaseExpiresAtUtc");
