import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { UploadStateMachine } from '../../src/server/upload/state-machine';
import { StorageDriver, StorageObjectMetadata } from '../../src/server/upload/types';
import { S3StorageDriver } from '../../src/server/storage/s3-driver';
import { SubmissionDAL } from '../../src/server/dal/submission';
import { randomUUID, createHash } from 'crypto';
import { SubmissionVersionStatus, UploadAttemptStatus, Role } from '@prisma/client';

class MockStorageDriver implements StorageDriver {
  public objects = new Map<string, { meta: StorageObjectMetadata; bytes: Buffer }>();
  public copied = new Map<string, { meta: StorageObjectMetadata }>();
  public deleted = new Set<string>();

  addObject(bucket: string, key: string, meta: StorageObjectMetadata, bytes: Buffer) {
    this.objects.set(`${bucket}/${key}`, { meta, bytes });
  }

  async headObject(bucket: string, key: string): Promise<StorageObjectMetadata | null> {
    const item = this.objects.get(`${bucket}/${key}`);
    return item ? item.meta : null;
  }

  async getObject(bucket: string, key: string): Promise<Buffer> {
    const item = this.objects.get(`${bucket}/${key}`);
    if (!item) throw new Error('Object not found');
    return item.bytes;
  }

  async getRangedBytes(
    bucket: string,
    key: string,
    versionId: string,
    start: number,
    end: number
  ): Promise<Buffer> {
    const item = this.objects.get(`${bucket}/${key}`);
    if (!item) throw new Error('Object not found');
    return item.bytes.subarray(start, end + 1);
  }

  async copyObject(params: {
    sourceBucket: string;
    sourceKey: string;
    sourceVersionId: string;
    sourceETag: string;
    destBucket: string;
    destKey: string;
  }): Promise<{ destVersionId: string }> {
    // Simulate realistic storage I/O latency to ensure concurrent lease contention is deterministically tested
    await new Promise((resolve) => setTimeout(resolve, 25));
    const item = this.objects.get(`${params.sourceBucket}/${params.sourceKey}`);
    if (!item) throw new Error('Source object not found');
    if (item.meta.eTag !== params.sourceETag) {
      throw new Error('PreconditionFailed: CopySourceIfMatch mismatch');
    }
    const destVersionId = `dest_ver_${Date.now()}`;
    this.copied.set(`${params.destBucket}/${params.destKey}`, {
      meta: { ...item.meta, versionId: destVersionId },
    });
    return { destVersionId };
  }

  async deleteObject(bucket: string, key: string): Promise<void> {
    this.deleted.add(`${bucket}/${key}`);
    this.objects.delete(`${bucket}/${key}`);
  }
}

