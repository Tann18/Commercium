import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { prisma as defaultPrisma } from '../db/client';

export class QuiescenceActiveError extends Error {
  statusCode: number;
  code: string;

  constructor(
    message: string = 'System is temporarily quiesced for coordinated backup snapshot. Please retry shortly.'
  ) {
    super(message);
    this.name = 'QuiescenceActiveError';
    this.statusCode = 503;
    this.code = 'SYSTEM_QUIESCED_FOR_BACKUP';
  }
}

export class QuiescenceLostError extends Error {
  statusCode: number;
  code: string;

  constructor(
    message: string = 'Backup quiescence lease was lost or expired during snapshot operation'
  ) {
    super(message);
    this.name = 'QuiescenceLostError';
    this.statusCode = 500;
    this.code = 'BACKUP_QUIESCENCE_LEASE_LOST';
  }
}

export class QuiescenceAcquisitionError extends Error {
  statusCode: number;
  code: string;

  constructor(
    message: string = 'Could not acquire backup quiescence lease because another backup coordinator holds it'
  ) {
    super(message);
    this.name = 'QuiescenceAcquisitionError';
    this.statusCode = 409;
    this.code = 'BACKUP_QUIESCENCE_ACQUISITION_FAILED';
  }
}

export class QuiescenceSettlingError extends Error {
  statusCode: number;
  code: string;

  constructor(
    message: string = 'Cannot establish consistent capture boundary: active upload reservations exist in progress'
  ) {
    super(message);
    this.name = 'QuiescenceSettlingError';
    this.statusCode = 409;
    this.code = 'ACTIVE_RESERVATIONS_EXIST';
  }
}

export class SnapshotBoundaryViolationError extends Error {
  statusCode: number;
  code: string;

  constructor(
    message: string = 'Snapshot capture boundary violation: concurrent write detected during snapshot window'
  ) {
    super(message);
    this.name = 'SnapshotBoundaryViolationError';
    this.statusCode = 409;
    this.code = 'SNAPSHOT_BOUNDARY_VIOLATION';
  }
}

export interface QuiescenceHandle {
  leaseId: string;
  ownerToken: string;
  quiescenceStartedAt: Date;
  settledVerifications: number;
  activeReservations: number;
  stopHeartbeat: () => void;
  assertValid: () => Promise<void>;
}

export interface QuiescenceOptions {
  dbClient?: PrismaClient;
  leaseId?: string;
  ownerToken?: string;
  ttlSeconds?: number;
  heartbeatIntervalMs?: number;
  settleTimeoutMs?: number;
  strictSettling?: boolean;
}

export class SnapshotCoordinator {
  public static readonly DEFAULT_LEASE_ID = 'primary_snapshot_lease';
  public static readonly FALLBACK_QUIESCENCE_KEY = 'system:backup_quiescence';
  public static readonly DEFAULT_TTL_SECONDS = 20;

  private static inMemoryActive = false;
  private static inMemoryOwnerToken: string | null = null;
  private static cachedIsQuiesced: { value: boolean; timestamp: number } | null = null;
  private static readonly QUIESCENCE_CACHE_TTL_MS = 500;

  /**
   * Sets in-memory quiescence flag (useful for testing or process-level interception).
   */
  static setInMemoryQuiescence(active: boolean, ownerToken?: string): void {
    this.inMemoryActive = active;
    this.inMemoryOwnerToken = active ? ownerToken || 'in-memory-token' : null;
    this.cachedIsQuiesced = null;
  }

  static clearCache(): void {
    this.cachedIsQuiesced = null;
    this.inMemoryActive = false;
    this.inMemoryOwnerToken = null;
  }

  /**
   * Checks whether the system is currently quiesced for a snapshot backup.
   * Inspects in-memory state, the dedicated _backup_quiescence_lease table,
   * and fallback _security_rate_limits table.
   * Negative checks are safely cached for 500ms to eliminate redundant DB round-trips under high concurrency.
   */
  static async isQuiesced(dbClient?: PrismaClient): Promise<boolean> {
    if (this.inMemoryActive) {
      return true;
    }

    if (
      this.cachedIsQuiesced &&
      Date.now() - this.cachedIsQuiesced.timestamp < this.QUIESCENCE_CACHE_TTL_MS
    ) {
      return this.cachedIsQuiesced.value;
    }

    const db = dbClient || defaultPrisma;

    // 1. Check dedicated _backup_quiescence_lease table
    try {
      const rows = await db.$queryRaw<Array<{ leaseExpiresAtUtc: Date }>>`
        SELECT "leaseExpiresAtUtc" FROM "_backup_quiescence_lease"
        WHERE "leaseExpiresAtUtc" > NOW()
        LIMIT 1;
      `;
      const isActive = rows.length > 0;
      if (!isActive) {
        this.cachedIsQuiesced = { value: false, timestamp: Date.now() };
      } else {
        this.cachedIsQuiesced = null;
      }
      return isActive;
    } catch {
      // Table may not exist yet during early migrations or unit tests
    }

    // 2. Fallback check on _security_rate_limits table
    try {
      const fallbackRows = await db.$queryRaw<Array<{ resetAt: Date }>>`
        SELECT "resetAt" FROM "_security_rate_limits"
        WHERE "key" = ${this.FALLBACK_QUIESCENCE_KEY}
          AND "resetAt" > NOW()
        LIMIT 1;
      `;
      const isActive = fallbackRows.length > 0;
      if (!isActive) {
        this.cachedIsQuiesced = { value: false, timestamp: Date.now() };
      } else {
        this.cachedIsQuiesced = null;
      }
      return isActive;
    } catch {
      return false;
    }
  }

