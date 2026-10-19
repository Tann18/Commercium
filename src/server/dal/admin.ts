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
import { ScoringEngine } from '../scoring/engine';
import { Role, RoundStatus } from '@prisma/client';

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
   * Returns authoritative persisted event oversight state (Admin only).
   */
  static async getEventOverview(ctx: SessionContext, eventId?: string) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN]);

    const [
      totalUsers,
      totalTeams,
      totalRooms,
      activeRooms,
      totalRounds,
      totalSubmissions,
      totalEvaluations,
      rooms,
    ] = await Promise.all([
      prisma.user.count(),
      prisma.team.count(),
      prisma.eventRoom.count(),
      prisma.eventRoom.count({ where: { isActive: true } }),
      prisma.round.count(),
      prisma.teamSubmission.count({ where: { currentVersionId: { not: null } } }),
      prisma.evaluation.count({ where: { status: 'FINALIZED' } }),
      prisma.eventRoom.findMany({
        where: eventId ? { eventId } : undefined,
        include: {
          coordinators: {
            include: {
              user: { select: SAFE_USER_SELECT },
            },
          },
          rounds: {
            include: {
              judgeAssignments: {
                include: {
                  judge: { select: SAFE_USER_SELECT },
                },
              },
              resultPublications: {
                orderBy: { revisionNumber: 'desc' },
                take: 1,
              },
            },
            orderBy: { roundNumber: 'asc' },
          },
          _count: {
            select: {
              teams: true,
              coordinators: true,
            },
          },
        },
      }),
    ]);

    return {
      metrics: {
        totalUsers,
        totalTeams,
        totalRooms,
        activeRooms,
        totalRounds,
        totalSubmissions,
        totalEvaluations,
      },
      rooms: rooms.map((r) => ({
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
        rounds: r.rounds.map((rnd) => ({
          id: rnd.id,
          roundNumber: rnd.roundNumber,
          title: rnd.title,
          status: rnd.status,
          judgeCount: rnd.judgeAssignments.length,
          latestPublicationStatus: rnd.resultPublications[0]?.status || 'NONE',
        })),
      })),
    };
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

    const logs = await prisma.auditLog.findMany({
      orderBy: { sequenceNumber: 'asc' },
    });

    if (logs.length === 0) {
      return {
        isValid: head.currentHeadHash === '0000000000000000000000000000000000000000000000000000000000000000' && head.sequenceNumber === 0n,
        headSequenceNumber: Number(head.sequenceNumber),
        headHash: head.currentHeadHash,
        totalRecords: 0,
      };
    }

    // Verify cryptographic chaining across all records
    for (let i = 0; i < logs.length; i++) {
      const current = logs[i];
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
    }

    const latest = logs[logs.length - 1];
    const headMatches = head.currentHeadHash === latest.entryHash && head.sequenceNumber === latest.sequenceNumber;

    return {
      isValid: headMatches,
      headSequenceNumber: Number(head.sequenceNumber),
      headHash: head.currentHeadHash,
      totalRecords: logs.length,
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
}
