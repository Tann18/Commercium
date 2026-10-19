import { prisma } from '../db/client';
import { SessionContext, AuthenticationError, AuthorizationError, NotFoundError } from './types';
import { AuthDAL } from './auth';
import { Role, UploadAttempt, TeamSubmission, Team, Round, PrismaClient } from '@prisma/client';
import { S3StorageDriver } from '../storage/s3-driver';

export interface AuthorizedAttemptResult {
  attempt: UploadAttempt;
  submission: TeamSubmission & {
    team: Team;
    round: Round;
  };
}

export class SubmissionDAL {
  /**
   * Enforces server-side authorization for finalizing, reconciling, or recovering an upload attempt.
   * - Participant: Must belong to the team that owns the submission attempt.
   * - Admin: Authorized.
   * - Coordinator / Judge: Forbidden (cannot finalize participant submissions).
   * - Validates attempt existence and cross-room boundary constraints.
   */
  static async requireAttemptAccess(
    ctx: SessionContext,
    attemptId: string
  ): Promise<AuthorizedAttemptResult> {
    if (!ctx || !ctx.user) {
      throw new AuthenticationError('Authentication required');
    }
    if (ctx.session?.expiresAtUtc && new Date(ctx.session.expiresAtUtc).getTime() <= Date.now()) {
      throw new AuthenticationError('Session has expired');
    }

    if (!attemptId || attemptId.trim() === '') {
      throw new NotFoundError('Missing upload attempt identifier');
    }

    const attempt = await prisma.uploadAttempt.findUnique({
      where: { id: attemptId },
      include: {
        submission: {
          include: {
            team: true,
            round: true,
          },
        },
      },
    });

    if (!attempt) {
      throw new NotFoundError(`Upload attempt ${attemptId} not found`);
    }

    // Verify room isolation invariant across team and round
    if (attempt.submission.team.roomId !== attempt.submission.round.roomId) {
      throw new AuthorizationError('Cross-room boundary violation: team and round belong to different rooms');
    }

    // Admin has superuser authority
    if (ctx.user.role === Role.ADMIN) {
      return { attempt, submission: attempt.submission };
    }

    // Participant must be an authorized member of the submitting team
    if (ctx.user.role === Role.PARTICIPANT) {
      await AuthDAL.requireTeamMember(ctx, attempt.submission.teamId);
      return { attempt, submission: attempt.submission };
    }

    // Other roles (Coordinator, Judge) are explicitly forbidden from finalizing submissions
    throw new AuthorizationError(
      `Access denied. Role ${ctx.user.role} is not authorized to finalize or reconcile upload attempts.`
    );
  }

  /**
   * Enforces server-side authorization for accessing team submission history.
   * - Participant: Must belong to the requested team.
   * - Coordinator: Must be assigned to the room the team belongs to.
   * - Judge: Must be actively assigned to evaluate this team in this round.
   * - Admin: Authorized.
   */
  static async requireSubmissionHistoryAccess(
    ctx: SessionContext,
    teamId: string,
    roundId: string,
    dbClient?: PrismaClient
  ): Promise<{ team: Team; round: Round }> {
    const db = dbClient || prisma;
    if (!ctx || !ctx.user) {
      throw new AuthenticationError('Authentication required');
    }
    if (ctx.session?.expiresAtUtc && new Date(ctx.session.expiresAtUtc).getTime() <= Date.now()) {
      throw new AuthenticationError('Session has expired');
    }

    if (!teamId || !roundId) {
      throw new NotFoundError('Missing teamId or roundId');
    }

    const team = await db.team.findUnique({
      where: { id: teamId },
    });
    if (!team) {
      throw new NotFoundError(`Team ${teamId} not found`);
    }

    const round = await db.round.findUnique({
      where: { id: roundId },
    });
    if (!round) {
      throw new NotFoundError(`Round ${roundId} not found`);
    }

    // Room isolation check
    if (team.roomId !== round.roomId) {
      throw new AuthorizationError('Cross-room boundary violation: team and round belong to different rooms');
    }

    if (ctx.user.role === Role.ADMIN) {
      return { team, round };
    }

    if (ctx.user.role === Role.PARTICIPANT) {
      await AuthDAL.requireTeamMember(ctx, teamId, db);
      return { team, round };
    }

    if (ctx.user.role === Role.COORDINATOR) {
      await AuthDAL.requireCoordinatorRoom(ctx, team.roomId, db);
      return { team, round };
    }

    if (ctx.user.role === Role.JUDGE) {
      await AuthDAL.requireActiveJudge(ctx, roundId, teamId, db);
      return { team, round };
    }

    throw new AuthorizationError(`Role ${ctx.user.role} is not authorized to view team submission history`);
  }

