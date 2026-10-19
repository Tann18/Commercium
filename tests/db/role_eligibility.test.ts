import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { Role } from '@prisma/client';

describe('Role Invariants: Coordinator & Judge Role Eligibility Triggers', () => {
  let eventId: string;
  let roomId: string;
  let roundId: string;
  let participantUserId: string;
  let coordinatorUserId: string;
  let judgeUserId: string;

  beforeAll(async () => {
    await truncateDatabase();
    // Seed test users
    const participant = await prisma.user.create({
      data: {
        username: 'student_user@test.com',
        passwordHash: 'dummy_hash',
        role: Role.PARTICIPANT,
        fullName: 'Student User',
      },
    });
    const coordinator = await prisma.user.create({
      data: {
        username: 'coord_user@test.com',
        passwordHash: 'dummy_hash',
        role: Role.COORDINATOR,
        fullName: 'Coordinator User',
      },
    });
    const judge = await prisma.user.create({
      data: {
        username: 'judge_user@test.com',
        passwordHash: 'dummy_hash',
        role: Role.JUDGE,
        fullName: 'Judge User',
      },
    });

    participantUserId = participant.id;
    coordinatorUserId = coordinator.id;
    judgeUserId = judge.id;

    const event = await prisma.event.create({
      data: {
        name: 'Role Test Event',
        startDateUtc: new Date(),
        endDateUtc: new Date(Date.now() + 86400000),
      },
    });
    eventId = event.id;

    const room = await prisma.eventRoom.create({
      data: {
        eventId,
        name: 'Room Role Check',
      },
    });
    roomId = room.id;

    const round = await prisma.round.create({
      data: {
        roomId,
        roundNumber: 1,
        title: 'Preliminary Round',
        scheduledReleaseUtc: new Date(),
        deadlineUtc: new Date(Date.now() + 3600000),
      },
    });
    roundId = round.id;
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('rejects assigning a PARTICIPANT to a CoordinatorAssignment', async () => {
    await expect(
      prisma.coordinatorAssignment.create({
        data: {
          roomId,
          userId: participantUserId,
        },
      })
    ).rejects.toThrow(/not eligible for coordinator assignment/i);
  });

  it('accepts assigning a COORDINATOR to a CoordinatorAssignment', async () => {
    const assignment = await prisma.coordinatorAssignment.create({
      data: {
        roomId,
        userId: coordinatorUserId,
      },
    });
    expect(assignment.id).toBeDefined();
  });

  it('rejects assigning a PARTICIPANT or COORDINATOR to a JudgeAssignment', async () => {
    await expect(
      prisma.judgeAssignment.create({
        data: {
          roomId,
          roundId,
          judgeId: participantUserId,
        },
      })
    ).rejects.toThrow(/not eligible for judge assignment/i);

    await expect(
      prisma.judgeAssignment.create({
        data: {
          roomId,
          roundId,
          judgeId: coordinatorUserId,
        },
      })
    ).rejects.toThrow(/not eligible for judge assignment/i);
  });

  it('accepts assigning a JUDGE to a JudgeAssignment', async () => {
    const ja = await prisma.judgeAssignment.create({
      data: {
        roomId,
        roundId,
        judgeId: judgeUserId,
      },
    });
    expect(ja.id).toBeDefined();
  });
});
