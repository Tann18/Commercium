import * as fs from 'fs';
import * as path from 'path';
import { PrismaClient } from '@prisma/client';
import { createDatabaseBackup, DatabaseBackupManifest } from './backup-db';
import { createStorageBackup, StorageBackupManifest } from './backup-storage';
import {
  SnapshotCoordinator,
  QuiescenceLostError,
  SnapshotBoundaryViolationError,
  QuiescenceOptions,
} from '../src/server/backup/snapshot-coordinator';
import { signManifest, SignedManifestMetadata } from '../src/server/backup/manifest-auth';

export interface CoordinatedSnapshotManifest extends SignedManifestMetadata {
  timestampUtc: string;
  sourceDatabase: string;
  leaseId: string;
  ownerToken: string;
  databaseManifestFile: string;
  storageManifestFile: string;
  databaseDumpFile: string;
  storageBackupDir: string;
  totalStorageObjects: number;
  totalStorageBytes: number;
  databaseDumpSizeBytes: number;
  databaseDumpSha256: string;
}

export interface CreateCoordinatedSnapshotOptions {
  databaseUrl?: string;
  buckets?: string[];
  outputDir?: string;
  signingKey?: string;
  dbClient?: PrismaClient;
  ttlSeconds?: number;
  settleTimeoutMs?: number;
  heartbeatIntervalMs?: number;
  strictSettling?: boolean;
  failOnConcurrentMutation?: boolean;
}

export async function createCoordinatedSnapshot(options?: CreateCoordinatedSnapshotOptions): Promise<{
  snapshotDir: string;
  manifestPath: string;
  manifest: CoordinatedSnapshotManifest;
  dbResult: { dumpPath: string; manifestPath: string; manifest: DatabaseBackupManifest };
  storageResult: { backupDir: string; manifestPath: string; manifest: StorageBackupManifest };
}> {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const snapshotDir = options?.outputDir || path.resolve(process.cwd(), `backups/snapshot_${timestamp}`);
  fs.mkdirSync(snapshotDir, { recursive: true });

  const dbOutputDir = path.join(snapshotDir, 'db');
  const storageOutputDir = path.join(snapshotDir, 'storage');
  fs.mkdirSync(dbOutputDir, { recursive: true });
  fs.mkdirSync(storageOutputDir, { recursive: true });

  console.log(`================================================================`);
  console.log(`COMMERCIUM COORDINATED DATABASE & STORAGE SNAPSHOT INITIATED`);
  console.log(`Target Snapshot Directory: ${snapshotDir}`);
  console.log(`================================================================`);

  const quiescenceOpts: QuiescenceOptions = {
    dbClient: options?.dbClient,
    ttlSeconds: options?.ttlSeconds,
    settleTimeoutMs: options?.settleTimeoutMs,
    heartbeatIntervalMs: options?.heartbeatIntervalMs,
    strictSettling: options?.strictSettling,
  };

  // Execute entire snapshot inside SnapshotCoordinator managed quiescence window with active heartbeat renewal
  return await SnapshotCoordinator.runWithQuiescence(
    async (handle) => {
      try {
        // Pre-flight check: verify lease is actively held
        await handle.assertValid();

        // 1. Capture PostgreSQL database backup
        console.log(`[Snapshot-Coordinated] Phase 1: Capturing database backup...`);
        const dbDumpPath = path.join(dbOutputDir, 'database.dump');
        const dbResult = await createDatabaseBackup({
          databaseUrl: options?.databaseUrl,
          outputFilePath: dbDumpPath,
          signingKey: options?.signingKey,
        });

        // Checkpoint 1: verify lease was held continuously during DB dump
        await handle.assertValid();

        // 2. Capture Object Storage backup
        console.log(`[Snapshot-Coordinated] Phase 2: Capturing object storage backup...`);
        const storageResult = await createStorageBackup({
          buckets: options?.buckets,
          outputDir: storageOutputDir,
          signingKey: options?.signingKey,
          snapshotStartedAt: handle.quiescenceStartedAt,
          failOnConcurrentMutation: options?.failOnConcurrentMutation,
        });

        // Checkpoint 2: verify lease was held continuously during storage dump
        await handle.assertValid();

        // 3. Create and sign unified snapshot bundle manifest
        console.log(`[Snapshot-Coordinated] Phase 3: Constructing and signing unified manifest...`);
        const unsignedBundleManifest = {
          timestampUtc: new Date().toISOString(),
          sourceDatabase: dbResult.manifest.sourceDatabase,
          leaseId: handle.leaseId,
          ownerToken: handle.ownerToken,
          databaseManifestFile: path.relative(snapshotDir, dbResult.manifestPath),
          storageManifestFile: path.relative(snapshotDir, storageResult.manifestPath),
          databaseDumpFile: path.relative(snapshotDir, dbResult.dumpPath),
          storageBackupDir: path.relative(snapshotDir, storageResult.backupDir),
          totalStorageObjects: storageResult.manifest.totalObjects,
          totalStorageBytes: storageResult.manifest.totalBytes,
          databaseDumpSizeBytes: dbResult.manifest.fileSizeBytes,
          databaseDumpSha256: dbResult.manifest.sha256Checksum,
        };

        const bundleManifest: CoordinatedSnapshotManifest = signManifest(
          unsignedBundleManifest,
          options?.signingKey
        );

        // Checkpoint 3: final lease validity assertion before committing bundle manifest
        await handle.assertValid();

        const manifestPath = path.join(snapshotDir, 'snapshot_manifest.json');
        fs.writeFileSync(manifestPath, JSON.stringify(bundleManifest, null, 2), 'utf8');

        console.log(`================================================================`);
        console.log(`🎉 COORDINATED SNAPSHOT COMPLETED SUCCESSFULLY!`);
        console.log(`Database Dump:     ${dbResult.dumpPath}`);
        console.log(`Storage Backup:    ${storageResult.backupDir}`);
        console.log(`Snapshot Manifest: ${manifestPath}`);
        console.log(`================================================================`);

        return {
          snapshotDir,
          manifestPath,
          manifest: bundleManifest,
          dbResult,
          storageResult,
        };
      } catch (err: any) {
        console.error(`[Snapshot-Coordinated] ❌ Snapshot aborted or failed: ${err.message}`);

        // Purge partial manifest if written
        const partialManifestPath = path.join(snapshotDir, 'snapshot_manifest.json');
        if (fs.existsSync(partialManifestPath)) {
          fs.rmSync(partialManifestPath, { force: true });
        }

        // Write explicit incomplete snapshot marker
        const incompleteManifestPath = path.join(snapshotDir, 'incomplete_snapshot_manifest.json');
        try {
          fs.writeFileSync(
            incompleteManifestPath,
            JSON.stringify(
              {
                status: 'ABORTED',
                timestampUtc: new Date().toISOString(),
                error: err.message,
                reason: err instanceof QuiescenceLostError
                  ? 'LEASE_OWNERSHIP_LOST'
                  : err instanceof SnapshotBoundaryViolationError || err.name === 'SnapshotBoundaryViolationError'
                  ? 'SNAPSHOT_BOUNDARY_VIOLATION'
                  : 'BACKUP_EXECUTION_FAILED',
                leaseId: handle.leaseId,
                ownerToken: handle.ownerToken,
              },
              null,
              2
            ),
            'utf8'
          );
        } catch {}

        throw err;
      }
    },
    quiescenceOpts
  );
}

if (require.main === module) {
  createCoordinatedSnapshot()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[Snapshot-Coordinated] Fatal Error:', err.message);
      process.exit(1);
    });
}
