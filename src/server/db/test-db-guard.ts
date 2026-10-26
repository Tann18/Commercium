/**
 * Centralized, Fail-Closed Test Database Guard for Commercium
 *
 * NON-NEGOTIABLE SAFETY INVARIANT:
 * The persistent databases 'commercium', 'commercium_clean', and 'commercium_test'
 * must NEVER be targeted by test runners, migration scripts in test mode, seeders,
 * truncation routines, or teardown hooks.
 *
 * This guard:
 * 1. Explicitly blocks all three protected databases regardless of which env var or CLI override supplies the URL.
 * 2. Rejects missing, malformed, ambiguous or unapproved test database configuration.
 * 3. Requires an explicitly approved disposable database validated via strict pattern/allowlist (no substring checks).
 * 4. Runs before any test-related database connection or write.
 * 5. Prevents silent fallback to the application's .env database URL.
 * 6. Ensures Vitest, Playwright, seeders, and scripts enforce the identical safety policy.
 */

export const PROTECTED_DATABASE_NAMES: ReadonlySet<string> = new Set([
  'commercium',
  'commercium_clean',
  'commercium_test',
]);

/**
 * Strict regex for approved disposable test database names.
 * Must begin with 'commercium_disposable_' or 'commercium_disp_' followed by an alphanumeric/dash/underscore identifier.
 * Simple substring checks (e.g. .includes('disposable') or .includes('test')) are deliberately prohibited.
 */
export const APPROVED_DISPOSABLE_PATTERN = /^commercium_disp(osable)?_[a-zA-Z0-9_-]+$/;

export class DatabaseSafetyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DatabaseSafetyError';
  }
}

export class ProtectedDatabaseViolationError extends DatabaseSafetyError {
  public readonly databaseName: string;

  constructor(databaseName: string) {
    super(
      `CRITICAL SAFETY VIOLATION: Refusing to target protected persistent database '${databaseName}'. ` +
        `Test execution, migrations, seeding, truncation, and cleanup are strictly prohibited ` +
        `against persistent databases: commercium, commercium_clean, commercium_test.`
    );
    this.name = 'ProtectedDatabaseViolationError';
    this.databaseName = databaseName;
  }
}

export class MissingTestDatabaseError extends DatabaseSafetyError {
  constructor(details?: string) {
    super(
      `FAIL-CLOSED SAFETY GUARD: Missing or empty test database configuration. ` +
        `In test mode (NODE_ENV=test / VITEST=true / PLAYWRIGHT), an explicitly approved disposable ` +
        `database URL must be provided via TEST_DATABASE_URL or DISPOSABLE_DATABASE_URL. ` +
        `Silent fallback to the default application DATABASE_URL is strictly blocked to protect persistent state.` +
        (details ? ` Details: ${details}` : '')
    );
    this.name = 'MissingTestDatabaseError';
  }
}

export class UnapprovedTestDatabaseError extends DatabaseSafetyError {
  public readonly databaseName: string;

  constructor(databaseName: string, reason?: string) {
    super(
      `FAIL-CLOSED SAFETY GUARD: Database '${databaseName}' is NOT an approved disposable test database. ` +
        `Test databases must strictly match pattern '${APPROVED_DISPOSABLE_PATTERN.source}' ` +
        `and cannot be any protected database (commercium, commercium_clean, commercium_test).` +
        (reason ? ` Reason: ${reason}` : '')
    );
    this.name = 'UnapprovedTestDatabaseError';
    this.databaseName = databaseName;
  }
}

export class InvalidDatabaseConfigurationError extends DatabaseSafetyError {
  constructor(message: string) {
    super(`INVALID DATABASE CONFIGURATION: ${message}`);
    this.name = 'InvalidDatabaseConfigurationError';
  }
}

/**
 * Extracts and normalizes the target database name from a PostgreSQL connection string.
 * Validates protocol, host, and pathname.
 */
export function extractDatabaseName(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== 'string' || rawUrl.trim() === '') {
    throw new InvalidDatabaseConfigurationError('Database URL string is empty or undefined.');
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch (err: any) {
    throw new InvalidDatabaseConfigurationError(
      `Failed to parse database connection URL as a valid URI: ${err.message}`
    );
  }

  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
    throw new InvalidDatabaseConfigurationError(
      `Invalid protocol '${parsed.protocol}'. Expected 'postgresql:' or 'postgres:'.`
    );
  }

  // Pathname is e.g. "/commercium_test" or "/commercium_disposable_123"
  const rawPath = parsed.pathname || '';
  const cleanPath = rawPath.replace(/^\/+/, '').split('?')[0].split('#')[0].trim();

  if (!cleanPath) {
    throw new InvalidDatabaseConfigurationError(
      `Connection URL has an empty database path (e.g. postgresql://host:5432/).`
    );
  }

  try {
    return decodeURIComponent(cleanPath).toLowerCase();
  } catch {
    return cleanPath.toLowerCase();
  }
}

/**
 * Returns true if the database name is one of the three explicitly protected persistent databases.
 */
export function isProtectedDatabase(databaseName: string): boolean {
  if (!databaseName) return false;
  return PROTECTED_DATABASE_NAMES.has(databaseName.trim().toLowerCase());
}

/**
 * Returns true only if the database name strictly satisfies the approved disposable naming pattern
 * and is not any of the protected databases.
 */
