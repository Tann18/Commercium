import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { signManifest, SignedManifestMetadata } from '../src/server/backup/manifest-auth';

export interface DatabaseBackupManifest extends SignedManifestMetadata {
  timestampUtc: string;
  sourceDatabase: string;
  dumpFile: string;
  fileSizeBytes: number;
  sha256Checksum: string;
  format: string;
  pgVersion: string;
  tables: Record<string, number>;
  migrationsCount: number;
  auditChainHead: {
    id: number;
    currentHeadHash: string;
    sequenceNumber: string;
  } | null;
}

export function sanitizeDatabaseUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.protocol}//${parsed.username ? parsed.username + ':***@' : ''}${parsed.host}${parsed.pathname}`;
  } catch {
    return 'URL_REDACTED';
  }
}

export function parseDatabaseUrl(rawUrl: string): {
  user: string;
  host: string;
  port: string;
  database: string;
} {
  const parsed = new URL(rawUrl);
  return {
    user: parsed.username || 'postgres',
    host: parsed.hostname || 'localhost',
    port: parsed.port || '5432',
    database: parsed.pathname.replace(/^\//, '') || 'commercium',
  };
}

export async function createDatabaseBackup(options?: {
  databaseUrl?: string;
  outputFilePath?: string;
  containerName?: string;
  signingKey?: string;
}): Promise<{ dumpPath: string; manifestPath: string; manifest: DatabaseBackupManifest }> {
  const dbUrl = options?.databaseUrl || process.env.DATABASE_URL;
  if (!dbUrl) {
    throw new Error('DATABASE_URL is required to perform database backup.');
  }

  const { user, database } = parseDatabaseUrl(dbUrl);
  const container = options?.containerName || process.env.POSTGRES_CONTAINER || 'ledgermind-postgres';

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outputDir = path.resolve(process.cwd(), 'backups/db');
  fs.mkdirSync(outputDir, { recursive: true });

  const dumpFile = options?.outputFilePath || path.join(outputDir, `backup_${database}_${timestamp}.dump`);
  const manifestFile = dumpFile.replace(/\.dump$/, '_manifest.json');

  console.log(`[Backup-DB] Starting PostgreSQL backup for ${database}...`);
  console.log(`[Backup-DB] Target Archive: ${dumpFile}`);
  console.log(`[Backup-DB] Using Container: ${container}`);

  // Query source statistics prior to backup
  const prisma = new PrismaClient({ datasources: { db: { url: dbUrl } } });
  let tables: Record<string, number> = {};
  let migrationsCount = 0;
  let auditHeadInfo: any = null;

  try {
    const tableRows = await prisma.$queryRaw<Array<{ tablename: string }>>`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public';
    `;
    for (const { tablename } of tableRows) {
      try {
        const countRes = await prisma.$queryRawUnsafe<Array<{ count: bigint }>>(
          `SELECT COUNT(*) AS count FROM "${tablename}";`
        );
        tables[tablename] = Number(countRes[0]?.count ?? 0);
      } catch {
        // Skip unqueryable views
      }
    }

    try {
      const migCount = await prisma.$queryRaw<Array<{ count: bigint }>>`
        SELECT COUNT(*) AS count FROM "_prisma_migrations";
      `;
      migrationsCount = Number(migCount[0]?.count ?? 0);
    } catch {
      migrationsCount = 0;
    }

    try {
      const headRows = await prisma.$queryRaw<Array<{ id: number; currentHeadHash: string; sequenceNumber: bigint }>>`
        SELECT id, "currentHeadHash", "sequenceNumber" FROM "AuditChainHead" WHERE id = 1;
      `;
      if (headRows.length > 0) {
        auditHeadInfo = {
          id: headRows[0].id,
          currentHeadHash: headRows[0].currentHeadHash,
          sequenceNumber: headRows[0].sequenceNumber.toString(),
        };
      }
    } catch {}
  } finally {
    await prisma.$disconnect();
  }

  // Execute pg_dump using PostgreSQL custom format (-Fc)
  // Check if pg_dump is available on host, otherwise use container
  const libpqUrl = dbUrl.split('?')[0];
  let pgVersion = 'PostgreSQL 16';
  try {
    const hasLocalPgDump = execSync('which pg_dump 2>/dev/null || true').toString().trim();
    if (hasLocalPgDump) {
      execSync(`pg_dump -Fc -d "${libpqUrl}" > "${dumpFile}"`, { stdio: ['ignore', 'pipe', 'inherit'] });
      pgVersion = execSync('pg_dump --version').toString().trim();
    } else {
      execSync(
        `docker exec ${container} pg_dump -U "${user}" -Fc -d "${database}" > "${dumpFile}"`,
        { stdio: ['ignore', 'pipe', 'inherit'] }
      );
      pgVersion = execSync(`docker exec ${container} pg_dump --version`).toString().trim();
    }
  } catch (err: any) {
    if (fs.existsSync(dumpFile)) fs.unlinkSync(dumpFile);
    throw new Error(`Failed to generate pg_dump archive: ${err.message}`);
  }

  // Verify dump file integrity using pg_restore --list
  try {
    const hasLocalPgRestore = execSync('which pg_restore 2>/dev/null || true').toString().trim();
    if (hasLocalPgRestore) {
      execSync(`pg_restore --list "${dumpFile}" > /dev/null`, { stdio: 'ignore' });
    } else {
      execSync(`docker exec -i ${container} pg_restore --list < "${dumpFile}" > /dev/null`, {
        stdio: ['pipe', 'ignore', 'ignore'],
      });
    }
  } catch (err: any) {
    if (fs.existsSync(dumpFile)) fs.unlinkSync(dumpFile);
    throw new Error(`Dump verification failed: Archive ${dumpFile} is corrupt or unreadable`);
  }

  const dumpBytes = fs.readFileSync(dumpFile);
  const sha256 = createHash('sha256').update(dumpBytes).digest('hex');

  const unsignedManifest = {
    timestampUtc: new Date().toISOString(),
    sourceDatabase: database,
    dumpFile: path.basename(dumpFile),
    fileSizeBytes: dumpBytes.length,
    sha256Checksum: sha256,
    format: 'PostgreSQL Custom Archive (-Fc)',
    pgVersion,
    tables,
    migrationsCount,
    auditChainHead: auditHeadInfo,
  };

  // Authenticate and cryptographically sign the manifest
  const manifest: DatabaseBackupManifest = signManifest(unsignedManifest, options?.signingKey);

  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2), 'utf8');

  console.log(`[Backup-DB] ✅ Backup created successfully: ${dumpFile} (${dumpBytes.length} bytes)`);
  console.log(`[Backup-DB] SHA-256 Checksum: ${sha256}`);
  console.log(`[Backup-DB] Manifest Authenticated (HMAC-SHA-256): ${manifest.signature.slice(0, 16)}...`);
  console.log(`[Backup-DB] Manifest saved: ${manifestFile}`);

  return { dumpPath: dumpFile, manifestPath: manifestFile, manifest };
}

if (require.main === module) {
  createDatabaseBackup()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[Backup-DB] Fatal Error:', err.message);
      process.exit(1);
    });
}
