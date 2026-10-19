import { prisma } from '../db/client';
import { InMemoryJobQueue, QueueJob } from './redis';
import { PrismaClient, RoundStatus } from '@prisma/client';
import { SnapshotCoordinator } from '../backup/snapshot-coordinator';

export interface CaseReleaseJobData {
  caseDocumentId: string;
  roundId?: string;
  scheduledReleaseUtc?: string;
}

export interface CaseReleaseJobResult {
  status: 'RELEASED' | 'PENDING_RELEASE_TIME' | 'ALREADY_RELEASED' | 'NOT_FOUND' | 'REVOKED' | 'FAILED';
  released: boolean;
  caseDocumentId?: string;
  scheduledReleaseUtc?: Date;
  reason?: string;
  error?: string;
}

export interface SweepResults {
  releasedCount: number;
  processedCount: number;
  failedCount: number;
  skippedCount: number;
  errors: string[];
}

export class CaseReleaseWorker {
  private queue: InMemoryJobQueue;
  private db: PrismaClient;

  constructor(queue?: InMemoryJobQueue, db?: PrismaClient) {
    this.queue = queue || new InMemoryJobQueue();
    this.db = db || prisma;
  }

  getQueue(): InMemoryJobQueue {
    return this.queue;
  }

  /**
   * Schedules a case release job with delay
   */
  async scheduleReleaseJob(
    caseDocumentId: string,
    scheduledReleaseUtc: Date,
    roundId?: string
  ): Promise<QueueJob<CaseReleaseJobData>> {
    const delay = Math.max(0, scheduledReleaseUtc.getTime() - Date.now());
    return await this.queue.add<CaseReleaseJobData>(
      'release_case_document',
      {
        caseDocumentId,
        roundId,
        scheduledReleaseUtc: scheduledReleaseUtc.toISOString(),
      },
      { delay }
    );
  }

  /**
   * Processes a single case document release with trusted server-side time and idempotency.
   * Guarantees atomic row-level lock and prevents duplicate releases or audit entries.
   */
  async processReleaseJob(data: CaseReleaseJobData): Promise<CaseReleaseJobResult> {
    // Quiescence Guard: defer release while snapshot backup is active
    if (await SnapshotCoordinator.isQuiesced(this.db)) {
      return {
        status: 'PENDING_RELEASE_TIME',
        released: false,
        reason: 'System is temporarily quiesced for snapshot backup; release deferred',
      };
    }

    const { caseDocumentId } = data;

    const caseDoc = await this.db.caseDocument.findUnique({
      where: { id: caseDocumentId },
      include: { round: true },
    });

    if (!caseDoc) {
      return { status: 'NOT_FOUND', released: false, reason: 'Case document does not exist' };
    }

    if (caseDoc.isRevoked) {
      return { status: 'REVOKED', released: false, reason: 'Case document has been revoked' };
    }

    // 1. Strict Server-Side Time Verification
    // Delayed or early execution must never release early
    const now = new Date();
    if (now.getTime() < caseDoc.scheduledReleaseUtc.getTime()) {
      return {
        status: 'PENDING_RELEASE_TIME',
        released: false,
        caseDocumentId: caseDoc.id,
        scheduledReleaseUtc: caseDoc.scheduledReleaseUtc,
        reason: 'Current server time has not reached scheduled release time',
      };
    }

    // 2. Idempotency Check: Do not duplicate release effects or audit logs
    if (caseDoc.releasedAtUtc) {
      return {
        status: 'ALREADY_RELEASED',
        released: true,
        caseDocumentId: caseDoc.id,
        scheduledReleaseUtc: caseDoc.scheduledReleaseUtc,
      };
    }

    // 3. Atomic release transition and audit log serialization via row-level locking
    try {
      return await this.db.$transaction(async (tx) => {
        // Re-verify with row lock in transaction
        const locked = await tx.$queryRaw<Array<{ id: string; releasedAtUtc: Date | null }>>`
          SELECT id, "releasedAtUtc" FROM "CaseDocument" WHERE id = ${caseDocumentId} FOR UPDATE;
        `;
        if (!locked || locked.length === 0) {
          return { status: 'NOT_FOUND', released: false, reason: 'Case document not found in locked state' };
        }
        if (locked[0].releasedAtUtc) {
          return {
            status: 'ALREADY_RELEASED',
            released: true,
            caseDocumentId: caseDoc.id,
          };
        }

        await tx.caseDocument.update({
          where: { id: caseDocumentId },
          data: { releasedAtUtc: now },
        });

        // If round is in DRAFT, transition round to RELEASED (checked atomically within transaction)
        const currentRound = await tx.round.findUnique({
          where: { id: caseDoc.roundId },
          select: { id: true, status: true },
        });

        if (currentRound && currentRound.status === RoundStatus.DRAFT) {
          await tx.round.update({
            where: { id: caseDoc.roundId },
            data: { status: RoundStatus.RELEASED },
          });

          await tx.$queryRaw`
            SELECT * FROM append_audit_log_entry(
              NULL,
              'system_scheduler',
              'ADMIN'::"Role",
              'AUTO_TRANSITION_ROUND_RELEASED',
              'Round',
              ${caseDoc.roundId},
              ${JSON.stringify({ status: RoundStatus.DRAFT })}::JSONB,
              ${JSON.stringify({ status: RoundStatus.RELEASED })}::JSONB,
              'Automated round release upon case document release time arrival',
              '127.0.0.1'
            );
          `;
        }

        // Cryptographic audit log for case release
        await tx.$queryRaw`
          SELECT * FROM append_audit_log_entry(
            NULL,
            'system_scheduler',
            'ADMIN'::"Role",
            'RELEASE_CASE_DOCUMENT',
            'CaseDocument',
            ${caseDocumentId},
            NULL,
            ${JSON.stringify({
              releasedAtUtc: now.toISOString(),
              scheduledReleaseUtc: caseDoc.scheduledReleaseUtc.toISOString(),
            })}::JSONB,
            'Automated case document release triggered by server time arrival',
            '127.0.0.1'
          );
        `;

        return {
          status: 'RELEASED',
          released: true,
          caseDocumentId: caseDoc.id,
          scheduledReleaseUtc: caseDoc.scheduledReleaseUtc,
        };
      });
    } catch (err: any) {
      return {
        status: 'FAILED',
        released: false,
        caseDocumentId,
        error: err.message || 'Database error during case release transaction',
      };
    }
  }

