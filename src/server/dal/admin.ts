import { prisma } from '../db/client';
import {
  SessionContext,
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  ConflictError,
  ValidationError,
} from './types';
import { AuthDAL } from './auth';
import { CredentialService } from '../auth/credentials';
import { ScoringEngine } from '../scoring/engine';
import { Role, RoundStatus, JudgeAssignmentStatus, EvaluationStatus, ResultPublicationStatus, UploadAttemptStatus } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';
import crypto from 'crypto';
import { PublicationDAL } from '../scoring/publication';
import { ExcelGenerator } from '../export/excel-generator';
import { PdfGenerator } from '../export/pdf-generator';
import ExcelJS from 'exceljs';
import { ExportEvaluationsOptions, ExportSubmissionsOptions, ExportOverviewOptions, sanitizeCellValue } from '../export/types';
import { SubmissionDAL } from './submission';
import { SessionResolver } from './session-resolver';

export interface CreateJudgeAccountInput {
  username: string;
  fullName: string;
  initialPassword?: string;
}

export interface ResetJudgePasswordInput {
  userId: string;
  newPassword?: string;
}

export interface AssignJudgeToRoundInput {
  roundId: string;
  judgeId: string;
  teamIds?: string[];
  weight?: number;
}

export interface ReplaceJudgeAssignmentInput {
  assignmentId: string;
  newJudgeId: string;
  reason?: string;
}

export interface ReopenEvaluationInput {
  evaluationId: string;
  reason: string;
}

export interface ReopenEvaluationResult {
  evaluationId: string;
  roundId: string;
  teamId: string;
  previousStatus: EvaluationStatus;
  status: EvaluationStatus;
  reopenedAtUtc: Date;
  reopenedByUserId: string;
  reopenedReason: string;
  affectedPublicationsCount: number;
}

export interface ListEvaluationsQuery {
  roundId?: string;
  teamId?: string;
  judgeId?: string;
  status?: EvaluationStatus;
}

/**
 * Standard projection for safe User representations.
 * Excludes sensitive credential hashes and MFA encryption keys.
 */
export const SAFE_USER_SELECT = {
  id: true,
  username: true,
  fullName: true,
  role: true,
  isActive: true,
  failedLoginCount: true,
  lockedUntilUtc: true,
  createdAtUtc: true,
  updatedAtUtc: true,
} as const;

export interface ListUsersQuery {
  page?: number;
  limit?: number;
  role?: Role;
  isActive?: boolean;
  search?: string;
}

export interface ListTeamsQuery {
  page?: number;
  limit?: number;
  roomId?: string;
  search?: string;
}

export interface CreateTeamInput {
  roomId: string;
  teamCode: string;
  teamName: string;
  institution?: string;
}

export interface UpdateTeamInput {
  teamName?: string;
  institution?: string;
  isArchived?: boolean;
}

export interface AddTeamMemberInput {
  teamId: string;
  userId: string;
  roleInTeam?: 'LEADER' | 'MEMBER' | string;
}

export interface RemoveTeamMemberInput {
  teamId: string;
  userId: string;
}

export interface ListAuditLogsQuery {
  page?: number;
  limit?: number;
  targetEntity?: string;
  action?: string;
  actorUsername?: string;
}

/**
 * RFC 4180 compliant CSV cell sanitizer with Formula Injection protection.
 * If cell starts with '=', '+', '-', '@', '\t', or '\r', it prefixes with a single quote (')
 * to force spreadsheet software to treat the value strictly as plain text.
 */
export function sanitizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return '""';
  }
  let str = String(value);

  const formulaTriggers = ['=', '+', '-', '@', '\t', '\r'];
  const trimmed = str.trimStart();
  if (trimmed.length > 0 && formulaTriggers.includes(trimmed[0])) {
    str = "'" + str;
  }

  const escaped = str.replace(/"/g, '""');
  return `"${escaped}"`;
}

export class AdminDAL {
  /**
   * Validates that session context is present, authenticated, and not expired.
   */
  private static validateSession(ctx: SessionContext): void {
    if (!ctx || !ctx.user) {
      throw new AuthenticationError('Authentication required');
    }
    if (
      ctx.session?.expiresAtUtc &&
      Date.now() - new Date(ctx.session.expiresAtUtc).getTime() > 60000
    ) {
      throw new AuthenticationError('Session has expired');
    }
  }

  // =========================================================================
  // USER ADMINISTRATION
  // =========================================================================

