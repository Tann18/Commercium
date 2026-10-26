import { prisma } from '../db/client';
import {
  SessionContext,
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  ValidationError,
  ConflictError,
} from './types';
import { AuthDAL } from './auth';
import { ParticipantDAL } from './participant';
import { AnnouncementStatus, Role } from '@prisma/client';

export interface CreateAnnouncementInput {
  title: string;
  body: string;
  roomId?: string | null;
  roundId?: string | null;
  scheduledForUtc?: Date | string | null;
}

export interface UpdateAnnouncementInput {
  title?: string;
  body?: string;
  roomId?: string | null;
  roundId?: string | null;
  scheduledForUtc?: Date | string | null;
}

export interface ListAnnouncementsFilter {
  roomId?: string | null;
  roundId?: string | null;
  status?: AnnouncementStatus;
  includeArchived?: boolean;
}

export interface ParticipantAnnouncementItem {
  id: string;
  title: string;
  body: string;
  status: AnnouncementStatus;
  scopeType: 'GLOBAL' | 'ROOM' | 'ROUND';
  roomId: string | null;
  roomName: string | null;
  roundId: string | null;
  roundNumber: number | null;
  roundTitle: string | null;
  publishedAtUtc: Date | null;
  scheduledForUtc: Date | null;
  authorName: string;
}

export class AnnouncementDAL {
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
   * Validates title and body length bounds.
   */
  private static validateContent(title?: string, body?: string): { cleanTitle?: string; cleanBody?: string } {
    const res: { cleanTitle?: string; cleanBody?: string } = {};

    if (title !== undefined) {
      const clean = title.trim();
      if (clean.length < 3 || clean.length > 200) {
        throw new ValidationError('Announcement title must be between 3 and 200 characters');
      }
      res.cleanTitle = clean;
    }

    if (body !== undefined) {
      const clean = body.trim();
      if (clean.length < 10 || clean.length > 10000) {
        throw new ValidationError('Announcement body must be between 10 and 10,000 characters');
      }
      res.cleanBody = clean;
    }

    return res;
  }

  /**
   * Validates room and round scope relationship.
   */
  private static async validateScope(roomId?: string | null, roundId?: string | null) {
    if (roundId && !roomId) {
      throw new ValidationError('A round-scoped announcement must specify its parent event room');
    }

    if (roomId) {
      const room = await prisma.eventRoom.findUnique({
        where: { id: roomId },
        include: { event: true },
      });
      if (!room) {
        throw new NotFoundError('Event room not found');
      }
      if (room.isArchived || room.event?.isArchived) {
        throw new ValidationError('Cannot target an archived room or event for announcements');
      }

      if (roundId) {
        const round = await prisma.round.findUnique({
          where: { id: roundId },
        });
        if (!round) {
          throw new NotFoundError('Target round not found');
        }
        if (round.roomId !== roomId) {
          throw new ValidationError('Target round does not belong to the specified event room');
        }
      }
    }
  }

