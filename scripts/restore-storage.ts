import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import {
  S3Client,
  CreateBucketCommand,
  PutBucketVersioningCommand,
  PutObjectCommand,
  DeleteObjectCommand,
  ListObjectVersionsCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import { PrismaClient } from '@prisma/client';
import { S3StorageDriver } from '../src/server/storage/s3-driver';
import { StorageBackupManifest, StorageObjectBackupEntry } from './backup-storage';
import { verifyManifestSignature } from '../src/server/backup/manifest-auth';
import { assertNotProtectedDatabase, validateTestDatabaseUrl } from '../src/server/db/test-db-guard';

export interface RestoreStorageOptions {
  backupDir: string;
  bucketMapping?: Record<string, string>; // Maps sourceBucket -> targetBucket
  targetAcceptedBucket?: string; // Optional target accepted bucket for DB reconciliation
  databaseUrl?: string; // Optional database URL for cross-service reconciliation
  allowOverwrite?: boolean;
  signingKey?: string;
  storageDriver?: S3StorageDriver;
}

export interface StorageReconciliationReport {
  success: boolean;
  totalRestoredObjects: number;
  totalRestoredVersions: number;
  totalRestoredDeleteMarkers: number;
  totalRestoredBytes: number;
  databaseReconciled: boolean;
  matchedSubmissionVersions: number;
  matchedCaseDocuments: number;
  missingDatabaseReferencedObjects: string[];
  orphanedStorageObjects: string[];
  versionMapping: Record<string, string>; // Maps source versionId -> destination versionId
}

export async function restoreStorage(options: RestoreStorageOptions): Promise<StorageReconciliationReport> {
  const { backupDir, bucketMapping = {}, allowOverwrite = false, signingKey } = options;

  // 0. SAFETY GUARD: Unconditionally validate databaseUrl upfront if supplied
  if (options.databaseUrl) {
    if (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true') {
      validateTestDatabaseUrl(options.databaseUrl);
    } else {
      assertNotProtectedDatabase(options.databaseUrl);
    }
  }

  const manifestPath = path.join(backupDir, 'storage_manifest.json');

  if (!fs.existsSync(manifestPath)) {
    throw new Error(
      `SAFETY VIOLATION: Storage backup manifest not found at ${manifestPath}. ` +
        `Restoration requires an authenticated companion manifest.`
    );
  }

  let manifest: StorageBackupManifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (err: any) {
    throw new Error(`SAFETY VIOLATION: Manifest verification failed: malformed JSON (${err.message})`);
  }

  // 1. Authenticate Manifest Signature BEFORE any storage actions
  const authCheck = verifyManifestSignature(manifest, signingKey);
  if (!authCheck.valid) {
    throw new Error(`SAFETY VIOLATION: Storage manifest authenticity verification failed: ${authCheck.reason}`);
  }
  console.log(`[Restore-Storage] ✅ Storage manifest authenticated successfully (HMAC-SHA-256).`);

  const driver = options.storageDriver || new S3StorageDriver();
  const s3 = driver.getClient();

  console.log(`[Restore-Storage] Starting Version-Aware Object Storage Restoration...`);
  console.log(`[Restore-Storage] Source Manifest: ${manifestPath}`);
  console.log(`[Restore-Storage] Object Entries:  ${manifest.objects.length}`);

  // Determine all intended target buckets
  const targetBuckets = new Set<string>();
  for (const obj of manifest.objects) {
    const targetBucket = bucketMapping[obj.bucket] || obj.bucket;
    targetBuckets.add(targetBucket);
  }
  for (const sourceBucket of manifest.buckets) {
    const targetBucket = bucketMapping[sourceBucket] || sourceBucket;
    targetBuckets.add(targetBucket);
  }

  // 2. SAFETY GUARD: Reject restoration into protected persistent storage buckets
  const protectedBuckets = [
    process.env.S3_ACCEPTED_BUCKET || 'commercium-accepted',
    process.env.S3_QUARANTINE_BUCKET || 'commercium-quarantine',
    'commercium-accepted',
    'commercium-quarantine',
  ];

  for (const targetBucket of targetBuckets) {
    if (protectedBuckets.includes(targetBucket) && !allowOverwrite) {
      throw new Error(
        `SAFETY VIOLATION: Target bucket '${targetBucket}' is a protected persistent storage bucket. ` +
          `Refusing to restore into protected storage bucket without explicit allowOverwrite=true.`
      );
    }
  }

  // 3. SAFETY GUARD: Reject restoration into non-empty target buckets unless allowOverwrite is true
  if (!allowOverwrite) {
    for (const targetBucket of targetBuckets) {
      try {
        const existingCheck = await s3.send(
          new ListObjectVersionsCommand({
            Bucket: targetBucket,
            MaxKeys: 1,
          })
        );
        const hasVersions = (existingCheck.Versions && existingCheck.Versions.length > 0) ||
                            (existingCheck.DeleteMarkers && existingCheck.DeleteMarkers.length > 0);
        if (hasVersions) {
          throw new Error(
            `SAFETY VIOLATION: Target bucket '${targetBucket}' is not empty. ` +
              `Refusing to restore into non-empty storage bucket without explicit allowOverwrite=true.`
          );
        }
      } catch (err: any) {
        if (err.message?.includes('SAFETY VIOLATION')) {
          throw err;
        }
        // If bucket does not exist yet (NoSuchBucket), that is expected and safe
      }
    }
  }

  // Ensure target buckets exist and have versioning enabled where applicable
  for (const targetBucket of targetBuckets) {
    try {
      await s3.send(new CreateBucketCommand({ Bucket: targetBucket }));
      console.log(`[Restore-Storage] Ensured target bucket exists: ${targetBucket}`);
    } catch (err: any) {
      if (err.name !== 'BucketAlreadyOwnedByYou' && err.name !== 'BucketAlreadyExists') {
        // Continue if already exists
      }
    }

    try {
      await s3.send(
        new PutBucketVersioningCommand({
          Bucket: targetBucket,
          VersioningConfiguration: { Status: 'Enabled' },
        })
      );
      console.log(`[Restore-Storage] Enabled versioning on target bucket: ${targetBucket}`);
    } catch {
      // Continue if provider does not support explicit versioning API
    }
  }

  // 4. Deterministic Version Replay
  // Group objects by key and sort by versionOrder ascending (oldest to newest)
  const entriesByKey = new Map<string, StorageObjectBackupEntry[]>();
  for (const entry of manifest.objects) {
    const key = `${entry.bucket}:::${entry.key}`;
    if (!entriesByKey.has(key)) {
      entriesByKey.set(key, []);
    }
    entriesByKey.get(key)!.push(entry);
  }

  let restoredVersions = 0;
  let restoredDeleteMarkers = 0;
  let restoredBytes = 0;
  const versionMapping: Record<string, string> = {};
  const restoredKeysByBucket = new Map<string, Set<string>>();

  for (const [keyGroup, entries] of entriesByKey.entries()) {
    // Sort chronologically from oldest (versionOrder = 1) to newest
    entries.sort((a, b) => a.versionOrder - b.versionOrder);

    for (const entry of entries) {
      const targetBucket = bucketMapping[entry.bucket] || entry.bucket;

      if (!restoredKeysByBucket.has(targetBucket)) {
        restoredKeysByBucket.set(targetBucket, new Set());
      }
      restoredKeysByBucket.get(targetBucket)!.add(entry.key);

      // Handle Delete Marker
      if (entry.isDeleteMarker) {
        console.log(`  -> Replaying Delete Marker: s3://${targetBucket}/${entry.key} (order ${entry.versionOrder})`);
        const delRes = await s3.send(
          new DeleteObjectCommand({
            Bucket: targetBucket,
            Key: entry.key,
          })
        );
        restoredDeleteMarkers++;
        versionMapping[entry.versionId] = delRes.VersionId || 'delete_marker';
        continue;
      }

      // Handle Regular Version
      const localFile = path.join(backupDir, entry.localRelativePath);
      if (!fs.existsSync(localFile)) {
        throw new Error(`Missing local backup file for object s3://${entry.bucket}/${entry.key}: ${localFile}`);
      }

      const fileBytes = fs.readFileSync(localFile);
      const localSha = createHash('sha256').update(fileBytes).digest('hex');
      if (localSha !== entry.sha256) {
        throw new Error(
          `Corrupted local backup file for s3://${entry.bucket}/${entry.key}: expected hash ${entry.sha256}, got ${localSha}`
        );
      }

      // Replay PUT object to create version
      const putRes = await s3.send(
        new PutObjectCommand({
          Bucket: targetBucket,
          Key: entry.key,
          Body: fileBytes,
          ContentType: entry.contentType,
        })
      );

      const targetVersionId = putRes.VersionId || 'null';
      versionMapping[entry.versionId] = targetVersionId;

      // Verify restored object bytes and SHA-256
      const head = await driver.headObject(
        targetBucket,
        entry.key,
        targetVersionId !== 'null' ? targetVersionId : undefined
      );

      if (!head || head.contentLength !== BigInt(fileBytes.length)) {
        throw new Error(`Storage length verification failed after restore for s3://${targetBucket}/${entry.key}`);
      }

      const targetSha = await driver.computeObjectSha256(
        targetBucket,
        entry.key,
        targetVersionId !== 'null' ? targetVersionId : undefined
      );

      if (targetSha !== entry.sha256) {
        throw new Error(
          `SHA-256 verification failed after restore for s3://${targetBucket}/${entry.key}: expected ${entry.sha256}, got ${targetSha}`
        );
      }

      restoredVersions++;
      restoredBytes += fileBytes.length;
      console.log(
        `  -> Restored Version: s3://${targetBucket}/${entry.key} (order ${entry.versionOrder}, bytes: ${fileBytes.length}, targetVerId: ${targetVersionId})`
      );
    }
  }

  console.log(
    `[Restore-Storage] ✅ Restored ${restoredVersions} versions and ${restoredDeleteMarkers} delete markers (${restoredBytes} bytes).`
  );

  // 5. Cross-Service Database Reconciliation
  let matchedSubmissionVersions = 0;
  let matchedCaseDocuments = 0;
  const missingObjects: string[] = [];
  const referencedKeys = new Set<string>();

  if (options.databaseUrl) {
    if (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true') {
      validateTestDatabaseUrl(options.databaseUrl);
    } else {
      assertNotProtectedDatabase(options.databaseUrl);
    }
    console.log(`[Restore-Storage] Running Cross-Service Database Reconciliation...`);
    const prisma = new PrismaClient({ datasources: { db: { url: options.databaseUrl } } });

    try {
      const defaultAccepted = process.env.S3_ACCEPTED_BUCKET || 'commercium-accepted';
      const targetAcceptedBucket =
        options.targetAcceptedBucket ||
        bucketMapping[defaultAccepted] ||
        (Object.values(bucketMapping).length > 0 ? Object.values(bucketMapping)[0] : defaultAccepted);

      // Reconcile SubmissionVersion records
      const versions = await prisma.submissionVersion.findMany({
        select: { id: true, acceptedObjectKey: true, fileSizeBytes: true, checksumSha256: true },
      });

      for (const v of versions) {
        referencedKeys.add(v.acceptedObjectKey);
        const meta = await driver.headObject(targetAcceptedBucket, v.acceptedObjectKey);
        if (!meta) {
          missingObjects.push(
            `SubmissionVersion ${v.id} points to missing key s3://${targetAcceptedBucket}/${v.acceptedObjectKey}`
          );
          continue;
        }

        if (meta.contentLength !== v.fileSizeBytes) {
          missingObjects.push(
            `SubmissionVersion ${v.id} size mismatch: db=${v.fileSizeBytes}, storage=${meta.contentLength}`
          );
          continue;
        }

        const sha = await driver.computeObjectSha256(targetAcceptedBucket, v.acceptedObjectKey);
        if (sha !== v.checksumSha256) {
          missingObjects.push(
            `SubmissionVersion ${v.id} hash mismatch: db=${v.checksumSha256}, storage=${sha}`
          );
          continue;
        }

        matchedSubmissionVersions++;
      }

      // Reconcile CaseDocument records
      const cases = await prisma.caseDocument.findMany({
        select: { id: true, objectKey: true, fileSizeBytes: true, checksumSha256: true },
      });

      for (const c of cases) {
        referencedKeys.add(c.objectKey);
        const meta = await driver.headObject(targetAcceptedBucket, c.objectKey);
        if (!meta) {
          missingObjects.push(
            `CaseDocument ${c.id} points to missing key s3://${targetAcceptedBucket}/${c.objectKey}`
          );
          continue;
        }

        if (meta.contentLength !== c.fileSizeBytes) {
          missingObjects.push(
            `CaseDocument ${c.id} size mismatch: db=${c.fileSizeBytes}, storage=${meta.contentLength}`
          );
          continue;
        }

        const sha = await driver.computeObjectSha256(targetAcceptedBucket, c.objectKey);
        if (sha !== c.checksumSha256) {
          missingObjects.push(
            `CaseDocument ${c.id} hash mismatch: db=${c.checksumSha256}, storage=${sha}`
          );
          continue;
        }

        matchedCaseDocuments++;
      }
    } finally {
      await prisma.$disconnect();
    }
  }

  // Detect orphaned objects
  const orphanedObjects: string[] = [];
  if (options.databaseUrl) {
    for (const [bucket, keys] of restoredKeysByBucket.entries()) {
      for (const key of keys) {
        if (!referencedKeys.has(key) && !key.startsWith('quarantine/')) {
          orphanedObjects.push(`s3://${bucket}/${key}`);
        }
      }
    }
  }

  const report: StorageReconciliationReport = {
    success: missingObjects.length === 0,
    totalRestoredObjects: restoredVersions + restoredDeleteMarkers,
    totalRestoredVersions: restoredVersions,
    totalRestoredDeleteMarkers: restoredDeleteMarkers,
    totalRestoredBytes: restoredBytes,
    databaseReconciled: Boolean(options.databaseUrl),
    matchedSubmissionVersions,
    matchedCaseDocuments,
    missingDatabaseReferencedObjects: missingObjects,
    orphanedStorageObjects: orphanedObjects,
    versionMapping,
  };

  if (missingObjects.length > 0) {
    console.error(`[Restore-Storage] ❌ RECONCILIATION FAILED: Found ${missingObjects.length} missing objects:`);
    missingObjects.forEach((m) => console.error(`   - ${m}`));
  } else {
    console.log(`[Restore-Storage] 🎉 STORAGE RESTORATION & CROSS-SERVICE RECONCILIATION SUCCESSFUL!`);
    console.log(`  - Restored Versions: ${restoredVersions}`);
    console.log(`  - Restored Delete Markers: ${restoredDeleteMarkers}`);
    console.log(`  - Matched Submissions: ${matchedSubmissionVersions}`);
    console.log(`  - Matched Case Documents: ${matchedCaseDocuments}`);
  }

  return report;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const dirArg = args.find((a) => a.startsWith('--dir='))?.split('=')[1];
  const dbArg = args.find((a) => a.startsWith('--database-url='))?.split('=')[1];
  const allowOverwrite = args.includes('--allow-overwrite');

  if (!dirArg) {
    console.error('Usage: npx tsx scripts/restore-storage.ts --dir=<backup_dir> [--database-url=<url>] [--allow-overwrite]');
    process.exit(1);
  }

  restoreStorage({ backupDir: dirArg, databaseUrl: dbArg, allowOverwrite })
    .then((r) => process.exit(r.success ? 0 : 1))
    .catch((err) => {
      console.error('[Restore-Storage] Fatal Error:', err.message);
      process.exit(1);
    });
}