export function isApprovedDisposableDatabase(databaseName: string): boolean {
  if (!databaseName) return false;
  const normalized = databaseName.trim().toLowerCase();

  // 1. Absolute exclusion of protected databases
  if (isProtectedDatabase(normalized)) {
    return false;
  }

  // 2. Strict pattern matching (never a loose substring check)
  return APPROVED_DISPOSABLE_PATTERN.test(normalized);
}

/**
 * Resolves a database name from either a raw name or a connection URL.
 */
export function resolveDatabaseName(nameOrUrl: string): string {
  if (!nameOrUrl || typeof nameOrUrl !== 'string' || nameOrUrl.trim() === '') {
    throw new InvalidDatabaseConfigurationError('Database name or URL string is empty or undefined.');
  }
  const trimmed = nameOrUrl.trim();
  if (trimmed.startsWith('postgres://') || trimmed.startsWith('postgresql://')) {
    return extractDatabaseName(trimmed);
  }
  return trimmed.toLowerCase();
}

/**
 * Asserts that the target database name or URL is NEVER one of the protected databases.
 * Throws ProtectedDatabaseViolationError if protected.
 * Returns the normalized database name.
 */
export function assertNotProtectedDatabase(nameOrUrl: string): string {
  const dbName = resolveDatabaseName(nameOrUrl);
  if (isProtectedDatabase(dbName)) {
    throw new ProtectedDatabaseViolationError(dbName);
  }
  return dbName;
}

/**
 * Asserts that the target database name or URL strictly satisfies the approved disposable pattern
 * and is not a protected database.
 * Throws ProtectedDatabaseViolationError or UnapprovedTestDatabaseError.
 * Returns the normalized database name.
 */
export function assertApprovedDisposableDatabase(nameOrUrl: string): string {
  const dbName = resolveDatabaseName(nameOrUrl);
  if (isProtectedDatabase(dbName)) {
    throw new ProtectedDatabaseViolationError(dbName);
  }
  if (!isApprovedDisposableDatabase(dbName)) {
    throw new UnapprovedTestDatabaseError(dbName);
  }
  return dbName;
}

export interface ValidatedTestDatabase {
  databaseName: string;
  connectionUrl: string;
}

/**
 * Validates a test database connection URL against all safety invariants.
 * Throws immediately if missing, malformed, targeting a protected database, or unapproved.
 */
export function validateTestDatabaseUrl(url: string | undefined | null): ValidatedTestDatabase {
  if (!url || typeof url !== 'string' || url.trim() === '') {
    throw new MissingTestDatabaseError();
  }

  const trimmedUrl = url.trim();
  const dbName = extractDatabaseName(trimmedUrl);

  // 1. Explicitly block all protected databases
  if (isProtectedDatabase(dbName)) {
    throw new ProtectedDatabaseViolationError(dbName);
  }

  // 2. Require approved disposable database specification
  if (!isApprovedDisposableDatabase(dbName)) {
    throw new UnapprovedTestDatabaseError(
      dbName,
      `Does not match approved disposable prefix ('commercium_disposable_' or 'commercium_disp_').`
    );
  }

  return {
    databaseName: dbName,
    connectionUrl: trimmedUrl,
  };
}

/**
 * Queries the live PostgreSQL engine (`SELECT current_database();`) to guarantee
 * that the actual physical connection destination matches the approved disposable database,
 * preventing any proxy, alias, search_path, or port-forwarding ambiguity.
 */
export async function verifyLiveDatabaseConnection(
  prismaClientOrQueryFn: { $queryRawUnsafe: <T = any>(query: string) => Promise<T> } | ((query: string) => Promise<any[]>),
  expectedDatabaseName?: string
): Promise<string> {
  let rows: Array<{ current_database?: string; db_name?: string }> = [];

  if (typeof prismaClientOrQueryFn === 'function') {
    rows = await prismaClientOrQueryFn('SELECT current_database() AS db_name;');
  } else if (prismaClientOrQueryFn && typeof prismaClientOrQueryFn.$queryRawUnsafe === 'function') {
    rows = await prismaClientOrQueryFn.$queryRawUnsafe('SELECT current_database() AS db_name;');
  } else {
    throw new DatabaseSafetyError('verifyLiveDatabaseConnection: Unsupported query executor.');
  }

  const liveDbName = (rows[0]?.db_name || rows[0]?.current_database || '').toLowerCase().trim();

  if (!liveDbName) {
    throw new DatabaseSafetyError(
      'Live database verification failed: SELECT current_database() returned an empty result.'
    );
  }

  // 1. Absolute block if connected to protected database
  if (isProtectedDatabase(liveDbName)) {
    throw new ProtectedDatabaseViolationError(liveDbName);
  }

  // 2. Validate approved disposable pattern
  if (!isApprovedDisposableDatabase(liveDbName)) {
    throw new UnapprovedTestDatabaseError(
      liveDbName,
      `Actual live PostgreSQL target is not an approved disposable database.`
    );
  }

  // 3. Optional expected database name alignment check
  if (expectedDatabaseName) {
    const normExpected = expectedDatabaseName.toLowerCase().trim();
    if (liveDbName !== normExpected) {
      throw new DatabaseSafetyError(
        `Target mismatch: Live PostgreSQL connection is on '${liveDbName}', but expected '${normExpected}'.`
      );
    }
  }

  return liveDbName;
}
