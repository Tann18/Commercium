import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { ParticipantDAL } from '../../src/server/dal/participant';
import { SubmissionDAL } from '../../src/server/dal/submission';
import { CaseDAL } from '../../src/server/dal/case';
import { RoomDAL } from '../../src/server/dal/room';
import { RoundDAL } from '../../src/server/dal/round';
import { UploadReservationDAL } from '../../src/server/upload/reservation';
import { UploadStateMachine } from '../../src/server/upload/state-machine';
import { StorageDriver, StorageObjectMetadata } from '../../src/server/upload/types';
import { S3StorageDriver } from '../../src/server/storage/s3-driver';
import {
  SessionContext,
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  ValidationError,
} from '../../src/server/dal/types';
import { Role, RoundStatus, SubmissionVersionStatus, UploadAttemptStatus } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';

/**
 * In-memory Mock Storage Driver satisfying both S3StorageDriver and StorageDriver interfaces.
 */
class MockFullStorageDriver extends S3StorageDriver implements StorageDriver {
  public objects = new Map<string, { meta: StorageObjectMetadata; bytes: Buffer }>();
  public copied = new Map<string, { meta: StorageObjectMetadata }>();
  public deleted = new Set<string>();

  addObject(bucket: string, key: string, bytes: Buffer, mimeType: string = 'application/pdf') {
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const meta: StorageObjectMetadata = {
      contentLength: BigInt(bytes.length),
      lastModified: new Date(),
      eTag: 'etag_' + randomUUID(),
      versionId: 'ver_' + randomUUID(),
      sha256,
    };
    this.objects.set(`${bucket}/${key}`, { meta, bytes });
    return meta;
  }

  override async headObject(bucket: string, key: string): Promise<StorageObjectMetadata | null> {
    const item = this.objects.get(`${bucket}/${key}`);
    return item ? item.meta : null;
  }

  override async getRangedBytes(
    bucket: string,
    key: string,
    versionId: string,
    start: number,
    end: number
  ): Promise<Buffer> {
    const item = this.objects.get(`${bucket}/${key}`);
    if (!item) throw new Error(`Object ${bucket}/${key} not found`);
    return item.bytes.subarray(start, end + 1);
  }

  override async computeObjectSha256(
    bucket: string,
    key: string,
    versionId: string
  ): Promise<string> {
    const item = this.objects.get(`${bucket}/${key}`);
    if (!item) throw new Error(`Object ${bucket}/${key} not found`);
    return item.meta.sha256 || createHash('sha256').update(item.bytes).digest('hex');
  }

  override async copyObject(params: {
    sourceBucket: string;
    sourceKey: string;
    sourceVersionId: string;
    sourceETag: string;
    destBucket: string;
    destKey: string;
  }): Promise<{ destVersionId: string; destETag: string }> {
    const item = this.objects.get(`${params.sourceBucket}/${params.sourceKey}`);
    if (!item) throw new Error(`Source object ${params.sourceBucket}/${params.sourceKey} not found`);
    const destVersionId = 'dest_ver_' + randomUUID();
    const destETag = 'dest_etag_' + randomUUID();
    this.objects.set(`${params.destBucket}/${params.destKey}`, {
      meta: {
        ...item.meta,
        versionId: destVersionId,
        eTag: destETag,
      },
      bytes: item.bytes,
    });
    this.copied.set(`${params.destBucket}/${params.destKey}`, {
      meta: { ...item.meta, versionId: destVersionId, eTag: destETag },
    });
    return { destVersionId, destETag };
  }

  override async deleteObject(bucket: string, key: string): Promise<void> {
    this.deleted.add(`${bucket}/${key}`);
    this.objects.delete(`${bucket}/${key}`);
  }

  override async putObject(
    bucket: string,
    key: string,
    body: Buffer | Uint8Array,
    contentType: string = 'application/octet-stream'
  ): Promise<{ eTag: string }> {
    const buf = Buffer.from(body);
    const meta = this.addObject(bucket, key, buf, contentType);
    return { eTag: meta.eTag };
  }

  override async getPresignedDownloadUrl(
    bucket: string,
    key: string,
    expiresInSeconds: number = 300
  ): Promise<string> {
    return `https://mock-s3.local/${bucket}/${key}?expires=${expiresInSeconds}`;
  }

  override async getPresignedUploadUrl(
    bucket: string,
    key: string,
    expectedMimeType: string,
    expiresInSeconds: number = 300
  ): Promise<string> {
    return `https://mock-s3.local/upload/${bucket}/${key}?expires=${expiresInSeconds}&mime=${expectedMimeType}`;
  }
}

