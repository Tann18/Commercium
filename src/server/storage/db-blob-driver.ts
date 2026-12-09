import { createHash, createHmac, randomUUID, timingSafeEqual } from 'crypto';
import { prisma } from '@/server/db/client';
import { InspectObjectResult, StorageObjectMetadata } from '../upload/types';
import { S3StorageDriver } from './s3-driver';

export interface BlobTokenPayload {
  op: 'PUT' | 'GET';
  bucket: string;
  key: string;
  contentType?: string;
  exp: number;
}

let tableEnsured = false;

function getSigningKey(): Buffer {
  const secret =
    process.env.SESSION_SECRET ||
    process.env.MFA_ENCRYPTION_KEY ||
    process.env.DATABASE_URL ||
    'commercium-demo-blob-fallback-key';
  return createHash('sha256').update(secret).digest();
}

export function signBlobToken(payload: BlobTokenPayload): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', getSigningKey()).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyBlobToken(token: string): BlobTokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = createHmac('sha256', getSigningKey()).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as BlobTokenPayload;
    if (!parsed || typeof parsed.exp !== 'number' || Date.now() > parsed.exp) {
      return null;
    }
    if ((parsed.op !== 'PUT' && parsed.op !== 'GET') || !parsed.bucket || !parsed.key) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function isDbFallbackStorageActive(): boolean {
  if (process.env.S3_FORCE_DB_FALLBACK === 'true') {
    return true;
  }
  if (process.env.NODE_ENV === 'test' || process.env.VITEST) {
    return false;
  }
  const endpoint = process.env.S3_ENDPOINT?.trim() || '';
  const hasRealRemoteS3 =
    Boolean(endpoint && !/localhost|127\.0\.0\.1|minio/i.test(endpoint)) ||
    Boolean(!endpoint && process.env.AWS_ACCESS_KEY_ID?.trim() && !process.env.VERCEL);
  if (process.env.VERCEL) {
    return !endpoint || /localhost|127\.0\.0\.1|minio/i.test(endpoint);
  }
  return !hasRealRemoteS3 && !process.env.AWS_ACCESS_KEY_ID?.trim();
}

