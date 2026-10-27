import {
  S3Client,
  HeadObjectCommand,
  GetObjectCommand,
  CopyObjectCommand,
  DeleteObjectCommand,
  PutObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createHash } from 'crypto';
import { StorageDriver, StorageObjectMetadata } from '../upload/types';

export class S3StorageDriver implements StorageDriver {
  private client: S3Client;

  constructor(
    endpoint?: string,
    region?: string,
    credentials?: { accessKeyId: string; secretAccessKey: string }
  ) {
    const accessKeyId =
      credentials?.accessKeyId ||
      process.env.S3_ACCESS_KEY_ID ||
      process.env.AWS_ACCESS_KEY_ID ||
      'minioadmin';
    const secretAccessKey =
      credentials?.secretAccessKey ||
      process.env.S3_SECRET_ACCESS_KEY ||
      process.env.AWS_SECRET_ACCESS_KEY ||
      'minioadminpassword';

    const forcePathStyle =
      process.env.S3_FORCE_PATH_STYLE !== undefined
        ? process.env.S3_FORCE_PATH_STYLE === 'true'
        : true;

    this.client = new S3Client({
      endpoint: endpoint || process.env.S3_ENDPOINT || 'http://localhost:9000',
      region: region || process.env.S3_REGION || process.env.AWS_REGION || 'us-east-1',
      credentials: {
        accessKeyId,
        secretAccessKey,
      },
      forcePathStyle, // Required for MinIO / local S3-compatible storage
    });
  }

  /**
   * Returns the underlying AWS S3Client instance for bucket administration / test management
   */
  getClient(): S3Client {
    return this.client;
  }

