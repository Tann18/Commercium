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
  private db: PrismaClient;

  constructor(driver?: S3StorageDriver, db?: PrismaClient) {
    this.db = db || prisma;
    this.stateMachine = new UploadStateMachine(driver || new S3StorageDriver(), this.db);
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
}
