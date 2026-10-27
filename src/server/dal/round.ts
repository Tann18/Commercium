import { prisma } from '../db/client';
import {
  SessionContext,
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  ValidationError,
} from './types';
import { AuthDAL } from './auth';
import { Role, RoundStatus } from '@prisma/client';
import { UploadReservationDAL } from '../upload/reservation';

export interface CreateRoundInput {
  roomId: string;
  roundNumber: number;
  title: string;
  description?: string;
  scheduledReleaseUtc: Date;
  deadlineUtc: Date;
  gracePeriodSeconds?: number;
  allowLateSubmissions?: boolean;
  maxFileSizeBytes?: bigint | number;
  allowedMimeTypes?: string[];
  monitoringEnabled?: boolean;
  monitoringThreshold?: number;
}

export interface ConfigureRoundInput {
  title?: string;
  description?: string;
  scheduledReleaseUtc?: Date;
  deadlineUtc?: Date;
  gracePeriodSeconds?: number;
  allowLateSubmissions?: boolean;
  maxFileSizeBytes?: bigint | number;
  allowedMimeTypes?: string[];
  status?: RoundStatus;
  monitoringEnabled?: boolean;
  monitoringThreshold?: number;
}

const MIME_TYPE_REGEX = /^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+$/;

export class RoundDAL {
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
   * Validates MIME type format
   */
  private static validateMimeTypes(mimeTypes: string[]) {
    if (!Array.isArray(mimeTypes) || mimeTypes.length === 0) {
      throw new ValidationError('allowedMimeTypes must be a non-empty array of MIME type strings');
    }
    for (const mime of mimeTypes) {
      if (!MIME_TYPE_REGEX.test(mime)) {
        throw new ValidationError(`Invalid MIME type format: "${mime}"`);
      }
    }
  }