  /**
   * Retrieves object metadata, ETag, SHA-256 (if checksum enabled), and versionId
   */
  async headObject(bucket: string, key: string, versionId?: string): Promise<StorageObjectMetadata | null> {
    const hasValidVersion =
      versionId && versionId !== 'default_version' && versionId !== 'null';

    try {
      const res = await this.client.send(
        new HeadObjectCommand({
          Bucket: bucket,
          Key: key,
          VersionId: hasValidVersion ? versionId : undefined,
          ChecksumMode: 'ENABLED',
        })
      );

      if (!res.ContentLength || !res.LastModified) {
        return null;
      }

      // Extract trustworthy SHA-256 checksum from S3 ChecksumSHA256
      // NEVER fall back to ETag! ETag is an MD5 or multipart hash, not a SHA-256 digest.
      let sha256: string | null = null;
      if (res.ChecksumSHA256) {
        const raw = res.ChecksumSHA256.trim();
        // Standard AWS S3 ChecksumSHA256 is base64-encoded 32-byte digest (44 chars ending in '=')
        if (/^[A-Za-z0-9+/]{43}=$/.test(raw)) {
          sha256 = Buffer.from(raw, 'base64').toString('hex');
        } else if (/^[a-fA-F0-9]{64}$/.test(raw)) {
          sha256 = raw.toLowerCase();
        } else {
          try {
            const buf = Buffer.from(raw, 'base64');
            if (buf.length === 32) {
              sha256 = buf.toString('hex');
            } else {
              sha256 = raw;
            }
          } catch {
            sha256 = raw;
          }
        }
      }

      return {
        versionId: res.VersionId || 'default_version',
        eTag: res.ETag ? res.ETag.replace(/"/g, '') : '',
        contentLength: BigInt(res.ContentLength),
        lastModified: res.LastModified,
        sha256,
      };
    } catch (err: any) {
      if (err.name === 'NotFound' || err.$metadata?.httpStatusCode === 404) {
        return null;
      }
      throw err;
    }
  }

  /**
   * Fetches specific byte range for magic-byte and file-header signature verification
   */
  async getRangedBytes(
    bucket: string,
    key: string,
    versionId: string,
    start: number,
    end: number
  ): Promise<Buffer> {
    const hasValidVersion =
      versionId && versionId !== 'default_version' && versionId !== 'null';

    const res = await this.client.send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: key,
        VersionId: hasValidVersion ? versionId : undefined,
        Range: `bytes=${start}-${end}`,
      })
    );

    if (!res.Body) {
      throw new Error(`Failed to read byte range [${start}-${end}] for s3://${bucket}/${key}`);
    }

    const byteArray = await res.Body.transformToByteArray();
    return Buffer.from(byteArray);
  }

  /**
   * Retrieves full object buffer from storage
   */
  async getObject(bucket: string, key: string, versionId?: string): Promise<Buffer> {
    const hasValidVersion =
      versionId && versionId !== 'default_version' && versionId !== 'null';

    const res = await this.client.send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: key,
        VersionId: hasValidVersion ? versionId : undefined,
      })
    );

    if (!res.Body) {
      throw new Error(`Failed to read object body for s3://${bucket}/${key}`);
    }

    const byteArray = await res.Body.transformToByteArray();
    return Buffer.from(byteArray);
  }

  /**
   * Concurrently computes full-object SHA-256 digest, extracts leading header bytes,
   * and returns full storage metadata in a single streaming pass, eliminating redundant HeadObject requests.
   */
  async inspectObject(
    bucket: string,
    key: string,
    versionId?: string,
    headerByteCount: number = 8
  ): Promise<import('../upload/types').InspectObjectResult | null> {
    const hasValidVersion =
      versionId && versionId !== 'default_version' && versionId !== 'null';

    let res;
    try {
      res = await this.client.send(
        new GetObjectCommand({
          Bucket: bucket,
          Key: key,
          VersionId: hasValidVersion ? versionId : undefined,
        })
      );
    } catch (err: any) {
      if (
        err.name === 'NoSuchKey' ||
        err.name === 'NotFound' ||
        err.$metadata?.httpStatusCode === 404
      ) {
        return null;
      }
      throw err;
    }

    if (!res.Body) {
      return null;
    }

    const hash = createHash('sha256');
    const stream = res.Body as any;
    let headerBytes = Buffer.alloc(0);

    if (typeof stream.transformToByteArray === 'function') {
      const bytes = await stream.transformToByteArray();
      hash.update(bytes);
      headerBytes = Buffer.from(bytes.subarray(0, headerByteCount));
    } else {
      for await (const chunk of stream) {
        hash.update(chunk);
        if (headerBytes.length < headerByteCount) {
          const needed = headerByteCount - headerBytes.length;
          const slice = Buffer.isBuffer(chunk)
            ? chunk.subarray(0, needed)
            : Buffer.from(chunk).subarray(0, needed);
          headerBytes = Buffer.concat([headerBytes, slice]);
        }
      }
    }

    return {
      sha256: hash.digest('hex'),
      headerBytes,
      contentLength: BigInt(res.ContentLength || 0),
      lastModified: res.LastModified || new Date(),
      versionId: res.VersionId || 'default_version',
      eTag: res.ETag ? res.ETag.replace(/"/g, '') : '',
    };
  }

  /**
   * Authoritatively computes full-object SHA-256 digest by streaming the object from storage.
   * Used when the storage provider does not provide native ChecksumSHA256 in HeadObject.
   */
  async computeObjectSha256(bucket: string, key: string, versionId?: string): Promise<string> {
    const result = await this.inspectObject(bucket, key, versionId, 0);
    if (!result) {
      throw new Error(`Failed to compute sha256: object not found for s3://${bucket}/${key}`);
    }
    return result.sha256;
  }

  /**
   * Performs conditional S3 object promotion using CopySourceIfMatch to ensure quarantine ETag hasn't mutated
   */
  async copyObject(params: {
    sourceBucket: string;
    sourceKey: string;
    sourceVersionId: string;
    sourceETag: string;
    destBucket: string;
    destKey: string;
  }): Promise<{ destVersionId: string }> {
    const hasValidVersion =
      params.sourceVersionId &&
      params.sourceVersionId !== 'default_version' &&
      params.sourceVersionId !== 'null';

    const copySource = `${params.sourceBucket}/${params.sourceKey}${
      hasValidVersion ? `?versionId=${params.sourceVersionId}` : ''
    }`;

    const res = await this.client.send(
      new CopyObjectCommand({
        Bucket: params.destBucket,
        Key: params.destKey,
        CopySource: copySource,
        CopySourceIfMatch: params.sourceETag,
      })
    );

    return {
      destVersionId: res.VersionId || `promoted_${Date.now()}`,
    };
  }

  /**
   * Deletes object from quarantine after verification or rejection
   */
  async deleteObject(bucket: string, key: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: bucket,
        Key: key,
      })
    );
  }

  /**
   * Issues a short-lived presigned PUT URL for direct client-to-quarantine upload
   */
  async getPresignedUploadUrl(
    bucket: string,
    key: string,
    expectedMimeType: string,
    expiresInSeconds: number = 300
  ): Promise<string> {
    const command = new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      ContentType: expectedMimeType,
    });

    return getSignedUrl(this.client, command, { expiresIn: expiresInSeconds });
  }

  /**
   * Direct server-side upload of a buffer into storage (used for case documents / resources)
   */
  async putObject(
    bucket: string,
    key: string,
    body: Buffer | Uint8Array,
    contentType: string = 'application/octet-stream'
  ): Promise<{ eTag: string }> {
    const res = await this.client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      })
    );
    return { eTag: res.ETag ? res.ETag.replace(/"/g, '') : '' };
  }

  /**
   * Issues a short-lived presigned GET URL for authorized downloads
   */
  async getPresignedDownloadUrl(
    bucket: string,
    key: string,
    expiresInSeconds: number = 300
  ): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: bucket,
      Key: key,
    });
    return getSignedUrl(this.client, command, { expiresIn: expiresInSeconds });
  }
}

export const defaultStorageDriver = new S3StorageDriver();
