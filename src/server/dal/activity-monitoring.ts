import { prisma } from '../db/client';
import {
  SessionContext,
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  ValidationError,
} from './types';
import { AuthDAL } from './auth';
import { ParticipantDAL } from './participant';
import { Role, RoundStatus, IncidentReviewStatus } from '@prisma/client';
import { RateLimiter } from '../auth/rate-limiter';

export const ALLOWED_TELEMETRY_EVENT_TYPES = [
  'VISIBILITY_HIDDEN',
  'VISIBILITY_VISIBLE',
  'WINDOW_BLUR',
  'WINDOW_FOCUS',
] as const;

export type TelemetryEventType = (typeof ALLOWED_TELEMETRY_EVENT_TYPES)[number];

export interface RecordTelemetryInput {
  roundId: string;
  eventType: string;
  durationMs?: number | null;
  clientTimestamp?: string | Date | null;
  clientNonce?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface ConfigureMonitoringInput {
  enabled: boolean;
  threshold?: number;
}

export interface ReviewIncidentInput {
  roundId: string;
  teamId: string;
  status: 'REVIEWED' | 'DISMISSED';
  reason: string;
}

export class ActivityMonitoringDAL {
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
   * Validates that the event type is an allowable privacy-conscious browser event.
   * Strictly disallows keylogging, screen capture, clipboard, or media tracking.
   */
  static validateEventType(eventType: string): TelemetryEventType {
    if (!ALLOWED_TELEMETRY_EVENT_TYPES.includes(eventType as TelemetryEventType)) {
      throw new ValidationError(
        `Disallowed telemetry event type: '${eventType}'. Permitted events are: ${ALLOWED_TELEMETRY_EVENT_TYPES.join(', ')}`
      );
    }
    return eventType as TelemetryEventType;
  }

