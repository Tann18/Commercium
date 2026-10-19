import { randomUUID } from 'crypto';
import { prisma } from '../db/client';
import { SessionContext, AuthorizationError, NotFoundError } from '../dal/types';
import { AuthDAL } from '../dal/auth';
import { S3StorageDriver } from '../storage/s3-driver';
import { RoundStatus, UploadAttemptStatus } from '@prisma/client';
import { SnapshotCoordinator } from '../backup/snapshot-coordinator';

export interface ReserveUploadInput {
  roundId: string;
  teamId: string;
  expectedMimeType: string;
  fileName: string;
  fileSizeBytes?: number;
}

export interface ReserveUploadResult {
  attemptId: string;
  uploadUrl: string;
  quarantineKey: string;
  expiresAtUtc: Date;
  maxBytes: bigint;
}

export class UploadReservationDAL {
  /**
   * Authorizes and reserves a single upload attempt, returning a presigned quarantine PUT URL
   */
  static async reserveAttempt(
    ctx: SessionContext,
    input: ReserveUploadInput,
    storageDriver?: S3StorageDriver
  ): Promise<ReserveUploadResult> {
    // 0. Quiescence Guard: block new upload reservations during coordinated snapshot
    await SnapshotCoordinator.assertNotQuiesced();

    const { roundId, teamId, expectedMimeType, fileName } = input;

    // 1. Authorization: user must belong to this team or be ADMIN
    await AuthDAL.requireTeamMember(ctx, teamId);

    // 2. Fetch Round & Team to verify room isolation and round status
    const team = await prisma.team.findUnique({
      where: { id: teamId },
    });
    if (!team) throw new NotFoundError('Team not found');

    const round = await prisma.round.findUnique({
      where: { id: roundId },
    });
    if (!round) throw new NotFoundError('Round not found');

    if (round.roomId !== team.roomId) {
      throw new AuthorizationError('Team and Round belong to different event rooms');
    }

    if (round.status !== RoundStatus.RELEASED) {
      throw new AuthorizationError(`Submissions are not permitted when round is in ${round.status} status`);
    }

    // 3. Deadline Check
    const nowMs = Date.now();
    const cutoffMs = round.deadlineUtc.getTime() + round.gracePeriodSeconds * 1000;
    if (nowMs > cutoffMs && !round.allowLateSubmissions) {
      throw new AuthorizationError('Submission deadline has passed and late submissions are disallowed');
    }

    // 4. Authoritative MIME Type and File Size Validation
    if (round.allowedMimeTypes && round.allowedMimeTypes.length > 0) {
      if (!round.allowedMimeTypes.includes(expectedMimeType)) {
        throw new AuthorizationError(
          `MIME type '${expectedMimeType}' is not permitted for this round. Allowed: [${round.allowedMimeTypes.join(', ')}]`
        );
      }
    }

    if (input.fileSizeBytes !== undefined && BigInt(input.fileSizeBytes) > round.maxFileSizeBytes) {
      throw new AuthorizationError(
        `File size (${input.fileSizeBytes} bytes) exceeds authoritative round limit of ${round.maxFileSizeBytes} bytes`
      );
    }

    // 4. Resolve or create parent TeamSubmission record
    let submission = await prisma.teamSubmission.findUnique({
      where: { roundId_teamId: { roundId, teamId } },
    });

    if (!submission) {
      submission = await prisma.teamSubmission.create({
        data: {
          roomId: round.roomId,
          roundId,
          teamId,
        },
      });
    }

    // 5. Generate attempt ID and quarantine object key
    const attemptId = randomUUID();
    const quarantineKey = `quarantine/${roundId}/${teamId}/${attemptId}.bin`;
    const attemptExpiresAtUtc = new Date(Date.now() + 15 * 60 * 1000); // 15-minute reservation window

    // 6. Insert UploadAttempt row
    await prisma.uploadAttempt.create({
      data: {
        id: attemptId,
        submissionId: submission.id,
        quarantineKey,
        expectedMimeType,
        maxBytes: round.maxFileSizeBytes,
        status: UploadAttemptStatus.RESERVED,
        clientIp: '127.0.0.1',
        expiresAtUtc: attemptExpiresAtUtc,
      },
    });

    // 7. Generate presigned URL
    const driver = storageDriver || new S3StorageDriver();
    const uploadUrl = await driver.getPresignedUploadUrl(
      process.env.S3_QUARANTINE_BUCKET || 'commercium-quarantine',
      quarantineKey,
      expectedMimeType,
      900 // 15 minutes
    );

    return {
      attemptId,
      uploadUrl,
      quarantineKey,
      expiresAtUtc: attemptExpiresAtUtc,
      maxBytes: round.maxFileSizeBytes,
    };
  }
}
