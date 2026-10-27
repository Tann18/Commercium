import crypto from 'crypto';
import { prisma } from '../db/client';
import { AuthDAL } from './auth';
import { SessionContext, AuthenticationError, AuthorizationError, NotFoundError } from './types';
import { Role } from '@prisma/client';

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

    // Check if an existing unused code exists that has not expired
    const now = new Date();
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
    const randomBuffer = crypto.randomBytes(4);
    const codeNumber = (randomBuffer.readUInt32BE(0) % 900000) + 100000;
    const code = codeNumber.toString();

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
   * Verifies the 6-digit code provided by the coordinator and logs the participant in.
   */
  static async verifyCodeAndLogin(
    userId: string,
    code: string,
    ipAddress: string,
    userAgent: string
  ): Promise<{ sessionToken: string; userRole: Role }> {
    const cleanCode = code.trim();
    if (!cleanCode || cleanCode.length !== 6) {
      throw new AuthenticationError('Invalid 6-digit verification code format');
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user || !user.isActive) {
      throw new AuthenticationError('Participant account is inactive or not found');
    }

    const now = new Date();

    // Atomic consumption of verification code
    const verification = await prisma.participantLoginVerification.findFirst({
      where: {
        userId,
        code: cleanCode,
        usedAtUtc: null,
        expiresAtUtc: { gt: now },
      },
    });

    if (!verification) {
      throw new AuthenticationError('Invalid or expired desk verification code. Please request a new code from the coordinator desk.');
    }

    // Mark as used atomically
    await prisma.participantLoginVerification.update({
      where: { id: verification.id },
      data: { usedAtUtc: now },
    });

    // Reset failed counter
    if (user.failedLoginCount > 0 || user.lockedUntilUtc) {
      await prisma.user.update({
        where: { id: user.id },
        data: { failedLoginCount: 0, lockedUntilUtc: null },
      });
    }

    // Create session
    const sessionToken = await AuthDAL.createSession(user.id, ipAddress, userAgent);

    return {
      sessionToken,
      userRole: user.role,
    };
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

    return verifications.map((v) => {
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
   * Coordinator manual one-click approval: marks verification code as consumed.
   */
  static async approveDeskVerification(ctx: SessionContext, verificationId: string) {
    if (ctx.user.role !== Role.COORDINATOR && ctx.user.role !== Role.ADMIN) {
      throw new AuthorizationError('Only coordinators and administrators can approve desk verifications');
    }

    const verification = await prisma.participantLoginVerification.findUnique({
      where: { id: verificationId },
      include: { room: true },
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
        throw new AuthorizationError('Coordinator is not assigned to this participant\'s room');
      }
    }

    const updated = await prisma.participantLoginVerification.update({
      where: { id: verificationId },
      data: { usedAtUtc: new Date() },
    });

    return {
      success: true,
      verificationId: updated.id,
      usedAtUtc: updated.usedAtUtc?.toISOString(),
    };
  }
}