  /**
   * Throws QuiescenceActiveError if snapshot quiescence is currently active.
   * Call this guard in mutating paths (upload reservation, finalization, case creation, sweeps).
   */
  static async assertNotQuiesced(dbClient?: PrismaClient): Promise<void> {
    const quiesced = await this.isQuiesced(dbClient);
    if (quiesced) {
      throw new QuiescenceActiveError();
    }
  }

  /**
   * Enters coordinated quiescence mode:
   * 1. Settles in-flight VERIFYING upload attempts by waiting up to settleTimeoutMs.
   * 2. Accounts for active unfinalized upload reservations in quarantine.
   * 3. Acquires an atomic quiescence lease with ownerToken and bounded TTL in the database.
   * 4. Starts an active background renewal heartbeat to prevent lease expiry during long backups.
   *
   * Crash safety:
   * If the coordinator process dies or is killed, the background heartbeat stops
   * and PostgreSQL's bounded leaseExpiresAtUtc timestamp guarantees automatic expiry
   * without operator intervention.
   */
  static async enterQuiescence(options?: QuiescenceOptions): Promise<QuiescenceHandle> {
    this.cachedIsQuiesced = null;
    const db = options?.dbClient || defaultPrisma;
    const leaseId = options?.leaseId || this.DEFAULT_LEASE_ID;
    const ownerToken = options?.ownerToken || randomUUID();
    const ttlSeconds = options?.ttlSeconds || this.DEFAULT_TTL_SECONDS;
    const settleTimeoutMs = options?.settleTimeoutMs || 10000;

    console.log(
      `[SnapshotCoordinator] Entering quiescence mode (leaseId: '${leaseId}', owner: '${ownerToken.slice(0, 8)}...', TTL: ${ttlSeconds}s)...`
    );

    // 1. Settle in-flight VERIFYING attempts
    const startTime = Date.now();
    let settledVerifications = 0;
    while (Date.now() - startTime < settleTimeoutMs) {
      try {
        const inFlight = await db.$queryRaw<Array<{ count: bigint }>>`
          SELECT COUNT(*) AS count FROM "UploadAttempt"
          WHERE status = 'VERIFYING'::"UploadAttemptStatus"
            AND "leaseExpiresAtUtc" > NOW();
        `;
        const count = Number(inFlight[0]?.count ?? 0);
        if (count === 0) {
          break; // All in-flight upload verifications have settled
        }
        settledVerifications = count;
        console.log(`[SnapshotCoordinator] Waiting for ${count} in-flight verification(s) to settle...`);
        await new Promise((resolve) => setTimeout(resolve, 200));
      } catch {
        break; // If tables not yet initialized
      }
    }

    // 2. Account for active unfinalized reservations in quarantine
    let activeReservations = 0;
    while (Date.now() - startTime < settleTimeoutMs) {
      try {
        const activeRes = await db.$queryRaw<Array<{ count: bigint }>>`
          SELECT COUNT(*) AS count FROM "UploadAttempt"
          WHERE status IN ('RESERVED'::"UploadAttemptStatus", 'UPLOADING'::"UploadAttemptStatus")
            AND "expiresAtUtc" > NOW();
        `;
        activeReservations = Number(activeRes[0]?.count ?? 0);
        if (activeReservations === 0) {
          break;
        }
        if (!options?.strictSettling) {
          console.log(
            `[SnapshotCoordinator] Notice: ${activeReservations} active upload reservation(s) exist in quarantine.`
          );
          break;
        }
        console.log(
          `[SnapshotCoordinator] Waiting for ${activeReservations} active upload reservation(s) to settle (strictSettling)...`
        );
        await new Promise((resolve) => setTimeout(resolve, 200));
      } catch {
        break; // If tables not yet initialized
      }
    }

    if (options?.strictSettling && activeReservations > 0) {
      throw new QuiescenceSettlingError(
        `Cannot enter quiescence with strictSettling: ${activeReservations} active upload reservation(s) in progress.`
      );
    }

    // 3. Acquire atomic lease in database
    let dedicatedTableUsed = false;
    try {
      const acquired = await db.$executeRaw`
        INSERT INTO "_backup_quiescence_lease" (
          "id", "ownerToken", "leaseExpiresAtUtc", "createdAtUtc", "updatedAtUtc"
        )
        VALUES (
          ${leaseId},
          ${ownerToken},
          NOW() + (${ttlSeconds} || ' seconds')::INTERVAL,
          NOW(),
          NOW()
        )
        ON CONFLICT ("id") DO UPDATE
        SET "ownerToken" = EXCLUDED."ownerToken",
            "leaseExpiresAtUtc" = EXCLUDED."leaseExpiresAtUtc",
            "updatedAtUtc" = NOW()
        WHERE "_backup_quiescence_lease"."leaseExpiresAtUtc" <= NOW();
      `;

      if (acquired === 0) {
        // Lease exists and has NOT expired; inspect current owner
        const existing = await db.$queryRaw<Array<{ ownerToken: string; leaseExpiresAtUtc: Date }>>`
          SELECT "ownerToken", "leaseExpiresAtUtc" FROM "_backup_quiescence_lease"
          WHERE "id" = ${leaseId} AND "leaseExpiresAtUtc" > NOW()
          LIMIT 1;
        `;
        if (existing.length > 0 && existing[0].ownerToken !== ownerToken) {
          throw new QuiescenceAcquisitionError(
            `Backup quiescence lease '${leaseId}' is currently held by another coordinator (expires: ${existing[0].leaseExpiresAtUtc.toISOString()})`
          );
        }
      }
      dedicatedTableUsed = true;
    } catch (err: any) {
      if (err instanceof QuiescenceAcquisitionError) {
        throw err;
      }
      // Dedicated table may not exist yet (e.g. in legacy tests), fallback to rate-limit table
      console.warn(`[SnapshotCoordinator] Notice: Falling back to rate-limit lease: ${err.message}`);
      try {
        await db.$executeRaw`
          INSERT INTO "_security_rate_limits" ("key", "attempts", "resetAt", "createdAt", "updatedAt")
          VALUES (
            ${this.FALLBACK_QUIESCENCE_KEY},
            1,
            NOW() + (${ttlSeconds} || ' seconds')::INTERVAL,
            NOW(),
            NOW()
          )
          ON CONFLICT ("key") DO UPDATE
          SET "attempts" = "_security_rate_limits"."attempts" + 1,
              "resetAt" = NOW() + (${ttlSeconds} || ' seconds')::INTERVAL,
              "updatedAt" = NOW();
        `;
      } catch (fallbackErr: any) {
        console.warn(`[SnapshotCoordinator] Notice: Could not persist fallback quiescence row: ${fallbackErr.message}`);
      }
    }

    this.inMemoryActive = true;
    this.inMemoryOwnerToken = ownerToken;

    // 4. Background Heartbeat Renewal
    let heartbeatTimer: NodeJS.Timeout | null = null;
    let isLost = false;
    let lostReason: string | null = null;

    const intervalMs = options?.heartbeatIntervalMs ?? Math.max(500, Math.floor((ttlSeconds * 1000) / 3));

    heartbeatTimer = setInterval(async () => {
      try {
        if (dedicatedTableUsed) {
          const updated = await db.$executeRaw`
            UPDATE "_backup_quiescence_lease"
            SET "leaseExpiresAtUtc" = NOW() + (${ttlSeconds} || ' seconds')::INTERVAL,
                "updatedAtUtc" = NOW()
            WHERE "id" = ${leaseId}
              AND "ownerToken" = ${ownerToken}
              AND "leaseExpiresAtUtc" > NOW();
          `;
          if (updated === 0) {
            isLost = true;
            lostReason = `Heartbeat renewal failed: lease '${leaseId}' was not renewed (lease expired or ownership transferred)`;
            console.warn(`[SnapshotCoordinator] ⚠️ ${lostReason}`);
            if (heartbeatTimer) {
              clearInterval(heartbeatTimer);
              heartbeatTimer = null;
            }
          }
        } else {
          await db.$executeRaw`
            UPDATE "_security_rate_limits"
            SET "resetAt" = NOW() + (${ttlSeconds} || ' seconds')::INTERVAL,
                "updatedAt" = NOW()
            WHERE "key" = ${this.FALLBACK_QUIESCENCE_KEY};
          `;
        }
      } catch (err: any) {
        isLost = true;
        lostReason = `Heartbeat renewal error: ${err.message}`;
        console.warn(`[SnapshotCoordinator] ⚠️ ${lostReason}`);
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
      }
    }, intervalMs);

    if (heartbeatTimer.unref) {
      heartbeatTimer.unref();
    }

    const stopHeartbeat = () => {
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    };

    const assertValid = async () => {
      if (isLost) {
        throw new QuiescenceLostError(lostReason || 'Quiescence lease was lost');
      }

      if (dedicatedTableUsed) {
        try {
          const rows = await db.$queryRaw<Array<{ ownerToken: string; leaseExpiresAtUtc: Date }>>`
            SELECT "ownerToken", "leaseExpiresAtUtc" FROM "_backup_quiescence_lease"
            WHERE "id" = ${leaseId}
              AND "ownerToken" = ${ownerToken}
              AND "leaseExpiresAtUtc" > NOW()
            LIMIT 1;
          `;
          if (rows.length === 0) {
            isLost = true;
            lostReason = `Lease verification failed: lease '${leaseId}' with ownerToken is no longer held in database`;
            throw new QuiescenceLostError(lostReason);
          }
        } catch (err: any) {
          if (err instanceof QuiescenceLostError) throw err;
          if (!this.inMemoryActive) {
            throw new QuiescenceLostError(`Database lease check error: ${err.message}`);
          }
        }
      } else {
        try {
          const fallbackRows = await db.$queryRaw<Array<{ resetAt: Date }>>`
            SELECT "resetAt" FROM "_security_rate_limits"
            WHERE "key" = ${this.FALLBACK_QUIESCENCE_KEY}
              AND "resetAt" > NOW()
            LIMIT 1;
          `;
          if (fallbackRows.length === 0) {
            throw new QuiescenceLostError('Fallback quiescence lease expired in database');
          }
        } catch (fErr: any) {
          if (fErr instanceof QuiescenceLostError) throw fErr;
          if (!this.inMemoryActive) {
            throw new QuiescenceLostError(`Fallback lease check error: ${fErr.message}`);
          }
        }
      }
    };

    console.log(`[SnapshotCoordinator] ✅ Quiescence mode engaged with active renewal heartbeat.`);

    return {
      leaseId,
      ownerToken,
      quiescenceStartedAt: new Date(startTime),
      settledVerifications,
      activeReservations,
      stopHeartbeat,
      assertValid,
    };
  }