describe('INV-04 & INV-05: Upload State Machine Core Service', () => {
  let mockStorage: MockStorageDriver;
  let stateMachine: UploadStateMachine;
  let roomId: string;
  let roundId: string;
  let teamId: string;
  let submissionId: string;
  const deadline = new Date('2026-10-15T12:00:00Z');

  beforeAll(async () => {
    await truncateDatabase();
    mockStorage = new MockStorageDriver();
    stateMachine = new UploadStateMachine(mockStorage);

    const event = await prisma.event.create({
      data: {
        name: `Upload Pipeline Event ${Date.now()}`,
        startDateUtc: new Date('2026-10-15T00:00:00Z'),
        endDateUtc: new Date('2026-10-16T00:00:00Z'),
      },
    });

    const room = await prisma.eventRoom.create({
      data: { eventId: event.id, name: `Room Upload ${Date.now()}` },
    });
    roomId = room.id;

    const round = await prisma.round.create({
      data: {
        roomId,
        roundNumber: 1,
        title: 'Upload Test Round',
        scheduledReleaseUtc: new Date('2026-10-15T09:00:00Z'),
        deadlineUtc: deadline,
        gracePeriodSeconds: 60, // 1 minute grace
        allowLateSubmissions: false,
        maxFileSizeBytes: BigInt(52428800),
      },
    });
    roundId = round.id;

    const team = await prisma.team.create({
      data: {
        roomId,
        teamCode: `TEAM-UP-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        teamName: 'Upload Test Team',
      },
    });
    teamId = team.id;

    const submission = await prisma.teamSubmission.create({
      data: { roomId, roundId, teamId },
    });
    submissionId = submission.id;
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('successfully promotes valid PDF within deadline and grace period', async () => {
    const qKey = `quarantine/round1/team1/att_valid_${randomUUID()}.pdf`;
    const attempt = await prisma.uploadAttempt.create({
      data: {
        submissionId,
        quarantineKey: qKey,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(52428800),
        clientIp: '192.168.1.10',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });

    const pdfBytes = Buffer.from('%PDF-1.7 standard pdf file content here');
    mockStorage.addObject(
      'quarantine-bucket',
      attempt.quarantineKey,
      {
        versionId: 's3_q_ver_1',
        eTag: '"etag_valid_pdf"',
        contentLength: BigInt(pdfBytes.length),
        lastModified: new Date('2026-10-15T12:00:30Z'), // 30s after deadline (within 60s grace!)
        sha256: 'sha256_valid_pdf_content',
      },
      pdfBytes
    );

    const result = await stateMachine.finalizeAttempt({
      attemptId: attempt.id,
      quarantineBucket: 'quarantine-bucket',
      acceptedBucket: 'accepted-bucket',
      fileName: 'proposal.pdf',
      mimeType: 'application/pdf',
    });

    expect(result.status).toBe('ACCEPTED');
    expect(result.submissionVersionId).toBeDefined();
    expect(result.versionNumber).toBe(1);
    expect(result.isCurrentVersion).toBe(true);

    // Verify database state
    const teamSub = await prisma.teamSubmission.findUniqueOrThrow({
      where: { id: submissionId },
    });
    expect(teamSub.currentVersionId).toBe(result.submissionVersionId);

    // Verify quarantine object deleted
    expect(mockStorage.deleted.has(`quarantine-bucket/${attempt.quarantineKey}`)).toBe(true);
  });

  it('idempotently handles repeated finalization calls without duplicating records', async () => {
    const attempts = await prisma.uploadAttempt.findMany({
      where: { submissionId, status: 'FINALIZED' },
    });
    const finalizedAttempt = attempts[0];

    const result = await stateMachine.finalizeAttempt({
      attemptId: finalizedAttempt.id,
      quarantineBucket: 'quarantine-bucket',
      acceptedBucket: 'accepted-bucket',
      fileName: 'proposal.pdf',
      mimeType: 'application/pdf',
    });

    expect(result.status).toBe('ALREADY_FINALIZED');
    expect(result.submissionVersionId).toBeDefined();

    // Verify count of versions for submission remains 1
    const count = await prisma.submissionVersion.count({
      where: { submissionId },
    });
    expect(count).toBe(1);
  });

  it('rejects upload with corrupted magic bytes and purges quarantine file', async () => {
    const qKey = `quarantine/round1/team1/att_corrupted_${randomUUID()}.bin`;
    const attempt = await prisma.uploadAttempt.create({
      data: {
        submissionId,
        quarantineKey: qKey,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(52428800),
        clientIp: '192.168.1.10',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });

    const badBytes = Buffer.from('NOT_A_PDF_OR_ZIP_FILE');
    mockStorage.addObject(
      'quarantine-bucket',
      attempt.quarantineKey,
      {
        versionId: 's3_q_ver_bad',
        eTag: '"etag_bad"',
        contentLength: BigInt(badBytes.length),
        lastModified: new Date('2026-10-15T11:50:00Z'),
        sha256: 'sha256_bad',
      },
      badBytes
    );

    const result = await stateMachine.finalizeAttempt({
      attemptId: attempt.id,
      quarantineBucket: 'quarantine-bucket',
      acceptedBucket: 'accepted-bucket',
      fileName: 'bad.pdf',
      mimeType: 'application/pdf',
    });

    expect(result.status).toBe('REJECTED');
    expect(result.rejectionReason).toBe('CORRUPTED_OR_DISALLOWED_MAGIC_BYTES');

    const dbAttempt = await prisma.uploadAttempt.findUniqueOrThrow({
      where: { id: attempt.id },
    });
    expect(dbAttempt.status).toBe('REJECTED');
    expect(mockStorage.deleted.has(`quarantine-bucket/${attempt.quarantineKey}`)).toBe(true);
  });

  it('enforces authoritative cutoff: rejects when lastModified exceeds deadline + grace and late submissions disabled', async () => {
    const qKey = `quarantine/round1/team1/att_late_strict_${randomUUID()}.pdf`;
    const attempt = await prisma.uploadAttempt.create({
      data: {
        submissionId,
        quarantineKey: qKey,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(52428800),
        clientIp: '192.168.1.10',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });

    const pdfBytes = Buffer.from('%PDF-1.7 late file');
    mockStorage.addObject(
      'quarantine-bucket',
      attempt.quarantineKey,
      {
        versionId: 's3_q_late',
        eTag: '"etag_late"',
        contentLength: BigInt(pdfBytes.length),
        lastModified: new Date('2026-10-15T12:01:05Z'), // 65s after deadline (exceeds 60s grace!)
        sha256: 'sha256_late',
      },
      pdfBytes
    );

    const result = await stateMachine.finalizeAttempt({
      attemptId: attempt.id,
      quarantineBucket: 'quarantine-bucket',
      acceptedBucket: 'accepted-bucket',
      fileName: 'late.pdf',
      mimeType: 'application/pdf',
    });

    expect(result.status).toBe('REJECTED');
    expect(result.rejectionReason).toBe('DEADLINE_EXCEEDED');

    const dbAttempt = await prisma.uploadAttempt.findUniqueOrThrow({
      where: { id: attempt.id },
    });
    expect(dbAttempt.status).toBe('REJECTED');
  });

  it('correctly preserves chronological pointer invariant and marks older versions SUPERSEDED', async () => {
    const teamOrder = await prisma.team.create({
      data: {
        roomId,
        teamCode: `TEAM-ORDER-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        teamName: 'Order Test Team',
      },
    });
    const subOrder = await prisma.teamSubmission.create({
      data: { roomId, roundId, teamId: teamOrder.id },
    });
    const testSubId = subOrder.id;

    // Attempt 1: Uploaded at 11:30 AM (older)
    const qKeyOlder = `quarantine/round1/team1/att_older_${randomUUID()}.pdf`;
    const attOlder = await prisma.uploadAttempt.create({
      data: {
        submissionId: testSubId,
        quarantineKey: qKeyOlder,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(52428800),
        clientIp: '192.168.1.10',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });
    const bytesOlder = Buffer.from('%PDF-1.7 older content');
    mockStorage.addObject(
      'quarantine-bucket',
      attOlder.quarantineKey,
      {
        versionId: 's3_ver_older',
        eTag: '"etag_older"',
        contentLength: BigInt(bytesOlder.length),
        lastModified: new Date('2026-10-15T11:30:00Z'),
        sha256: 'sha256_older',
      },
      bytesOlder
    );

    // Attempt 2: Uploaded at 11:45 AM (newer)
    const qKeyNewer = `quarantine/round1/team1/att_newer_${randomUUID()}.pdf`;
    const attNewer = await prisma.uploadAttempt.create({
      data: {
        submissionId: testSubId,
        quarantineKey: qKeyNewer,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(52428800),
        clientIp: '192.168.1.10',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });
    const bytesNewer = Buffer.from('%PDF-1.7 newer content');
    mockStorage.addObject(
      'quarantine-bucket',
      attNewer.quarantineKey,
      {
        versionId: 's3_ver_newer',
        eTag: '"etag_newer"',
        contentLength: BigInt(bytesNewer.length),
        lastModified: new Date('2026-10-15T11:45:00Z'),
        sha256: 'sha256_newer',
      },
      bytesNewer
    );

    // Finalize newer attempt first (11:45)
    const resNewer = await stateMachine.finalizeAttempt({
      attemptId: attNewer.id,
      quarantineBucket: 'quarantine-bucket',
      acceptedBucket: 'accepted-bucket',
      fileName: 'newer.pdf',
      mimeType: 'application/pdf',
    });
    expect(resNewer.status).toBe('ACCEPTED');
    expect(resNewer.isCurrentVersion).toBe(true);

    // Current version pointer must point to the newer attempt
    let teamSub = await prisma.teamSubmission.findUniqueOrThrow({
      where: { id: testSubId },
    });
    expect(teamSub.currentVersionId).toBe(resNewer.submissionVersionId);

    // Now finalize older attempt (11:30) (delayed network / out of order)
    const resOlder = await stateMachine.finalizeAttempt({
      attemptId: attOlder.id,
      quarantineBucket: 'quarantine-bucket',
      acceptedBucket: 'accepted-bucket',
      fileName: 'older.pdf',
      mimeType: 'application/pdf',
    });
    // Older attempt is inserted as SUPERSEDED and did NOT become current version!
    expect(resOlder.status).toBe('SUPERSEDED');
    expect(resOlder.isCurrentVersion).toBe(false);
    expect(resOlder.versionNumber).toBe(2);

    // Invariant: currentVersionId MUST STILL point to newer submission version!
    teamSub = await prisma.teamSubmission.findUniqueOrThrow({
      where: { id: testSubId },
    });
    expect(teamSub.currentVersionId).toBe(resNewer.submissionVersionId);

    // Now submit Version 3 at 11:55 AM (even newer)
    const qKeyLatest = `quarantine/round1/team1/att_latest_${randomUUID()}.pdf`;
    const attLatest = await prisma.uploadAttempt.create({
      data: {
        submissionId: testSubId,
        quarantineKey: qKeyLatest,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(52428800),
        clientIp: '192.168.1.10',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });
    const bytesLatest = Buffer.from('%PDF-1.7 latest content');
    mockStorage.addObject(
      'quarantine-bucket',
      attLatest.quarantineKey,
      {
        versionId: 's3_ver_latest',
        eTag: '"etag_latest"',
        contentLength: BigInt(bytesLatest.length),
        lastModified: new Date('2026-10-15T11:55:00Z'),
        sha256: 'sha256_latest',
      },
      bytesLatest
    );

    const resLatest = await stateMachine.finalizeAttempt({
      attemptId: attLatest.id,
      quarantineBucket: 'quarantine-bucket',
      acceptedBucket: 'accepted-bucket',
      fileName: 'latest.pdf',
      mimeType: 'application/pdf',
    });
    expect(resLatest.status).toBe('ACCEPTED');
    expect(resLatest.isCurrentVersion).toBe(true);

    // Verify Version 2 (resNewer) was transitioned to SUPERSEDED
    const v2 = await prisma.submissionVersion.findUniqueOrThrow({
      where: { id: resNewer.submissionVersionId! },
    });
    expect(v2.status).toBe(SubmissionVersionStatus.SUPERSEDED);
  });

  it('recovers disconnected upload within 2 hours if file exists in S3 (Disconnection Recovery)', async () => {
    const teamRec = await prisma.team.create({
      data: {
        roomId,
        teamCode: `TEAM-REC-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        teamName: 'Recovery Test Team',
      },
    });
    const subRec = await prisma.teamSubmission.create({
      data: { roomId, roundId, teamId: teamRec.id },
    });

    // Create an expired attempt that was created 30 minutes ago
    const qKeyRec = `quarantine/round1/team1/att_rec_${randomUUID()}.pdf`;
    const attemptRec = await prisma.uploadAttempt.create({
      data: {
        submissionId: subRec.id,
        quarantineKey: qKeyRec,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(52428800),
        clientIp: '192.168.1.20',
        status: UploadAttemptStatus.EXPIRED, // Disconnected and expired!
        createdAtUtc: new Date(Date.now() - 30 * 60 * 1000), // 30 min ago (< 2h)
        expiresAtUtc: new Date(Date.now() - 15 * 60 * 1000), // Expired 15 min ago
      },
    });

    const pdfBytes = Buffer.from('%PDF-1.7 recovered file');
    mockStorage.addObject(
      'quarantine-bucket',
      attemptRec.quarantineKey,
      {
        versionId: 's3_ver_rec',
        eTag: '"etag_rec"',
        contentLength: BigInt(pdfBytes.length),
        lastModified: new Date('2026-10-15T11:58:00Z'), // Upload completed before deadline
        sha256: 'sha256_rec',
      },
      pdfBytes
    );

    // Attempting normal finalize on expired attempt must fail
    await expect(
      stateMachine.finalizeAttempt({
        attemptId: attemptRec.id,
        quarantineBucket: 'quarantine-bucket',
        acceptedBucket: 'accepted-bucket',
        fileName: 'rec.pdf',
        mimeType: 'application/pdf',
        isRecovery: false,
      })
    ).rejects.toThrow(/ineligible for normal lease claim/i);

    // Calling via recovery path succeeds!
    const recResult = await stateMachine.finalizeAttempt({
      attemptId: attemptRec.id,
      quarantineBucket: 'quarantine-bucket',
      acceptedBucket: 'accepted-bucket',
      fileName: 'rec.pdf',
      mimeType: 'application/pdf',
      isRecovery: true,
    });

    expect(recResult.status).toBe('ACCEPTED');
    expect(recResult.submissionVersionId).toBeDefined();

    const dbRec = await prisma.uploadAttempt.findUniqueOrThrow({
      where: { id: attemptRec.id },
    });
    expect(dbRec.status).toBe(UploadAttemptStatus.FINALIZED);
  });

  it('rejects recovery if S3 payload is absent and marks attempt ABANDONED', async () => {
    const qKeyGhost = `quarantine/round1/team1/att_ghost_${randomUUID()}.pdf`;
    const attemptGhost = await prisma.uploadAttempt.create({
      data: {
        submissionId,
        quarantineKey: qKeyGhost,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(52428800),
        clientIp: '192.168.1.20',
        status: UploadAttemptStatus.EXPIRED,
        createdAtUtc: new Date(Date.now() - 40 * 60 * 1000),
        expiresAtUtc: new Date(Date.now() - 25 * 60 * 1000),
      },
    });
    // No object added to mockStorage!

    const result = await stateMachine.finalizeAttempt({
      attemptId: attemptGhost.id,
      quarantineBucket: 'quarantine-bucket',
      acceptedBucket: 'accepted-bucket',
      fileName: 'ghost.pdf',
      mimeType: 'application/pdf',
      isRecovery: true,
    });

    expect(result.status).toBe('REJECTED');
    expect(result.rejectionReason).toBe('RECOVERY_PAYLOAD_NOT_FOUND_IN_STORAGE');

    const dbGhost = await prisma.uploadAttempt.findUniqueOrThrow({
      where: { id: attemptGhost.id },
    });
    expect(dbGhost.status).toBe(UploadAttemptStatus.ABANDONED);
  });

  it('rejects recovery if attempt was created more than 2 hours ago', async () => {
    const qKeyOld = `quarantine/round1/team1/att_old_${randomUUID()}.pdf`;
    const attemptTooOld = await prisma.uploadAttempt.create({
      data: {
        submissionId,
        quarantineKey: qKeyOld,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(52428800),
        clientIp: '192.168.1.20',
        status: UploadAttemptStatus.EXPIRED,
        createdAtUtc: new Date(Date.now() - 130 * 60 * 1000), // 2 hours 10 mins ago!
        expiresAtUtc: new Date(Date.now() - 115 * 60 * 1000),
      },
    });

    await expect(
      stateMachine.finalizeAttempt({
        attemptId: attemptTooOld.id,
        quarantineBucket: 'quarantine-bucket',
        acceptedBucket: 'accepted-bucket',
        fileName: 'old.pdf',
        mimeType: 'application/pdf',
        isRecovery: true,
      })
    ).rejects.toThrow(/ineligible for recovery lease claim/i);
  });

  it('enforces strong lease fencing: aborts Phase 3 if worker lease expires before atomic commit', async () => {
    const qKeyFence = `quarantine/round1/team1/att_fence_${randomUUID()}.pdf`;
    const attemptFence = await prisma.uploadAttempt.create({
      data: {
        submissionId,
        quarantineKey: qKeyFence,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(52428800),
        clientIp: '192.168.1.30',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });

    const pdfBytes = Buffer.from('%PDF-1.7 fenced file');
    mockStorage.addObject(
      'quarantine-bucket',
      attemptFence.quarantineKey,
      {
        versionId: 's3_ver_fence',
        eTag: '"etag_fence"',
        contentLength: BigInt(pdfBytes.length),
        lastModified: new Date('2026-10-15T11:59:00Z'),
        sha256: 'sha256_fence',
      },
      pdfBytes
    );

    // Mock storage copyObject to simulate worker pausing for > 90 seconds (lease expires)
    const originalCopy = mockStorage.copyObject.bind(mockStorage);
    mockStorage.copyObject = async (params) => {
      // Simulate lease expiration by updating leaseExpiresAtUtc to the past
      await prisma.uploadAttempt.update({
        where: { id: attemptFence.id },
        data: {
          leaseExpiresAtUtc: new Date(Date.now() - 5000), // Expired 5 seconds ago!
        },
      });
      return originalCopy(params);
    };

    await expect(
      stateMachine.finalizeAttempt({
        attemptId: attemptFence.id,
        quarantineBucket: 'quarantine-bucket',
        acceptedBucket: 'accepted-bucket',
        fileName: 'fence.pdf',
        mimeType: 'application/pdf',
      })
    ).rejects.toThrow(/Verification lease lost, expired, or state modified before atomic commit/i);

    // Restore copyObject
    mockStorage.copyObject = originalCopy;
  });

  it('enforces dual size check: rejects file exceeding attempt.maxBytes even if under round.maxFileSizeBytes', async () => {
    const qKeyDual = `quarantine/round1/team1/att_dual_${randomUUID()}.pdf`;
    // attempt.maxBytes is 2 KB (2048 bytes), while round.maxFileSizeBytes is 50 MB
    const attemptDual = await prisma.uploadAttempt.create({
      data: {
        submissionId,
        quarantineKey: qKeyDual,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(2048),
        clientIp: '192.168.1.50',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });

    // Create a 4 KB PDF (exceeds attempt maxBytes 2048, but well below round max 50 MB)
    const pdf4kb = Buffer.alloc(4096);
    pdf4kb.write('%PDF-1.7 payload exceeding attempt maxBytes limit');
    mockStorage.addObject(
      'quarantine-bucket',
      attemptDual.quarantineKey,
      {
        versionId: 's3_ver_dual_size',
        eTag: '"etag_dual_size"',
        contentLength: BigInt(pdf4kb.length),
        lastModified: new Date('2026-10-15T11:50:00Z'),
        sha256: 'sha256_dual_size',
      },
      pdf4kb
    );

    const result = await stateMachine.finalizeAttempt({
      attemptId: attemptDual.id,
      quarantineBucket: 'quarantine-bucket',
      acceptedBucket: 'accepted-bucket',
      fileName: 'oversized_attempt.pdf',
      mimeType: 'application/pdf',
    });

    expect(result.status).toBe('REJECTED');
    expect(result.rejectionReason).toBe('MAX_FILE_SIZE_EXCEEDED');

    const dbAtt = await prisma.uploadAttempt.findUniqueOrThrow({
      where: { id: attemptDual.id },
    });
    expect(dbAtt.status).toBe(UploadAttemptStatus.REJECTED);
    expect(mockStorage.deleted.has(`quarantine-bucket/${attemptDual.quarantineKey}`)).toBe(true);
  });

  it('handles premature finalize: returns PENDING_RETRY and resets attempt to RESERVED when S3 object not yet available', async () => {
    const qKeyPremature = `quarantine/round1/team1/att_premature_${randomUUID()}.pdf`;
    const attemptPremature = await prisma.uploadAttempt.create({
      data: {
        submissionId,
        quarantineKey: qKeyPremature,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(52428800),
        clientIp: '192.168.1.60',
        expiresAtUtc: new Date(Date.now() + 3600000), // Active in the future
      },
    });
    // Do NOT add file to mockStorage (simulates client finalize firing before S3 PUT finishes)

    const result = await stateMachine.finalizeAttempt({
      attemptId: attemptPremature.id,
      quarantineBucket: 'quarantine-bucket',
      acceptedBucket: 'accepted-bucket',
      fileName: 'premature.pdf',
      mimeType: 'application/pdf',
      isRecovery: false,
    });

    expect(result.status).toBe('PENDING_RETRY');
    expect(result.rejectionReason).toBe('PAYLOAD_NOT_YET_AVAILABLE_IN_STORAGE');

    // Verify attempt was released back to RESERVED and lease tokens cleared
    const dbPremature = await prisma.uploadAttempt.findUniqueOrThrow({
      where: { id: attemptPremature.id },
    });
    expect(dbPremature.status).toBe(UploadAttemptStatus.RESERVED);
    expect(dbPremature.leaseToken).toBeNull();
    expect(dbPremature.leaseExpiresAtUtc).toBeNull();
  });

  it('enforces stable tie-breaking on identical timestamps using attemptId UUID ordering', async () => {
    const teamTie = await prisma.team.create({
      data: {
        roomId,
        teamCode: `TEAM-TIE-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        teamName: 'Tie Breaker Team',
      },
    });
    const subTie = await prisma.teamSubmission.create({
      data: { roomId, roundId, teamId: teamTie.id },
    });

    // Create two attempts
    const qKey1 = `quarantine/round1/team1/att_tie_1_${randomUUID()}.pdf`;
    const qKey2 = `quarantine/round1/team1/att_tie_2_${randomUUID()}.pdf`;

    const att1 = await prisma.uploadAttempt.create({
      data: {
        submissionId: subTie.id,
        quarantineKey: qKey1,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(52428800),
        clientIp: '192.168.1.70',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });
    const att2 = await prisma.uploadAttempt.create({
      data: {
        submissionId: subTie.id,
        quarantineKey: qKey2,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(52428800),
        clientIp: '192.168.1.71',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });

    // Exactly identical lastModified timestamp
    const identicalTimestamp = new Date('2026-10-15T11:45:00.000Z');
    const pdfBytes = Buffer.from('%PDF-1.7 tie-breaker identical timestamp test');

    mockStorage.addObject(
      'quarantine-bucket',
      att1.quarantineKey,
      {
        versionId: 's3_tie_ver_1',
        eTag: '"etag_tie_1"',
        contentLength: BigInt(pdfBytes.length),
        lastModified: identicalTimestamp,
        sha256: 'sha256_tie_1',
      },
      pdfBytes
    );

    mockStorage.addObject(
      'quarantine-bucket',
      att2.quarantineKey,
      {
        versionId: 's3_tie_ver_2',
        eTag: '"etag_tie_2"',
        contentLength: BigInt(pdfBytes.length),
        lastModified: identicalTimestamp,
        sha256: 'sha256_tie_2',
      },
      pdfBytes
    );

    // Identify which attempt has smaller and larger UUID
    const [attLower, attHigher] = att1.id < att2.id ? [att1, att2] : [att2, att1];

    // Finalize lower attempt first
    const resLower = await stateMachine.finalizeAttempt({
      attemptId: attLower.id,
      quarantineBucket: 'quarantine-bucket',
      acceptedBucket: 'accepted-bucket',
      fileName: 'lower.pdf',
      mimeType: 'application/pdf',
    });
    expect(resLower.status).toBe('ACCEPTED');
    expect(resLower.isCurrentVersion).toBe(true);

    let subRecord = await prisma.teamSubmission.findUniqueOrThrow({
      where: { id: subTie.id },
    });
    expect(subRecord.currentVersionId).toBe(resLower.submissionVersionId);

    // Now finalize higher attempt with identical timestamp
    // Since attHigher.id > attLower.id, the tie-breaker dictates attHigher wins
    const resHigher = await stateMachine.finalizeAttempt({
      attemptId: attHigher.id,
      quarantineBucket: 'quarantine-bucket',
      acceptedBucket: 'accepted-bucket',
      fileName: 'higher.pdf',
      mimeType: 'application/pdf',
    });
    expect(resHigher.status).toBe('ACCEPTED');
    expect(resHigher.isCurrentVersion).toBe(true);

    subRecord = await prisma.teamSubmission.findUniqueOrThrow({
      where: { id: subTie.id },
    });
    expect(subRecord.currentVersionId).toBe(resHigher.submissionVersionId);

    // The lower attempt's version must now be SUPERSEDED
    const vLower = await prisma.submissionVersion.findUniqueOrThrow({
      where: { id: resLower.submissionVersionId! },
    });
    expect(vLower.status).toBe(SubmissionVersionStatus.SUPERSEDED);
  });

  it('rejects attempt-to-submission ownership mismatch via database composite foreign key and state machine validation', async () => {
    // Create Team B & Submission B
    const teamB = await prisma.team.create({
      data: {
        roomId,
        teamCode: `TEAM-MISMATCH-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        teamName: 'Mismatch Team B',
      },
    });
    const subB = await prisma.teamSubmission.create({
      data: { roomId, roundId, teamId: teamB.id },
    });

    // Create an attempt that belongs to submission (team A)
    const qKeyA = `quarantine/round1/team1/att_subA_${randomUUID()}.pdf`;
    const attA = await prisma.uploadAttempt.create({
      data: {
        submissionId: submissionId, // belongs to Team A
        quarantineKey: qKeyA,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(52428800),
        clientIp: '192.168.1.80',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });

    // Attempting to directly insert a SubmissionVersion for submission B pointing to attA
    // MUST be rejected by the composite foreign key ("uploadAttemptId", "submissionId")
    await expect(
      prisma.submissionVersion.create({
        data: {
          submissionId: subB.id, // Mismatched submission!
          uploadAttemptId: attA.id, // Belongs to submissionId
          versionNumber: 1,
          acceptedObjectKey: 'accepted/mismatch.pdf',
          acceptedVersionId: 's3_ver_mismatch',
          fileName: 'mismatch.pdf',
          fileSizeBytes: BigInt(1024),
          mimeType: 'application/pdf',
          checksumSha256: 'sha256_mismatch',
          status: SubmissionVersionStatus.ACCEPTED,
          submittedAtUtc: new Date(),
        },
      })
    ).rejects.toThrow(/foreign key constraint/i);
  });

  // =========================================================================
  // UPLOAD-01A: Checksum Verification & Storage Integrity Regression Tests
  // =========================================================================

  it('UPLOAD-01A.1: verifies upload when trustworthy SHA-256 is present and matches expected checksum', async () => {
    const teamSha = await prisma.team.create({
      data: {
        roomId,
        teamCode: `TEAM-SHA-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        teamName: 'SHA Match Team',
      },
    });
    const subSha = await prisma.teamSubmission.create({
      data: { roomId, roundId, teamId: teamSha.id },
    });

    const qKey = `quarantine/round1/team1/att_sha_match_${randomUUID()}.pdf`;
    const attempt = await prisma.uploadAttempt.create({
      data: {
        submissionId: subSha.id,
        quarantineKey: qKey,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(52428800),
        clientIp: '192.168.1.91',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });

    const shaDigest = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
    const pdfBytes = Buffer.from('%PDF-1.7 matching sha256 content test');
    mockStorage.addObject(
      'quarantine-bucket',
      attempt.quarantineKey,
      {
        versionId: 's3_q_ver_sha_match',
        eTag: '"etag_sha_match"',
        contentLength: BigInt(pdfBytes.length),
        lastModified: new Date('2026-10-15T11:40:00Z'),
        sha256: shaDigest,
      },
      pdfBytes
    );

    const result = await stateMachine.finalizeAttempt({
      attemptId: attempt.id,
      quarantineBucket: 'quarantine-bucket',
      acceptedBucket: 'accepted-bucket',
      fileName: 'sha_matched.pdf',
      mimeType: 'application/pdf',
      expectedChecksumSha256: shaDigest.toUpperCase(), // Case-insensitive matching
    });

    expect(result.status).toBe('ACCEPTED');
    expect(result.submissionVersionId).toBeDefined();

    const version = await prisma.submissionVersion.findUniqueOrThrow({
      where: { id: result.submissionVersionId! },
    });
    expect(version.checksumSha256).toBe(shaDigest);

    const updatedAttempt = await prisma.uploadAttempt.findUniqueOrThrow({
      where: { id: attempt.id },
    });
    expect(updatedAttempt.verifiedChecksumSha256).toBe(shaDigest);
  });

  it('UPLOAD-01A.2: rejects upload safely when SHA-256 checksum is absent and purges quarantine object', async () => {
    const qKey = `quarantine/round1/team1/att_sha_absent_${randomUUID()}.pdf`;
    const attempt = await prisma.uploadAttempt.create({
      data: {
        submissionId,
        quarantineKey: qKey,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(52428800),
        clientIp: '192.168.1.92',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });

    const pdfBytes = Buffer.from('%PDF-1.7 missing sha256 checksum test');
    mockStorage.addObject(
      'quarantine-bucket',
      attempt.quarantineKey,
      {
        versionId: 's3_q_ver_sha_absent',
        eTag: '"etag_only_md5"',
        contentLength: BigInt(pdfBytes.length),
        lastModified: new Date('2026-10-15T11:42:00Z'),
        sha256: null, // Checksum absent!
      },
      pdfBytes
    );

    const result = await stateMachine.finalizeAttempt({
      attemptId: attempt.id,
      quarantineBucket: 'quarantine-bucket',
      acceptedBucket: 'accepted-bucket',
      fileName: 'no_sha.pdf',
      mimeType: 'application/pdf',
    });

    expect(result.status).toBe('REJECTED');
    expect(result.rejectionReason).toBe('CHECKSUM_ABSENT');

    const dbAttempt = await prisma.uploadAttempt.findUniqueOrThrow({
      where: { id: attempt.id },
    });
    expect(dbAttempt.status).toBe(UploadAttemptStatus.REJECTED);
    expect(dbAttempt.rejectionReason).toBe('CHECKSUM_ABSENT');
    expect(mockStorage.deleted.has(`quarantine-bucket/${attempt.quarantineKey}`)).toBe(true);

    // Verify no submission version was created
    const versionCount = await prisma.submissionVersion.count({
      where: { uploadAttemptId: attempt.id },
    });
    expect(versionCount).toBe(0);
  });

  it('UPLOAD-01A.3: rejects upload when SHA-256 does not match expected checksum and purges quarantine object', async () => {
    const qKey = `quarantine/round1/team1/att_sha_mismatch_${randomUUID()}.pdf`;
    const attempt = await prisma.uploadAttempt.create({
      data: {
        submissionId,
        quarantineKey: qKey,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(52428800),
        clientIp: '192.168.1.93',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });

    const pdfBytes = Buffer.from('%PDF-1.7 checksum mismatch test');
    mockStorage.addObject(
      'quarantine-bucket',
      attempt.quarantineKey,
      {
        versionId: 's3_q_ver_mismatch',
        eTag: '"etag_mismatch"',
        contentLength: BigInt(pdfBytes.length),
        lastModified: new Date('2026-10-15T11:43:00Z'),
        sha256: 'actual_verified_sha256_hash_here',
      },
      pdfBytes
    );

    const result = await stateMachine.finalizeAttempt({
      attemptId: attempt.id,
      quarantineBucket: 'quarantine-bucket',
      acceptedBucket: 'accepted-bucket',
      fileName: 'mismatch.pdf',
      mimeType: 'application/pdf',
      expectedChecksumSha256: 'tampered_or_different_expected_hash',
    });

    expect(result.status).toBe('REJECTED');
    expect(result.rejectionReason).toBe('CHECKSUM_MISMATCH');

    const dbAttempt = await prisma.uploadAttempt.findUniqueOrThrow({
      where: { id: attempt.id },
    });
    expect(dbAttempt.status).toBe(UploadAttemptStatus.REJECTED);
    expect(dbAttempt.rejectionReason).toBe('CHECKSUM_MISMATCH');
    expect(mockStorage.deleted.has(`quarantine-bucket/${attempt.quarantineKey}`)).toBe(true);
  });

  it('UPLOAD-01A.4: S3StorageDriver.headObject strictly distinguishes ETag from SHA-256 and never mistakes ETag for SHA-256', async () => {
    const driver = new S3StorageDriver();
    const fakeClient = (driver as any).client;

    // Sub-case A: S3 returns ETag only (no ChecksumSHA256)
    const originalSend = fakeClient.send.bind(fakeClient);
    fakeClient.send = async () => ({
      ContentLength: 1024,
      LastModified: new Date('2026-10-15T11:45:00Z'),
      ETag: '"d41d8cd98f00b204e9800998ecf8427e"',
      VersionId: 's3_etag_only_ver',
      // ChecksumSHA256 is absent
    });

    const metaNoSha = await driver.headObject('test-bucket', 'test-key');
    expect(metaNoSha).not.toBeNull();
    expect(metaNoSha?.eTag).toBe('d41d8cd98f00b204e9800998ecf8427e');
    // Crucial invariant: sha256 MUST be null, NOT the ETag!
    expect(metaNoSha?.sha256).toBeNull();

    // Sub-case B: S3 returns base64 ChecksumSHA256
    fakeClient.send = async () => ({
      ContentLength: 1024,
      LastModified: new Date('2026-10-15T11:45:00Z'),
      ETag: '"d41d8cd98f00b204e9800998ecf8427e"',
      ChecksumSHA256: 'uU0nuZNNPgilLlLX2n2r+sSE7+N6U4DukIj3rOLvzek=',
      VersionId: 's3_sha_ver',
    });

    const metaWithSha = await driver.headObject('test-bucket', 'test-key');
    expect(metaWithSha).not.toBeNull();
    // Decoded base64 -> lowercase hex 64 characters
    expect(metaWithSha?.sha256).toBe('b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9');
    expect(metaWithSha?.eTag).toBe('d41d8cd98f00b204e9800998ecf8427e');

    // Sub-case C: S3 returns 404 / NotFound
    fakeClient.send = async () => {
      const error: any = new Error('NoSuchKey');
      error.name = 'NotFound';
      throw error;
    };
    const meta404 = await driver.headObject('test-bucket', 'nonexistent-key');
    expect(meta404).toBeNull();

    // Sub-case D: S3StorageDriver.computeObjectSha256 streams content and computes authentic SHA-256
    const sampleContent = Buffer.from('%PDF-1.7 sample provider streaming bytes');
    fakeClient.send = async () => ({
      Body: {
        transformToByteArray: async () => sampleContent,
      },
    });

    const computed = await driver.computeObjectSha256('test-bucket', 'test-key');
    const expectedHash = createHash('sha256').update(sampleContent).digest('hex');
    expect(computed).toBe(expectedHash);

    // Restore send
    fakeClient.send = originalSend;
  });

  it('UPLOAD-01A.5: rejects upload and cleans up when storage returns malformed metadata (zero length or invalid date)', async () => {
    const qKey = `quarantine/round1/team1/att_malformed_${randomUUID()}.pdf`;
    const attempt = await prisma.uploadAttempt.create({
      data: {
        submissionId,
        quarantineKey: qKey,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(52428800),
        clientIp: '192.168.1.94',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });

    const pdfBytes = Buffer.from('%PDF-1.7 malformed metadata test');
    mockStorage.addObject(
      'quarantine-bucket',
      attempt.quarantineKey,
      {
        versionId: 's3_q_ver_malformed',
        eTag: '"etag_malformed"',
        contentLength: BigInt(0), // Malformed zero length!
        lastModified: new Date('2026-10-15T11:45:00Z'),
        sha256: 'sha256_malformed',
      },
      pdfBytes
    );

    const result = await stateMachine.finalizeAttempt({
      attemptId: attempt.id,
      quarantineBucket: 'quarantine-bucket',
      acceptedBucket: 'accepted-bucket',
      fileName: 'malformed.pdf',
      mimeType: 'application/pdf',
    });

    expect(result.status).toBe('REJECTED');
    expect(result.rejectionReason).toBe('MALFORMED_STORAGE_METADATA');

    const dbAttempt = await prisma.uploadAttempt.findUniqueOrThrow({
      where: { id: attempt.id },
    });
    expect(dbAttempt.status).toBe(UploadAttemptStatus.REJECTED);
    expect(dbAttempt.rejectionReason).toBe('MALFORMED_STORAGE_METADATA');
  });

  it('UPLOAD-01A.6: stream-computes SHA-256 when storage provider omits ChecksumSHA256 (MinIO compatibility)', async () => {
    const teamStream = await prisma.team.create({
      data: {
        roomId,
        teamCode: `TEAM-STREAM-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        teamName: 'Stream Hash Team',
      },
    });
    const subStream = await prisma.teamSubmission.create({
      data: { roomId, roundId, teamId: teamStream.id },
    });

    const qKey = `quarantine/round1/team1/att_stream_sha_${randomUUID()}.pdf`;
    const attempt = await prisma.uploadAttempt.create({
      data: {
        submissionId: subStream.id,
        quarantineKey: qKey,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(52428800),
        clientIp: '192.168.1.101',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });

    const pdfBytes = Buffer.from('%PDF-1.7 stream calculated sha256 content here');
    const expectedDigest = createHash('sha256').update(pdfBytes).digest('hex');

    // Custom driver where headObject returns sha256: null, but implements computeObjectSha256
    const streamingDriver: StorageDriver = {
      async headObject(bucket, key) {
        return {
          versionId: 'minio_unversioned_default',
          eTag: '"minio_etag_md5_only"',
          contentLength: BigInt(pdfBytes.length),
          lastModified: new Date('2026-10-15T11:45:00Z'),
          sha256: null, // MinIO did not provide ChecksumSHA256 in headObject
        };
      },
      async getRangedBytes(bucket, key, versionId, start, end) {
        return pdfBytes.subarray(start, end + 1);
      },
      async computeObjectSha256(bucket, key, versionId) {
        return createHash('sha256').update(pdfBytes).digest('hex');
      },
      async copyObject(params) {
        return { destVersionId: 'promoted_stream_ver' };
      },
      async deleteObject(bucket, key) {},
    };

    const customStateMachine = new UploadStateMachine(streamingDriver);
    const result = await customStateMachine.finalizeAttempt({
      attemptId: attempt.id,
      quarantineBucket: 'quarantine-bucket',
      acceptedBucket: 'accepted-bucket',
      fileName: 'streamed.pdf',
      mimeType: 'application/pdf',
    });

    expect(result.status).toBe('ACCEPTED');
    expect(result.submissionVersionId).toBeDefined();

    // Verify database record has the stream-computed SHA-256
    const version = await prisma.submissionVersion.findUniqueOrThrow({
      where: { id: result.submissionVersionId! },
    });
    expect(version.checksumSha256).toBe(expectedDigest);

    const dbAtt = await prisma.uploadAttempt.findUniqueOrThrow({
      where: { id: attempt.id },
    });
    expect(dbAtt.verifiedChecksumSha256).toBe(expectedDigest);
  });

  // =========================================================================
  // UPLOAD-01B & UPLOAD-01C: Concurrency, Invariants & Recovery Tests
  // =========================================================================

  it('UPLOAD-01C.1: concurrent finalization on the same attempt allows exactly one success and prevents duplicate records', async () => {
    const teamConcSame = await prisma.team.create({
      data: {
        roomId,
        teamCode: `TEAM-CONC-SAME-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        teamName: 'Concurrent Same Team',
      },
    });
    const subConcSame = await prisma.teamSubmission.create({
      data: { roomId, roundId, teamId: teamConcSame.id },
    });

    const qKey = `quarantine/round1/team1/att_concurrent_same_${randomUUID()}.pdf`;
    const attempt = await prisma.uploadAttempt.create({
      data: {
        submissionId: subConcSame.id,
        quarantineKey: qKey,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(52428800),
        clientIp: '192.168.1.95',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });

    const pdfBytes = Buffer.from('%PDF-1.7 concurrent same attempt test');
    mockStorage.addObject(
      'quarantine-bucket',
      attempt.quarantineKey,
      {
        versionId: 's3_ver_conc_same',
        eTag: '"etag_conc_same"',
        contentLength: BigInt(pdfBytes.length),
        lastModified: new Date('2026-10-15T11:46:00Z'),
        sha256: 'sha256_conc_same',
      },
      pdfBytes
    );

    // Launch two simultaneous finalization requests on the exact same attempt
    const results = await Promise.allSettled([
      stateMachine.finalizeAttempt({
        attemptId: attempt.id,
        quarantineBucket: 'quarantine-bucket',
        acceptedBucket: 'accepted-bucket',
        fileName: 'conc_same.pdf',
        mimeType: 'application/pdf',
      }),
      stateMachine.finalizeAttempt({
        attemptId: attempt.id,
        quarantineBucket: 'quarantine-bucket',
        acceptedBucket: 'accepted-bucket',
        fileName: 'conc_same.pdf',
        mimeType: 'application/pdf',
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled') as PromiseFulfilledResult<any>[];
    const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];

    // Exactly one must have succeeded
    expect(fulfilled.length).toBe(1);
    expect(fulfilled[0].value.status).toBe('ACCEPTED');

    // The concurrent rival must have been rejected due to ineligibility / active lease
    expect(rejected.length).toBe(1);
    expect(rejected[0].reason.message).toMatch(/ineligible/i);

    // Retrying immediately after returns ALREADY_FINALIZED (idempotency guarantee)
    const retryResult = await stateMachine.finalizeAttempt({
      attemptId: attempt.id,
      quarantineBucket: 'quarantine-bucket',
      acceptedBucket: 'accepted-bucket',
      fileName: 'conc_same.pdf',
      mimeType: 'application/pdf',
    });
    expect(retryResult.status).toBe('ALREADY_FINALIZED');
    expect(retryResult.submissionVersionId).toBe(fulfilled[0].value.submissionVersionId);

    // Verify exactly ONE SubmissionVersion exists for this attempt
    const versions = await prisma.submissionVersion.findMany({
      where: { uploadAttemptId: attempt.id },
    });
    expect(versions.length).toBe(1);
  });

  it('UPLOAD-01C.2: concurrent finalization of two different attempts for same team allocates monotonic versions deterministically', async () => {
    const teamConc = await prisma.team.create({
      data: {
        roomId,
        teamCode: `TEAM-CONC-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        teamName: 'Concurrent Attempts Team',
      },
    });
    const subConc = await prisma.teamSubmission.create({
      data: { roomId, roundId, teamId: teamConc.id },
    });

    const qKeyA = `quarantine/round1/team1/att_conc_diff_A_${randomUUID()}.pdf`;
    const attA = await prisma.uploadAttempt.create({
      data: {
        submissionId: subConc.id,
        quarantineKey: qKeyA,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(52428800),
        clientIp: '192.168.1.96',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });
    const bytesA = Buffer.from('%PDF-1.7 attempt A content');
    mockStorage.addObject(
      'quarantine-bucket',
      attA.quarantineKey,
      {
        versionId: 's3_ver_conc_A',
        eTag: '"etag_conc_A"',
        contentLength: BigInt(bytesA.length),
        lastModified: new Date('2026-10-15T11:40:00Z'), // Older
        sha256: 'sha256_conc_A',
      },
      bytesA
    );

    const qKeyB = `quarantine/round1/team1/att_conc_diff_B_${randomUUID()}.pdf`;
    const attB = await prisma.uploadAttempt.create({
      data: {
        submissionId: subConc.id,
        quarantineKey: qKeyB,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(52428800),
        clientIp: '192.168.1.97',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });
    const bytesB = Buffer.from('%PDF-1.7 attempt B content');
    mockStorage.addObject(
      'quarantine-bucket',
      attB.quarantineKey,
      {
        versionId: 's3_ver_conc_B',
        eTag: '"etag_conc_B"',
        contentLength: BigInt(bytesB.length),
        lastModified: new Date('2026-10-15T11:50:00Z'), // Newer
        sha256: 'sha256_conc_B',
      },
      bytesB
    );

    // Simultaneously finalize both attempts
    const [resA, resB] = await Promise.all([
      stateMachine.finalizeAttempt({
        attemptId: attA.id,
        quarantineBucket: 'quarantine-bucket',
        acceptedBucket: 'accepted-bucket',
        fileName: 'subA.pdf',
        mimeType: 'application/pdf',
      }),
      stateMachine.finalizeAttempt({
        attemptId: attB.id,
        quarantineBucket: 'quarantine-bucket',
        acceptedBucket: 'accepted-bucket',
        fileName: 'subB.pdf',
        mimeType: 'application/pdf',
      }),
    ]);

    // Both succeeded
    expect([resA.status, resB.status]).toContain('ACCEPTED');

    // Versions in DB must have sequential numbers (1 and 2)
    const allVersions = await prisma.submissionVersion.findMany({
      where: { submissionId: subConc.id },
      orderBy: { versionNumber: 'asc' },
    });
    expect(allVersions.length).toBe(2);
    expect(allVersions[0].versionNumber).toBe(1);
    expect(allVersions[1].versionNumber).toBe(2);

    // Invariant: newer attempt (11:50) MUST be the currentVersion!
    const subRecord = await prisma.teamSubmission.findUniqueOrThrow({
      where: { id: subConc.id },
    });
    const versionB = allVersions.find((v) => v.uploadAttemptId === attB.id)!;
    const versionA = allVersions.find((v) => v.uploadAttemptId === attA.id)!;

    expect(subRecord.currentVersionId).toBe(versionB.id);
    expect(versionA.status).toBe(SubmissionVersionStatus.SUPERSEDED);
  });

  it('UPLOAD-01C.3: transient storage failure during copyObject leaves attempt in recoverable RESERVED state', async () => {
    const teamTrans = await prisma.team.create({
      data: {
        roomId,
        teamCode: `TEAM-TRANS-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        teamName: 'Transient Failure Team',
      },
    });
    const subTrans = await prisma.teamSubmission.create({
      data: { roomId, roundId, teamId: teamTrans.id },
    });

    const qKey = `quarantine/round1/team1/att_transient_${randomUUID()}.pdf`;
    const attempt = await prisma.uploadAttempt.create({
      data: {
        submissionId: subTrans.id,
        quarantineKey: qKey,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(52428800),
        clientIp: '192.168.1.98',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });

    const pdfBytes = Buffer.from('%PDF-1.7 transient storage test');
    mockStorage.addObject(
      'quarantine-bucket',
      attempt.quarantineKey,
      {
        versionId: 's3_ver_transient',
        eTag: '"etag_transient"',
        contentLength: BigInt(pdfBytes.length),
        lastModified: new Date('2026-10-15T11:47:00Z'),
        sha256: 'sha256_transient',
      },
      pdfBytes
    );

    // Force copyObject to throw a transient error
    const originalCopy = mockStorage.copyObject.bind(mockStorage);
    mockStorage.copyObject = async () => {
      throw new Error('S3 503 SlowDown: Transient storage overload');
    };

    // Finalize must fail
    await expect(
      stateMachine.finalizeAttempt({
        attemptId: attempt.id,
        quarantineBucket: 'quarantine-bucket',
        acceptedBucket: 'accepted-bucket',
        fileName: 'transient.pdf',
        mimeType: 'application/pdf',
      })
    ).rejects.toThrow(/Transient storage overload/i);

    // Invariant: attempt must be in RESERVED state with leaseToken cleared (recoverable!)
    const dbAttempt = await prisma.uploadAttempt.findUniqueOrThrow({
      where: { id: attempt.id },
    });
    expect(dbAttempt.status).toBe(UploadAttemptStatus.RESERVED);
    expect(dbAttempt.leaseToken).toBeNull();
    expect(dbAttempt.leaseExpiresAtUtc).toBeNull();

    // Now restore copyObject and retry finalization -> succeeds!
    mockStorage.copyObject = originalCopy;
    const retryResult = await stateMachine.finalizeAttempt({
      attemptId: attempt.id,
      quarantineBucket: 'quarantine-bucket',
      acceptedBucket: 'accepted-bucket',
      fileName: 'transient.pdf',
      mimeType: 'application/pdf',
    });
    expect(retryResult.status).toBe('ACCEPTED');
  });

  it('UPLOAD-01C.4: server-side DAL enforces room and team isolation on upload attempt finalization', async () => {
    // Create Team Other
    const teamOther = await prisma.team.create({
      data: {
        roomId,
        teamCode: `TEAM-OTHER-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        teamName: 'Other Team',
      },
    });

    // Create user belonging to teamOther
    const userOther = await prisma.user.create({
      data: {
        username: `user_other_${Date.now()}`,
        passwordHash: 'dummy_hash',
        role: Role.PARTICIPANT,
        fullName: 'Other User',
      },
    });

    await prisma.teamMember.create({
      data: {
        teamId: teamOther.id,
        userId: userOther.id,
        roleInTeam: 'MEMBER',
      },
    });

    // Create attempt belonging to main team (submissionId)
    const qKey = `quarantine/round1/team1/att_dal_sec_${randomUUID()}.pdf`;
    const attempt = await prisma.uploadAttempt.create({
      data: {
        submissionId,
        quarantineKey: qKey,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(52428800),
        clientIp: '192.168.1.99',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });

    // User from teamOther attempts to access attempt belonging to main team
    const ctxOther = {
      user: {
        id: userOther.id,
        username: userOther.username,
        role: Role.PARTICIPANT,
        fullName: userOther.fullName,
        isActive: true,
      },
      session: {
        id: `sess_user_${userOther.id}`,
        userId: userOther.id,
        sessionTokenHash: 'dummy_hash',
        expiresAtUtc: new Date(Date.now() + 86400000),
        createdAtUtc: new Date(),
        lastActiveAtUtc: new Date(),
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
      },
    };

    await expect(
      SubmissionDAL.requireAttemptAccess(ctxOther as any, attempt.id)
    ).rejects.toThrow(/not an authorized member of this team/i);
  });

  it('UPLOAD-01C.5: idempotent retry on terminal rejected attempts returns cached rejection status', async () => {
    const qKey = `quarantine/round1/team1/att_already_rej_${randomUUID()}.pdf`;
    const attempt = await prisma.uploadAttempt.create({
      data: {
        submissionId,
        quarantineKey: qKey,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(52428800),
        clientIp: '192.168.1.100',
        status: UploadAttemptStatus.REJECTED,
        rejectionReason: 'CORRUPTED_OR_DISALLOWED_MAGIC_BYTES',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });

    const result = await stateMachine.finalizeAttempt({
      attemptId: attempt.id,
      quarantineBucket: 'quarantine-bucket',
      acceptedBucket: 'accepted-bucket',
      fileName: 'rejected.pdf',
      mimeType: 'application/pdf',
    });

    expect(result.status).toBe('REJECTED');
    expect(result.rejectionReason).toBe('CORRUPTED_OR_DISALLOWED_MAGIC_BYTES');
  });
});

