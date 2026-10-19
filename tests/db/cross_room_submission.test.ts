import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { Role } from '@prisma/client';

describe('INV-02: Cross-Room Submission & Judge-Team Isolation', () => {
  let eventId: string;
  let roomAId: string;
  let roomBId: string;
  let teamInRoomAId: string;
  let teamInRoomBId: string;
  let roundInRoomAId: string;
  let roundInRoomBId: string;
  let judgeInRoomAId: string;

  beforeAll(async () => {
    await truncateDatabase();
    // Seed event & two rooms
    const event = await prisma.event.create({
      data: {
        name: 'Isolation Test Event',
        startDateUtc: new Date(),
        endDateUtc: new Date(Date.now() + 86400000),
      },
    });
    eventId = event.id;

    const roomA = await prisma.eventRoom.create({
      data: { eventId, name: 'Room Isolated Alpha' },
    });
    const roomB = await prisma.eventRoom.create({
      data: { eventId, name: 'Room Isolated Beta' },
    });
    roomAId = roomA.id;
    roomBId = roomB.id;

    // Seed team in Room A
    const teamA = await prisma.team.create({
      data: {
        roomId: roomAId,
        teamCode: 'TEAM-A01',
        teamName: 'Team Alpha 1',
      },
    });
    teamInRoomAId = teamA.id;

    // Seed team in Room B
    const teamB = await prisma.team.create({
      data: {
        roomId: roomBId,
        teamCode: 'TEAM-B01',
        teamName: 'Team Beta 1',
      },
    });
    teamInRoomBId = teamB.id;

    // Seed round in Room A
    const roundA = await prisma.round.create({
      data: {
        roomId: roomAId,
        roundNumber: 1,
        title: 'Round A1',
        scheduledReleaseUtc: new Date(),
        deadlineUtc: new Date(Date.now() + 3600000),
      },
    });
    roundInRoomAId = roundA.id;

    // Seed round in Room B
    const roundB = await prisma.round.create({
      data: {
        roomId: roomBId,
        roundNumber: 1,
        title: 'Round B1',
        scheduledReleaseUtc: new Date(),
        deadlineUtc: new Date(Date.now() + 3600000),
      },
    });
    roundInRoomBId = roundB.id;

    // Seed Judge user
    const judgeUser = await prisma.user.create({
      data: {
        username: 'judge_iso@test.com',
        passwordHash: 'h',
        role: Role.JUDGE,
        fullName: 'Judge Isolation',
      },
    });

    // Assign Judge to Round A in Room A
    const ja = await prisma.judgeAssignment.create({
      data: {
        roomId: roomAId,
        roundId: roundInRoomAId,
        judgeId: judgeUser.id,
      },
    });
    judgeInRoomAId = ja.id;
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('allows TeamSubmission when team and round share the exact same room', async () => {
    const submission = await prisma.teamSubmission.create({
      data: {
        roomId: roomAId,
        roundId: roundInRoomAId,
        teamId: teamInRoomAId,
      },
    });
    expect(submission.id).toBeDefined();
    expect(submission.roomId).toBe(roomAId);
  });

  it('rejects TeamSubmission when team is in Room A but round is in Room B (via composite FK)', async () => {
    // Attempt inserting submission pointing teamA to roundB under roomA
    await expect(
      prisma.teamSubmission.create({
        data: {
          roomId: roomAId,
          roundId: roundInRoomBId, // In room B!
          teamId: teamInRoomAId,   // In room A
        },
      })
    ).rejects.toThrow();

    // Attempt inserting submission pointing teamA to roundB under roomB
    await expect(
      prisma.teamSubmission.create({
        data: {
          roomId: roomBId,
          roundId: roundInRoomBId, // In room B
          teamId: teamInRoomAId,   // In room A!
        },
      })
    ).rejects.toThrow();
  });

  it('allows JudgeTeamAssignment when judge assignment and team share the exact same room', async () => {
    const jta = await prisma.judgeTeamAssignment.create({
      data: {
        roomId: roomAId,
        judgeAssignmentId: judgeInRoomAId,
        teamId: teamInRoomAId,
      },
    });
    expect(jta.id).toBeDefined();
  });

  it('rejects JudgeTeamAssignment when judge is in Room A but team is in Room B (cross-room evaluation breach)', async () => {
    // Attempt assigning judge from Room A to team in Room B
    await expect(
      prisma.judgeTeamAssignment.create({
        data: {
          roomId: roomAId,
          judgeAssignmentId: judgeInRoomAId,
          teamId: teamInRoomBId, // Team is in Room B!
        },
      })
    ).rejects.toThrow();
  });
});