  /**
   * Processes all currently due jobs from the registered queue
   */
  async processDueQueueJobs(currentTimeMs?: number): Promise<{ processed: number; released: number; skipped: number; failed: number }> {
    const dueJobs = await this.queue.getDueJobs(currentTimeMs);
    let released = 0;
    let skipped = 0;
    let failed = 0;

    for (const job of dueJobs) {
      try {
        const result = await this.processReleaseJob(job.data);
        if (result.status === 'RELEASED') {
          released++;
          await this.queue.markCompleted(job.id);
        } else if (result.status === 'ALREADY_RELEASED') {
          skipped++;
          await this.queue.markCompleted(job.id);
        } else if (result.status === 'PENDING_RELEASE_TIME') {
          skipped++;
          // Do not mark completed; leave for when release time actually arrives
        } else {
          failed++;
          await this.queue.markFailed(job.id, result.reason || result.error || 'Unknown error');
        }
      } catch (err: any) {
        failed++;
        await this.queue.markFailed(job.id, err.message);
      }
    }

    return { processed: dueJobs.length, released, skipped, failed };
  }

  /**
   * Periodic scheduler sweep: processes all pending case releases in PostgreSQL whose scheduled time has arrived.
   * This provides durable recovery across application restarts even if in-memory queue was reset.
   * PostgreSQL remains the authoritative, permanent source of pending release state.
   */
  async sweepPendingReleases(): Promise<SweepResults> {
    // Quiescence Guard: defer sweep while snapshot backup is active
    if (await SnapshotCoordinator.isQuiesced(this.db)) {
      return {
        releasedCount: 0,
        processedCount: 0,
        failedCount: 0,
        skippedCount: 0,
        errors: ['System is temporarily quiesced for snapshot backup'],
      };
    }

    const now = new Date();
    const pending = await this.db.caseDocument.findMany({
      where: {
        isRevoked: false,
        releasedAtUtc: null,
        scheduledReleaseUtc: { lte: now },
      },
      select: { id: true, roundId: true },
      orderBy: { scheduledReleaseUtc: 'asc' },
    });

    let releasedCount = 0;
    let skippedCount = 0;
    let failedCount = 0;
    const errors: string[] = [];

    for (const doc of pending) {
      try {
        const res = await this.processReleaseJob({ caseDocumentId: doc.id, roundId: doc.roundId });
        if (res.released && res.status === 'RELEASED') {
          releasedCount++;
        } else if (res.status === 'ALREADY_RELEASED' || res.status === 'PENDING_RELEASE_TIME') {
          skippedCount++;
        } else if (res.status === 'FAILED') {
          failedCount++;
          if (res.error) errors.push(`Case ${doc.id}: ${res.error}`);
        }
      } catch (err: any) {
        failedCount++;
        errors.push(`Case ${doc.id}: ${err.message || 'Unknown error'}`);
      }
    }

    return {
      releasedCount,
      processedCount: pending.length,
      failedCount,
      skippedCount,
      errors,
    };
  }
}

