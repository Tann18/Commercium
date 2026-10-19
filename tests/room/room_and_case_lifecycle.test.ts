import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { RoomDAL } from '../../src/server/dal/room';
import { RoundDAL } from '../../src/server/dal/round';
import { CaseDAL } from '../../src/server/dal/case';
import { UploadReservationDAL } from '../../src/server/upload/reservation';
import { CaseReleaseWorker, CaseScheduler } from '../../src/server/queue/case-worker';
import { SessionContext, AuthorizationError, ValidationError, ConflictError } from '../../src/server/dal/types';
import { Role, RoundStatus } from '@prisma/client';
import { S3StorageDriver } from '../../src/server/storage/s3-driver';

// Mock storage driver for isolated tests
class MockCaseStorageDriver extends S3StorageDriver {
  public storedObjects = new Map<string, { body: Buffer; contentType: string }>();

  constructor() {
    super();
  }

  override async putObject(
    bucket: string,
    key: string,
    body: Buffer | Uint8Array,
    contentType: string = 'application/octet-stream'
  ): Promise<{ eTag: string }> {
    this.storedObjects.set(`${bucket}/${key}`, { body: Buffer.from(body), contentType });
    return { eTag: 'etag_mock_' + Date.now() };
  }

  override async getPresignedDownloadUrl(
    bucket: string,
    key: string,
    expiresInSeconds: number = 300
  ): Promise<string> {
    return `https://mock-storage.local/${bucket}/${key}?expires=${expiresInSeconds}`;
  }

  override async getPresignedUploadUrl(
    bucket: string,
    key: string,
    expectedMimeType: string,
    expiresInSeconds: number = 300
  ): Promise<string> {
    return `https://mock-storage.local/upload/${bucket}/${key}?expires=${expiresInSeconds}&mime=${expectedMimeType}`;
  }
}

