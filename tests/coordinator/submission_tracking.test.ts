import { describe, it, expect, beforeAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { SubmissionDAL } from '../../src/server/dal/submission';
import { SessionResolver } from '../../src/server/dal/session-resolver';
import { listRoundSubmissionsAction } from '../../src/app/actions/submissions';
import { GET as listSubmissionsApi } from '../../src/app/api/coordinator/submissions/route';
import { NextRequest } from 'next/server';
import {
  SessionContext,
  AuthorizationError,
  NotFoundError,
  AuthenticationError,
} from '../../src/server/dal/types';
import {
  Role,
  RoundStatus,
  UploadAttemptStatus,
  SubmissionVersionStatus,
} from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';

describe('Coordinator: Real Room-Scoped Submission Tracking End-to-End', () => {
  // Session contexts
  let adminCtx: SessionContext;
  let coord1Ctx: SessionContext; // Assigned to Room 1
  let coord2Ctx: SessionContext; // Assigned to Room 2
  let judgeCtx: SessionContext;
  let participantCtx: SessionContext;

  const adminToken = 's_admin_coord_track_tok';
  const coord1Token = 's_coord1_room1_track_tok';
  const coord2Token = 's_coord2_room2_track_tok';
  const judgeToken = 's_judge_track_tok';
  const participantToken = 's_part_track_tok';

  // Room 1 IDs
  let room1Id: string;
  let round1Id: string;
  let team1OnTimeId: string;
  let team2LateId: string;
  let team3PendingId: string;
  let team4MissingId: string;

  // Room 2 IDs (for isolation testing)
  let room2Id: string;
  let round2Id: string;
  let room2TeamId: string;

  // Deadline for Round 1: fixed reference
  const baseNow = Date.now();
  const deadlineUtc = new Date(baseNow - 30 * 60 * 1000); // 30 minutes ago

  beforeAll(async () => {
    await truncateDatabase();

    // 1. Create Users & Sessions
    const adminUser = await prisma.user.create({
      data: { username: 'admin_coord_track@test.com', passwordHash: 'h', role: Role.ADMIN, fullName: 'Super Admin' },
    });
    await prisma.session.create({
      data: {
        id: 'sess_admin_ct',
        tokenHash: SessionResolver.hashToken(adminToken),
        userId: adminUser.id,
        ipAddress: '127.0.0.1',
        userAgent: 'vitest',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    adminCtx = {
      user: { id: adminUser.id, username: adminUser.username, role: adminUser.role, fullName: adminUser.fullName, isActive: true },
      session: { id: 'sess_admin_ct', userId: adminUser.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '127.0.0.1', userAgent: 'vitest' },
    };

    const coord1User = await prisma.user.create({
      data: { username: 'coord1_room1@test.com', passwordHash: 'h', role: Role.COORDINATOR, fullName: 'Coordinator Room 1' },
    });
    await prisma.session.create({
      data: {
        id: 'sess_coord1_ct',
        tokenHash: SessionResolver.hashToken(coord1Token),
        userId: coord1User.id,
        ipAddress: '127.0.0.1',
        userAgent: 'vitest',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    coord1Ctx = {
      user: { id: coord1User.id, username: coord1User.username, role: coord1User.role, fullName: coord1User.fullName, isActive: true },
      session: { id: 'sess_coord1_ct', userId: coord1User.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '127.0.0.1', userAgent: 'vitest' },
    };

    const coord2User = await prisma.user.create({
      data: { username: 'coord2_room2@test.com', passwordHash: 'h', role: Role.COORDINATOR, fullName: 'Coordinator Room 2' },
    });
    await prisma.session.create({
      data: {
        id: 'sess_coord2_ct',
        tokenHash: SessionResolver.hashToken(coord2Token),
        userId: coord2User.id,
        ipAddress: '127.0.0.1',
        userAgent: 'vitest',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    coord2Ctx = {
      user: { id: coord2User.id, username: coord2User.username, role: coord2User.role, fullName: coord2User.fullName, isActive: true },
      session: { id: 'sess_coord2_ct', userId: coord2User.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '127.0.0.1', userAgent: 'vitest' },
    };

    const judgeUser = await prisma.user.create({
      data: { username: 'judge_coord_track@test.com', passwordHash: 'h', role: Role.JUDGE, fullName: 'Evaluator Judge' },
    });
    await prisma.session.create({
      data: {
        id: 'sess_judge_ct',
        tokenHash: SessionResolver.hashToken(judgeToken),
        userId: judgeUser.id,
        ipAddress: '127.0.0.1',
        userAgent: 'vitest',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    judgeCtx = {
      user: { id: judgeUser.id, username: judgeUser.username, role: judgeUser.role, fullName: judgeUser.fullName, isActive: true },
      session: { id: 'sess_judge_ct', userId: judgeUser.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '127.0.0.1', userAgent: 'vitest' },
    };

    const partUser = await prisma.user.create({
      data: { username: 'part_coord_track@test.com', passwordHash: 'h', role: Role.PARTICIPANT, fullName: 'Contestant' },
    });
    await prisma.session.create({
      data: {
        id: 'sess_part_ct',
        tokenHash: SessionResolver.hashToken(participantToken),
        userId: partUser.id,
        ipAddress: '127.0.0.1',
        userAgent: 'vitest',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    participantCtx = {
      user: { id: partUser.id, username: partUser.username, role: partUser.role, fullName: partUser.fullName, isActive: true },
      session: { id: 'sess_part_ct', userId: partUser.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '127.0.0.1', userAgent: 'vitest' },
    };

    // 2. Event and Event Rooms
    const event = await prisma.event.create({
      data: {
        name: 'Collegiate Championship Track',
        startDateUtc: new Date(Date.now() - 3600000),
        endDateUtc: new Date(Date.now() + 86400000),
      },
    });

    const room1 = await prisma.eventRoom.create({
      data: { eventId: event.id, name: 'Arena Alpha' },
    });
    room1Id = room1.id;

    const room2 = await prisma.eventRoom.create({
      data: { eventId: event.id, name: 'Arena Beta' },
    });
    room2Id = room2.id;

    // Assign coordinators to rooms
    await prisma.coordinatorAssignment.create({
      data: { roomId: room1.id, userId: coord1User.id },
    });
    await prisma.coordinatorAssignment.create({
      data: { roomId: room2.id, userId: coord2User.id },
    });

    // 3. Rounds
    const round1 = await prisma.round.create({
      data: {
        roomId: room1.id,
        roundNumber: 1,
        title: 'Algorithmic Systems Sprint',
        status: RoundStatus.RELEASED,
        scheduledReleaseUtc: new Date(baseNow - 120 * 60 * 1000),
        deadlineUtc: deadlineUtc, // 30 minutes ago
        requiredJudgeCount: 1,
        weight: new Decimal('1.00'),
      },
    });
    round1Id = round1.id;

    const round2 = await prisma.round.create({
      data: {
        roomId: room2.id,
        roundNumber: 1,
        title: 'Arena Beta Sprint',
        status: RoundStatus.RELEASED,
        scheduledReleaseUtc: new Date(baseNow - 120 * 60 * 1000),
        deadlineUtc: deadlineUtc,
        requiredJudgeCount: 1,
        weight: new Decimal('1.00'),
      },
    });
    round2Id = round2.id;

    // 4. Teams in Room 1 (4 teams with different submission states)
    // Team 1: On-Time Accepted submission (submitted 10 mins before deadline)
    const t1 = await prisma.team.create({
      data: { roomId: room1.id, teamCode: 'TEAM-A01', teamName: 'Apex Algorithms' },
    });
    team1OnTimeId = t1.id;

    const sub1 = await prisma.teamSubmission.create({
      data: { roomId: room1.id, roundId: round1.id, teamId: t1.id },
    });
    const att1 = await prisma.uploadAttempt.create({
      data: {
        submissionId: sub1.id,
        quarantineKey: 'q/r1-t1.bin',
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(50000000),
        clientIp: '127.0.0.1',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });
    const onTimeTimestamp = new Date(deadlineUtc.getTime() - 10 * 60 * 1000); // 10m before deadline
    const sv1 = await prisma.submissionVersion.create({
      data: {
        submissionId: sub1.id,
        uploadAttemptId: att1.id,
        versionNumber: 1,
        acceptedObjectKey: 'acc/r1-t1-v1.pdf',
        acceptedVersionId: 'v1',
        fileName: 'apex_submission.pdf',
        fileSizeBytes: BigInt(2048),
        mimeType: 'application/pdf',
        checksumSha256: 'sha-apex-1',
        status: SubmissionVersionStatus.ACCEPTED,
        timelinessStatus: SubmissionVersionStatus.ACCEPTED,
        submittedAtUtc: onTimeTimestamp,
      },
    });
    await prisma.teamSubmission.update({
      where: { id: sub1.id },
      data: { currentVersionId: sv1.id },
    });

    // Team 2: Late submission (submitted 15 mins after deadline)
    const t2 = await prisma.team.create({
      data: { roomId: room1.id, teamCode: 'TEAM-A02', teamName: 'Byte Builders' },
    });
    team2LateId = t2.id;

    const sub2 = await prisma.teamSubmission.create({
      data: { roomId: room1.id, roundId: round1.id, teamId: t2.id },
    });
    const att2 = await prisma.uploadAttempt.create({
      data: {
        submissionId: sub2.id,
        quarantineKey: 'q/r1-t2.bin',
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(50000000),
        clientIp: '127.0.0.1',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });
    const lateTimestamp = new Date(deadlineUtc.getTime() + 15 * 60 * 1000); // 15m after deadline
    const sv2 = await prisma.submissionVersion.create({
      data: {
        submissionId: sub2.id,
        uploadAttemptId: att2.id,
        versionNumber: 1,
        acceptedObjectKey: 'acc/r1-t2-v1.pdf',
        acceptedVersionId: 'v2',
        fileName: 'byte_late_submission.pdf',
        fileSizeBytes: BigInt(4096),
        mimeType: 'application/pdf',
        checksumSha256: 'sha-byte-1',
        status: SubmissionVersionStatus.LATE,
        timelinessStatus: SubmissionVersionStatus.LATE,
        submittedAtUtc: lateTimestamp,
      },
    });
    await prisma.teamSubmission.update({
      where: { id: sub2.id },
      data: { currentVersionId: sv2.id },
    });

    // Team 3: Pending in-flight upload attempt (active reservation, no currentVersion yet)
    const t3 = await prisma.team.create({
      data: { roomId: room1.id, teamCode: 'TEAM-A03', teamName: 'Cyber Centurions' },
    });
    team3PendingId = t3.id;

    const sub3 = await prisma.teamSubmission.create({
      data: { roomId: room1.id, roundId: round1.id, teamId: t3.id },
    });
    await prisma.uploadAttempt.create({
      data: {
        submissionId: sub3.id,
        quarantineKey: 'q/r1-t3-inflight.bin',
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(50000000),
        status: UploadAttemptStatus.RESERVED,
        clientIp: '127.0.0.1',
        expiresAtUtc: new Date(Date.now() + 15 * 60 * 1000), // active, expires in 15m
      },
    });

    // Team 4: Missing submission (no submission or upload attempts)
    const t4 = await prisma.team.create({
      data: { roomId: room1.id, teamCode: 'TEAM-A04', teamName: 'Delta Devs' },
    });
    team4MissingId = t4.id;

    // 5. Team in Room 2 (for isolation check)
    const tRoom2 = await prisma.team.create({
      data: { roomId: room2.id, teamCode: 'TEAM-B01', teamName: 'Beta Pioneers' },
    });
    room2TeamId = tRoom2.id;
    const subRoom2 = await prisma.teamSubmission.create({
      data: { roomId: room2.id, roundId: round2.id, teamId: tRoom2.id },
    });
    const attRoom2 = await prisma.uploadAttempt.create({
      data: {
        submissionId: subRoom2.id,
        quarantineKey: 'q/r2-tb1.bin',
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(50000000),
        clientIp: '127.0.0.1',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });
    const svRoom2 = await prisma.submissionVersion.create({
      data: {
        submissionId: subRoom2.id,
        uploadAttemptId: attRoom2.id,
        versionNumber: 1,
        acceptedObjectKey: 'acc/r2-tb1-v1.pdf',
        acceptedVersionId: 'v1',
        fileName: 'beta_submission.pdf',
        fileSizeBytes: BigInt(1024),
        mimeType: 'application/pdf',
        checksumSha256: 'sha-beta-1',
        status: SubmissionVersionStatus.ACCEPTED,
        timelinessStatus: SubmissionVersionStatus.ACCEPTED,
        submittedAtUtc: new Date(deadlineUtc.getTime() - 5 * 60 * 1000),
      },
    });
    await prisma.teamSubmission.update({
      where: { id: subRoom2.id },
      data: { currentVersionId: svRoom2.id },
    });
  });

  // 1. Authorized coordinator listing
  it('1. Coordinator can list submissions for their assigned room', async () => {
    const res = await SubmissionDAL.listRoundSubmissions(coord1Ctx, { roundId: round1Id });

    expect(res).toBeDefined();
    expect(res.roundId).toBe(round1Id);
    expect(res.roomId).toBe(room1Id);
    expect(res.roomName).toBe('Arena Alpha');
    expect(res.roundTitle).toBe('Algorithmic Systems Sprint');
    expect(res.items.length).toBe(4);
    expect(res.pagination.total).toBe(4);
    expect(res.pagination.page).toBe(1);
  });

  // 2. Unrelated coordinator rejected
  it('2. Unrelated coordinator cannot list submissions for an unassigned room', async () => {
    // coord2 is assigned to Room 2, round1 belongs to Room 1
    await expect(
      SubmissionDAL.listRoundSubmissions(coord2Ctx, { roundId: round1Id })
    ).rejects.toThrow(AuthorizationError);

    await expect(
      SubmissionDAL.listRoundSubmissions(coord2Ctx, { roundId: round1Id })
    ).rejects.toThrow('Coordinator is not assigned to this event room');
  });

  // 3. Admin can list submissions for any room
  it('3. Administrator can list submissions for any room across platform', async () => {
    const resRoom1 = await SubmissionDAL.listRoundSubmissions(adminCtx, { roundId: round1Id });
    expect(resRoom1.items.length).toBe(4);

    const resRoom2 = await SubmissionDAL.listRoundSubmissions(adminCtx, { roundId: round2Id });
    expect(resRoom2.items.length).toBe(1);
    expect(resRoom2.items[0].teamCode).toBe('TEAM-B01');
  });

  // 4. Non-privileged roles are rejected
  it('4. Non-privileged roles (judge, participant) are rejected with AuthorizationError', async () => {
    await expect(
      SubmissionDAL.listRoundSubmissions(judgeCtx, { roundId: round1Id })
    ).rejects.toThrow(AuthorizationError);

    await expect(
      SubmissionDAL.listRoundSubmissions(participantCtx, { roundId: round1Id })
    ).rejects.toThrow(AuthorizationError);
  });

  // 5. Search filtering by teamCode and teamName
  it('5. Search by team code or team name filters accurately (case-insensitive)', async () => {
    // Search by code prefix
    const resByCode = await SubmissionDAL.listRoundSubmissions(coord1Ctx, {
      roundId: round1Id,
      search: 'a02',
    });
    expect(resByCode.items.length).toBe(1);
    expect(resByCode.items[0].teamCode).toBe('TEAM-A02');
    expect(resByCode.items[0].teamName).toBe('Byte Builders');

    // Search by team name substring
    const resByName = await SubmissionDAL.listRoundSubmissions(coord1Ctx, {
      roundId: round1Id,
      search: 'centurions',
    });
    expect(resByName.items.length).toBe(1);
    expect(resByName.items[0].teamCode).toBe('TEAM-A03');

    // Non-matching search returns 0 items, but preserves room-level metrics
    const resNone = await SubmissionDAL.listRoundSubmissions(coord1Ctx, {
      roundId: round1Id,
      search: 'NonExistentTeamKeyword',
    });
    expect(resNone.items.length).toBe(0);
    expect(resNone.pagination.total).toBe(0);
    expect(resNone.metrics.totalTeams).toBe(4); // Room overview intact
  });

  // 6. Status filtering
  it('6. Filtering by status returns exact subsets', async () => {
    // ACCEPTED
    const resAccepted = await SubmissionDAL.listRoundSubmissions(coord1Ctx, {
      roundId: round1Id,
      status: 'ACCEPTED',
    });
    expect(resAccepted.items.length).toBe(1);
    expect(resAccepted.items[0].teamCode).toBe('TEAM-A01');
    expect(resAccepted.items[0].status).toBe('ACCEPTED');

    // Also supports alias 'SUBMITTED'
    const resSubmitted = await SubmissionDAL.listRoundSubmissions(coord1Ctx, {
      roundId: round1Id,
      status: 'SUBMITTED',
    });
    expect(resSubmitted.items.length).toBe(1);
    expect(resSubmitted.items[0].teamCode).toBe('TEAM-A01');

    // LATE
    const resLate = await SubmissionDAL.listRoundSubmissions(coord1Ctx, {
      roundId: round1Id,
      status: 'LATE',
    });
    expect(resLate.items.length).toBe(1);
    expect(resLate.items[0].teamCode).toBe('TEAM-A02');
    expect(resLate.items[0].status).toBe('LATE');

    // PENDING
    const resPending = await SubmissionDAL.listRoundSubmissions(coord1Ctx, {
      roundId: round1Id,
      status: 'PENDING',
    });
    expect(resPending.items.length).toBe(1);
    expect(resPending.items[0].teamCode).toBe('TEAM-A03');
    expect(resPending.items[0].status).toBe('PENDING');

    // MISSING
    const resMissing = await SubmissionDAL.listRoundSubmissions(coord1Ctx, {
      roundId: round1Id,
      status: 'MISSING',
    });
    expect(resMissing.items.length).toBe(1);
    expect(resMissing.items[0].teamCode).toBe('TEAM-A04');
    expect(resMissing.items[0].status).toBe('MISSING');
  });

  // 7. Deterministic sorting
  it('7. Sorting by teamCode, receivedTime, and delayMinutes is deterministic', async () => {
    // Sort by teamCode desc
    const resDesc = await SubmissionDAL.listRoundSubmissions(coord1Ctx, {
      roundId: round1Id,
      sortBy: 'teamCode',
      sortOrder: 'desc',
    });
    expect(resDesc.items[0].teamCode).toBe('TEAM-A04');
    expect(resDesc.items[3].teamCode).toBe('TEAM-A01');

    // Sort by delayMinutes desc -> TEAM-A02 (15 mins late) should be first
    const resDelay = await SubmissionDAL.listRoundSubmissions(coord1Ctx, {
      roundId: round1Id,
      sortBy: 'delayMinutes',
      sortOrder: 'desc',
    });
    expect(resDelay.items[0].teamCode).toBe('TEAM-A02');
    expect(resDelay.items[0].delayMinutes).toBe(15);
  });

  // 8. Pagination
  it('8. Pagination respects limit, page, and boundary parameters', async () => {
    const page1 = await SubmissionDAL.listRoundSubmissions(coord1Ctx, {
      roundId: round1Id,
      page: 1,
      limit: 2,
    });
    expect(page1.items.length).toBe(2);
    expect(page1.pagination.page).toBe(1);
    expect(page1.pagination.limit).toBe(2);
    expect(page1.pagination.total).toBe(4);
    expect(page1.pagination.totalPages).toBe(2);
    expect(page1.items[0].teamCode).toBe('TEAM-A01');
    expect(page1.items[1].teamCode).toBe('TEAM-A02');

    const page2 = await SubmissionDAL.listRoundSubmissions(coord1Ctx, {
      roundId: round1Id,
      page: 2,
      limit: 2,
    });
    expect(page2.items.length).toBe(2);
    expect(page2.pagination.page).toBe(2);
    expect(page2.items[0].teamCode).toBe('TEAM-A03');
    expect(page2.items[1].teamCode).toBe('TEAM-A04');
  });

  // 9. Status derivation correctness (on-time, late, pending, missing)
  it('9. Correctly computes timeliness, delay minutes, and deliverable download availability', async () => {
    const res = await SubmissionDAL.listRoundSubmissions(coord1Ctx, { roundId: round1Id });

    const onTime = res.items.find((i) => i.teamCode === 'TEAM-A01')!;
    expect(onTime.status).toBe('ACCEPTED');
    expect(onTime.delayMinutes).toBe(0);
    expect(onTime.hasSubmission).toBe(true);
    expect(onTime.downloadAvailable).toBe(true);
    expect(onTime.versionNumber).toBe(1);
    expect(onTime.fileName).toBe('apex_submission.pdf');

    const late = res.items.find((i) => i.teamCode === 'TEAM-A02')!;
    expect(late.status).toBe('LATE');
    expect(late.delayMinutes).toBe(15);
    expect(late.hasSubmission).toBe(true);
    expect(late.downloadAvailable).toBe(true);

    const pending = res.items.find((i) => i.teamCode === 'TEAM-A03')!;
    expect(pending.status).toBe('PENDING');
    expect(pending.hasSubmission).toBe(false);
    expect(pending.downloadAvailable).toBe(false);
    expect(pending.versionNumber).toBeNull();

    const missing = res.items.find((i) => i.teamCode === 'TEAM-A04')!;
    expect(missing.status).toBe('MISSING');
    expect(missing.hasSubmission).toBe(false);
    expect(missing.downloadAvailable).toBe(false);
    expect(missing.currentVersionId).toBeNull();
  });

  // 10. Metric counts agree with team records
  it('10. Room summary metrics mathematically agree with individual team records', async () => {
    const res = await SubmissionDAL.listRoundSubmissions(coord1Ctx, { roundId: round1Id });

    expect(res.metrics.totalTeams).toBe(4);
    expect(res.metrics.acceptedCount).toBe(1);
    expect(res.metrics.lateCount).toBe(1);
    expect(res.metrics.pendingCount).toBe(1);
    expect(res.metrics.missingCount).toBe(1);

    const sum =
      res.metrics.acceptedCount +
      res.metrics.lateCount +
      res.metrics.pendingCount +
      res.metrics.missingCount;
    expect(sum).toBe(res.metrics.totalTeams);
  });

  // 11. Cross-room isolation
  it('11. Data isolation: Teams and submissions from other rooms are never returned', async () => {
    const res = await SubmissionDAL.listRoundSubmissions(coord1Ctx, { roundId: round1Id });

    const room2TeamPresent = res.items.some((i) => i.teamCode === 'TEAM-B01');
    expect(room2TeamPresent).toBe(false);

    for (const item of res.items) {
      expect(item.teamCode).not.toBe('TEAM-B01');
      expect(item.teamId).not.toBe(room2TeamId);
    }
  });

  // 12. Server Action unauthenticated rejection
  it('12. Server Action listRoundSubmissionsAction safely rejects unauthenticated calls', async () => {
    const actionRes = await listRoundSubmissionsAction({ roundId: round1Id });
    expect(actionRes.success).toBe(false);
    expect(actionRes.error).toBeDefined();
  });

  // 13. API Route integration: GET /api/coordinator/submissions
  it('13. API Route enforces auth, derives identity from session token, and supports query parameters', async () => {
    // Unauthenticated request -> 401
    const unauthReq = new NextRequest(`http://localhost:3000/api/coordinator/submissions?roundId=${round1Id}`);
    const unauthRes = await listSubmissionsApi(unauthReq);
    expect(unauthRes.status).toBe(401);

    // Missing roundId -> 400
    const noRoundReq = new NextRequest(`http://localhost:3000/api/coordinator/submissions`, {
      headers: { authorization: `Bearer ${coord1Token}` },
    });
    const noRoundRes = await listSubmissionsApi(noRoundReq);
    expect(noRoundRes.status).toBe(400);

    // Unauthorized coordinator (Room 2 coordinator requesting Room 1) -> 403
    const forbiddenReq = new NextRequest(`http://localhost:3000/api/coordinator/submissions?roundId=${round1Id}`, {
      headers: { authorization: `Bearer ${coord2Token}` },
    });
    const forbiddenRes = await listSubmissionsApi(forbiddenReq);
    expect(forbiddenRes.status).toBe(403);

    // Authorized coordinator -> 200 with structured data
    const okReq = new NextRequest(`http://localhost:3000/api/coordinator/submissions?roundId=${round1Id}&status=ACCEPTED`, {
      headers: { authorization: `Bearer ${coord1Token}` },
    });
    const okRes = await listSubmissionsApi(okReq);
    expect(okRes.status).toBe(200);
    const json = await okRes.json();
    expect(json.success).toBe(true);
    expect(json.data.metrics.totalTeams).toBe(4);
    expect(json.data.items.length).toBe(1);
    expect(json.data.items[0].teamCode).toBe('TEAM-A01');
  });
});
