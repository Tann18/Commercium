import { prisma } from '@/server/db/client';
import { getDefaultStorageDriver } from '@/server/storage/default-driver';
import { DbFallbackStorageDriver } from '@/server/storage/db-blob-driver';
import { HeadBucketCommand } from '@aws-sdk/client-s3';

const DEPENDENCY_TIMEOUT_MS = 2500;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error('TIMEOUT')), timeoutMs)
    ),
  ]);
}

export interface ReadinessResult {
  isReady: boolean;
  payload: {
    status: 'ready' | 'not_ready';
    timestamp: string;
    services: {
      database: 'healthy' | 'unhealthy';
      storage: 'healthy' | 'unhealthy';
    };
  };
}

/**
 * Performs bounded-time dependency health checks for readiness probes.
 * Sanitizes all output to ensure zero internal connection strings,
 * credentials, hostnames, or stack traces leak to unauthenticated callers.
 */
export async function checkReadiness(): Promise<ReadinessResult> {
  let dbStatus: 'healthy' | 'unhealthy' = 'unhealthy';
  let storageStatus: 'healthy' | 'unhealthy' = 'unhealthy';

  // 1. Check PostgreSQL database connectivity with bounded timeout
  try {
    await withTimeout(prisma.$queryRaw`SELECT 1;`, DEPENDENCY_TIMEOUT_MS);
    dbStatus = 'healthy';
  } catch {
    dbStatus = 'unhealthy';
  }

  // 2. Check Object Storage accessibility with bounded timeout
  try {
    const driver = getDefaultStorageDriver();
    if (driver instanceof DbFallbackStorageDriver) {
      await withTimeout(driver.checkHealthy(), DEPENDENCY_TIMEOUT_MS);
    } else {
      const bucket = process.env.S3_ACCEPTED_BUCKET || 'commercium-accepted';
      await withTimeout(
        driver.getClient().send(new HeadBucketCommand({ Bucket: bucket })),
        DEPENDENCY_TIMEOUT_MS
      );
    }
    storageStatus = 'healthy';
  } catch {
    storageStatus = 'unhealthy';
  }

  const isReady = dbStatus === 'healthy' && storageStatus === 'healthy';

  return {
    isReady,
    payload: {
      status: isReady ? 'ready' : 'not_ready',
      timestamp: new Date().toISOString(),
      services: {
        database: dbStatus,
        storage: storageStatus,
      },
    },
  };
}
