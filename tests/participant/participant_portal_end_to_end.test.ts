import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { ParticipantDAL } from '../../src/server/dal/participant';
import { SubmissionDAL } from '../../src/server/dal/submission';
import { CaseDAL } from '../../src/server/dal/case';
import { RoundDAL } from '../../src/server/dal/round';
import { UploadReservationDAL } from '../../src/server/upload/reservation';
import { UploadStateMachine } from '../../src/server/upload/state-machine';
import { S3StorageDriver } from '../../src/server/storage/s3-driver';
import { StorageDriver, StorageObjectMetadata } from '../../src/server/upload/types';
import { SessionResolver } from '../../src/server/dal/session-resolver';
import {
  SessionContext,
  AuthorizationError,
  NotFoundError,
  AuthenticationError,
} from '../../src/server/dal/types';
import { Role, RoundStatus, SubmissionVersionStatus, UploadAttemptStatus } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';

/**
 * Mock Storage Driver satisfying both S3StorageDriver and StorageDriver interfaces.
 */
class MockFullStorageDriver extends S3StorageDriver implements StorageDriver {
  public objects = new Map<string, { meta: StorageObjectMetadata; bytes: Buffer }>();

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
    _versionId: string,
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
    _versionId: string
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
    return { destVersionId, destETag };
  }

  override async getPresignedUploadUrl(bucket: string, key: string, _expectedMimeType?: string, _expiresInSeconds?: number): Promise<string> {
    return `https://storage.local/${bucket}/${key}?signed=true`;
  }

  override async getPresignedDownloadUrl(bucket: string, key: string, _expiresInSeconds?: number): Promise<string> {
    return `https://storage.local/${bucket}/${key}?download=true`;
  }
}

