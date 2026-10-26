import { spawnSync } from 'child_process';
import {
  isProtectedDatabase,
  isApprovedDisposableDatabase,
  extractDatabaseName,
  ProtectedDatabaseViolationError,
  UnapprovedTestDatabaseError,
  MissingTestDatabaseError,
  InvalidDatabaseConfigurationError,
} from '../src/server/db/test-db-guard';

export interface GuardedPrismaOptions {
  args: string[];
  databaseUrl?: string;
  isTestMode?: boolean;
  dryRun?: boolean;
  spawnFn?: (command: string, args: string[], options: any) => { status: number | null; error?: Error };
}

export const MUTATING_PRISMA_COMMANDS: ReadonlySet<string> = new Set([
  'migrate deploy',
  'migrate dev',
  'migrate reset',
  'db push',
  'db seed',
  'db execute',
]);

/**
 * Normalizes command arguments into a canonical command string (e.g. ['migrate', 'deploy'] -> 'migrate deploy').
 */
export function extractPrismaSubcommand(args: string[]): string {
  const filtered = args.filter((a) => !a.startsWith('-'));
  return filtered.slice(0, 2).join(' ').toLowerCase();
}

/**
 * Validates whether a Prisma CLI command is permitted to execute against the target database.
 * Throws ProtectedDatabaseViolationError, UnapprovedTestDatabaseError, or MissingTestDatabaseError
 * if the operation violates database safety boundaries.
 */
export function validatePrismaCliInvocation(
  args: string[],
  databaseUrl?: string,
  isTestMode = false
): { isMutating: boolean; targetDatabaseName: string | null; targetUrl: string | null } {
  const subcommand = extractPrismaSubcommand(args);
  const isMutating = MUTATING_PRISMA_COMMANDS.has(subcommand) ||
    args.some((a) => a === 'deploy' || a === 'reset' || a === 'push' || a === 'seed');

  // Resolve target database URL
  let targetUrl: string | undefined = databaseUrl;

  // Extract --url flag if provided in args
  const urlArgIndex = args.findIndex((a) => a === '--url' || a.startsWith('--url='));
  if (urlArgIndex !== -1) {
    if (args[urlArgIndex].startsWith('--url=')) {
      targetUrl = args[urlArgIndex].substring(6);
    } else if (urlArgIndex + 1 < args.length) {
      targetUrl = args[urlArgIndex + 1];
    }
  }

  if (targetUrl === undefined) {
    targetUrl = isTestMode
      ? process.env.TEST_DATABASE_URL || process.env.DISPOSABLE_DATABASE_URL
      : process.env.DATABASE_URL;
  }

  // Non-mutating commands (e.g. `validate`, `generate`, `format`) do not mutate database state
  if (!isMutating) {
    let dbName: string | null = null;
    if (targetUrl) {
      try {
        dbName = extractDatabaseName(targetUrl);
      } catch {
        dbName = null;
      }
    }
    return { isMutating: false, targetDatabaseName: dbName, targetUrl: targetUrl || null };
  }

  // Mutating command must have a valid target URL
  if (!targetUrl || targetUrl.trim() === '') {
    throw new MissingTestDatabaseError('A valid target database URL is required for mutating Prisma commands.');
  }

  const dbName = extractDatabaseName(targetUrl);

  // 1. Strict block for all protected persistent databases
  if (isProtectedDatabase(dbName)) {
    throw new ProtectedDatabaseViolationError(dbName);
  }

  // 2. If running in test mode, require strict approved disposable pattern
  if (isTestMode && !isApprovedDisposableDatabase(dbName)) {
    throw new UnapprovedTestDatabaseError(
      dbName,
      `Mutating Prisma command '${subcommand}' in test mode must target an approved disposable database.`
    );
  }

  return { isMutating: true, targetDatabaseName: dbName, targetUrl };
}

/**
 * Guarded runner for Prisma CLI workflows.
 */
export function runGuardedPrisma(options: GuardedPrismaOptions): { status: number; targetDb: string | null } {
  const {
    args,
    databaseUrl,
    isTestMode = process.env.NODE_ENV === 'test' || process.env.VITEST === 'true',
    dryRun = args.includes('--dry-run'),
    spawnFn = spawnSync,
  } = options;

  const cleanArgs = args.filter((a) => a !== '--dry-run');
  const validation = validatePrismaCliInvocation(cleanArgs, databaseUrl, isTestMode);

  if (dryRun) {
    console.log(`[Guarded-Prisma: DRY RUN] Command: prisma ${cleanArgs.join(' ')}`);
    console.log(`[Guarded-Prisma: DRY RUN] Target DB: ${validation.targetDatabaseName || 'N/A'}`);
    console.log(`[Guarded-Prisma: DRY RUN] Is Mutating: ${validation.isMutating}`);
    console.log(`[Guarded-Prisma: DRY RUN] Validation: PASSED`);
    return { status: 0, targetDb: validation.targetDatabaseName };
  }

  const env = {
    ...process.env,
    ...(validation.targetUrl ? { DATABASE_URL: validation.targetUrl } : {}),
  };

  const result = spawnFn('npx', ['prisma', ...cleanArgs], {
    stdio: 'inherit',
    env,
  });

  if (result.error) {
    throw result.error;
  }

  return { status: result.status ?? 0, targetDb: validation.targetDatabaseName };
}

// CLI entry point
if (require.main === module) {
  try {
    const rawArgs = process.argv.slice(2);
    const result = runGuardedPrisma({ args: rawArgs });
    process.exit(result.status);
  } catch (err: any) {
    console.error(`\n❌ [GUARDED PRISMA REJECTED]: ${err.message}\n`);
    process.exit(1);
  }
}
