import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { verifyDatabaseInvariants } from './verify-migrations';
import { DatabaseBackupManifest, parseDatabaseUrl, sanitizeDatabaseUrl } from './backup-db';
import { verifyManifestSignature } from '../src/server/backup/manifest-auth';

export interface RestoreDatabaseOptions {
  dumpFilePath: string;
  targetDatabaseUrl: string;
  allowOverwrite?: boolean;
  containerName?: string;
  manifestFilePath?: string;
  signingKey?: string;
}

export async function restoreDatabase(options: RestoreDatabaseOptions): Promise<{
  success: boolean;
  restoredDatabase: string;
  tablesVerified: number;
  invariantsPassed: boolean;
}> {
  const { dumpFilePath, targetDatabaseUrl, allowOverwrite = false, signingKey } = options;

  if (!fs.existsSync(dumpFilePath)) {
    throw new Error(`Dump archive file does not exist: ${dumpFilePath}`);
  }

  const { user, database } = parseDatabaseUrl(targetDatabaseUrl);
  const container = options.containerName || process.env.POSTGRES_CONTAINER || 'ledgermind-postgres';

  // 1. SAFETY GUARD: Prevent accidental restore over default production/development database
  const protectedDatabases = ['commercium', 'commercium_clean', 'commercium_test'];
  if (protectedDatabases.includes(database) && !allowOverwrite) {
    throw new Error(
      `SAFETY VIOLATION: Target database '${database}' is a protected persistent database. ` +
        `Refusing to restore over it without explicit allowOverwrite=true.`
    );
  }

  // 2. SAFETY GUARD: Reject restoration into non-empty target database unless allowOverwrite is true
  if (!allowOverwrite) {
    try {
      const prePrisma = new PrismaClient({ datasources: { db: { url: targetDatabaseUrl } } });
      try {
        const tableRows = await prePrisma.$queryRaw<Array<{ count: bigint }>>`
          SELECT COUNT(*) AS count FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE';
        `;
        const tableCount = Number(tableRows[0]?.count ?? 0);
        if (tableCount > 0) {
          throw new Error(
            `SAFETY VIOLATION: Target database '${database}' is not empty (${tableCount} existing tables found). ` +
              `Refusing to overwrite non-empty target database without explicit allowOverwrite=true.`
          );
        }
      } finally {
        await prePrisma.$disconnect();
      }
    } catch (err: any) {
      if (err.message?.includes('SAFETY VIOLATION')) {
        throw err;
      }
      // If database does not exist yet, connection error is expected and safe
    }
  }

  console.log(`[Restore-DB] Target Database: ${database} (${sanitizeDatabaseUrl(targetDatabaseUrl)})`);
  console.log(`[Restore-DB] Source Archive:  ${dumpFilePath}`);
  console.log(`[Restore-DB] Container:       ${container}`);

  // 3. Authenticate companion manifest and verify archive integrity
  const manifestPath = options.manifestFilePath || dumpFilePath.replace(/\.dump$/, '_manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(
      `SAFETY VIOLATION: Backup manifest not found at ${manifestPath}. ` +
        `Restoration requires an authenticated companion manifest.`
    );
  }

  let expectedManifest: DatabaseBackupManifest;
  try {
    expectedManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (err: any) {
    throw new Error(`SAFETY VIOLATION: Manifest verification failed: malformed JSON (${err.message})`);
  }

  const authResult = verifyManifestSignature(expectedManifest, signingKey);
  if (!authResult.valid) {
    throw new Error(`SAFETY VIOLATION: Manifest authenticity verification failed: ${authResult.reason}`);
  }

  const currentBytes = fs.readFileSync(dumpFilePath);
  const currentSha256 = createHash('sha256').update(currentBytes).digest('hex');
  if (expectedManifest.sha256Checksum !== currentSha256) {
    throw new Error(
      `SAFETY VIOLATION: Checksum mismatch! Archive SHA-256 (${currentSha256}) does not match authenticated manifest (${expectedManifest.sha256Checksum})`
    );
  }
  console.log(`[Restore-DB] ✅ Manifest signature (HMAC-SHA-256) and dump SHA-256 verified.`);

  // Ensure target database exists in PostgreSQL
  try {
    const hasLocalPsql = execSync('which psql 2>/dev/null || true').toString().trim();
    if (hasLocalPsql) {
      execSync(`psql "${targetDatabaseUrl.replace(/\/[^/]+$/, '/postgres')}" -c "CREATE DATABASE \\"${database}\\";" 2>/dev/null || true`);
    } else {
      execSync(
        `docker exec ${container} psql -U "${user}" -d postgres -c "CREATE DATABASE \\"${database}\\";" 2>/dev/null || true`
      );
    }
  } catch {
    // Ignore error if database already exists
  }

  // Execute pg_restore
  console.log(`[Restore-DB] Executing pg_restore into ${database}...`);
  const cleanFlags = allowOverwrite ? '--clean --if-exists' : '';
  try {
    const hasLocalPgRestore = execSync('which pg_restore 2>/dev/null || true').toString().trim();
    if (hasLocalPgRestore) {
      execSync(`pg_restore -Fc ${cleanFlags} --exit-on-error -d "${targetDatabaseUrl}" "${dumpFilePath}"`, {
        stdio: ['ignore', 'inherit', 'inherit'],
      });
    } else {
      execSync(
        `docker exec -i ${container} pg_restore -U "${user}" -Fc ${cleanFlags} --exit-on-error -d "${database}" < "${dumpFilePath}"`,
        { stdio: ['pipe', 'inherit', 'inherit'] }
      );
    }
  } catch (err: any) {
    throw new Error(`pg_restore failed for database ${database}: ${err.message}`);
  }

  console.log(`[Restore-DB] ✅ pg_restore completed. Verifying restored database engine invariants...`);

  // Verify all 17 triggers, 3 routines, 13 check constraints, and audit invariants
  const prisma = new PrismaClient({ datasources: { db: { url: targetDatabaseUrl } } });
  let tablesCount = 0;

  try {
    await verifyDatabaseInvariants(prisma, `Restored DB: ${database}`);

    // If manifest was present, compare table row counts
    if (expectedManifest && expectedManifest.tables) {
      console.log(`[Restore-DB] Comparing restored table row counts against backup manifest...`);
      for (const [table, expectedCount] of Object.entries(expectedManifest.tables)) {
        try {
          const res = await prisma.$queryRawUnsafe<Array<{ count: bigint }>>(
            `SELECT COUNT(*) AS count FROM "${table}";`
          );
          const actualCount = Number(res[0]?.count ?? 0);
          if (actualCount !== expectedCount) {
            throw new Error(
              `Data mismatch in restored table '${table}': expected ${expectedCount} rows, found ${actualCount}`
            );
          }
          tablesCount++;
        } catch (err: any) {
          throw new Error(`Table validation failed on '${table}': ${err.message}`);
        }
      }
      console.log(`[Restore-DB] ✅ All ${tablesCount} tables verified with identical row counts.`);
    }

    console.log(`[Restore-DB] 🎉 DATABASE RESTORATION AND VERIFICATION COMPLETED SUCCESSFULLY!`);
    return {
      success: true,
      restoredDatabase: database,
      tablesVerified: tablesCount,
      invariantsPassed: true,
    };
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const dumpArg = args.find((a) => a.startsWith('--file='))?.split('=')[1];
  const targetArg = args.find((a) => a.startsWith('--target='))?.split('=')[1] || process.env.DATABASE_URL;

  if (!dumpArg || !targetArg) {
    console.error('Usage: npx tsx scripts/restore-db.ts --file=<dump_path> --target=<target_db_url>');
    process.exit(1);
  }

  restoreDatabase({ dumpFilePath: dumpArg, targetDatabaseUrl: targetArg })
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[Restore-DB] Fatal Error:', err.message);
      process.exit(1);
    });
}
