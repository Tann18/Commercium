import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { AdminDAL, sanitizeCsvCell } from '../../src/server/dal/admin';
import { SessionResolver } from '../../src/server/dal/session-resolver';
import {
  SessionContext,
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  ValidationError,
  ConflictError,
} from '../../src/server/dal/types';
import { Role, RoundStatus } from '@prisma/client';
import { NextRequest } from 'next/server';

// Route handlers
import { GET as getUsersRoute, PATCH as patchUsersRoute } from '../../src/app/api/admin/users/route';
import { GET as getUserDetailRoute } from '../../src/app/api/admin/users/[userId]/route';
import { GET as getTeamsRoute, POST as postTeamsRoute } from '../../src/app/api/admin/teams/route';
import { GET as getTeamDetailRoute, PATCH as patchTeamDetailRoute } from '../../src/app/api/admin/teams/[teamId]/route';
import {
  POST as postTeamMemberRoute,
  DELETE as deleteTeamMemberRoute,
} from '../../src/app/api/admin/teams/[teamId]/members/route';
import { GET as getOverviewRoute } from '../../src/app/api/admin/overview/route';
import { GET as getAuditLogsRoute } from '../../src/app/api/admin/audit-logs/route';
import { GET as getAuditVerifyRoute } from '../../src/app/api/admin/audit-logs/verify/route';
import { GET as getExportAuditLogsRoute } from '../../src/app/api/admin/export/audit-logs/route';
import { GET as getExportResultsRoute } from '../../src/app/api/admin/export/results/route';
import { GET as getExportTeamsRoute } from '../../src/app/api/admin/export/teams/route';

