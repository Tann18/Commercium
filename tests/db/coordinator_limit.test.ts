import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { Role } from '@prisma/client';

describe('INV-01: Two-Coordinator Limit & Concurrency Row Lock', () => {
  let eventId: string;
  let room1Id: string;
  let room2Id: string;
  let userCoord1Id: string;
  let userCoord2Id: string;
  let userCoord3Id: string;
  let userCoord4Id: string;

  beforeAll(async () => {
    // Clean up test data
    await truncateDatabase();

    // Seed test users with role COORDINATOR
    const u1 = await prisma.user.create({
      data: {
        username: 'coord1@test.com',
        passwordHash: 'argon2_dummy_hash',
        role: Role.COORDINATOR,
        fullName: 'Coordinator 1',
      },
    });
    const u2 = await prisma.user.create({
      data: {
        username: 'coord2@test.com',
        passwordHash: 'argon2_dummy_hash',
        role: Role.COORDINATOR,
        fullName: 'Coordinator 2',
      },
    });
    const u3 = await prisma.user.create({
      data: {
        username: 'coord3@test.com',
        passwordHash: 'argon2_dummy_hash',
        role: Role.COORDINATOR,
        fullName: 'Coordinator 3',
      },
    });
    const u4 = await prisma.user.create({
      data: {
        username: 'coord4@test.com',
        passwordHash: 'argon2_dummy_hash',
        role: Role.COORDINATOR,
        fullName: 'Coordinator 4',
      },
    });

    userCoord1Id = u1.id;
    userCoord2Id = u2.id;
    userCoord3Id = u3.id;
    userCoord4Id = u4.id;

    // Seed event & rooms
    const event = await prisma.event.create({
      data: {
        name: 'Annual Case Competition',
        startDateUtc: new Date(),
        endDateUtc: new Date(Date.now() + 86400000),
      },
    });
    eventId = event.id;

    const r1 = await prisma.eventRoom.create({
      data: {
        eventId,
        name: 'Room Alpha',
      },
    });
    const r2 = await prisma.eventRoom.create({
      data: {
        eventId,
        name: 'Room Beta',
      },
    });
    room1Id = r1.id;
    room2Id = r2.id;
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('allows up to 2 coordinators in a room', async () => {
    const a1 = await prisma.coordinatorAssignment.create({
      data: {
        roomId: room1Id,
        userId: userCoord1Id,
      },
    });
    expect(a1.id).toBeDefined();

    const a2 = await prisma.coordinatorAssignment.create({
      data: {
        roomId: room1Id,
        userId: userCoord2Id,
      },
    });
    expect(a2.id).toBeDefined();
  });

  it('rejects a 3rd coordinator assignment to the same room via PostgreSQL trigger', async () => {
    await expect(
      prisma.coordinatorAssignment.create({
        data: {
          roomId: room1Id,
          userId: userCoord3Id,
        },
      })
    ).rejects.toThrow(/already has the maximum permitted 2 coordinators/i);
  });

  it('allows updating an existing assignment in the same room without false trigger firing', async () => {
    const existing = await prisma.coordinatorAssignment.findUniqueOrThrow({
      where: {
        roomId_userId: {
          roomId: room1Id,
          userId: userCoord1Id,
        },
      },
    });

    // Update with same roomId
    const updated = await prisma.coordinatorAssignment.update({
      where: { id: existing.id },
      data: { roomId: room1Id },
    });
    expect(updated.roomId).toBe(room1Id);
  });

  it('rejects moving an assignment to a room that already has 2 coordinators', async () => {
    // Assign coord4 to room2
    const b1 = await prisma.coordinatorAssignment.create({
      data: {
        roomId: room2Id,
        userId: userCoord4Id,
      },
    });

    // Attempt to move b1 to room1 (which already has 2 coordinators)
    await expect(
      prisma.coordinatorAssignment.update({
        where: { id: b1.id },
        data: { roomId: room1Id },
      })
    ).rejects.toThrow(/already has the maximum permitted 2 coordinators/i);
  });

  it('handles concurrent assignment races cleanly: exactly 2 succeed and 1 is rejected', async () => {
    // Create fresh room Gamma
    const gamma = await prisma.eventRoom.create({
      data: {
        eventId,
        name: 'Room Gamma',
      },
    });

    // Create 3 additional coordinator users
    const c1 = await prisma.user.create({
      data: { username: 'c1@test.com', passwordHash: 'h', role: Role.COORDINATOR, fullName: 'C1' },
    });
    const c2 = await prisma.user.create({
      data: { username: 'c2@test.com', passwordHash: 'h', role: Role.COORDINATOR, fullName: 'C2' },
    });
    const c3 = await prisma.user.create({
      data: { username: 'c3@test.com', passwordHash: 'h', role: Role.COORDINATOR, fullName: 'C3' },
    });

    // Fire 3 concurrent insert promises
    const results = await Promise.allSettled([
      prisma.coordinatorAssignment.create({ data: { roomId: gamma.id, userId: c1.id } }),
      prisma.coordinatorAssignment.create({ data: { roomId: gamma.id, userId: c2.id } }),
      prisma.coordinatorAssignment.create({ data: { roomId: gamma.id, userId: c3.id } }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(fulfilled.length).toBe(2);
    expect(rejected.length).toBe(1);

    const countInDb = await prisma.coordinatorAssignment.count({
      where: { roomId: gamma.id },
    });
    expect(countInDb).toBe(2);
  });
});
