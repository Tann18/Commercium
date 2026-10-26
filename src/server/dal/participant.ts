import { prisma } from '../db/client';
import {
  SessionContext,
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  ValidationError,
} from './types';
import { AuthDAL } from './auth';
import { CaseDAL } from './case';
import { RoundDAL } from './round';
import { SubmissionDAL } from './submission';
import { Role, RoundStatus } from '@prisma/client';
import { S3StorageDriver } from '../storage/s3-driver';

export interface ParticipantOverview {
  user: {
    id: string;
    username: string;
    fullName: string;
    role: Role;
  };
  team: {
    id: string;
    teamCode: string;
    teamName: string;
    institution: string | null;
    room: {
      id: string;
      name: string;
      isActive: boolean;
      event: {
        id: string;
        name: string;
        description: string | null;
        startDateUtc: Date;
        endDateUtc: Date;
        isArchived: boolean;
      };
    };
  };
  activeRound: {
    id: string;
    roundNumber: number;
    title: string;
    description: string | null;
    status: RoundStatus;
    scheduledReleaseUtc: Date;
    deadlineUtc: Date;
    gracePeriodSeconds: number;
    allowLateSubmissions: boolean;
    maxFileSizeBytes: string;
    allowedMimeTypes: string[];
    monitoringEnabled: boolean;
    monitoringThreshold: number;
  } | null;
  releasedCases: Array<{
    id: string;
    roundId: string;
    title: string;
    fileSizeBytes: string;
    checksumSha256: string;
    scheduledReleaseUtc: Date;
  }>;
  currentSubmission: {
    id: string;
    versionId: string;
    versionNumber: number;
    fileName: string;
    fileSizeBytes: string;
    mimeType: string;
    checksumSha256: string;
    status: string;
    timelinessStatus: string;
    submittedAtUtc: Date;
  } | null;
}

export class ParticipantDAL {
  /**
   * Validates that session context is present, authenticated, and not expired.
   */
  private static validateSession(ctx: SessionContext): void {
    if (!ctx || !ctx.user) {
      throw new AuthenticationError('Authentication required');
    }
    if (ctx.session?.expiresAtUtc && new Date(ctx.session.expiresAtUtc).getTime() <= Date.now()) {
      throw new AuthenticationError('Session has expired');
    }
  }

  /**
   * Retrieves the participant's active team membership and associated room/event.
   */
  static async getParticipantMembership(ctx: SessionContext) {
    this.validateSession(ctx);

    const membership = await prisma.teamMember.findFirst({
      where: { userId: ctx.user.id },
      include: {
        team: {
          include: {
            room: {
              include: {
                event: true,
              },
            },
          },
        },
      },
    });

    return membership;
  }

  /**
   * Discovers authorized event, room, active round, released cases, and submission state for participant.
   */
  static async getParticipantOverview(ctx: SessionContext): Promise<ParticipantOverview> {
    this.validateSession(ctx);

    if (ctx.user.role !== Role.PARTICIPANT && ctx.user.role !== Role.ADMIN) {
      throw new AuthorizationError('Participant or Admin role required');
    }

    const membership = await this.getParticipantMembership(ctx);
    if (!membership || !membership.team) {
      throw new NotFoundError('No active team assigned to this user');
    }

    const { team } = membership;
    const room = team.room;

    // Fetch rounds for the room that are not DRAFT
    const rounds = await prisma.round.findMany({
      where: {
        roomId: room.id,
        status: { not: RoundStatus.DRAFT },
      },
      orderBy: { roundNumber: 'asc' },
    });

    // Active round: prefer RELEASED, otherwise latest non-draft round
    const activeRound =
      rounds.find((r) => r.status === RoundStatus.RELEASED) ||
      (rounds.length > 0 ? rounds[rounds.length - 1] : null);

    let releasedCases: any[] = [];
    let currentSubmission: any = null;

    if (activeRound) {
      // List released cases using CaseDAL to respect release schedule and revocation
      const cases = await CaseDAL.listCaseDocumentsForRound(ctx, activeRound.id);
      releasedCases = cases.map((c) => ({
        id: c.id,
        roundId: c.roundId,
        title: c.title,
        fileSizeBytes: c.fileSizeBytes.toString(),
        checksumSha256: c.checksumSha256,
        scheduledReleaseUtc: c.scheduledReleaseUtc,
      }));

      // Fetch team submission for active round
      const sub = await prisma.teamSubmission.findUnique({
        where: {
          roundId_teamId: {
            roundId: activeRound.id,
            teamId: team.id,
          },
        },
        include: {
          currentVersion: true,
        },
      });

      if (sub?.currentVersion) {
        currentSubmission = {
          id: sub.currentVersion.id,
          versionId: sub.currentVersion.id,
          versionNumber: sub.currentVersion.versionNumber,
          fileName: sub.currentVersion.fileName,
          fileSizeBytes: sub.currentVersion.fileSizeBytes.toString(),
          mimeType: sub.currentVersion.mimeType,
          checksumSha256: sub.currentVersion.checksumSha256,
          status: sub.currentVersion.status,
          timelinessStatus: sub.currentVersion.timelinessStatus,
          submittedAtUtc: sub.currentVersion.submittedAtUtc,
        };
      }
    }

    return {
      user: {
        id: ctx.user.id,
        username: ctx.user.username,
        fullName: ctx.user.fullName,
        role: ctx.user.role,
      },
      team: {
        id: team.id,
        teamCode: team.teamCode,
        teamName: team.teamName,
        institution: team.institution,
        room: {
          id: room.id,
          name: room.name,
          isActive: room.isActive,
          event: {
            id: room.event.id,
            name: room.event.name,
            description: room.event.description,
            startDateUtc: room.event.startDateUtc,
            endDateUtc: room.event.endDateUtc,
            isArchived: room.event.isArchived,
          },
        },
      },
      activeRound: activeRound
        ? {
            id: activeRound.id,
            roundNumber: activeRound.roundNumber,
            title: activeRound.title,
            description: activeRound.description,
            status: activeRound.status,
            scheduledReleaseUtc: activeRound.scheduledReleaseUtc,
            deadlineUtc: activeRound.deadlineUtc,
            gracePeriodSeconds: activeRound.gracePeriodSeconds,
            allowLateSubmissions: activeRound.allowLateSubmissions,
            maxFileSizeBytes: activeRound.maxFileSizeBytes.toString(),
            allowedMimeTypes: activeRound.allowedMimeTypes,
            monitoringEnabled: activeRound.monitoringEnabled,
            monitoringThreshold: activeRound.monitoringThreshold,
          }
        : null,
      releasedCases,
      currentSubmission,
    };
  }

