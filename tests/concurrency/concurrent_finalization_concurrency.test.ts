import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { Role, RoundStatus, UploadAttemptStatus, SubmissionVersionStatus } from '@prisma/client';
import { S3StorageDriver } from '../../src/server/storage/s3-driver';
import { UploadStateMachine } from '../../src/server/upload/state-machine';
import { CreateBucketCommand } from '@aws-sdk/client-s3';
import { randomUUID } from 'crypto';

describe('PERF & CONCURRENCY: Upload Finalization Concurrency Optimization', () => {
  let roomId: string;
  let roundId: string;
  let teams: Array<{ id: string; code: string }>;
  const storageDriver = new S3StorageDriver();
  const quarantineBucket = process.env.S3_QUARANTINE_BUCKET || 'commercium-quarantine';
  const acceptedBucket = process.env.S3_ACCEPTED_BUCKET || 'commercium-accepted';

  beforeAll(async () => {
    await truncateDatabase();

    const s3Client = storageDriver.getClient();
    for (const bucket of [quarantineBucket, acceptedBucket]) {
      try {
        await s3Client.send(new CreateBucketCommand({ Bucket: bucket }));
      } catch {
        // Bucket already exists
      }
    }

    const event = await prisma.event.create({
      data: {
        name: 'Concurrency Optimization Cup',
        startDateUtc: new Date(),
        endDateUtc: new Date(Date.now() + 86400000),
      },
    });

    const room = await prisma.eventRoom.create({
      data: { eventId: event.id, name: 'Concurrency Room' },
    });
    roomId = room.id;

    const round = await prisma.round.create({
      data: {
        roomId,
        roundNumber: 1,
        title: 'Concurrent Uploads Round',
        status: RoundStatus.RELEASED,
        scheduledReleaseUtc: new Date(Date.now() - 3600000),
        deadlineUtc: new Date(Date.now() + 3600000),
        gracePeriodSeconds: 120,
        allowLateSubmissions: true,
        maxFileSizeBytes: BigInt(52428800),
      },
    });
    roundId = round.id;

    teams = [];
    for (let i = 1; i <= 8; i++) {
      const code = `TEAM-C${i.toString().padStart(2, '0')}`;
      const t = await prisma.team.create({
        data: { roomId, teamCode: code, teamName: `Concurrent Team ${i}` },
      });
      teams.push({ id: t.id, code });
    }
  });

  afterAll(async () => {
    await truncateDatabase();
  });

  it('1. S3StorageDriver.inspectObject computes SHA-256 and extracts magic bytes in a single pass', async () => {
    const testPdf = Buffer.from('%PDF-1.7\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
    const testKey = `quarantine/inspect_test_${randomUUID()}.bin`;

    await storageDriver.putObject(quarantineBucket, testKey, testPdf, 'application/pdf');

    const inspected = await storageDriver.inspectObject(quarantineBucket, testKey, undefined, 8);
    expect(inspected).not.toBeNull();
    expect(inspected!.sha256).toBeDefined();
    expect(inspected!.sha256.length).toBe(64);
    expect(inspected!.headerBytes.subarray(0, 5).toString('utf-8')).toBe('%PDF-');

    await storageDriver.deleteObject(quarantineBucket, testKey);
  });

  it('2. Concurrently finalizes 8 distinct team uploads in the same round without deadlock', async () => {
    const stateMachine = new UploadStateMachine(storageDriver, prisma);
    const dummyPdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n' + 'B'.repeat(1024 * 64));

    const finalizationPromises = teams.map(async (team, idx) => {
      let sub = await prisma.teamSubmission.findUnique({
        where: { roundId_teamId: { roundId, teamId: team.id } },
      });
      if (!sub) {
        sub = await prisma.teamSubmission.create({
          data: { roomId, roundId, teamId: team.id },
        });
      }

      const attemptId = randomUUID();
      const quarantineKey = `quarantine/${roundId}/${team.id}/${attemptId}.bin`;
      await storageDriver.putObject(quarantineBucket, quarantineKey, dummyPdf, 'application/pdf');

      await prisma.uploadAttempt.create({
        data: {
          id: attemptId,
          submissionId: sub.id,
          quarantineKey,
          expectedMimeType: 'application/pdf',
          maxBytes: BigInt(52428800),
          status: UploadAttemptStatus.RESERVED,
          clientIp: '127.0.0.1',
          expiresAtUtc: new Date(Date.now() + 600000),
        },
      });

      return stateMachine.finalizeAttempt({
        attemptId,
        quarantineBucket,
        acceptedBucket,
        fileName: `team_${idx + 1}_submission.pdf`,
        mimeType: 'application/pdf',
        prefetchedSubmission: {
          id: sub.id,
          round: {
            maxFileSizeBytes: BigInt(52428800),
            deadlineUtc: new Date(Date.now() + 3600000),
            gracePeriodSeconds: 120,
            allowLateSubmissions: true,
          },
        },
      });
    });

    const results = await Promise.all(finalizationPromises);

    expect(results).toHaveLength(8);
    for (const res of results) {
      expect(res.status).toBe('ACCEPTED');
      expect(res.versionNumber).toBe(1);
      expect(res.isCurrentVersion).toBe(true);
    }

    // Verify all 8 teams have committed version records
    const versionCount = await prisma.submissionVersion.count({
      where: { submission: { roundId } },
    });
    expect(versionCount).toBe(8);
  });

  it('3. Sequential submissions for the same team monotonically advance version numbers under FOR SHARE on Round', async () => {
    const stateMachine = new UploadStateMachine(storageDriver, prisma);
    const targetTeam = teams[0];
    const sub = await prisma.teamSubmission.findUniqueOrThrow({
      where: { roundId_teamId: { roundId, teamId: targetTeam.id } },
    });

    // Wait 1.1s to guarantee distinct MinIO timestamp resolution (1s)
    await new Promise((r) => setTimeout(r, 1100));

    const dummyPdfV2 = Buffer.from('%PDF-1.4\n1 0 obj<< /V 2 >>endobj\ntrailer<<>>\n%%EOF');
    const attemptId = randomUUID();
    const quarantineKey = `quarantine/${roundId}/${targetTeam.id}/${attemptId}.bin`;
    await storageDriver.putObject(quarantineBucket, quarantineKey, dummyPdfV2, 'application/pdf');

    await prisma.uploadAttempt.create({
      data: {
        id: attemptId,
        submissionId: sub.id,
        quarantineKey,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(52428800),
        status: UploadAttemptStatus.RESERVED,
        clientIp: '127.0.0.1',
        expiresAtUtc: new Date(Date.now() + 600000),
      },
    });

    const resV2 = await stateMachine.finalizeAttempt({
      attemptId,
      quarantineBucket,
      acceptedBucket,
      fileName: 'target_team_v2.pdf',
      mimeType: 'application/pdf',
    });

    expect(resV2.status).toBe('ACCEPTED');
    expect(resV2.versionNumber).toBe(2);
    expect(resV2.isCurrentVersion).toBe(true);

    // Verify previous v1 was superseded
    const v1 = await prisma.submissionVersion.findFirstOrThrow({
      where: { submissionId: sub.id, versionNumber: 1 },
    });
    expect(v1.status).toBe(SubmissionVersionStatus.SUPERSEDED);
  });
});
