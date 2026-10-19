import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import {
  ListObjectVersionsCommand,
  ListObjectVersionsCommandOutput,
  GetObjectCommand,
  GetBucketVersioningCommand,
} from '@aws-sdk/client-s3';
import { S3StorageDriver } from '../src/server/storage/s3-driver';
import { signManifest, SignedManifestMetadata } from '../src/server/backup/manifest-auth';
import { SnapshotBoundaryViolationError } from '../src/server/backup/snapshot-coordinator';

export interface StorageObjectBackupEntry {
  bucket: string;
  key: string;
  versionId: string;
  isLatest: boolean;
  isDeleteMarker: boolean;
  sizeBytes: number;
  sha256: string;
  contentType: string;
  lastModifiedUtc: string;
  versionOrder: number;
  localRelativePath: string;
}

export interface StorageBackupManifest extends SignedManifestMetadata {
  timestampUtc: string;
  buckets: string[];
  totalObjects: number;
  totalVersions: number;
  totalDeleteMarkers: number;
  totalBytes: number;
  bucketVersioningStatus: Record<string, string>;
  objects: StorageObjectBackupEntry[];
}

export async function createStorageBackup(options?: {
  buckets?: string[];
  outputDir?: string;
  storageDriver?: S3StorageDriver;
  signingKey?: string;
  snapshotStartedAt?: Date;
  failOnConcurrentMutation?: boolean;
}): Promise<{ backupDir: string; manifestPath: string; manifest: StorageBackupManifest }> {
  const driver = options?.storageDriver || new S3StorageDriver();
  const s3 = driver.getClient();

  const buckets = options?.buckets || [
    process.env.S3_ACCEPTED_BUCKET || 'commercium-accepted',
    process.env.S3_QUARANTINE_BUCKET || 'commercium-quarantine',
  ];

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir =
    options?.outputDir || path.resolve(process.cwd(), `backups/storage/storage_backup_${timestamp}`);
  fs.mkdirSync(backupDir, { recursive: true });

  const manifestPath = path.join(backupDir, 'storage_manifest.json');
  console.log(`[Backup-Storage] Starting Version-Aware Object Storage Backup...`);
  console.log(`[Backup-Storage] Source Buckets: ${buckets.join(', ')}`);
  console.log(`[Backup-Storage] Output Directory: ${backupDir}`);

  const objects: StorageObjectBackupEntry[] = [];
  let totalBytes = 0;
  let totalVersions = 0;
  let totalDeleteMarkers = 0;
  const bucketVersioningStatus: Record<string, string> = {};

  for (const bucket of buckets) {
    console.log(`[Backup-Storage] Inspecting bucket: ${bucket}`);

    // Detect bucket versioning configuration
    try {
      const verRes = await s3.send(new GetBucketVersioningCommand({ Bucket: bucket }));
      bucketVersioningStatus[bucket] = verRes.Status || 'Suspended';
    } catch {
      bucketVersioningStatus[bucket] = 'Unknown';
    }
    console.log(`  -> Versioning status: ${bucketVersioningStatus[bucket]}`);

    // Collect all versions and delete markers using ListObjectVersions
    let keyMarker: string | undefined = undefined;
    let versionIdMarker: string | undefined = undefined;
    const rawEntries: Array<{
      key: string;
      versionId: string;
      isLatest: boolean;
      lastModified: Date;
      isDeleteMarker: boolean;
      size: number;
    }> = [];

    do {
      const listRes: ListObjectVersionsCommandOutput = await s3.send(
        new ListObjectVersionsCommand({
          Bucket: bucket,
          KeyMarker: keyMarker,
          VersionIdMarker: versionIdMarker,
        })
      );

      for (const item of listRes.Versions || []) {
        if (!item.Key) continue;
        const lastMod = item.LastModified || new Date();
        if (
          options?.failOnConcurrentMutation !== false &&
          options?.snapshotStartedAt &&
          lastMod.getTime() >= options.snapshotStartedAt.getTime()
        ) {
          throw new SnapshotBoundaryViolationError(
            `SAFETY VIOLATION: Snapshot capture boundary violation. Concurrent write detected on storage during snapshot window: ` +
              `bucket '${bucket}', key '${item.Key}', versionId '${item.VersionId}', lastModified '${lastMod.toISOString()}' >= snapshotStartedAt '${options.snapshotStartedAt.toISOString()}'. ` +
              `Aborting snapshot to prevent uncoordinated or skewed state.`
          );
        }
        rawEntries.push({
          key: item.Key,
          versionId: item.VersionId || 'null',
          isLatest: Boolean(item.IsLatest),
          lastModified: lastMod,
          isDeleteMarker: false,
          size: item.Size ?? 0,
        });
      }

      for (const marker of listRes.DeleteMarkers || []) {
        if (!marker.Key) continue;
        const lastMod = marker.LastModified || new Date();
        if (
          options?.failOnConcurrentMutation !== false &&
          options?.snapshotStartedAt &&
          lastMod.getTime() >= options.snapshotStartedAt.getTime()
        ) {
          throw new SnapshotBoundaryViolationError(
            `SAFETY VIOLATION: Snapshot capture boundary violation. Concurrent delete marker detected on storage during snapshot window: ` +
              `bucket '${bucket}', key '${marker.Key}', versionId '${marker.VersionId}', lastModified '${lastMod.toISOString()}' >= snapshotStartedAt '${options.snapshotStartedAt.toISOString()}'. ` +
              `Aborting snapshot to prevent uncoordinated or skewed state.`
          );
        }
        rawEntries.push({
          key: marker.Key,
          versionId: marker.VersionId || 'null',
          isLatest: Boolean(marker.IsLatest),
          lastModified: lastMod,
          isDeleteMarker: true,
          size: 0,
        });
      }

      keyMarker = listRes.NextKeyMarker;
      versionIdMarker = listRes.NextVersionIdMarker;
    } while (keyMarker || versionIdMarker);

    // Group entries by key and sort chronologically (oldest to newest) to determine exact version ordering
    const entriesByKey = new Map<string, typeof rawEntries>();
    for (const entry of rawEntries) {
      if (!entriesByKey.has(entry.key)) {
        entriesByKey.set(entry.key, []);
      }
      entriesByKey.get(entry.key)!.push(entry);
    }

    for (const [key, keyEntries] of entriesByKey.entries()) {
      // Sort oldest first (ascending by lastModified)
      keyEntries.sort((a, b) => a.lastModified.getTime() - b.lastModified.getTime());

      for (let order = 0; order < keyEntries.length; order++) {
        const item = keyEntries[order];

        if (item.isDeleteMarker) {
          totalDeleteMarkers++;
          objects.push({
            bucket,
            key: item.key,
            versionId: item.versionId,
            isLatest: item.isLatest,
            isDeleteMarker: true,
            sizeBytes: 0,
            sha256: '',
            contentType: 'application/octet-stream',
            lastModifiedUtc: item.lastModified.toISOString(),
            versionOrder: order + 1,
            localRelativePath: '',
          });
          console.log(`  -> Archived Delete Marker: ${bucket}/${item.key} (vId: ${item.versionId}, order: ${order + 1})`);
          continue;
        }

        // Fetch regular version content
        const getRes = await s3.send(
          new GetObjectCommand({
            Bucket: bucket,
            Key: item.key,
            VersionId: item.versionId !== 'null' ? item.versionId : undefined,
          })
        );

        if (!getRes.Body) {
          throw new Error(`Failed to read object body for s3://${bucket}/${item.key}?versionId=${item.versionId}`);
        }

        const bytes = Buffer.from(await getRes.Body.transformToByteArray());
        const sha256 = createHash('sha256').update(bytes).digest('hex');

        // Destination file on disk: separate per version to avoid collisions
        const safeVer = item.versionId.replace(/[^a-zA-Z0-9_-]/g, '_');
        const relPath = path.join(bucket, `${item.key}.__ver_${safeVer}.bin`);
        const fullPath = path.join(backupDir, relPath);
        fs.mkdirSync(path.dirname(fullPath), { recursive: true });
        fs.writeFileSync(fullPath, bytes);

        totalBytes += bytes.length;
        totalVersions++;

        objects.push({
          bucket,
          key: item.key,
          versionId: item.versionId,
          isLatest: item.isLatest,
          isDeleteMarker: false,
          sizeBytes: bytes.length,
          sha256,
          contentType: getRes.ContentType || 'application/octet-stream',
          lastModifiedUtc: item.lastModified.toISOString(),
          versionOrder: order + 1,
          localRelativePath: relPath,
        });

        console.log(
          `  -> Backed up Version: ${bucket}/${item.key} (vId: ${item.versionId}, order: ${order + 1}, bytes: ${bytes.length}, sha: ${sha256.slice(0, 12)}...)`
        );
      }
    }
  }

  // Post-capture boundary verification: re-check latest versions to ensure no writes landed during download
  if (options?.failOnConcurrentMutation !== false && options?.snapshotStartedAt) {
    for (const bucket of buckets) {
      const postCheck: ListObjectVersionsCommandOutput = await s3.send(
        new ListObjectVersionsCommand({
          Bucket: bucket,
          MaxKeys: 100,
        })
      );
      for (const v of postCheck.Versions || []) {
        if (v.LastModified && v.LastModified.getTime() >= options.snapshotStartedAt.getTime()) {
          throw new SnapshotBoundaryViolationError(
            `SAFETY VIOLATION: Snapshot capture boundary violation. Concurrent write detected on storage during snapshot window: ` +
              `bucket '${bucket}', key '${v.Key}', versionId '${v.VersionId}', lastModified '${v.LastModified.toISOString()}' >= snapshotStartedAt '${options.snapshotStartedAt.toISOString()}'. ` +
              `Aborting snapshot to prevent uncoordinated or skewed state.`
          );
        }
      }
      for (const m of postCheck.DeleteMarkers || []) {
        if (m.LastModified && m.LastModified.getTime() >= options.snapshotStartedAt.getTime()) {
          throw new SnapshotBoundaryViolationError(
            `SAFETY VIOLATION: Snapshot capture boundary violation. Concurrent delete marker detected on storage during snapshot window: ` +
              `bucket '${bucket}', key '${m.Key}', versionId '${m.VersionId}', lastModified '${m.LastModified.toISOString()}' >= snapshotStartedAt '${options.snapshotStartedAt.toISOString()}'. ` +
              `Aborting snapshot to prevent uncoordinated or skewed state.`
          );
        }
      }
    }
  }

  const unsignedManifest = {
    timestampUtc: new Date().toISOString(),
    buckets,
    totalObjects: objects.length,
    totalVersions,
    totalDeleteMarkers,
    totalBytes,
    bucketVersioningStatus,
    objects,
  };

  // Authenticate and cryptographically sign the storage manifest
  const manifest: StorageBackupManifest = signManifest(unsignedManifest, options?.signingKey);

  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

  console.log(
    `[Backup-Storage] ✅ Storage Backup Completed: ${totalVersions} versions, ${totalDeleteMarkers} delete markers, ${totalBytes} bytes.`
  );
  console.log(`[Backup-Storage] Manifest Authenticated (HMAC-SHA-256): ${manifest.signature.slice(0, 16)}...`);
  console.log(`[Backup-Storage] Manifest: ${manifestPath}`);

  return { backupDir, manifestPath, manifest };
}

if (require.main === module) {
  createStorageBackup()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[Backup-Storage] Fatal Error:', err.message);
      process.exit(1);
    });
}
