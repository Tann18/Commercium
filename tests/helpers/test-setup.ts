/**
 * Vitest Global Test Environment Guard
 *
 * Runs before all Vitest test suites.
 * Enforces fail-closed validation of the test database target.
 * Prevents execution if TEST_DATABASE_URL or DISPOSABLE_DATABASE_URL is missing,
 * malformed, or targets any protected database (commercium, commercium_clean, commercium_test).
 */

import { validateTestDatabaseUrl } from '../../src/server/db/test-db-guard';

const testDbUrl = process.env.TEST_DATABASE_URL || process.env.DISPOSABLE_DATABASE_URL;

try {
  const validated = validateTestDatabaseUrl(testDbUrl);
  // Ensure the environment holds the validated connection URL
  process.env.TEST_DATABASE_URL = validated.connectionUrl;
  process.env.DISPOSABLE_DATABASE_URL = validated.connectionUrl;
} catch (err: any) {
  // Output a conspicuous, explicit error banner so developer/CI immediately knows why the run was blocked
  console.error('\n' + '='.repeat(80));
  console.error('⛔ FATAL DATABASE SAFETY INTERCEPTOR: TEST RUN BLOCKED');
  console.error('='.repeat(80));
  console.error(err.message);
  console.error('='.repeat(80) + '\n');
  throw err;
}