export async function ensureDemoBlobTable(): Promise<void> {
  if (tableEnsured) return;
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "_demo_blob_storage" (
      "bucket" TEXT NOT NULL,
      "key" TEXT NOT NULL,
      "version_id" TEXT NOT NULL,
      "etag" TEXT NOT NULL,
      "sha256" TEXT NOT NULL,
      "content_type" TEXT NOT NULL,
      "content_length" BIGINT NOT NULL,
      "data" BYTEA NOT NULL,
      "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY ("bucket", "key")
    );
  `);
  tableEnsured = true;
}

interface BlobRow {
  bucket: string;
  key: string;
  version_id: string;
  etag: string;
  sha256: string;
  content_type: string;
  content_length: bigint;
  data: Uint8Array;
  updated_at: Date;
}

export class DbFallbackStorageDriver extends S3StorageDriver {
  constructor() {
    super('http://db-fallback.local', 'us-east-1', {
      accessKeyId: 'db-fallback',
      secretAccessKey: 'db-fallback',
    });
  }

  async checkHealthy(): Promise<boolean> {
    await ensureDemoBlobTable();
    await prisma.$queryRaw`SELECT 1 FROM "_demo_blob_storage" LIMIT 1`;
    return true;
  }

  override async headObject(
    bucket: string,
    key: string,
    versionId?: string
  ): Promise<StorageObjectMetadata | null> {
    await ensureDemoBlobTable();
    const hasValidVersion = versionId && versionId !== 'default_version' && versionId !== 'null';

    const rows = hasValidVersion
      ? await prisma.$queryRaw<Omit<BlobRow, 'data'>[]>`
          SELECT "bucket", "key", "version_id", "etag", "sha256", "content_type", "content_length", "updated_at"
          FROM "_demo_blob_storage"
          WHERE "bucket" = ${bucket} AND "key" = ${key} AND "version_id" = ${versionId}
          LIMIT 1
        `
      : await prisma.$queryRaw<Omit<BlobRow, 'data'>[]>`
          SELECT "bucket", "key", "version_id", "etag", "sha256", "content_type", "content_length", "updated_at"
          FROM "_demo_blob_storage"
          WHERE "bucket" = ${bucket} AND "key" = ${key}
          LIMIT 1
        `;

    const row = rows[0];
    if (!row) return null;

    return {
      versionId: row.version_id,
      eTag: row.etag,
      contentLength: BigInt(row.content_length),
      lastModified: new Date(row.updated_at),
      sha256: row.sha256,
    };
  }

  override async getRangedBytes(
    bucket: string,
    key: string,
    versionId: string,
    start: number,
    end: number
  ): Promise<Buffer> {
    const full = await this.getObject(bucket, key, versionId);
    return full.subarray(start, end + 1);
  }

  override async getObject(bucket: string, key: string, versionId?: string): Promise<Buffer> {
    const row = await this.getBlobWithMetadata(bucket, key, versionId);
    if (!row) {
      throw new Error(`Object not found in DB fallback storage: ${bucket}/${key}`);
    }
    return Buffer.from(row.data);
  }

  async getBlobWithMetadata(
    bucket: string,
    key: string,
    versionId?: string
  ): Promise<{ data: Buffer; contentType: string; eTag: string; sha256: string; versionId: string } | null> {
    await ensureDemoBlobTable();
    const hasValidVersion = versionId && versionId !== 'default_version' && versionId !== 'null';

    const rows = hasValidVersion
      ? await prisma.$queryRaw<BlobRow[]>`
          SELECT "bucket", "key", "version_id", "etag", "sha256", "content_type", "content_length", "data", "updated_at"
          FROM "_demo_blob_storage"
          WHERE "bucket" = ${bucket} AND "key" = ${key} AND "version_id" = ${versionId}
          LIMIT 1
        `
      : await prisma.$queryRaw<BlobRow[]>`
          SELECT "bucket", "key", "version_id", "etag", "sha256", "content_type", "content_length", "data", "updated_at"
          FROM "_demo_blob_storage"
          WHERE "bucket" = ${bucket} AND "key" = ${key}
          LIMIT 1
        `;

    const row = rows[0];
    if (!row) return null;
    return {
      data: Buffer.from(row.data),
      contentType: row.content_type,
      eTag: row.etag,
      sha256: row.sha256,
      versionId: row.version_id,
    };
  }

  override async inspectObject(
    bucket: string,
    key: string,
    versionId?: string,
    headerByteCount: number = 8
  ): Promise<InspectObjectResult | null> {
    await ensureDemoBlobTable();
    const hasValidVersion = versionId && versionId !== 'default_version' && versionId !== 'null';

    const rows = hasValidVersion
      ? await prisma.$queryRaw<BlobRow[]>`
          SELECT "bucket", "key", "version_id", "etag", "sha256", "content_type", "content_length", "data", "updated_at"
          FROM "_demo_blob_storage"
          WHERE "bucket" = ${bucket} AND "key" = ${key} AND "version_id" = ${versionId}
          LIMIT 1
        `
      : await prisma.$queryRaw<BlobRow[]>`
          SELECT "bucket", "key", "version_id", "etag", "sha256", "content_type", "content_length", "data", "updated_at"
          FROM "_demo_blob_storage"
          WHERE "bucket" = ${bucket} AND "key" = ${key}
          LIMIT 1
        `;

    const row = rows[0];
    if (!row) return null;
    const buf = Buffer.from(row.data);

    return {
      sha256: row.sha256,
      headerBytes: buf.subarray(0, headerByteCount),
      contentLength: BigInt(row.content_length),
      lastModified: new Date(row.updated_at),
      versionId: row.version_id,
      eTag: row.etag,
    };
  }

  override async computeObjectSha256(
    bucket: string,
    key: string,
    versionId?: string
  ): Promise<string> {
    const inspected = await this.inspectObject(bucket, key, versionId, 0);
    if (!inspected) {
      throw new Error(`Failed to compute sha256: object not found for ${bucket}/${key}`);
    }
    return inspected.sha256;
  }

  override async copyObject(params: {
    sourceBucket: string;
    sourceKey: string;
    sourceVersionId: string;
    sourceETag: string;
    destBucket: string;
    destKey: string;
  }): Promise<{ destVersionId: string }> {
    await ensureDemoBlobTable();
    const source = await this.getBlobWithMetadata(
      params.sourceBucket,
      params.sourceKey,
      params.sourceVersionId
    );
    if (!source) {
      throw new Error(`Source blob missing: ${params.sourceBucket}/${params.sourceKey}`);
    }
    if (params.sourceETag && source.eTag !== params.sourceETag) {
      throw new Error('Conditional copy failed: source ETag mismatch');
    }

    const destVersionId = `dbv_${Date.now()}_${randomUUID().slice(0, 8)}`;
    const contentLength = BigInt(source.data.length);

    await prisma.$executeRaw`
      INSERT INTO "_demo_blob_storage" (
        "bucket", "key", "version_id", "etag", "sha256", "content_type", "content_length", "data", "updated_at"
      ) VALUES (
        ${params.destBucket},
        ${params.destKey},
        ${destVersionId},
        ${source.eTag},
        ${source.sha256},
        ${source.contentType},
        ${contentLength},
        ${source.data},
        NOW()
      )
      ON CONFLICT ("bucket", "key") DO UPDATE SET
        "version_id" = EXCLUDED."version_id",
        "etag" = EXCLUDED."etag",
        "sha256" = EXCLUDED."sha256",
        "content_type" = EXCLUDED."content_type",
        "content_length" = EXCLUDED."content_length",
        "data" = EXCLUDED."data",
        "updated_at" = NOW()
    `;

    return { destVersionId };
  }

  override async deleteObject(bucket: string, key: string): Promise<void> {
    await ensureDemoBlobTable();
    await prisma.$executeRaw`
      DELETE FROM "_demo_blob_storage"
      WHERE "bucket" = ${bucket} AND "key" = ${key}
    `;
  }

  override async getPresignedUploadUrl(
    bucket: string,
    key: string,
    expectedMimeType: string,
    expiresInSeconds: number = 300
  ): Promise<string> {
    const token = signBlobToken({
      op: 'PUT',
      bucket,
      key,
      contentType: expectedMimeType,
      exp: Date.now() + expiresInSeconds * 1000,
    });
    return `/api/storage/blob?token=${encodeURIComponent(token)}`;
  }

  override async putObject(
    bucket: string,
    key: string,
    body: Buffer | Uint8Array,
    contentType: string = 'application/octet-stream'
  ): Promise<{ eTag: string }> {
    await ensureDemoBlobTable();
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
    const eTag = createHash('md5').update(buf).digest('hex');
    const sha256 = createHash('sha256').update(buf).digest('hex');
    const versionId = `dbv_${Date.now()}_${randomUUID().slice(0, 8)}`;
    const contentLength = BigInt(buf.length);

    await prisma.$executeRaw`
      INSERT INTO "_demo_blob_storage" (
        "bucket", "key", "version_id", "etag", "sha256", "content_type", "content_length", "data", "updated_at"
      ) VALUES (
        ${bucket},
        ${key},
        ${versionId},
        ${eTag},
        ${sha256},
        ${contentType},
        ${contentLength},
        ${buf},
        NOW()
      )
      ON CONFLICT ("bucket", "key") DO UPDATE SET
        "version_id" = EXCLUDED."version_id",
        "etag" = EXCLUDED."etag",
        "sha256" = EXCLUDED."sha256",
        "content_type" = EXCLUDED."content_type",
        "content_length" = EXCLUDED."content_length",
        "data" = EXCLUDED."data",
        "updated_at" = NOW()
    `;

    return { eTag };
  }

  override async getPresignedDownloadUrl(
    bucket: string,
    key: string,
    expiresInSeconds: number = 300
  ): Promise<string> {
    const token = signBlobToken({
      op: 'GET',
      bucket,
      key,
      exp: Date.now() + expiresInSeconds * 1000,
    });
    return `/api/storage/blob?token=${encodeURIComponent(token)}`;
  }
}
