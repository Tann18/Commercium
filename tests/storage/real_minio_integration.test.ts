import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { S3StorageDriver } from '../../src/server/storage/s3-driver';
import { UploadStateMachine } from '../../src/server/upload/state-machine';
import { SubmissionDAL } from '../../src/server/dal/submission';
import { JudgeDAL } from '../../src/server/dal/judge';
import { SessionContext, AuthorizationError } from '../../src/server/dal/types';
import {
  Role,
  RoundStatus,
  SubmissionVersionStatus,
  UploadAttemptStatus,
  JudgeAssignmentStatus,
} from '@prisma/client';
import {
  S3Client,
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectsCommand,
  ListObjectVersionsCommand,
  PutBucketVersioningCommand,
  GetObjectCommand,
  PutObjectCommand,
} from '@aws-sdk/client-s3';
import { createHash, randomUUID } from 'crypto';

describe('OPS-02: Real Object-Storage Integration Verification (MinIO)', () => {
  const S3_ENDPOINT = process.env.S3_ENDPOINT || 'http://localhost:9000';
  const S3_REGION = process.env.S3_REGION || 'us-east-1';
  const S3_ACCESS_KEY =
    process.env.S3_ACCESS_KEY_ID || process.env.AWS_ACCESS_KEY_ID || 'minioadmin';
  const S3_SECRET_KEY =
    process.env.S3_SECRET_ACCESS_KEY || process.env.AWS_SECRET_ACCESS_KEY || 'minioadminpassword';

  let storageDriver: S3StorageDriver;
  let s3Client: S3Client;
  let stateMachine: UploadStateMachine;

  const testRunId = Date.now().toString();
  const quarantineBucket = `commercium-ops02-quarantine-${testRunId}`;
  const acceptedBucket = `commercium-ops02-accepted-${testRunId}`;
  const versioningTestBucket = `commercium-ops02-versioning-${testRunId}`;

  // Relational Entities
  let eventId: string;
  let roomId: string;
  let roundId: string;
  let team1Id: string;
  let team2Id: string;
  let submission1Id: string;

  let participant1Ctx: SessionContext;
  let participant2Ctx: SessionContext;
  let judgeCtx: SessionContext;

  const validPdfBytes = Buffer.from(
    '%PDF-1.4\n1 0 obj\n<< /Title (Real MinIO Submission Verification) >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF'
  );
  const validPdfSha256 = createHash('sha256').update(validPdfBytes).digest('hex');

  async function cleanBucket(bucketName: string) {
    try {
      const versions = await s3Client.send(new ListObjectVersionsCommand({ Bucket: bucketName }));
      const toDelete: Array<{ Key: string; VersionId?: string }> = [];
      for (const v of versions.Versions || []) {
        if (v.Key) toDelete.push({ Key: v.Key, VersionId: v.VersionId });
      }
      for (const m of versions.DeleteMarkers || []) {
        if (m.Key) toDelete.push({ Key: m.Key, VersionId: m.VersionId });
      }
      if (toDelete.length > 0) {
        await s3Client.send(
          new DeleteObjectsCommand({
            Bucket: bucketName,
            Delete: { Objects: toDelete },
          })
        );
      }
      await s3Client.send(new DeleteBucketCommand({ Bucket: bucketName }));
    } catch (err: any) {
      if (err.name !== 'NoSuchBucket' && err.$metadata?.httpStatusCode !== 404) {
        console.warn(`[Cleanup] Error cleaning bucket ${bucketName}:`, err.message);
      }
    }
  }

  beforeAll(async () => {
    // 1. Initialize S3 driver against real MinIO instance
    storageDriver = new S3StorageDriver(S3_ENDPOINT, S3_REGION, {
      accessKeyId: S3_ACCESS_KEY,
      secretAccessKey: S3_SECRET_KEY,
    });
    s3Client = storageDriver.getClient();

    // Verify MinIO connection & create isolated test buckets
    await s3Client.send(new CreateBucketCommand({ Bucket: quarantineBucket }));
    await s3Client.send(new CreateBucketCommand({ Bucket: acceptedBucket }));

    // Export bucket environment variables so DAL / actions resolve our isolated buckets
    process.env.S3_QUARANTINE_BUCKET = quarantineBucket;
    process.env.S3_ACCEPTED_BUCKET = acceptedBucket;

    stateMachine = new UploadStateMachine(storageDriver);

    // 2. Prepare database tables and invariants
    await truncateDatabase();

    const event = await prisma.event.create({
      data: {
        name: `OPS-02 Live Storage Event ${testRunId}`,
        startDateUtc: new Date(Date.now() - 3600000),
        endDateUtc: new Date(Date.now() + 86400000),
      },
    });
    eventId = event.id;

    const room = await prisma.eventRoom.create({
      data: {
        eventId,
        name: `Storage Test Room ${testRunId}`,
        isActive: false,
      },
    });
    roomId = room.id;

    // Assign 2 required room coordinators to satisfy room activation / invariant rules
    const coord1 = await prisma.user.create({
      data: {
        username: `coord1_${testRunId}`,
        passwordHash: 'dummy_hash',
        role: Role.COORDINATOR,
        fullName: 'Room Coordinator 1',
      },
    });
    const coord2 = await prisma.user.create({
      data: {
        username: `coord2_${testRunId}`,
        passwordHash: 'dummy_hash',
        role: Role.COORDINATOR,
        fullName: 'Room Coordinator 2',
      },
    });
    await prisma.coordinatorAssignment.createMany({
      data: [
        { roomId, userId: coord1.id },
        { roomId, userId: coord2.id },
      ],
    });

    // Activate room now that exactly 2 coordinators are assigned
    await prisma.eventRoom.update({
      where: { id: roomId },
      data: { isActive: true },
    });

    const round = await prisma.round.create({
      data: {
        roomId,
        roundNumber: 1,
        title: 'Live Storage Verification Round',
        status: RoundStatus.RELEASED,
        scheduledReleaseUtc: new Date(Date.now() - 1800000),
        deadlineUtc: new Date(Date.now() + 7200000), // Deadline in 2 hours
        gracePeriodSeconds: 120,
        allowLateSubmissions: false,
        maxFileSizeBytes: BigInt(50 * 1024 * 1024), // 50MB
        allowedMimeTypes: ['application/pdf'],
      },
    });
    roundId = round.id;

    // Team 1
    const team1 = await prisma.team.create({
      data: {
        roomId,
        teamCode: `TEAM-ALPHA-${testRunId}`,
        teamName: `Alpha Submitter Team ${testRunId}`,
      },
    });
    team1Id = team1.id;

    const user1 = await prisma.user.create({
      data: {
        username: `p1_${testRunId}`,
        passwordHash: 'dummy_hash',
        role: Role.PARTICIPANT,
        fullName: 'Participant Alpha',
      },
    });
    await prisma.teamMember.create({
      data: {
        teamId: team1Id,
        userId: user1.id,
      },
    });
    participant1Ctx = {
      session: {
        id: randomUUID(),
        userId: user1.id,
        expiresAtUtc: new Date(Date.now() + 86400000),
        ipAddress: '127.0.0.1',
        userAgent: 'MinIOTest/1.0',
      },
      user: {
        id: user1.id,
        username: user1.username,
        role: Role.PARTICIPANT,
        fullName: user1.fullName,
        isActive: true,
      },
    };

    // Team 2 (Unauthorized / Cross-team boundary test)
    const team2 = await prisma.team.create({
      data: {
        roomId,
        teamCode: `TEAM-BETA-${testRunId}`,
        teamName: `Beta Isolation Team ${testRunId}`,
      },
    });
    team2Id = team2.id;

    const user2 = await prisma.user.create({
      data: {
        username: `p2_${testRunId}`,
        passwordHash: 'dummy_hash',
        role: Role.PARTICIPANT,
        fullName: 'Participant Beta',
      },
    });
    await prisma.teamMember.create({
      data: {
        teamId: team2Id,
        userId: user2.id,
      },
    });
    participant2Ctx = {
      session: {
        id: randomUUID(),
        userId: user2.id,
        expiresAtUtc: new Date(Date.now() + 86400000),
        ipAddress: '127.0.0.1',
        userAgent: 'MinIOTest/1.0',
      },
      user: {
        id: user2.id,
        username: user2.username,
        role: Role.PARTICIPANT,
        fullName: user2.fullName,
        isActive: true,
      },
    };

    // Judge
    const judgeUser = await prisma.user.create({
      data: {
        username: `judge_${testRunId}`,
        passwordHash: 'dummy_hash',
        role: Role.JUDGE,
        fullName: 'Live Storage Judge',
      },
    });
    judgeCtx = {
      session: {
        id: randomUUID(),
        userId: judgeUser.id,
        expiresAtUtc: new Date(Date.now() + 86400000),
        ipAddress: '127.0.0.1',
        userAgent: 'MinIOTest/1.0',
      },
      user: {
        id: judgeUser.id,
        username: judgeUser.username,
        role: Role.JUDGE,
        fullName: judgeUser.fullName,
        isActive: true,
      },
    };

    // Assign Judge to Round and Team 1
    const judgeAssign = await prisma.judgeAssignment.create({
      data: {
        roomId,
        roundId,
        judgeId: judgeUser.id,
      },
    });
    await prisma.judgeTeamAssignment.create({
      data: {
        roomId,
        judgeAssignmentId: judgeAssign.id,
        teamId: team1Id,
        status: JudgeAssignmentStatus.ACTIVE,
      },
    });

    // Create TeamSubmission for Team 1
    const sub1 = await prisma.teamSubmission.create({
      data: {
        roomId,
        roundId,
        teamId: team1Id,
      },
    });
    submission1Id = sub1.id;
  });

  afterAll(async () => {
    // Teardown isolated test buckets and all versions
    await cleanBucket(quarantineBucket);
    await cleanBucket(acceptedBucket);
    await cleanBucket(versioningTestBucket);
  });

  it('Scenario 1: uploads real binary PDF via presigned upload URL and verifies object in MinIO', async () => {
    const quarantineKey = `quarantine/test-upload-${randomUUID()}.pdf`;
    const presignedPutUrl = await storageDriver.getPresignedUploadUrl(
      quarantineBucket,
      quarantineKey,
      'application/pdf',
      300
    );

    expect(presignedPutUrl).toContain(S3_ENDPOINT);
    expect(presignedPutUrl).toContain(quarantineBucket);

    // Direct HTTP PUT to MinIO
    const uploadRes = await fetch(presignedPutUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/pdf',
      },
      body: validPdfBytes,
    });
    expect(uploadRes.status).toBe(200);

    // Verify HeadObject against MinIO
    const meta = await storageDriver.headObject(quarantineBucket, quarantineKey);
    expect(meta).not.toBeNull();
    expect(meta!.contentLength).toBe(BigInt(validPdfBytes.length));
    expect(meta!.lastModified).toBeInstanceOf(Date);
    expect(meta!.eTag).toBeTruthy();
    expect(meta!.versionId).toBe('default_version'); // MinIO returns unversioned default
  });

  it('Scenario 2 & 3: computes exact SHA-256 digest from streaming body when provider omits ChecksumSHA256', async () => {
    const quarantineKey = `quarantine/sha-test-${randomUUID()}.pdf`;
    await storageDriver.putObject(quarantineBucket, quarantineKey, validPdfBytes, 'application/pdf');

    // MinIO HeadObject omits ChecksumSHA256 on standard PUT
    const meta = await storageDriver.headObject(quarantineBucket, quarantineKey);
    expect(meta!.sha256).toBeNull();

    // Stream-based SHA-256 calculation through S3StorageDriver
    const streamSha256 = await storageDriver.computeObjectSha256(quarantineBucket, quarantineKey);
    expect(streamSha256).toBe(validPdfSha256);
  });

  it('Scenario 4: retrieves exact magic byte ranges for header signature validation', async () => {
    const quarantineKey = `quarantine/magic-test-${randomUUID()}.pdf`;
    await storageDriver.putObject(quarantineBucket, quarantineKey, validPdfBytes, 'application/pdf');

    const meta = await storageDriver.headObject(quarantineBucket, quarantineKey);
    const magicBytes = await storageDriver.getRangedBytes(
      quarantineBucket,
      quarantineKey,
      meta!.versionId,
      0,
      7
    );

    expect(magicBytes.toString('utf-8')).toBe('%PDF-1.4');
  });

  it('Scenario 5: rejects upload attempt when client expected checksum mismatches actual bytes', async () => {
    const quarantineKey = `quarantine/mismatch-${randomUUID()}.pdf`;
    await storageDriver.putObject(quarantineBucket, quarantineKey, validPdfBytes, 'application/pdf');

    const attempt = await prisma.uploadAttempt.create({
      data: {
        submissionId: submission1Id,
        quarantineKey,
        expectedMimeType: 'application/pdf',
        clientIp: '127.0.0.1',
        maxBytes: BigInt(10 * 1024 * 1024),
        status: UploadAttemptStatus.RESERVED,
        expiresAtUtc: new Date(Date.now() + 300000),
      },
    });

    const fraudulentChecksum = '0000000000000000000000000000000000000000000000000000000000000000';
    const result = await stateMachine.finalizeAttempt({
      attemptId: attempt.id,
      quarantineBucket,
      acceptedBucket,
      fileName: 'mismatch_submission.pdf',
      mimeType: 'application/pdf',
      expectedChecksumSha256: fraudulentChecksum,
    });

    expect(result.status).toBe('REJECTED');
    expect(result.rejectionReason).toBe('CHECKSUM_MISMATCH');

    // Verify DB record is marked REJECTED
    const dbAttempt = await prisma.uploadAttempt.findUniqueOrThrow({
      where: { id: attempt.id },
    });
    expect(dbAttempt.status).toBe(UploadAttemptStatus.REJECTED);
    expect(dbAttempt.rejectionReason).toBe('CHECKSUM_MISMATCH');

    // Verify quarantine object is purged from MinIO
    const quarantineMeta = await storageDriver.headObject(quarantineBucket, quarantineKey);
    expect(quarantineMeta).toBeNull();
  });

  it('Scenario 6: safely handles missing or non-existent storage keys without crashing', async () => {
    const nonExistentKey = `quarantine/ghost-${randomUUID()}.pdf`;

    // 1. Storage driver directly returns null on missing key
    const directMeta = await storageDriver.headObject(quarantineBucket, nonExistentKey);
    expect(directMeta).toBeNull();

    // 2. Active unexpired attempt with missing storage key returns PENDING_RETRY
    const activeAttempt = await prisma.uploadAttempt.create({
      data: {
        submissionId: submission1Id,
        quarantineKey: nonExistentKey,
        expectedMimeType: 'application/pdf',
        clientIp: '127.0.0.1',
        maxBytes: BigInt(10 * 1024 * 1024),
        status: UploadAttemptStatus.RESERVED,
        expiresAtUtc: new Date(Date.now() + 300000), // Active, unexpired
      },
    });

    const retryResult = await stateMachine.finalizeAttempt({
      attemptId: activeAttempt.id,
      quarantineBucket,
      acceptedBucket,
      fileName: 'ghost.pdf',
      mimeType: 'application/pdf',
      isRecovery: false,
    });

    expect(retryResult.status).toBe('PENDING_RETRY');
    expect(retryResult.rejectionReason).toBe('PAYLOAD_NOT_YET_AVAILABLE_IN_STORAGE');

    // 3. Expired attempt with missing storage key under recovery path returns REJECTED
    const recoveryKey = `quarantine/recovery-ghost-${randomUUID()}.pdf`;
    const expiredAttempt = await prisma.uploadAttempt.create({
      data: {
        submissionId: submission1Id,
        quarantineKey: recoveryKey,
        expectedMimeType: 'application/pdf',
        clientIp: '127.0.0.1',
        maxBytes: BigInt(10 * 1024 * 1024),
        status: UploadAttemptStatus.RESERVED,
        expiresAtUtc: new Date(Date.now() - 10000), // Expired
      },
    });

    const recoveryResult = await stateMachine.finalizeAttempt({
      attemptId: expiredAttempt.id,
      quarantineBucket,
      acceptedBucket,
      fileName: 'recovery_ghost.pdf',
      mimeType: 'application/pdf',
      isRecovery: true,
    });

    expect(recoveryResult.status).toBe('REJECTED');
    expect(recoveryResult.rejectionReason).toBe('RECOVERY_PAYLOAD_NOT_FOUND_IN_STORAGE');

    const dbExpired = await prisma.uploadAttempt.findUniqueOrThrow({
      where: { id: expiredAttempt.id },
    });
    expect(dbExpired.status).toBe(UploadAttemptStatus.ABANDONED);
  });

  it('Scenario 7 & 8: executes 3-phase commit promotion via conditional copyObject and verifies binary byte integrity', async () => {
    const quarantineKey = `quarantine/promote-${randomUUID()}.pdf`;
    await storageDriver.putObject(quarantineBucket, quarantineKey, validPdfBytes, 'application/pdf');

    const attempt = await prisma.uploadAttempt.create({
      data: {
        submissionId: submission1Id,
        quarantineKey,
        expectedMimeType: 'application/pdf',
        clientIp: '127.0.0.1',
        maxBytes: BigInt(10 * 1024 * 1024),
        status: UploadAttemptStatus.RESERVED,
        expiresAtUtc: new Date(Date.now() + 300000),
      },
    });

    const result = await stateMachine.finalizeAttempt({
      attemptId: attempt.id,
      quarantineBucket,
      acceptedBucket,
      fileName: 'final_accepted_report.pdf',
      mimeType: 'application/pdf',
      expectedChecksumSha256: validPdfSha256,
    });

    expect(result.status).toBe(SubmissionVersionStatus.ACCEPTED);
    expect(result.isCurrentVersion).toBe(true);
    expect(result.versionNumber).toBe(1);
    expect(result.submissionVersionId).toBeTruthy();

    // Verify DB state
    const dbAttempt = await prisma.uploadAttempt.findUniqueOrThrow({
      where: { id: attempt.id },
    });
    expect(dbAttempt.status).toBe(UploadAttemptStatus.FINALIZED);
    expect(dbAttempt.verifiedChecksumSha256).toBe(validPdfSha256);
    expect(dbAttempt.verifiedSizeBytes).toBe(BigInt(validPdfBytes.length));

    const dbVersion = await prisma.submissionVersion.findUniqueOrThrow({
      where: { id: result.submissionVersionId! },
    });
    expect(dbVersion.status).toBe(SubmissionVersionStatus.ACCEPTED);
    expect(dbVersion.versionNumber).toBe(1);
    expect(dbVersion.checksumSha256).toBe(validPdfSha256);

    // Verify quarantine object is deleted
    const quarantineMeta = await storageDriver.headObject(quarantineBucket, quarantineKey);
    expect(quarantineMeta).toBeNull();

    // Verify promoted object exists in accepted bucket and has identical binary contents
    const acceptedMeta = await storageDriver.headObject(acceptedBucket, dbVersion.acceptedObjectKey);
    expect(acceptedMeta).not.toBeNull();
    expect(acceptedMeta!.contentLength).toBe(BigInt(validPdfBytes.length));

    const promotedSha256 = await storageDriver.computeObjectSha256(
      acceptedBucket,
      dbVersion.acceptedObjectKey
    );
    expect(promotedSha256).toBe(validPdfSha256);

    // Download bytes directly and verify exact byte equality
    const getRes = await s3Client.send(
      new GetObjectCommand({
        Bucket: acceptedBucket,
        Key: dbVersion.acceptedObjectKey,
      })
    );
    const bodyBytes = Buffer.from(await getRes.Body!.transformToByteArray());
    expect(bodyBytes.equals(validPdfBytes)).toBe(true);
  });

  it('Scenario 9: verifies bucket versioning and multi-version retrieval in MinIO', async () => {
    // Create dedicated versioned bucket
    await s3Client.send(new CreateBucketCommand({ Bucket: versioningTestBucket }));
    await s3Client.send(
      new PutBucketVersioningCommand({
        Bucket: versioningTestBucket,
        VersioningConfiguration: { Status: 'Enabled' },
      })
    );

    const docKey = 'documents/versioned-doc.txt';
    const ver1Bytes = Buffer.from('Revision 1 Content (Original)');
    const ver2Bytes = Buffer.from('Revision 2 Content (Updated Overwrite)');

    const put1 = await s3Client.send(
      new PutObjectCommand({
        Bucket: versioningTestBucket,
        Key: docKey,
        Body: ver1Bytes,
      })
    );
    const version1Id = put1.VersionId;
    expect(version1Id).toBeTruthy();

    const put2 = await s3Client.send(
      new PutObjectCommand({
        Bucket: versioningTestBucket,
        Key: docKey,
        Body: ver2Bytes,
      })
    );
    const version2Id = put2.VersionId;
    expect(version2Id).toBeTruthy();
    expect(version2Id).not.toBe(version1Id);

    // Fetch ranged bytes for version 1 specifically
    const fetchedVer1 = await storageDriver.getRangedBytes(
      versioningTestBucket,
      docKey,
      version1Id!,
      0,
      ver1Bytes.length - 1
    );
    expect(fetchedVer1.toString('utf-8')).toBe(ver1Bytes.toString('utf-8'));

    // Fetch ranged bytes for version 2 specifically
    const fetchedVer2 = await storageDriver.getRangedBytes(
      versioningTestBucket,
      docKey,
      version2Id!,
      0,
      ver2Bytes.length - 1
    );
    expect(fetchedVer2.toString('utf-8')).toBe(ver2Bytes.toString('utf-8'));
  });

  it('Scenario 10: enforces conditional promotion safety with CopySourceIfMatch precondition failure', async () => {
    const srcKey = `quarantine/etag-mismatch-${randomUUID()}.pdf`;
    await storageDriver.putObject(quarantineBucket, srcKey, validPdfBytes, 'application/pdf');

    const destKey = `accepted/etag-dest-${randomUUID()}.pdf`;

    // Attempt conditional copy with an invalid/mismatched sourceETag
    await expect(
      storageDriver.copyObject({
        sourceBucket: quarantineBucket,
        sourceKey: srcKey,
        sourceVersionId: 'default_version',
        sourceETag: 'invalid_mismatched_etag_1234567890',
        destBucket: acceptedBucket,
        destKey,
      })
    ).rejects.toThrow(/PreconditionFailed|pre-conditions/i);

    // Verify destination key was not created
    const destMeta = await storageDriver.headObject(acceptedBucket, destKey);
    expect(destMeta).toBeNull();
  });

  it('Scenario 11: authorizes participant and judge to obtain valid presigned download URLs and download binary bytes', async () => {
    // Team 1 submission version 1 from Scenario 7
    const submission = await prisma.teamSubmission.findUniqueOrThrow({
      where: { id: submission1Id },
      include: { currentVersion: true },
    });
    const versionId = submission.currentVersion!.id;

    // 1. Participant from Team 1 requests presigned download URL
    const participantDownload = await SubmissionDAL.getSubmissionVersionDownloadUrl(
      participant1Ctx,
      versionId,
      storageDriver
    );
    expect(participantDownload.downloadUrl).toContain(S3_ENDPOINT);
    expect(participantDownload.downloadUrl).toContain(acceptedBucket);

    const participantFetch = await fetch(participantDownload.downloadUrl);
    expect(participantFetch.status).toBe(200);
    const participantBytes = Buffer.from(await participantFetch.arrayBuffer());
    expect(participantBytes.equals(validPdfBytes)).toBe(true);

    // 2. Assigned Judge requests presigned download URL
    const judgeDownload = await JudgeDAL.getSubmissionDownloadUrl(
      judgeCtx,
      versionId,
      storageDriver
    );
    expect(judgeDownload.downloadUrl).toContain(S3_ENDPOINT);

    const judgeFetch = await fetch(judgeDownload.downloadUrl);
    expect(judgeFetch.status).toBe(200);
    const judgeBytes = Buffer.from(await judgeFetch.arrayBuffer());
    expect(judgeBytes.equals(validPdfBytes)).toBe(true);
  });

  it('Scenario 12: strictly isolates cross-team access, preventing unauthorized download URL issuance', async () => {
    const submission = await prisma.teamSubmission.findUniqueOrThrow({
      where: { id: submission1Id },
      include: { currentVersion: true },
    });
    const versionId = submission.currentVersion!.id;

    // Participant 2 (from Team 2) attempts to request download URL for Team 1's submission version
    await expect(
      SubmissionDAL.getSubmissionVersionDownloadUrl(participant2Ctx, versionId, storageDriver)
    ).rejects.toThrow(AuthorizationError);
  });
});