describe('Participant Portal: End-to-End Functional Workspace Suite', () => {
  const storageDriver = new MockFullStorageDriver();
  const quarantineBucket = 'commercium-quarantine';
  const acceptedBucket = 'commercium-accepted';

  // Session Contexts
  let partA1Ctx: SessionContext; // Team Alpha, Room 1
  let partB1Ctx: SessionContext; // Team Beta, Room 2
  let unassignedPartCtx: SessionContext; // Participant with no team
  let expiredPartCtx: SessionContext;

  // Rooms & Rounds
  let room1Id: string;
  let room2Id: string;
  let round1Room1Id: string;
  let round2Room1DraftId: string;
  let roundStrictRoom1Id: string;

  // Teams
  let teamAlphaId: string;
  let teamBetaId: string;

  // Case Documents
  let releasedCaseDocId: string;
  let unreleasedCaseDocId: string;

  beforeAll(async () => {
    await truncateDatabase();

    // 1. Create Event
    const event = await prisma.event.create({
      data: {
        name: 'National Collegiate Case Competition 2026',
        description: 'Premier intercollegiate strategy competition',
        startDateUtc: new Date(Date.now() - 3600000),
        endDateUtc: new Date(Date.now() + 86400000),
      },
    });

    // 2. Coordinators
    const coord1 = await prisma.user.create({
      data: { username: 'coord1@test.com', passwordHash: 'h', role: Role.COORDINATOR, fullName: 'Lead Coord 1' },
    });
    const coord2 = await prisma.user.create({
      data: { username: 'coord2@test.com', passwordHash: 'h', role: Role.COORDINATOR, fullName: 'Lead Coord 2' },
    });

    // 3. Create Rooms
    const room1 = await prisma.eventRoom.create({
      data: {
        eventId: event.id,
        name: 'Room 101 - Strategy Division',
      },
    });
    room1Id = room1.id;

    const room2 = await prisma.eventRoom.create({
      data: {
        eventId: event.id,
        name: 'Room 102 - Operations Division',
      },
    });
    room2Id = room2.id;

    // Room coordinator assignments (2 required for room activation trigger)
    await prisma.coordinatorAssignment.createMany({
      data: [
        { roomId: room1.id, userId: coord1.id },
        { roomId: room1.id, userId: coord2.id },
        { roomId: room2.id, userId: coord1.id },
        { roomId: room2.id, userId: coord2.id },
      ],
    });

    // Activate rooms now that coordinators are assigned
    await prisma.eventRoom.update({
      where: { id: room1.id },
      data: { isActive: true },
    });
    await prisma.eventRoom.update({
      where: { id: room2.id },
      data: { isActive: true },
    });

    // 4. Create Rounds in Room 1
    // Round 1: Active RELEASED round with 2-hour deadline
    const round1 = await prisma.round.create({
      data: {
        roomId: room1.id,
        roundNumber: 1,
        title: 'Preliminary Case Study',
        description: 'Analyze market expansion strategy',
        status: RoundStatus.RELEASED,
        scheduledReleaseUtc: new Date(Date.now() - 1800000),
        deadlineUtc: new Date(Date.now() + 7200000), // 2 hours in future
        gracePeriodSeconds: 300,
        allowLateSubmissions: false,
        maxFileSizeBytes: BigInt(10485760), // 10MB
        allowedMimeTypes: ['application/pdf'],
      },
    });
    round1Room1Id = round1.id;

    // Round 2: DRAFT round in Room 1 (should be hidden from participants)
    const round2Draft = await prisma.round.create({
      data: {
        roomId: room1.id,
        roundNumber: 2,
        title: 'Championship Round',
        description: 'Advanced financial restructuring',
        status: RoundStatus.DRAFT,
        scheduledReleaseUtc: new Date(Date.now() + 86400000),
        deadlineUtc: new Date(Date.now() + 90000000),
        gracePeriodSeconds: 60,
        allowLateSubmissions: false,
        maxFileSizeBytes: BigInt(20971520),
        allowedMimeTypes: ['application/pdf'],
      },
    });
    round2Room1DraftId = round2Draft.id;

    // Round 3: Strict expired round in Room 1 (deadline passed, late submissions disallowed)
    const roundStrict = await prisma.round.create({
      data: {
        roomId: room1.id,
        roundNumber: 3,
        title: 'Sprint Problem Statement',
        description: 'Strict 15-minute blitz challenge',
        status: RoundStatus.RELEASED,
        scheduledReleaseUtc: new Date(Date.now() - 3600000),
        deadlineUtc: new Date(Date.now() - 1800000), // 30 mins ago
        gracePeriodSeconds: 60,
        allowLateSubmissions: false,
        maxFileSizeBytes: BigInt(5242880),
        allowedMimeTypes: ['application/pdf'],
      },
    });
    roundStrictRoom1Id = roundStrict.id;

    // 5. Create Teams
    const teamAlpha = await prisma.team.create({
      data: {
        roomId: room1.id,
        teamCode: 'ALPHA-01',
        teamName: 'Team Alpha Strategists',
        institution: 'Wharton School of Business',
      },
    });
    teamAlphaId = teamAlpha.id;

    const teamBeta = await prisma.team.create({
      data: {
        roomId: room2.id,
        teamCode: 'BETA-02',
        teamName: 'Team Beta Analysts',
        institution: 'Harvard Business School',
      },
    });
    teamBetaId = teamBeta.id;

    // 6. Users & Memberships
    // Participant A1 (Team Alpha)
    const userA1 = await prisma.user.create({
      data: {
        username: 'alice@teamalpha.com',
        fullName: 'Alice Vanguard',
        role: Role.PARTICIPANT,
        passwordHash: 'h',
      },
    });
    await prisma.teamMember.create({
      data: { teamId: teamAlpha.id, userId: userA1.id },
    });
    const tokenA1 = 'tok_alice_alpha';
    await prisma.session.create({
      data: {
        id: 'sess_alice_alpha',
        tokenHash: SessionResolver.hashToken(tokenA1),
        userId: userA1.id,
        ipAddress: '192.168.1.10',
        userAgent: 'Mozilla/5.0',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    partA1Ctx = {
      user: { id: userA1.id, username: userA1.username, role: userA1.role, fullName: userA1.fullName, isActive: true },
      session: { id: 'sess_alice_alpha', userId: userA1.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '192.168.1.10', userAgent: 'Mozilla/5.0' },
    };

    // Participant B1 (Team Beta)
    const userB1 = await prisma.user.create({
      data: {
        username: 'bob@teambeta.com',
        fullName: 'Bob Pioneer',
        role: Role.PARTICIPANT,
        passwordHash: 'h',
      },
    });
    await prisma.teamMember.create({
      data: { teamId: teamBeta.id, userId: userB1.id },
    });
    const tokenB1 = 'tok_bob_beta';
    await prisma.session.create({
      data: {
        id: 'sess_bob_beta',
        tokenHash: SessionResolver.hashToken(tokenB1),
        userId: userB1.id,
        ipAddress: '192.168.1.20',
        userAgent: 'Mozilla/5.0',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    partB1Ctx = {
      user: { id: userB1.id, username: userB1.username, role: userB1.role, fullName: userB1.fullName, isActive: true },
      session: { id: 'sess_bob_beta', userId: userB1.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '192.168.1.20', userAgent: 'Mozilla/5.0' },
    };

    // Unassigned Participant
    const userUnassigned = await prisma.user.create({
      data: {
        username: 'lone_wolf@test.com',
        fullName: 'Lone Wolf',
        role: Role.PARTICIPANT,
        passwordHash: 'h',
      },
    });
    const tokenUnassigned = 'tok_lone_wolf';
    await prisma.session.create({
      data: {
        id: 'sess_lone_wolf',
        tokenHash: SessionResolver.hashToken(tokenUnassigned),
        userId: userUnassigned.id,
        ipAddress: '192.168.1.30',
        userAgent: 'Mozilla/5.0',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    unassignedPartCtx = {
      user: { id: userUnassigned.id, username: userUnassigned.username, role: userUnassigned.role, fullName: userUnassigned.fullName, isActive: true },
      session: { id: 'sess_lone_wolf', userId: userUnassigned.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '192.168.1.30', userAgent: 'Mozilla/5.0' },
    };

    // Expired Session Participant
    expiredPartCtx = {
      user: { id: userA1.id, username: userA1.username, role: userA1.role, fullName: userA1.fullName, isActive: true },
      session: { id: 'sess_expired', userId: userA1.id, expiresAtUtc: new Date(Date.now() - 3600000), ipAddress: '192.168.1.10', userAgent: 'Mozilla/5.0' },
    };

    // 7. Case Documents for Round 1
    // Released case
    const releasedCase = await prisma.caseDocument.create({
      data: {
        roundId: round1.id,
        title: 'Global Expansion Dossier.pdf',
        objectKey: 'cases/round1/global_expansion_dossier.pdf',
        fileSizeBytes: BigInt(2048000),
        checksumSha256: createHash('sha256').update('Global Expansion Dossier Bytes').digest('hex'),
        scheduledReleaseUtc: new Date(Date.now() - 3600000), // 1 hour ago
      },
    });
    releasedCaseDocId = releasedCase.id;

    // Unreleased case (future scheduled release)
    const unreleasedCase = await prisma.caseDocument.create({
      data: {
        roundId: round1.id,
        title: 'Confidential Addendum B.pdf',
        objectKey: 'cases/round1/confidential_addendum_b.pdf',
        fileSizeBytes: BigInt(1024000),
        checksumSha256: createHash('sha256').update('Confidential Addendum Bytes').digest('hex'),
        scheduledReleaseUtc: new Date(Date.now() + 3600000), // 1 hour in future
      },
    });
    unreleasedCaseDocId = unreleasedCase.id;
  });

  afterAll(async () => {
    await truncateDatabase();
  });

  // =========================================================================
  // Section 1: Session & Identity Resolution
  // =========================================================================
  describe('1. Session & Identity Resolution', () => {
    it('resolves real authenticated participant, team, and room identity without mock data', async () => {
      const overview = await ParticipantDAL.getParticipantOverview(partA1Ctx);

      expect(overview).toBeDefined();
      expect(overview.user.id).toBe(partA1Ctx.user.id);
      expect(overview.user.role).toBe(Role.PARTICIPANT);
      expect(overview.team.id).toBe(teamAlphaId);
      expect(overview.team.teamCode).toBe('ALPHA-01');
      expect(overview.team.teamName).toBe('Team Alpha Strategists');
      expect(overview.team.institution).toBe('Wharton School of Business');
      expect(overview.team.room.id).toBe(room1Id);
      expect(overview.team.room.isActive).toBe(true);
      expect(overview.team.room.event.name).toBe('National Collegiate Case Competition 2026');
    });

    it('rejects participant who is not assigned to any team with NotFoundError', async () => {
      await expect(ParticipantDAL.getParticipantOverview(unassignedPartCtx)).rejects.toThrowError(
        NotFoundError
      );
    });

    it('rejects expired session context with AuthenticationError', async () => {
      await expect(ParticipantDAL.getParticipantOverview(expiredPartCtx)).rejects.toThrowError(
        AuthenticationError
      );
    });
  });

  // =========================================================================
  // Section 2: Room & Round Scope Isolation
  // =========================================================================
  describe('2. Room & Round Scope Isolation', () => {
    it('returns only rounds belonging to the participant’s assigned room', async () => {
      const rounds = await ParticipantDAL.getParticipantRounds(partA1Ctx);

      expect(rounds.length).toBeGreaterThan(0);
      for (const r of rounds) {
        expect(r.roomId).toBe(room1Id);
      }
    });

    it('strictly hides DRAFT rounds from participants', async () => {
      const rounds = await ParticipantDAL.getParticipantRounds(partA1Ctx);

      const draftRound = rounds.find((r) => r.id === round2Room1DraftId);
      expect(draftRound).toBeUndefined();

      for (const r of rounds) {
        expect(r.status).not.toBe(RoundStatus.DRAFT);
      }
    });

    it('rejects participant attempting to query rounds for a room they are not in', async () => {
      await expect(RoundDAL.listRoundsForRoom(partA1Ctx, room2Id)).rejects.toThrowError(
        AuthorizationError
      );
    });
  });

  // =========================================================================
  // Section 3: Scheduled Case Document Releases
  // =========================================================================
  describe('3. Scheduled Case Document Releases', () => {
    it('includes released case documents in participant overview and rounds', async () => {
      const overview = await ParticipantDAL.getParticipantOverview(partA1Ctx);

      const foundReleased = overview.releasedCases.find((c) => c.id === releasedCaseDocId);
      expect(foundReleased).toBeDefined();
      expect(foundReleased?.title).toBe('Global Expansion Dossier.pdf');
    });

    it('strictly excludes unreleased case documents scheduled for future release', async () => {
      const overview = await ParticipantDAL.getParticipantOverview(partA1Ctx);

      const foundUnreleased = overview.releasedCases.find((c) => c.id === unreleasedCaseDocId);
      expect(foundUnreleased).toBeUndefined();

      const rounds = await ParticipantDAL.getParticipantRounds(partA1Ctx);
      const r1 = rounds.find((r) => r.id === round1Room1Id);
      expect(r1).toBeDefined();
      const inRound = r1?.caseDocuments.find((c) => c.id === unreleasedCaseDocId);
      expect(inRound).toBeUndefined();
    });

    it('blocks participant from directly downloading unreleased case document with AuthorizationError', async () => {
      await expect(
        CaseDAL.getCaseDownloadUrl(partA1Ctx, unreleasedCaseDocId, storageDriver)
      ).rejects.toThrowError(AuthorizationError);
    });

    it('allows participant to obtain presigned download URL for released case document', async () => {
      const res = await CaseDAL.getCaseDownloadUrl(partA1Ctx, releasedCaseDocId, storageDriver);

      expect(res.downloadUrl).toBeDefined();
      expect(res.downloadUrl).toContain('cases/round1/global_expansion_dossier.pdf');
    });

    it('blocks participant in Room 2 from downloading case document belonging to Room 1', async () => {
      await expect(
        CaseDAL.getCaseDownloadUrl(partB1Ctx, releasedCaseDocId, storageDriver)
      ).rejects.toThrowError(AuthorizationError);
    });
  });

  // =========================================================================
  // Section 4: Three-Phase Upload Protocol & State Machine
  // =========================================================================
  describe('4. Three-Phase Upload Protocol & Atomic State Machine', () => {
    let attemptId1: string;
    let quarantineKey1: string;
    const fileBytes = Buffer.from('%PDF-1.4 Mock Deliverable Body for Team Alpha Presentation');

    it('Phase 1: successfully reserves upload lease and derives team identity from session', async () => {
      // Omit teamId to verify server-side derivation from session context
      const reservation = await UploadReservationDAL.reserveAttempt(
        partA1Ctx,
        {
          roundId: round1Room1Id,
          expectedMimeType: 'application/pdf',
          fileName: 'team_alpha_deliverable_v1.pdf',
          fileSizeBytes: fileBytes.length,
        },
        storageDriver
      );

      expect(reservation.attemptId).toBeDefined();
      expect(reservation.uploadUrl).toBeDefined();
      expect(reservation.uploadUrl).toContain('commercium-quarantine');
      expect(reservation.quarantineKey).toBeDefined();

      attemptId1 = reservation.attemptId;
      quarantineKey1 = reservation.quarantineKey;

      // Verify attempt is recorded in DB with RESERVED status
      const attemptRow = await prisma.uploadAttempt.findUnique({
        where: { id: attemptId1 },
      });
      expect(attemptRow?.status).toBe(UploadAttemptStatus.RESERVED);
    });

    it('Phase 2 & 3: direct quarantine storage and atomic PL/pgSQL promotion', async () => {
      // Simulate client PUT to quarantine bucket
      storageDriver.addObject(quarantineBucket, quarantineKey1, fileBytes, 'application/pdf');

      // Verify attempt access before invoking state machine (Server Action invariant)
      await SubmissionDAL.requireAttemptAccess(partA1Ctx, attemptId1);

      // Execute Phase 3 state machine finalization
      const stateMachine = new UploadStateMachine(storageDriver);
      const finResult = await stateMachine.finalizeAttempt({
        attemptId: attemptId1,
        quarantineBucket,
        acceptedBucket,
        fileName: 'team_alpha_deliverable_v1.pdf',
        mimeType: 'application/pdf',
      });

      expect(finResult.status).toBe(SubmissionVersionStatus.ACCEPTED);
      expect(finResult.versionNumber).toBe(1);
      expect(finResult.submissionVersionId).toBeDefined();

      // Verify database reflects promoted current version
      const submission = await prisma.teamSubmission.findUnique({
        where: { roundId_teamId: { roundId: round1Room1Id, teamId: teamAlphaId } },
        include: { currentVersion: true },
      });

      expect(submission).toBeDefined();
      expect(submission?.currentVersionId).toBe(finResult.submissionVersionId);
      expect(submission?.currentVersion?.versionNumber).toBe(1);
      expect(submission?.currentVersion?.status).toBe(SubmissionVersionStatus.ACCEPTED);
    });
  });

  // =========================================================================
  // Section 5: Server-Side Upload Policy Enforcement
  // =========================================================================
  describe('5. Server-Side Policy Enforcement & Error Handling', () => {
    it('strictly rejects upload with disallowed MIME type', async () => {
      await expect(
        UploadReservationDAL.reserveAttempt(
          partA1Ctx,
          {
            roundId: round1Room1Id,
            expectedMimeType: 'application/x-executable',
            fileName: 'malicious.exe',
            fileSizeBytes: 1024,
          },
          storageDriver
        )
      ).rejects.toThrowError(AuthorizationError);
    });

    it('strictly rejects upload exceeding round maximum file size', async () => {
      const oversizedBytes = 20971520; // 20MB, exceeds 10MB round limit
      await expect(
        UploadReservationDAL.reserveAttempt(
          partA1Ctx,
          {
            roundId: round1Room1Id,
            expectedMimeType: 'application/pdf',
            fileName: 'giant_file.pdf',
            fileSizeBytes: oversizedBytes,
          },
          storageDriver
        )
      ).rejects.toThrowError(AuthorizationError);
    });

    it('strictly rejects upload reservation when round deadline has passed and late submissions are disallowed', async () => {
      await expect(
        UploadReservationDAL.reserveAttempt(
          partA1Ctx,
          {
            roundId: roundStrictRoom1Id,
            expectedMimeType: 'application/pdf',
            fileName: 'late_submission.pdf',
            fileSizeBytes: 2048,
          },
          storageDriver
        )
      ).rejects.toThrowError(AuthorizationError);
    });

    it('failed quarantine verification never corrupts current submission version or produces false success', async () => {
      // 1. Reserve attempt
      const res = await UploadReservationDAL.reserveAttempt(
        partA1Ctx,
        {
          roundId: round1Room1Id,
          expectedMimeType: 'application/pdf',
          fileName: 'corrupted_file.pdf',
          fileSizeBytes: 1024,
        },
        storageDriver
      );

      // Do NOT put file into storageDriver to simulate network drop / missing upload
      const stateMachine = new UploadStateMachine(storageDriver);
      const finResult = await stateMachine.finalizeAttempt({
        attemptId: res.attemptId,
        quarantineBucket,
        acceptedBucket,
        fileName: 'corrupted_file.pdf',
        mimeType: 'application/pdf',
      });

      expect(finResult.status).toBe('PENDING_RETRY');

      // Current submission version must remain v1 with ACCEPTED status
      const sub = await prisma.teamSubmission.findUnique({
        where: { roundId_teamId: { roundId: round1Room1Id, teamId: teamAlphaId } },
        include: { currentVersion: true },
      });
      expect(sub?.currentVersion?.versionNumber).toBe(1);
      expect(sub?.currentVersion?.status).toBe(SubmissionVersionStatus.ACCEPTED);
    });
  });

  // =========================================================================
  // Section 6: Monotonic Resubmission & Version History
  // =========================================================================
  describe('6. Monotonic Resubmission & Version History', () => {
    let version2Id: string;
    const v2Bytes = Buffer.from('%PDF-1.4 Team Alpha Revised Final Strategy v2');

    it('resubmitting deliverable increments version number to v2 and supersedes v1', async () => {
      // 1. Reserve v2
      const res2 = await UploadReservationDAL.reserveAttempt(
        partA1Ctx,
        {
          roundId: round1Room1Id,
          expectedMimeType: 'application/pdf',
          fileName: 'team_alpha_deliverable_v2.pdf',
          fileSizeBytes: v2Bytes.length,
        },
        storageDriver
      );

      // 2. Put binary in quarantine
      storageDriver.addObject(quarantineBucket, res2.quarantineKey, v2Bytes, 'application/pdf');

      // 3. Finalize v2
      const stateMachine = new UploadStateMachine(storageDriver);
      const fin2 = await stateMachine.finalizeAttempt({
        attemptId: res2.attemptId,
        quarantineBucket,
        acceptedBucket,
        fileName: 'team_alpha_deliverable_v2.pdf',
        mimeType: 'application/pdf',
      });

      expect(fin2.versionNumber).toBe(2);
      expect(fin2.status).toBe(SubmissionVersionStatus.ACCEPTED);
      version2Id = fin2.submissionVersionId!;

      // 4. Verify history contains both v1 (SUPERSEDED) and v2 (ACCEPTED)
      const history = await ParticipantDAL.getParticipantSubmissionHistory(partA1Ctx, round1Room1Id);
      expect(history).toBeDefined();
      expect(history?.versions.length).toBe(2);

      const v2Item = history?.versions.find((v) => v.versionNumber === 2);
      const v1Item = history?.versions.find((v) => v.versionNumber === 1);

      expect(v2Item?.status).toBe(SubmissionVersionStatus.ACCEPTED);
      expect(v1Item?.status).toBe(SubmissionVersionStatus.SUPERSEDED);
      expect(history?.currentVersionId).toBe(version2Id);
    });
  });

  // =========================================================================
  // Section 7: Secure Downloads & IDOR Prevention
  // =========================================================================
  describe('7. Secure Version Downloads & IDOR Prevention', () => {
    it('authorized team participant can download both current and superseded submission versions', async () => {
      const history = await ParticipantDAL.getParticipantSubmissionHistory(partA1Ctx, round1Room1Id);
      const v1 = history?.versions.find((v) => v.versionNumber === 1);
      const v2 = history?.versions.find((v) => v.versionNumber === 2);

      expect(v1).toBeDefined();
      expect(v2).toBeDefined();

      const dlV1 = await SubmissionDAL.getSubmissionVersionDownloadUrl(
        partA1Ctx,
        v1!.id,
        storageDriver
      );
      expect(dlV1.downloadUrl).toBeDefined();
      expect(dlV1.versionNumber).toBe(1);

      const dlV2 = await SubmissionDAL.getSubmissionVersionDownloadUrl(
        partA1Ctx,
        v2!.id,
        storageDriver
      );
      expect(dlV2.downloadUrl).toBeDefined();
      expect(dlV2.versionNumber).toBe(2);
    });

    it('cross-team participant (Team Beta) is strictly forbidden from downloading Team Alpha versions', async () => {
      const history = await ParticipantDAL.getParticipantSubmissionHistory(partA1Ctx, round1Room1Id);
      const v2 = history?.versions.find((v) => v.versionNumber === 2);

      await expect(
        SubmissionDAL.getSubmissionVersionDownloadUrl(partB1Ctx, v2!.id, storageDriver)
      ).rejects.toThrowError(AuthorizationError);
    });

    it('cross-team participant is strictly forbidden from viewing another team submission history', async () => {
      await expect(
        ParticipantDAL.getParticipantSubmissionHistory(partB1Ctx, round1Room1Id, teamAlphaId)
      ).rejects.toThrowError(AuthorizationError);
    });
  });

  // =========================================================================
  // Section 8: Disconnection Recovery Drill
  // =========================================================================
  describe('8. Disconnection Recovery Drill', () => {
    it('successfully recovers and promotes an orphaned quarantine attempt without re-uploading', async () => {
      const recoverBytes = Buffer.from('%PDF-1.4 Recovered Submission Binary Drill');

      // 1. Reserve attempt
      const res = await UploadReservationDAL.reserveAttempt(
        partA1Ctx,
        {
          roundId: round1Room1Id,
          expectedMimeType: 'application/pdf',
          fileName: 'team_alpha_recovered_v3.pdf',
          fileSizeBytes: recoverBytes.length,
        },
        storageDriver
      );

      // 2. Put binary in quarantine (simulating upload completed before disconnect)
      storageDriver.addObject(quarantineBucket, res.quarantineKey, recoverBytes, 'application/pdf');

      // Simulate lease expiration due to disconnection before client could finalize
      await prisma.uploadAttempt.update({
        where: { id: res.attemptId },
        data: { expiresAtUtc: new Date(Date.now() - 5000) },
      });

      // 3. Reconcile with isRecovery: true
      const stateMachine = new UploadStateMachine(storageDriver);
      const recResult = await stateMachine.finalizeAttempt({
        attemptId: res.attemptId,
        quarantineBucket,
        acceptedBucket,
        fileName: 'team_alpha_recovered_v3.pdf',
        mimeType: 'application/pdf',
        isRecovery: true,
      });

      expect(recResult.status).toBe(SubmissionVersionStatus.ACCEPTED);
      expect(recResult.versionNumber).toBe(3);

      const sub = await prisma.teamSubmission.findUnique({
        where: { roundId_teamId: { roundId: round1Room1Id, teamId: teamAlphaId } },
        include: { currentVersion: true },
      });
      expect(sub?.currentVersion?.versionNumber).toBe(3);
    });
  });
});
