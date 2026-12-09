import { prisma } from '../db/client';
import { UploadStateMachine } from '../upload/state-machine';
import { S3StorageDriver } from '../storage/s3-driver';
import { getDefaultStorageDriver } from '../storage/default-driver';
import { PrismaClient, UploadAttemptStatus } from '@prisma/client';
import { SnapshotCoordinator } from '../backup/snapshot-coordinator';

export interface FinalizeJobData {
  attemptId: string;
  quarantineBucket: string;
  acceptedBucket: string;
  fileName: string;
  mimeType: string;
  isRecovery?: boolean;
  expectedChecksumSha256?: string;
}

export interface QuarantineSweepMetrics {
  sweptCount: number;
  failedCount: number;
  alreadyCleanedCount: number;
  totalCandidateCount: number;
  durationMs: number;
  errors: string[];
}

export class UploadQueueWorker {
  private stateMachine: UploadStateMachine;
  private storageDriver: S3StorageDriver;
  private db: PrismaClient;

  constructor(driver?: S3StorageDriver, db?: PrismaClient) {
    this.db = db || prisma;
    this.storageDriver = driver || getDefaultStorageDriver();
    this.stateMachine = new UploadStateMachine(this.storageDriver, this.db);
  }

  /**
   * Process a finalize job off the queue
   */
  async processFinalizeJob(data: FinalizeJobData) {
    return this.stateMachine.finalizeAttempt(data);
  }

  /**
   * Periodic sweep: marks abandoned expired attempts and reclaims stale leases
   */
  async sweepExpiredAttempts(staleThresholdMinutes: number = 120): Promise<{ expiredCount: number }> {
    // Quiescence Guard: do not mutate upload attempts while snapshot backup is active
    await SnapshotCoordinator.assertNotQuiesced(this.db);

    const cutoff = new Date(Date.now() - staleThresholdMinutes * 60 * 1000);

    const result = await this.db.uploadAttempt.updateMany({
      where: {
        status: {
          in: [UploadAttemptStatus.RESERVED, UploadAttemptStatus.UPLOADING, UploadAttemptStatus.VERIFYING],
        },
        expiresAtUtc: { lt: new Date() },
        createdAtUtc: { lt: cutoff },
      },
      data: {
        status: UploadAttemptStatus.EXPIRED,
        leaseToken: null,
        leaseExpiresAtUtc: null,
      },
    });

    return { expiredCount: result.count };
  }

  /**
   * Periodic reconciliation sweep: purges orphaned quarantine S3 objects for terminal
   * attempts (FINALIZED, EXPIRED, REJECTED, ABANDONED) created past the grace window.
   * Guarantees eventual cleanup recovery when post-commit fire-and-forget deletion encounters
   * transient network or worker termination failures.
   *
   * Eligible Statuses & Rationale:
   * 1. FINALIZED: The attempt succeeded; binary was copied to acceptedBucket under SubmissionVersion.acceptedObjectKey.
   *    If post-commit quarantine deletion failed or was postponed, the object at quarantineKey is an orphan.
   * 2. EXPIRED: The attempt lease expired without submission. Quarantine binary was never promoted.
   * 3. REJECTED: The attempt was rejected during inspection (MIME, deadline, OOXML structure). Orphaned in quarantine.
   * 4. ABANDONED: The attempt was superseded or abandoned before finalization.
   *
   * Ineligible Statuses:
   * - RESERVED, UPLOADING, VERIFYING: In-flight active attempts. Strictly protected and excluded from sweep.
   *
   * Safety Invariants:
   * 1. Target bucket is strictly quarantineBucket. Throws if quarantineBucket === acceptedBucket.
   * 2. Key must strictly begin with 'quarantine/'.
   * 3. Authoritative relationship check: never deletes if quarantineKey matches acceptedObjectKey.
   * 4. Idempotent: 404 / NoSuchKey errors are tracked as alreadyCleanedCount without failing.
   */
  async sweepOrphanedQuarantineObjects(
    quarantineBucket: string,
    minAgeMinutes: number = 15,
    limit: number = 100
  ): Promise<QuarantineSweepMetrics> {
    const startTime = Date.now();
    await SnapshotCoordinator.assertNotQuiesced(this.db);

    const acceptedBucket = process.env.S3_ACCEPTED_BUCKET || 'commercium-accepted';
    if (quarantineBucket === acceptedBucket) {
      throw new Error(
        `[UploadQueueWorker] Safety violation: quarantineBucket '${quarantineBucket}' matches acceptedBucket '${acceptedBucket}'. Aborting sweep.`
      );
    }

    const cutoff = new Date(Date.now() - minAgeMinutes * 60 * 1000);

    const terminalAttempts = await this.db.uploadAttempt.findMany({
      where: {
        status: {
          in: [
            UploadAttemptStatus.FINALIZED,
            UploadAttemptStatus.EXPIRED,
            UploadAttemptStatus.REJECTED,
            UploadAttemptStatus.ABANDONED,
          ],
        },
        createdAtUtc: { lt: cutoff },
      },
      select: {
        id: true,
        quarantineKey: true,
        status: true,
        submissionVersion: {
          select: {
            id: true,
            acceptedObjectKey: true,
          },
        },
      },
      take: limit,
      orderBy: { createdAtUtc: 'asc' },
    });

    let sweptCount = 0;
    let failedCount = 0;
    let alreadyCleanedCount = 0;
    const errors: string[] = [];

    for (const attempt of terminalAttempts) {
      // Safety guard 1: quarantine key must strictly conform to expected quarantine prefix
      if (!attempt.quarantineKey || !attempt.quarantineKey.startsWith('quarantine/')) {
        continue;
      }

      // Safety guard 2: verify authoritative separation - quarantineKey must never match acceptedObjectKey
      if (
        attempt.submissionVersion?.acceptedObjectKey &&
        attempt.submissionVersion.acceptedObjectKey === attempt.quarantineKey
      ) {
        const violationMsg = `[UploadQueueWorker] Invariant breach: attempt ${attempt.id} quarantineKey matches acceptedObjectKey (${attempt.quarantineKey}). Skipping.`;
        errors.push(violationMsg);
        console.error(violationMsg);
        continue;
      }

      try {
        await this.storageDriver.deleteObject(quarantineBucket, attempt.quarantineKey);
        sweptCount++;
      } catch (err: any) {
        if (
          err?.name === 'NoSuchKey' ||
          err?.code === 'NoSuchKey' ||
          err?.$metadata?.httpStatusCode === 404 ||
          err?.message?.includes('NoSuchKey')
        ) {
          alreadyCleanedCount++;
        } else {
          failedCount++;
          const errMsg = `[UploadQueueWorker] Failed to purge quarantine object ${attempt.quarantineKey}: ${err?.message || err}`;
          errors.push(errMsg);
          console.warn(errMsg);
        }
      }
    }

    return {
      sweptCount,
      failedCount,
      alreadyCleanedCount,
      totalCandidateCount: terminalAttempts.length,
      durationMs: Date.now() - startTime,
      errors,
    };
  }
}