describe('ROOM-01: Room Management, Round Configuration & Case Release Lifecycle', () => {
  let mockStorage: MockCaseStorageDriver;
  let eventAId: string;
  let eventBId: string;
  let roomAId: string;
  let roomBId: string;

  // Users
  let adminCtx: SessionContext;
  let coord1Ctx: SessionContext;
  let coord2Ctx: SessionContext;
  let coord3Ctx: SessionContext; // Room B coord
  let participant1Ctx: SessionContext; // Room A participant
  let participant2Ctx: SessionContext; // Room B participant

  let teamAId: string;
  let teamBId: string;

  beforeAll(async () => {
    await truncateDatabase();
    mockStorage = new MockCaseStorageDriver();

    // 1. Seed Users
    const adminUser = await prisma.user.create({
      data: { username: 'admin@micfe.org', fullName: 'Admin User', role: Role.ADMIN, passwordHash: 'hash' },
    });
    const c1 = await prisma.user.create({
      data: { username: 'coord1@micfe.org', fullName: 'Coordinator 1', role: Role.COORDINATOR, passwordHash: 'hash' },
    });
    const c2 = await prisma.user.create({
      data: { username: 'coord2@micfe.org', fullName: 'Coordinator 2', role: Role.COORDINATOR, passwordHash: 'hash' },
    });
    const c3 = await prisma.user.create({
      data: { username: 'coord3@micfe.org', fullName: 'Coordinator 3', role: Role.COORDINATOR, passwordHash: 'hash' },
    });
    const p1 = await prisma.user.create({
      data: { username: 'part1@micfe.org', fullName: 'Participant 1', role: Role.PARTICIPANT, passwordHash: 'hash' },
    });
    const p2 = await prisma.user.create({
      data: { username: 'part2@micfe.org', fullName: 'Participant 2', role: Role.PARTICIPANT, passwordHash: 'hash' },
    });

    const createCtx = (user: any): SessionContext => ({
      session: {
        id: `sess_${user.id}`,
        userId: user.id,
        expiresAtUtc: new Date(Date.now() + 86400000),
        ipAddress: '127.0.0.1',
        userAgent: 'Vitest/Test-Agent',
      },
      user: {
        id: user.id,
        username: user.username,
        role: user.role,
        fullName: user.fullName,
        isActive: true,
      },
    });

    adminCtx = createCtx(adminUser);
    coord1Ctx = createCtx(c1);
    coord2Ctx = createCtx(c2);
    coord3Ctx = createCtx(c3);
    participant1Ctx = createCtx(p1);
    participant2Ctx = createCtx(p2);

    // 2. Seed Events
    const evA = await prisma.event.create({
      data: {
        name: 'National Championship 2026',
        startDateUtc: new Date(),
        endDateUtc: new Date(Date.now() + 86400000 * 7),
      },
    });
    eventAId = evA.id;

    const evB = await prisma.event.create({
      data: {
        name: 'Regional Qualifier 2026',
        startDateUtc: new Date(),
        endDateUtc: new Date(Date.now() + 86400000 * 7),
      },
    });
    eventBId = evB.id;

    // 3. Seed Rooms
    const rA = await RoomDAL.createRoom(adminCtx, { eventId: eventAId, name: 'Room Alpha' });
    const rB = await RoomDAL.createRoom(adminCtx, { eventId: eventBId, name: 'Room Beta' });
    roomAId = rA.id;
    roomBId = rB.id;

    // 4. Seed Teams
    const teamA = await prisma.team.create({
      data: { roomId: roomAId, teamCode: 'TEAM_ALPHA_1', teamName: 'Alpha Titans' },
    });
    teamAId = teamA.id;
    await prisma.teamMember.create({
      data: { teamId: teamAId, userId: participant1Ctx.user.id, roleInTeam: 'LEADER' },
    });

    const teamB = await prisma.team.create({
      data: { roomId: roomBId, teamCode: 'TEAM_BETA_1', teamName: 'Beta Bulldogs' },
    });
    teamBId = teamB.id;
    await prisma.teamMember.create({
      data: { teamId: teamBId, userId: participant2Ctx.user.id, roleInTeam: 'LEADER' },
    });

    // Assign coord3 to Room B
    await RoomDAL.assignCoordinator(adminCtx, { roomId: roomBId, userId: coord3Ctx.user.id });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  // ==========================================================================
  // Invariant 1: Room Activation & Coordinator Cardinality
  // ==========================================================================
  describe('Requirement 1 & 2: Room Coordinator Cardinality & Activation Invariant', () => {
    it('1a. Prevents room activation when room has 0 coordinators', async () => {
      await expect(RoomDAL.activateRoom(adminCtx, roomAId)).rejects.toThrow(
        /requires exactly 2 designated coordinators/i
      );
    });

    it('1b. Prevents room activation when room has only 1 coordinator', async () => {
      await RoomDAL.assignCoordinator(adminCtx, { roomId: roomAId, userId: coord1Ctx.user.id });

      await expect(RoomDAL.activateRoom(adminCtx, roomAId)).rejects.toThrow(
        /requires exactly 2 designated coordinators \(found 1\)/i
      );
    });

    it('1c. Allows activation once exactly 2 coordinators are assigned', async () => {
      await RoomDAL.assignCoordinator(adminCtx, { roomId: roomAId, userId: coord2Ctx.user.id });

      const activated = await RoomDAL.activateRoom(adminCtx, roomAId);
      expect(activated.isActive).toBe(true);

      const dbRoom = await prisma.eventRoom.findUniqueOrThrow({ where: { id: roomAId } });
      expect(dbRoom.isActive).toBe(true);
    });

    it('1d. Rejects assigning a 3rd coordinator via database trigger', async () => {
      // Create a 4th coordinator user
      const c4 = await prisma.user.create({
        data: { username: 'c4@micfe.org', fullName: 'Coordinator 4', role: Role.COORDINATOR, passwordHash: 'h' },
      });

      await expect(
        RoomDAL.assignCoordinator(adminCtx, { roomId: roomAId, userId: c4.id })
      ).rejects.toThrow(/already has the maximum permitted 2 coordinators/i);
    });

    it('1e. Rejects removing a coordinator from an active room via DAL and database trigger', async () => {
      // Attempt via DAL
      await expect(
        RoomDAL.removeCoordinator(adminCtx, { roomId: roomAId, userId: coord1Ctx.user.id })
      ).rejects.toThrow(/Cannot remove coordinator from an active room/i);

      // Attempt direct SQL deletion on active room to test database trigger trg_active_room_coordinator_removal
      await expect(
        prisma.coordinatorAssignment.delete({
          where: { roomId_userId: { roomId: roomAId, userId: coord1Ctx.user.id } },
        })
      ).rejects.toThrow(/Cannot remove coordinator assignment from active room/i);
    });

    it('1f. Allows coordinator removal after deactivating the room', async () => {
      const deactivated = await RoomDAL.deactivateRoom(adminCtx, roomAId);
      expect(deactivated.isActive).toBe(false);

      const removed = await RoomDAL.removeCoordinator(adminCtx, {
        roomId: roomAId,
        userId: coord2Ctx.user.id,
      });
      expect(removed.success).toBe(true);

      const remaining = await prisma.coordinatorAssignment.count({ where: { roomId: roomAId } });
      expect(remaining).toBe(1);

      // Re-assign coord2 to restore 2 coordinators and re-activate for subsequent tests
      await RoomDAL.assignCoordinator(adminCtx, { roomId: roomAId, userId: coord2Ctx.user.id });
      await RoomDAL.activateRoom(adminCtx, roomAId);
    });

    it('2a. Concurrency: Competing activations and assignments serialize without cardinality violation', async () => {
      // Create isolated test room Delta
      const delta = await RoomDAL.createRoom(adminCtx, { eventId: eventAId, name: 'Room Delta' });
      const dCoord1 = await prisma.user.create({
        data: { username: 'dc1@micfe.org', fullName: 'Delta C1', role: Role.COORDINATOR, passwordHash: 'h' },
      });
      const dCoord2 = await prisma.user.create({
        data: { username: 'dc2@micfe.org', fullName: 'Delta C2', role: Role.COORDINATOR, passwordHash: 'h' },
      });
      const dCoord3 = await prisma.user.create({
        data: { username: 'dc3@micfe.org', fullName: 'Delta C3', role: Role.COORDINATOR, passwordHash: 'h' },
      });

      // Fire concurrent assignments and activation
      const results = await Promise.allSettled([
        RoomDAL.assignCoordinator(adminCtx, { roomId: delta.id, userId: dCoord1.id }),
        RoomDAL.assignCoordinator(adminCtx, { roomId: delta.id, userId: dCoord2.id }),
        RoomDAL.assignCoordinator(adminCtx, { roomId: delta.id, userId: dCoord3.id }),
        RoomDAL.activateRoom(adminCtx, delta.id),
      ]);

      const count = await prisma.coordinatorAssignment.count({ where: { roomId: delta.id } });
      expect(count).toBe(2); // Never 3

      const deltaRoom = await prisma.eventRoom.findUniqueOrThrow({ where: { id: delta.id } });
      // If active, it MUST have exactly 2 coordinators
      if (deltaRoom.isActive) {
        expect(count).toBe(2);
      }
    });
  });

  // ==========================================================================
  // Invariant 3 & 10: Scope, Room Isolation & Cross-Room Boundary Protection
  // ==========================================================================
  describe('Requirement 3 & 10: Coordinator Scope & Cross-Room Isolation', () => {
    it('3a. Rejects coordinator modifying an unassigned room', async () => {
      // coord3 is assigned to Room B, NOT Room A
      await expect(
        RoundDAL.createRound(coord3Ctx, {
          roomId: roomAId,
          roundNumber: 1,
          title: 'Unauthorized Round',
          scheduledReleaseUtc: new Date(Date.now() + 10000),
          deadlineUtc: new Date(Date.now() + 60000),
        })
      ).rejects.toThrow(AuthorizationError);

      await expect(
        RoomDAL.getRoom(coord3Ctx, roomAId)
      ).rejects.toThrow(AuthorizationError);
    });

    it('10a. Cross-room access attempts are rejected without side effects', async () => {
      // Participant 2 belongs to Room B, tries to access Room A
      await expect(
        RoomDAL.getRoom(participant2Ctx, roomAId)
      ).rejects.toThrow(AuthorizationError);

      await expect(
        RoundDAL.listRoundsForRoom(participant2Ctx, roomAId)
      ).rejects.toThrow(AuthorizationError);
    });
  });

  // ==========================================================================
  // Invariant 4: Round Configuration Validation
  // ==========================================================================
  describe('Requirement 4: Round Configuration Validation', () => {
    it('4a. Rejects inverted chronology (scheduledReleaseUtc >= deadlineUtc)', async () => {
      const now = Date.now();
      await expect(
        RoundDAL.createRound(coord1Ctx, {
          roomId: roomAId,
          roundNumber: 1,
          title: 'Inverted Round',
          scheduledReleaseUtc: new Date(now + 60000),
          deadlineUtc: new Date(now + 10000), // Deadline before release!
        })
      ).rejects.toThrow(/Invalid round chronology.*must be before deadlineUtc/i);
    });

    it('4b. Rejects zero or negative maxFileSizeBytes', async () => {
      const now = Date.now();
      await expect(
        RoundDAL.createRound(coord1Ctx, {
          roomId: roomAId,
          roundNumber: 1,
          title: 'Zero Size Round',
          scheduledReleaseUtc: new Date(now + 10000),
          deadlineUtc: new Date(now + 60000),
          maxFileSizeBytes: 0,
        })
      ).rejects.toThrow(/maxFileSizeBytes must be greater than zero/i);

      await expect(
        RoundDAL.createRound(coord1Ctx, {
          roomId: roomAId,
          roundNumber: 1,
          title: 'Negative Size Round',
          scheduledReleaseUtc: new Date(now + 10000),
          deadlineUtc: new Date(now + 60000),
          maxFileSizeBytes: -500,
        })
      ).rejects.toThrow(/maxFileSizeBytes must be greater than zero/i);
    });

    it('4c. Rejects negative grace period', async () => {
      const now = Date.now();
      await expect(
        RoundDAL.createRound(coord1Ctx, {
          roomId: roomAId,
          roundNumber: 1,
          title: 'Negative Grace Round',
          scheduledReleaseUtc: new Date(now + 10000),
          deadlineUtc: new Date(now + 60000),
          gracePeriodSeconds: -30,
        })
      ).rejects.toThrow(/gracePeriodSeconds cannot be negative/i);
    });

    it('4d. Rejects invalid MIME type strings', async () => {
      const now = Date.now();
      await expect(
        RoundDAL.createRound(coord1Ctx, {
          roomId: roomAId,
          roundNumber: 1,
          title: 'Invalid MIME Round',
          scheduledReleaseUtc: new Date(now + 10000),
          deadlineUtc: new Date(now + 60000),
          allowedMimeTypes: ['not_a_mime_type'],
        })
      ).rejects.toThrow(/Invalid MIME type format/i);
    });

    it('4e. Creates round with valid configuration', async () => {
      const now = Date.now();
      const round = await RoundDAL.createRound(coord1Ctx, {
        roomId: roomAId,
        roundNumber: 1,
        title: 'Preliminary Round 1',
        description: 'First stage case study',
        scheduledReleaseUtc: new Date(now - 10000), // Past release for upload tests
        deadlineUtc: new Date(now + 3600000), // 1 hour future
        gracePeriodSeconds: 120,
        allowLateSubmissions: false,
        maxFileSizeBytes: 20971520n, // 20MB
        allowedMimeTypes: ['application/pdf', 'application/zip'],
      });

      expect(round.id).toBeDefined();
      expect(round.maxFileSizeBytes).toBe(20971520n);
      expect(round.allowedMimeTypes).toEqual(['application/pdf', 'application/zip']);
    });
  });

  // ==========================================================================
  // Invariant 5: Authoritative Server-Side Submission Enforcement
  // ==========================================================================
  describe('Requirement 5: Authoritative Submission Enforcement (UploadReservationDAL)', () => {
    let round1Id: string;

    beforeAll(async () => {
      const round = await prisma.round.findFirstOrThrow({
        where: { roomId: roomAId, roundNumber: 1 },
      });
      round1Id = round.id;

      // Update round to RELEASED so submissions are allowed
      await prisma.round.update({
        where: { id: round1Id },
        data: { status: RoundStatus.RELEASED },
      });
    });

    it('5a. Rejects client attempting to upload disallowed MIME type', async () => {
      await expect(
        UploadReservationDAL.reserveAttempt(
          participant1Ctx,
          {
            roundId: round1Id,
            teamId: teamAId,
            expectedMimeType: 'image/png', // Not allowed (only pdf, zip)
            fileName: 'submission.png',
          },
          mockStorage
        )
      ).rejects.toThrow(/MIME type 'image\/png' is not permitted for this round/i);
    });

    it('5b. Rejects client attempting to declare file size exceeding authoritative limit', async () => {
      await expect(
        UploadReservationDAL.reserveAttempt(
          participant1Ctx,
          {
            roundId: round1Id,
            teamId: teamAId,
            expectedMimeType: 'application/pdf',
            fileName: 'large_submission.pdf',
            fileSizeBytes: 30000000, // 30MB exceeds 20MB limit
          },
          mockStorage
        )
      ).rejects.toThrow(/exceeds authoritative round limit/i);
    });

    it('5c. Uses authoritative server-side maxBytes on upload attempt', async () => {
      const res = await UploadReservationDAL.reserveAttempt(
        participant1Ctx,
        {
          roundId: round1Id,
          teamId: teamAId,
          expectedMimeType: 'application/pdf',
          fileName: 'valid_submission.pdf',
          fileSizeBytes: 10485760, // 10MB
        },
        mockStorage
      );

      expect(res.attemptId).toBeDefined();
      expect(res.maxBytes).toBe(20971520n); // Matches authoritative round limit

      const attempt = await prisma.uploadAttempt.findUniqueOrThrow({
        where: { id: res.attemptId },
      });
      expect(attempt.maxBytes).toBe(20971520n);
    });
  });

  // ==========================================================================
  // Invariant 6, 7, 8 & 9: Case Upload, Release Time & Worker Integrity
  // ==========================================================================
  describe('Requirement 6, 7, 8, 9: Case Document Lifecycle & Release Security', () => {
    let round1Id: string;
    let futureCaseId: string;
    let pastCaseId: string;

    beforeAll(async () => {
      const round = await prisma.round.findFirstOrThrow({
        where: { roomId: roomAId, roundNumber: 1 },
      });
      round1Id = round.id;

      // 1. Upload future case (scheduled 2 hours in future)
      const futureDoc = await CaseDAL.uploadCaseDocument(
        coord1Ctx,
        {
          roundId: round1Id,
          title: 'Future Confidential Case Study',
          fileBuffer: Buffer.from('%PDF-1.4 confidential content'),
          fileName: 'future_case.pdf',
          mimeType: 'application/pdf',
          scheduledReleaseUtc: new Date(Date.now() + 7200000),
        },
        mockStorage
      );
      futureCaseId = futureDoc.id;

      // 2. Upload past case (scheduled 10 seconds in past)
      const pastDoc = await CaseDAL.uploadCaseDocument(
        coord1Ctx,
        {
          roundId: round1Id,
          title: 'Released Case Study',
          fileBuffer: Buffer.from('%PDF-1.4 public case content'),
          fileName: 'released_case.pdf',
          mimeType: 'application/pdf',
          scheduledReleaseUtc: new Date(Date.now() - 10000),
        },
        mockStorage
      );
      pastCaseId = pastDoc.id;
    });

    it('6a. An unreleased case is strictly inaccessible to participants even with known ID', async () => {
      // Direct metadata query by ID
      await expect(
        CaseDAL.getCaseDocument(participant1Ctx, futureCaseId)
      ).rejects.toThrow(/Case document is not yet released/i);

      // Direct download URL generation by ID
      await expect(
        CaseDAL.getCaseDownloadUrl(participant1Ctx, futureCaseId, mockStorage)
      ).rejects.toThrow(/Case document is not yet released/i);

      // List query filters it out
      const list = await CaseDAL.listCaseDocumentsForRound(participant1Ctx, round1Id);
      const found = list.find((d) => d.id === futureCaseId);
      expect(found).toBeUndefined();
    });

    it('7a. A case becomes accessible once server time has reached scheduledReleaseUtc', async () => {
      const doc = await CaseDAL.getCaseDocument(participant1Ctx, pastCaseId);
      expect(doc.id).toBe(pastCaseId);

      const download = await CaseDAL.getCaseDownloadUrl(participant1Ctx, pastCaseId, mockStorage);
      expect(download.downloadUrl).toContain('mock-storage.local');

      const list = await CaseDAL.listCaseDocumentsForRound(participant1Ctx, round1Id);
      const found = list.find((d) => d.id === pastCaseId);
      expect(found).toBeDefined();
    });

    it('9a. Worker delayed or premature execution does not disclose case early', async () => {
      const worker = new CaseReleaseWorker();

      // Trigger release job on future case
      const res = await worker.processReleaseJob({ caseDocumentId: futureCaseId });
      expect(res.status).toBe('PENDING_RELEASE_TIME');
      expect(res.released).toBe(false);

      // Verify participant still cannot access
      await expect(
        CaseDAL.getCaseDocument(participant1Ctx, futureCaseId)
      ).rejects.toThrow(/Case document is not yet released/i);
    });

    it('8a. Release Worker processes released case and retries are completely idempotent', async () => {
      const worker = new CaseReleaseWorker();

      // First run on past case
      const res1 = await worker.processReleaseJob({ caseDocumentId: pastCaseId });
      expect(res1.status).toBe('RELEASED');
      expect(res1.released).toBe(true);

      // Verify releasedAtUtc was updated
      const updated = await prisma.caseDocument.findUniqueOrThrow({ where: { id: pastCaseId } });
      expect(updated.releasedAtUtc).toBeDefined();

      // Count audit logs for this release
      const auditCount1 = await prisma.auditLog.count({
        where: {
          targetEntity: 'CaseDocument',
          targetId: pastCaseId,
          action: 'RELEASE_CASE_DOCUMENT',
        },
      });
      expect(auditCount1).toBe(1);

      // Retry (second run): MUST BE IDEMPOTENT
      const res2 = await worker.processReleaseJob({ caseDocumentId: pastCaseId });
      expect(res2.status).toBe('ALREADY_RELEASED');
      expect(res2.released).toBe(true);

      // Audit logs must NOT have duplicated
      const auditCount2 = await prisma.auditLog.count({
        where: {
          targetEntity: 'CaseDocument',
          targetId: pastCaseId,
          action: 'RELEASE_CASE_DOCUMENT',
        },
      });
      expect(auditCount2).toBe(1);
    });

    it('11a. Coordinator can view unreleased case document for validation before release', async () => {
      const doc = await CaseDAL.getCaseDocument(coord1Ctx, futureCaseId);
      expect(doc.id).toBe(futureCaseId);

      const list = await CaseDAL.listCaseDocumentsForRound(coord1Ctx, round1Id);
      const found = list.find((d) => d.id === futureCaseId);
      expect(found).toBeDefined();
    });
  });

  // ==========================================================================
  // Invariant 12: Audit Records & Monotonic Cryptographic Chaining
  // ==========================================================================
  describe('Requirement 12: Cryptographic Audit Logging for Material Changes', () => {
    it('12a. Verifies audit log records and unbroken sequence chain', async () => {
      const logs = await prisma.auditLog.findMany({
        orderBy: { sequenceNumber: 'asc' },
      });

      expect(logs.length).toBeGreaterThan(0);

      // Verify sequence is strictly monotonic with no gaps
      for (let i = 0; i < logs.length; i++) {
        expect(logs[i].sequenceNumber).toBe(BigInt(i + 1));
      }

      // Verify singleton head matches
      const head = await prisma.auditChainHead.findUniqueOrThrow({ where: { id: 1 } });
      expect(head.sequenceNumber).toBe(BigInt(logs.length));
      expect(head.currentHeadHash).toBe(logs[logs.length - 1].entryHash);

      // Check actions recorded
      const actions = new Set(logs.map((l) => l.action));
      expect(actions.has('CREATE_ROOM')).toBe(true);
      expect(actions.has('ASSIGN_COORDINATOR')).toBe(true);
      expect(actions.has('ACTIVATE_ROOM')).toBe(true);
      expect(actions.has('CREATE_ROUND')).toBe(true);
      expect(actions.has('UPLOAD_CASE_DOCUMENT')).toBe(true);
      expect(actions.has('RELEASE_CASE_DOCUMENT')).toBe(true);
    });
  });

  // ==========================================================================
  // ROOM-01 Closure: End-to-End Scheduled Case-Release Execution Path
  // ==========================================================================
  describe('ROOM-01 Closure: End-to-End Scheduled Case-Release Execution Path', () => {
    let round2Id: string;
    let scheduledCaseId: string;
    const releaseDelayMs = 400;
    let scheduledReleaseTime: Date;

    beforeAll(async () => {
      // Create round 2 in Room A
      const r2 = await RoundDAL.createRound(coord1Ctx, {
        roomId: roomAId,
        roundNumber: 2,
        title: 'Championship Round 2',
        scheduledReleaseUtc: new Date(Date.now() - 1000),
        deadlineUtc: new Date(Date.now() + 86400000),
      });
      round2Id = r2.id;
    });

    it('Closure 1: Coordinator uploads case and release work is registered automatically in queue', async () => {
      scheduledReleaseTime = new Date(Date.now() + releaseDelayMs);

      // Coordinator uploads case
      const caseDoc = await CaseDAL.uploadCaseDocument(
        coord1Ctx,
        {
          roundId: round2Id,
          title: 'Scheduled Automation Case',
          fileBuffer: Buffer.from('%PDF-1.4 automated release content'),
          fileName: 'auto_case.pdf',
          mimeType: 'application/pdf',
          scheduledReleaseUtc: scheduledReleaseTime,
        },
        mockStorage
      );
      scheduledCaseId = caseDoc.id;

      // Verify job was automatically registered in CaseScheduler queue
      const jobs = await CaseScheduler.getQueue().getJobs();
      const job = jobs.find((j) => j.data.caseDocumentId === scheduledCaseId);

      expect(job).toBeDefined();
      expect(job?.name).toBe('release_case_document');
      expect(job?.processed).toBe(false);
      expect(job?.runAt).toBeGreaterThanOrEqual(scheduledReleaseTime.getTime() - 100);
    });

    it('Closure 2: Premature job execution cannot release or disclose the case', async () => {
      // Execute queue jobs at current time (before scheduledReleaseTime)
      const prematureResult = await CaseScheduler.getWorker().processDueQueueJobs(Date.now());
      // Should have 0 released because job is not yet due
      expect(prematureResult.released).toBe(0);

      // Verify document in database is still unreleased
      const doc = await prisma.caseDocument.findUniqueOrThrow({ where: { id: scheduledCaseId } });
      expect(doc.releasedAtUtc).toBeNull();

      // Verify participant cannot access
      await expect(
        CaseDAL.getCaseDocument(participant1Ctx, scheduledCaseId)
      ).rejects.toThrow(/Case document is not yet released/i);
    });

    it('Closure 3: Due job is processed automatically by background release cycle without any browser open', async () => {
      // Await passage of real time until release time has arrived
      const waitMs = Math.max(0, scheduledReleaseTime.getTime() - Date.now() + 50);
      if (waitMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }

      // Run full release cycle (as background runner / cron does)
      const cycleResult = await CaseScheduler.runFullReleaseCycle();
      expect(cycleResult.totalReleased).toBeGreaterThanOrEqual(1);

      // Case is now released in PostgreSQL
      const releasedDoc = await prisma.caseDocument.findUniqueOrThrow({ where: { id: scheduledCaseId } });
      expect(releasedDoc.releasedAtUtc).not.toBeNull();

      // Authorized participant in Room A can now access and download
      const accessibleDoc = await CaseDAL.getCaseDocument(participant1Ctx, scheduledCaseId);
      expect(accessibleDoc.id).toBe(scheduledCaseId);

      const download = await CaseDAL.getCaseDownloadUrl(participant1Ctx, scheduledCaseId, mockStorage);
      expect(download.downloadUrl).toBeDefined();
    });

    it('Closure 4: Cross-room unauthorized participant is denied access even after case is released', async () => {
      // Participant 2 belongs to Room B, case is in Room A
      await expect(
        CaseDAL.getCaseDocument(participant2Ctx, scheduledCaseId)
      ).rejects.toThrow(/Participant does not belong to the room for this case document/i);

      await expect(
        CaseDAL.getCaseDownloadUrl(participant2Ctx, scheduledCaseId, mockStorage)
      ).rejects.toThrow(/Participant does not belong to the room for this case document/i);
    });

    it('Closure 5: Duplicate delivery & retries are strictly idempotent with no duplicate audit entries', async () => {
      const auditBefore = await prisma.auditLog.count({
        where: {
          targetEntity: 'CaseDocument',
          targetId: scheduledCaseId,
          action: 'RELEASE_CASE_DOCUMENT',
        },
      });
      expect(auditBefore).toBe(1);

      // Re-run cycle (simulating retry or duplicate delivery)
      const retryResult = await CaseScheduler.runFullReleaseCycle(Date.now() + 100000);
      expect(retryResult.queueResults.released).toBe(0); // Not re-released

      // Audit count remains strictly 1
      const auditAfter = await prisma.auditLog.count({
        where: {
          targetEntity: 'CaseDocument',
          targetId: scheduledCaseId,
          action: 'RELEASE_CASE_DOCUMENT',
        },
      });
      expect(auditAfter).toBe(1);
    });

    it('Closure 6: Durable recovery across process restart (cold boot sweeps unreleased due cases)', async () => {
      // 1. Coordinator uploads case with past release time
      const coldCaseDoc = await CaseDAL.uploadCaseDocument(
        coord1Ctx,
        {
          roundId: round2Id,
          title: 'Cold Boot Recovery Case',
          fileBuffer: Buffer.from('%PDF-1.4 cold boot content'),
          fileName: 'cold_case.pdf',
          mimeType: 'application/pdf',
          scheduledReleaseUtc: new Date(Date.now() - 5000), // Already due
        },
        mockStorage
      );

      // 2. Simulate complete application process restart (in-memory queue is cleared)
      CaseScheduler.reset();
      expect((await CaseScheduler.getQueue().getJobs()).length).toBe(0);

      // Verify case in database has releasedAtUtc = null
      const unreleased = await prisma.caseDocument.findUniqueOrThrow({ where: { id: coldCaseDoc.id } });
      expect(unreleased.releasedAtUtc).toBeNull();

      // 3. Worker sweep runs on startup / cron without relying on pre-restart in-memory jobs
      const sweepResult = await CaseScheduler.getWorker().sweepPendingReleases();
      expect(sweepResult.releasedCount).toBeGreaterThanOrEqual(1);

      // Case is released successfully from durable state
      const recovered = await prisma.caseDocument.findUniqueOrThrow({ where: { id: coldCaseDoc.id } });
      expect(recovered.releasedAtUtc).not.toBeNull();
    });

    it('Closure 7: Failed or invalid jobs report failure without false success', async () => {
      const result = await CaseScheduler.getWorker().processReleaseJob({
        caseDocumentId: 'non-existent-case-uuid',
      });
      expect(result.status).toBe('NOT_FOUND');
      expect(result.released).toBe(false);
    });
  });
});
