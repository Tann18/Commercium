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
import { Role } from '@prisma/client';

export interface CreateRoomInput {
  eventId: string;
  name: string;
}

export interface AssignCoordinatorInput {
  roomId: string;
  userId: string;
}

export interface RemoveCoordinatorInput {
  roomId: string;
  userId: string;
}

export class RoomDAL {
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
   * Creates a new event room in inactive state (Admin only)
   */
  static async createRoom(ctx: SessionContext, input: CreateRoomInput) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN]);

    const { eventId, name } = input;
    if (!name || name.trim().length === 0) {
      throw new ValidationError('Room name cannot be empty');
    }

    const event = await prisma.event.findUnique({
      where: { id: eventId },
    });
    if (!event) {
      throw new NotFoundError('Event not found');
    }
    if (event.isArchived) {
      throw new ValidationError('Cannot create room in an archived event');
    }

    const ip = ctx.session?.ipAddress || '127.0.0.1';

    return await prisma.$transaction(async (tx) => {
      const room = await tx.eventRoom.create({
        data: {
          eventId,
          name: name.trim(),
          isActive: false,
        },
      });

      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'CREATE_ROOM',
          'EventRoom',
          ${room.id},
          NULL,
          ${JSON.stringify({ eventId: room.eventId, name: room.name, isActive: false })}::JSONB,
          'Created operational room',
          ${ip}
        );
      `;

      return room;
    });
  }

  /**
   * Assigns a coordinator to a room with concurrency row-locking (Admin only)
   */
  static async assignCoordinator(ctx: SessionContext, input: AssignCoordinatorInput) {
    AuthDAL.requireRole(ctx, [Role.ADMIN]);

    const { roomId, userId } = input;

    // Verify user is an active coordinator
    const user = await prisma.user.findUnique({
      where: { id: userId },
    });
    if (!user) {
      throw new NotFoundError('User not found');
    }
    if (user.role !== Role.COORDINATOR || !user.isActive) {
      throw new ValidationError('User is not eligible for coordinator assignment (role != COORDINATOR or inactive)');
    }

    const ip = ctx.session?.ipAddress || '127.0.0.1';

    return await prisma.$transaction(async (tx) => {
      // Row-lock room to serialize concurrent assignment and activation operations
      const lockedRooms = await tx.$queryRaw<Array<{ id: string; isActive: boolean; isArchived: boolean }>>`
        SELECT id, "isActive", "isArchived" FROM "EventRoom" WHERE id = ${roomId} FOR UPDATE;
      `;
      if (!lockedRooms || lockedRooms.length === 0) {
        throw new NotFoundError('Room not found');
      }
      const room = lockedRooms[0];
      if (room.isArchived) {
        throw new ValidationError('Cannot assign coordinator to an archived room');
      }

      // Check duplicate assignment
      const existing = await tx.coordinatorAssignment.findUnique({
        where: { roomId_userId: { roomId, userId } },
      });
      if (existing) {
        throw new ConflictError('User is already assigned as a coordinator to this room');
      }

      // Check current count (must be < 2)
      const currentCount = await tx.coordinatorAssignment.count({
        where: { roomId },
      });
      if (currentCount >= 2) {
        throw new ValidationError(`Room already has the maximum permitted 2 coordinators`);
      }

      const assignment = await tx.coordinatorAssignment.create({
        data: {
          roomId,
          userId,
        },
      });

      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'ASSIGN_COORDINATOR',
          'CoordinatorAssignment',
          ${assignment.id},
          NULL,
          ${JSON.stringify({ roomId, userId })}::JSONB,
          'Assigned coordinator to room',
          ${ip}
        );
      `;

      return assignment;
    });
  }

  /**
   * Removes a coordinator from a room; active rooms must be deactivated first (Admin only)
   */
  static async removeCoordinator(ctx: SessionContext, input: RemoveCoordinatorInput) {
    AuthDAL.requireRole(ctx, [Role.ADMIN]);

    const { roomId, userId } = input;
    const ip = ctx.session?.ipAddress || '127.0.0.1';

    return await prisma.$transaction(async (tx) => {
      // Row-lock room to serialize
      const lockedRooms = await tx.$queryRaw<Array<{ id: string; isActive: boolean }>>`
        SELECT id, "isActive" FROM "EventRoom" WHERE id = ${roomId} FOR UPDATE;
      `;
      if (!lockedRooms || lockedRooms.length === 0) {
        throw new NotFoundError('Room not found');
      }
      const room = lockedRooms[0];

      if (room.isActive) {
        throw new ValidationError('Cannot remove coordinator from an active room. Deactivate room first.');
      }

      const assignment = await tx.coordinatorAssignment.findUnique({
        where: { roomId_userId: { roomId, userId } },
      });
      if (!assignment) {
        throw new NotFoundError('Coordinator assignment not found');
      }

      await tx.coordinatorAssignment.delete({
        where: { id: assignment.id },
      });

      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'REMOVE_COORDINATOR',
          'CoordinatorAssignment',
          ${assignment.id},
          ${JSON.stringify({ roomId, userId })}::JSONB,
          NULL,
          'Removed coordinator from room',
          ${ip}
        );
      `;

      return { success: true };
    });
  }

  /**
   * Activates an operational room; requires exactly 2 designated coordinators (Admin only)
   */
  static async activateRoom(ctx: SessionContext, roomId: string) {
    AuthDAL.requireRole(ctx, [Role.ADMIN]);
    const ip = ctx.session?.ipAddress || '127.0.0.1';

    return await prisma.$transaction(async (tx) => {
      // Row-lock room to prevent concurrent coordinator additions/removals
      const lockedRooms = await tx.$queryRaw<Array<{ id: string; isActive: boolean; isArchived: boolean }>>`
        SELECT id, "isActive", "isArchived" FROM "EventRoom" WHERE id = ${roomId} FOR UPDATE;
      `;
      if (!lockedRooms || lockedRooms.length === 0) {
        throw new NotFoundError('Room not found');
      }
      const room = lockedRooms[0];

      if (room.isArchived) {
        throw new ValidationError('Cannot activate an archived room');
      }

      if (room.isActive) {
        return room; // Idempotent activation
      }

      const count = await tx.coordinatorAssignment.count({
        where: { roomId },
      });

      if (count !== 2) {
        throw new ValidationError(
          `Room cannot be activated: requires exactly 2 designated coordinators (found ${count})`
        );
      }

      const updated = await tx.eventRoom.update({
        where: { id: roomId },
        data: { isActive: true },
      });

      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'ACTIVATE_ROOM',
          'EventRoom',
          ${roomId},
          ${JSON.stringify({ isActive: false })}::JSONB,
          ${JSON.stringify({ isActive: true })}::JSONB,
          'Activated operational room with verified 2 coordinators',
          ${ip}
        );
      `;

      return updated;
    });
  }

  /**
   * Deactivates an operational room (Admin only)
   */
  static async deactivateRoom(ctx: SessionContext, roomId: string) {
    AuthDAL.requireRole(ctx, [Role.ADMIN]);
    const ip = ctx.session?.ipAddress || '127.0.0.1';

    return await prisma.$transaction(async (tx) => {
      const lockedRooms = await tx.$queryRaw<Array<{ id: string; isActive: boolean }>>`
        SELECT id, "isActive" FROM "EventRoom" WHERE id = ${roomId} FOR UPDATE;
      `;
      if (!lockedRooms || lockedRooms.length === 0) {
        throw new NotFoundError('Room not found');
      }
      const room = lockedRooms[0];

      if (!room.isActive) {
        return room; // Idempotent
      }

      const updated = await tx.eventRoom.update({
        where: { id: roomId },
        data: { isActive: false },
      });

      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'DEACTIVATE_ROOM',
          'EventRoom',
          ${roomId},
          ${JSON.stringify({ isActive: true })}::JSONB,
          ${JSON.stringify({ isActive: false })}::JSONB,
          'Deactivated operational room',
          ${ip}
        );
      `;

      return updated;
    });
  }

  /**
   * Fetches room details with role & room boundary authorization
   */
  static async getRoom(ctx: SessionContext, roomId: string) {
    this.validateSession(ctx);
    const room = await prisma.eventRoom.findUnique({
      where: { id: roomId },
      include: {
        coordinators: {
          include: {
            user: {
              select: {
                id: true,
                username: true,
                fullName: true,
                role: true,
                isActive: true,
              },
            },
          },
        },
        rounds: {
          orderBy: { roundNumber: 'asc' },
        },
      },
    });

    if (!room) {
      throw new NotFoundError('Room not found');
    }

    // Role-level and room-scope authorization
    if (ctx.user.role === Role.ADMIN) {
      return room;
    }

    if (ctx.user.role === Role.COORDINATOR) {
      await AuthDAL.requireCoordinatorRoom(ctx, roomId);
      return room;
    }

    if (ctx.user.role === Role.PARTICIPANT) {
      const membership = await prisma.teamMember.findFirst({
        where: {
          userId: ctx.user.id,
          team: { roomId },
        },
      });
      if (!membership) {
        throw new AuthorizationError('Participant does not belong to a team in this room');
      }
      return room;
    }

    if (ctx.user.role === Role.JUDGE) {
      const judgeAssignment = await prisma.judgeAssignment.findFirst({
        where: {
          judgeId: ctx.user.id,
          round: { roomId },
        },
      });
      if (!judgeAssignment) {
        throw new AuthorizationError('Judge is not assigned to this room');
      }
      return room;
    }

    throw new AuthorizationError('Access denied: insufficient room permissions');
  }

  /**
   * Lists rooms authorized for caller
   */
  static async listRooms(ctx: SessionContext, eventId?: string) {
    this.validateSession(ctx);
    if (ctx.user.role === Role.ADMIN) {
      return await prisma.eventRoom.findMany({
        where: eventId ? { eventId } : undefined,
        include: {
          coordinators: {
            include: {
              user: {
                select: { id: true, username: true, fullName: true },
              },
            },
          },
        },
        orderBy: { name: 'asc' },
      });
    }

    if (ctx.user.role === Role.COORDINATOR) {
      return await prisma.eventRoom.findMany({
        where: {
          ...(eventId ? { eventId } : {}),
          coordinators: {
            some: { userId: ctx.user.id },
          },
        },
        include: {
          coordinators: {
            include: {
              user: {
                select: { id: true, username: true, fullName: true },
              },
            },
          },
        },
        orderBy: { name: 'asc' },
      });
    }

    if (ctx.user.role === Role.PARTICIPANT) {
      const memberships = await prisma.teamMember.findMany({
        where: { userId: ctx.user.id },
        include: { team: true },
      });
      const roomIds = memberships.map((m) => m.team.roomId);
      return await prisma.eventRoom.findMany({
        where: {
          id: { in: roomIds },
          ...(eventId ? { eventId } : {}),
        },
        orderBy: { name: 'asc' },
      });
    }

    if (ctx.user.role === Role.JUDGE) {
      const judgeAssignments = await prisma.judgeAssignment.findMany({
        where: { judgeId: ctx.user.id },
        include: { round: true },
      });
      const roomIds = Array.from(new Set(judgeAssignments.map((ja) => ja.round.roomId)));
      return await prisma.eventRoom.findMany({
        where: {
          id: { in: roomIds },
          ...(eventId ? { eventId } : {}),
        },
        orderBy: { name: 'asc' },
      });
    }

    return [];
  }
}
