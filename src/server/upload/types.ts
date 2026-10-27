export interface StorageObjectMetadata {
  versionId: string;
  eTag: string;
  contentLength: bigint;
  lastModified: Date;
  sha256?: string | null;
}

export interface InspectObjectResult {
  sha256: string;
  headerBytes: Buffer;
  contentLength?: bigint;
  lastModified?: Date;
  versionId?: string;
  eTag?: string;
}

export interface StorageDriver {
  headObject(bucket: string, key: string, versionId?: string): Promise<StorageObjectMetadata | null>;
  getObject?(bucket: string, key: string, versionId?: string): Promise<Buffer>;
  getRangedBytes(bucket: string, key: string, versionId: string, start: number, end: number): Promise<Buffer>;
  computeObjectSha256?(bucket: string, key: string, versionId?: string): Promise<string>;
  inspectObject?(
    bucket: string,
    key: string,
    versionId?: string,
    headerByteCount?: number
  ): Promise<InspectObjectResult | null>;
  copyObject(params: {
    sourceBucket: string;
    sourceKey: string;
    sourceVersionId: string;
    sourceETag: string;
    destBucket: string;
    destKey: string;
  }): Promise<{ destVersionId: string }>;
  deleteObject(bucket: string, key: string, versionId?: string): Promise<void>;
}

export interface FinalizeUploadInput {
  attemptId: string;
  quarantineBucket: string;
  acceptedBucket: string;
  fileName: string;
  mimeType: string;
  isRecovery?: boolean;
  expectedChecksumSha256?: string;
  prefetchedSubmission?: {
    id: string;
    round: {
      maxFileSizeBytes: bigint;
      deadlineUtc: Date;
      gracePeriodSeconds: number;
      allowLateSubmissions: boolean;
    };
  };
}

export interface FinalizeUploadResult {
  status: 'ACCEPTED' | 'LATE' | 'SUPERSEDED' | 'REJECTED' | 'PENDING_RETRY' | 'ALREADY_FINALIZED';
  submissionVersionId?: string;
  versionNumber?: number;
  isCurrentVersion?: boolean;
  rejectionReason?: string;
}
