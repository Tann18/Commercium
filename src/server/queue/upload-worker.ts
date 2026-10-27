import { prisma } from '../db/client';
import { UploadStateMachine } from '../upload/state-machine';
import { S3StorageDriver } from '../storage/s3-driver';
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

export class UploadQueueWorker {
  private stateMachine: UploadStateMachine;
  private storageDriver: S3StorageDriver;
  private db: PrismaClient;

  constructor(driver?: S3StorageDriver, db?: PrismaClient) {
    this.db = db || prisma;
    this.storageDriver = driver || new S3StorageDriver();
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
   */
  async sweepOrphanedQuarantineObjects(
    quarantineBucket: string,
    minAgeMinutes: number = 15,
    limit: number = 100
  ): Promise<{ sweptCount: number; failedCount: number }> {
    await SnapshotCoordinator.assertNotQuiesced(this.db);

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
      },
      take: limit,
      orderBy: { createdAtUtc: 'asc' },
    });

    let sweptCount = 0;
    let failedCount = 0;

    for (const attempt of terminalAttempts) {
      try {
        await this.storageDriver.deleteObject(quarantineBucket, attempt.quarantineKey);
        sweptCount++;
      } catch (err: any) {
        if (err?.name === 'NoSuchKey' || err?.code === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404) {
          // Already cleaned up, normal case
        } else {
          failedCount++;
          console.warn(
            `[UploadQueueWorker] Failed to purge quarantine object ${attempt.quarantineKey}:`,
            err?.message || err
          );
        }
      }
    }

    return { sweptCount, failedCount };
  }
}
