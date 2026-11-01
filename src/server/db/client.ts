import { PrismaClient } from '@prisma/client';
import dotenv from 'dotenv';
import { validateTestDatabaseUrl } from './test-db-guard';

dotenv.config();

const isTestEnvironment =
  process.env.NODE_ENV === 'test' ||
  process.env.VITEST === 'true' ||
  process.env.PLAYWRIGHT === 'true';

let connectionUrl: string | undefined;

if (isTestEnvironment) {
  // Fail-closed: Never fall back to unvalidated DATABASE_URL in test mode.
  // Must provide an explicitly approved disposable test database URL.
  const rawTestUrl =
    process.env.TEST_DATABASE_URL ||
    process.env.DISPOSABLE_DATABASE_URL ||
    (process.env.PLAYWRIGHT === 'true' ? process.env.DATABASE_URL : undefined);
  const validated = validateTestDatabaseUrl(rawTestUrl);
  connectionUrl = validated.connectionUrl;
} else {
  // Regular application runtime (development / production)
  connectionUrl =
    process.env.DATABASE_URL ||
    'postgresql://postgres:postgres@localhost:5432/commercium?schema=public&connection_limit=30&pool_timeout=10';
}

if (connectionUrl && !connectionUrl.includes('connection_limit=')) {
  const sep = connectionUrl.includes('?') ? '&' : '?';
  connectionUrl = `${connectionUrl}${sep}connection_limit=45&pool_timeout=20`;
}

export const prisma = new PrismaClient({
  datasources: {
    db: {
      url: connectionUrl,
    },
  },
});