describe('PARTICIPANT-01: Participant Workflow Integration', () => {
  let mockStorage: MockFullStorageDriver;
  let stateMachine: UploadStateMachine;

  // Events & Rooms
  let eventA: any;
  let roomA: any;
  let roomB: any;

  // Rounds
  let roundA1: any; // Released round
  let roundA2: any; // Draft round
  let roundA3Strict: any; // Strict round with 1MB limit, PDF only, no late
  let roundB1: any; // Room B round

  // Teams
  let teamA1: any; // Room A Team 1
  let teamA2: any; // Room A Team 2
  let teamB1: any; // Room B Team 1

  // Users & Contexts
  let adminCtx: SessionContext;
  let coordA1Ctx: SessionContext;
  let coordA2Ctx: SessionContext;
  let partA1Ctx: SessionContext; // Team A1
  let partA2Ctx: SessionContext; // Team A2
  let partB1Ctx: SessionContext; // Team B1
  let unassignedPartCtx: SessionContext; // Participant with no team

  // Case Documents
  let releasedCaseA: any;
  let scheduledFutureCaseA: any;
  let revokedCaseA: any;
  let caseB: any;

  // Active attempt & version tracking across scenarios
  let activeAttemptId: string;
  let activeQuarantineKey: string;
  let activeVersionId: string;
  let secondVersionId: string;

  const validPdfBytes = Buffer.from(
    '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n'
  );
  const validZipBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0x00, 0x00]);
  const corruptBytes = Buffer.from('NOT_A_VALID_DOCUMENT_MAGIC_BYTES_1234567890');

  const createCtx = (user: any, expired = false): SessionContext => ({
    session: {
      id: `sess_${user.id}`,
      userId: user.id,
      expiresAtUtc: expired ? new Date(Date.now() - 3600000) : new Date(Date.now() + 86400000),
      ipAddress: '127.0.0.1',
      userAgent: 'Vitest/Test-Agent',
    },
    user: {
      id: user.id,
      username: user.username,
      fullName: user.fullName,
      role: user.role,
      isActive: user.isActive,
    },
  });

  beforeAll(async () => {
    await truncateDatabase();
    mockStorage = new MockFullStorageDriver();
    stateMachine = new UploadStateMachine(mockStorage);

    // 1. Seed Users
    const adminUser = await prisma.user.create({
      data: {
        username: 'admin@micfe.org',
        fullName: 'Admin User',
        role: Role.ADMIN,
        passwordHash: 'hash',
      },
    });
    adminCtx = createCtx(adminUser);

    const ca1User = await prisma.user.create({
      data: {
        username: 'coorda1@micfe.org',
        fullName: 'Coordinator A1',
        role: Role.COORDINATOR,
        passwordHash: 'hash',
      },
    });
    coordA1Ctx = createCtx(ca1User);

    const ca2User = await prisma.user.create({
      data: {
        username: 'coorda2@micfe.org',
        fullName: 'Coordinator A2',
        role: Role.COORDINATOR,
        passwordHash: 'hash',
      },
    });
    coordA2Ctx = createCtx(ca2User);
    const cb1User = await prisma.user.create({
      data: {
        username: 'coordb1@micfe.org',
        fullName: 'Coordinator B1',
        role: Role.COORDINATOR,
        passwordHash: 'hash',
      },
    });

    const cb2User = await prisma.user.create({
      data: {
        username: 'coordb2@micfe.org',
        fullName: 'Coordinator B2',
        role: Role.COORDINATOR,
        passwordHash: 'hash',
      },
    });

    const pa1User = await prisma.user.create({
      data: {
        username: 'parta1@micfe.org',
        fullName: 'Participant A1',
        role: Role.PARTICIPANT,
        passwordHash: 'hash',
      },
    });
    partA1Ctx = createCtx(pa1User);

    const pa2User = await prisma.user.create({
      data: {
        username: 'parta2@micfe.org',
        fullName: 'Participant A2',
        role: Role.PARTICIPANT,
        passwordHash: 'hash',
      },
    });
    partA2Ctx = createCtx(pa2User);

    const pb1User = await prisma.user.create({
      data: {
        username: 'partb1@micfe.org',
        fullName: 'Participant B1',
        role: Role.PARTICIPANT,
        passwordHash: 'hash',
      },
    });
    partB1Ctx = createCtx(pb1User);

    const unassignedUser = await prisma.user.create({
      data: {
        username: 'unassigned@micfe.org',
        fullName: 'Unassigned Participant',
        role: Role.PARTICIPANT,
        passwordHash: 'hash',
      },
    });
    unassignedPartCtx = createCtx(unassignedUser);

    // 2. Seed Event & Rooms (created inactive initially)
    eventA = await prisma.event.create({
      data: {
        name: 'Commercium Grand Championship 2026',
        description: 'Collegiate Case Competition',
        startDateUtc: new Date('2026-10-01T00:00:00Z'),
        endDateUtc: new Date('2026-10-31T23:59:59Z'),
      },
    });

    roomA = await prisma.eventRoom.create({
      data: {
        eventId: eventA.id,
        name: 'Room 101 - FinTech Division',
        isActive: false,
      },
    });

    roomB = await prisma.eventRoom.create({
      data: {
        eventId: eventA.id,
        name: 'Room 202 - Strategy Division',
        isActive: false,
      },
    });

    // Assign exactly 2 coordinators per room before activation
    await prisma.coordinatorAssignment.createMany({
      data: [
        { roomId: roomA.id, userId: ca1User.id },
        { roomId: roomA.id, userId: ca2User.id },
        { roomId: roomB.id, userId: cb1User.id },
        { roomId: roomB.id, userId: cb2User.id },
      ],
    });

    // Activate rooms (enforced by trg_room_activation)
    roomA = await prisma.eventRoom.update({
      where: { id: roomA.id },
      data: { isActive: true },
    });
    roomB = await prisma.eventRoom.update({
      where: { id: roomB.id },
      data: { isActive: true },
    });

    // 3. Seed Teams and Members
    teamA1 = await prisma.team.create({
      data: {
        roomId: roomA.id,
        teamCode: 'TEAM-A1',
        teamName: 'FinTech Titans',
        institution: 'University of Engineering',
      },
    });
    await prisma.teamMember.create({
      data: {
        teamId: teamA1.id,
        userId: pa1User.id,
        roleInTeam: 'LEADER',
      },
    });

    teamA2 = await prisma.team.create({
      data: {
        roomId: roomA.id,
        teamCode: 'TEAM-A2',
        teamName: 'Quant Masters',
        institution: 'State Business School',
      },
    });
    await prisma.teamMember.create({
      data: {
        teamId: teamA2.id,
        userId: pa2User.id,
        roleInTeam: 'LEADER',
      },
    });

    teamB1 = await prisma.team.create({
      data: {
        roomId: roomB.id,
        teamCode: 'TEAM-B1',
        teamName: 'Strategy Wolves',
        institution: 'National University',
      },
    });
    await prisma.teamMember.create({
      data: {
        teamId: teamB1.id,
        userId: pb1User.id,
        roleInTeam: 'LEADER',
      },
    });

    // 4. Seed Rounds
    // Round A1: RELEASED round
    roundA1 = await prisma.round.create({
      data: {
        roomId: roomA.id,
        roundNumber: 1,
        title: 'Round 1: Preliminary Case Submission',
        description: 'Submit your 10-page executive summary',
        status: RoundStatus.RELEASED,
        scheduledReleaseUtc: new Date(Date.now() - 3600000), // 1 hour ago
        deadlineUtc: new Date(Date.now() + 7200000), // 2 hours in future
        gracePeriodSeconds: 300,
        allowLateSubmissions: true,
        maxFileSizeBytes: BigInt(50 * 1024 * 1024),
        allowedMimeTypes: ['application/pdf', 'application/zip'],
      },
    });

    // Round A2: DRAFT round
    roundA2 = await prisma.round.create({
      data: {
        roomId: roomA.id,
        roundNumber: 2,
        title: 'Round 2: Finals (Unpublished)',
        description: 'Confidential final round statement',
        status: RoundStatus.DRAFT,
        scheduledReleaseUtc: new Date(Date.now() + 86400000),
        deadlineUtc: new Date(Date.now() + 172800000),
        gracePeriodSeconds: 300,
        allowLateSubmissions: false,
        maxFileSizeBytes: BigInt(50 * 1024 * 1024),
        allowedMimeTypes: ['application/pdf'],
      },
    });

    // Round A3Strict: RELEASED round with strict 1MB limit, PDF only, no late
    roundA3Strict = await prisma.round.create({
      data: {
        roomId: roomA.id,
        roundNumber: 3,
        title: 'Round 3: Strict Flash Challenge',
        description: 'Short submission strict limits',
        status: RoundStatus.RELEASED,
        scheduledReleaseUtc: new Date(Date.now() - 3600000),
        deadlineUtc: new Date(Date.now() - 600000), // Expired 10 mins ago
        gracePeriodSeconds: 60, // Grace expired 9 mins ago
        allowLateSubmissions: false,
        maxFileSizeBytes: BigInt(1024 * 1024), // 1 MB
        allowedMimeTypes: ['application/pdf'],
      },
    });

    // Round B1: Room B Round
    roundB1 = await prisma.round.create({
      data: {
        roomId: roomB.id,
        roundNumber: 1,
        title: 'Room B Round 1',
        description: 'Strategy case round',
        status: RoundStatus.RELEASED,
        scheduledReleaseUtc: new Date(Date.now() - 3600000),
        deadlineUtc: new Date(Date.now() + 7200000),
        gracePeriodSeconds: 300,
        allowLateSubmissions: true,
        maxFileSizeBytes: BigInt(50 * 1024 * 1024),
        allowedMimeTypes: ['application/pdf'],
      },
    });

    // 5. Seed Case Documents
    // Case 1: Already released case
    releasedCaseA = await CaseDAL.uploadCaseDocument(
      coordA1Ctx,
      {
        roundId: roundA1.id,
        title: 'FinTech Case Brief v1.pdf',
        fileBuffer: validPdfBytes,
        fileName: 'case_brief.pdf',
        mimeType: 'application/pdf',
        scheduledReleaseUtc: new Date(Date.now() - 1800000), // released 30 min ago
      },
      mockStorage
    );

    // Case 2: Scheduled in future
    scheduledFutureCaseA = await CaseDAL.uploadCaseDocument(
      coordA1Ctx,
      {
        roundId: roundA1.id,
        title: 'Supplementary Data Pack.pdf',
        fileBuffer: validPdfBytes,
        fileName: 'data_pack.pdf',
        mimeType: 'application/pdf',
        scheduledReleaseUtc: new Date(Date.now() + 3600000), // releases in 1 hour
      },
      mockStorage
    );

    // Case 3: Revoked case
    revokedCaseA = await CaseDAL.uploadCaseDocument(
      coordA1Ctx,
      {
        roundId: roundA1.id,
        title: 'Defective Case Material.pdf',
        fileBuffer: validPdfBytes,
        fileName: 'defective.pdf',
        mimeType: 'application/pdf',
        scheduledReleaseUtc: new Date(Date.now() - 3600000),
      },
      mockStorage
    );
    await CaseDAL.revokeCaseDocument(coordA1Ctx, revokedCaseA.id, 'Errata in problem statement');

    // Case 4: Room B case
    caseB = await CaseDAL.uploadCaseDocument(
      adminCtx,
      {
        roundId: roundB1.id,
        title: 'Strategy Case Study.pdf',
        fileBuffer: validPdfBytes,
        fileName: 'strategy_case.pdf',
        mimeType: 'application/pdf',
        scheduledReleaseUtc: new Date(Date.now() - 1800000),
      },
      mockStorage
    );
  });

  // ===========================================================================
  // PARTICIPANT-01A: Assigned Event and Case Access (Scenarios 1, 2, 3)
  // ===========================================================================
  describe('PARTICIPANT-01A: Assigned Event & Case Access Discovery', () => {
    it('Scenario 1: Authorized participant accesses assigned room and released case', async () => {
      const overview = await ParticipantDAL.getParticipantOverview(partA1Ctx);

      expect(overview).toBeDefined();
      expect(overview.user.username).toBe('parta1@micfe.org');
      expect(overview.team.id).toBe(teamA1.id);
      expect(overview.team.teamCode).toBe('TEAM-A1');
      expect(overview.team.teamName).toBe('FinTech Titans');
      expect(overview.team.room.id).toBe(roomA.id);
      expect(overview.team.room.name).toBe('Room 101 - FinTech Division');
      expect(overview.team.room.event.name).toBe('Commercium Grand Championship 2026');

      // Active round should be Round A1 (RELEASED)
      expect(overview.activeRound).toBeDefined();
      expect(overview.activeRound?.id).toBe(roundA1.id);
      expect(overview.activeRound?.status).toBe(RoundStatus.RELEASED);

      // Only released case should be present in overview
      expect(overview.releasedCases.length).toBe(1);
      expect(overview.releasedCases[0].id).toBe(releasedCaseA.id);
      expect(overview.releasedCases[0].title).toBe('FinTech Case Brief v1.pdf');

      // Participant can obtain presigned download URL for the released case
      const downloadResult = await CaseDAL.getCaseDownloadUrl(partA1Ctx, releasedCaseA.id, mockStorage);
      expect(downloadResult).toBeDefined();
      expect(downloadResult.downloadUrl).toContain('mock-s3.local');
      expect(downloadResult.expiresInSeconds).toBe(300);

      // Participant rounds list excludes DRAFT round A2
      const rounds = await ParticipantDAL.getParticipantRounds(partA1Ctx);
      const roundIds = rounds.map((r) => r.id);
      expect(roundIds).toContain(roundA1.id);
      expect(roundIds).not.toContain(roundA2.id); // DRAFT must not appear
    });

    it('Scenario 2: Unreleased case is strictly inaccessible to participants before release time', async () => {
      // Participant cannot access metadata for future case
      await expect(
        CaseDAL.getCaseDocument(partA1Ctx, scheduledFutureCaseA.id)
      ).rejects.toThrow(AuthorizationError);

      // Participant cannot obtain download URL for future case
      await expect(
        CaseDAL.getCaseDownloadUrl(partA1Ctx, scheduledFutureCaseA.id, mockStorage)
      ).rejects.toThrow(AuthorizationError);

      // Participant listing round cases does NOT include future case
      const cases = await CaseDAL.listCaseDocumentsForRound(partA1Ctx, roundA1.id);
      const caseIds = cases.map((c) => c.id);
      expect(caseIds).toContain(releasedCaseA.id);
      expect(caseIds).not.toContain(scheduledFutureCaseA.id);

      // Revoked case is also strictly inaccessible
      await expect(
        CaseDAL.getCaseDocument(partA1Ctx, revokedCaseA.id)
      ).rejects.toThrow(AuthorizationError);

      // Coordinator CAN see future case
      const coordCases = await CaseDAL.listCaseDocumentsForRound(coordA1Ctx, roundA1.id);
      const coordCaseIds = coordCases.map((c) => c.id);
      expect(coordCaseIds).toContain(scheduledFutureCaseA.id);
    });

    it('Scenario 3: Cross-team and cross-room access is strictly rejected', async () => {
      // Participant A1 (Room A) cannot view Room B details
      await expect(
        RoomDAL.getRoom(partA1Ctx, roomB.id)
      ).rejects.toThrow(AuthorizationError);

      // Participant A1 cannot access Room B's case document
      await expect(
        CaseDAL.getCaseDocument(partA1Ctx, caseB.id)
      ).rejects.toThrow(AuthorizationError);

      // Participant A1 cannot get download URL for Room B's case
      await expect(
        CaseDAL.getCaseDownloadUrl(partA1Ctx, caseB.id, mockStorage)
      ).rejects.toThrow(AuthorizationError);

      // Participant A1 cannot access Team B1's submission history
      await expect(
        SubmissionDAL.getTeamSubmissionHistory(partA1Ctx, teamB1.id, roundB1.id)
      ).rejects.toThrow(AuthorizationError);

      // Participant A1 cannot access Team A2's (same room, different team) submission history
      await expect(
        SubmissionDAL.getTeamSubmissionHistory(partA1Ctx, teamA2.id, roundA1.id)
      ).rejects.toThrow(AuthorizationError);

      // ParticipantDAL.getParticipantSubmissionHistory rejects mismatched teamId override
      await expect(
        ParticipantDAL.getParticipantSubmissionHistory(partA1Ctx, roundA1.id, teamA2.id)
      ).rejects.toThrow(AuthorizationError);

      // Unassigned participant gets NotFoundError on overview
      await expect(
        ParticipantDAL.getParticipantOverview(unassignedPartCtx)
      ).rejects.toThrow(NotFoundError);
    });
  });

  // ===========================================================================
  // PARTICIPANT-01B: Submission Lifecycle Integration (Scenarios 4, 5, 6, 7, 8)
  // ===========================================================================
  describe('PARTICIPANT-01B: Submission Lifecycle Integration', () => {
    it('Scenario 4: Valid upload reservation obtained by authorized participant', async () => {
      const reservation = await UploadReservationDAL.reserveAttempt(
        partA1Ctx,
        {
          roundId: roundA1.id,
          teamId: teamA1.id,
          expectedMimeType: 'application/pdf',
          fileName: 'presentation_draft.pdf',
          fileSizeBytes: validPdfBytes.length,
        },
        mockStorage
      );

      expect(reservation).toBeDefined();
      expect(reservation.attemptId).toBeDefined();
      expect(reservation.quarantineKey).toContain(`quarantine/${roundA1.id}/${teamA1.id}/`);
      expect(reservation.uploadUrl).toContain('mock-s3.local/upload');
      expect(reservation.expiresAtUtc.getTime()).toBeGreaterThan(Date.now());
      expect(reservation.maxBytes).toBe(BigInt(50 * 1024 * 1024));

      // Attempt stored in DB with RESERVED status
      const attempt = await prisma.uploadAttempt.findUnique({
        where: { id: reservation.attemptId },
      });
      expect(attempt?.status).toBe(UploadAttemptStatus.RESERVED);

      activeAttemptId = reservation.attemptId;
      activeQuarantineKey = reservation.quarantineKey;
    });

    it('Scenario 5: Server-side MIME, size, and deadline checks reject invalid submissions', async () => {
      // 5a. Disallowed MIME type
      await expect(
        UploadReservationDAL.reserveAttempt(
          partA1Ctx,
          {
            roundId: roundA1.id,
            teamId: teamA1.id,
            expectedMimeType: 'text/plain', // Disallowed
            fileName: 'notes.txt',
            fileSizeBytes: 100,
          },
          mockStorage
        )
      ).rejects.toThrow(AuthorizationError);

      // 5b. Oversized file exceeding round limit (roundA3Strict has 1MB limit)
      await expect(
        UploadReservationDAL.reserveAttempt(
          partA1Ctx,
          {
            roundId: roundA3Strict.id,
            teamId: teamA1.id,
            expectedMimeType: 'application/pdf',
            fileName: 'giant_file.pdf',
            fileSizeBytes: 2 * 1024 * 1024, // 2MB > 1MB limit
          },
          mockStorage
        )
      ).rejects.toThrow(AuthorizationError);

      // 5c. Expired deadline when late submissions are disallowed (roundA3Strict)
      await expect(
        UploadReservationDAL.reserveAttempt(
          partA1Ctx,
          {
            roundId: roundA3Strict.id,
            teamId: teamA1.id,
            expectedMimeType: 'application/pdf',
            fileName: 'late_submission.pdf',
            fileSizeBytes: 1024,
          },
          mockStorage
        )
      ).rejects.toThrow(AuthorizationError);

      // 5d. Cross-team reservation attempt (Participant A1 attempting for Team A2)
      await expect(
        UploadReservationDAL.reserveAttempt(
          partA1Ctx,
          {
            roundId: roundA1.id,
            teamId: teamA2.id,
            expectedMimeType: 'application/pdf',
            fileName: 'hacked.pdf',
            fileSizeBytes: 1024,
          },
          mockStorage
        )
      ).rejects.toThrow(AuthorizationError);
    });

    it('Scenario 6: Valid upload progresses through 3-phase verification and atomic promotion', async () => {
      // Phase 2: Add binary payload to quarantine storage
      mockStorage.addObject('commercium-quarantine', activeQuarantineKey, validPdfBytes, 'application/pdf');

      // Authorization guard before finalization
      const authAttempt = await SubmissionDAL.requireAttemptAccess(partA1Ctx, activeAttemptId);
      expect(authAttempt.attempt.id).toBe(activeAttemptId);

      // Phase 3: Finalize attempt via state machine
      const result = await stateMachine.finalizeAttempt({
        attemptId: activeAttemptId,
        quarantineBucket: 'commercium-quarantine',
        acceptedBucket: 'commercium-accepted',
        fileName: 'presentation_v1.pdf',
        mimeType: 'application/pdf',
      });

      expect(result.status).toBe(SubmissionVersionStatus.ACCEPTED);
      expect(result.versionNumber).toBe(1);
      expect(result.submissionVersionId).toBeDefined();
      expect(result.isCurrentVersion).toBe(true);

      activeVersionId = result.submissionVersionId!;

      // Verify DB attempt status updated to FINALIZED
      const attempt = await prisma.uploadAttempt.findUnique({
        where: { id: activeAttemptId },
      });
      expect(attempt?.status).toBe(UploadAttemptStatus.FINALIZED);
      expect(attempt?.verifiedChecksumSha256).toBeDefined();

      // Verify parent TeamSubmission has currentVersion set
      const submission = await prisma.teamSubmission.findUnique({
        where: { roundId_teamId: { roundId: roundA1.id, teamId: teamA1.id } },
      });
      expect(submission?.currentVersionId).toBe(activeVersionId);
    });

    it('Scenario 7: Failed/rejected uploads report actual persisted status without corrupting current version', async () => {
      // Create new attempt
      const reservation = await UploadReservationDAL.reserveAttempt(
        partA1Ctx,
        {
          roundId: roundA1.id,
          teamId: teamA1.id,
          expectedMimeType: 'application/pdf',
          fileName: 'corrupt_attempt.pdf',
          fileSizeBytes: corruptBytes.length,
        },
        mockStorage
      );

      // Upload corrupt binary with invalid magic bytes
      mockStorage.addObject('commercium-quarantine', reservation.quarantineKey, corruptBytes, 'application/pdf');

      const result = await stateMachine.finalizeAttempt({
        attemptId: reservation.attemptId,
        quarantineBucket: 'commercium-quarantine',
        acceptedBucket: 'commercium-accepted',
        fileName: 'corrupt_attempt.pdf',
        mimeType: 'application/pdf',
      });

      expect(result.status).toBe('REJECTED');
      expect(result.rejectionReason).toBe('CORRUPTED_OR_DISALLOWED_MAGIC_BYTES');

      // DB attempt row must be persisted as REJECTED
      const attempt = await prisma.uploadAttempt.findUnique({
        where: { id: reservation.attemptId },
      });
      expect(attempt?.status).toBe(UploadAttemptStatus.REJECTED);
      expect(attempt?.rejectionReason).toBe('CORRUPTED_OR_DISALLOWED_MAGIC_BYTES');

      // Submission currentVersion pointer must NOT be altered
      const submission = await prisma.teamSubmission.findUnique({
        where: { roundId_teamId: { roundId: roundA1.id, teamId: teamA1.id } },
      });
      expect(submission?.currentVersionId).toBe(activeVersionId);
    });

    it('Scenario 8: Duplicate finalization/retries preserve idempotency', async () => {
      // Re-finalizing the already finalized attempt
      const retryResult = await stateMachine.finalizeAttempt({
        attemptId: activeAttemptId,
        quarantineBucket: 'commercium-quarantine',
        acceptedBucket: 'commercium-accepted',
        fileName: 'presentation_v1.pdf',
        mimeType: 'application/pdf',
      });

      expect(retryResult.status).toBe('ALREADY_FINALIZED');
      expect(retryResult.submissionVersionId).toBe(activeVersionId);
      expect(retryResult.versionNumber).toBe(1);
      expect(retryResult.isCurrentVersion).toBe(true);

      // Verify no duplicate version created in DB
      const versionCount = await prisma.submissionVersion.count({
        where: { submissionId: (await prisma.teamSubmission.findUniqueOrThrow({
          where: { roundId_teamId: { roundId: roundA1.id, teamId: teamA1.id } },
        })).id },
      });
      expect(versionCount).toBe(1);
    });
  });

  // ===========================================================================
  // PARTICIPANT-01C: Submission History & Version Visibility (Scenarios 9, 10)
  // ===========================================================================
  describe('PARTICIPANT-01C: Submission History & Version Visibility', () => {
    it('Scenario 9: Participant retrieves own submission history, versions, and download URLs', async () => {
      // Upload a second valid version
      const reservation2 = await UploadReservationDAL.reserveAttempt(
        partA1Ctx,
        {
          roundId: roundA1.id,
          teamId: teamA1.id,
          expectedMimeType: 'application/pdf',
          fileName: 'presentation_final_v2.pdf',
          fileSizeBytes: validPdfBytes.length,
        },
        mockStorage
      );
      mockStorage.addObject('commercium-quarantine', reservation2.quarantineKey, validPdfBytes, 'application/pdf');

      const fin2 = await stateMachine.finalizeAttempt({
        attemptId: reservation2.attemptId,
        quarantineBucket: 'commercium-quarantine',
        acceptedBucket: 'commercium-accepted',
        fileName: 'presentation_final_v2.pdf',
        mimeType: 'application/pdf',
      });

      expect(fin2.status).toBe(SubmissionVersionStatus.ACCEPTED);
      expect(fin2.versionNumber).toBe(2);
      secondVersionId = fin2.submissionVersionId!;

      // Retrieve submission history through ParticipantDAL
      const history = await ParticipantDAL.getParticipantSubmissionHistory(partA1Ctx, roundA1.id);
      expect(history).toBeDefined();
      expect(history?.versions.length).toBe(2);

      // v2 should be first (descending order) and current
      expect(history?.currentVersionId).toBe(secondVersionId);
      expect(history?.currentVersion?.versionNumber).toBe(2);
      expect(history?.versions[0].versionNumber).toBe(2);
      expect(history?.versions[0].status).toBe(SubmissionVersionStatus.ACCEPTED);

      // v1 should now be SUPERSEDED
      expect(history?.versions[1].versionNumber).toBe(1);
      expect(history?.versions[1].status).toBe(SubmissionVersionStatus.SUPERSEDED);

      // Participant can download their accepted version
      const dlResult = await SubmissionDAL.getSubmissionVersionDownloadUrl(
        partA1Ctx,
        secondVersionId,
        mockStorage
      );
      expect(dlResult.versionId).toBe(secondVersionId);
      expect(dlResult.downloadUrl).toContain('mock-s3.local');
      expect(dlResult.expiresInSeconds).toBe(300);

      // Overview reflects current submission v2
      const overview = await ParticipantDAL.getParticipantOverview(partA1Ctx);
      expect(overview.currentSubmission?.versionId).toBe(secondVersionId);
      expect(overview.currentSubmission?.versionNumber).toBe(2);
    });

    it('Scenario 10: Participant cannot access another team\'s submission history or version download URLs', async () => {
      // Participant A2 attempts to view Team A1's history
      await expect(
        ParticipantDAL.getParticipantSubmissionHistory(partA2Ctx, roundA1.id, teamA1.id)
      ).rejects.toThrow(AuthorizationError);

      await expect(
        SubmissionDAL.getTeamSubmissionHistory(partA2Ctx, teamA1.id, roundA1.id)
      ).rejects.toThrow(AuthorizationError);

      // Participant A2 attempts to download Team A1's submission version
      await expect(
        SubmissionDAL.getSubmissionVersionDownloadUrl(partA2Ctx, secondVersionId, mockStorage)
      ).rejects.toThrow(AuthorizationError);

      // Participant B1 (different room) also rejected
      await expect(
        SubmissionDAL.getSubmissionVersionDownloadUrl(partB1Ctx, secondVersionId, mockStorage)
      ).rejects.toThrow(AuthorizationError);

      // Non-existent version ID throws NotFoundError
      await expect(
        SubmissionDAL.getSubmissionVersionDownloadUrl(partA1Ctx, 'non-existent-version-id', mockStorage)
      ).rejects.toThrow(NotFoundError);
    });
  });

  // ===========================================================================
  // CONCURRENCY & SESSION BOUNDARIES (Scenarios 11, 12)
  // ===========================================================================
  describe('Concurrency & Security Session Boundaries', () => {
    it('Scenario 11: Concurrent finalization attempts serialize safely via PL/pgSQL fence', async () => {
      // Reserve two concurrent attempts for Team A2
      const resA = await UploadReservationDAL.reserveAttempt(
        partA2Ctx,
        {
          roundId: roundA1.id,
          teamId: teamA2.id,
          expectedMimeType: 'application/pdf',
          fileName: 'concurrent_a.pdf',
          fileSizeBytes: validPdfBytes.length,
        },
        mockStorage
      );

      const resB = await UploadReservationDAL.reserveAttempt(
        partA2Ctx,
        {
          roundId: roundA1.id,
          teamId: teamA2.id,
          expectedMimeType: 'application/pdf',
          fileName: 'concurrent_b.pdf',
          fileSizeBytes: validPdfBytes.length,
        },
        mockStorage
      );

      mockStorage.addObject('commercium-quarantine', resA.quarantineKey, validPdfBytes, 'application/pdf');
      mockStorage.addObject('commercium-quarantine', resB.quarantineKey, validPdfBytes, 'application/pdf');

      // Execute both finalizations simultaneously
      const [finA, finB] = await Promise.all([
        stateMachine.finalizeAttempt({
          attemptId: resA.attemptId,
          quarantineBucket: 'commercium-quarantine',
          acceptedBucket: 'commercium-accepted',
          fileName: 'concurrent_a.pdf',
          mimeType: 'application/pdf',
        }),
        stateMachine.finalizeAttempt({
          attemptId: resB.attemptId,
          quarantineBucket: 'commercium-quarantine',
          acceptedBucket: 'commercium-accepted',
          fileName: 'concurrent_b.pdf',
          mimeType: 'application/pdf',
        }),
      ]);

      // Monotonic version assignment: one should be v1 and the other v2
      const versionNumbers = [finA.versionNumber, finB.versionNumber].sort();
      expect(versionNumbers).toEqual([1, 2]);

      // Both concurrent attempts successfully create valid versions (one becomes latest ACCEPTED, the other SUPERSEDED)
      expect([SubmissionVersionStatus.ACCEPTED, SubmissionVersionStatus.SUPERSEDED]).toContain(finA.status);
      expect([SubmissionVersionStatus.ACCEPTED, SubmissionVersionStatus.SUPERSEDED]).toContain(finB.status);

      // Exactly one current version
      const submission = await prisma.teamSubmission.findUnique({
        where: { roundId_teamId: { roundId: roundA1.id, teamId: teamA2.id } },
        include: { versions: true },
      });

      expect(submission?.versions.length).toBe(2);
      const activeVersions = submission?.versions.filter((v) => v.status === SubmissionVersionStatus.ACCEPTED);
      const supersededVersions = submission?.versions.filter((v) => v.status === SubmissionVersionStatus.SUPERSEDED);
      expect(activeVersions?.length).toBe(1);
      expect(supersededVersions?.length).toBe(1);
      expect(submission?.currentVersionId).toBe(activeVersions![0].id);
    });

    it('Scenario 12: Invalid or revoked sessions fail safely', async () => {
      // Create an expired session context
      const expiredPartCtx = createCtx(partA1Ctx.user, true);

      // Calling overview with expired context throws AuthenticationError
      await expect(
        ParticipantDAL.getParticipantOverview(expiredPartCtx)
      ).rejects.toThrow(AuthenticationError);

      // Calling rounds with expired context throws AuthenticationError
      await expect(
        ParticipantDAL.getParticipantRounds(expiredPartCtx)
      ).rejects.toThrow(AuthenticationError);

      // Calling submission history with expired context throws AuthenticationError
      await expect(
        ParticipantDAL.getParticipantSubmissionHistory(expiredPartCtx, roundA1.id)
      ).rejects.toThrow(AuthenticationError);

      // Calling requireAttemptAccess with expired context throws AuthenticationError
      await expect(
        SubmissionDAL.requireAttemptAccess(expiredPartCtx, activeAttemptId)
      ).rejects.toThrow(AuthenticationError);

      // Calling getSubmissionVersionDownloadUrl with expired context throws AuthenticationError
      await expect(
        SubmissionDAL.getSubmissionVersionDownloadUrl(expiredPartCtx, secondVersionId, mockStorage)
      ).rejects.toThrow(AuthenticationError);
    });
  });
});
