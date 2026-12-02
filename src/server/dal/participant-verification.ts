import crypto from 'crypto';
import { prisma } from '../db/client';
import { AuthDAL } from './auth';
import { SessionContext, AuthenticationError, AuthorizationError, NotFoundError } from './types';
import { Role, User } from '@prisma/client';
import { RateLimiter } from '../auth/rate-limiter';
import { LoginResult } from '../auth/types';

export class ParticipantVerificationDAL {
  /**
   * Generates or retrieves an active 6-digit one-time desk verification code for a participant.
   */
  static async requestDeskCode(
    userId: string,
    ipAddress: string
  ): Promise<{
    verificationId: string;
    code: string;
    roomId: string;
    roomName: string;
    expiresAtUtc: Date;
  }> {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: {
        teamMemberships: {
          include: {
            team: {
              include: {
                room: true,
              },
            },
          },
        },
      },
    });

    if (!user) {
      throw new AuthenticationError('User not found');
    }

    if (user.role !== Role.PARTICIPANT) {
      throw new AuthorizationError('Desk verification codes are strictly designated for participants');
    }

    const membership = user.teamMemberships[0];
    if (!membership || !membership.team || !membership.team.room) {
      throw new NotFoundError('Participant is not currently assigned to any team or room');
    }

    const room = membership.team.room;

    // Remove old used or expired verification codes for this team in this room
    const now = new Date();
    await prisma.participantLoginVerification.deleteMany({
      where: {
        roomId: room.id,
        user: { teamMemberships: { some: { teamId: membership.teamId } } },
        OR: [{ usedAtUtc: { not: null } }, { expiresAtUtc: { lte: now } }],
      },
    });

    // Check if an existing unused code exists that has not expired
    const existing = await prisma.participantLoginVerification.findFirst({
      where: {
        userId,
        roomId: room.id,
        usedAtUtc: null,
        expiresAtUtc: { gt: now },
      },
      orderBy: { createdAtUtc: 'desc' },
    });

    if (existing) {
      return {
        verificationId: existing.id,
        code: existing.code,
        roomId: room.id,
        roomName: room.name,
        expiresAtUtc: existing.expiresAtUtc,
      };
    }

    // Generate cryptographic 6-digit numeric string
    const code = crypto.randomInt(100000, 1000000).toString();

    // 15-minute expiration window
    const expiresAtUtc = new Date(Date.now() + 15 * 60 * 1000);

    const created = await prisma.participantLoginVerification.create({
      data: {
        userId,
        roomId: room.id,
        code,
        expiresAtUtc,
        ipAddress,
      },
    });

    return {
      verificationId: created.id,
      code: created.code,
      roomId: room.id,
      roomName: room.name,
      expiresAtUtc: created.expiresAtUtc,
    };
  }

  /**
   * Completes desk verification after AuthDAL has verified the login credentials.
   */
  static async verifyCodeAndLogin(
    user: User,
    code: string,
    ipAddress: string,
    userAgent: string,
    replaceExistingSession: boolean = false
  ): Promise<LoginResult> {
    if (user.role !== Role.PARTICIPANT || typeof code !== 'string' || !/^\d{6}$/.test(code.trim())) {
      return { status: 'VERIFICATION_FAILED', message: 'Enter a valid six-digit desk code.' };
    }

    const limit = await RateLimiter.recordFailure(`desk:user:${user.id}`, 5, 900);
    if (limit.serviceUnavailable) return { status: 'SERVICE_UNAVAILABLE' };
    if (!limit.allowed) {
      return { status: 'RATE_LIMITED', message: 'Too many desk-code attempts. Try again later.', lockoutExpiresAt: limit.resetAt };
    }

    const { SessionResolver } = await import('./session-resolver');

    try {
      const result = await prisma.$transaction(async (tx): Promise<LoginResult> => {
        const now = new Date();
        const candidate = await tx.participantLoginVerification.findFirst({
          where: {
            userId: user.id,
            code: code.trim(),
            usedAtUtc: null,
            expiresAtUtc: { gt: now },
            room: { teams: { some: { members: { some: { userId: user.id } } } } },
          },
        });
        if (!candidate) {
          return { status: 'VERIFICATION_FAILED', message: 'Invalid or expired desk code. Request a new code at the desk.' };
        }

        const existingSession = await tx.session.findFirst({
          where: {
            userId: user.id,
            revokedAtUtc: null,
            expiresAtUtc: { gt: now },
          },
          orderBy: { createdAtUtc: 'desc' },
          select: { ipAddress: true, userAgent: true, createdAtUtc: true },
        });

        if (existingSession && !replaceExistingSession) {
          return {
            status: 'ACTIVE_SESSION_EXISTS',
            message: 'You are already logged in on another device. Choose where you want to stay logged in.',
            existingSession: {
              ipAddress: existingSession.ipAddress,
              userAgent: existingSession.userAgent,
              createdAtUtc: existingSession.createdAtUtc.toISOString(),
            },
          };
        }

        const consumed = await tx.participantLoginVerification.updateMany({
          where: {
            id: candidate.id,
            usedAtUtc: null,
            expiresAtUtc: { gt: now },
          },
          data: { usedAtUtc: now },
        });
        if (!consumed.count) {
          return { status: 'VERIFICATION_FAILED', message: 'Invalid or expired desk code. Request a new code at the desk.' };
        }

        if (existingSession && replaceExistingSession) {
          await tx.session.updateMany({
            where: { userId: user.id, revokedAtUtc: null },
            data: { revokedAtUtc: now },
          });
        }

        const active = await tx.user.updateMany({
          where: {
            id: user.id,
            role: Role.PARTICIPANT,
            isActive: true,
            passwordHash: user.passwordHash,
            encryptedMfaKey: user.encryptedMfaKey,
            OR: [{ lockedUntilUtc: null }, { lockedUntilUtc: { lte: now } }],
          },
          data: { failedLoginCount: 0, lockedUntilUtc: null },
        });
        if (!active.count) throw new AuthenticationError('Account changed. Sign in again.');

        const sessionToken = await AuthDAL.createSession(user.id, ipAddress, userAgent, tx);
        return { status: 'AUTHENTICATED', sessionToken, userId: user.id };
      });

      if (result.status === 'AUTHENTICATED' && replaceExistingSession) {
        SessionResolver.invalidateUserSessions(user.id);
      }
      return result;
    } catch (err) {
      if (!(err instanceof AuthenticationError)) throw err;
      return { status: 'VERIFICATION_FAILED', message: err.message };
    }
  }

  /**
   * Coordinator endpoint: List pending and recent verification requests in the coordinator's room.
   */
  static async listDeskVerifications(ctx: SessionContext, roomId?: string) {
    if (ctx.user.role !== Role.COORDINATOR && ctx.user.role !== Role.ADMIN) {
      throw new AuthorizationError('Only coordinators and administrators can view desk verifications');
    }

    let targetRoomId = roomId;

    if (ctx.user.role === Role.COORDINATOR) {
      const assignment = await prisma.coordinatorAssignment.findFirst({
        where: { userId: ctx.user.id },
        include: { room: true },
      });

      if (!assignment) {
        throw new AuthorizationError('Coordinator is not assigned to an active room');
      }

      targetRoomId = assignment.roomId;
    }

    if (!targetRoomId) {
      throw new NotFoundError('Room ID is required to fetch desk verifications');
    }

    // Get verifications from past 24 hours
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const verifications = await prisma.participantLoginVerification.findMany({
      where: {
        roomId: targetRoomId,
        createdAtUtc: { gte: since },
      },
      include: {
        user: {
          select: {
            id: true,
            username: true,
            fullName: true,
            teamMemberships: {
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
        },
      },
      orderBy: { createdAtUtc: 'desc' },
      take: 100,
    });

    const seenTeamKeys = new Set<string>();
    const latestPerTeam = verifications.filter((v) => {
      const teamId = v.user.teamMemberships[0]?.team?.id;
      const key = teamId || v.userId;
      if (seenTeamKeys.has(key)) return false;
      seenTeamKeys.add(key);
      return true;
    });

    return latestPerTeam.map((v) => {
      const team = v.user.teamMemberships[0]?.team;
      const isExpired = !v.usedAtUtc && new Date(v.expiresAtUtc).getTime() < Date.now();
      const status = v.usedAtUtc ? 'CHECKED_IN' : isExpired ? 'EXPIRED' : 'PENDING';

      return {
        id: v.id,
        userId: v.userId,
        fullName: v.user.fullName,
        username: v.user.username,
        teamCode: team?.teamCode || 'N/A',
        teamName: team?.teamName || 'N/A',
        code: v.code,
        status,
        createdAtUtc: v.createdAtUtc.toISOString(),
        expiresAtUtc: v.expiresAtUtc.toISOString(),
        usedAtUtc: v.usedAtUtc ? v.usedAtUtc.toISOString() : null,
        ipAddress: v.ipAddress,
      };
    });
  }

  /**
   * Checks whether a participant's assigned EventRoom currently requires 6-digit desk verification.
   * Unassigned participants return false so they retain access to the waiting page.
   */
  static async isRoomLoginLockedForUser(userId: string): Promise<boolean> {
    const membership = await prisma.teamMember.findFirst({
      where: { userId },
      include: {
        team: {
          include: {
            room: {
              select: { isLoginLocked: true },
            },
          },
        },
      },
    });

    if (!membership?.team?.room) {
      return false;
    }

    return membership.team.room.isLoginLocked;
  }

  private static async resolveAuthorizedRoomId(ctx: SessionContext, roomId?: string): Promise<string> {
    if (ctx.user.role !== Role.COORDINATOR && ctx.user.role !== Role.ADMIN) {
      throw new AuthorizationError('Only coordinators and administrators can manage room check-in lock');
    }

    if (ctx.user.role === Role.COORDINATOR) {
      const assignment = await prisma.coordinatorAssignment.findFirst({
        where: { userId: ctx.user.id },
        select: { roomId: true },
      });

      if (!assignment) {
        throw new AuthorizationError('Coordinator is not assigned to an active room');
      }
      return assignment.roomId;
    }

    if (!roomId) {
      const fallbackRoom = await prisma.eventRoom.findFirst({
        orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
        select: { id: true },
      });
      if (!fallbackRoom) {
        throw new NotFoundError('No room found');
      }
      return fallbackRoom.id;
    }
    return roomId;
  }

  static async getRoomLoginLockStatus(ctx: SessionContext, roomId?: string) {
    const targetRoomId = await this.resolveAuthorizedRoomId(ctx, roomId);
    const room = await prisma.eventRoom.findUnique({
      where: { id: targetRoomId },
      select: { id: true, name: true, isLoginLocked: true },
    });
    if (!room) {
      throw new NotFoundError('Room not found');
    }
    return {
      roomId: room.id,
      roomName: room.name,
      isLoginLocked: room.isLoginLocked,
    };
  }

  static async setRoomLoginLock(
    ctx: SessionContext,
    isLoginLocked: boolean,
    roomId?: string
  ) {
    const targetRoomId = await this.resolveAuthorizedRoomId(ctx, roomId);
    const updated = await prisma.eventRoom.update({
      where: { id: targetRoomId },
      data: { isLoginLocked },
      select: { id: true, name: true, isLoginLocked: true },
    });
    return {
      roomId: updated.id,
      roomName: updated.name,
      isLoginLocked: updated.isLoginLocked,
    };
  }

  static async deleteDeskVerification(ctx: SessionContext, verificationId: string) {
    if (ctx.user.role !== Role.COORDINATOR && ctx.user.role !== Role.ADMIN) {
      throw new AuthorizationError('Only coordinators and administrators can delete desk verifications');
    }

    const verification = await prisma.participantLoginVerification.findUnique({
      where: { id: verificationId },
    });

    if (!verification) {
      throw new NotFoundError('Verification request not found');
    }

    if (ctx.user.role === Role.COORDINATOR) {
      const assignment = await prisma.coordinatorAssignment.findUnique({
        where: {
          roomId_userId: {
            roomId: verification.roomId,
            userId: ctx.user.id,
          },
        },
      });

      if (!assignment) {
        throw new AuthorizationError("Coordinator is not assigned to this participant's room");
      }
    }

    await prisma.participantLoginVerification.delete({
      where: { id: verificationId },
    });

    return {
      success: true,
      verificationId,
    };
  }
}