  /**
   * Lists users with filtering and bounded pagination (Admin only).
   * Password hashes, session tokens, and MFA keys are never included.
   */
  static async listUsers(ctx: SessionContext, query: ListUsersQuery = {}) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN]);

    const page = Math.max(1, query.page || 1);
    const limit = Math.min(100, Math.max(1, query.limit || 20));
    const skip = (page - 1) * limit;

    const where: any = {};
    if (query.role) where.role = query.role;
    if (query.isActive !== undefined) where.isActive = query.isActive;
    if (query.search && query.search.trim().length > 0) {
      const s = query.search.trim();
      where.OR = [
        { username: { contains: s, mode: 'insensitive' } },
        { fullName: { contains: s, mode: 'insensitive' } },
      ];
    }

    const [users, totalCount] = await Promise.all([
      prisma.user.findMany({
        where,
        select: {
          ...SAFE_USER_SELECT,
          teamMemberships: {
            select: {
              teamId: true,
              roleInTeam: true,
              team: {
                select: {
                  id: true,
                  teamCode: true,
                  teamName: true,
                },
              },
            },
          },
        },
        orderBy: { createdAtUtc: 'desc' },
        skip,
        take: limit,
      }),
      prisma.user.count({ where }),
    ]);

    return {
      users: users.map((u) => ({
        id: u.id,
        username: u.username,
        fullName: u.fullName,
        role: u.role,
        isActive: u.isActive,
        failedLoginCount: u.failedLoginCount,
        lockedUntilUtc: u.lockedUntilUtc,
        createdAtUtc: u.createdAtUtc,
        updatedAtUtc: u.updatedAtUtc,
        teamMembership: u.teamMemberships[0]
          ? {
              teamId: u.teamMemberships[0].teamId,
              roleInTeam: u.teamMemberships[0].roleInTeam,
              teamCode: u.teamMemberships[0].team.teamCode,
              teamName: u.teamMemberships[0].team.teamName,
            }
          : null,
      })),
      totalCount,
      page,
      limit,
      totalPages: Math.ceil(totalCount / limit) || 1,
    };
  }

  /**
   * Retrieves detailed user profile excluding all sensitive credentials (Admin only).
   */
  static async getUser(ctx: SessionContext, userId: string) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN]);

    if (!userId || userId.trim() === '') {
      throw new ValidationError('userId is required');
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        ...SAFE_USER_SELECT,
        teamMemberships: {
          include: {
            team: {
              select: {
                id: true,
                teamCode: true,
                teamName: true,
                roomId: true,
              },
            },
          },
        },
        coordinatorAssignments: {
          include: {
            room: {
              select: {
                id: true,
                name: true,
                isActive: true,
              },
            },
          },
        },
        judgeAssignments: {
          include: {
            round: {
              select: {
                id: true,
                roundNumber: true,
                title: true,
                status: true,
              },
            },
          },
        },
      },
    });

    if (!user) {
      throw new NotFoundError(`User ${userId} not found`);
    }

    return user;
  }

  /**
   * Updates user status (active/deactivated) with session revocation and audit logging (Admin only).
   */
  static async updateUserStatus(ctx: SessionContext, userId: string, isActive: boolean) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN]);

    if (!userId || userId.trim() === '') {
      throw new ValidationError('userId is required');
    }

    if (ctx.user.id === userId && !isActive) {
      throw new ValidationError('Administrator cannot deactivate their own account');
    }

    const existing = await prisma.user.findUnique({
      where: { id: userId },
      select: SAFE_USER_SELECT,
    });

    if (!existing) {
      throw new NotFoundError(`User ${userId} not found`);
    }

    const ip = ctx.session?.ipAddress || '127.0.0.1';

    return await prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id: userId },
        data: { isActive },
        select: SAFE_USER_SELECT,
      });

      // If deactivating user, immediately revoke all active sessions
      if (!isActive) {
        await tx.session.updateMany({
          where: { userId, revokedAtUtc: null },
          data: { revokedAtUtc: new Date() },
        });
        SessionResolver.invalidateUserSessions(userId);
      }

      // Cryptographic audit log entry
      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'UPDATE_USER_STATUS',
          'User',
          ${userId},
          ${JSON.stringify({ isActive: existing.isActive })}::JSONB,
          ${JSON.stringify({ isActive: updated.isActive })}::JSONB,
          ${isActive ? 'User account activated' : 'User account deactivated and sessions revoked'},
          ${ip}
        );
      `;

      return updated;
    });
  }

  /**
   * Updates user role with invariant checks, session revocation, and audit logging (Admin only).
   */
  static async updateUserRole(ctx: SessionContext, userId: string, newRole: Role) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN]);

    if (!userId || userId.trim() === '') {
      throw new ValidationError('userId is required');
    }

    if (!Object.values(Role).includes(newRole)) {
      throw new ValidationError(`Invalid role: ${newRole}`);
    }

    if (ctx.user.id === userId && newRole !== Role.ADMIN) {
      throw new ValidationError('Administrator cannot demote their own account role');
    }

    const existing = await prisma.user.findUnique({
      where: { id: userId },
      select: SAFE_USER_SELECT,
    });

    if (!existing) {
      throw new NotFoundError(`User ${userId} not found`);
    }

    if (existing.role === newRole) {
      return existing;
    }

    // Invariant: Changing away from COORDINATOR while having active assignments
    if (existing.role === Role.COORDINATOR && newRole !== Role.COORDINATOR) {
      const coordAssignment = await prisma.coordinatorAssignment.findFirst({
        where: { userId },
      });
      if (coordAssignment) {
        throw new ConflictError(
          'Cannot change role: user is currently assigned as coordinator to an event room. Remove room coordinator assignments first.'
        );
      }
    }

    // Invariant: Changing away from JUDGE while having judge assignments
    if (existing.role === Role.JUDGE && newRole !== Role.JUDGE) {
      const judgeAssignment = await prisma.judgeAssignment.findFirst({
        where: { judgeId: userId },
      });
      if (judgeAssignment) {
        throw new ConflictError(
          'Cannot change role: user is currently assigned as judge to an event round. Remove judge assignments first.'
        );
      }
    }

    // Invariant: Changing away from PARTICIPANT while having team membership
    if (existing.role === Role.PARTICIPANT && newRole !== Role.PARTICIPANT) {
      const teamMembership = await prisma.teamMember.findFirst({
        where: { userId },
      });
      if (teamMembership) {
        throw new ConflictError(
          'Cannot change role: user is currently a member of a team. Remove team membership first.'
        );
      }
    }

    const ip = ctx.session?.ipAddress || '127.0.0.1';

    return await prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id: userId },
        data: { role: newRole },
        select: SAFE_USER_SELECT,
      });

      // Revoke all existing sessions so user is forced to re-authenticate with new role
      await tx.session.updateMany({
        where: { userId, revokedAtUtc: null },
        data: { revokedAtUtc: new Date() },
      });
      SessionResolver.invalidateUserSessions(userId);

      // Cryptographic audit log entry
      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'UPDATE_USER_ROLE',
          'User',
          ${userId},
          ${JSON.stringify({ role: existing.role })}::JSONB,
          ${JSON.stringify({ role: updated.role })}::JSONB,
          ${`User role changed from ${existing.role} to ${newRole}`},
          ${ip}
        );
      `;

      return updated;
    });
  }

  // =========================================================================
  // TEAM ADMINISTRATION
  // =========================================================================

  /**
   * Lists teams with rooms and members (Admin only).
   */
  static async listTeams(ctx: SessionContext, query: ListTeamsQuery = {}) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN, Role.COORDINATOR]);

    const page = Math.max(1, query.page || 1);
    const limit = Math.min(100, Math.max(1, query.limit || 20));
    const skip = (page - 1) * limit;

    const where: any = {};
    if (query.roomId) where.roomId = query.roomId;
    if (query.search && query.search.trim().length > 0) {
      const s = query.search.trim();
      where.OR = [
        { teamCode: { contains: s, mode: 'insensitive' } },
        { teamName: { contains: s, mode: 'insensitive' } },
        { institution: { contains: s, mode: 'insensitive' } },
      ];
    }

    const [teams, totalCount] = await Promise.all([
      prisma.team.findMany({
        where,
        include: {
          room: {
            select: {
              id: true,
              name: true,
              isActive: true,
            },
          },
          members: {
            include: {
              user: {
                select: SAFE_USER_SELECT,
              },
            },
          },
          _count: {
            select: {
              submissions: true,
              members: true,
            },
          },
        },
        orderBy: { teamCode: 'asc' },
        skip,
        take: limit,
      }),
      prisma.team.count({ where }),
    ]);

    return {
      teams,
      totalCount,
      page,
      limit,
      totalPages: Math.ceil(totalCount / limit) || 1,
    };
  }

  /**
   * Retrieves single team details (Admin or Coordinator).
   */
  static async getTeam(ctx: SessionContext, teamId: string) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN, Role.COORDINATOR]);

    if (!teamId || teamId.trim() === '') {
      throw new ValidationError('teamId is required');
    }

    const team = await prisma.team.findUnique({
      where: { id: teamId },
      include: {
        room: {
          select: {
            id: true,
            name: true,
            isActive: true,
            isArchived: true,
          },
        },
        members: {
          include: {
            user: {
              select: SAFE_USER_SELECT,
            },
          },
        },
        submissions: {
          select: {
            id: true,
            roundId: true,
            currentVersionId: true,
            createdAtUtc: true,
            updatedAtUtc: true,
          },
        },
      },
    });

    if (!team) {
      throw new NotFoundError(`Team ${teamId} not found`);
    }

    if (ctx.user.role === Role.COORDINATOR) {
      await AuthDAL.requireCoordinatorRoom(ctx, team.roomId);
    }

    return team;
  }

  /**
   * Creates a new team in an event room (Admin or room Coordinator).
   */
  static async createTeam(ctx: SessionContext, input: CreateTeamInput) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN, Role.COORDINATOR]);

    const { roomId, teamCode, teamName, institution } = input;

    if (!roomId || !teamCode || !teamName) {
      throw new ValidationError('roomId, teamCode, and teamName are required');
    }

    if (ctx.user.role === Role.COORDINATOR) {
      await AuthDAL.requireCoordinatorRoom(ctx, roomId);
    }

    const room = await prisma.eventRoom.findUnique({
      where: { id: roomId },
    });
    if (!room) {
      throw new NotFoundError('Event room not found');
    }
    if (room.isArchived) {
      throw new ValidationError('Cannot create team in an archived event room');
    }

    // Check code uniqueness
    const existingCode = await prisma.team.findUnique({
      where: { teamCode: teamCode.trim() },
    });
    if (existingCode) {
      throw new ConflictError(`Team code "${teamCode}" is already in use`);
    }

    const ip = ctx.session?.ipAddress || '127.0.0.1';

    return await prisma.$transaction(async (tx) => {
      const team = await tx.team.create({
        data: {
          roomId,
          teamCode: teamCode.trim(),
          teamName: teamName.trim(),
          institution: institution?.trim() || null,
        },
      });

      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'CREATE_TEAM',
          'Team',
          ${team.id},
          NULL,
          ${JSON.stringify({ roomId, teamCode: team.teamCode, teamName: team.teamName })}::JSONB,
          'Team created by administrator',
          ${ip}
        );
      `;

      return team;
    });
  }

  /**
   * Updates team information or archive status (Admin only).
   */
  static async updateTeam(ctx: SessionContext, teamId: string, data: UpdateTeamInput) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN]);

    if (!teamId || teamId.trim() === '') {
      throw new ValidationError('teamId is required');
    }

    const existing = await prisma.team.findUnique({
      where: { id: teamId },
    });
    if (!existing) {
      throw new NotFoundError(`Team ${teamId} not found`);
    }

    const ip = ctx.session?.ipAddress || '127.0.0.1';

    return await prisma.$transaction(async (tx) => {
      const updated = await tx.team.update({
        where: { id: teamId },
        data: {
          teamName: data.teamName !== undefined ? data.teamName.trim() : existing.teamName,
          institution: data.institution !== undefined ? data.institution?.trim() || null : existing.institution,
          isArchived: data.isArchived !== undefined ? data.isArchived : existing.isArchived,
        },
      });

      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'UPDATE_TEAM',
          'Team',
          ${teamId},
          ${JSON.stringify({ teamName: existing.teamName, institution: existing.institution, isArchived: existing.isArchived })}::JSONB,
          ${JSON.stringify({ teamName: updated.teamName, institution: updated.institution, isArchived: updated.isArchived })}::JSONB,
          'Team updated by administrator',
          ${ip}
        );
      `;

      return updated;
    });
  }

  /**
   * Adds a user to a team with role and uniqueness validations (Admin only).
   */
  static async addTeamMember(ctx: SessionContext, input: AddTeamMemberInput) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN]);

    const { teamId, userId, roleInTeam = 'MEMBER' } = input;

    if (!teamId || !userId) {
      throw new ValidationError('teamId and userId are required');
    }

    const [team, user] = await Promise.all([
      prisma.team.findUnique({ where: { id: teamId } }),
      prisma.user.findUnique({ where: { id: userId } }),
    ]);

    if (!team) throw new NotFoundError('Team not found');
    if (team.isArchived) throw new ValidationError('Cannot add members to an archived team');
    if (!user) throw new NotFoundError('User not found');
    if (!user.isActive) throw new ValidationError('Cannot add deactivated user to a team');
    if (user.role !== Role.PARTICIPANT) {
      throw new ValidationError(`User must have PARTICIPANT role to join a team (current role: ${user.role})`);
    }

    // Check if user is already on a team (enforced by @@unique([userId]))
    const existingMembership = await prisma.teamMember.findUnique({
      where: { userId },
      include: { team: true },
    });

    if (existingMembership) {
      throw new ConflictError(
        `User is already a member of team "${existingMembership.team.teamName}" (${existingMembership.team.teamCode})`
      );
    }

    const ip = ctx.session?.ipAddress || '127.0.0.1';

    return await prisma.$transaction(async (tx) => {
      const membership = await tx.teamMember.create({
        data: {
          teamId,
          userId,
          roleInTeam,
        },
        include: {
          user: { select: SAFE_USER_SELECT },
        },
      });

      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'ADD_TEAM_MEMBER',
          'TeamMember',
          ${membership.id},
          NULL,
          ${JSON.stringify({ teamId, userId, roleInTeam })}::JSONB,
          'Added member to team',
          ${ip}
        );
      `;

      return membership;
    });
  }

  /**
   * Removes a member from a team (Admin only).
   */
  static async removeTeamMember(ctx: SessionContext, input: RemoveTeamMemberInput) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN]);

    const { teamId, userId } = input;

    const membership = await prisma.teamMember.findUnique({
      where: { userId_teamId: { userId, teamId } },
    });

    if (!membership) {
      throw new NotFoundError('Team membership not found');
    }

    const ip = ctx.session?.ipAddress || '127.0.0.1';

    return await prisma.$transaction(async (tx) => {
      await tx.teamMember.delete({
        where: { id: membership.id },
      });

      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'REMOVE_TEAM_MEMBER',
          'TeamMember',
          ${membership.id},
          ${JSON.stringify({ teamId, userId, roleInTeam: membership.roleInTeam })}::JSONB,
          NULL,
          'Removed member from team',
          ${ip}
        );
      `;

      return { success: true };
    });
  }

  // =========================================================================
  // OPERATIONAL OVERSIGHT & EVENT OVERVIEW
  // =========================================================================

  /**
   * Authoritative platform-wide operational dashboard query (Admin only).
   * Aggregates real-time health across users, rooms, teams, deliverables, evaluations,
   * publications, upcoming milestones, and actionable operational alerts.
   */
  static async getOperationsDashboard(ctx: SessionContext, eventId?: string) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN]);

    const now = new Date();

    const [
      totalUsers,
      adminsCount,
      coordinatorsCount,
      judgesCount,
      participantsCount,
      totalTeams,
      totalTeamMembers,
      totalRooms,
      activeRooms,
      archivedRooms,
      totalRounds,
      totalSubmissions,
      onTimeSubmissions,
      lateSubmissions,
      pendingUploadAttempts,
      totalEvaluations,
      finalizedEvaluations,
      submittedEvaluations,
      draftEvaluations,
      reopenedEvaluations,
      recusedEvaluations,
      rooms,
      reopenedEvaluationsList,
      upcomingCaseDocs,
      upcomingDeadlines,
    ] = await Promise.all([
      prisma.user.count(),
      prisma.user.count({ where: { role: Role.ADMIN } }),
      prisma.user.count({ where: { role: Role.COORDINATOR } }),
      prisma.user.count({ where: { role: Role.JUDGE } }),
      prisma.user.count({ where: { role: Role.PARTICIPANT } }),
      prisma.team.count(),
      prisma.teamMember.count(),
      prisma.eventRoom.count(),
      prisma.eventRoom.count({ where: { isActive: true } }),
      prisma.eventRoom.count({ where: { isArchived: true } }),
      prisma.round.count(),
      prisma.teamSubmission.count({ where: { currentVersionId: { not: null } } }),
      prisma.submissionVersion.count({ where: { timelinessStatus: 'ACCEPTED' } }),
      prisma.submissionVersion.count({ where: { timelinessStatus: 'LATE' } }),
      prisma.uploadAttempt.count({ where: { status: UploadAttemptStatus.RESERVED, expiresAtUtc: { gt: now } } }),
      prisma.evaluation.count(),
      prisma.evaluation.count({ where: { status: EvaluationStatus.FINALIZED } }),
      prisma.evaluation.count({ where: { status: EvaluationStatus.SUBMITTED } }),
      prisma.evaluation.count({ where: { status: EvaluationStatus.DRAFT } }),
      prisma.evaluation.count({ where: { status: EvaluationStatus.REOPENED } }),
      prisma.judgeTeamAssignment.count({ where: { status: JudgeAssignmentStatus.RECUSED } }),
      prisma.eventRoom.findMany({
        where: eventId ? { eventId } : undefined,
        include: {
          coordinators: {
            include: { user: { select: SAFE_USER_SELECT } },
          },
          rounds: {
            include: {
              judgeAssignments: {
                include: { judge: { select: SAFE_USER_SELECT } },
              },
              resultPublications: {
                orderBy: { revisionNumber: 'desc' },
              },
              submissions: {
                where: { currentVersionId: { not: null } },
              },
            },
            orderBy: { roundNumber: 'asc' },
          },
          teams: {
            select: { id: true, teamCode: true, teamName: true },
          },
          _count: {
            select: { teams: true, coordinators: true },
          },
        },
      }),
      prisma.evaluation.findMany({
        where: {
          OR: [
            { status: EvaluationStatus.REOPENED },
            { reopenedAtUtc: { not: null } },
          ],
        },
        select: {
          id: true,
          status: true,
          reopenedAtUtc: true,
          reopenedReason: true,
          submissionVersion: {
            select: {
              submission: { select: { roundId: true } },
            },
          },
        },
      }),
      prisma.caseDocument.findMany({
        where: {
          scheduledReleaseUtc: { gt: now },
          isRevoked: false,
        },
        include: {
          round: {
            select: { id: true, roundNumber: true, title: true, room: { select: { name: true } } },
          },
        },
        orderBy: { scheduledReleaseUtc: 'asc' },
        take: 5,
      }),
      prisma.round.findMany({
        where: {
          deadlineUtc: { gt: now },
          status: RoundStatus.RELEASED,
        },
        include: {
          room: { select: { id: true, name: true } },
        },
        orderBy: { deadlineUtc: 'asc' },
        take: 5,
      }),
    ]);

    // Build map of reopened evaluations per round to detect publication invalidation without N+1
    const reopenedByRound = new Map<string, typeof reopenedEvaluationsList>();
    for (const re of reopenedEvaluationsList) {
      const rId = re.submissionVersion?.submission?.roundId;
      if (rId) {
        if (!reopenedByRound.has(rId)) reopenedByRound.set(rId, []);
        reopenedByRound.get(rId)!.push(re);
      }
    }

    // Publication counts
    let publishedCount = 0;
    let outdatedCount = 0;
    let verifiedCount = 0;
    let draftCount = 0;
    let noneCount = 0;

    // Calculate missing submissions across released rounds
    let missingSubmissions = 0;
    for (const room of rooms) {
      for (const rnd of room.rounds) {
        if (
          rnd.status === RoundStatus.RELEASED ||
          rnd.status === RoundStatus.SUBMISSIONS_CLOSED ||
          rnd.status === RoundStatus.FINALIZED
        ) {
          const expected = room.teams.length;
          const actual = rnd.submissions.length;
          if (expected > actual) {
            missingSubmissions += expected - actual;
          }
        }
      }
    }

    // Operational alerts
    const alerts: Array<{
      id: string;
      severity: 'error' | 'warning' | 'info';
      title: string;
      message: string;
      roomId?: string;
      roundId?: string;
    }> = [];

    // Map rooms and determine round publication status
    const mappedRooms = rooms.map((r) => {
      // Check room staffing
      if (!r.isArchived && r._count.coordinators < 2) {
        alerts.push({
          id: `room-staffing-${r.id}`,
          severity: 'warning',
          title: `Understaffed Room: ${r.name}`,
          message: `Room has ${r._count.coordinators}/2 designated coordinators. Canonical room activation requires exactly 2 coordinators.`,
          roomId: r.id,
        });
      }

      return {
        id: r.id,
        name: r.name,
        isActive: r.isActive,
        isArchived: r.isArchived,
        coordinatorCount: r._count.coordinators,
        teamCount: r._count.teams,
        coordinators: r.coordinators.map((c) => ({
          userId: c.user.id,
          username: c.user.username,
          fullName: c.user.fullName,
        })),
        rounds: r.rounds.map((rnd) => {
          const latestPublished = rnd.resultPublications.find(
            (p) => p.status === ResultPublicationStatus.PUBLISHED
          );
          const roundReopened = reopenedByRound.get(rnd.id) || [];
          const pubTimestamp = latestPublished?.publishedAtUtc || latestPublished?.createdAtUtc;

          const isOutdated = !!(
            latestPublished &&
            roundReopened.some(
              (e) =>
                e.status === EvaluationStatus.REOPENED ||
                (pubTimestamp && e.reopenedAtUtc && new Date(e.reopenedAtUtc).getTime() > new Date(pubTimestamp).getTime())
            )
          );

          let roundPubStatus = 'NONE';
          if (latestPublished) {
            if (isOutdated) {
              roundPubStatus = 'OUTDATED';
              outdatedCount++;
              alerts.push({
                id: `pub-outdated-${rnd.id}`,
                severity: 'error',
                title: `Invalidated Standings: Round #${rnd.roundNumber}`,
                message: `Published results for "${rnd.title}" in room "${r.name}" were invalidated due to reopened evaluation(s). Revised publication required.`,
                roomId: r.id,
                roundId: rnd.id,
              });
            } else {
              roundPubStatus = 'PUBLISHED';
              publishedCount++;
            }
          } else if (rnd.resultPublications.some((p) => p.status === ResultPublicationStatus.VERIFIED)) {
            roundPubStatus = 'VERIFIED';
            verifiedCount++;
          } else if (rnd.resultPublications.some((p) => p.status === ResultPublicationStatus.DRAFT)) {
            roundPubStatus = 'DRAFT';
            draftCount++;
          } else {
            noneCount++;
          }

          // Check quorum staffing
          if (rnd.status === RoundStatus.RELEASED && rnd.judgeAssignments.length < rnd.requiredJudgeCount) {
            alerts.push({
              id: `quorum-deficit-${rnd.id}`,
              severity: 'error',
              title: `Quorum Deficit: Round #${rnd.roundNumber}`,
              message: `Round "${rnd.title}" has ${rnd.judgeAssignments.length} judges assigned, but requires ${rnd.requiredJudgeCount} to satisfy quorum rules.`,
              roomId: r.id,
              roundId: rnd.id,
            });
          }

          return {
            id: rnd.id,
            roundNumber: rnd.roundNumber,
            title: rnd.title,
            status: rnd.status,
            judgeCount: rnd.judgeAssignments.length,
            requiredJudgeCount: rnd.requiredJudgeCount,
            submissionsCount: rnd.submissions.length,
            latestPublicationStatus: roundPubStatus,
            isOutdated,
          };
        }),
      };
    });

    if (reopenedEvaluations > 0) {
      alerts.push({
        id: 'evals-reopened-pending',
        severity: 'info',
        title: `${reopenedEvaluations} Evaluation(s) Awaiting Resubmission`,
        message: 'Evaluations have been reopened for administrative correction and require assigned judges to resubmit marks.',
      });
    }

    const fullyStaffedRooms = rooms.filter((r) => !r.isArchived && r._count.coordinators === 2).length;
    const understaffedRooms = rooms.filter((r) => !r.isArchived && r._count.coordinators < 2).length;

    return {
      metrics: {
        totalUsers,
        totalTeams,
        totalRooms,
        activeRooms,
        totalRounds,
        totalSubmissions,
        totalEvaluations,
        usersByRole: {
          admin: adminsCount,
          coordinator: coordinatorsCount,
          judge: judgesCount,
          participant: participantsCount,
        },
        deliverables: {
          submitted: totalSubmissions,
          onTime: onTimeSubmissions,
          late: lateSubmissions,
          pendingAttempts: pendingUploadAttempts,
          missing: missingSubmissions,
        },
        evaluationsSummary: {
          total: totalEvaluations,
          finalized: finalizedEvaluations,
          submitted: submittedEvaluations,
          draft: draftEvaluations,
          reopened: reopenedEvaluations,
          recused: recusedEvaluations,
        },
        publications: {
          published: publishedCount,
          outdated: outdatedCount,
          verified: verifiedCount,
          draft: draftCount,
          none: noneCount,
        },
        staffing: {
          fullyStaffedRooms,
          understaffedRooms,
        },
      },
      rooms: mappedRooms,
      upcomingMilestones: {
        caseReleases: upcomingCaseDocs.map((cd) => ({
          id: cd.id,
          title: cd.title,
          scheduledReleaseUtc: cd.scheduledReleaseUtc,
          roundId: cd.round.id,
          roundTitle: cd.round.title,
          roundNumber: cd.round.roundNumber,
          roomName: cd.round.room.name,
        })),
        deadlines: upcomingDeadlines.map((rd) => ({
          id: rd.id,
          title: rd.title,
          roundNumber: rd.roundNumber,
          deadlineUtc: rd.deadlineUtc,
          roomName: rd.room.name,
          roomId: rd.roomId,
        })),
      },
      operationalAlerts: alerts,
      alerts,
      generatedAtUtc: now.toISOString(),
    };
  }

  /**
   * Returns authoritative persisted event oversight state (Admin only).
   * Forwards to getOperationsDashboard for consistency across the console.
   */
  static async getEventOverview(ctx: SessionContext, eventId?: string) {
    return this.getOperationsDashboard(ctx, eventId);
  }

  // =========================================================================
  // AUDIT LOGS & CRYPTOGRAPHIC CHAIN
  // =========================================================================

  /**
   * Retrieves paginated audit logs preserving sequence and metadata (Admin only).
   */
  static async listAuditLogs(ctx: SessionContext, query: ListAuditLogsQuery = {}) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN]);

    const page = Math.max(1, query.page || 1);
    const limit = Math.min(100, Math.max(1, query.limit || 20));
    const skip = (page - 1) * limit;

    const where: any = {};
    if (query.targetEntity) where.targetEntity = query.targetEntity;
    if (query.action) where.action = query.action;
    if (query.actorUsername) {
      where.actorUsername = { contains: query.actorUsername.trim(), mode: 'insensitive' };
    }

    const [logs, totalCount] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        orderBy: { sequenceNumber: 'desc' },
        skip,
        take: limit,
      }),
      prisma.auditLog.count({ where }),
    ]);

    return {
      logs: logs.map((log) => ({
        id: log.id,
        sequenceNumber: Number(log.sequenceNumber),
        tableName: log.targetEntity,
        action: log.action,
        entityId: log.targetId,
        actorUserId: log.userId,
        actorUsername: log.actorUsername,
        actorRole: log.actorRole,
        previousHash: log.previousLogHash,
        entryHash: log.entryHash,
        timestamp: log.createdAtUtc.toISOString(),
        ipAddress: log.ipAddress,
        reason: log.reason,
      })),
      totalCount,
      page,
      limit,
      totalPages: Math.ceil(totalCount / limit) || 1,
    };
  }

  /**
   * Verifies the cryptographic integrity of the audit chain up to the singleton AuditChainHead.
   */
  static async verifyAuditChain(ctx: SessionContext) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN]);

    const head = await prisma.auditChainHead.findUnique({
      where: { id: 1 },
    });

    if (!head) {
      return { isValid: false, reason: 'AuditChainHead singleton row missing' };
    }

    // Query all audit logs along with PostgreSQL-computed SHA-256 payload digest
    const logs = await prisma.$queryRaw<
      Array<{
        id: string;
        sequenceNumber: bigint;
        previousLogHash: string;
        entryHash: string;
        computedEntryHash: string;
      }>
    >`
      SELECT
        id,
        "sequenceNumber",
        "previousLogHash",
        "entryHash",
        encode(digest(
          "previousLogHash" || '|' ||
          "sequenceNumber"::TEXT || '|' ||
          id || '|' ||
          COALESCE("userId", '') || '|' ||
          "actorUsername" || '|' ||
          "actorRole"::TEXT || '|' ||
          action || '|' ||
          "targetEntity" || '|' ||
          "targetId" || '|' ||
          COALESCE("previousValues"::TEXT, '') || '|' ||
          COALESCE("newValues"::TEXT, '') || '|' ||
          COALESCE(reason, '') || '|' ||
          "ipAddress",
          'sha256'
        ), 'hex') AS "computedEntryHash"
      FROM "AuditLog"
      ORDER BY "sequenceNumber" ASC;
    `;

    if (logs.length === 0) {
      return {
        isValid: head.currentHeadHash === '0000000000000000000000000000000000000000000000000000000000000000' && head.sequenceNumber === 0n,
        headSequenceNumber: Number(head.sequenceNumber),
        headHash: head.currentHeadHash,
        totalRecords: 0,
      };
    }

    // Verify cryptographic chaining, payload digests, and monotonic sequence continuity across all records
    for (let i = 0; i < logs.length; i++) {
      const current = logs[i];

      // 1. Verify strict monotonic sequence continuity (starts at 1, increments by 1)
      const expectedSeq = BigInt(i + 1);
      if (current.sequenceNumber !== expectedSeq) {
        return {
          isValid: false,
          reason: `Sequence anomaly at index ${i}: expected seq ${expectedSeq}, found ${current.sequenceNumber}`,
        };
      }

      // 2. Verify previous hash chaining
      if (i === 0) {
        if (current.previousLogHash !== '0000000000000000000000000000000000000000000000000000000000000000') {
          return { isValid: false, reason: `Genesis previous hash mismatch at seq ${current.sequenceNumber}` };
        }
      } else {
        const prev = logs[i - 1];
        if (current.previousLogHash !== prev.entryHash) {
          return { isValid: false, reason: `Chain broken between seq ${prev.sequenceNumber} and ${current.sequenceNumber}` };
        }
      }

      // 3. Verify cryptographic payload digest integrity (detects in-place column tampering)
      if (current.entryHash !== current.computedEntryHash) {
        return {
          isValid: false,
          reason: `Payload content tampering detected at seq ${current.sequenceNumber}: stored hash ${current.entryHash} does not match recomputed payload digest ${current.computedEntryHash}`,
        };
      }
    }

    const latest = logs[logs.length - 1];
    const headMatches = head.currentHeadHash === latest.entryHash && head.sequenceNumber === latest.sequenceNumber;

    return {
      isValid: headMatches,
      headSequenceNumber: Number(head.sequenceNumber),
      headHash: head.currentHeadHash,
      totalRecords: logs.length,
      reason: headMatches ? undefined : 'AuditChainHead does not match latest log entry',
    };
  }

  // =========================================================================
  // ADMINISTRATIVE CSV EXPORTS (Formula Injection Sanitized)
  // =========================================================================

  /**
   * Generates sanitized CSV of audit log history with bounded query limits.
   */
  static async exportAuditLogsCsv(ctx: SessionContext, query: { limit?: number; targetEntity?: string; action?: string } = {}) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN]);

    const limit = Math.min(5000, Math.max(1, query.limit || 1000));
    const where: any = {};
    if (query.targetEntity) where.targetEntity = query.targetEntity;
    if (query.action) where.action = query.action;

    const logs = await prisma.auditLog.findMany({
      where,
      orderBy: { sequenceNumber: 'asc' },
      take: limit,
    });

    const headers = [
      'Sequence Number',
      'Timestamp (UTC)',
      'Actor Username',
      'Actor Role',
      'Action',
      'Target Entity',
      'Target ID',
      'Reason',
      'IP Address',
      'Previous Hash',
      'Entry Hash',
    ];

    const rows: string[] = [headers.map(sanitizeCsvCell).join(',')];

    for (const log of logs) {
      rows.push(
        [
          sanitizeCsvCell(log.sequenceNumber.toString()),
          sanitizeCsvCell(log.createdAtUtc.toISOString()),
          sanitizeCsvCell(log.actorUsername),
          sanitizeCsvCell(log.actorRole),
          sanitizeCsvCell(log.action),
          sanitizeCsvCell(log.targetEntity),
          sanitizeCsvCell(log.targetId),
          sanitizeCsvCell(log.reason || ''),
          sanitizeCsvCell(log.ipAddress),
          sanitizeCsvCell(log.previousLogHash || ''),
          sanitizeCsvCell(log.entryHash),
        ].join(',')
      );
    }

    return rows.join('\r\n');
  }

  /**
   * Generates sanitized CSV of round results / rankings.
   */
  static async exportResultsCsv(ctx: SessionContext, roundId: string) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN, Role.COORDINATOR]);

    if (!roundId || roundId.trim() === '') {
      throw new ValidationError('roundId is required');
    }

    const round = await prisma.round.findUnique({
      where: { id: roundId },
      include: {
        resultPublications: {
          where: { status: 'PUBLISHED' },
          orderBy: { revisionNumber: 'desc' },
          take: 1,
        },
      },
    });

    if (!round) {
      throw new NotFoundError(`Round ${roundId} not found`);
    }

    if (ctx.user.role === Role.COORDINATOR) {
      await AuthDAL.requireCoordinatorRoom(ctx, round.roomId);
    }

    let rankings: any[] = [];

    if (round.resultPublications.length > 0) {
      const snap = round.resultPublications[0].resultsSnapshot as any;
      rankings = snap?.rankings || [];
    } else {
      const snap = await ScoringEngine.calculateRoundSnapshot(roundId);
      rankings = snap.rankings || [];
    }

    const headers = ['Rank', 'Team Code', 'Team Name', 'Evaluations Count', 'Final Score'];
    const rows: string[] = [headers.map(sanitizeCsvCell).join(',')];

    for (const r of rankings) {
      rows.push(
        [
          sanitizeCsvCell(r.rank),
          sanitizeCsvCell(r.teamCode),
          sanitizeCsvCell(r.teamName),
          sanitizeCsvCell(r.evaluationsCount),
          sanitizeCsvCell(r.finalScore),
        ].join(',')
      );
    }

    return rows.join('\r\n');
  }

  /**
   * Generates sanitized CSV of teams and membership.
   */
  static async exportTeamsCsv(ctx: SessionContext, roomId?: string) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN, Role.COORDINATOR]);

    if (roomId && ctx.user.role === Role.COORDINATOR) {
      await AuthDAL.requireCoordinatorRoom(ctx, roomId);
    }

    const teams = await prisma.team.findMany({
      where: roomId ? { roomId } : undefined,
      include: {
        room: { select: { name: true } },
        members: {
          include: {
            user: { select: { fullName: true, username: true } },
          },
        },
      },
      orderBy: { teamCode: 'asc' },
      take: 2000,
    });

    const headers = ['Team Code', 'Team Name', 'Room Name', 'Institution', 'Member Count', 'Member Names'];
    const rows: string[] = [headers.map(sanitizeCsvCell).join(',')];

    for (const t of teams) {
      const memberNames = t.members.map((m) => `${m.user.fullName} (${m.user.username})`).join('; ');
      rows.push(
        [
          sanitizeCsvCell(t.teamCode),
          sanitizeCsvCell(t.teamName),
          sanitizeCsvCell(t.room.name),
          sanitizeCsvCell(t.institution || ''),
          sanitizeCsvCell(t.members.length),
          sanitizeCsvCell(memberNames),
        ].join(',')
      );
    }

    return rows.join('\r\n');
  }

  // =========================================================================
  // JUDGE CREDENTIAL MANAGEMENT & STAFFING (PD-04)
  // =========================================================================

  /**
   * Creates an individual judge account with a unique secure temporary password (Admin only).
   * Password is hashed using cryptographically secure salted scrypt. Zero plaintext is stored in the database.
   * The temporary password is returned once in the response for administrative handoff.
   */
  static async createJudgeAccount(ctx: SessionContext, input: CreateJudgeAccountInput) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN]);

    const username = input.username?.trim().toLowerCase();
    if (!username || username.length < 3) {
      throw new ValidationError('Username must be at least 3 characters');
    }
    const fullName = input.fullName?.trim();
    if (!fullName) {
      throw new ValidationError('Full name is required');
    }

    const existing = await prisma.user.findUnique({
      where: { username },
    });
    if (existing) {
      throw new ConflictError(`User with username "${username}" already exists`);
    }

    const tempPassword = input.initialPassword || crypto.randomBytes(9).toString('base64url');
    const passwordHash = await CredentialService.hashPassword(tempPassword);
    const ip = ctx.session?.ipAddress || '127.0.0.1';

    return await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          username,
          fullName,
          passwordHash,
          role: Role.JUDGE,
          isActive: true,
        },
        select: SAFE_USER_SELECT,
      });

      // Append audit log
      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'CREATE_JUDGE_ACCOUNT',
          'User',
          ${user.id},
          NULL,
          ${JSON.stringify({ username: user.username, role: user.role })}::JSONB,
          'Created individual judge user account',
          ${ip}
        );
      `;

      return {
        ...user,
        temporaryPassword: tempPassword,
      };
    });
  }

  /**
   * Resets a judge's credentials with a temporary password (Admin only).
   * Atomically updates the salted scrypt hash, resets lockouts, and revokes all active sessions.
   */
  static async resetJudgePassword(ctx: SessionContext, input: ResetJudgePasswordInput) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN]);

    const targetUser = await prisma.user.findUnique({
      where: { id: input.userId },
    });
    if (!targetUser) {
      throw new NotFoundError('Judge not found');
    }
    if (targetUser.role !== Role.JUDGE) {
      throw new ValidationError('Target user does not have the JUDGE role');
    }

    const tempPassword = input.newPassword || crypto.randomBytes(9).toString('base64url');
    const passwordHash = await CredentialService.hashPassword(tempPassword);
    const ip = ctx.session?.ipAddress || '127.0.0.1';

    await prisma.$transaction(async (tx) => {
      // 1. Update password and clear lockout counters
      await tx.user.update({
        where: { id: targetUser.id },
        data: {
          passwordHash,
          failedLoginCount: 0,
          lockedUntilUtc: null,
        },
      });

      // 2. Revoke all active sessions for this judge
      await tx.session.deleteMany({
        where: { userId: targetUser.id },
      });
      SessionResolver.invalidateUserSessions(targetUser.id);

      // 3. Append cryptographic audit log
      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'RESET_JUDGE_PASSWORD',
          'User',
          ${targetUser.id},
          ${JSON.stringify({ failedLoginCount: targetUser.failedLoginCount })}::JSONB,
          ${JSON.stringify({ failedLoginCount: 0, sessionsRevoked: true })}::JSONB,
          'Reset judge credentials and revoked all active sessions',
          ${ip}
        );
      `;
    });

    return {
      userId: targetUser.id,
      username: targetUser.username,
      temporaryPassword: tempPassword,
    };
  }

  /**
   * Assigns a judge to a round with optional judge weight and team scoping.
   * Accessible by Admin or Coordinator for the round's room.
   */
  static async assignJudgeToRound(ctx: SessionContext, input: AssignJudgeToRoundInput) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN, Role.COORDINATOR]);

    const { roundId, judgeId, teamIds, weight = 1.0 } = input;

    if (weight <= 0) {
      throw new ValidationError('Judge assignment weight must be positive');
    }

    const round = await prisma.round.findUnique({
      where: { id: roundId },
      select: { id: true, roomId: true, title: true, status: true },
    });
    if (!round) {
      throw new NotFoundError('Round not found');
    }
    await AuthDAL.requireCoordinatorRoom(ctx, round.roomId);

    const judge = await prisma.user.findUnique({
      where: { id: judgeId },
      select: { id: true, username: true, fullName: true, role: true, isActive: true },
    });
    if (!judge) {
      throw new NotFoundError('Judge not found');
    }
    if (judge.role !== Role.JUDGE || !judge.isActive) {
      throw new ValidationError('Assigned user must be an active user with JUDGE role');
    }

    const ip = ctx.session?.ipAddress || '127.0.0.1';

    return await prisma.$transaction(async (tx) => {
      // Find or create JudgeAssignment
      let assignment = await tx.judgeAssignment.findUnique({
        where: { roundId_judgeId: { roundId, judgeId } },
      });

      if (assignment) {
        if (input.weight !== undefined) {
          assignment = await tx.judgeAssignment.update({
            where: { id: assignment.id },
            data: { weight: new Decimal(weight.toFixed(2)) },
          });
        }
      } else {
        assignment = await tx.judgeAssignment.create({
          data: {
            roomId: round.roomId,
            roundId,
            judgeId,
            weight: new Decimal(weight.toFixed(2)),
          },
        });
      }

      // Determine teams to assign
      let targetTeamIds: string[] = [];
      if (Array.isArray(teamIds) && teamIds.length > 0) {
        const teams = await tx.team.findMany({
          where: { id: { in: teamIds }, roomId: round.roomId, isArchived: false },
          select: { id: true },
        });
        if (teams.length !== teamIds.length) {
          throw new ValidationError('One or more specified teams do not belong to this room');
        }
        targetTeamIds = teams.map((t) => t.id);
      } else {
        // Assign to all non-archived teams in room
        const allTeams = await tx.team.findMany({
          where: { roomId: round.roomId, isArchived: false },
          select: { id: true },
        });
        targetTeamIds = allTeams.map((t) => t.id);
      }

      // Upsert JudgeTeamAssignment for each team
      let createdCount = 0;
      for (const tId of targetTeamIds) {
        const existingJta = await tx.judgeTeamAssignment.findUnique({
          where: { judgeAssignmentId_teamId: { judgeAssignmentId: assignment.id, teamId: tId } },
        });
        if (!existingJta) {
          await tx.judgeTeamAssignment.create({
            data: {
              roomId: round.roomId,
              judgeAssignmentId: assignment.id,
              teamId: tId,
              status: JudgeAssignmentStatus.ACTIVE,
            },
          });
          createdCount++;
        } else if (existingJta.status !== JudgeAssignmentStatus.ACTIVE) {
          await tx.judgeTeamAssignment.update({
            where: { id: existingJta.id },
            data: { status: JudgeAssignmentStatus.ACTIVE },
          });
        }
      }

      // Append audit log
      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'ASSIGN_JUDGE_TO_ROUND',
          'JudgeAssignment',
          ${assignment.id},
          NULL,
          ${JSON.stringify({
            roundId,
            judgeId,
            weight,
            assignedTeamsCount: targetTeamIds.length,
          })}::JSONB,
          'Assigned judge to round and teams',
          ${ip}
        );
      `;

      return {
        assignmentId: assignment.id,
        roundId,
        judgeId,
        judgeName: judge.fullName,
        weight: Number(assignment.weight),
        teamsAssignedCount: targetTeamIds.length,
      };
    });
  }

  /**
   * Removes a judge assignment from a round (Admin or Room Coordinator).
   * If the judge has already submitted evaluations, removal is blocked to preserve audit integrity.
   */
  static async removeJudgeAssignment(ctx: SessionContext, assignmentId: string) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN, Role.COORDINATOR]);

    const assignment = await prisma.judgeAssignment.findUnique({
      where: { id: assignmentId },
      include: {
        round: { select: { id: true, roomId: true, title: true } },
        judge: { select: { id: true, fullName: true, username: true } },
      },
    });
    if (!assignment) {
      throw new NotFoundError('Judge assignment not found');
    }
    await AuthDAL.requireCoordinatorRoom(ctx, assignment.round.roomId);

    // Verify whether evaluations exist from this judge for this round
    const evalCount = await prisma.evaluation.count({
      where: {
        judgeId: assignment.judgeId,
        scoringRuleVersion: { roundId: assignment.roundId },
      },
    });
    if (evalCount > 0) {
      throw new ConflictError(
        `Cannot remove judge ${assignment.judge.fullName}: judge has already submitted ${evalCount} evaluation(s) for round "${assignment.round.title}". Use recusal to exclude their scores instead.`
      );
    }

    const ip = ctx.session?.ipAddress || '127.0.0.1';

    return await prisma.$transaction(async (tx) => {
      await tx.judgeTeamAssignment.deleteMany({
        where: { judgeAssignmentId: assignment.id },
      });

      await tx.judgeAssignment.delete({
        where: { id: assignment.id },
      });

      // Append audit log
      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'REMOVE_JUDGE_ASSIGNMENT',
          'JudgeAssignment',
          ${assignment.id},
          ${JSON.stringify({ roundId: assignment.roundId, judgeId: assignment.judgeId })}::JSONB,
          NULL,
          'Removed judge assignment from round',
          ${ip}
        );
      `;

      return {
        removed: true,
        assignmentId: assignment.id,
        judgeName: assignment.judge.fullName,
        roundTitle: assignment.round.title,
      };
    });
  }

  /**
   * Replaces a judge assignment with a new judge.
   * If the existing judge has submitted evaluations, the existing judge is recused and the new judge assigned.
   * If no evaluations were submitted, the old assignment is cleanly replaced.
   */
  static async replaceJudgeAssignment(ctx: SessionContext, input: ReplaceJudgeAssignmentInput) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN, Role.COORDINATOR]);

    const { assignmentId, newJudgeId } = input;

    const oldAssignment = await prisma.judgeAssignment.findUnique({
      where: { id: assignmentId },
      include: {
        round: { select: { id: true, roomId: true, title: true } },
        judge: { select: { id: true, fullName: true, username: true } },
        teamAssignments: true,
      },
    });
    if (!oldAssignment) {
      throw new NotFoundError('Existing judge assignment not found');
    }
    await AuthDAL.requireCoordinatorRoom(ctx, oldAssignment.round.roomId);

    if (oldAssignment.judgeId === newJudgeId) {
      throw new ValidationError('New judge must be different from current judge');
    }

    const newJudge = await prisma.user.findUnique({
      where: { id: newJudgeId },
      select: { id: true, username: true, fullName: true, role: true, isActive: true },
    });
    if (!newJudge) {
      throw new NotFoundError('Replacement judge not found');
    }
    if (newJudge.role !== Role.JUDGE || !newJudge.isActive) {
      throw new ValidationError('Replacement user must be an active user with JUDGE role');
    }

    const ip = ctx.session?.ipAddress || '127.0.0.1';

    return await prisma.$transaction(async (tx) => {
      // 1. Create or get assignment for new judge
      let newAssignment = await tx.judgeAssignment.findUnique({
        where: { roundId_judgeId: { roundId: oldAssignment.roundId, judgeId: newJudgeId } },
      });
      if (!newAssignment) {
        newAssignment = await tx.judgeAssignment.create({
          data: {
            roomId: oldAssignment.roomId,
            roundId: oldAssignment.roundId,
            judgeId: newJudgeId,
            weight: oldAssignment.weight,
          },
        });
      }

      // 2. Transfer team assignments to new judge
      for (const jta of oldAssignment.teamAssignments) {
        const existingNewJta = await tx.judgeTeamAssignment.findUnique({
          where: { judgeAssignmentId_teamId: { judgeAssignmentId: newAssignment.id, teamId: jta.teamId } },
        });
        if (!existingNewJta) {
          await tx.judgeTeamAssignment.create({
            data: {
              roomId: oldAssignment.roomId,
              judgeAssignmentId: newAssignment.id,
              teamId: jta.teamId,
              status: JudgeAssignmentStatus.ACTIVE,
            },
          });
        }
      }

      // 3. Handle old judge: recuse if evaluations exist, or delete if none
      const oldEvalCount = await tx.evaluation.count({
        where: {
          judgeId: oldAssignment.judgeId,
          scoringRuleVersion: { roundId: oldAssignment.roundId },
        },
      });

      if (oldEvalCount > 0) {
        // Mark all team assignments for old judge as RECUSED
        await tx.judgeTeamAssignment.updateMany({
          where: { judgeAssignmentId: oldAssignment.id },
          data: { status: JudgeAssignmentStatus.RECUSED },
        });
      } else {
        await tx.judgeTeamAssignment.deleteMany({
          where: { judgeAssignmentId: oldAssignment.id },
        });
        await tx.judgeAssignment.delete({
          where: { id: oldAssignment.id },
        });
      }

      // Append audit log
      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'REPLACE_JUDGE',
          'JudgeAssignment',
          ${newAssignment.id},
          ${JSON.stringify({ oldJudgeId: oldAssignment.judgeId, hadEvaluations: oldEvalCount > 0 })}::JSONB,
          ${JSON.stringify({ newJudgeId, roundId: oldAssignment.roundId })}::JSONB,
          'Replaced judge assignment in round',
          ${ip}
        );
      `;

      return {
        oldJudgeName: oldAssignment.judge.fullName,
        newJudgeName: newJudge.fullName,
        roundTitle: oldAssignment.round.title,
        newAssignmentId: newAssignment.id,
        recusedOldJudge: oldEvalCount > 0,
      };
    });
  }

  /**
   * Lists active judges (Admin or Coordinator).
   */
  static async listJudges(ctx: SessionContext) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN, Role.COORDINATOR]);

    return await prisma.user.findMany({
      where: {
        role: Role.JUDGE,
        isActive: true,
      },
      select: {
        id: true,
        username: true,
        fullName: true,
        isActive: true,
        createdAtUtc: true,
      },
      orderBy: { fullName: 'asc' },
    });
  }

  /**
   * Lists judge assignments for a round including assigned teams and weights (Admin or Room Coordinator).
   */
  static async listRoundJudgeAssignments(ctx: SessionContext, roundId: string) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN, Role.COORDINATOR]);

    const round = await prisma.round.findUnique({
      where: { id: roundId },
      select: { id: true, roomId: true, title: true, status: true },
    });
    if (!round) {
      throw new NotFoundError('Round not found');
    }
    await AuthDAL.requireCoordinatorRoom(ctx, round.roomId);

    const assignments = await prisma.judgeAssignment.findMany({
      where: { roundId },
      include: {
        judge: {
          select: {
            id: true,
            username: true,
            fullName: true,
            isActive: true,
          },
        },
        teamAssignments: {
          include: {
            team: {
              select: {
                id: true,
                teamCode: true,
                teamName: true,
              },
            },
          },
        },
      },
      orderBy: { assignedAtUtc: 'asc' },
    });

    return assignments.map((a: any) => ({
      id: a.id,
      roundId: a.roundId,
      judgeId: a.judgeId,
      judge: a.judge,
      weight: Number(a.weight),
      assignedAtUtc: a.assignedAtUtc,
      teamAssignments: a.teamAssignments.map((ta: any) => ({
        id: ta.id,
        teamId: ta.teamId,
        team: ta.team,
        status: ta.status,
      })),
    }));
  }

  /**
   * Reopens an already SUBMITTED or FINALIZED evaluation for administrative correction.
   * - Strictly requires Role.ADMIN.
   * - Enforces non-empty, bounded correction reason (5 to 500 characters).
   * - Atomically locks Evaluation row and parent Round row for concurrency safety.
   * - Sets status to REOPENED, updates reopenedAtUtc, reopenedByUserId, and reopenedReason.
   * - Atomically resets any unfinalized VERIFIED publications for the round to DRAFT.
   * - Appends a tamper-evident audit log entry via append_audit_log_entry.
   */
  static async reopenEvaluation(
    ctx: SessionContext,
    input: ReopenEvaluationInput
  ): Promise<ReopenEvaluationResult> {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN]);

    if (!input.evaluationId || typeof input.evaluationId !== 'string' || input.evaluationId.trim() === '') {
      throw new ValidationError('Missing or invalid evaluation identifier');
    }

    if (!input.reason || typeof input.reason !== 'string') {
      throw new ValidationError('Correction reason is required');
    }

    const trimmedReason = input.reason.trim();
    if (trimmedReason.length < 5 || trimmedReason.length > 500) {
      throw new ValidationError(
        'Correction reason must be between 5 and 500 characters'
      );
    }

    return await prisma.$transaction(async (tx) => {
      // 1. Lock Evaluation row for update
      const lockedEvals = await tx.$queryRawUnsafe<Array<{
        id: string;
        status: EvaluationStatus;
        totalScore: any;
        submissionVersionId: string;
        scoringRuleVersionId: string;
      }>>(
        `SELECT id, status, "totalScore", "submissionVersionId", "scoringRuleVersionId" FROM "Evaluation" WHERE id = $1 FOR UPDATE`,
        input.evaluationId
      );

      if (!lockedEvals || lockedEvals.length === 0) {
        throw new NotFoundError('Evaluation not found');
      }

      const lockedEval = lockedEvals[0];

      // 2. Validate current status: only SUBMITTED or FINALIZED evaluations can be reopened
      if (lockedEval.status === EvaluationStatus.REOPENED) {
        throw new ConflictError('Evaluation is already in REOPENED status');
      }

      if (lockedEval.status === EvaluationStatus.DRAFT) {
        throw new ValidationError('Cannot reopen an evaluation in DRAFT status');
      }

      if (
        lockedEval.status !== EvaluationStatus.FINALIZED &&
        lockedEval.status !== EvaluationStatus.SUBMITTED
      ) {
        throw new ValidationError(
          `Cannot reopen evaluation in ${lockedEval.status} status; only SUBMITTED or FINALIZED evaluations can be reopened`
        );
      }

      // 3. Resolve submission, team, and round, and lock parent Round
      const subVersion = await tx.submissionVersion.findUnique({
        where: { id: lockedEval.submissionVersionId },
        select: {
          submission: {
            select: { roundId: true, teamId: true },
          },
        },
      });

      if (!subVersion) {
        throw new NotFoundError('Submission version not found for evaluation');
      }

      const { roundId, teamId } = subVersion.submission;

      // Lock parent Round for concurrency serialization
      await tx.$queryRaw`SELECT id FROM "Round" WHERE id = ${roundId} FOR UPDATE;`;

      // 4. Identify affected publications for this round.
      // Reset any pending VERIFIED publications to DRAFT since underlying score data changed.
      const publications = await tx.resultPublication.findMany({
        where: { roundId },
      });

      for (const pub of publications) {
        if (pub.status === ResultPublicationStatus.VERIFIED) {
          await tx.resultPublication.update({
            where: { id: pub.id },
            data: {
              status: ResultPublicationStatus.DRAFT,
              verifiedByUserId: null,
              verifiedAtUtc: null,
            },
          });
        }
      }

      // 5. Update Evaluation to REOPENED
      const reopenedAtUtc = new Date();
      const updated = await tx.evaluation.update({
        where: { id: input.evaluationId },
        data: {
          status: EvaluationStatus.REOPENED,
          reopenedAtUtc,
          reopenedByUserId: ctx.user.id,
          reopenedReason: trimmedReason,
        },
      });

      // 6. Append tamper-evident audit log entry
      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'REOPEN_EVALUATION',
          'Evaluation',
          ${input.evaluationId},
          ${JSON.stringify({
            status: lockedEval.status,
            totalScore: lockedEval.totalScore ? Number(lockedEval.totalScore) : null,
          })}::JSONB,
          ${JSON.stringify({
            status: EvaluationStatus.REOPENED,
            reopenedReason: trimmedReason,
            reopenedByUserId: ctx.user.id,
            reopenedAtUtc: reopenedAtUtc.toISOString(),
            affectedRoundId: roundId,
            affectedPublicationsCount: publications.length,
          })}::JSONB,
          ${`Administrative evaluation reopening: ${trimmedReason}`},
          ${ctx.session?.ipAddress || '127.0.0.1'}
        );
      `;

      return {
        evaluationId: updated.id,
        roundId,
        teamId,
        previousStatus: lockedEval.status,
        status: updated.status,
        reopenedAtUtc: updated.reopenedAtUtc!,
        reopenedByUserId: ctx.user.id,
        reopenedReason: updated.reopenedReason!,
        affectedPublicationsCount: publications.length,
      };
    });
  }

  /**
   * Lists evaluations with full context (team, judge, criteria scores, round, reopening info).
   * - Accessible to ADMIN (all rounds) or COORDINATOR (assigned rooms only).
   */
  static async listEvaluations(ctx: SessionContext, query: ListEvaluationsQuery = {}) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN, Role.COORDINATOR]);

    if (ctx.user.role === Role.COORDINATOR) {
      if (!query.roundId) {
        throw new ValidationError('Coordinators must specify a roundId to list evaluations');
      }
      const round = await prisma.round.findUnique({
        where: { id: query.roundId },
        select: { roomId: true },
      });
      if (!round) throw new NotFoundError('Round not found');
      await AuthDAL.requireCoordinatorRoom(ctx, round.roomId);
    }

    const whereClause: any = {};
    if (query.status) {
      whereClause.status = query.status;
    }
    if (query.judgeId) {
      whereClause.judgeId = query.judgeId;
    }
    if (query.roundId || query.teamId) {
      whereClause.submissionVersion = {
        submission: {
          ...(query.roundId ? { roundId: query.roundId } : {}),
          ...(query.teamId ? { teamId: query.teamId } : {}),
        },
      };
    }

    const evaluations = await prisma.evaluation.findMany({
      where: whereClause,
      include: {
        judge: {
          select: {
            id: true,
            username: true,
            fullName: true,
          },
        },
        reopenedBy: {
          select: {
            id: true,
            username: true,
            fullName: true,
          },
        },
        submissionVersion: {
          include: {
            submission: {
              include: {
                team: {
                  select: {
                    id: true,
                    teamCode: true,
                    teamName: true,
                  },
                },
                round: {
                  select: {
                    id: true,
                    title: true,
                    roundNumber: true,
                  },
                },
              },
            },
          },
        },
        criterionScores: {
          include: {
            criterion: {
              select: {
                id: true,
                name: true,
                maxMarks: true,
                weight: true,
              },
            },
          },
        },
      },
      orderBy: { updatedAtUtc: 'desc' },
    });

    return evaluations.map((e) => ({
      id: e.id,
      submissionVersionId: e.submissionVersionId,
      roundId: e.submissionVersion.submission.round.id,
      roundTitle: e.submissionVersion.submission.round.title,
      roundNumber: e.submissionVersion.submission.round.roundNumber,
      teamId: e.submissionVersion.submission.team.id,
      teamCode: e.submissionVersion.submission.team.teamCode,
      teamName: e.submissionVersion.submission.team.teamName,
      judgeId: e.judge.id,
      judgeName: e.judge.fullName,
      judgeUsername: e.judge.username,
      status: e.status,
      currentRevision: e.currentRevision,
      totalScore: e.totalScore ? Number(e.totalScore) : null,
      judgeFeedback: e.judgeFeedback,
      finalizedAtUtc: e.finalizedAtUtc,
      reopenedAtUtc: e.reopenedAtUtc,
      reopenedReason: e.reopenedReason,
      reopenedBy: e.reopenedBy
        ? {
            id: e.reopenedBy.id,
            fullName: e.reopenedBy.fullName,
            username: e.reopenedBy.username,
          }
        : null,
      createdAtUtc: e.createdAtUtc,
      updatedAtUtc: e.updatedAtUtc,
      criterionScores: e.criterionScores.map((cs) => ({
        criterionId: cs.criterionId,
        criterionName: cs.criterion.name,
        maxMarks: Number(cs.criterion.maxMarks),
        weight: Number(cs.criterion.weight),
        scoreAwarded: Number(cs.scoreAwarded),
        notes: cs.notes,
      })),
    }));
  }

  // =========================================================================
  // EXPORT ENGINE: EXCEL (.xlsx) & PDF (.pdf)
  // =========================================================================

  /**
   * Helper to retrieve validated round and result snapshot for export
   */
  private static async getExportResultsData(ctx: SessionContext, roundId: string) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN, Role.COORDINATOR]);

    if (!roundId || roundId.trim() === '') {
      throw new ValidationError('roundId is required');
    }

    const round = await prisma.round.findUnique({
      where: { id: roundId },
      include: {
        room: { select: { id: true, name: true } },
        resultPublications: {
          where: { status: ResultPublicationStatus.PUBLISHED },
          orderBy: { revisionNumber: 'desc' },
          take: 1,
          include: {
            verifiedBy: { select: { fullName: true } },
            publishedBy: { select: { fullName: true } },
          },
        },
      },
    });

    if (!round) {
      throw new NotFoundError(`Round ${roundId} not found`);
    }

    if (ctx.user.role === Role.COORDINATOR) {
      await AuthDAL.requireCoordinatorRoom(ctx, round.roomId);
    }

    const pubStatus = await PublicationDAL.getPublicationStatus(roundId);

    let rankings: Array<{
      rank: number;
      teamCode: string;
      teamName: string;
      finalScore: number;
      evaluationsCount: number;
    }> = [];

    const latestPub = round.resultPublications[0];

    if (latestPub && latestPub.resultsSnapshot) {
      const snap = latestPub.resultsSnapshot as any;
      rankings = snap.rankings || [];
    } else {
      const snap = await ScoringEngine.calculateRoundSnapshot(roundId);
      rankings = snap.rankings || [];
    }

    // Fetch active scoring rule for this round
    const activeRule = await prisma.scoringRuleVersion.findFirst({
      where: { roundId, isActive: true },
      include: {
        criteria: {
          orderBy: { orderIndex: 'asc' },
        },
      },
    });

    return {
      round: {
        id: round.id,
        roundNumber: round.roundNumber,
        title: round.title,
        roomName: round.room.name,
      },
      publicationStatus: pubStatus,
      publishedMeta: latestPub
        ? {
            verifiedBy: latestPub.verifiedBy?.fullName || undefined,
            publishedBy: latestPub.publishedBy?.fullName || undefined,
          }
        : null,
      rankings,
      scoringRule: activeRule
        ? {
            rubricName: activeRule.rubricName,
            criterionAggregation: activeRule.criterionAggregation,
            judgeAggregation: activeRule.judgeAggregation,
            tieBreakerPolicy: activeRule.tieBreakerPolicy,
            requiredJudgeCount: activeRule.requiredJudgeCount,
            criteria: activeRule.criteria.map((c) => ({
              name: c.name,
              maxMarks: Number(c.maxMarks),
              weight: Number(c.weight),
              description: c.description,
            })),
          }
        : null,
    };
  }

  /**
   * Generates a genuine .xlsx workbook containing round results, rankings, and metadata.
   */
  static async exportResultsWorkbook(ctx: SessionContext, roundId: string): Promise<Buffer> {
    const data = await this.getExportResultsData(ctx, roundId);
    return ExcelGenerator.generateResultsWorkbook(data);
  }

  /**
   * Generates a genuine .pdf document containing round results and standings.
   */
  static async exportResultsPdf(ctx: SessionContext, roundId: string): Promise<Buffer> {
    const data = await this.getExportResultsData(ctx, roundId);
    return PdfGenerator.generateResultsPdf(data);
  }

  /**
   * Generates a genuine .xlsx workbook of evaluations and marking sheets.
   */
  static async exportEvaluationsWorkbook(ctx: SessionContext, options: ExportEvaluationsOptions): Promise<Buffer> {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN, Role.COORDINATOR]);

    const evaluations = await this.listEvaluations(ctx, { roundId: options.roundId });

    let title = 'Platform Evaluations';
    if (options.roundId) {
      const rd = await prisma.round.findUnique({
        where: { id: options.roundId },
        select: { roundNumber: true, title: true, room: { select: { name: true } } },
      });
      if (rd) title = `Room "${rd.room.name}" - Round #${rd.roundNumber}: ${rd.title}`;
    }

    return ExcelGenerator.generateEvaluationsWorkbook({
      title,
      evaluations: evaluations.map((e) => ({
        id: e.id,
        roundNumber: e.roundNumber,
        roundTitle: e.roundTitle,
        teamCode: e.teamCode,
        teamName: e.teamName,
        judgeUsername: e.judgeUsername,
        judgeName: e.judgeName,
        status: e.status,
        totalScore: e.totalScore,
        judgeFeedback: e.judgeFeedback,
        reopenedReason: e.reopenedReason,
        finalizedAtUtc: e.finalizedAtUtc,
        criterionScores: e.criterionScores,
      })),
      includeCriteria: options.includeCriteria ?? true,
    });
  }

  /**
   * Generates a genuine .pdf document of evaluations and marking sheets.
   */
  static async exportEvaluationsPdf(ctx: SessionContext, options: ExportEvaluationsOptions): Promise<Buffer> {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN, Role.COORDINATOR]);

    const evaluations = await this.listEvaluations(ctx, { roundId: options.roundId });

    let title = 'Platform Evaluations';
    if (options.roundId) {
      const rd = await prisma.round.findUnique({
        where: { id: options.roundId },
        select: { roundNumber: true, title: true, room: { select: { name: true } } },
      });
      if (rd) title = `Room "${rd.room.name}" - Round #${rd.roundNumber}: ${rd.title}`;
    }

    return PdfGenerator.generateEvaluationsPdf({
      title,
      evaluations: evaluations.map((e) => ({
        id: e.id,
        roundNumber: e.roundNumber,
        roundTitle: e.roundTitle,
        teamCode: e.teamCode,
        teamName: e.teamName,
        judgeName: e.judgeName,
        status: e.status,
        totalScore: e.totalScore,
        judgeFeedback: e.judgeFeedback,
        reopenedReason: e.reopenedReason,
        criterionScores: e.criterionScores,
      })),
      includeCriteria: options.includeCriteria ?? false,
    });
  }

  /**
   * Helper to retrieve validated submissions and version history
   */
  private static async getExportSubmissionsData(ctx: SessionContext, options: ExportSubmissionsOptions) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN, Role.COORDINATOR]);

    let title = 'Deliverable Submissions';
    let submissionsList: any[] = [];
    let versionsHistoryList: any[] = [];

    if (options.roundId) {
      const round = await prisma.round.findUnique({
        where: { id: options.roundId },
        include: { room: true },
      });
      if (!round) {
        throw new NotFoundError(`Round ${options.roundId} not found`);
      }
      if (ctx.user.role === Role.COORDINATOR) {
        await AuthDAL.requireCoordinatorRoom(ctx, round.roomId);
      }

      title = `Room "${round.room.name}" - Round #${round.roundNumber}: ${round.title}`;

      // Get all teams in this room to accurately show MISSING deliverables
      const teams = await prisma.team.findMany({
        where: { roomId: round.roomId, isArchived: false },
        include: {
          submissions: {
            where: { roundId: round.id },
            include: { currentVersion: true },
          },
        },
        orderBy: { teamCode: 'asc' },
      });

      submissionsList = teams.map((t) => {
        const sub = t.submissions[0];
        const ver = sub?.currentVersion;
        let status: 'ACCEPTED' | 'LATE' | 'MISSING' = 'MISSING';
        if (ver) {
          status = ver.timelinessStatus === 'LATE' ? 'LATE' : 'ACCEPTED';
        }

        return {
          teamCode: t.teamCode,
          teamName: t.teamName,
          roomName: round.room.name,
          roundNumber: round.roundNumber,
          roundTitle: round.title,
          currentVersionNumber: ver ? ver.versionNumber : null,
          status,
          submittedAtUtc: ver ? ver.submittedAtUtc : null,
          fileName: ver ? ver.fileName : null,
          fileSizeBytes: ver ? ver.fileSizeBytes : null,
          checksumSha256: ver ? ver.checksumSha256 : null,
        };
      });

      if (options.includeHistory) {
        const versions = await prisma.submissionVersion.findMany({
          where: {
            submission: { roundId: options.roundId },
          },
          include: {
            submission: {
              include: { team: true, round: true },
            },
          },
          orderBy: [{ submissionId: 'asc' }, { versionNumber: 'asc' }],
        });

        versionsHistoryList = versions.map((v) => ({
          teamCode: v.submission.team.teamCode,
          teamName: v.submission.team.teamName,
          roundNumber: v.submission.round.roundNumber,
          versionNumber: v.versionNumber,
          status: v.status,
          isLate: v.timelinessStatus === 'LATE',
          fileSizeBytes: v.fileSizeBytes,
          checksumSha256: v.checksumSha256,
          createdAtUtc: v.submittedAtUtc,
        }));
      }
    } else {
      // Global / Room-scoped submissions query
      if (options.roomId && ctx.user.role === Role.COORDINATOR) {
        await AuthDAL.requireCoordinatorRoom(ctx, options.roomId);
      }

      const submissions = await prisma.teamSubmission.findMany({
        where: options.roomId ? { roomId: options.roomId } : undefined,
        include: {
          team: true,
          round: { include: { room: true } },
          currentVersion: true,
        },
        orderBy: [{ roomId: 'asc' }, { roundId: 'asc' }],
        take: 1000,
      });

      submissionsList = submissions.map((s) => ({
        teamCode: s.team.teamCode,
        teamName: s.team.teamName,
        roomName: s.round.room.name,
        roundNumber: s.round.roundNumber,
        roundTitle: s.round.title,
        currentVersionNumber: s.currentVersion ? s.currentVersion.versionNumber : null,
        status: s.currentVersion ? (s.currentVersion.timelinessStatus === 'LATE' ? 'LATE' : 'ACCEPTED') : 'MISSING',
        submittedAtUtc: s.currentVersion ? s.currentVersion.submittedAtUtc : null,
        fileName: s.currentVersion ? s.currentVersion.fileName : null,
        fileSizeBytes: s.currentVersion ? s.currentVersion.fileSizeBytes : null,
        checksumSha256: s.currentVersion ? s.currentVersion.checksumSha256 : null,
      }));
    }

    return { title, submissionsList, versionsHistoryList };
  }

  /**
   * Generates a genuine .xlsx workbook of submissions and deliverable history.
   */
  static async exportSubmissionsWorkbook(ctx: SessionContext, options: ExportSubmissionsOptions): Promise<Buffer> {
    const { title, submissionsList, versionsHistoryList } = await this.getExportSubmissionsData(ctx, options);
    return ExcelGenerator.generateSubmissionsWorkbook({
      title,
      submissions: submissionsList,
      versionsHistory: versionsHistoryList,
    });
  }

  /**
   * Generates a genuine .pdf document of submissions and deliverable history.
   */
  static async exportSubmissionsPdf(ctx: SessionContext, options: ExportSubmissionsOptions): Promise<Buffer> {
    const { title, submissionsList } = await this.getExportSubmissionsData(ctx, options);
    return PdfGenerator.generateSubmissionsPdf({
      title,
      submissions: submissionsList,
    });
  }

  /**
   * Generates a genuine .xlsx workbook of platform operations and health overview.
   */
  static async exportOverviewWorkbook(ctx: SessionContext, options: ExportOverviewOptions = { format: 'xlsx' }): Promise<Buffer> {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN]);

    const dashboard = await this.getOperationsDashboard(ctx, options.eventId);
    return ExcelGenerator.generateOverviewWorkbook({ dashboard });
  }

  /**
   * Generates a genuine .pdf document of platform operations and health overview.
   */
  static async exportOverviewPdf(ctx: SessionContext, options: ExportOverviewOptions = { format: 'pdf' }): Promise<Buffer> {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN]);

    const dashboard = await this.getOperationsDashboard(ctx, options.eventId);
    return PdfGenerator.generateOverviewPdf({ dashboard });
  }

  /**
   * Generates a genuine .xlsx workbook of cryptographic audit logs.
   */
  static async exportAuditLogsWorkbook(
    ctx: SessionContext,
    query: { limit?: number; targetEntity?: string; action?: string } = {}
  ): Promise<Buffer> {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN]);

    const limit = Math.min(5000, Math.max(1, query.limit || 1000));
    const where: any = {};
    if (query.targetEntity) where.targetEntity = query.targetEntity;
    if (query.action) where.action = query.action;

    const logs = await prisma.auditLog.findMany({
      where,
      orderBy: { sequenceNumber: 'asc' },
      take: limit,
    });

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Commercium v2.0';
    workbook.created = new Date();

    const sheet = workbook.addWorksheet('Cryptographic Audit Trail');
    sheet.addRow(['COMMERCIUM v2.0 — CRYPTOGRAPHIC AUDIT LOGS (SHA-256)']);
    sheet.getRow(1).font = { bold: true, size: 14, color: { argb: 'FF0284C7' } };
    sheet.addRow([`Exported: ${new Date().toISOString()} | Total Records: ${logs.length}`]);
    sheet.getRow(2).font = { italic: true, size: 10, color: { argb: 'FF64748B' } };
    sheet.addRow([]);

    const header = sheet.addRow([
      'Sequence #',
      'Timestamp (UTC)',
      'Actor Username',
      'Actor Role',
      'Action',
      'Target Entity',
      'Target ID',
      'Reason',
      'IP Address',
      'Previous Hash',
      'Entry Hash',
    ]);
    sheet.getRow(4).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    sheet.getRow(4).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };

    for (const log of logs) {
      sheet.addRow([
        Number(log.sequenceNumber),
        log.createdAtUtc.toISOString(),
        sanitizeCellValue(log.actorUsername),
        log.actorRole,
        sanitizeCellValue(log.action),
        sanitizeCellValue(log.targetEntity),
        sanitizeCellValue(log.targetId),
        sanitizeCellValue(log.reason || ''),
        sanitizeCellValue(log.ipAddress),
        sanitizeCellValue(log.previousLogHash || ''),
        sanitizeCellValue(log.entryHash),
      ]);
    }

    sheet.columns = [
      { width: 14 },
      { width: 24 },
      { width: 20 },
      { width: 14 },
      { width: 26 },
      { width: 18 },
      { width: 36 },
      { width: 30 },
      { width: 16 },
      { width: 35 },
      { width: 35 },
    ];

    const uint8 = await workbook.xlsx.writeBuffer();
    return Buffer.from(uint8);
  }

  /**
   * Generates a genuine .xlsx workbook of teams and membership.
   */
  static async exportTeamsWorkbook(ctx: SessionContext, roomId?: string): Promise<Buffer> {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN, Role.COORDINATOR]);

    if (roomId && ctx.user.role === Role.COORDINATOR) {
      await AuthDAL.requireCoordinatorRoom(ctx, roomId);
    }

    const teams = await prisma.team.findMany({
      where: roomId ? { roomId } : undefined,
      include: {
        room: { select: { name: true } },
        members: {
          include: {
            user: { select: { fullName: true, username: true } },
          },
        },
      },
      orderBy: { teamCode: 'asc' },
      take: 2000,
    });

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Commercium v2.0';
    workbook.created = new Date();

    const sheet = workbook.addWorksheet('Participating Teams');
    sheet.addRow(['COMMERCIUM v2.0 — REGISTERED TEAMS & ROSTERS']);
    sheet.getRow(1).font = { bold: true, size: 14, color: { argb: 'FF0284C7' } };
    sheet.addRow([`Total Teams: ${teams.length} | Exported: ${new Date().toISOString()}`]);
    sheet.getRow(2).font = { italic: true, size: 10, color: { argb: 'FF64748B' } };
    sheet.addRow([]);

    const header = sheet.addRow([
      'Team Code',
      'Team Name',
      'Room Name',
      'Institution',
      'Member Count',
      'Member Names',
    ]);
    sheet.getRow(4).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    sheet.getRow(4).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };

    for (const t of teams) {
      const memberNames = t.members.map((m) => `${m.user.fullName} (@${m.user.username})`).join('; ');
      sheet.addRow([
        sanitizeCellValue(t.teamCode),
        sanitizeCellValue(t.teamName),
        sanitizeCellValue(t.room.name),
        sanitizeCellValue(t.institution || '-'),
        t.members.length,
        sanitizeCellValue(memberNames || 'None'),
      ]);
    }

    sheet.columns = [
      { width: 16 },
      { width: 30 },
      { width: 22 },
      { width: 24 },
      { width: 14 },
      { width: 50 },
    ];

    const uint8 = await workbook.xlsx.writeBuffer();
    return Buffer.from(uint8);
  }
}
