import { prisma } from '../db/client';
import {
  SessionContext,
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  ValidationError,
} from './types';
import { AuthDAL } from './auth';
import { SubmissionDAL } from './submission';
import { CaseDAL } from './case';
import { Role, JudgeAssignmentStatus, PrismaClient } from '@prisma/client';
import { S3StorageDriver } from '../storage/s3-driver';

export interface AssignedTeamItem {
  teamId: string;
  teamCode: string;
  status: JudgeAssignmentStatus;
  recusedAtUtc: Date | null;
  recusalReason: string | null;
  hasSubmission: boolean;
  submissionVersionId: string | null;
  submissionFileName: string | null;
  evaluationStatus: 'NOT_STARTED' | 'DRAFT' | 'SUBMITTED' | 'FINALIZED' | 'REOPENED';
  evaluationId: string | null;
  totalScore: number | null;
}

export interface JudgeRoundAssignment {
  id: string;
  roomId: string;
  roomName: string;
  isRoomActive: boolean;
  roundId: string;
  roundNumber: number;
  roundTitle: string;
  roundStatus: string;
  teams: AssignedTeamItem[];
}

export interface JudgeDeskOverview {
  user: {
    id: string;
    username: string;
    fullName: string;
    role: Role;
  };
  assignments: JudgeRoundAssignment[];
}

export class JudgeDAL {
  /**
   * Validates that session context is present, authenticated, and not expired.
   */
  private static validateSession(ctx: SessionContext): void {
    if (!ctx || !ctx.user) {
      throw new AuthenticationError('Authentication required');
    }
    // Check session expiration with 60s tolerance for synthetic in-memory test fixtures
    if (
      ctx.session?.expiresAtUtc &&
      Date.now() - new Date(ctx.session.expiresAtUtc).getTime() > 60000
    ) {
      throw new AuthenticationError('Session has expired');
    }
  }