  /**
   * Records a browser activity event from a participant during an active assessment window.
   * Telemetry is strictly advisory and NEVER penalizes participants or modifies scores.
   */
  static async recordTelemetry(ctx: SessionContext, input: RecordTelemetryInput) {
    this.validateSession(ctx);

    if (ctx.user.role !== Role.PARTICIPANT && ctx.user.role !== Role.ADMIN) {
      throw new AuthorizationError('Participant or Admin role required to submit telemetry');
    }

    const eventType = this.validateEventType(input.eventType);

    // Resolve participant's team
    const membership = await ParticipantDAL.getParticipantMembership(ctx);
    if (!membership || !membership.team) {
      throw new NotFoundError('No active team assigned to this participant');
    }

    const { team } = membership;

    // Verify round
    const round = await prisma.round.findUnique({
      where: { id: input.roundId },
    });

    if (!round) {
      throw new NotFoundError(`Round ${input.roundId} not found`);
    }

    if (round.roomId !== team.roomId) {
      throw new AuthorizationError('Round does not belong to the participant assigned room');
    }

    // Round must have monitoring enabled
    if (!round.monitoringEnabled) {
      throw new ValidationError('Browser activity monitoring is disabled for this round');
    }

    // Verify assessment window: between scheduledReleaseUtc and deadlineUtc + gracePeriodSeconds
    const now = Date.now();
    const releaseTime = new Date(round.scheduledReleaseUtc).getTime();
    const deadlineWithGrace = new Date(round.deadlineUtc).getTime() + (round.gracePeriodSeconds * 1000);

    if (now < releaseTime || now > deadlineWithGrace) {
      throw new ValidationError(
        'Telemetry can only be recorded during an active round assessment window'
      );
    }

    // Check durationMs if provided
    if (input.durationMs !== undefined && input.durationMs !== null) {
      if (typeof input.durationMs !== 'number' || isNaN(input.durationMs) || input.durationMs < 0) {
        throw new ValidationError('durationMs must be a non-negative integer');
      }
      if (input.durationMs > 86400000) {
        throw new ValidationError('durationMs cannot exceed 24 hours');
      }
    }

    // Idempotency check with clientNonce
    if (input.clientNonce) {
      const existingNonce = await prisma.activityFlag.findFirst({
        where: {
          roundId: round.id,
          teamId: team.id,
          clientNonce: input.clientNonce,
        },
      });

      if (existingNonce) {
        return {
          success: true,
          deduplicated: true,
          flagId: existingNonce.id,
          eventType: existingNonce.eventType,
          createdAtUtc: existingNonce.createdAtUtc,
        };
      }
    }

    // Rate limiting: 120 events per minute per participant/team
    const rateLimitKey = `telemetry:${ctx.user.id}:${round.id}`;
    const rateStatus = await RateLimiter.recordFailure(rateLimitKey, 120, 60);
    if (!rateStatus.allowed) {
      throw new ValidationError('Telemetry rate limit exceeded. Please wait before sending further events.');
    }

    // Validate and sanitize metadata
    let sanitizedMetadata: Record<string, unknown> | null = null;
    if (input.metadata && typeof input.metadata === 'object') {
      const metaStr = JSON.stringify(input.metadata);
      if (metaStr.length > 2048) {
        throw new ValidationError('Telemetry metadata exceeds maximum permitted size (2KB)');
      }
      sanitizedMetadata = input.metadata;
    }

    let clientTs: Date | null = null;
    if (input.clientTimestamp) {
      const parsed = new Date(input.clientTimestamp);
      if (!isNaN(parsed.getTime())) {
        clientTs = parsed;
      }
    }

    const flag = await prisma.activityFlag.create({
      data: {
        teamId: team.id,
        roundId: round.id,
        userId: ctx.user.id,
        eventType,
        durationMs: input.durationMs !== undefined && input.durationMs !== null ? Math.round(input.durationMs) : null,
        clientTimestamp: clientTs,
        clientNonce: input.clientNonce || null,
        metadata: (sanitizedMetadata as any) ?? undefined,
      },
    });

    return {
      success: true,
      deduplicated: false,
      flagId: flag.id,
      eventType: flag.eventType,
      createdAtUtc: flag.createdAtUtc,
    };
  }