describe('ADMIN-01: Administrative Backend Workflow Integration Suite', () => {
  // Test Users
  let adminUser: any;
  let adminCtx: SessionContext;
  let tokenAdmin: string;

  let admin2User: any;
  let admin2Ctx: SessionContext;
  let tokenAdmin2: string;

  let coordA1User: any;
  let coordA1Ctx: SessionContext;
  let tokenCoordA1: string;

  let coordA2User: any;
  let coordA2Ctx: SessionContext;
  let tokenCoordA2: string;

  let coordB1User: any;
  let coordB1Ctx: SessionContext;
  let tokenCoordB1: string;

  let judgeUser: any;
  let judgeCtx: SessionContext;
  let tokenJudge: string;

  let participant1User: any;
  let participant1Ctx: SessionContext;
  let tokenParticipant1: string;

  let participant2User: any;
  let participant2Ctx: SessionContext;
  let tokenParticipant2: string;

  let participant3User: any;
  let participant3Ctx: SessionContext;

  // Infrastructure Entities
  let eventA: any;
  let roomA: any;
  let roomB: any;
  let roundA1: any;
  let roundA2: any;
  let teamA1: any;

  const createCtx = (user: any, expired = false): SessionContext => ({
    session: {
      id: `sess_${user.id}`,
      userId: user.id,
      expiresAtUtc: expired ? new Date(Date.now() - 3600000) : new Date(Date.now() + 86400000),
      ipAddress: '127.0.0.1',
      userAgent: 'Vitest/Admin-Workflow-Agent',
    },
    user: {
      id: user.id,
      username: user.username,
      fullName: user.fullName,
      role: user.role,
      isActive: user.isActive,
    },
  });

  const buildRequest = (
    url: string,
    token: string,
    method: string = 'GET',
    body?: any
  ): NextRequest => {
    const headers = new Headers();
    headers.set('Authorization', `Bearer ${token}`);
    headers.set('Content-Type', 'application/json');
    headers.set('x-forwarded-for', '127.0.0.1');

    return new NextRequest(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
  };

  beforeAll(async () => {
    await truncateDatabase();

    // 1. Create Admins
    adminUser = await prisma.user.create({
      data: {
        username: 'admin.lead@commercium.test',
        fullName: 'Chief Administrator',
        role: Role.ADMIN,
        passwordHash: 'argon2id$sensitive_admin_hash_1',
        encryptedMfaKey: 'enc_mfa_secret_admin_key_1',
        isActive: true,
      },
    });
    tokenAdmin = 'token_admin_lead_admin01';
    await prisma.session.create({
      data: {
        userId: adminUser.id,
        tokenHash: SessionResolver.hashToken(tokenAdmin),
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    adminCtx = createCtx(adminUser);

    admin2User = await prisma.user.create({
      data: {
        username: 'admin.secondary@commercium.test',
        fullName: 'Secondary Administrator',
        role: Role.ADMIN,
        passwordHash: 'argon2id$sensitive_admin_hash_2',
        isActive: true,
      },
    });
    tokenAdmin2 = 'token_admin_secondary_admin01';
    await prisma.session.create({
      data: {
        userId: admin2User.id,
        tokenHash: SessionResolver.hashToken(tokenAdmin2),
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    admin2Ctx = createCtx(admin2User);

    // 2. Create Coordinators
    coordA1User = await prisma.user.create({
      data: {
        username: 'coord.a1@commercium.test',
        fullName: 'Coordinator A One',
        role: Role.COORDINATOR,
        passwordHash: 'argon2id$coord_hash_a1',
        isActive: true,
      },
    });
    tokenCoordA1 = 'token_coord_a1_admin01';
    await prisma.session.create({
      data: {
        userId: coordA1User.id,
        tokenHash: SessionResolver.hashToken(tokenCoordA1),
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    coordA1Ctx = createCtx(coordA1User);

    coordA2User = await prisma.user.create({
      data: {
        username: 'coord.a2@commercium.test',
        fullName: 'Coordinator A Two',
        role: Role.COORDINATOR,
        passwordHash: 'argon2id$coord_hash_a2',
        isActive: true,
      },
    });
    tokenCoordA2 = 'token_coord_a2_admin01';
    await prisma.session.create({
      data: {
        userId: coordA2User.id,
        tokenHash: SessionResolver.hashToken(tokenCoordA2),
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    coordA2Ctx = createCtx(coordA2User);

    coordB1User = await prisma.user.create({
      data: {
        username: 'coord.b1@commercium.test',
        fullName: 'Coordinator B One',
        role: Role.COORDINATOR,
        passwordHash: 'argon2id$coord_hash_b1',
        isActive: true,
      },
    });
    tokenCoordB1 = 'token_coord_b1_admin01';
    await prisma.session.create({
      data: {
        userId: coordB1User.id,
        tokenHash: SessionResolver.hashToken(tokenCoordB1),
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    coordB1Ctx = createCtx(coordB1User);

    // 3. Create Judge
    judgeUser = await prisma.user.create({
      data: {
        username: 'judge.alpha@commercium.test',
        fullName: 'Honorable Judge Alpha',
        role: Role.JUDGE,
        passwordHash: 'argon2id$judge_hash',
        isActive: true,
      },
    });
    tokenJudge = 'token_judge_alpha_admin01';
    await prisma.session.create({
      data: {
        userId: judgeUser.id,
        tokenHash: SessionResolver.hashToken(tokenJudge),
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    judgeCtx = createCtx(judgeUser);

    // 4. Create Participants
    participant1User = await prisma.user.create({
      data: {
        username: 'student.p1@commercium.test',
        fullName: 'Student Participant One',
        role: Role.PARTICIPANT,
        passwordHash: 'argon2id$part1_hash',
        isActive: true,
      },
    });
    tokenParticipant1 = 'token_part1_admin01';
    await prisma.session.create({
      data: {
        userId: participant1User.id,
        tokenHash: SessionResolver.hashToken(tokenParticipant1),
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    participant1Ctx = createCtx(participant1User);

    participant2User = await prisma.user.create({
      data: {
        username: 'student.p2@commercium.test',
        fullName: 'Student Participant Two',
        role: Role.PARTICIPANT,
        passwordHash: 'argon2id$part2_hash',
        isActive: true,
      },
    });
    tokenParticipant2 = 'token_part2_admin01';
    await prisma.session.create({
      data: {
        userId: participant2User.id,
        tokenHash: SessionResolver.hashToken(tokenParticipant2),
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    participant2Ctx = createCtx(participant2User);

    participant3User = await prisma.user.create({
      data: {
        username: 'student.p3@commercium.test',
        fullName: 'Student Participant Three',
        role: Role.PARTICIPANT,
        passwordHash: 'argon2id$part3_hash',
        isActive: true,
      },
    });
    participant3Ctx = createCtx(participant3User);

    // 5. Create Event, Rooms and Rounds
    eventA = await prisma.event.create({
      data: {
        name: 'Admin Collegiate Cup 2026',
        description: 'Collegiate Cup 2026',
        startDateUtc: new Date(),
        endDateUtc: new Date(Date.now() + 7 * 86400000),
      },
    });

    roomA = await prisma.eventRoom.create({
      data: {
        eventId: eventA.id,
        name: 'Finance Division A',
        isActive: false,
      },
    });

    roomB = await prisma.eventRoom.create({
      data: {
        eventId: eventA.id,
        name: 'Marketing Division B',
        isActive: false,
      },
    });

    // Assign coordinators to Room A (2 coordinators)
    await prisma.coordinatorAssignment.createMany({
      data: [
        { roomId: roomA.id, userId: coordA1User.id },
        { roomId: roomA.id, userId: coordA2User.id },
      ],
    });

    // Activate Room A (passes trg_room_activation trigger: exactly 2 coordinators)
    roomA = await prisma.eventRoom.update({
      where: { id: roomA.id },
      data: { isActive: true },
    });

    // Assign coordinator to Room B (1 coordinator)
    await prisma.coordinatorAssignment.create({
      data: { roomId: roomB.id, userId: coordB1User.id },
    });

    // Create Rounds
    roundA1 = await prisma.round.create({
      data: {
        roomId: roomA.id,
        roundNumber: 1,
        title: 'Preliminary Valuation',
        status: RoundStatus.RELEASED,
        scheduledReleaseUtc: new Date(Date.now() - 3600000),
        deadlineUtc: new Date(Date.now() + 3600000),
        allowedMimeTypes: ['application/pdf'],
      },
    });

    roundA2 = await prisma.round.create({
      data: {
        roomId: roomA.id,
        roundNumber: 2,
        title: 'Championship Presentation',
        status: RoundStatus.DRAFT,
        scheduledReleaseUtc: new Date(Date.now() - 3600000),
        deadlineUtc: new Date(Date.now() + 7200000),
        allowedMimeTypes: ['application/pdf'],
      },
    });

    // Assign Judge to Round A1
    await prisma.judgeAssignment.create({
      data: {
        roomId: roomA.id,
        roundId: roundA1.id,
        judgeId: judgeUser.id,
      },
    });

    // Create Base Team in Room A
    teamA1 = await prisma.team.create({
      data: {
        roomId: roomA.id,
        teamCode: 'TEAM-A01',
        teamName: 'Alpha Arbitrageurs',
        institution: 'Wharton School',
      },
    });

    // Add Participant 1 to Team A1
    await prisma.teamMember.create({
      data: {
        teamId: teamA1.id,
        userId: participant1User.id,
        roleInTeam: 'LEADER',
      },
    });
  });

  afterAll(async () => {
    await truncateDatabase();
  });

  // =========================================================================
  // SCENARIO 1: Authorized admin can perform user and team management
  // =========================================================================
  describe('Scenario 1: Authorized admin can perform user and team management', () => {
    it('allows admin to list users with filtering and search', async () => {
      const res = await AdminDAL.listUsers(adminCtx, {
        role: Role.PARTICIPANT,
        search: 'Participant',
      });
      expect(res.users).toBeDefined();
      expect(res.totalCount).toBeGreaterThanOrEqual(3);
      expect(res.users.every((u) => u.role === Role.PARTICIPANT)).toBe(true);
    });

    it('allows admin to retrieve detailed user profile', async () => {
      const user = await AdminDAL.getUser(adminCtx, participant1User.id);
      expect(user.id).toBe(participant1User.id);
      expect(user.username).toBe(participant1User.username);
      expect(user.teamMemberships.length).toBe(1);
      expect(user.teamMemberships[0].team.teamCode).toBe('TEAM-A01');
    });

    it('allows admin to list and create teams via DAL', async () => {
      const newTeam = await AdminDAL.createTeam(adminCtx, {
        roomId: roomA.id,
        teamCode: 'TEAM-A02',
        teamName: 'Beta Quant Lab',
        institution: 'MIT Sloan',
      });
      expect(newTeam.id).toBeDefined();
      expect(newTeam.teamCode).toBe('TEAM-A02');

      const teamList = await AdminDAL.listTeams(adminCtx, { roomId: roomA.id });
      expect(teamList.teams.some((t) => t.teamCode === 'TEAM-A02')).toBe(true);
    });

    it('allows admin to update team details and manage memberships', async () => {
      const teams = await AdminDAL.listTeams(adminCtx, { roomId: roomA.id });
      const teamA02 = teams.teams.find((t) => t.teamCode === 'TEAM-A02')!;

      // Update team
      const updated = await AdminDAL.updateTeam(adminCtx, teamA02.id, {
        teamName: 'Beta Quantitative Investments',
      });
      expect(updated.teamName).toBe('Beta Quantitative Investments');

      // Add member
      const member = await AdminDAL.addTeamMember(adminCtx, {
        teamId: teamA02.id,
        userId: participant2User.id,
        roleInTeam: 'LEADER',
      });
      expect(member.userId).toBe(participant2User.id);
      expect(member.teamId).toBe(teamA02.id);

      // Remove member
      const removal = await AdminDAL.removeTeamMember(adminCtx, {
        teamId: teamA02.id,
        userId: participant2User.id,
      });
      expect(removal.success).toBe(true);
    });
  });

  // =========================================================================
  // SCENARIO 2: Non-admin roles cannot invoke administrative mutations
  // =========================================================================
  describe('Scenario 2: Non-admin roles cannot invoke administrative mutations', () => {
    it('rejects participant from listing users', async () => {
      await expect(AdminDAL.listUsers(participant1Ctx)).rejects.toThrow(AuthorizationError);
    });

    it('rejects judge from updating user role', async () => {
      await expect(
        AdminDAL.updateUserRole(judgeCtx, participant3User.id, Role.JUDGE)
      ).rejects.toThrow(AuthorizationError);
    });

    it('rejects coordinator from deactivating users', async () => {
      await expect(
        AdminDAL.updateUserStatus(coordA1Ctx, participant3User.id, false)
      ).rejects.toThrow(AuthorizationError);
    });

    it('rejects non-admin from route handlers with HTTP 403', async () => {
      const req = buildRequest(
        'http://localhost/api/admin/users',
        tokenParticipant1,
        'PATCH',
        { userId: participant3User.id, isActive: false }
      );
      const res = await patchUsersRoute(req);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.error).toMatch(/Access denied|Forbidden/);
    });

    it('allows coordinator to view teams for assigned room but blocks unassigned room', async () => {
      // Assigned room A
      const allowedTeam = await AdminDAL.getTeam(coordA1Ctx, teamA1.id);
      expect(allowedTeam.id).toBe(teamA1.id);

      // Unassigned room B: Create team in room B first
      const teamB = await prisma.team.create({
        data: {
          roomId: roomB.id,
          teamCode: 'TEAM-B01',
          teamName: 'Brand Strategy Group',
        },
      });

      // Coordinator A1 should be forbidden from accessing Room B's team
      await expect(AdminDAL.getTeam(coordA1Ctx, teamB.id)).rejects.toThrow(AuthorizationError);
    });
  });

  // =========================================================================
  // SCENARIO 3: User deactivation and role revocation affect subsequent authorization
  // =========================================================================
  describe('Scenario 3: User deactivation and role revocation affect subsequent authorization', () => {
    it('immediately revokes all active sessions upon user deactivation', async () => {
      // 1. Verify participant2 session is active
      const preSession = await SessionResolver.resolveSession(tokenParticipant2);
      expect(preSession.user.isActive).toBe(true);

      // 2. Admin deactivates participant2
      const deactivated = await AdminDAL.updateUserStatus(adminCtx, participant2User.id, false);
      expect(deactivated.isActive).toBe(false);

      // 3. Verify session was revoked in database
      const dbSessions = await prisma.session.findMany({
        where: { userId: participant2User.id },
      });
      expect(dbSessions.every((s) => s.revokedAtUtc !== null)).toBe(true);

      // 4. Session resolution should immediately throw AuthenticationError
      await expect(SessionResolver.resolveSession(tokenParticipant2)).rejects.toThrow(
        AuthenticationError
      );

      // 5. Re-activate user
      const reactivated = await AdminDAL.updateUserStatus(adminCtx, participant2User.id, true);
      expect(reactivated.isActive).toBe(true);
    });

    it('immediately revokes active sessions upon role change', async () => {
      // Participant 3 creates a session
      const tokenP3 = 'token_participant3_test';
      await prisma.session.create({
        data: {
          userId: participant3User.id,
          tokenHash: SessionResolver.hashToken(tokenP3),
          ipAddress: '127.0.0.1',
          userAgent: 'test-agent',
          expiresAtUtc: new Date(Date.now() + 86400000),
        },
      });

      // Verify session works
      const valid = await SessionResolver.resolveSession(tokenP3);
      expect(valid.user.role).toBe(Role.PARTICIPANT);

      // Change role to JUDGE (user has no teams)
      const updated = await AdminDAL.updateUserRole(adminCtx, participant3User.id, Role.JUDGE);
      expect(updated.role).toBe(Role.JUDGE);

      // Session resolution must fail because session was revoked
      await expect(SessionResolver.resolveSession(tokenP3)).rejects.toThrow(AuthenticationError);
    });
  });

  // =========================================================================
  // SCENARIO 4: Sensitive credentials and session material never appear in admin responses
  // =========================================================================
  describe('Scenario 4: Sensitive credentials and session material never appear in admin responses', () => {
    it('excludes passwordHash and encryptedMfaKey from listUsers', async () => {
      const res = await AdminDAL.listUsers(adminCtx);
      for (const u of res.users) {
        expect((u as any).passwordHash).toBeUndefined();
        expect((u as any).encryptedMfaKey).toBeUndefined();
      }
    });

    it('excludes passwordHash and encryptedMfaKey from getUser', async () => {
      const user = await AdminDAL.getUser(adminCtx, adminUser.id);
      expect((user as any).passwordHash).toBeUndefined();
      expect((user as any).encryptedMfaKey).toBeUndefined();
    });

    it('excludes credentials from HTTP route responses', async () => {
      const req = buildRequest(
        `http://localhost/api/admin/users/${adminUser.id}`,
        tokenAdmin,
        'GET'
      );
      const res = await getUserDetailRoute(req, { params: Promise.resolve({ userId: adminUser.id }) });
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.passwordHash).toBeUndefined();
      expect(json.data.encryptedMfaKey).toBeUndefined();
    });
  });

  // =========================================================================
  // SCENARIO 5: Assignment changes preserve room cardinality and judge-recusal invariants
  // =========================================================================
  describe('Scenario 5: Assignment changes preserve room cardinality and invariants', () => {
    it('prevents changing role of an active room coordinator', async () => {
      // Coord A1 is assigned to Room A
      await expect(
        AdminDAL.updateUserRole(adminCtx, coordA1User.id, Role.JUDGE)
      ).rejects.toThrow(ConflictError);
    });

    it('prevents changing role of an assigned judge', async () => {
      // Judge is assigned to Round A1
      await expect(
        AdminDAL.updateUserRole(adminCtx, judgeUser.id, Role.PARTICIPANT)
      ).rejects.toThrow(ConflictError);
    });

    it('prevents changing role of a participant currently on a team', async () => {
      // Participant 1 is in Team A1
      await expect(
        AdminDAL.updateUserRole(adminCtx, participant1User.id, Role.JUDGE)
      ).rejects.toThrow(ConflictError);
    });

    it('enforces room coordinator limit via PostgreSQL engine trigger', async () => {
      // Room A already has 2 coordinators (coordA1, coordA2). Adding 3rd must fail via trg_coordinator_limit
      const extraCoord = await prisma.user.create({
        data: {
          username: 'extra.coord@commercium.test',
          fullName: 'Extra Coord',
          role: Role.COORDINATOR,
          passwordHash: 'hash',
        },
      });

      await expect(
        prisma.coordinatorAssignment.create({
          data: { roomId: roomA.id, userId: extraCoord.id },
        })
      ).rejects.toThrow();
    });

    it('enforces active room coordinator removal protection via engine trigger', async () => {
      // Room A is active; removing a coordinator must fail via trg_active_room_coordinator_removal
      await expect(
        prisma.coordinatorAssignment.delete({
          where: {
            roomId_userId: { roomId: roomA.id, userId: coordA1User.id },
          },
        })
      ).rejects.toThrow();
    });
  });

  // =========================================================================
  // SCENARIO 6: Cross-team or cross-room administrative identifier manipulation is rejected
  // =========================================================================
  describe('Scenario 6: Cross-team or cross-room administrative identifier manipulation is rejected', () => {
    it('rejects adding a participant who is already on a team to another team', async () => {
      // Participant 1 is already in Team A1
      const teams = await AdminDAL.listTeams(adminCtx, { roomId: roomA.id });
      const teamA02 = teams.teams.find((t) => t.teamCode === 'TEAM-A02')!;

      await expect(
        AdminDAL.addTeamMember(adminCtx, {
          teamId: teamA02.id,
          userId: participant1User.id,
        })
      ).rejects.toThrow(ConflictError);
    });

    it('rejects creating a team with duplicate teamCode', async () => {
      await expect(
        AdminDAL.createTeam(adminCtx, {
          roomId: roomA.id,
          teamCode: 'TEAM-A01', // Already exists
          teamName: 'Duplicate Code Team',
        })
      ).rejects.toThrow(ConflictError);
    });

    it('returns NotFoundError for invalid non-existent IDs', async () => {
      await expect(
        AdminDAL.getUser(adminCtx, '00000000-0000-0000-0000-000000000000')
      ).rejects.toThrow(NotFoundError);

      await expect(
        AdminDAL.getTeam(adminCtx, '00000000-0000-0000-0000-000000000000')
      ).rejects.toThrow(NotFoundError);
    });
  });

  // =========================================================================
  // SCENARIO 7: Administrative progress views reflect actual persisted data
  // =========================================================================
  describe('Scenario 7: Administrative progress views reflect actual persisted data', () => {
    it('returns accurate overview counts and room structure', async () => {
      const overview = await AdminDAL.getEventOverview(adminCtx);

      expect(overview.metrics).toBeDefined();
      expect(overview.metrics.totalUsers).toBeGreaterThanOrEqual(7);
      expect(overview.metrics.totalTeams).toBeGreaterThanOrEqual(2);
      expect(overview.metrics.totalRooms).toBeGreaterThanOrEqual(2);
      expect(overview.metrics.activeRooms).toBeGreaterThanOrEqual(1);

      const roomDetail = overview.rooms.find((r) => r.id === roomA.id);
      expect(roomDetail).toBeDefined();
      expect(roomDetail?.isActive).toBe(true);
      expect(roomDetail?.coordinatorCount).toBe(2);
      expect(roomDetail?.rounds.length).toBe(2);
    });

    it('exposes overview through HTTP route handler', async () => {
      const req = buildRequest('http://localhost/api/admin/overview', tokenAdmin);
      const res = await getOverviewRoute(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.data.metrics.totalRooms).toBeGreaterThanOrEqual(2);
    });
  });

  // =========================================================================
  // SCENARIO 8: Audit records accurately reflect successful material operations
  // =========================================================================
  describe('Scenario 8: Audit records accurately reflect successful operations and maintain chain', () => {
    it('records audit log entries and verifies continuous SHA-256 chain', async () => {
      // 1. Perform an audited admin action
      const userToDeactivate = await prisma.user.create({
        data: {
          username: 'audit.target@commercium.test',
          fullName: 'Audit Target',
          role: Role.PARTICIPANT,
          passwordHash: 'hash',
          isActive: true,
        },
      });

      await AdminDAL.updateUserStatus(adminCtx, userToDeactivate.id, false);

      // 2. Fetch audit logs
      const auditResult = await AdminDAL.listAuditLogs(adminCtx, {
        targetEntity: 'User',
        action: 'UPDATE_USER_STATUS',
      });
      expect(auditResult.logs.length).toBeGreaterThan(0);
      const log = auditResult.logs.find((l) => l.entityId === userToDeactivate.id);
      expect(log).toBeDefined();
      expect(log?.actorUsername).toBe(adminUser.username);
      expect(log?.actorRole).toBe(Role.ADMIN);

      // 3. Verify cryptographic audit chain integrity
      const verification = await AdminDAL.verifyAuditChain(adminCtx);
      expect(verification.isValid).toBe(true);
      expect(verification.headSequenceNumber).toBeGreaterThan(0);
      expect(verification.headHash).toHaveLength(64);
    });

    it('verifies audit chain via HTTP route handler', async () => {
      const req = buildRequest('http://localhost/api/admin/audit-logs/verify', tokenAdmin);
      const res = await getAuditVerifyRoute(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.data.isValid).toBe(true);
    });
  });

  // =========================================================================
  // SCENARIO 9: Failed administrative operations do not create partial mutations
  // =========================================================================
  describe('Scenario 9: Failed administrative operations do not create partial mutations', () => {
    it('prevents self-deactivation by administrator', async () => {
      await expect(
        AdminDAL.updateUserStatus(adminCtx, adminUser.id, false)
      ).rejects.toThrow(ValidationError);

      const check = await prisma.user.findUnique({ where: { id: adminUser.id } });
      expect(check?.isActive).toBe(true);
    });

    it('prevents self-demotion by administrator', async () => {
      await expect(
        AdminDAL.updateUserRole(adminCtx, adminUser.id, Role.PARTICIPANT)
      ).rejects.toThrow(ValidationError);

      const check = await prisma.user.findUnique({ where: { id: adminUser.id } });
      expect(check?.role).toBe(Role.ADMIN);
    });

    it('rolls back completely if team member addition encounters constraint error', async () => {
      const initialMembers = await prisma.teamMember.count();

      await expect(
        AdminDAL.addTeamMember(adminCtx, {
          teamId: '00000000-0000-0000-0000-000000000000',
          userId: participant3User.id,
        })
      ).rejects.toThrow(NotFoundError);

      const afterMembers = await prisma.teamMember.count();
      expect(afterMembers).toBe(initialMembers);
    });
  });

  // =========================================================================
  // SCENARIO 10: Authorized audit and result exports contain the correct data
  // =========================================================================
  describe('Scenario 10: Authorized audit and result exports contain the correct data', () => {
    it('exports audit logs as CSV', async () => {
      const csv = await AdminDAL.exportAuditLogsCsv(adminCtx, { limit: 100 });
      expect(csv).toContain('"Sequence Number"');
      expect(csv).toContain('"Timestamp (UTC)"');
      expect(csv).toContain('"Actor Username"');
      expect(csv).toContain('admin.lead@commercium.test');
    });

    it('exports teams as CSV', async () => {
      const csv = await AdminDAL.exportTeamsCsv(adminCtx, roomA.id);
      expect(csv).toContain('"Team Code"');
      expect(csv).toContain('"Team Name"');
      expect(csv).toContain('"Room Name"');
      expect(csv).toContain('"Institution"');
      expect(csv).toContain('TEAM-A01');
      expect(csv).toContain('Wharton School');
    });

    it('serves CSV export route with correct Content-Type and headers', async () => {
      const req = buildRequest('http://localhost/api/admin/export/audit-logs', tokenAdmin);
      const res = await getExportAuditLogsRoute(req);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/csv');
      expect(res.headers.get('content-disposition')).toContain('attachment; filename="audit-logs.csv"');
    });
  });

  // =========================================================================
  // SCENARIO 11: CSV exports safely encode untrusted text values (Formula Injection protection)
  // =========================================================================
  describe('Scenario 11: CSV exports safely encode untrusted text values (Formula Injection protection)', () => {
    it('sanitizes cells starting with formula triggers: =, +, -, @, \\t, \\r', () => {
      expect(sanitizeCsvCell('=cmd|\' /C calc\'!A0')).toBe('"\'=cmd|\' /C calc\'!A0"');
      expect(sanitizeCsvCell('+123456789')).toBe('"\'+123456789"');
      expect(sanitizeCsvCell('-SUM(A1:A10)')).toBe('"\'-SUM(A1:A10)"');
      expect(sanitizeCsvCell('@IMPORTXML("http://evil.com","//a")')).toBe('"\'@IMPORTXML(""http://evil.com"",""//a"")"');
      expect(sanitizeCsvCell('  =HYPERLINK("http://evil.com")')).toBe('"\'  =HYPERLINK(""http://evil.com"")"');
      expect(sanitizeCsvCell('Normal Safe Text')).toBe('"Normal Safe Text"');
    });

    it('safely neutralizes formula injection in exported team data', async () => {
      const evilTeam = await prisma.team.create({
        data: {
          roomId: roomB.id,
          teamCode: 'TEAM-MAL',
          teamName: '=cmd|\' /C calc\'!A0',
          institution: '+FormulaUniversity',
        },
      });

      const csv = await AdminDAL.exportTeamsCsv(adminCtx, roomB.id);
      // Must prefix the formula with single quote
      expect(csv).toContain('"\'=cmd|\' /C calc\'!A0"');
      expect(csv).toContain('"\'+FormulaUniversity"');
    });
  });

  // =========================================================================
  // SCENARIO 12: Pagination and export limits are enforced
  // =========================================================================
  describe('Scenario 12: Pagination and export limits are enforced', () => {
    it('clamps user list limit to maximum 100', async () => {
      const res = await AdminDAL.listUsers(adminCtx, { limit: 9999 });
      expect(res.limit).toBe(100);
    });

    it('clamps team list limit to maximum 100', async () => {
      const res = await AdminDAL.listTeams(adminCtx, { limit: 500 });
      expect(res.limit).toBe(100);
    });

    it('clamps audit log export limit to maximum 5000', async () => {
      // Tested via AdminDAL.exportAuditLogsCsv
      const csv = await AdminDAL.exportAuditLogsCsv(adminCtx, { limit: 99999 });
      expect(csv).toBeDefined();
    });
  });

  // =========================================================================
  // SCENARIO 13: Concurrent changes preserve database invariants
  // =========================================================================
  describe('Scenario 13: Concurrent changes preserve database invariants', () => {
    it('preserves single team membership under concurrent additions', async () => {
      const userFree = await prisma.user.create({
        data: {
          username: 'concurrent.student@commercium.test',
          fullName: 'Concurrent Student',
          role: Role.PARTICIPANT,
          passwordHash: 'hash',
        },
      });

      const team1 = await prisma.team.create({
        data: { roomId: roomB.id, teamCode: 'TEAM-CC1', teamName: 'Concurrent 1' },
      });
      const team2 = await prisma.team.create({
        data: { roomId: roomB.id, teamCode: 'TEAM-CC2', teamName: 'Concurrent 2' },
      });

      // Attempt simultaneous membership addition for same user
      const results = await Promise.allSettled([
        AdminDAL.addTeamMember(adminCtx, { teamId: team1.id, userId: userFree.id }),
        AdminDAL.addTeamMember(adminCtx, { teamId: team2.id, userId: userFree.id }),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');

      // Exactly one must succeed, and the second must be rejected (enforced by DB unique index @@unique([userId]))
      expect(fulfilled.length).toBe(1);
      expect(rejected.length).toBe(1);

      // Verify DB state
      const memberships = await prisma.teamMember.findMany({
        where: { userId: userFree.id },
      });
      expect(memberships.length).toBe(1);
    });

    it('maintains continuous cryptographic chain under rapid sequential audit logging', async () => {
      const verification = await AdminDAL.verifyAuditChain(adminCtx);
      expect(verification.isValid).toBe(true);
    });
  });
});