  /**
   * Creates a new round in a room (Admin or room coordinator only)
   */
  static async createRound(ctx: SessionContext, input: CreateRoundInput) {
    const { roomId, roundNumber, title, description, scheduledReleaseUtc, deadlineUtc } = input;

    // Authorization: Admin or Coordinator of this room
    await AuthDAL.requireCoordinatorRoom(ctx, roomId);

    // Validate dates
    const releaseTime = new Date(scheduledReleaseUtc);
    const deadlineTime = new Date(deadlineUtc);

    if (isNaN(releaseTime.getTime()) || isNaN(deadlineTime.getTime())) {
      throw new ValidationError('Release time and deadline must be valid dates');
    }

    if (releaseTime.getTime() >= deadlineTime.getTime()) {
      throw new ValidationError(
        `Invalid round chronology: scheduledReleaseUtc (${releaseTime.toISOString()}) must be before deadlineUtc (${deadlineTime.toISOString()})`
      );
    }

    // Validate size bounds
    const maxBytes = input.maxFileSizeBytes !== undefined ? BigInt(input.maxFileSizeBytes) : 52428800n;
    if (maxBytes <= 0n) {
      throw new ValidationError('maxFileSizeBytes must be greater than zero');
    }

    // Validate grace period
    const graceSeconds = input.gracePeriodSeconds !== undefined ? input.gracePeriodSeconds : 60;
    if (graceSeconds < 0) {
      throw new ValidationError('gracePeriodSeconds cannot be negative');
    }

    // Validate allowed MIME types if specified
    const allowedMimeTypes = input.allowedMimeTypes || ['application/pdf'];
    this.validateMimeTypes(allowedMimeTypes);

    if (!title || title.trim().length === 0) {
      throw new ValidationError('Round title cannot be empty');
    }

    if (!roundNumber || roundNumber < 1) {
      throw new ValidationError('roundNumber must be a positive integer');
    }

    // Verify room exists
    const room = await prisma.eventRoom.findUnique({
      where: { id: roomId },
    });
    if (!room) {
      throw new NotFoundError('Room not found');
    }
    if (room.isArchived) {
      throw new ValidationError('Cannot create round in an archived room');
    }

    const ip = ctx.session?.ipAddress || '127.0.0.1';

    return await prisma.$transaction(async (tx) => {
      const created = await tx.round.create({
        data: {
          roomId,
          roundNumber,
          title: title.trim(),
          description: description?.trim() || null,
          scheduledReleaseUtc: releaseTime,
          deadlineUtc: deadlineTime,
          gracePeriodSeconds: graceSeconds,
          allowLateSubmissions: input.allowLateSubmissions ?? false,
          maxFileSizeBytes: maxBytes,
          allowedMimeTypes,
          status: RoundStatus.DRAFT,
          monitoringEnabled: input.monitoringEnabled ?? false,
          monitoringThreshold: input.monitoringThreshold ?? 3,
        },
      });

      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'CREATE_ROUND',
          'Round',
          ${created.id},
          NULL,
          ${JSON.stringify({
            roomId,
            roundNumber,
            title: created.title,
            scheduledReleaseUtc: releaseTime.toISOString(),
            deadlineUtc: deadlineTime.toISOString(),
            maxFileSizeBytes: maxBytes.toString(),
            allowedMimeTypes,
          })}::JSONB,
          'Created round with validated configuration',
          ${ip}
        );
      `;

      return created;
    });
  }

  /**
   * Configures an existing round (Admin or room coordinator only)
   */
  static async configureRound(ctx: SessionContext, roundId: string, input: ConfigureRoundInput) {
    const existing = await prisma.round.findUnique({
      where: { id: roundId },
    });
    if (!existing) {
      throw new NotFoundError('Round not found');
    }

    // Authorization: Admin or Coordinator of round's room
    await AuthDAL.requireCoordinatorRoom(ctx, existing.roomId);

    // Prevent configuration changes if round is finalized or archived
    if (existing.status === RoundStatus.FINALIZED || existing.status === RoundStatus.ARCHIVED) {
      throw new ValidationError(`Cannot modify round configuration in ${existing.status} status`);
    }

    // Resolve dates
    const newReleaseTime = input.scheduledReleaseUtc
      ? new Date(input.scheduledReleaseUtc)
      : existing.scheduledReleaseUtc;
    const newDeadlineTime = input.deadlineUtc ? new Date(input.deadlineUtc) : existing.deadlineUtc;

    if (isNaN(newReleaseTime.getTime()) || isNaN(newDeadlineTime.getTime())) {
      throw new ValidationError('Release time and deadline must be valid dates');
    }

    if (newReleaseTime.getTime() >= newDeadlineTime.getTime()) {
      throw new ValidationError(
        `Invalid round chronology: scheduledReleaseUtc (${newReleaseTime.toISOString()}) must be before deadlineUtc (${newDeadlineTime.toISOString()})`
      );
    }

    // Resolve max bytes
    let newMaxBytes = existing.maxFileSizeBytes;
    if (input.maxFileSizeBytes !== undefined) {
      newMaxBytes = BigInt(input.maxFileSizeBytes);
      if (newMaxBytes <= 0n) {
        throw new ValidationError('maxFileSizeBytes must be greater than zero');
      }
    }

    // Resolve grace period
    let newGrace = existing.gracePeriodSeconds;
    if (input.gracePeriodSeconds !== undefined) {
      newGrace = input.gracePeriodSeconds;
      if (newGrace < 0) {
        throw new ValidationError('gracePeriodSeconds cannot be negative');
      }
    }

    // Resolve MIME types
    let newMimes = existing.allowedMimeTypes;
    if (input.allowedMimeTypes !== undefined) {
      this.validateMimeTypes(input.allowedMimeTypes);
      newMimes = input.allowedMimeTypes;
    }

    let newMonitoringEnabled = existing.monitoringEnabled;
    if (input.monitoringEnabled !== undefined) {
      newMonitoringEnabled = input.monitoringEnabled;
    }

    let newMonitoringThreshold = existing.monitoringThreshold;
    if (input.monitoringThreshold !== undefined) {
      if (typeof input.monitoringThreshold !== 'number' || !Number.isInteger(input.monitoringThreshold) || input.monitoringThreshold < 1 || input.monitoringThreshold > 100) {
        throw new ValidationError('monitoringThreshold must be an integer between 1 and 100');
      }
      newMonitoringThreshold = input.monitoringThreshold;
    }

    const ip = ctx.session?.ipAddress || '127.0.0.1';

    const result = await prisma.$transaction(async (tx) => {
      const updated = await tx.round.update({
        where: { id: roundId },
        data: {
          title: input.title !== undefined ? input.title.trim() : existing.title,
          description: input.description !== undefined ? input.description?.trim() || null : existing.description,
          scheduledReleaseUtc: newReleaseTime,
          deadlineUtc: newDeadlineTime,
          gracePeriodSeconds: newGrace,
          allowLateSubmissions: input.allowLateSubmissions ?? existing.allowLateSubmissions,
          maxFileSizeBytes: newMaxBytes,
          allowedMimeTypes: newMimes,
          status: input.status ?? existing.status,
          monitoringEnabled: newMonitoringEnabled,
          monitoringThreshold: newMonitoringThreshold,
        },
      });

      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'CONFIGURE_ROUND',
          'Round',
          ${roundId},
          ${JSON.stringify({
            title: existing.title,
            scheduledReleaseUtc: existing.scheduledReleaseUtc.toISOString(),
            deadlineUtc: existing.deadlineUtc.toISOString(),
            maxFileSizeBytes: existing.maxFileSizeBytes.toString(),
            allowedMimeTypes: existing.allowedMimeTypes,
            status: existing.status,
          })}::JSONB,
          ${JSON.stringify({
            title: updated.title,
            scheduledReleaseUtc: newReleaseTime.toISOString(),
            deadlineUtc: newDeadlineTime.toISOString(),
            maxFileSizeBytes: newMaxBytes.toString(),
            allowedMimeTypes: newMimes,
            status: updated.status,
          })}::JSONB,
          'Updated round configuration',
          ${ip}
        );
      `;

      return updated;
    });