  /**
   * Retrieves platform or room-scoped browser activity incident overview.
   * Authorized for Room Coordinators and Admins.
   */
  static async getRoundIncidentOverview(
    ctx: SessionContext,
    roundId: string,
    filter?: { status?: IncidentReviewStatus; teamId?: string }
  ) {
    this.validateSession(ctx);

    const round = await prisma.round.findUnique({
      where: { id: roundId },
      include: {
        room: {
          select: {
            id: true,
            name: true,
            isActive: true,
            eventId: true,
          },
        },
      },
    });

    if (!round) {
      throw new NotFoundError(`Round ${roundId} not found`);
    }

    // Authorization: Admin or Coordinator assigned to this room
    await AuthDAL.requireCoordinatorRoom(ctx, round.roomId);

    // Fetch all active teams in this room
    const teams = await prisma.team.findMany({
      where: {
        roomId: round.roomId,
        isArchived: false,
        ...(filter?.teamId ? { id: filter.teamId } : {}),
      },
      select: {
        id: true,
        teamCode: true,
        teamName: true,
        institution: true,
      },
      orderBy: { teamCode: 'asc' },
    });

    // Fetch all activity flags for this round
    const flags = await prisma.activityFlag.findMany({
      where: {
        roundId: round.id,
        ...(filter?.teamId ? { teamId: filter.teamId } : {}),
      },
      orderBy: { createdAtUtc: 'desc' },
      include: {
        user: {
          select: {
            id: true,
            fullName: true,
            username: true,
          },
        },
      },
    });

    // Fetch existing incident reviews for this round
    const reviews = await prisma.activityIncidentReview.findMany({
      where: {
        roundId: round.id,
        ...(filter?.teamId ? { teamId: filter.teamId } : {}),
      },
      include: {
        reviewedBy: {
          select: {
            id: true,
            fullName: true,
            username: true,
          },
        },
      },
    });

    const reviewsByTeam = new Map<string, typeof reviews[0]>();
    for (const rev of reviews) {
      reviewsByTeam.set(rev.teamId, rev);
    }

    // Group flags by team
    const flagsByTeam = new Map<string, typeof flags>();
    for (const flag of flags) {
      const list = flagsByTeam.get(flag.teamId) || [];
      list.push(flag);
      flagsByTeam.set(flag.teamId, list);
    }

    const incidents = teams.map((team) => {
      const teamFlags = flagsByTeam.get(team.id) || [];
      const review = reviewsByTeam.get(team.id);

      let blurCount = 0;
      let focusCount = 0;
      let hiddenCount = 0;
      let visibleCount = 0;
      let totalDurationHiddenMs = 0;

      for (const f of teamFlags) {
        if (f.eventType === 'WINDOW_BLUR') blurCount++;
        else if (f.eventType === 'WINDOW_FOCUS') focusCount++;
        else if (f.eventType === 'VISIBILITY_HIDDEN') {
          hiddenCount++;
          if (f.durationMs) totalDurationHiddenMs += f.durationMs;
        } else if (f.eventType === 'VISIBILITY_VISIBLE') visibleCount++;
      }

      const totalEvents = teamFlags.length;
      const isNeedsReview = totalEvents >= round.monitoringThreshold;
      const reviewStatus = review ? review.status : IncidentReviewStatus.PENDING;

      return {
        team: {
          id: team.id,
          teamCode: team.teamCode,
          teamName: team.teamName,
          institution: team.institution,
        },
        totalEvents,
        eventTypeCounts: {
          WINDOW_BLUR: blurCount,
          WINDOW_FOCUS: focusCount,
          VISIBILITY_HIDDEN: hiddenCount,
          VISIBILITY_VISIBLE: visibleCount,
        },
        totalDurationHiddenMs,
        flagStatus: isNeedsReview ? ('NEEDS_REVIEW' as const) : ('NORMAL' as const),
        reviewStatus,
        review: review
          ? {
              id: review.id,
              status: review.status,
              reason: review.reason,
              reviewedAtUtc: review.reviewedAtUtc,
              reviewedBy: {
                id: review.reviewedBy.id,
                fullName: review.reviewedBy.fullName,
                username: review.reviewedBy.username,
              },
            }
          : null,
        latestEventUtc: teamFlags.length > 0 ? teamFlags[0].createdAtUtc : null,
        recentEvents: teamFlags.slice(0, 50).map((f) => ({
          id: f.id,
          eventType: f.eventType,
          durationMs: f.durationMs,
          clientTimestamp: f.clientTimestamp,
          createdAtUtc: f.createdAtUtc,
          user: f.user,
        })),
      };
    });

    // Apply status filter if provided
    const filteredIncidents = filter?.status
      ? incidents.filter((inc) => inc.reviewStatus === filter.status)
      : incidents;

    // Summary statistics
    const totalTeams = teams.length;
    const teamsWithFlags = incidents.filter((i) => i.totalEvents > 0).length;
    const needsReviewCount = incidents.filter((i) => i.flagStatus === 'NEEDS_REVIEW').length;
    const pendingCount = incidents.filter(
      (i) => i.flagStatus === 'NEEDS_REVIEW' && i.reviewStatus === IncidentReviewStatus.PENDING
    ).length;
    const reviewedCount = incidents.filter((i) => i.reviewStatus === IncidentReviewStatus.REVIEWED).length;
    const dismissedCount = incidents.filter((i) => i.reviewStatus === IncidentReviewStatus.DISMISSED).length;

    return {
      round: {
        id: round.id,
        roundNumber: round.roundNumber,
        title: round.title,
        status: round.status,
        monitoringEnabled: round.monitoringEnabled,
        monitoringThreshold: round.monitoringThreshold,
        scheduledReleaseUtc: round.scheduledReleaseUtc,
        deadlineUtc: round.deadlineUtc,
        gracePeriodSeconds: round.gracePeriodSeconds,
        room: round.room,
      },
      summary: {
        totalTeams,
        teamsWithFlags,
        needsReviewCount,
        pendingCount,
        reviewedCount,
        dismissedCount,
      },
      incidents: filteredIncidents,
    };
  }

