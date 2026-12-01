import { beforeAll, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { Role } from '@prisma/client';
import { POST as login } from '../../src/app/api/auth/login/route';
import { GET as listTeams } from '../../src/app/api/admin/teams/route';
import { GET as exportTeams } from '../../src/app/api/admin/export/teams/route';
import { GET as exportSubmissions } from '../../src/app/api/admin/export/submissions/route';
import { GET as getRoomLock, POST as setRoomLock } from '../../src/app/api/coordinator/room-lock/route';
import { RateLimiter } from '../../src/server/auth/rate-limiter';
import { CredentialService } from '../../src/server/auth/credentials';
import { AuthDAL } from '../../src/server/dal/auth';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';

describe('Desk verification and coordinator room isolation', () => {
  const username = 'desk-participant@example.test';
  const password = 'Fixture-only-password-123';
  let participantId: string;
  let ownRoomId: string;
  let otherRoomId: string;
  let coordinatorToken: string;

  beforeAll(async () => {
    await truncateDatabase();
    const passwordHash = await CredentialService.hashPassword(password);
    const event = await prisma.event.create({
      data: { name: 'Security fixture', startDateUtc: new Date(0), endDateUtc: new Date(86400000) },
    });
    const ownRoom = await prisma.eventRoom.create({ data: { eventId: event.id, name: 'Own room' } });
    const otherRoom = await prisma.eventRoom.create({ data: { eventId: event.id, name: 'Other room' } });
    ownRoomId = ownRoom.id;
    otherRoomId = otherRoom.id;
    const ownTeam = await prisma.team.create({
      data: { roomId: ownRoomId, teamCode: 'OWN', teamName: 'Own team' },
    });
    const otherTeam = await prisma.team.create({
      data: { roomId: otherRoomId, teamCode: 'OTHER', teamName: 'Other team' },
    });
    for (const team of [ownTeam, otherTeam]) {
      const round = await prisma.round.create({
        data: {
          roomId: team.roomId,
          roundNumber: 1,
          title: 'Test round',
          scheduledReleaseUtc: new Date(0),
          deadlineUtc: new Date(86400000),
          allowedMimeTypes: ['application/pdf'],
        },
      });
      await prisma.teamSubmission.create({ data: { roomId: team.roomId, teamId: team.id, roundId: round.id } });
    }
    const participant = await prisma.user.create({
      data: { username, passwordHash, role: Role.PARTICIPANT, fullName: 'Desk participant' },
    });
    participantId = participant.id;
    await prisma.teamMember.create({ data: { teamId: ownTeam.id, userId: participantId } });
    const coordinator = await prisma.user.create({
      data: { username: 'coordinator@example.test', passwordHash, role: Role.COORDINATOR, fullName: 'Room coordinator' },
    });
    await prisma.coordinatorAssignment.create({ data: { roomId: ownRoomId, userId: coordinator.id } });
    coordinatorToken = await AuthDAL.createSession(coordinator.id, '127.0.0.1', 'Security test');
  });

  function submit(data: object) {
    return login(new NextRequest('http://localhost/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data),
    }));
  }

  it('requires credentials at redemption and issues a single session under concurrent replay', async () => {
    const challenge = await submit({ username, password });
    expect((await challenge.json()).status).toBe('VERIFICATION_REQUIRED');
    expect(challenge.cookies.get('session_token')).toBeUndefined();
    expect(await prisma.session.count({ where: { userId: participantId } })).toBe(0);

    const { code } = await prisma.participantLoginVerification.findFirstOrThrow({ where: { userId: participantId } });
    expect((await submit({ userId: participantId, verificationCode: code })).status).toBe(400);
    expect((await submit({ username, password: 'wrong-password', verificationCode: code })).status).toBe(401);

    const responses = await Promise.all([
      submit({ username, password, verificationCode: code }),
      submit({ username, password, verificationCode: code }),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 401]);
    expect(responses.filter((response) => response.cookies.has('session_token'))).toHaveLength(1);
    expect(await prisma.session.count({ where: { userId: participantId } })).toBe(1);
  });

  it('limits password-verified PIN guesses even when the caller changes IP headers', async () => {
    await RateLimiter.resetKey(`desk:user:${participantId}`);
    const code = '000000';
    for (let attempt = 0; attempt < 5; attempt++) {
      const response = await submit({ username, password, verificationCode: code });
      expect(response.status).toBe(401);
    }
    const response = await login(new NextRequest('http://localhost/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.90' },
      body: JSON.stringify({ username, password, verificationCode: code }),
    }));
    expect(response.status).toBe(429);
  });

  it('scopes coordinator queries without a filter and forbids an explicit foreign room', async () => {
    const headers = { authorization: `Bearer ${coordinatorToken}` };
    const scoped = await listTeams(new NextRequest('http://localhost/api/admin/teams', { headers }));
    expect((await scoped.json()).data.teams.map((team: { teamCode: string }) => team.teamCode)).toEqual(['OWN']);

    const foreign = await listTeams(new NextRequest(`http://localhost/api/admin/teams?roomId=${otherRoomId}`, { headers }));
    expect(foreign.status).toBe(403);

    const csv = await exportTeams(new NextRequest('http://localhost/api/admin/export/teams', { headers }));
    expect(csv.status).toBe(200);
    const text = await csv.text();
    expect(text).toContain('OWN');
    expect(text).not.toContain('OTHER');

    const submissions = await exportSubmissions(new NextRequest(
      'http://localhost/api/admin/export/submissions?format=csv', { headers }
    ));
    expect(submissions.status).toBe(200);
    const submissionCsv = await submissions.text();
    expect(submissionCsv).toContain('OWN');
    expect(submissionCsv).not.toContain('OTHER');
  });

  it('allows coordinator to open room for direct participant login and re-lock it for desk codes', async () => {
    const cookieHeader = { cookie: `session_token=${coordinatorToken}`, 'content-type': 'application/json' };

    const initial = await getRoomLock(new NextRequest('http://localhost/api/coordinator/room-lock', { headers: cookieHeader }));
    expect(initial.status).toBe(200);
    expect((await initial.json()).isLoginLocked).toBe(true);

    // Open the room -> participant logs in directly without a 6-digit code
    const opened = await setRoomLock(new NextRequest('http://localhost/api/coordinator/room-lock', {
      method: 'POST',
      headers: cookieHeader,
      body: JSON.stringify({ isLoginLocked: false }),
    }));
    expect(opened.status).toBe(200);
    expect((await opened.json()).isLoginLocked).toBe(false);

    const directLogin = await submit({ username, password });
    expect(directLogin.status).toBe(200);
    expect((await directLogin.json()).status).toBe('AUTHENTICATED');
    expect(directLogin.cookies.get('session_token')).toBeDefined();

    // Lock the room -> participant again requires 6-digit desk code
    const locked = await setRoomLock(new NextRequest('http://localhost/api/coordinator/room-lock', {
      method: 'POST',
      headers: cookieHeader,
      body: JSON.stringify({ isLoginLocked: true }),
    }));
    expect(locked.status).toBe(200);
    expect((await locked.json()).isLoginLocked).toBe(true);

    const lockedLogin = await submit({ username, password });
    expect(lockedLogin.status).toBe(200);
    expect((await lockedLogin.json()).status).toBe('VERIFICATION_REQUIRED');
  });
});