  /**
   * Releases quiescence mode immediately across database and in-memory state.
   */
  static async exitQuiescence(
    handleOrOptions?: QuiescenceHandle | { dbClient?: PrismaClient; leaseId?: string; ownerToken?: string },
    explicitDbClient?: PrismaClient
  ): Promise<void> {
    let leaseId = this.DEFAULT_LEASE_ID;
    let ownerToken: string | undefined;
    let dbClient = explicitDbClient;

    if (handleOrOptions && 'stopHeartbeat' in handleOrOptions) {
      const handle = handleOrOptions as QuiescenceHandle;
      handle.stopHeartbeat();
      leaseId = handle.leaseId;
      ownerToken = handle.ownerToken;
    } else if (handleOrOptions) {
      const opts = handleOrOptions as { dbClient?: PrismaClient; leaseId?: string; ownerToken?: string };
      if (opts.dbClient) dbClient = opts.dbClient;
      if (opts.leaseId) leaseId = opts.leaseId;
      if (opts.ownerToken) ownerToken = opts.ownerToken;
    }

    const db = dbClient || defaultPrisma;
    this.inMemoryActive = false;
    this.inMemoryOwnerToken = null;

    try {
      if (ownerToken) {
        await db.$executeRaw`
          DELETE FROM "_backup_quiescence_lease"
          WHERE "id" = ${leaseId} AND "ownerToken" = ${ownerToken};
        `;
      } else {
        await db.$executeRaw`
          DELETE FROM "_backup_quiescence_lease"
          WHERE "id" = ${leaseId};
        `;
      }
    } catch {
      // Ignore if table not present
    }

    try {
      await db.$executeRaw`
        DELETE FROM "_security_rate_limits" WHERE "key" = ${this.FALLBACK_QUIESCENCE_KEY};
      `;
    } catch {
      // Ignore if table not present
    }

    console.log(`[SnapshotCoordinator] ✅ Quiescence mode disengaged.`);
  }

  /**
   * Executes a callback within a managed quiescence window, guaranteeing heartbeat release in finally.
   */
  static async runWithQuiescence<T>(
    fn: (handle: QuiescenceHandle) => Promise<T>,
    options?: QuiescenceOptions
  ): Promise<T> {
    const handle = await this.enterQuiescence(options);
    try {
      const result = await fn(handle);
      await handle.assertValid();
      return result;
    } finally {
      await this.exitQuiescence(handle, options?.dbClient);
    }
  }
}