  /**
   * Creates an announcement draft.
   * - Admin can create global or room/round-scoped announcements.
   * - Coordinator can only create room-scoped announcements for their assigned rooms.
   */
  static async createDraft(ctx: SessionContext, input: CreateAnnouncementInput) {
    this.validateSession(ctx);

    if (ctx.user.role !== Role.ADMIN && ctx.user.role !== Role.COORDINATOR) {
      throw new AuthorizationError('Only Administrators and Coordinators may create announcements');
    }

    if (ctx.user.role === Role.COORDINATOR) {
      if (!input.roomId) {
        throw new ValidationError('Coordinators must specify a target event room for announcements');
      }
      await AuthDAL.requireCoordinatorRoom(ctx, input.roomId);
    }

    const { cleanTitle, cleanBody } = this.validateContent(input.title, input.body);
    await this.validateScope(input.roomId, input.roundId);

    const scheduledDate = input.scheduledForUtc ? new Date(input.scheduledForUtc) : null;
    if (scheduledDate && isNaN(scheduledDate.getTime())) {
      throw new ValidationError('Invalid scheduled release timestamp');
    }

    const ip = ctx.session?.ipAddress || '127.0.0.1';

    return await prisma.$transaction(async (tx) => {
      const announcement = await tx.announcement.create({
        data: {
          title: cleanTitle!,
          body: cleanBody!,
          status: AnnouncementStatus.DRAFT,
          authorUserId: ctx.user.id,
          roomId: input.roomId || null,
          roundId: input.roundId || null,
          scheduledForUtc: scheduledDate,
        },
        include: {
          author: { select: { id: true, username: true, fullName: true, role: true } },
          room: { select: { id: true, name: true } },
          round: { select: { id: true, roundNumber: true, title: true } },
        },
      });

      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'CREATE_ANNOUNCEMENT_DRAFT',
          'Announcement',
          ${announcement.id},
          NULL,
          ${JSON.stringify({
            title: announcement.title,
            roomId: announcement.roomId,
            roundId: announcement.roundId,
            scheduledForUtc: scheduledDate?.toISOString() || null,
            status: AnnouncementStatus.DRAFT,
          })}::JSONB,
          'Created official announcement draft',
          ${ip}
        );
      `;

      return announcement;
    });
  }

  /**
   * Updates an existing draft announcement.
   * - Only DRAFT announcements may be edited.
   */
  static async updateDraft(ctx: SessionContext, announcementId: string, input: UpdateAnnouncementInput) {
    this.validateSession(ctx);

    const existing = await prisma.announcement.findUnique({
      where: { id: announcementId },
    });
    if (!existing) {
      throw new NotFoundError('Announcement not found');
    }

    if (existing.status !== AnnouncementStatus.DRAFT) {
      throw new ConflictError(
        'Only draft announcements can be edited. To update published information, issue a new communication or archive the existing announcement.'
      );
    }

    if (ctx.user.role !== Role.ADMIN) {
      if (ctx.user.role !== Role.COORDINATOR) {
        throw new AuthorizationError('Only Administrators and Coordinators may update announcements');
      }
      if (!existing.roomId) {
        throw new AuthorizationError('Coordinators cannot manage platform-wide announcements');
      }
      await AuthDAL.requireCoordinatorRoom(ctx, existing.roomId);

      if (input.roomId !== undefined && input.roomId !== existing.roomId) {
        if (!input.roomId) {
          throw new ValidationError('Coordinators cannot convert room announcements to global announcements');
        }
        await AuthDAL.requireCoordinatorRoom(ctx, input.roomId);
      }
    }

    const { cleanTitle, cleanBody } = this.validateContent(input.title, input.body);

    const targetRoomId = input.roomId !== undefined ? input.roomId : existing.roomId;
    const targetRoundId = input.roundId !== undefined ? input.roundId : existing.roundId;
    await this.validateScope(targetRoomId, targetRoundId);

    let scheduledDate: Date | null | undefined = undefined;
    if (input.scheduledForUtc !== undefined) {
      if (input.scheduledForUtc === null) {
        scheduledDate = null;
      } else {
        const parsed = new Date(input.scheduledForUtc);
        if (isNaN(parsed.getTime())) {
          throw new ValidationError('Invalid scheduled release timestamp');
        }
        scheduledDate = parsed;
      }
    }

    const ip = ctx.session?.ipAddress || '127.0.0.1';

    return await prisma.$transaction(async (tx) => {
      const updated = await tx.announcement.update({
        where: { id: announcementId },
        data: {
          title: cleanTitle !== undefined ? cleanTitle : existing.title,
          body: cleanBody !== undefined ? cleanBody : existing.body,
          roomId: targetRoomId,
          roundId: targetRoundId,
          ...(scheduledDate !== undefined ? { scheduledForUtc: scheduledDate } : {}),
        },
        include: {
          author: { select: { id: true, username: true, fullName: true, role: true } },
          room: { select: { id: true, name: true } },
          round: { select: { id: true, roundNumber: true, title: true } },
        },
      });

      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'UPDATE_ANNOUNCEMENT_DRAFT',
          'Announcement',
          ${updated.id},
          ${JSON.stringify({
            title: existing.title,
            body: existing.body,
            roomId: existing.roomId,
            roundId: existing.roundId,
            scheduledForUtc: existing.scheduledForUtc?.toISOString() || null,
          })}::JSONB,
          ${JSON.stringify({
            title: updated.title,
            body: updated.body,
            roomId: updated.roomId,
            roundId: updated.roundId,
            scheduledForUtc: updated.scheduledForUtc?.toISOString() || null,
          })}::JSONB,
          'Updated official announcement draft',
          ${ip}
        );
      `;

      return updated;
    });
  }

  /**
   * Publishes an announcement.
   * - Transitions DRAFT to PUBLISHED.
   * - Records publisher identity and publishedAtUtc.
   * - Idempotent if already published.
   */
  static async publishAnnouncement(
    ctx: SessionContext,
    announcementId: string,
    options?: { scheduledForUtc?: Date | string | null }
  ) {
    this.validateSession(ctx);

    const existing = await prisma.announcement.findUnique({
      where: { id: announcementId },
      include: {
        author: { select: { id: true, username: true, fullName: true, role: true } },
        room: { select: { id: true, name: true } },
        round: { select: { id: true, roundNumber: true, title: true } },
      },
    });
    if (!existing) {
      throw new NotFoundError('Announcement not found');
    }

    if (existing.status === AnnouncementStatus.PUBLISHED) {
      return existing; // Idempotent return
    }

    if (existing.status === AnnouncementStatus.ARCHIVED) {
      throw new ConflictError('Cannot publish an archived announcement');
    }

    if (ctx.user.role !== Role.ADMIN) {
      if (ctx.user.role !== Role.COORDINATOR) {
        throw new AuthorizationError('Only Administrators and Coordinators may publish announcements');
      }
      if (!existing.roomId) {
        throw new AuthorizationError('Coordinators cannot publish platform-wide announcements');
      }
      await AuthDAL.requireCoordinatorRoom(ctx, existing.roomId);
    }

    let scheduledDate = existing.scheduledForUtc;
    if (options?.scheduledForUtc !== undefined) {
      if (options.scheduledForUtc === null) {
        scheduledDate = null;
      } else {
        const parsed = new Date(options.scheduledForUtc);
        if (isNaN(parsed.getTime())) {
          throw new ValidationError('Invalid scheduled release timestamp');
        }
        scheduledDate = parsed;
      }
    }

    const publishedAt = new Date();
    const ip = ctx.session?.ipAddress || '127.0.0.1';

    return await prisma.$transaction(async (tx) => {
      const published = await tx.announcement.update({
        where: { id: announcementId },
        data: {
          status: AnnouncementStatus.PUBLISHED,
          publishedAtUtc: publishedAt,
          publishedByUserId: ctx.user.id,
          scheduledForUtc: scheduledDate,
        },
        include: {
          author: { select: { id: true, username: true, fullName: true, role: true } },
          publishedBy: { select: { id: true, username: true, fullName: true, role: true } },
          room: { select: { id: true, name: true } },
          round: { select: { id: true, roundNumber: true, title: true } },
        },
      });

      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'PUBLISH_ANNOUNCEMENT',
          'Announcement',
          ${published.id},
          ${JSON.stringify({
            status: existing.status,
            publishedAtUtc: null,
            publishedByUserId: null,
          })}::JSONB,
          ${JSON.stringify({
            status: AnnouncementStatus.PUBLISHED,
            publishedAtUtc: publishedAt.toISOString(),
            publishedByUserId: ctx.user.id,
            scheduledForUtc: scheduledDate?.toISOString() || null,
          })}::JSONB,
          'Officially published announcement',
          ${ip}
        );
      `;

      return published;
    });
  }

  /**
   * Archives an announcement without deleting historical records.
   * - Transitions PUBLISHED or DRAFT to ARCHIVED.
   * - Records archiver identity and archivedAtUtc.
   * - Idempotent if already archived.
   */
  static async archiveAnnouncement(ctx: SessionContext, announcementId: string, reason?: string) {
    this.validateSession(ctx);

    const existing = await prisma.announcement.findUnique({
      where: { id: announcementId },
      include: {
        author: { select: { id: true, username: true, fullName: true, role: true } },
        room: { select: { id: true, name: true } },
        round: { select: { id: true, roundNumber: true, title: true } },
      },
    });
    if (!existing) {
      throw new NotFoundError('Announcement not found');
    }

    if (existing.status === AnnouncementStatus.ARCHIVED) {
      return existing; // Idempotent return
    }

    if (ctx.user.role !== Role.ADMIN) {
      if (ctx.user.role !== Role.COORDINATOR) {
        throw new AuthorizationError('Only Administrators and Coordinators may archive announcements');
      }
      if (!existing.roomId) {
        throw new AuthorizationError('Coordinators cannot archive platform-wide announcements');
      }
      await AuthDAL.requireCoordinatorRoom(ctx, existing.roomId);
    }

    const archivedAt = new Date();
    const ip = ctx.session?.ipAddress || '127.0.0.1';

    return await prisma.$transaction(async (tx) => {
      const archived = await tx.announcement.update({
        where: { id: announcementId },
        data: {
          status: AnnouncementStatus.ARCHIVED,
          archivedAtUtc: archivedAt,
          archivedByUserId: ctx.user.id,
        },
        include: {
          author: { select: { id: true, username: true, fullName: true, role: true } },
          publishedBy: { select: { id: true, username: true, fullName: true, role: true } },
          archivedBy: { select: { id: true, username: true, fullName: true, role: true } },
          room: { select: { id: true, name: true } },
          round: { select: { id: true, roundNumber: true, title: true } },
        },
      });

      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'ARCHIVE_ANNOUNCEMENT',
          'Announcement',
          ${archived.id},
          ${JSON.stringify({
            status: existing.status,
            archivedAtUtc: null,
            archivedByUserId: null,
          })}::JSONB,
          ${JSON.stringify({
            status: AnnouncementStatus.ARCHIVED,
            archivedAtUtc: archivedAt.toISOString(),
            archivedByUserId: ctx.user.id,
          })}::JSONB,
          ${reason || 'Official announcement archived'},
          ${ip}
        );
      `;

      return archived;
    });
  }

  /**
   * Lists announcements for Coordinators and Administrators.
   * - Enforces room-scoped authorization for Coordinators.
   */
  static async listCoordinatorAnnouncements(ctx: SessionContext, filter?: ListAnnouncementsFilter) {
    this.validateSession(ctx);

    if (ctx.user.role !== Role.ADMIN && ctx.user.role !== Role.COORDINATOR) {
      throw new AuthorizationError('Only Administrators and Coordinators may inspect operational announcements');
    }

    const where: any = {};

    if (ctx.user.role === Role.COORDINATOR) {
      if (filter?.roomId) {
        await AuthDAL.requireCoordinatorRoom(ctx, filter.roomId);
        where.roomId = filter.roomId;
      } else {
        const assignments = await prisma.coordinatorAssignment.findMany({
          where: { userId: ctx.user.id },
          select: { roomId: true },
        });
        const assignedRoomIds = assignments.map((a) => a.roomId);
        // Coordinator sees announcements for their rooms, plus platform-wide global announcements
        where.OR = [{ roomId: { in: assignedRoomIds } }, { roomId: null }];
      }
    } else {
      // Admin
      if (filter?.roomId !== undefined) {
        where.roomId = filter.roomId;
      }
    }

    if (filter?.roundId !== undefined) {
      where.roundId = filter.roundId;
    }

    if (filter?.status) {
      where.status = filter.status;
    } else if (!filter?.includeArchived) {
      where.status = { not: AnnouncementStatus.ARCHIVED };
    }

    return await prisma.announcement.findMany({
      where,
      include: {
        author: { select: { id: true, username: true, fullName: true, role: true } },
        publishedBy: { select: { id: true, username: true, fullName: true, role: true } },
        archivedBy: { select: { id: true, username: true, fullName: true, role: true } },
        room: { select: { id: true, name: true } },
        round: { select: { id: true, roundNumber: true, title: true } },
      },
      orderBy: [{ createdAtUtc: 'desc' }],
    });
  }

  /**
   * Retrieves participant announcement feed.
   * - Shows Global announcements AND announcements relevant to team's assigned room & rounds.
   * - Strictly excludes Drafts and unreleased scheduled announcements.
   * - Strictly isolates from unrelated rooms.
   */
  static async listParticipantAnnouncements(
    ctx: SessionContext,
    options?: { includeArchived?: boolean }
  ): Promise<ParticipantAnnouncementItem[]> {
    this.validateSession(ctx);

    if (ctx.user.role !== Role.PARTICIPANT && ctx.user.role !== Role.ADMIN) {
      throw new AuthorizationError('Only Participants and Admins may access the participant announcement feed');
    }

    const membership = await ParticipantDAL.getParticipantMembership(ctx);
    if (!membership || !membership.team) {
      throw new NotFoundError('No active team assigned to this participant');
    }

    const { team } = membership;
    const participantRoomId = team.roomId;

    // Retrieve rounds in this room
    const rounds = await prisma.round.findMany({
      where: { roomId: participantRoomId },
      select: { id: true },
    });
    const roundIds = rounds.map((r) => r.id);

    const now = new Date();

    // Query published announcements matching scope:
    // 1. Global (roomId == null)
    // 2. Room-wide for this room (roomId == participantRoomId AND roundId == null)
    // 3. Round-scoped for a round in this room (roomId == participantRoomId AND roundId in roundIds)
    const statusFilter = options?.includeArchived
      ? { in: [AnnouncementStatus.PUBLISHED, AnnouncementStatus.ARCHIVED] }
      : AnnouncementStatus.PUBLISHED;

    const announcements = await prisma.announcement.findMany({
      where: {
        status: statusFilter,
        OR: [
          { scheduledForUtc: null },
          { scheduledForUtc: { lte: now } },
        ],
        AND: [
          {
            OR: [
              { roomId: null }, // Global
              { roomId: participantRoomId, roundId: null }, // Room-wide
              { roomId: participantRoomId, roundId: { in: roundIds } }, // Round-scoped
            ],
          },
        ],
      },
      include: {
        author: { select: { id: true, fullName: true, role: true } },
        publishedBy: { select: { id: true, fullName: true, role: true } },
        room: { select: { id: true, name: true } },
        round: { select: { id: true, roundNumber: true, title: true } },
      },
      orderBy: [{ publishedAtUtc: 'desc' }, { createdAtUtc: 'desc' }],
    });

    return announcements.map((a) => {
      let scopeType: 'GLOBAL' | 'ROOM' | 'ROUND' = 'GLOBAL';
      if (a.roomId) {
        scopeType = a.roundId ? 'ROUND' : 'ROOM';
      }

      return {
        id: a.id,
        title: a.title,
        body: a.body,
        status: a.status,
        scopeType,
        roomId: a.roomId,
        roomName: a.room?.name || null,
        roundId: a.roundId,
        roundNumber: a.round?.roundNumber || null,
        roundTitle: a.round?.title || null,
        publishedAtUtc: a.publishedAtUtc,
        scheduledForUtc: a.scheduledForUtc,
        authorName: a.publishedBy?.fullName || a.author?.fullName || 'Competition Official',
      };
    });
  }
}