  /**
   * Retrieves full activity event timeline for a specific team in a round.
   */
  static async getTeamIncidentDetails(ctx: SessionContext, roundId: string, teamId: string) {
    this.validateSession(ctx);

    const round = await prisma.round.findUnique({
      where: { id: roundId },
      include: { room: true },
    });
    if (!round) {
      throw new NotFoundError(`Round ${roundId} not found`);
    }

    await AuthDAL.requireCoordinatorRoom(ctx, round.roomId);

    const team = await prisma.team.findUnique({
      where: { id: teamId },
    });
    if (!team || team.roomId !== round.roomId) {
      throw new NotFoundError('Team not found or does not belong to this room');
    }

    const events = await prisma.activityFlag.findMany({
      where: { roundId, teamId },
      orderBy: { createdAtUtc: 'asc' },
      include: {
        user: {
          select: {
            id: true,
            fullName: true,
            username: true,
          },
        },
      },
    });

    const review = await prisma.activityIncidentReview.findUnique({
      where: { roundId_teamId: { roundId, teamId } },
      include: {
        reviewedBy: {
          select: {
            id: true,
            fullName: true,
            username: true,
          },
        },
      },
    });

    return {
      round: {
        id: round.id,
        roundNumber: round.roundNumber,
        title: round.title,
        monitoringEnabled: round.monitoringEnabled,
        monitoringThreshold: round.monitoringThreshold,
      },
      team: {
        id: team.id,
        teamCode: team.teamCode,
        teamName: team.teamName,
        institution: team.institution,
      },
      review,
      events: events.map((e) => ({
        id: e.id,
        eventType: e.eventType,
        durationMs: e.durationMs,
        clientTimestamp: e.clientTimestamp,
        createdAtUtc: e.createdAtUtc,
        metadata: e.metadata,
        user: e.user,
      })),
    };
  }

  /**
   * Records a coordinator's determination on a team incident review.
   * Persists to ActivityIncidentReview and appends a cryptographic audit log.
   * Strictly preserves scoring, evaluation, and qualification immutability.
   */
  static async reviewIncident(ctx: SessionContext, input: ReviewIncidentInput) {
    this.validateSession(ctx);

    const round = await prisma.round.findUnique({
      where: { id: input.roundId },
    });
    if (!round) {
      throw new NotFoundError(`Round ${input.roundId} not found`);
    }

    await AuthDAL.requireCoordinatorRoom(ctx, round.roomId);

    const team = await prisma.team.findUnique({
      where: { id: input.teamId },
    });
    if (!team || team.roomId !== round.roomId) {
      throw new NotFoundError('Team not found or not in round room');
    }

    if (input.status !== 'REVIEWED' && input.status !== 'DISMISSED') {
      throw new ValidationError("Review status must be either 'REVIEWED' or 'DISMISSED'");
    }

    const cleanReason = (input.reason || '').trim();
    if (cleanReason.length < 3 || cleanReason.length > 2000) {
      throw new ValidationError('Review reason must be between 3 and 2000 characters');
    }

    const clientIp = ctx.session?.ipAddress || '127.0.0.1';

    return await prisma.$transaction(async (tx) => {
      const review = await tx.activityIncidentReview.upsert({
        where: {
          roundId_teamId: {
            roundId: input.roundId,
            teamId: input.teamId,
          },
        },
        create: {
          roundId: input.roundId,
          teamId: input.teamId,
          status: input.status,
          reviewedByUserId: ctx.user.id,
          reason: cleanReason,
          reviewedAtUtc: new Date(),
        },
        update: {
          status: input.status,
          reviewedByUserId: ctx.user.id,
          reason: cleanReason,
          reviewedAtUtc: new Date(),
        },
        include: {
          reviewedBy: {
            select: {
              id: true,
              fullName: true,
              username: true,
            },
          },
        },
      });

      // Append cryptographic audit log
      await tx.$executeRaw`
        SELECT append_audit_log_entry(
          ${ctx.user.id}::TEXT,
          ${ctx.user.username}::TEXT,
          ${ctx.user.role}::"Role",
          'REVIEW_ACTIVITY_INCIDENT'::TEXT,
          'ActivityIncidentReview'::TEXT,
          ${review.id}::TEXT,
          NULL::JSONB,
          ${JSON.stringify({
            roundId: input.roundId,
            teamId: input.teamId,
            status: input.status,
            reason: cleanReason,
            roomId: round.roomId,
          })}::JSONB,
          'Coordinator determination on browser activity incident review'::TEXT,
          ${clientIp}::TEXT
        );
      `;

      return {
        id: review.id,
        roundId: review.roundId,
        teamId: review.teamId,
        status: review.status,
        reason: review.reason,
        reviewedAtUtc: review.reviewedAtUtc,
        reviewedBy: review.reviewedBy,
      };
    });
  }

