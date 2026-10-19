/**
 * Next.js Instrumentation Hook
 * Executes once on server startup when NEXT_RUNTIME === 'nodejs'
 * Starts the in-process background case release runner so due cases are released
 * without requiring any browser interaction.
 */

/**
 * Determines whether the in-process case release runner should start.
 * In production, defaults to FALSE to prevent duplicate background runners
 * across horizontally scaled web containers when a dedicated worker is configured.
 * In development, defaults to TRUE for developer convenience unless explicitly disabled.
 * In test, always disabled.
 */
export function shouldStartInProcessScheduler(
  env: Record<string, string | undefined> = process.env
): boolean {
  if (env.NODE_ENV === 'test') {
    return false;
  }

  const isProduction = env.NODE_ENV === 'production';
  const flag = env.ENABLE_IN_PROCESS_SCHEDULER;

  if (flag !== undefined) {
    return flag === 'true';
  }

  // Safe default: disabled in production, enabled in development
  return !isProduction;
}

export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    if (shouldStartInProcessScheduler(process.env)) {
      try {
        const { CaseScheduler } = await import('@/server/queue/case-worker');
        const intervalMs = process.env.CASE_SWEEP_INTERVAL_MS
          ? parseInt(process.env.CASE_SWEEP_INTERVAL_MS, 10)
          : 5000;

        CaseScheduler.startBackgroundRunner(intervalMs);
        console.log(
          `[Instrumentation] CaseScheduler background runner initialized (interval: ${intervalMs}ms)`
        );

        // Register clean termination on process exit signals
        const handleShutdown = (signal: string) => {
          console.log(`[Instrumentation] Received ${signal}, stopping background runner...`);
          CaseScheduler.stopBackgroundRunner();
        };

        process.once('SIGTERM', () => handleShutdown('SIGTERM'));
        process.once('SIGINT', () => handleShutdown('SIGINT'));
      } catch (err) {
        console.error('[Instrumentation] Failed to initialize CaseScheduler background runner:', err);
      }
    } else {
      console.log(
        `[Instrumentation] In-process CaseScheduler is disabled (ENABLE_IN_PROCESS_SCHEDULER=${process.env.ENABLE_IN_PROCESS_SCHEDULER || 'false'}). Dedicated worker must be used.`
      );
    }
  }
}
