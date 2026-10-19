import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { Role, SubmissionVersionStatus } from '@prisma/client';

describe('INV-03: Submission Version Ownership & Immutability Invariant', () => {
  let roomId: string;
  let roundId: string;
  let team1Id: string;
  let team2Id: string;
  let submission1Id: string;
  let submission2Id: string;
  let version1Id: string;
  let version2Id: string;

  beforeAll(async () => {
    await truncateDatabase();
    const event = await prisma.event.create({
      data: {
        name: 'Version Ownership Event',
        startDateUtc: new Date(),
        endDateUtc: new Date(Date.now() + 86400000),
      },
    });

    const room = await prisma.eventRoom.create({
      data: { eventId: event.id, name: 'Room Version Check' },
    });
    roomId = room.id;

    const round = await prisma.round.create({
      data: {
        roomId,
        roundNumber: 1,
        title: 'Round Version',
        scheduledReleaseUtc: new Date(),
        deadlineUtc: new Date(Date.now() + 3600000),
      },
    });
    roundId = round.id;

    const team1 = await prisma.team.create({
      data: { roomId, teamCode: 'TEAM-V01', teamName: 'Version Team 1' },
    });
    const team2 = await prisma.team.create({
      data: { roomId, teamCode: 'TEAM-V02', teamName: 'Version Team 2' },
    });
    team1Id = team1.id;
    team2Id = team2.id;

    // Create TeamSubmissions
    const sub1 = await prisma.teamSubmission.create({
      data: { roomId, roundId, teamId: team1Id },
    });
    const sub2 = await prisma.teamSubmission.create({
      data: { roomId, roundId, teamId: team2Id },
    });
    submission1Id = sub1.id;
    submission2Id = sub2.id;

    // Create UploadAttempts & SubmissionVersions for each submission
    const attempt1 = await prisma.uploadAttempt.create({
      data: {
        submissionId: submission1Id,
        quarantineKey: 'quarantine/round1/team1/att1.bin',
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(50000000),
        clientIp: '127.0.0.1',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });
    const sv1 = await prisma.submissionVersion.create({
      data: {
        submissionId: submission1Id,
        uploadAttemptId: attempt1.id,
        versionNumber: 1,
        acceptedObjectKey: 'accepted/round1/sub1/v1.pdf',
        acceptedVersionId: 's3_v1_id',
        fileName: 'report.pdf',
        fileSizeBytes: BigInt(1024),
        mimeType: 'application/pdf',
        checksumSha256: 'sha256_dummy_v1',
        status: SubmissionVersionStatus.ACCEPTED,
        submittedAtUtc: new Date(),
      },
    });
    version1Id = sv1.id;

    const attempt2 = await prisma.uploadAttempt.create({
      data: {
        submissionId: submission2Id,
        quarantineKey: 'quarantine/round1/team2/att2.bin',
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(50000000),
        clientIp: '127.0.0.1',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });
    const sv2 = await prisma.submissionVersion.create({
      data: {
        submissionId: submission2Id,
        uploadAttemptId: attempt2.id,
        versionNumber: 1,
        acceptedObjectKey: 'accepted/round1/sub2/v1.pdf',
        acceptedVersionId: 's3_v2_id',
        fileName: 'report.pdf',
        fileSizeBytes: BigInt(2048),
        mimeType: 'application/pdf',
        checksumSha256: 'sha256_dummy_v2',
        status: SubmissionVersionStatus.ACCEPTED,
        submittedAtUtc: new Date(),
      },
    });
    version2Id = sv2.id;
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('allows setting currentVersionId when the version belongs to the submission', async () => {
    const updated = await prisma.teamSubmission.update({
      where: { id: submission1Id },
      data: { currentVersionId: version1Id },
    });
    expect(updated.currentVersionId).toBe(version1Id);
  });

  it('rejects setting currentVersionId to a version belonging to another submission (hijack attempt)', async () => {
    // Attempt pointing submission 1 to version 2 (which belongs to submission 2)
    await expect(
      prisma.teamSubmission.update({
        where: { id: submission1Id },
        data: { currentVersionId: version2Id },
      })
    ).rejects.toThrow(/does not belong to TeamSubmission/i);
  });

  it('rejects modifying SubmissionVersion.submissionId via PostgreSQL immutability trigger', async () => {
    // Attempt reassigning version 1 to submission 2
    await expect(
      prisma.submissionVersion.update({
        where: { id: version1Id },
        data: { submissionId: submission2Id },
      })
    ).rejects.toThrow(/immutable/i);
  });

  it('rejects modifying core fields (checksum, fileSizeBytes, acceptedObjectKey, versionNumber) on SubmissionVersion', async () => {
    await expect(
      prisma.submissionVersion.update({
        where: { id: version1Id },
        data: { checksumSha256: 'tampered_checksum_value' },
      })
    ).rejects.toThrow(/Core fields of SubmissionVersion are immutable/i);

    await expect(
      prisma.submissionVersion.update({
        where: { id: version1Id },
        data: { fileSizeBytes: BigInt(999999) },
      })
    ).rejects.toThrow(/Core fields of SubmissionVersion are immutable/i);

    await expect(
      prisma.submissionVersion.update({
        where: { id: version1Id },
        data: { acceptedObjectKey: 'accepted/round1/sub1/tampered.pdf' },
      })
    ).rejects.toThrow(/Core fields of SubmissionVersion are immutable/i);
  });

  it('allows legal status transition from ACCEPTED to SUPERSEDED but rejects illegal transitions', async () => {
    // Legal demotion: ACCEPTED -> SUPERSEDED
    const updated = await prisma.submissionVersion.update({
      where: { id: version1Id },
      data: { status: SubmissionVersionStatus.SUPERSEDED },
    });
    expect(updated.status).toBe(SubmissionVersionStatus.SUPERSEDED);

    // Illegal promotion: SUPERSEDED -> ACCEPTED
    await expect(
      prisma.submissionVersion.update({
        where: { id: version1Id },
        data: { status: SubmissionVersionStatus.ACCEPTED },
      })
    ).rejects.toThrow(/Illegal status transition/i);
  });
});