/**
 * Singleton CaseScheduler managing runtime lifecycle, queue registration, and background sweeps.
 */
export class CaseScheduler {
  private static instance: CaseReleaseWorker | null = null;
  private static runnerInterval: NodeJS.Timeout | null = null;
  private static activeSweepPromise: Promise<any> | null = null;

  static getWorker(): CaseReleaseWorker {
    if (!this.instance) {
      this.instance = new CaseReleaseWorker();
    }
    return this.instance;
  }

  static getQueue(): InMemoryJobQueue {
    return this.getWorker().getQueue();
  }

  /**
   * Called when a case document is created or rescheduled
   */
  static async scheduleCaseRelease(
    caseDocumentId: string,
    scheduledReleaseUtc: Date,
    roundId?: string
  ): Promise<QueueJob<CaseReleaseJobData>> {
    return await this.getWorker().scheduleReleaseJob(caseDocumentId, scheduledReleaseUtc, roundId);
  }

  /**
   * Executes due queue jobs and database sweep in one combined runtime cycle
   */
  static async runFullReleaseCycle(currentTimeMs?: number) {
    if (this.activeSweepPromise) {
      // Return active in-flight cycle rather than launching overlapping concurrent sweep in same process
      return await this.activeSweepPromise;
    }

    this.activeSweepPromise = (async () => {
      const worker = this.getWorker();
      const queueResults = await worker.processDueQueueJobs(currentTimeMs);
      const sweepResults = await worker.sweepPendingReleases();
      return {
        queueResults,
        sweepResults,
        totalReleased: queueResults.released + sweepResults.releasedCount,
      };
    })();

    try {
      return await this.activeSweepPromise;
    } finally {
      this.activeSweepPromise = null;
    }
  }

  /**
   * Starts periodic background sweep runner in the application runtime (runs without browser)
   */
  static startBackgroundRunner(intervalMs: number = 5000): void {
    if (this.runnerInterval) return;

    this.runnerInterval = setInterval(async () => {
      try {
        await this.runFullReleaseCycle();
      } catch (err) {
        console.error('[CaseScheduler] Background sweep cycle error:', err);
      }
    }, intervalMs);

    // Unref timer so it does not block Node process termination if idle
    if (this.runnerInterval.unref) {
      this.runnerInterval.unref();
    }
  }

  /**
   * Stops periodic background sweep runner
   */
  static stopBackgroundRunner(): void {
    if (this.runnerInterval) {
      clearInterval(this.runnerInterval);
      this.runnerInterval = null;
    }
  }

  /**
   * Awaits any active in-flight sweep to finish before shutting down
   */
  static async waitForActiveSweep(): Promise<void> {
    if (this.activeSweepPromise) {
      try {
        await this.activeSweepPromise;
      } catch {
        // Ignore error on shutdown
      }
    }
  }

  /**
   * Reset scheduler state (used in tests)
   */
  static reset(): void {
    this.stopBackgroundRunner();
    if (this.instance) {
      this.instance.getQueue().clear();
    }
    this.instance = null;
    this.activeSweepPromise = null;
  }
}
