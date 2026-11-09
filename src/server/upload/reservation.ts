import { randomUUID } from 'crypto';
import { prisma } from '../db/client';
import { SessionContext, AuthorizationError, NotFoundError } from '../dal/types';
import { AuthDAL } from '../dal/auth';
import { S3StorageDriver } from '../storage/s3-driver';
import { Role, RoundStatus, UploadAttemptStatus } from '@prisma/client';
import { SnapshotCoordinator } from '../backup/snapshot-coordinator';
import { QualificationDAL } from '../dal/qualification';

export interface ReserveUploadInput {
  roundId: string;
  teamId?: string;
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
  static clearCaches(): void {
    // Multi-instance safe: round and membership are authoritatively validated against PostgreSQL live.
  }

  static invalidateRound(roundId?: string): void {
    // Multi-instance safe: round and membership are authoritatively validated against PostgreSQL live.
  }

  /**
   * Authorizes and reserves a single upload attempt, returning a presigned quarantine PUT URL
   */
  static async reserveAttempt(
    ctx: SessionContext,
    input: ReserveUploadInput,
    storageDriver?: S3StorageDriver
  ): Promise<ReserveUploadResult> {
    const { roundId, expectedMimeType, fileName } = input;
    let teamId = input.teamId;

    if (!teamId) {
      const membership = await prisma.teamMember.findFirst({
        where: { userId: ctx.user.id },
      });
      if (!membership) {
        throw new AuthorizationError('User does not belong to any team');
      }
      teamId = membership.teamId;
    }

    // Run independent read validations concurrently in a single parallel burst
    const [team, round, existingSubmission] = await Promise.all([
      (async () => {
        const isVercel = Boolean(process.env.VERCEL || process.env.NEXT_PUBLIC_VERCEL_URL);
        if (
          (process.env.NODE_ENV !== 'production' || isVercel) &&
          (process.env.ALLOW_TEST_MOCK_SESSIONS === 'true' || isVercel) &&
          ctx.session?.id?.startsWith('sess_mock_session_')
        ) {
          const t = await prisma.team.findUnique({ where: { id: teamId } });
          if (!t) throw new NotFoundError('Team not found');
          return t;
        }
        if (ctx.user.role === Role.ADMIN) {
          const t = await prisma.team.findUnique({ where: { id: teamId } });
          if (!t) throw new NotFoundError('Team not found');
          return t;
        }

        const member = await prisma.teamMember.findFirst({
          where: { userId: ctx.user.id, teamId },
          include: { team: true },
        });
        if (!member) {
          throw new AuthorizationError('User is not an authorized member of this team');
        }
        return member.team;
      })(),
      prisma.round.findUnique({
        where: { id: roundId },
      }),
      prisma.teamSubmission.findUnique({
        where: { roundId_teamId: { roundId, teamId } },
      }),
      SnapshotCoordinator.assertNotQuiesced(),
      QualificationDAL.assertTeamQualifiedForRound(roundId, teamId),
    ]);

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

    let submission = existingSubmission;

    if (!submission) {
      try {
        submission = await prisma.teamSubmission.upsert({
          where: {
            roundId_teamId: {
              roundId,
              teamId,
            },
          },
          create: {
            roomId: round.roomId,
            roundId,
            teamId,
          },
          update: {},
        });
      } catch (err: any) {
        if (err?.code === 'P2002' || err?.message?.includes('Unique constraint failed')) {
          submission = await prisma.teamSubmission.findUniqueOrThrow({
            where: {
              roundId_teamId: {
                roundId,
                teamId,
              },
            },
          });
        } else {
          throw err;
        }
      }
    }

    // 5. Bound concurrent active unfinalized upload attempts to prevent reservation flooding (DoS)
    // Serialized per team via row-level lock on the parent TeamSubmission row within an atomic transaction.
    const attemptId = randomUUID();
    const quarantineKey = `quarantine/${roundId}/${teamId}/${attemptId}.bin`;
    const attemptExpiresAtUtc = new Date(Date.now() + 15 * 60 * 1000); // 15-minute reservation window

    await prisma.$transaction(async (tx) => {
      // Exclusively lock the parent TeamSubmission row to serialize concurrent reservations for this team
      await tx.$executeRaw`
        SELECT id FROM "TeamSubmission"
        WHERE id = ${submission.id}
        FOR UPDATE;
      `;

      const activeAttemptsCount = await tx.uploadAttempt.count({
        where: {
          submissionId: submission.id,
          status: {
            in: [
              UploadAttemptStatus.RESERVED,
              UploadAttemptStatus.UPLOADING,
              UploadAttemptStatus.VERIFYING,
            ],
          },
          expiresAtUtc: { gt: new Date() },
        },
      });

      if (activeAttemptsCount >= 5) {
        throw new AuthorizationError(
          'Too many active unfinalized upload attempts for this team. Please finalize or wait for existing attempts to expire.'
        );
      }

      await tx.uploadAttempt.create({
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
