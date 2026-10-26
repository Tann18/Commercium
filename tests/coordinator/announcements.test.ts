import { describe, it, expect, beforeAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { AnnouncementDAL } from '../../src/server/dal/announcement';
import { SessionResolver } from '../../src/server/dal/session-resolver';
import {
  createAnnouncementDraftAction,
  updateAnnouncementDraftAction,
  publishAnnouncementAction,
  archiveAnnouncementAction,
  listCoordinatorAnnouncementsAction,
  listParticipantAnnouncementsAction,
} from '../../src/app/actions/announcements';
import { GET as coordGetApi, POST as coordPostApi } from '../../src/app/api/coordinator/announcements/route';
import { GET as partGetApi } from '../../src/app/api/participant/announcements/route';
import { NextRequest } from 'next/server';
import {
  SessionContext,
  AuthorizationError,
  NotFoundError,
  ValidationError,
  ConflictError,
} from '../../src/server/dal/types';
import {
  Role,
  RoundStatus,
  AnnouncementStatus,
} from '@prisma/client';

describe('Official Announcements End-to-End Test Suite', () => {
  // Session contexts
  let adminCtx: SessionContext;
  let coord1Ctx: SessionContext; // Assigned to Room 1
  let coord2Ctx: SessionContext; // Assigned to Room 2
  let judgeCtx: SessionContext;
  let part1Ctx: SessionContext; // In Team 1 (Room 1)
  let part2Ctx: SessionContext; // In Team 2 (Room 2)

  const adminToken = 's_admin_ann_tok';
  const coord1Token = 's_coord1_ann_tok';
  const coord2Token = 's_coord2_ann_tok';
  const judgeToken = 's_judge_ann_tok';
  const part1Token = 's_part1_ann_tok';
  const part2Token = 's_part2_ann_tok';

  // Room 1 IDs
  let room1Id: string;
  let round1Id: string;
  let round2Id: string;
  let team1Id: string;

  // Room 2 IDs (for isolation verification)
  let room2Id: string;
  let roundBetaId: string;
  let team2Id: string;

  beforeAll(async () => {
    await truncateDatabase();

    // 1. Create Users & Sessions
    const adminUser = await prisma.user.create({
      data: { username: 'admin_ann@test.com', passwordHash: 'h', role: Role.ADMIN, fullName: 'Platform Administrator' },
    });
    await prisma.session.create({
      data: {
        id: 'sess_admin_ann',
        tokenHash: SessionResolver.hashToken(adminToken),
        userId: adminUser.id,
        ipAddress: '127.0.0.1',
        userAgent: 'vitest',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    adminCtx = {
      user: { id: adminUser.id, username: adminUser.username, role: adminUser.role, fullName: adminUser.fullName, isActive: true },
      session: { id: 'sess_admin_ann', userId: adminUser.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '127.0.0.1', userAgent: 'vitest' },
    };

    const coord1User = await prisma.user.create({
      data: { username: 'coord1_ann@test.com', passwordHash: 'h', role: Role.COORDINATOR, fullName: 'Coordinator Alpha' },
    });
    await prisma.session.create({
      data: {
        id: 'sess_coord1_ann',
        tokenHash: SessionResolver.hashToken(coord1Token),
        userId: coord1User.id,
        ipAddress: '127.0.0.1',
        userAgent: 'vitest',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    coord1Ctx = {
      user: { id: coord1User.id, username: coord1User.username, role: coord1User.role, fullName: coord1User.fullName, isActive: true },
      session: { id: 'sess_coord1_ann', userId: coord1User.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '127.0.0.1', userAgent: 'vitest' },
    };

    const coord2User = await prisma.user.create({
      data: { username: 'coord2_ann@test.com', passwordHash: 'h', role: Role.COORDINATOR, fullName: 'Coordinator Beta' },
    });
    await prisma.session.create({
      data: {
        id: 'sess_coord2_ann',
        tokenHash: SessionResolver.hashToken(coord2Token),
        userId: coord2User.id,
        ipAddress: '127.0.0.1',
        userAgent: 'vitest',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    coord2Ctx = {
      user: { id: coord2User.id, username: coord2User.username, role: coord2User.role, fullName: coord2User.fullName, isActive: true },
      session: { id: 'sess_coord2_ann', userId: coord2User.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '127.0.0.1', userAgent: 'vitest' },
    };

    const judgeUser = await prisma.user.create({
      data: { username: 'judge_ann@test.com', passwordHash: 'h', role: Role.JUDGE, fullName: 'Judge Evaluator' },
    });
    await prisma.session.create({
      data: {
        id: 'sess_judge_ann',
        tokenHash: SessionResolver.hashToken(judgeToken),
        userId: judgeUser.id,
        ipAddress: '127.0.0.1',
        userAgent: 'vitest',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    judgeCtx = {
      user: { id: judgeUser.id, username: judgeUser.username, role: judgeUser.role, fullName: judgeUser.fullName, isActive: true },
      session: { id: 'sess_judge_ann', userId: judgeUser.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '127.0.0.1', userAgent: 'vitest' },
    };

    const part1User = await prisma.user.create({
      data: { username: 'part1_ann@test.com', passwordHash: 'h', role: Role.PARTICIPANT, fullName: 'Participant One' },
    });
    await prisma.session.create({
      data: {
        id: 'sess_part1_ann',
        tokenHash: SessionResolver.hashToken(part1Token),
        userId: part1User.id,
        ipAddress: '127.0.0.1',
        userAgent: 'vitest',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    part1Ctx = {
      user: { id: part1User.id, username: part1User.username, role: part1User.role, fullName: part1User.fullName, isActive: true },
      session: { id: 'sess_part1_ann', userId: part1User.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '127.0.0.1', userAgent: 'vitest' },
    };

    const part2User = await prisma.user.create({
      data: { username: 'part2_ann@test.com', passwordHash: 'h', role: Role.PARTICIPANT, fullName: 'Participant Two' },
    });
    await prisma.session.create({
      data: {
        id: 'sess_part2_ann',
        tokenHash: SessionResolver.hashToken(part2Token),
        userId: part2User.id,
        ipAddress: '127.0.0.1',
        userAgent: 'vitest',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    part2Ctx = {
      user: { id: part2User.id, username: part2User.username, role: part2User.role, fullName: part2User.fullName, isActive: true },
      session: { id: 'sess_part2_ann', userId: part2User.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '127.0.0.1', userAgent: 'vitest' },
    };

    // 2. Create Event, Rooms & Coordinators
    const event = await prisma.event.create({
      data: {
        name: 'Annual Collegiate Hackathon 2026',
        startDateUtc: new Date(Date.now() - 3600000),
        endDateUtc: new Date(Date.now() + 86400000),
      },
    });

    const room1 = await prisma.eventRoom.create({
      data: { eventId: event.id, name: 'Room Alpha' },
    });
    room1Id = room1.id;

    const room2 = await prisma.eventRoom.create({
      data: { eventId: event.id, name: 'Room Beta' },
    });
    room2Id = room2.id;

    // Assign coord1 -> room1, coord2 -> room2
    await prisma.coordinatorAssignment.create({
      data: { roomId: room1Id, userId: coord1User.id },
    });
    await prisma.coordinatorAssignment.create({
      data: { roomId: room2Id, userId: coord2User.id },
    });

    // 3. Create Teams and Members
    const team1 = await prisma.team.create({
      data: { roomId: room1Id, teamCode: 'TEAM-ALPHA-1', teamName: 'Alpha Innovators' },
    });
    team1Id = team1.id;
    await prisma.teamMember.create({
      data: { teamId: team1Id, userId: part1User.id, roleInTeam: 'LEADER' },
    });

    const team2 = await prisma.team.create({
      data: { roomId: room2Id, teamCode: 'TEAM-BETA-1', teamName: 'Beta Titans' },
    });
    team2Id = team2.id;
    await prisma.teamMember.create({
      data: { teamId: team2Id, userId: part2User.id, roleInTeam: 'LEADER' },
    });

    // 4. Create Rounds
    const round1 = await prisma.round.create({
      data: {
        roomId: room1Id,
        roundNumber: 1,
        title: 'Alpha Preliminary Round',
        scheduledReleaseUtc: new Date(Date.now() - 7200000),
        deadlineUtc: new Date(Date.now() + 3600000),
        status: RoundStatus.RELEASED,
        allowedMimeTypes: ['application/pdf'],
      },
    });
    round1Id = round1.id;

    const round2 = await prisma.round.create({
      data: {
        roomId: room1Id,
        roundNumber: 2,
        title: 'Alpha Championship Round',
        scheduledReleaseUtc: new Date(Date.now() + 86400000),
        deadlineUtc: new Date(Date.now() + 172800000),
        status: RoundStatus.DRAFT,
        allowedMimeTypes: ['application/pdf'],
      },
    });
    round2Id = round2.id;

    const roundBeta = await prisma.round.create({
      data: {
        roomId: room2Id,
        roundNumber: 1,
        title: 'Beta Qualifier Round',
        scheduledReleaseUtc: new Date(Date.now() - 7200000),
        deadlineUtc: new Date(Date.now() + 3600000),
        status: RoundStatus.RELEASED,
        allowedMimeTypes: ['application/pdf'],
      },
    });
    roundBetaId = roundBeta.id;
  });

  // 1. Authorized coordinator creates a draft
  it('1. Authorized coordinator can create an announcement draft for their assigned room', async () => {
    const draft = await AnnouncementDAL.createDraft(coord1Ctx, {
      title: 'Welcome to Room Alpha Preliminaries',
      body: 'Please review the case study guidelines carefully before submitting your solutions.',
      roomId: room1Id,
    });

    expect(draft.id).toBeDefined();
    expect(draft.title).toBe('Welcome to Room Alpha Preliminaries');
    expect(draft.status).toBe(AnnouncementStatus.DRAFT);
    expect(draft.authorUserId).toBe(coord1Ctx.user.id);
    expect(draft.roomId).toBe(room1Id);
    expect(draft.roundId).toBeNull();
    expect(draft.publishedAtUtc).toBeNull();
  });

  // 2. Coordinator cannot publish or create to an unauthorized room
  it('2. Coordinator cannot create or publish announcements for an unassigned room', async () => {
    // coord1 tries to target room2
    await expect(
      AnnouncementDAL.createDraft(coord1Ctx, {
        title: 'Intrusion Attempt in Beta',
        body: 'Unauthorized announcement text for Room Beta.',
        roomId: room2Id,
      })
    ).rejects.toThrow(AuthorizationError);

    // Create a draft in room2 using coord2
    const betaDraft = await AnnouncementDAL.createDraft(coord2Ctx, {
      title: 'Official Room Beta Instructions',
      body: 'Authorized communication for Room Beta teams only.',
      roomId: room2Id,
    });

    // coord1 tries to publish coord2's draft
    await expect(
      AnnouncementDAL.publishAnnouncement(coord1Ctx, betaDraft.id)
    ).rejects.toThrow(AuthorizationError);
  });

  // 3. Admin permissions follow existing authorization conventions
  it('3. Admin can create global announcements and announcements for any room or round', async () => {
    // Global announcement
    const globalDraft = await AnnouncementDAL.createDraft(adminCtx, {
      title: 'Global Platform Update: System Maintenance Complete',
      body: 'All teams across all rooms can now access their competition desks without disruption.',
      roomId: null,
      roundId: null,
    });
    expect(globalDraft.id).toBeDefined();
    expect(globalDraft.roomId).toBeNull();

    // Publish global announcement
    const globalPublished = await AnnouncementDAL.publishAnnouncement(adminCtx, globalDraft.id);
    expect(globalPublished.status).toBe(AnnouncementStatus.PUBLISHED);
    expect(globalPublished.publishedAtUtc).not.toBeNull();
    expect(globalPublished.publishedByUserId).toBe(adminCtx.user.id);

    // Admin can also target room2
    const adminRoom2Draft = await AnnouncementDAL.createDraft(adminCtx, {
      title: 'Administrative Announcement for Room Beta',
      body: 'Room Beta judges will join the evaluation queue shortly.',
      roomId: room2Id,
    });
    expect(adminRoom2Draft.roomId).toBe(room2Id);
  });

  // 4. Draft announcements are invisible to participants
  it('4. Draft announcements remain strictly invisible to participants', async () => {
    const draft = await AnnouncementDAL.createDraft(coord1Ctx, {
      title: 'Unpublished Draft Alpha Notice',
      body: 'This draft message is pending coordinator approval and should not be seen.',
      roomId: room1Id,
    });

    const feed = await AnnouncementDAL.listParticipantAnnouncements(part1Ctx);
    const found = feed.find((a) => a.id === draft.id);
    expect(found).toBeUndefined();
  });

  // 5. Published global announcements are visible to authorized participants
  it('5. Published global announcements are visible to participants across all rooms', async () => {
    const feed1 = await AnnouncementDAL.listParticipantAnnouncements(part1Ctx);
    const feed2 = await AnnouncementDAL.listParticipantAnnouncements(part2Ctx);

    const globalNotice1 = feed1.find((a) => a.title.includes('Global Platform Update'));
    const globalNotice2 = feed2.find((a) => a.title.includes('Global Platform Update'));

    expect(globalNotice1).toBeDefined();
    expect(globalNotice1?.scopeType).toBe('GLOBAL');
    expect(globalNotice2).toBeDefined();
    expect(globalNotice2?.scopeType).toBe('GLOBAL');
  });

  // 6. Room-specific announcements are isolated correctly
  it('6. Room-specific announcements are strictly isolated to teams in that room', async () => {
    const alphaDraft = await AnnouncementDAL.createDraft(coord1Ctx, {
      title: 'Room Alpha Only: Room Logistics',
      body: 'Lunch boxes will be provided in Room Alpha lounge area.',
      roomId: room1Id,
    });
    await AnnouncementDAL.publishAnnouncement(coord1Ctx, alphaDraft.id);

    // Participant in Room 1 must see it
    const feed1 = await AnnouncementDAL.listParticipantAnnouncements(part1Ctx);
    const alphaNoticeInFeed1 = feed1.find((a) => a.id === alphaDraft.id);
    expect(alphaNoticeInFeed1).toBeDefined();
    expect(alphaNoticeInFeed1?.scopeType).toBe('ROOM');
    expect(alphaNoticeInFeed1?.roomName).toBe('Room Alpha');

    // Participant in Room 2 MUST NOT see it
    const feed2 = await AnnouncementDAL.listParticipantAnnouncements(part2Ctx);
    const alphaNoticeInFeed2 = feed2.find((a) => a.id === alphaDraft.id);
    expect(alphaNoticeInFeed2).toBeUndefined();
  });

  // 7. Round-specific announcements are scoped to eligible teams
  it('7. Round-specific announcements correctly link to round and room scope', async () => {
    const round1Draft = await AnnouncementDAL.createDraft(coord1Ctx, {
      title: 'Round 1 Submission Clarification',
      body: 'Clarification on rubric criterion 2: data visualizations may be submitted in appendix.',
      roomId: room1Id,
      roundId: round1Id,
    });
    await AnnouncementDAL.publishAnnouncement(coord1Ctx, round1Draft.id);

    const feed1 = await AnnouncementDAL.listParticipantAnnouncements(part1Ctx);
    const roundNotice = feed1.find((a) => a.id === round1Draft.id);
    expect(roundNotice).toBeDefined();
    expect(roundNotice?.scopeType).toBe('ROUND');
    expect(roundNotice?.roundNumber).toBe(1);
    expect(roundNotice?.roundTitle).toBe('Alpha Preliminary Round');

    // Participant 2 (in Room 2) cannot see Room 1 Round 1 notice
    const feed2 = await AnnouncementDAL.listParticipantAnnouncements(part2Ctx);
    expect(feed2.find((a) => a.id === round1Draft.id)).toBeUndefined();
  });

  // 8. Participants cannot retrieve announcements for unrelated rooms
  it('8. Participants cannot retrieve private announcements from unrelated rooms under any flag', async () => {
    // Room 2 announcement published
    const betaDraft = await AnnouncementDAL.createDraft(coord2Ctx, {
      title: 'Room Beta Confidential Notice',
      body: 'Special rules apply to Room Beta hardware challenges.',
      roomId: room2Id,
    });
    await AnnouncementDAL.publishAnnouncement(coord2Ctx, betaDraft.id);

    // Participant 1 querying with includeArchived: true
    const feed1 = await AnnouncementDAL.listParticipantAnnouncements(part1Ctx, { includeArchived: true });
    const betaInFeed1 = feed1.find((a) => a.id === betaDraft.id);
    expect(betaInFeed1).toBeUndefined();

    // Verify Participant 2 does see it
    const feed2 = await AnnouncementDAL.listParticipantAnnouncements(part2Ctx);
    const betaInFeed2 = feed2.find((a) => a.id === betaDraft.id);
    expect(betaInFeed2).toBeDefined();
  });

  // 9. Invalid or excessive content is rejected
  it('9. Validation rejects invalid titles, empty bodies, and mismatched scopes', async () => {
    // Title too short (< 3 chars)
    await expect(
      AnnouncementDAL.createDraft(coord1Ctx, {
        title: 'No',
        body: 'Valid length body for testing title rejection.',
        roomId: room1Id,
      })
    ).rejects.toThrow(ValidationError);

    // Title too long (> 200 chars)
    await expect(
      AnnouncementDAL.createDraft(coord1Ctx, {
        title: 'A'.repeat(201),
        body: 'Valid length body for testing title rejection.',
        roomId: room1Id,
      })
    ).rejects.toThrow(ValidationError);

    // Body too short (< 10 chars)
    await expect(
      AnnouncementDAL.createDraft(coord1Ctx, {
        title: 'Valid Announcement Title',
        body: 'Too short',
        roomId: room1Id,
      })
    ).rejects.toThrow(ValidationError);

    // Round specified without Room
    await expect(
      AnnouncementDAL.createDraft(adminCtx, {
        title: 'Missing Room Error Case',
        body: 'This announcement tries to specify a roundId without specifying a roomId.',
        roomId: null,
        roundId: round1Id,
      })
    ).rejects.toThrow(ValidationError);

    // Round does not belong to Room
    await expect(
      AnnouncementDAL.createDraft(adminCtx, {
        title: 'Mismatched Round Error Case',
        body: 'This announcement pairs Room 1 with Room 2 Round Beta.',
        roomId: room1Id,
        roundId: roundBetaId,
      })
    ).rejects.toThrow(ValidationError);
  });

  // 10. Publication transitions and timestamps are recorded correctly
  it('10. Publication transitions record exact publisher identity and timestamp', async () => {
    const draft = await AnnouncementDAL.createDraft(coord1Ctx, {
      title: 'Timestamp & Publisher Audit Verification',
      body: 'Testing that publication metadata is stamped monotonically.',
      roomId: room1Id,
    });

    const before = Date.now();
    const published = await AnnouncementDAL.publishAnnouncement(coord1Ctx, draft.id);
    const after = Date.now();

    expect(published.status).toBe(AnnouncementStatus.PUBLISHED);
    expect(published.publishedByUserId).toBe(coord1Ctx.user.id);
    expect(published.publishedAtUtc).not.toBeNull();
    const pubTime = new Date(published.publishedAtUtc!).getTime();
    expect(pubTime).toBeGreaterThanOrEqual(before);
    expect(pubTime).toBeLessThanOrEqual(after + 1000);
  });

  // 11. Archived and superseded communication is handled consistently
  it('11. Archived announcements remain in audit history and hide from normal feeds', async () => {
    const ann = await AnnouncementDAL.createDraft(coord1Ctx, {
      title: 'Temporary Notice To Be Archived',
      body: 'This announcement is temporary and will be archived shortly.',
      roomId: room1Id,
    });
    await AnnouncementDAL.publishAnnouncement(coord1Ctx, ann.id);

    // Archive it
    const archived = await AnnouncementDAL.archiveAnnouncement(coord1Ctx, ann.id, 'Superseded by schedule fix');
    expect(archived.status).toBe(AnnouncementStatus.ARCHIVED);
    expect(archived.archivedAtUtc).not.toBeNull();
    expect(archived.archivedByUserId).toBe(coord1Ctx.user.id);

    // By default, participant feed hides archived announcements
    const defaultFeed = await AnnouncementDAL.listParticipantAnnouncements(part1Ctx);
    expect(defaultFeed.find((a) => a.id === ann.id)).toBeUndefined();

    // When includeArchived is requested, archived announcement is returned
    const archivedFeed = await AnnouncementDAL.listParticipantAnnouncements(part1Ctx, { includeArchived: true });
    const found = archivedFeed.find((a) => a.id === ann.id);
    expect(found).toBeDefined();
    expect(found?.status).toBe(AnnouncementStatus.ARCHIVED);

    // Cannot re-publish an archived announcement
    await expect(
      AnnouncementDAL.publishAnnouncement(coord1Ctx, ann.id)
    ).rejects.toThrow(ConflictError);

    // Cannot edit an archived announcement
    await expect(
      AnnouncementDAL.updateDraft(coord1Ctx, ann.id, { title: 'New Title' })
    ).rejects.toThrow(ConflictError);
  });

  // 12. Audit logging records consequential actions
  it('12. Consequential announcement actions append cryptographically chained audit log entries', async () => {
    const draft = await AnnouncementDAL.createDraft(coord1Ctx, {
      title: 'Cryptographic Audit Trail Test',
      body: 'Verifying that audit entries are recorded with actor, action, and payload.',
      roomId: room1Id,
    });

    await AnnouncementDAL.publishAnnouncement(coord1Ctx, draft.id);
    await AnnouncementDAL.archiveAnnouncement(coord1Ctx, draft.id, 'Archived for audit verification');

    // Inspect AuditLog entries for this Announcement
    const logs = await prisma.auditLog.findMany({
      where: { targetId: draft.id, targetEntity: 'Announcement' },
      orderBy: { sequenceNumber: 'asc' },
    });

    expect(logs.length).toBeGreaterThanOrEqual(3);
    const actions = logs.map((l) => l.action);
    expect(actions).toContain('CREATE_ANNOUNCEMENT_DRAFT');
    expect(actions).toContain('PUBLISH_ANNOUNCEMENT');
    expect(actions).toContain('ARCHIVE_ANNOUNCEMENT');

    for (const log of logs) {
      expect(log.actorRole).toBe(Role.COORDINATOR);
      expect(log.userId).toBe(coord1Ctx.user.id);
      expect(log.actorUsername).toBe(coord1Ctx.user.username);
      expect(log.entryHash).toBeDefined();
    }
  });

  // 13. Concurrent publication or retry attempts do not duplicate records
  it('13. Concurrent or repeated publication is idempotent and does not produce duplicate records', async () => {
    const draft = await AnnouncementDAL.createDraft(coord1Ctx, {
      title: 'Idempotent Publication Verification',
      body: 'Ensuring retry storm does not duplicate publication or corrupt state.',
      roomId: room1Id,
    });

    // Run 5 concurrent publish attempts
    const results = await Promise.all([
      AnnouncementDAL.publishAnnouncement(coord1Ctx, draft.id),
      AnnouncementDAL.publishAnnouncement(coord1Ctx, draft.id),
      AnnouncementDAL.publishAnnouncement(coord1Ctx, draft.id),
      AnnouncementDAL.publishAnnouncement(coord1Ctx, draft.id),
      AnnouncementDAL.publishAnnouncement(coord1Ctx, draft.id),
    ]);

    for (const res of results) {
      expect(res.status).toBe(AnnouncementStatus.PUBLISHED);
      expect(res.id).toBe(draft.id);
    }

    // Verify database row is unique and still single record
    const count = await prisma.announcement.count({
      where: { id: draft.id },
    });
    expect(count).toBe(1);
  });

  // 14. Scheduled announcements remain hidden until released
  it('14. Scheduled announcements are invisible until their scheduled release time arrives', async () => {
    const futureDate = new Date(Date.now() + 3600000); // 1 hour in the future

    const scheduledDraft = await AnnouncementDAL.createDraft(coord1Ctx, {
      title: 'Future Scheduled Release Announcement',
      body: 'This message should not be visible to participants until 1 hour from now.',
      roomId: room1Id,
      scheduledForUtc: futureDate,
    });
    await AnnouncementDAL.publishAnnouncement(coord1Ctx, scheduledDraft.id);

    // Participant in Room 1 queries feed
    const feedNow = await AnnouncementDAL.listParticipantAnnouncements(part1Ctx);
    expect(feedNow.find((a) => a.id === scheduledDraft.id)).toBeUndefined();

    // Coordinator DOES see it in their coordinator list
    const coordList = await AnnouncementDAL.listCoordinatorAnnouncements(coord1Ctx, { roomId: room1Id });
    const coordItem = coordList.find((a) => a.id === scheduledDraft.id);
    expect(coordItem).toBeDefined();
    expect(coordItem?.scheduledForUtc).not.toBeNull();
  });

  // 15. Server Actions, API routes, and existing platform invariants do not regress
  it('15. Server actions and REST route endpoints respond correctly with authorized data', async () => {
    // 15.1 Coordinator REST GET endpoint
    const req1 = new NextRequest('http://localhost:3000/api/coordinator/announcements?roomId=' + room1Id, {
      headers: { cookie: `session_token=${coord1Token}` },
    });
    const res1 = await coordGetApi(req1);
    expect(res1.status).toBe(200);
    const json1 = await res1.json();
    expect(json1.success).toBe(true);
    expect(Array.isArray(json1.data)).toBe(true);

    // 15.2 Coordinator REST POST endpoint (Create draft)
    const req2 = new NextRequest('http://localhost:3000/api/coordinator/announcements', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: `session_token=${coord1Token}` },
      body: JSON.stringify({
        title: 'REST API Created Announcement Draft',
        body: 'Testing creation via coordinator REST route handler.',
        roomId: room1Id,
      }),
    });
    const res2 = await coordPostApi(req2);
    expect(res2.status).toBe(200);
    const json2 = await res2.json();
    expect(json2.success).toBe(true);
    expect(json2.data.title).toBe('REST API Created Announcement Draft');

    // 15.3 Participant REST GET endpoint
    const req3 = new NextRequest('http://localhost:3000/api/participant/announcements', {
      headers: { cookie: `session_token=${part1Token}` },
    });
    const res3 = await partGetApi(req3);
    expect(res3.status).toBe(200);
    const json3 = await res3.json();
    expect(json3.success).toBe(true);
    expect(Array.isArray(json3.data)).toBe(true);

    // 15.4 Unauthorized Role rejection (Judge cannot create announcements)
    await expect(
      AnnouncementDAL.createDraft(judgeCtx, {
        title: 'Judge Announcement Attempt',
        body: 'Judges should not be permitted to create official announcements.',
        roomId: room1Id,
      })
    ).rejects.toThrow(AuthorizationError);

    // 15.5 Participant cannot create announcements
    await expect(
      AnnouncementDAL.createDraft(part1Ctx, {
        title: 'Participant Announcement Attempt',
        body: 'Participants should not be permitted to create official announcements.',
        roomId: room1Id,
      })
    ).rejects.toThrow(AuthorizationError);
  });
});