  /**
   * Configures monitoring enabled state and incident flag threshold for a round.
   * Authorized for Room Coordinators and Admins.
   */
  static async configureRoundMonitoring(
    ctx: SessionContext,
    roundId: string,
    input: ConfigureMonitoringInput
  ) {
    this.validateSession(ctx);

    const round = await prisma.round.findUnique({
      where: { id: roundId },
    });
    if (!round) {
      throw new NotFoundError(`Round ${roundId} not found`);
    }

    await AuthDAL.requireCoordinatorRoom(ctx, round.roomId);

    if (round.status === RoundStatus.FINALIZED || round.status === RoundStatus.ARCHIVED) {
      throw new ValidationError(`Cannot configure monitoring on a ${round.status} round`);
    }

    if (input.threshold !== undefined) {
      if (typeof input.threshold !== 'number' || !Number.isInteger(input.threshold) || input.threshold < 1 || input.threshold > 100) {
        throw new ValidationError('Monitoring threshold must be an integer between 1 and 100');
      }
    }

    const newThreshold = input.threshold !== undefined ? input.threshold : round.monitoringThreshold;
    const clientIp = ctx.session?.ipAddress || '127.0.0.1';

    return await prisma.$transaction(async (tx) => {
      const updated = await tx.round.update({
        where: { id: roundId },
        data: {
          monitoringEnabled: input.enabled,
          monitoringThreshold: newThreshold,
        },
      });

      // Append cryptographic audit log
      await tx.$executeRaw`
        SELECT append_audit_log_entry(
          ${ctx.user.id}::TEXT,
          ${ctx.user.username}::TEXT,
          ${ctx.user.role}::"Role",
          'UPDATE_ROUND_MONITORING_CONFIG'::TEXT,
          'Round'::TEXT,
          ${roundId}::TEXT,
          ${JSON.stringify({
            monitoringEnabled: round.monitoringEnabled,
            monitoringThreshold: round.monitoringThreshold,
          })}::JSONB,
          ${JSON.stringify({
            monitoringEnabled: input.enabled,
            monitoringThreshold: newThreshold,
            roomId: round.roomId,
          })}::JSONB,
          'Updated browser activity monitoring configuration'::TEXT,
          ${clientIp}::TEXT
        );
      `;

      return {
        id: updated.id,
        monitoringEnabled: updated.monitoringEnabled,
        monitoringThreshold: updated.monitoringThreshold,
      };
    });
  }
}
