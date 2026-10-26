import { describe, it, expect, beforeAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { ActivityMonitoringDAL } from '../../src/server/dal/activity-monitoring';
import { RoundDAL } from '../../src/server/dal/round';
import { ScoringEngine } from '../../src/server/scoring/engine';
import { SessionResolver } from '../../src/server/dal/session-resolver';
import {
  recordTelemetryAction,
  getRoundIncidentOverviewAction,
  getTeamIncidentDetailsAction,
  reviewIncidentAction,
  configureRoundMonitoringAction,
} from '../../src/app/actions/activity-monitoring';
import {
  SessionContext,
  AuthorizationError,
  ValidationError,
  AuthenticationError,
  NotFoundError,
} from '../../src/server/dal/types';
import {
  Role,
  RoundStatus,
  IncidentReviewStatus,
  UploadAttemptStatus,
  SubmissionVersionStatus,
  EvaluationStatus,
  JudgeAssignmentStatus,
  CriterionAggregationType,
  JudgeAggregationType,
  TieBreakerPolicy,
} from '@prisma/client';
import crypto from 'crypto';

describe('Transparent Browser-Activity Monitoring and Incident Review Suite', () => {
  let adminCtx: SessionContext;
  let coord1Ctx: SessionContext; // Room 1 Coordinator
  let coord2Ctx: SessionContext; // Room 2 Coordinator
  let part1Ctx: SessionContext;  // Team 1 Participant (Room 1)
  let part2Ctx: SessionContext;  // Team 2 Participant (Room 1)
  let partRoom2Ctx: SessionContext; // Team 3 Participant (Room 2)

  const adminToken = 's_admin_mon_tok';
  const coord1Token = 's_coord1_mon_tok';
  const coord2Token = 's_coord2_mon_tok';
  const part1Token = 's_part1_mon_tok';
  const part2Token = 's_part2_mon_tok';
  const partRoom2Token = 's_part_room2_mon_tok';

  let eventId: string;
  let room1Id: string;
  let room2Id: string;
  let round1Id: string; // Room 1, active assessment window, monitoringEnabled = true, threshold = 3
  let round2Id: string; // Room 1, future window (not released)
  let round3Id: string; // Room 1, monitoringEnabled = false
  let roundRoom2Id: string; // Room 2 round

  let team1Id: string;
  let team2Id: string;
  let team3Id: string;

  let judge1Id: string;

  beforeAll(async () => {
    await truncateDatabase();

    // 1. Seed Users & Sessions
    const adminUser = await prisma.user.create({
      data: {
        username: 'admin_mon',
        fullName: 'Admin Monitoring',
        passwordHash: 'argon2id_mock',
        role: Role.ADMIN,
      },
    });

    const coord1User = await prisma.user.create({
      data: {
        username: 'coord1_mon',
        fullName: 'Coordinator 1 Monitoring',
        passwordHash: 'argon2id_mock',
        role: Role.COORDINATOR,
      },
    });

    const coord2User = await prisma.user.create({
      data: {
        username: 'coord2_mon',
        fullName: 'Coordinator 2 Monitoring',
        passwordHash: 'argon2id_mock',
        role: Role.COORDINATOR,
      },
    });

    const part1User = await prisma.user.create({
      data: {
        username: 'part1_mon',
        fullName: 'Participant 1 Monitoring',
        passwordHash: 'argon2id_mock',
        role: Role.PARTICIPANT,
      },
    });

    const part2User = await prisma.user.create({
      data: {
        username: 'part2_mon',
        fullName: 'Participant 2 Monitoring',
        passwordHash: 'argon2id_mock',
        role: Role.PARTICIPANT,
      },
    });

    const partRoom2User = await prisma.user.create({
      data: {
        username: 'part_room2_mon',
        fullName: 'Participant Room 2 Monitoring',
        passwordHash: 'argon2id_mock',
        role: Role.PARTICIPANT,
      },
    });

    const exp = new Date(Date.now() + 86400000);
    const hash = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

    await prisma.session.createMany({
      data: [
        { userId: adminUser.id, tokenHash: hash(adminToken), ipAddress: '127.0.0.1', userAgent: 'test', expiresAtUtc: exp },
        { userId: coord1User.id, tokenHash: hash(coord1Token), ipAddress: '127.0.0.1', userAgent: 'test', expiresAtUtc: exp },
        { userId: coord2User.id, tokenHash: hash(coord2Token), ipAddress: '127.0.0.1', userAgent: 'test', expiresAtUtc: exp },
        { userId: part1User.id, tokenHash: hash(part1Token), ipAddress: '127.0.0.1', userAgent: 'test', expiresAtUtc: exp },
        { userId: part2User.id, tokenHash: hash(part2Token), ipAddress: '127.0.0.1', userAgent: 'test', expiresAtUtc: exp },
        { userId: partRoom2User.id, tokenHash: hash(partRoom2Token), ipAddress: '127.0.0.1', userAgent: 'test', expiresAtUtc: exp },
      ],
    });

    adminCtx = (await SessionResolver.resolveSession(adminToken))!;
    coord1Ctx = (await SessionResolver.resolveSession(coord1Token))!;
    coord2Ctx = (await SessionResolver.resolveSession(coord2Token))!;
    part1Ctx = (await SessionResolver.resolveSession(part1Token))!;
    part2Ctx = (await SessionResolver.resolveSession(part2Token))!;
    partRoom2Ctx = (await SessionResolver.resolveSession(partRoom2Token))!;

    const judge1User = await prisma.user.create({
      data: {
        username: 'judge1_mon',
        fullName: 'Judge 1 Monitoring',
        passwordHash: 'argon2id_mock',
        role: Role.JUDGE,
      },
    });
    judge1Id = judge1User.id;

    // Additional coordinator to satisfy trg_room_activation (exactly 2 coordinators)
    const assistantCoord = await prisma.user.create({
      data: {
        username: 'asst_coord_mon',
        fullName: 'Assistant Coordinator',
        passwordHash: 'argon2id_mock',
        role: Role.COORDINATOR,
      },
    });

    // 2. Event and Rooms
    const event = await prisma.event.create({
      data: {
        name: 'Annual Case Cup 2026',
        description: 'Case Cup 2026',
        startDateUtc: new Date(Date.now() - 3600000),
        endDateUtc: new Date(Date.now() + 86400000),
      },
    });
    eventId = event.id;

    const room1 = await prisma.eventRoom.create({
      data: {
        eventId,
        name: 'Finance Division Room A',
        isActive: false,
      },
    });
    room1Id = room1.id;

    const room2 = await prisma.eventRoom.create({
      data: {
        eventId,
        name: 'Marketing Division Room B',
        isActive: false,
      },
    });
    room2Id = room2.id;

    // Assign coordinators to satisfy triggers
    await prisma.coordinatorAssignment.create({
      data: { roomId: room1Id, userId: coord1User.id },
    });
    await prisma.coordinatorAssignment.create({
      data: { roomId: room1Id, userId: assistantCoord.id },
    });
    await prisma.eventRoom.update({
      where: { id: room1Id },
      data: { isActive: true },
    });

    await prisma.coordinatorAssignment.create({
      data: { roomId: room2Id, userId: coord2User.id },
    });
    await prisma.coordinatorAssignment.create({
      data: { roomId: room2Id, userId: assistantCoord.id },
    });
    await prisma.eventRoom.update({
      where: { id: room2Id },
      data: { isActive: true },
    });

    // 3. Teams and Members
    const t1 = await prisma.team.create({
      data: {
        roomId: room1Id,
        teamCode: 'ALPHA',
        teamName: 'Alpha Analytics',
        institution: 'Wharton School',
      },
    });
    team1Id = t1.id;
    await prisma.teamMember.create({
      data: { teamId: team1Id, userId: part1User.id, roleInTeam: 'LEADER' },
    });

    const t2 = await prisma.team.create({
      data: {
        roomId: room1Id,
        teamCode: 'BETA',
        teamName: 'Beta Dynamics',
        institution: 'Stern School',
      },
    });
    team2Id = t2.id;
    await prisma.teamMember.create({
      data: { teamId: team2Id, userId: part2User.id, roleInTeam: 'LEADER' },
    });

    const t3 = await prisma.team.create({
      data: {
        roomId: room2Id,
        teamCode: 'GAMMA',
        teamName: 'Gamma Strategies',
        institution: 'Booth School',
      },
    });
    team3Id = t3.id;
    await prisma.teamMember.create({
      data: { teamId: team3Id, userId: partRoom2User.id, roleInTeam: 'LEADER' },
    });

    // 4. Rounds
    // Round 1: Active assessment window, monitoring enabled, threshold = 3
    const r1 = await prisma.round.create({
      data: {
        roomId: room1Id,
        roundNumber: 1,
        title: 'Preliminary Case Round',
        status: RoundStatus.RELEASED,
        scheduledReleaseUtc: new Date(Date.now() - 3600000), // 1 hour ago
        deadlineUtc: new Date(Date.now() + 7200000),          // 2 hours from now
        gracePeriodSeconds: 300,
        monitoringEnabled: true,
        monitoringThreshold: 3,
        allowedMimeTypes: ['application/pdf'],
      },
    });
    round1Id = r1.id;

    // Round 2: Future window (scheduled release in future)
    const r2 = await prisma.round.create({
      data: {
        roomId: room1Id,
        roundNumber: 2,
        title: 'Semi-Final Round',
        status: RoundStatus.DRAFT,
        scheduledReleaseUtc: new Date(Date.now() + 3600000), // 1 hour in future
        deadlineUtc: new Date(Date.now() + 7200000),
        gracePeriodSeconds: 300,
        monitoringEnabled: true,
        monitoringThreshold: 3,
        allowedMimeTypes: ['application/pdf'],
      },
    });
    round2Id = r2.id;

    // Round 3: Active window, but monitoringEnabled = false
    const r3 = await prisma.round.create({
      data: {
        roomId: room1Id,
        roundNumber: 3,
        title: 'Special Invitational Round',
        status: RoundStatus.RELEASED,
        scheduledReleaseUtc: new Date(Date.now() - 3600000),
        deadlineUtc: new Date(Date.now() + 7200000),
        gracePeriodSeconds: 300,
        monitoringEnabled: false,
        monitoringThreshold: 5,
        allowedMimeTypes: ['application/pdf'],
      },
    });
    round3Id = r3.id;

    // Round in Room 2
    const rRoom2 = await prisma.round.create({
      data: {
        roomId: room2Id,
        roundNumber: 1,
        title: 'Marketing Round 1',
        status: RoundStatus.RELEASED,
        scheduledReleaseUtc: new Date(Date.now() - 3600000),
        deadlineUtc: new Date(Date.now() + 7200000),
        gracePeriodSeconds: 300,
        monitoringEnabled: true,
        monitoringThreshold: 3,
        allowedMimeTypes: ['application/pdf'],
      },
    });
    roundRoom2Id = rRoom2.id;
  });

  // =========================================================================
  // 1. Permitted vs Disallowed Telemetry Event Types
  // =========================================================================
  it('1. Accepts valid telemetry events: VISIBILITY_HIDDEN, VISIBILITY_VISIBLE, WINDOW_BLUR, WINDOW_FOCUS', async () => {
    const res1 = await ActivityMonitoringDAL.recordTelemetry(part1Ctx, {
      roundId: round1Id,
      eventType: 'VISIBILITY_HIDDEN',
    });
    expect(res1.success).toBe(true);
    expect(res1.eventType).toBe('VISIBILITY_HIDDEN');

    const res2 = await ActivityMonitoringDAL.recordTelemetry(part1Ctx, {
      roundId: round1Id,
      eventType: 'VISIBILITY_VISIBLE',
      durationMs: 4500,
    });
    expect(res2.success).toBe(true);
    expect(res2.eventType).toBe('VISIBILITY_VISIBLE');

    const res3 = await ActivityMonitoringDAL.recordTelemetry(part1Ctx, {
      roundId: round1Id,
      eventType: 'WINDOW_BLUR',
    });
    expect(res3.success).toBe(true);
    expect(res3.eventType).toBe('WINDOW_BLUR');

    const res4 = await ActivityMonitoringDAL.recordTelemetry(part1Ctx, {
      roundId: round1Id,
      eventType: 'WINDOW_FOCUS',
    });
    expect(res4.success).toBe(true);
    expect(res4.eventType).toBe('WINDOW_FOCUS');
  });

  it('2. Strictly rejects disallowed event types (KEYLOG, CLIPBOARD, AUDIO, SCREENSHOT, UNKNOWN) with ValidationError', async () => {
    const disallowedTypes = ['KEYLOG', 'CLIPBOARD_PASTE', 'SCREENSHOT', 'AUDIO_RECORD', 'WEBCAM_TRACK', 'UNKNOWN'];

    for (const disType of disallowedTypes) {
      await expect(
        ActivityMonitoringDAL.recordTelemetry(part1Ctx, {
          roundId: round1Id,
          eventType: disType,
        })
      ).rejects.toThrow(/Disallowed telemetry event type/i);
    }
  });

  // =========================================================================
  // 2. Session and Role Authorization
  // =========================================================================
  it('3. Rejects unauthenticated callers with AuthenticationError', async () => {
    await expect(
      ActivityMonitoringDAL.recordTelemetry({} as any, {
        roundId: round1Id,
        eventType: 'WINDOW_BLUR',
      })
    ).rejects.toThrow(/Authentication required/i);
  });

  it('4. Rejects non-participant roles from recording telemetry', async () => {
    await expect(
      ActivityMonitoringDAL.recordTelemetry(coord1Ctx, {
        roundId: round1Id,
        eventType: 'WINDOW_BLUR',
      })
    ).rejects.toThrow(/Participant or Admin role required/i);
  });

  it('5. Rejects participant trying to record telemetry for a round in a different room', async () => {
    // part1 is in Room 1; roundRoom2Id is in Room 2
    await expect(
      ActivityMonitoringDAL.recordTelemetry(part1Ctx, {
        roundId: roundRoom2Id,
        eventType: 'WINDOW_BLUR',
      })
    ).rejects.toThrow(/does not belong to the participant assigned room/i);
  });

  // =========================================================================
  // 3. Round Monitoring Toggle and Assessment Window Invariants
  // =========================================================================
  it('6. Rejects telemetry when round.monitoringEnabled is false', async () => {
    await expect(
      ActivityMonitoringDAL.recordTelemetry(part1Ctx, {
        roundId: round3Id,
        eventType: 'WINDOW_BLUR',
      })
    ).rejects.toThrow(/monitoring is disabled for this round/i);
  });

  it('7. Rejects telemetry outside the active assessment window (future scheduled release)', async () => {
    // round2 scheduled release is 1 hour in the future
    await expect(
      ActivityMonitoringDAL.recordTelemetry(part1Ctx, {
        roundId: round2Id,
        eventType: 'WINDOW_BLUR',
      })
    ).rejects.toThrow(/active round assessment window/i);
  });

  it('8. Rejects telemetry past deadlineUtc + gracePeriodSeconds', async () => {
    // Create an expired round
    const expiredRound = await prisma.round.create({
      data: {
        roomId: room1Id,
        roundNumber: 4,
        title: 'Past Round',
        status: RoundStatus.RELEASED,
        scheduledReleaseUtc: new Date(Date.now() - 7200000),
        deadlineUtc: new Date(Date.now() - 3600000),
        gracePeriodSeconds: 60, // Expired 59 minutes ago
        monitoringEnabled: true,
        allowedMimeTypes: ['application/pdf'],
      },
    });

    await expect(
      ActivityMonitoringDAL.recordTelemetry(part1Ctx, {
        roundId: expiredRound.id,
        eventType: 'WINDOW_BLUR',
      })
    ).rejects.toThrow(/active round assessment window/i);
  });

  // =========================================================================
  // 4. Idempotency and Nonce Deduplication
  // =========================================================================
  it('9. Deduplicates retransmitted events with identical clientNonce', async () => {
    const nonce = 'nonce-xyz-unique-123';
    const firstCall = await ActivityMonitoringDAL.recordTelemetry(part1Ctx, {
      roundId: round1Id,
      eventType: 'VISIBILITY_HIDDEN',
      clientNonce: nonce,
    });
    expect(firstCall.success).toBe(true);
    expect(firstCall.deduplicated).toBe(false);

    const secondCall = await ActivityMonitoringDAL.recordTelemetry(part1Ctx, {
      roundId: round1Id,
      eventType: 'VISIBILITY_HIDDEN',
      clientNonce: nonce,
    });
    expect(secondCall.success).toBe(true);
    expect(secondCall.deduplicated).toBe(true);
    expect(secondCall.flagId).toBe(firstCall.flagId);

    // Verify in database that only ONE row exists with this nonce
    const rows = await prisma.activityFlag.findMany({
      where: { clientNonce: nonce },
    });
    expect(rows.length).toBe(1);
  });

  // =========================================================================
  // 5. Duration and Metadata Bounds
  // =========================================================================
  it('10. Validates durationMs bounds: rejects negative duration or > 24 hours', async () => {
    await expect(
      ActivityMonitoringDAL.recordTelemetry(part1Ctx, {
        roundId: round1Id,
        eventType: 'VISIBILITY_VISIBLE',
        durationMs: -500,
      })
    ).rejects.toThrow(/non-negative integer/i);

    await expect(
      ActivityMonitoringDAL.recordTelemetry(part1Ctx, {
        roundId: round1Id,
        eventType: 'VISIBILITY_VISIBLE',
        durationMs: 86400001, // > 24 hours
      })
    ).rejects.toThrow(/cannot exceed 24 hours/i);
  });

  it('11. Rejects metadata exceeding 2KB payload limit', async () => {
    const largeMetadata = {
      blob: 'x'.repeat(2500),
    };

    await expect(
      ActivityMonitoringDAL.recordTelemetry(part1Ctx, {
        roundId: round1Id,
        eventType: 'WINDOW_BLUR',
        metadata: largeMetadata,
      })
    ).rejects.toThrow(/exceeds maximum permitted size/i);
  });

  it('12. Accepts and persists valid metadata within bounds', async () => {
    const validMeta = {
      viewportWidth: 1440,
      viewportHeight: 900,
    };

    const res = await ActivityMonitoringDAL.recordTelemetry(part1Ctx, {
      roundId: round1Id,
      eventType: 'WINDOW_BLUR',
      metadata: validMeta,
    });

    expect(res.success).toBe(true);
    const flag = await prisma.activityFlag.findUnique({
      where: { id: res.flagId },
    });
    expect(flag?.metadata).toMatchObject(validMeta);
  });

  // =========================================================================
  // 6. Rate Limiting on Telemetry
  // =========================================================================
  it('13. Enforces rate limiting on telemetry spam (> 120 calls per window)', async () => {
    const rateLimitKey = `telemetry:${part2Ctx.user.id}:${round1Id}`;
    // Simulate consuming up to limit directly in _security_rate_limits
    await prisma.$executeRawUnsafe(`
      INSERT INTO "_security_rate_limits" ("key", "attempts", "resetAt", "updatedAt")
      VALUES ('${rateLimitKey}', 120, NOW() + INTERVAL '60 seconds', NOW())
      ON CONFLICT ("key") DO UPDATE SET "attempts" = 120, "resetAt" = NOW() + INTERVAL '60 seconds';
    `);

    // Attempting next event should trigger rate limit error
    await expect(
      ActivityMonitoringDAL.recordTelemetry(part2Ctx, {
        roundId: round1Id,
        eventType: 'WINDOW_BLUR',
      })
    ).rejects.toThrow(/Telemetry rate limit exceeded/i);

    // Reset rate limiter key for part2
    await prisma.$executeRawUnsafe(`
      DELETE FROM "_security_rate_limits" WHERE "key" = '${rateLimitKey}';
    `);
  });

  // =========================================================================
  // 7. Incident Overview & Aggregation
  // =========================================================================
  it('14. Room Coordinator can inspect round incident overview with accurate metrics', async () => {
    // Team 1 already has multiple events from previous tests (>= threshold 3)
    const overview = await ActivityMonitoringDAL.getRoundIncidentOverview(coord1Ctx, round1Id);

    expect(overview.round.id).toBe(round1Id);
    expect(overview.round.monitoringEnabled).toBe(true);
    expect(overview.round.monitoringThreshold).toBe(3);

    expect(overview.summary.totalTeams).toBe(2); // Team 1 and Team 2 in Room 1
    expect(overview.summary.teamsWithFlags).toBeGreaterThanOrEqual(1);

    const team1Data = overview.incidents.find((i) => i.team.id === team1Id);
    expect(team1Data).toBeDefined();
    expect(team1Data?.totalEvents).toBeGreaterThanOrEqual(3);
    expect(team1Data?.flagStatus).toBe('NEEDS_REVIEW');
    expect(team1Data?.reviewStatus).toBe(IncidentReviewStatus.PENDING);

    const team2Data = overview.incidents.find((i) => i.team.id === team2Id);
    expect(team2Data).toBeDefined();
    expect(team2Data?.totalEvents).toBe(0);
    expect(team2Data?.flagStatus).toBe('NORMAL');
  });

  it('15. Rejects unauthorized coordinators from inspecting another room incident overview', async () => {
    // coord2 is assigned to Room 2 only, trying to view round1 in Room 1
    await expect(
      ActivityMonitoringDAL.getRoundIncidentOverview(coord2Ctx, round1Id)
    ).rejects.toThrow(/Coordinator is not assigned to this event room|authorized coordinator/i);
  });

  it('16. Rejects participants from inspecting incident overviews', async () => {
    await expect(
      ActivityMonitoringDAL.getRoundIncidentOverview(part1Ctx, round1Id)
    ).rejects.toThrow(/Only coordinators or admins may access|authorized coordinator/i);
  });

  // =========================================================================
  // 8. Team Timeline Drill-Down
  // =========================================================================
  it('17. Retrieves chronological timeline of activity events for a team', async () => {
    const details = await ActivityMonitoringDAL.getTeamIncidentDetails(coord1Ctx, round1Id, team1Id);

    expect(details.team.id).toBe(team1Id);
    expect(details.events.length).toBeGreaterThanOrEqual(3);
    // Events must be ordered chronologically
    for (let i = 1; i < details.events.length; i++) {
      const prev = new Date(details.events[i - 1].createdAtUtc).getTime();
      const curr = new Date(details.events[i].createdAtUtc).getTime();
      expect(curr).toBeGreaterThanOrEqual(prev);
    }
  });

  // =========================================================================
  // 9. Incident Determination Review & Cryptographic Audit Logging
  // =========================================================================
  it('18. Room Coordinator records determination (REVIEWED or DISMISSED) with cryptographic audit log', async () => {
    // Validate status must be REVIEWED or DISMISSED
    await expect(
      ActivityMonitoringDAL.reviewIncident(coord1Ctx, {
        roundId: round1Id,
        teamId: team1Id,
        status: 'PENDING' as any,
        reason: 'Valid test reason here',
      })
    ).rejects.toThrow(/either 'REVIEWED' or 'DISMISSED'/i);

    // Validate reason length
    await expect(
      ActivityMonitoringDAL.reviewIncident(coord1Ctx, {
        roundId: round1Id,
        teamId: team1Id,
        status: 'REVIEWED',
        reason: 'no', // Too short (< 3 chars)
      })
    ).rejects.toThrow(/between 3 and 2000 characters/i);

    // Valid review submission
    const reviewReason = 'Reviewed: Participant confirmed secondary display was being unplugged during assessment.';
    const review = await ActivityMonitoringDAL.reviewIncident(coord1Ctx, {
      roundId: round1Id,
      teamId: team1Id,
      status: 'REVIEWED',
      reason: reviewReason,
    });

    expect(review.status).toBe(IncidentReviewStatus.REVIEWED);
    expect(review.reason).toBe(reviewReason);
    expect(review.reviewedBy.id).toBe(coord1Ctx.user.id);

    // Verify persistence in ActivityIncidentReview
    const dbReview = await prisma.activityIncidentReview.findUnique({
      where: { roundId_teamId: { roundId: round1Id, teamId: team1Id } },
    });
    expect(dbReview?.status).toBe(IncidentReviewStatus.REVIEWED);
    expect(dbReview?.reason).toBe(reviewReason);

    // Verify cryptographic audit log entry was appended
    const auditRow = await prisma.auditLog.findFirst({
      where: {
        action: 'REVIEW_ACTIVITY_INCIDENT',
        targetId: review.id,
      },
      orderBy: { sequenceNumber: 'desc' },
    });
    expect(auditRow).toBeDefined();
    expect(auditRow?.userId).toBe(coord1Ctx.user.id);
    expect(auditRow?.entryHash).toBeDefined();
    expect(auditRow?.previousLogHash).toBeDefined();
  });

  it('19. Coordinator can update determination to DISMISSED with updated audit record', async () => {
    const dismissReason = 'Dismissed: Technical network reconnection artifact verified by IT.';
    const review = await ActivityMonitoringDAL.reviewIncident(coord1Ctx, {
      roundId: round1Id,
      teamId: team1Id,
      status: 'DISMISSED',
      reason: dismissReason,
    });

    expect(review.status).toBe(IncidentReviewStatus.DISMISSED);

    // Verify filtered overview
    const dismissedOverview = await ActivityMonitoringDAL.getRoundIncidentOverview(coord1Ctx, round1Id, {
      status: IncidentReviewStatus.DISMISSED,
    });
    expect(dismissedOverview.incidents.length).toBe(1);
    expect(dismissedOverview.incidents[0].team.id).toBe(team1Id);
  });

  // =========================================================================
  // 10. Round Monitoring Configuration
  // =========================================================================
  it('20. Coordinator can configure monitoring enabled toggle and threshold with audit log', async () => {
    // Validate threshold out of bounds (0 or > 100)
    await expect(
      ActivityMonitoringDAL.configureRoundMonitoring(coord1Ctx, round1Id, {
        enabled: true,
        threshold: 0,
      })
    ).rejects.toThrow(/between 1 and 100/i);

    await expect(
      ActivityMonitoringDAL.configureRoundMonitoring(coord1Ctx, round1Id, {
        enabled: true,
        threshold: 101,
      })
    ).rejects.toThrow(/between 1 and 100/i);

    // Update threshold to 5
    const res = await ActivityMonitoringDAL.configureRoundMonitoring(coord1Ctx, round1Id, {
      enabled: true,
      threshold: 5,
    });
    expect(res.monitoringThreshold).toBe(5);

    const updatedRound = await prisma.round.findUnique({ where: { id: round1Id } });
    expect(updatedRound?.monitoringThreshold).toBe(5);

    // Audit log check
    const auditConfig = await prisma.auditLog.findFirst({
      where: {
        action: 'UPDATE_ROUND_MONITORING_CONFIG',
        targetId: round1Id,
      },
      orderBy: { sequenceNumber: 'desc' },
    });
    expect(auditConfig).toBeDefined();
  });

  // =========================================================================
  // 11. Advisory Invariant: Zero Automatic Impact on Scoring or Qualification
  // =========================================================================
  it('21. Advisory Invariant: Telemetry flags and determinations NEVER modify scores, rankings, or qualification status', async () => {
    // Setup a rubric and submission for team 1 in round 1
    // Temporarily set round status to DRAFT to satisfy scoring rule and criterion immutability triggers
    await prisma.round.update({
      where: { id: round1Id },
      data: { status: RoundStatus.DRAFT },
    });

    const scoringRule = await prisma.scoringRuleVersion.create({
      data: {
        roundId: round1Id,
        versionNumber: 1,
        rubricName: 'Rubric for Round 1',
        criterionAggregation: CriterionAggregationType.SUM,
        judgeAggregation: JudgeAggregationType.AVERAGE,
        tieBreakerPolicy: TieBreakerPolicy.ALPHABETICAL_STRICT,
        requiredJudgeCount: 1,
        isActive: true,
        criteria: {
          create: [
            {
              name: 'Technical Depth',
              maxMarks: 100,
              weight: 1.0,
              orderIndex: 1,
            },
          ],
        },
      },
      include: { criteria: true },
    });

    // Restore round status to RELEASED
    await prisma.round.update({
      where: { id: round1Id },
      data: { status: RoundStatus.RELEASED },
    });

    const crit = scoringRule.criteria[0];

    // Assign judge1 to round and team1
    const jAssign = await prisma.judgeAssignment.create({
      data: {
        roomId: room1Id,
        roundId: round1Id,
        judgeId: judge1Id,
        weight: 1.0,
      },
    });

    await prisma.judgeTeamAssignment.create({
      data: {
        roomId: room1Id,
        judgeAssignmentId: jAssign.id,
        teamId: team1Id,
        status: JudgeAssignmentStatus.ACTIVE,
      },
    });

    // Create team submission
    const sub = await prisma.teamSubmission.create({
      data: {
        roomId: room1Id,
        roundId: round1Id,
        teamId: team1Id,
      },
    });

    const attempt = await prisma.uploadAttempt.create({
      data: {
        submissionId: sub.id,
        quarantineKey: `quarantine/${round1Id}-${team1Id}.bin`,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(50000000),
        clientIp: '127.0.0.1',
        expiresAtUtc: new Date(Date.now() + 3600000),
        status: UploadAttemptStatus.FINALIZED,
      },
    });

    const version = await prisma.submissionVersion.create({
      data: {
        submissionId: sub.id,
        uploadAttemptId: attempt.id,
        versionNumber: 1,
        acceptedObjectKey: `accepted/${round1Id}-${team1Id}.pdf`,
        acceptedVersionId: 'v1',
        fileName: 'solution.pdf',
        fileSizeBytes: BigInt(2048),
        mimeType: 'application/pdf',
        checksumSha256: 'a'.repeat(64),
        status: SubmissionVersionStatus.ACCEPTED,
        submittedAtUtc: new Date(),
      },
    });

    await prisma.teamSubmission.update({
      where: { id: sub.id },
      data: { currentVersionId: version.id },
    });

    // Create judge evaluation in DRAFT then SUBMITTED
    const evalRecord = await prisma.evaluation.create({
      data: {
        submissionVersionId: version.id,
        judgeId: judge1Id,
        scoringRuleVersionId: scoringRule.id,
        status: EvaluationStatus.DRAFT,
      },
    });

    await prisma.evaluationCriterionScore.create({
      data: {
        evaluationId: evalRecord.id,
        criterionId: crit.id,
        scoreAwarded: 88,
      },
    });

    await prisma.evaluation.update({
      where: { id: evalRecord.id },
      data: { status: EvaluationStatus.SUBMITTED },
    });

    // Calculate snapshot BEFORE further telemetry
    const snapshotBefore = await ScoringEngine.calculateRoundSnapshot(round1Id);
    const team1ScoreBefore = snapshotBefore.rankings.find((r) => r.teamId === team1Id)?.finalScore;
    expect(team1ScoreBefore).toBe(88);

    // Record multiple telemetry blur & hidden events (triggering NEEDS_REVIEW flag)
    for (let i = 0; i < 5; i++) {
      await ActivityMonitoringDAL.recordTelemetry(part1Ctx, {
        roundId: round1Id,
        eventType: 'WINDOW_BLUR',
      });
    }

    // Coordinator reviews and marks as REVIEWED with justification
    await ActivityMonitoringDAL.reviewIncident(coord1Ctx, {
      roundId: round1Id,
      teamId: team1Id,
      status: 'REVIEWED',
      reason: 'Flag investigated: score remains unaffected under zero-automatic-penalty policy.',
    });

    // Calculate snapshot AFTER telemetry & review
    const snapshotAfter = await ScoringEngine.calculateRoundSnapshot(round1Id);
    const team1ScoreAfter = snapshotAfter.rankings.find((r) => r.teamId === team1Id)?.finalScore;

    // Verify exact score equality: Zero score modifications occurred
    expect(team1ScoreAfter).toBe(team1ScoreBefore);
    expect(team1ScoreAfter).toBe(88);

    // Verify submission status remains ACCEPTED
    const finalSub = await prisma.teamSubmission.findUnique({
      where: { id: sub.id },
      include: { currentVersion: true },
    });
    expect(finalSub?.currentVersion?.status).toBe(SubmissionVersionStatus.ACCEPTED);
  });

  // =========================================================================
  // 12. Server Actions and API Route Integration
  // =========================================================================
  it('22. Server Actions return structured error when called without valid session cookie', async () => {
    const unauthTelemetry = await recordTelemetryAction({
      roundId: round1Id,
      eventType: 'WINDOW_BLUR',
    });
    expect(unauthTelemetry.success).toBe(false);
    expect(unauthTelemetry.error).toMatch(/Unauthorized|Authentication required|cookies/i);

    const unauthOverview = await getRoundIncidentOverviewAction(round1Id);
    expect(unauthOverview.success).toBe(false);
    expect(unauthOverview.error).toMatch(/Unauthorized|Authentication required|cookies/i);

    const unauthDetails = await getTeamIncidentDetailsAction(round1Id, team1Id);
    expect(unauthDetails.success).toBe(false);
    expect(unauthDetails.error).toMatch(/Unauthorized|Authentication required|cookies/i);

    const unauthReview = await reviewIncidentAction({
      roundId: round1Id,
      teamId: team1Id,
      status: 'REVIEWED',
      reason: 'Valid test reason',
    });
    expect(unauthReview.success).toBe(false);
    expect(unauthReview.error).toMatch(/Unauthorized|Authentication required|cookies/i);

    const unauthConfig = await configureRoundMonitoringAction(round1Id, {
      enabled: true,
      threshold: 3,
    });
    expect(unauthConfig.success).toBe(false);
    expect(unauthConfig.error).toMatch(/Unauthorized|Authentication required|cookies/i);
  });

  it('23. Telemetry API Route POST rejects unauthenticated requests and handles valid telemetry', async () => {
    const { POST } = await import('../../src/app/api/participant/telemetry/route');
    const { NextRequest } = await import('next/server');

    // 1. Unauthenticated POST -> 401
    const req1 = new NextRequest('http://localhost:3000/api/participant/telemetry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        roundId: round1Id,
        eventType: 'WINDOW_BLUR',
      }),
    });
    const res1 = await POST(req1);
    expect(res1.status).toBe(401);
    const body1 = await res1.json();
    expect(body1.success).toBe(false);

    // 2. Authenticated POST via session_token cookie -> 200
    const req2 = new NextRequest('http://localhost:3000/api/participant/telemetry', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        cookie: `session_token=${part1Token}`,
      },
      body: JSON.stringify({
        roundId: round1Id,
        eventType: 'WINDOW_FOCUS',
      }),
    });
    const res2 = await POST(req2);
    expect(res2.status).toBe(200);
    const body2 = await res2.json();
    expect(body2.success).toBe(true);
    expect(body2.data.eventType).toBe('WINDOW_FOCUS');

    // 3. Invalid JSON payload -> 400
    const req3 = new NextRequest('http://localhost:3000/api/participant/telemetry', {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain',
        cookie: `session_token=${part1Token}`,
      },
      body: 'invalid-non-json-content',
    });
    const res3 = await POST(req3);
    expect(res3.status).toBe(400);

    // 4. Disallowed event type -> 400
    const req4 = new NextRequest('http://localhost:3000/api/participant/telemetry', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        cookie: `session_token=${part1Token}`,
      },
      body: JSON.stringify({
        roundId: round1Id,
        eventType: 'KEYLOG',
      }),
    });
    const res4 = await POST(req4);
    expect(res4.status).toBe(400);
    const body4 = await res4.json();
    expect(body4.error).toMatch(/Disallowed telemetry event type/i);
  });
});