    UploadReservationDAL.invalidateRound(roundId);
    return result;
  }

  /**
   * Fetches round details with authorization
   */
  static async getRound(ctx: SessionContext, roundId: string) {
    this.validateSession(ctx);
    const round = await prisma.round.findUnique({
      where: { id: roundId },
      include: {
        room: true,
        caseDocuments: {
          where: { isRevoked: false },
          orderBy: { createdAtUtc: 'asc' },
        },
      },
    });

    if (!round) {
      throw new NotFoundError('Round not found');
    }

    if (ctx.user.role === Role.ADMIN) {
      return round;
    }

    if (ctx.user.role === Role.COORDINATOR) {
      await AuthDAL.requireCoordinatorRoom(ctx, round.roomId);
      return round;
    }

    if (ctx.user.role === Role.PARTICIPANT) {
      // Must belong to a team in this room
      const membership = await prisma.teamMember.findFirst({
        where: {
          userId: ctx.user.id,
          team: { roomId: round.roomId },
        },
      });
      if (!membership) {
        throw new AuthorizationError('Participant does not belong to a team in this room');
      }

      // If round is still DRAFT, participants cannot see it
      if (round.status === RoundStatus.DRAFT) {
        throw new AuthorizationError('Round is in DRAFT state and not accessible to participants');
      }

      // Filter unreleased case documents
      const now = new Date();
      round.caseDocuments = round.caseDocuments.filter((c) => c.scheduledReleaseUtc <= now);

      return round;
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
      return round;
    }

    throw new AuthorizationError('Access denied');
  }

  /**
   * Lists rounds for a specific room
   */
  static async listRoundsForRoom(ctx: SessionContext, roomId: string) {
    this.validateSession(ctx);
    if (ctx.user.role === Role.ADMIN) {
      return await prisma.round.findMany({
        where: { roomId },
        orderBy: { roundNumber: 'asc' },
      });
    }

    if (ctx.user.role === Role.COORDINATOR) {
      await AuthDAL.requireCoordinatorRoom(ctx, roomId);
      return await prisma.round.findMany({
        where: { roomId },
        orderBy: { roundNumber: 'asc' },
      });
    }

    if (ctx.user.role === Role.PARTICIPANT) {
      const membership = await prisma.teamMember.findFirst({
        where: {
          userId: ctx.user.id,
          team: { roomId },
        },
      });
      if (!membership) {
        throw new AuthorizationError('Access denied: participant not in this room');
      }

      // Participants only see non-draft rounds
      return await prisma.round.findMany({
        where: {
          roomId,
          status: { not: RoundStatus.DRAFT },
        },
        orderBy: { roundNumber: 'asc' },
      });
    }

    if (ctx.user.role === Role.JUDGE) {
      const assignments = await prisma.judgeAssignment.findMany({
        where: {
          judgeId: ctx.user.id,
          round: { roomId },
        },
      });
      const roundIds = assignments.map((a) => a.roundId);
      return await prisma.round.findMany({
        where: { id: { in: roundIds } },
        orderBy: { roundNumber: 'asc' },
      });
    }

    return [];
  }
}
