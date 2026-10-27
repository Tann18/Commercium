/**
 * Dedicated Background Case Release Worker Daemon
 * Continuously polls and sweeps PostgreSQL for due, unreleased case documents.
 * Ensures durable execution independently of web traffic or browser sessions.
 */
import { CaseScheduler } from '../src/server/queue/case-worker';
import { UploadQueueWorker } from '../src/server/queue/upload-worker';
import { prisma } from '../src/server/db/client';

const intervalMs = process.env.CASE_SWEEP_INTERVAL_MS
  ? parseInt(process.env.CASE_SWEEP_INTERVAL_MS, 10)
  : 5000;

let isRunning = true;
let sweepCount = 0;

console.log('================================================================');
console.log('  Commercium v2.0 — Dedicated Case Release Worker Daemon');
console.log(`  Interval: ${intervalMs}ms | Engine: PostgreSQL 16 row-locked`);
console.log('================================================================');

async function runSweepLoop() {
  while (isRunning) {
    try {
      sweepCount++;
      const cycleResult = await CaseScheduler.runFullReleaseCycle();
      if (cycleResult.totalReleased > 0) {
        console.log(
          `[CaseWorker #${sweepCount}] Released ${cycleResult.totalReleased} case documents (Queue: ${cycleResult.queueResults.released}, DB Sweep: ${cycleResult.sweepResults.releasedCount})`
        );
      }
      if (cycleResult.sweepResults.failedCount > 0) {
        console.error(
          `[CaseWorker #${sweepCount}] Encountered ${cycleResult.sweepResults.failedCount} failed releases:`,
          cycleResult.sweepResults.errors
        );
      }

      // Periodic quarantine and attempt sweep (roughly once per minute)
      if (sweepCount % 12 === 0) {
        try {
          const uploadWorker = new UploadQueueWorker();
          const quarantineBucket = process.env.S3_QUARANTINE_BUCKET || 'commercium-quarantine';
          const qResults = await uploadWorker.sweepOrphanedQuarantineObjects(quarantineBucket);
          if (qResults.sweptCount > 0 || qResults.failedCount > 0) {
            console.log(
              `[CaseWorker #${sweepCount}] Quarantine sweep: ${qResults.sweptCount} swept, ${qResults.alreadyCleanedCount} clean, ${qResults.failedCount} failed (${qResults.durationMs}ms)`
            );
          }
          await uploadWorker.sweepExpiredAttempts();
        } catch (qErr) {
          console.error(`[CaseWorker #${sweepCount}] Quarantine sweep error:`, qErr);
        }
      }
    } catch (err) {
      console.error(`[CaseWorker #${sweepCount}] Unhandled error during sweep cycle:`, err);
    }

    if (!isRunning) break;

    // Sleep between cycles
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

async function handleShutdown(signal: string) {
  console.log(`\n[CaseWorker] Received ${signal}. Initiating graceful shutdown...`);
  isRunning = false;

  try {
    CaseScheduler.stopBackgroundRunner();
    console.log('[CaseWorker] Awaiting in-flight database transactions...');
    await CaseScheduler.waitForActiveSweep();

    console.log('[CaseWorker] Disconnecting database pool...');
    await prisma.$disconnect();

    console.log('[CaseWorker] Graceful shutdown completed cleanly.');
    process.exit(0);
  } catch (err) {
    console.error('[CaseWorker] Error during shutdown:', err);
    process.exit(1);
  }
}

process.on('SIGTERM', () => handleShutdown('SIGTERM'));
process.on('SIGINT', () => handleShutdown('SIGINT'));

runSweepLoop().catch(async (err) => {
  console.error('[CaseWorker] Fatal daemon failure:', err);
  await prisma.$disconnect();
  process.exit(1);
});
