import { S3StorageDriver } from './s3-driver';
import { DbFallbackStorageDriver, isDbFallbackStorageActive } from './db-blob-driver';

/**
 * Returns S3StorageDriver when S3/MinIO env configuration is present (or in tests),
 * and automatically falls back to DbFallbackStorageDriver on deployments without S3.
 */
export function getDefaultStorageDriver(): S3StorageDriver {
  if (isDbFallbackStorageActive()) {
    return new DbFallbackStorageDriver();
  }
  return new S3StorageDriver();
}