  /**
   * Retrieves all non-DRAFT rounds for the participant's assigned room, with released cases.
   */
  static async getParticipantRounds(ctx: SessionContext) {
    this.validateSession(ctx);

    if (ctx.user.role !== Role.PARTICIPANT && ctx.user.role !== Role.ADMIN) {
      throw new AuthorizationError('Participant or Admin role required');
    }

    const membership = await this.getParticipantMembership(ctx);
    if (!membership || !membership.team) {
      throw new NotFoundError('No active team assigned to this user');
    }

    const rounds = await RoundDAL.listRoundsForRoom(ctx, membership.team.roomId);

    const roundsWithCases = await Promise.all(
      rounds.map(async (round) => {
        const cases = await CaseDAL.listCaseDocumentsForRound(ctx, round.id);
        return {
          id: round.id,
          roomId: round.roomId,
          roundNumber: round.roundNumber,
          title: round.title,
          description: round.description,
          status: round.status,
          scheduledReleaseUtc: round.scheduledReleaseUtc,
          deadlineUtc: round.deadlineUtc,
          gracePeriodSeconds: round.gracePeriodSeconds,
          allowLateSubmissions: round.allowLateSubmissions,
          maxFileSizeBytes: round.maxFileSizeBytes.toString(),
          allowedMimeTypes: round.allowedMimeTypes,
          monitoringEnabled: round.monitoringEnabled,
          monitoringThreshold: round.monitoringThreshold,
          caseDocuments: cases.map((c) => ({
            id: c.id,
            roundId: c.roundId,
            title: c.title,
            fileSizeBytes: c.fileSizeBytes.toString(),
            checksumSha256: c.checksumSha256,
            scheduledReleaseUtc: c.scheduledReleaseUtc,
          })),
        };
      })
    );

    return roundsWithCases;
  }

  /**
   * Retrieves submission history for the participant's own team (or specified team for Admin).
   * Cross-team identifier overrides from participants are strictly forbidden.
   */
  static async getParticipantSubmissionHistory(
    ctx: SessionContext,
    roundId: string,
    requestedTeamId?: string
  ) {
    this.validateSession(ctx);

    if (ctx.user.role === Role.PARTICIPANT) {
      const membership = await this.getParticipantMembership(ctx);
      if (!membership || !membership.team) {
        throw new NotFoundError('No active team assigned to this user');
      }

      // If requestedTeamId is provided, enforce it matches the participant's assigned team
      if (requestedTeamId && requestedTeamId !== membership.teamId) {
        throw new AuthorizationError('Participant cannot access submission history for another team');
      }

      return await SubmissionDAL.getTeamSubmissionHistory(ctx, membership.teamId, roundId);
    }

    if (ctx.user.role === Role.ADMIN) {
      if (!requestedTeamId) {
        throw new ValidationError('Admin must specify teamId when requesting submission history');
      }
      return await SubmissionDAL.getTeamSubmissionHistory(ctx, requestedTeamId, roundId);
    }

    throw new AuthorizationError('Participant or Admin role required');
  }

  /**
   * Generates presigned download URL for an accepted submission version.
   */
  static async getSubmissionVersionDownloadUrl(
    ctx: SessionContext,
    versionId: string,
    storageDriver?: S3StorageDriver
  ) {
    this.validateSession(ctx);
    return await SubmissionDAL.getSubmissionVersionDownloadUrl(ctx, versionId, storageDriver);
  }
}