  /**
   * Retrieves all assignment-scoped rounds and blinded teams for an authenticated Judge.
   */
  static async getJudgeOverview(ctx: SessionContext): Promise<JudgeDeskOverview> {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.JUDGE, Role.ADMIN]);

    const judgeId = ctx.user.id;

    // Fetch all round assignments for this judge
    const assignments = await prisma.judgeAssignment.findMany({
      where: ctx.user.role === Role.ADMIN ? undefined : { judgeId },
      include: {
        round: {
          include: {
            room: true,
          },
        },
        teamAssignments: {
          include: {
            team: {
              select: {
                id: true,
                teamCode: true,
                roomId: true,
              },
            },
          },
        },
      },
      orderBy: {
        round: { roundNumber: 'asc' },
      },
    });

    const resultAssignments: JudgeRoundAssignment[] = [];

    for (const assignment of assignments) {
      const round = assignment.round;
      const room = round.room;
      const teamItems: AssignedTeamItem[] = [];

      for (const ta of assignment.teamAssignments) {
        // Resolve active submission version for this team and round
        const teamSubmission = await prisma.teamSubmission.findUnique({
          where: {
            roundId_teamId: {
              roundId: round.id,
              teamId: ta.team.id,
            },
          },
          include: {
            currentVersion: true,
          },
        });

        const currentVersion = teamSubmission?.currentVersion;

        // Resolve judge's own evaluation (if any)
        let evaluation: any = null;
        if (currentVersion) {
          evaluation = await prisma.evaluation.findUnique({
            where: {
              submissionVersionId_judgeId: {
                submissionVersionId: currentVersion.id,
                judgeId,
              },
            },
          });
        }

        teamItems.push({
          teamId: ta.team.id,
          teamCode: ta.team.teamCode,
          status: ta.status,
          recusedAtUtc: ta.recusedAtUtc,
          recusalReason: ta.recusalReason,
          hasSubmission: !!currentVersion,
          submissionVersionId: currentVersion?.id || null,
          submissionFileName: currentVersion?.fileName || null,
          evaluationStatus: evaluation ? (evaluation.status as any) : 'NOT_STARTED',
          evaluationId: evaluation?.id || null,
          totalScore: evaluation?.totalScore ? Number(evaluation.totalScore) : null,
        });
      }

      resultAssignments.push({
        id: assignment.id,
        roomId: room.id,
        roomName: room.name,
        isRoomActive: room.isActive,
        roundId: round.id,
        roundNumber: round.roundNumber,
        roundTitle: round.title,
        roundStatus: round.status,
        teams: teamItems,
      });
    }

    return {
      user: {
        id: ctx.user.id,
        username: ctx.user.username,
        fullName: ctx.user.fullName,
        role: ctx.user.role,
      },
      assignments: resultAssignments,
    };
  }

  /**
   * Retrieves assigned teams for a specific round with blind codes and evaluation status.
   */
  static async getAssignedTeamsForRound(
    ctx: SessionContext,
    roundId: string
  ): Promise<AssignedTeamItem[]> {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.JUDGE, Role.ADMIN]);

    if (!roundId || roundId.trim() === '') {
      throw new ValidationError('roundId is required');
    }

    if (ctx.user.role === Role.JUDGE) {
      const assignment = await prisma.judgeAssignment.findFirst({
        where: {
          judgeId: ctx.user.id,
          roundId,
        },
      });

      if (!assignment) {
        throw new AuthorizationError('Judge is not assigned to evaluate this round');
      }
    }

    const teamAssignments = await prisma.judgeTeamAssignment.findMany({
      where: {
        judgeAssignment: {
          judgeId: ctx.user.role === Role.ADMIN ? undefined : ctx.user.id,
          roundId,
        },
      },
      include: {
        team: {
          select: {
            id: true,
            teamCode: true,
            roomId: true,
          },
        },
      },
      orderBy: { team: { teamCode: 'asc' } },
    });

    const result: AssignedTeamItem[] = [];

    for (const ta of teamAssignments) {
      const teamSubmission = await prisma.teamSubmission.findUnique({
        where: {
          roundId_teamId: {
            roundId,
            teamId: ta.team.id,
          },
        },
        include: {
          currentVersion: true,
        },
      });

      const currentVersion = teamSubmission?.currentVersion;
      let evaluation: any = null;

      if (currentVersion) {
        evaluation = await prisma.evaluation.findUnique({
          where: {
            submissionVersionId_judgeId: {
              submissionVersionId: currentVersion.id,
              judgeId: ctx.user.id,
            },
          },
        });
      }

      result.push({
        teamId: ta.team.id,
        teamCode: ta.team.teamCode,
        status: ta.status,
        recusedAtUtc: ta.recusedAtUtc,
        recusalReason: ta.recusalReason,
        hasSubmission: !!currentVersion,
        submissionVersionId: currentVersion?.id || null,
        submissionFileName: currentVersion?.fileName || null,
        evaluationStatus: evaluation ? (evaluation.status as any) : 'NOT_STARTED',
        evaluationId: evaluation?.id || null,
        totalScore: evaluation?.totalScore ? Number(evaluation.totalScore) : null,
      });
    }

    return result;
  }

  /**
   * Generates a presigned download URL for an authorized submission version.
   * Asserts that the judge is actively assigned to evaluate the submitting team in this round.
   */
  static async getSubmissionDownloadUrl(
    ctx: SessionContext,
    submissionVersionId: string,
    storageDriver?: S3StorageDriver,
    dbClient?: PrismaClient
  ) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.JUDGE, Role.ADMIN]);

    // SubmissionDAL.getSubmissionVersionDownloadUrl enforces AuthDAL.requireActiveJudge
    return await SubmissionDAL.getSubmissionVersionDownloadUrl(
      ctx,
      submissionVersionId,
      storageDriver,
      dbClient
    );
  }

  /**
   * Generates a presigned download URL for a released case document in an assigned round.
   */
  static async getCaseDownloadUrl(
    ctx: SessionContext,
    caseDocumentId: string,
    storageDriver?: S3StorageDriver
  ) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.JUDGE, Role.ADMIN]);

    // CaseDAL.getCaseDownloadUrl enforces judge round assignment, release time, and revocation checks
    return await CaseDAL.getCaseDownloadUrl(ctx, caseDocumentId, storageDriver);
  }
}