  /**
   * Retrieves authorized submission history after verifying ownership and role permissions.
   */
  static async getTeamSubmissionHistory(
    ctx: SessionContext,
    teamId: string,
    roundId: string
  ) {
    await this.requireSubmissionHistoryAccess(ctx, teamId, roundId);

    const submission = await prisma.teamSubmission.findUnique({
      where: { roundId_teamId: { roundId, teamId } },
      include: {
        currentVersion: true,
        versions: {
          orderBy: { versionNumber: 'desc' },
          select: {
            id: true,
            versionNumber: true,
            fileName: true,
            fileSizeBytes: true,
            mimeType: true,
            checksumSha256: true,
            status: true,
            submittedAtUtc: true,
          },
        },
        uploadAttempts: {
          orderBy: { createdAtUtc: 'desc' },
          take: 5,
          select: {
            id: true,
            status: true,
            quarantineKey: true,
            verifiedSizeBytes: true,
            verifiedChecksumSha256: true,
            createdAtUtc: true,
            expiresAtUtc: true,
          },
        },
      },
    });

    if (!submission) {
      return null;
    }

    return {
      submissionId: submission.id,
      currentVersionId: submission.currentVersionId,
      currentVersion: submission.currentVersion
        ? {
            ...submission.currentVersion,
            fileSizeBytes: submission.currentVersion.fileSizeBytes.toString(),
          }
        : null,
      versions: submission.versions.map((v) => ({
        ...v,
        fileSizeBytes: v.fileSizeBytes.toString(),
      })),
      recentAttempts: submission.uploadAttempts.map((a) => ({
        ...a,
        verifiedSizeBytes: a.verifiedSizeBytes?.toString() || null,
      })),
    };
  }

  /**
   * Retrieves metadata for a specific submission version after verifying access permissions.
   */
  static async getSubmissionVersion(ctx: SessionContext, versionId: string) {
    if (!versionId || versionId.trim() === '') {
      throw new NotFoundError('Missing submission version identifier');
    }

    const version = await prisma.submissionVersion.findUnique({
      where: { id: versionId },
      include: {
        submission: {
          include: {
            team: true,
            round: true,
          },
        },
      },
    });

    if (!version) {
      throw new NotFoundError(`Submission version ${versionId} not found`);
    }

    // Enforce team/role authorization
    await this.requireSubmissionHistoryAccess(
      ctx,
      version.submission.teamId,
      version.submission.roundId
    );

    return {
      id: version.id,
      submissionId: version.submissionId,
      teamId: version.submission.teamId,
      roundId: version.submission.roundId,
      versionNumber: version.versionNumber,
      fileName: version.fileName,
      fileSizeBytes: version.fileSizeBytes.toString(),
      mimeType: version.mimeType,
      checksumSha256: version.checksumSha256,
      status: version.status,
      timelinessStatus: version.timelinessStatus,
      submittedAtUtc: version.submittedAtUtc,
    };
  }

  /**
   * Generates a presigned download URL for an authorized participant, coordinator, judge, or admin.
   */
  static async getSubmissionVersionDownloadUrl(
    ctx: SessionContext,
    versionId: string,
    storageDriver?: S3StorageDriver,
    dbClient?: PrismaClient
  ) {
    const db = dbClient || prisma;
    if (!versionId || versionId.trim() === '') {
      throw new NotFoundError('Missing submission version identifier');
    }

    const version = await db.submissionVersion.findUnique({
      where: { id: versionId },
      include: {
        submission: {
          include: {
            team: true,
            round: true,
          },
        },
      },
    });

    if (!version) {
      throw new NotFoundError(`Submission version ${versionId} not found`);
    }

    // Authorize access using team and room boundary rules
    await this.requireSubmissionHistoryAccess(
      ctx,
      version.submission.teamId,
      version.submission.roundId,
      db
    );

    const driver = storageDriver || new S3StorageDriver();
    const bucket = process.env.S3_ACCEPTED_BUCKET || process.env.ACCEPTED_BUCKET || 'commercium-accepted';
    const downloadUrl = await driver.getPresignedDownloadUrl(bucket, version.acceptedObjectKey, 300);

    return {
      versionId: version.id,
      versionNumber: version.versionNumber,
      fileName: version.fileName,
      fileSizeBytes: version.fileSizeBytes.toString(),
      checksumSha256: version.checksumSha256,
      status: version.status,
      downloadUrl,
      expiresInSeconds: 300,
    };
  }
}
