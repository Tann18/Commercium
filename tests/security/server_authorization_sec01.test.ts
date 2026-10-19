import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { SessionResolver } from '../../src/server/dal/session-resolver';
import { SubmissionDAL } from '../../src/server/dal/submission';
import { verifyPageAuthorization } from '../../src/server/dal/page-auth';
import { POST as finalizePostHandler } from '../../src/app/api/submissions/finalize/route';
import { POST as reconcilePostHandler } from '../../src/app/api/submissions/reconcile/route';
import { Role, SubmissionVersionStatus, UploadAttemptStatus, JudgeAssignmentStatus } from '@prisma/client';
import { NextRequest } from 'next/server';

describe('SEC-01: Server-Side Authorization Hardening Suite', () => {
  // Users
  let adminUserId: string;
  let judge1Id: string;
  let judge2Id: string;
  let coord1Id: string;
  let coord2Id: string;
  let participant1Id: string;
  let participant2Id: string;
  let inactiveUserId: string;

  // Tokens
  let tokenAdmin: string;
  let tokenJudge1: string;
  let tokenJudge2: string;
  let tokenCoord1: string;
  let tokenCoord2: string;
  let tokenPart1: string;
  let tokenPart2: string;
  let tokenInactive: string;
  let tokenRevoked: string;
  let tokenExpired: string;

  // Entities
  let room1Id: string;
  let room2Id: string;
  let round1Id: string;
  let round2Id: string;
  let team1Id: string;
  let team2Id: string;
  let team3Id: string; // Room 2 team
  let sub1Id: string;
  let sub2Id: string;
  let attempt1Id: string;
  let attempt2Id: string;

  beforeAll(async () => {
    await truncateDatabase();

    // 1. Setup Events, Rooms, Rounds
    const event = await prisma.event.create({
      data: { name: 'SEC-01 Event', startDateUtc: new Date(), endDateUtc: new Date(Date.now() + 86400000) },
    });
    const room1 = await prisma.eventRoom.create({ data: { eventId: event.id, name: 'Room SEC-1' } });
    const room2 = await prisma.eventRoom.create({ data: { eventId: event.id, name: 'Room SEC-2' } });
    room1Id = room1.id;
    room2Id = room2.id;

    const round1 = await prisma.round.create({
      data: {
        roomId: room1.id,
        roundNumber: 1,
        title: 'SEC Round 1',
        scheduledReleaseUtc: new Date(),
        deadlineUtc: new Date(Date.now() + 3600000),
      },
    });
    round1Id = round1.id;

    const round2 = await prisma.round.create({
      data: {
        roomId: room2.id,
        roundNumber: 1,
        title: 'SEC Round 2',
        scheduledReleaseUtc: new Date(),
        deadlineUtc: new Date(Date.now() + 3600000),
      },
    });
    round2Id = round2.id;

    // 2. Setup Teams
    const t1 = await prisma.team.create({ data: { roomId: room1.id, teamCode: 'TEAM-01', teamName: 'Alpha' } });
    const t2 = await prisma.team.create({ data: { roomId: room1.id, teamCode: 'TEAM-02', teamName: 'Beta' } });
    const t3 = await prisma.team.create({ data: { roomId: room2.id, teamCode: 'TEAM-03', teamName: 'Gamma' } });
    team1Id = t1.id;
    team2Id = t2.id;
    team3Id = t3.id;

    // 3. Submissions & Attempts
    const s1 = await prisma.teamSubmission.create({ data: { roomId: room1.id, roundId: round1Id, teamId: team1Id } });
    sub1Id = s1.id;
    const a1 = await prisma.uploadAttempt.create({
      data: {
        submissionId: s1.id,
        quarantineKey: 'quarantine/sec01/att1.pdf',
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(50000000),
        clientIp: '127.0.0.1',
        expiresAtUtc: new Date(Date.now() + 3600000),
        status: UploadAttemptStatus.RESERVED,
      },
    });
    attempt1Id = a1.id;

    const v1 = await prisma.submissionVersion.create({
      data: {
        submissionId: s1.id,
        uploadAttemptId: a1.id,
        versionNumber: 1,
        acceptedObjectKey: 'accepted/sec01/v1.pdf',
        acceptedVersionId: 's3_v1_sec',
        fileName: 'alpha_report.pdf',
        fileSizeBytes: BigInt(2048),
        mimeType: 'application/pdf',
        checksumSha256: 'sha256_sec01_v1',
        status: SubmissionVersionStatus.ACCEPTED,
        submittedAtUtc: new Date(),
      },
    });
    await prisma.teamSubmission.update({ where: { id: s1.id }, data: { currentVersionId: v1.id } });

    const s2 = await prisma.teamSubmission.create({ data: { roomId: room1.id, roundId: round1Id, teamId: team2Id } });
    sub2Id = s2.id;
    const a2 = await prisma.uploadAttempt.create({
      data: {
        submissionId: s2.id,
        quarantineKey: 'quarantine/sec01/att2.pdf',
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(50000000),
        clientIp: '127.0.0.1',
        expiresAtUtc: new Date(Date.now() + 3600000),
        status: UploadAttemptStatus.RESERVED,
      },
    });
    attempt2Id = a2.id;

    // 4. Users
    const uAdmin = await prisma.user.create({
      data: { username: 'admin@sec.test', passwordHash: 'hash', role: Role.ADMIN, fullName: 'Admin User', isActive: true },
    });
    adminUserId = uAdmin.id;

    const uJudge1 = await prisma.user.create({
      data: { username: 'judge1@sec.test', passwordHash: 'hash', role: Role.JUDGE, fullName: 'Judge One', isActive: true },
    });
    judge1Id = uJudge1.id;

    const uJudge2 = await prisma.user.create({
      data: { username: 'judge2@sec.test', passwordHash: 'hash', role: Role.JUDGE, fullName: 'Judge Two', isActive: true },
    });
    judge2Id = uJudge2.id;

    const uCoord1 = await prisma.user.create({
      data: { username: 'coord1@sec.test', passwordHash: 'hash', role: Role.COORDINATOR, fullName: 'Coord One', isActive: true },
    });
    coord1Id = uCoord1.id;

    const uCoord2 = await prisma.user.create({
      data: { username: 'coord2@sec.test', passwordHash: 'hash', role: Role.COORDINATOR, fullName: 'Coord Two', isActive: true },
    });
    coord2Id = uCoord2.id;

    const uPart1 = await prisma.user.create({
      data: { username: 'part1@sec.test', passwordHash: 'hash', role: Role.PARTICIPANT, fullName: 'Participant Team 1', isActive: true },
    });
    participant1Id = uPart1.id;

    const uPart2 = await prisma.user.create({
      data: { username: 'part2@sec.test', passwordHash: 'hash', role: Role.PARTICIPANT, fullName: 'Participant Team 2', isActive: true },
    });
    participant2Id = uPart2.id;

    const uInact = await prisma.user.create({
      data: { username: 'inactive@sec.test', passwordHash: 'hash', role: Role.PARTICIPANT, fullName: 'Inactive User', isActive: false },
    });
    inactiveUserId = uInact.id;

    // Team Memberships
    await prisma.teamMember.create({ data: { teamId: team1Id, userId: participant1Id, roleInTeam: 'LEADER' } });
    await prisma.teamMember.create({ data: { teamId: team2Id, userId: participant2Id, roleInTeam: 'LEADER' } });

    // Coordinator Assignments: Coord 1 -> Room 1, Coord 2 -> Room 2
    await prisma.coordinatorAssignment.create({ data: { roomId: room1Id, userId: coord1Id } });
    await prisma.coordinatorAssignment.create({ data: { roomId: room2Id, userId: coord2Id } });

    // Judge Assignments: Judge 1 -> Assigned to Team 1, Judge 2 -> Not assigned to Team 1
    const ja1 = await prisma.judgeAssignment.create({ data: { roomId: room1Id, roundId: round1Id, judgeId: judge1Id } });
    await prisma.judgeTeamAssignment.create({
      data: { roomId: room1Id, judgeAssignmentId: ja1.id, teamId: team1Id, status: JudgeAssignmentStatus.ACTIVE },
    });

    const ja2 = await prisma.judgeAssignment.create({ data: { roomId: room1Id, roundId: round1Id, judgeId: judge2Id } });
    await prisma.judgeTeamAssignment.create({
      data: { roomId: room1Id, judgeAssignmentId: ja2.id, teamId: team2Id, status: JudgeAssignmentStatus.ACTIVE },
    });

    // 5. Sessions & Tokens
    tokenAdmin = 'token_admin_sec';
    await prisma.session.create({
      data: { userId: adminUserId, tokenHash: SessionResolver.hashToken(tokenAdmin), ipAddress: '127.0.0.1', userAgent: 'test', expiresAtUtc: new Date(Date.now() + 3600000) },
    });

    tokenJudge1 = 'token_judge1_sec';
    await prisma.session.create({
      data: { userId: judge1Id, tokenHash: SessionResolver.hashToken(tokenJudge1), ipAddress: '127.0.0.1', userAgent: 'test', expiresAtUtc: new Date(Date.now() + 3600000) },
    });

    tokenJudge2 = 'token_judge2_sec';
    await prisma.session.create({
      data: { userId: judge2Id, tokenHash: SessionResolver.hashToken(tokenJudge2), ipAddress: '127.0.0.1', userAgent: 'test', expiresAtUtc: new Date(Date.now() + 3600000) },
    });

    tokenCoord1 = 'token_coord1_sec';
    await prisma.session.create({
      data: { userId: coord1Id, tokenHash: SessionResolver.hashToken(tokenCoord1), ipAddress: '127.0.0.1', userAgent: 'test', expiresAtUtc: new Date(Date.now() + 3600000) },
    });

    tokenCoord2 = 'token_coord2_sec';
    await prisma.session.create({
      data: { userId: coord2Id, tokenHash: SessionResolver.hashToken(tokenCoord2), ipAddress: '127.0.0.1', userAgent: 'test', expiresAtUtc: new Date(Date.now() + 3600000) },
    });

    tokenPart1 = 'token_part1_sec';
    await prisma.session.create({
      data: { userId: participant1Id, tokenHash: SessionResolver.hashToken(tokenPart1), ipAddress: '127.0.0.1', userAgent: 'test', expiresAtUtc: new Date(Date.now() + 3600000) },
    });

    tokenPart2 = 'token_part2_sec';
    await prisma.session.create({
      data: { userId: participant2Id, tokenHash: SessionResolver.hashToken(tokenPart2), ipAddress: '127.0.0.1', userAgent: 'test', expiresAtUtc: new Date(Date.now() + 3600000) },
    });

    tokenInactive = 'token_inact_sec';
    await prisma.session.create({
      data: { userId: inactiveUserId, tokenHash: SessionResolver.hashToken(tokenInactive), ipAddress: '127.0.0.1', userAgent: 'test', expiresAtUtc: new Date(Date.now() + 3600000) },
    });

    tokenRevoked = 'token_revoked_sec';
    await prisma.session.create({
      data: { userId: participant1Id, tokenHash: SessionResolver.hashToken(tokenRevoked), ipAddress: '127.0.0.1', userAgent: 'test', expiresAtUtc: new Date(Date.now() + 3600000), revokedAtUtc: new Date() },
    });

    tokenExpired = 'token_expired_sec';
    await prisma.session.create({
      data: { userId: participant1Id, tokenHash: SessionResolver.hashToken(tokenExpired), ipAddress: '127.0.0.1', userAgent: 'test', expiresAtUtc: new Date(Date.now() - 3600000) },
    });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  // ===========================================================================
  // SEC-01A: Server-Side Dashboard Role Authorization
  // ===========================================================================
  describe('SEC-01A: Dashboard Server-Side Authorization Guards', () => {
    it('rejects unauthenticated requests to any dashboard', async () => {
      await expect(verifyPageAuthorization(undefined, [Role.ADMIN])).rejects.toThrow(/Unauthorized/i);
      await expect(verifyPageAuthorization('', [Role.JUDGE])).rejects.toThrow(/Unauthorized/i);
    });

    it('rejects expired sessions to any dashboard', async () => {
      await expect(verifyPageAuthorization(tokenExpired, [Role.PARTICIPANT])).rejects.toThrow(/Session has expired/i);
    });

    it('rejects revoked sessions to any dashboard', async () => {
      await expect(verifyPageAuthorization(tokenRevoked, [Role.PARTICIPANT])).rejects.toThrow(/Session has been revoked/i);
    });

    it('rejects deactivated user sessions to any dashboard', async () => {
      await expect(verifyPageAuthorization(tokenInactive, [Role.PARTICIPANT])).rejects.toThrow(/User account is deactivated/i);
    });

    it('rejects wrong-role access to /admin dashboard', async () => {
      await expect(verifyPageAuthorization(tokenPart1, [Role.ADMIN])).rejects.toThrow(/Access denied/i);
      await expect(verifyPageAuthorization(tokenJudge1, [Role.ADMIN])).rejects.toThrow(/Access denied/i);
      await expect(verifyPageAuthorization(tokenCoord1, [Role.ADMIN])).rejects.toThrow(/Access denied/i);
    });

    it('rejects wrong-role access to /judge dashboard', async () => {
      await expect(verifyPageAuthorization(tokenPart1, [Role.JUDGE, Role.ADMIN])).rejects.toThrow(/Access denied/i);
      await expect(verifyPageAuthorization(tokenCoord1, [Role.JUDGE, Role.ADMIN])).rejects.toThrow(/Access denied/i);
    });

    it('rejects wrong-role access to /coordinator dashboard', async () => {
      await expect(verifyPageAuthorization(tokenPart1, [Role.COORDINATOR, Role.ADMIN])).rejects.toThrow(/Access denied/i);
      await expect(verifyPageAuthorization(tokenJudge1, [Role.COORDINATOR, Role.ADMIN])).rejects.toThrow(/Access denied/i);
    });

    it('rejects wrong-role access to /participant dashboard', async () => {
      await expect(verifyPageAuthorization(tokenJudge1, [Role.PARTICIPANT, Role.ADMIN])).rejects.toThrow(/Access denied/i);
      await expect(verifyPageAuthorization(tokenCoord1, [Role.PARTICIPANT, Role.ADMIN])).rejects.toThrow(/Access denied/i);
    });

    it('allows legitimate users with matching roles', async () => {
      const adminCtx = await verifyPageAuthorization(tokenAdmin, [Role.ADMIN]);
      expect(adminCtx.user.role).toBe(Role.ADMIN);

      const judgeCtx = await verifyPageAuthorization(tokenJudge1, [Role.JUDGE, Role.ADMIN]);
      expect(judgeCtx.user.role).toBe(Role.JUDGE);

      const coordCtx = await verifyPageAuthorization(tokenCoord1, [Role.COORDINATOR, Role.ADMIN]);
      expect(coordCtx.user.role).toBe(Role.COORDINATOR);

      const partCtx = await verifyPageAuthorization(tokenPart1, [Role.PARTICIPANT, Role.ADMIN]);
      expect(partCtx.user.role).toBe(Role.PARTICIPANT);
    });
  });

  // ===========================================================================
  // SEC-01B: Submission Finalization & Reconciliation Ownership
  // ===========================================================================
  describe('SEC-01B: Submission Finalization & Reconciliation Ownership', () => {
    it('rejects unauthenticated finalize requests with 401', async () => {
      const req = new NextRequest('http://localhost:3000/api/submissions/finalize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ attemptId: attempt1Id, fileName: 'test.pdf', mimeType: 'application/pdf' }),
      });
      const res = await finalizePostHandler(req);
      expect(res.status).toBe(401);
    });

    it('rejects participant attempting to finalize another team attempt with 403 Forbidden', async () => {
      // Participant 1 belongs to Team 1; attempt2Id belongs to Team 2
      const req = new NextRequest('http://localhost:3000/api/submissions/finalize', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenPart1}`,
        },
        body: JSON.stringify({ attemptId: attempt2Id, fileName: 'hack.pdf', mimeType: 'application/pdf' }),
      });
      const res = await finalizePostHandler(req);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error).toMatch(/not an authorized member of this team/i);
    });

    it('rejects participant attempting to reconcile another team attempt with 403 Forbidden', async () => {
      const req = new NextRequest('http://localhost:3000/api/submissions/reconcile', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenPart1}`,
        },
        body: JSON.stringify({ attemptId: attempt2Id, fileName: 'hack.pdf', mimeType: 'application/pdf' }),
      });
      const res = await reconcilePostHandler(req);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.error).toMatch(/not an authorized member of this team/i);
    });

    it('rejects judge attempting to finalize an upload attempt with 403 Forbidden', async () => {
      const req = new NextRequest('http://localhost:3000/api/submissions/finalize', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenJudge1}`,
        },
        body: JSON.stringify({ attemptId: attempt1Id, fileName: 'test.pdf', mimeType: 'application/pdf' }),
      });
      const res = await finalizePostHandler(req);
      expect(res.status).toBe(403);
    });

    it('rejects coordinator attempting to finalize an upload attempt with 403 Forbidden', async () => {
      const req = new NextRequest('http://localhost:3000/api/submissions/finalize', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenCoord1}`,
        },
        body: JSON.stringify({ attemptId: attempt1Id, fileName: 'test.pdf', mimeType: 'application/pdf' }),
      });
      const res = await finalizePostHandler(req);
      expect(res.status).toBe(403);
    });

    it('returns 404 for non-existent upload attemptId', async () => {
      const req = new NextRequest('http://localhost:3000/api/submissions/finalize', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenPart1}`,
        },
        body: JSON.stringify({ attemptId: 'non-existent-attempt-id', fileName: 'test.pdf', mimeType: 'application/pdf' }),
      });
      const res = await finalizePostHandler(req);
      expect(res.status).toBe(404);
    });

    it('ensures unauthorized finalize requests cause zero database side-effects', async () => {
      // Record initial state of attempt2Id
      const before = await prisma.uploadAttempt.findUniqueOrThrow({ where: { id: attempt2Id } });
      expect(before.status).toBe(UploadAttemptStatus.RESERVED);
      expect(before.leaseToken).toBeNull();

      // Send unauthorized finalize request
      const req = new NextRequest('http://localhost:3000/api/submissions/finalize', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenPart1}`,
        },
        body: JSON.stringify({ attemptId: attempt2Id, fileName: 'hack.pdf', mimeType: 'application/pdf' }),
      });
      const res = await finalizePostHandler(req);
      expect(res.status).toBe(403);

      // Verify attempt2Id was untouched: status unchanged, leaseToken unassigned
      const after = await prisma.uploadAttempt.findUniqueOrThrow({ where: { id: attempt2Id } });
      expect(after.status).toBe(UploadAttemptStatus.RESERVED);
      expect(after.leaseToken).toBeNull();
      expect(after.verifiedSizeBytes).toBeNull();
    });

    it('allows authorized participant to access their own team attempt', async () => {
      const ctx = await SessionResolver.resolveSession(tokenPart1);
      const authResult = await SubmissionDAL.requireAttemptAccess(ctx, attempt1Id);
      expect(authResult.attempt.id).toBe(attempt1Id);
      expect(authResult.submission.teamId).toBe(team1Id);
    });

    it('allows admin to access any team attempt', async () => {
      const ctx = await SessionResolver.resolveSession(tokenAdmin);
      const authResult = await SubmissionDAL.requireAttemptAccess(ctx, attempt2Id);
      expect(authResult.attempt.id).toBe(attempt2Id);
      expect(authResult.submission.teamId).toBe(team2Id);
    });
  });

  // ===========================================================================
  // SEC-01B: Team Submission History Scope & Access Control
  // ===========================================================================
  describe('SEC-01B: Submission History Access Control', () => {
    it('rejects participant reading another team submission history with AuthorizationError', async () => {
      const ctx = await SessionResolver.resolveSession(tokenPart1);
      await expect(
        SubmissionDAL.getTeamSubmissionHistory(ctx, team2Id, round1Id)
      ).rejects.toThrow(/not an authorized member of this team/i);
    });

    it('rejects unassigned judge reading team submission history', async () => {
      // Judge 2 is not assigned to Team 1
      const ctx = await SessionResolver.resolveSession(tokenJudge2);
      await expect(
        SubmissionDAL.getTeamSubmissionHistory(ctx, team1Id, round1Id)
      ).rejects.toThrow(/not actively assigned to evaluate this team/i);
    });

    it('rejects coordinator from another room reading team submission history', async () => {
      // Coord 2 is assigned to Room 2, Team 1 is in Room 1
      const ctx = await SessionResolver.resolveSession(tokenCoord2);
      await expect(
        SubmissionDAL.getTeamSubmissionHistory(ctx, team1Id, round1Id)
      ).rejects.toThrow(/Coordinator is not assigned to this event room/i);
    });

    it('allows authorized participant to view their own team history', async () => {
      const ctx = await SessionResolver.resolveSession(tokenPart1);
      const history = await SubmissionDAL.getTeamSubmissionHistory(ctx, team1Id, round1Id);
      expect(history).not.toBeNull();
      expect(history?.submissionId).toBe(sub1Id);
      expect(history?.versions.length).toBe(1);
      expect(history?.versions[0].fileName).toBe('alpha_report.pdf');
    });

    it('allows room coordinator to view team history in their assigned room', async () => {
      const ctx = await SessionResolver.resolveSession(tokenCoord1);
      const history = await SubmissionDAL.getTeamSubmissionHistory(ctx, team1Id, round1Id);
      expect(history).not.toBeNull();
      expect(history?.submissionId).toBe(sub1Id);
    });

    it('allows assigned judge to view team history in their evaluation round', async () => {
      const ctx = await SessionResolver.resolveSession(tokenJudge1);
      const history = await SubmissionDAL.getTeamSubmissionHistory(ctx, team1Id, round1Id);
      expect(history).not.toBeNull();
      expect(history?.submissionId).toBe(sub1Id);
    });

    it('allows admin to view any team submission history', async () => {
      const ctx = await SessionResolver.resolveSession(tokenAdmin);
      const history1 = await SubmissionDAL.getTeamSubmissionHistory(ctx, team1Id, round1Id);
      expect(history1).not.toBeNull();
      const history2 = await SubmissionDAL.getTeamSubmissionHistory(ctx, team2Id, round1Id);
      expect(history2).not.toBeNull();
    });

    it('enforces cross-room boundary rejection for mismatched team and round', async () => {
      // Team 3 is in Room 2, Round 1 is in Room 1
      const ctx = await SessionResolver.resolveSession(tokenAdmin);
      await expect(
        SubmissionDAL.getTeamSubmissionHistory(ctx, team3Id, round1Id)
      ).rejects.toThrow(/belong to different rooms/i);
    });
  });
});
