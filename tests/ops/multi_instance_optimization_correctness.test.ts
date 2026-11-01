import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { SnapshotCoordinator, QuiescenceActiveError } from '../../src/server/backup/snapshot-coordinator';
import { SessionResolver } from '../../src/server/dal/session-resolver';
import { UploadReservationDAL } from '../../src/server/upload/reservation';
import { QualificationDAL } from '../../src/server/dal/qualification';
import { UploadStateMachine } from '../../src/server/upload/state-machine';
import { UploadQueueWorker } from '../../src/server/queue/upload-worker';
import { StorageDriver, StorageObjectMetadata } from '../../src/server/upload/types';
import { Role, RoundStatus, UploadAttemptStatus, QualificationDecisionStatus, TeamQualificationStatus, SubmissionVersionStatus } from '@prisma/client';
import { randomUUID, createHash } from 'crypto';
import { AuthenticationError, AuthorizationError, SessionContext } from '../../src/server/dal/types';

class MockStorageDriverWithFaultInjection implements StorageDriver {
  public objects = new Map<string, { meta: StorageObjectMetadata; bytes: Buffer }>();
  public copied = new Map<string, { meta: StorageObjectMetadata }>();
  public deleted = new Set<string>();
  public shouldFailDelete = false;

  addObject(bucket: string, key: string, meta: StorageObjectMetadata, bytes: Buffer) {
    this.objects.set(`${bucket}/${key}`, { meta, bytes });
  }

  async headObject(bucket: string, key: string): Promise<StorageObjectMetadata | null> {
    const item = this.objects.get(`${bucket}/${key}`);
    return item ? item.meta : null;
  }

  async getRangedBytes(bucket: string, key: string, versionId: string, start: number, end: number): Promise<Buffer> {
    const item = this.objects.get(`${bucket}/${key}`);
    if (!item) throw new Error('Object not found');
    return item.bytes.subarray(start, end + 1);
  }

  async copyObject(params: {
    sourceBucket: string;
    sourceKey: string;
    sourceVersionId: string;
    sourceETag: string;
    destBucket: string;
    destKey: string;
  }): Promise<{ destVersionId: string }> {
    const item = this.objects.get(`${params.sourceBucket}/${params.sourceKey}`);
    if (!item) throw new Error('Source object not found');
    const destVersionId = `dest_ver_${Date.now()}`;
    this.copied.set(`${params.destBucket}/${params.destKey}`, {
      meta: { ...item.meta, versionId: destVersionId },
    });
    return { destVersionId };
  }

  async deleteObject(bucket: string, key: string): Promise<void> {
    if (this.shouldFailDelete) {
      throw new Error('S3 500 Internal Error: Transient S3 connection reset');
    }
    this.deleted.add(`${bucket}/${key}`);
    this.objects.delete(`${bucket}/${key}`);
  }
}

describe('Multi-Instance Optimization Correctness & Recovery Review Suite (Step 4)', () => {
  let roomId: string;
  let adminUser: any;
  let participantUser: any;
  let team: any;
  let round: any;

  beforeAll(async () => {
    await truncateDatabase();
  });

  beforeEach(async () => {
    await truncateDatabase();

    // Create Event & Room
    const event = await prisma.event.create({
      data: {
        name: 'Multi-Instance Review Event',
        startDateUtc: new Date(),
        endDateUtc: new Date(Date.now() + 86400000),
      },
    });

    const room = await prisma.eventRoom.create({
      data: {
        eventId: event.id,
        name: 'Multi-Instance Review Room',
        isActive: false,
      },
    });
    roomId = room.id;

    // Create Admin User
    adminUser = await prisma.user.create({
      data: {
        username: `admin_mi_${Date.now()}`,
        passwordHash: 'dummy_hash',
        role: Role.ADMIN,
        fullName: 'Admin Multi-Instance',
      },
    });

    // Create Participant User
    participantUser = await prisma.user.create({
      data: {
        username: `part_mi_${Date.now()}`,
        passwordHash: 'dummy_hash',
        role: Role.PARTICIPANT,
        fullName: 'Participant Multi-Instance',
        isActive: true,
      },
    });

    // Create Team and Membership
    team = await prisma.team.create({
      data: {
        roomId,
        teamCode: `MI-TEAM-${Date.now()}`,
        teamName: 'Multi-Instance Team',
      },
    });

    await prisma.teamMember.create({
      data: {
        teamId: team.id,
        userId: participantUser.id,
      },
    });

    // Create Released Round
    round = await prisma.round.create({
      data: {
        roomId,
        roundNumber: 1,
        title: 'Review Round 1',
        status: RoundStatus.RELEASED,
        scheduledReleaseUtc: new Date(Date.now() - 3600000),
        deadlineUtc: new Date(Date.now() + 3600000),
        gracePeriodSeconds: 120,
        allowLateSubmissions: false,
        maxFileSizeBytes: BigInt(50 * 1024 * 1024),
        allowedMimeTypes: ['application/pdf'],
      },
    });
  });

  // ==========================================================================
  // Check 1: Multi-Instance Quiescence Consistency
  // ==========================================================================
  describe('1. Multi-Instance Quiescence Consistency', () => {
    it('immediately enforces quiescence on other workers when lease is acquired without stale negative cache bypass', async () => {
      // Worker A checks quiescence before lease is active -> returns false
      const initialQuiesced = await SnapshotCoordinator.isQuiesced();
      expect(initialQuiesced).toBe(false);

      // Worker B acquires quiescence lease in database
      const handle = await SnapshotCoordinator.enterQuiescence({
        ttlSeconds: 10,
        settleTimeoutMs: 1000,
      });

      try {
        // Worker A must IMMEDIATELY detect that the system is quiesced with 0ms stale window
        const workerAQuiesced = await SnapshotCoordinator.isQuiesced();
        expect(workerAQuiesced).toBe(true);

        await expect(SnapshotCoordinator.assertNotQuiesced()).rejects.toThrow(QuiescenceActiveError);
      } finally {
        await SnapshotCoordinator.exitQuiescence(handle);
      }

      // After Worker B exits quiescence, Worker A immediately sees it as cleared
      const finalQuiesced = await SnapshotCoordinator.isQuiesced();
      expect(finalQuiesced).toBe(false);
      await expect(SnapshotCoordinator.assertNotQuiesced()).resolves.toBeUndefined();
    });
  });

  // ==========================================================================
  // Check 2: Multi-Instance Session Revocation & Deactivation
  // ==========================================================================
  describe('2. Multi-Instance Session Revocation and Deactivation', () => {
    it('immediately rejects session on other workers when revoked in database without stale authorization', async () => {
      const rawToken = randomUUID();
      const tokenHash = createHash('sha256').update(rawToken).digest('hex');

      // Create active session in database
      const session = await prisma.session.create({
        data: {
          tokenHash,
          userId: participantUser.id,
          expiresAtUtc: new Date(Date.now() + 86400000),
          ipAddress: '127.0.0.1',
          userAgent: 'test-agent',
        },
      });

      // Worker A resolves session -> succeeds
      const contextA = await SessionResolver.resolveSession(rawToken);
      expect(contextA.user.id).toBe(participantUser.id);
      expect(contextA.session.id).toBe(session.id);

      // Worker B revokes the session in database (e.g., logout or admin revocation on another instance)
      await prisma.session.update({
        where: { id: session.id },
        data: { revokedAtUtc: new Date() },
      });

      // Worker A must IMMEDIATELY reject the revoked session with 0ms stale cache window
      await expect(SessionResolver.resolveSession(rawToken)).rejects.toThrow(AuthenticationError);
      await expect(SessionResolver.resolveSession(rawToken)).rejects.toThrow(/revoked/i);
    });

    it('immediately rejects authentication on other workers when user account is deactivated', async () => {
      const rawToken = randomUUID();
      const tokenHash = createHash('sha256').update(rawToken).digest('hex');

      await prisma.session.create({
        data: {
          tokenHash,
          userId: participantUser.id,
          expiresAtUtc: new Date(Date.now() + 86400000),
          ipAddress: '127.0.0.1',
          userAgent: 'test-agent',
        },
      });

      // Worker A resolves session -> succeeds
      const context = await SessionResolver.resolveSession(rawToken);
      expect(context.user.isActive).toBe(true);

      // Worker B deactivates user in database
      await prisma.user.update({
        where: { id: participantUser.id },
        data: { isActive: false },
      });

      // Worker A must IMMEDIATELY block the deactivated user
      await expect(SessionResolver.resolveSession(rawToken)).rejects.toThrow(AuthenticationError);
      await expect(SessionResolver.resolveSession(rawToken)).rejects.toThrow(/deactivated/i);
    });
  });

  // ==========================================================================
  // Check 3: Multi-Instance Round Configuration Consistency
  // ==========================================================================
  describe('3. Multi-Instance Round Configuration and Membership Consistency', () => {
    it('immediately reflects round policy changes on other workers without stale cached rules', async () => {
      const participantCtx: SessionContext = {
        session: { id: 'sess_1', userId: participantUser.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '127.0.0.1', userAgent: 'test-agent' },
        user: { id: participantUser.id, username: participantUser.username, role: Role.PARTICIPANT, fullName: participantUser.fullName, isActive: true },
      };

      // Set round deadline in the past with late submissions disallowed
      await prisma.round.update({
        where: { id: round.id },
        data: {
          deadlineUtc: new Date(Date.now() - 600000),
          gracePeriodSeconds: 60,
          allowLateSubmissions: false,
        },
      });

      // Worker A attempts reservation -> rejected due to deadline
      await expect(
        UploadReservationDAL.reserveAttempt(participantCtx, {
          roundId: round.id,
          teamId: team.id,
          expectedMimeType: 'application/pdf',
          fileName: 'sub.pdf',
        })
      ).rejects.toThrow(/Submission deadline has passed and late submissions are disallowed/);

      // Worker B enables late submissions in database
      await prisma.round.update({
        where: { id: round.id },
        data: { allowLateSubmissions: true },
      });

      // Worker A immediately reserves attempt successfully without stale cached round rejection
      const reservation = await UploadReservationDAL.reserveAttempt(participantCtx, {
        roundId: round.id,
        teamId: team.id,
        expectedMimeType: 'application/pdf',
        fileName: 'sub.pdf',
      });

      expect(reservation).toBeDefined();
      expect(reservation.attemptId).toBeDefined();
    });

    it('immediately enforces team membership revocation on other workers', async () => {
      const participantCtx: SessionContext = {
        session: { id: 'sess_1', userId: participantUser.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '127.0.0.1', userAgent: 'test-agent' },
        user: { id: participantUser.id, username: participantUser.username, role: Role.PARTICIPANT, fullName: participantUser.fullName, isActive: true },
      };

      // Worker A reserves attempt -> succeeds
      const res1 = await UploadReservationDAL.reserveAttempt(participantCtx, {
        roundId: round.id,
        teamId: team.id,
        expectedMimeType: 'application/pdf',
        fileName: 'sub.pdf',
      });
      expect(res1.attemptId).toBeDefined();

      // Worker B removes participant from team in database
      await prisma.teamMember.deleteMany({
        where: { userId: participantUser.id, teamId: team.id },
      });

      // Worker A must IMMEDIATELY reject reservation for non-member
      await expect(
        UploadReservationDAL.reserveAttempt(participantCtx, {
          roundId: round.id,
          teamId: team.id,
          expectedMimeType: 'application/pdf',
          fileName: 'sub.pdf',
        })
      ).rejects.toThrow(/not an authorized member/i);
    });
  });

  // ==========================================================================
  // Check 4: Multi-Instance Qualification Enforcement
  // ==========================================================================
  describe('4. Multi-Instance Qualification Enforcement', () => {
    it('immediately gates round when qualification decision is approved on another worker', async () => {
      const destRound = await prisma.round.create({
        data: {
          roomId,
          roundNumber: 2,
          title: 'Final Round',
          status: RoundStatus.RELEASED,
          scheduledReleaseUtc: new Date(Date.now() - 3600000),
          deadlineUtc: new Date(Date.now() + 3600000),
          gracePeriodSeconds: 120,
          allowLateSubmissions: false,
          maxFileSizeBytes: BigInt(50 * 1024 * 1024),
          allowedMimeTypes: ['application/pdf'],
        },
      });

      // Initially, destRound has no approved qualification decision -> ungated
      await expect(QualificationDAL.assertTeamQualifiedForRound(destRound.id, team.id)).resolves.toBeUndefined();

      // Worker B approves an advancement decision gating destRound where team is ELIMINATED
      await prisma.roundQualificationDecision.create({
        data: {
          sourceRoundId: round.id,
          destinationRoundId: destRound.id,
          publicationRevisionNumber: 1,
          status: QualificationDecisionStatus.APPROVED,
          policySnapshot: { policyType: 'RANK_CUTOFF', topN: 8 },
          standingsSnapshot: {},
          approvedByUserId: adminUser.id,
          approvedAtUtc: new Date(),
          records: {
            create: [
              {
                teamId: team.id,
                rank: 10,
                score: 45.0,
                status: TeamQualificationStatus.ELIMINATED,
              },
            ],
          },
        },
      });

      // Worker A must IMMEDIATELY reject team from submitting to destRound
      await expect(QualificationDAL.assertTeamQualifiedForRound(destRound.id, team.id)).rejects.toThrow(AuthorizationError);
      await expect(QualificationDAL.assertTeamQualifiedForRound(destRound.id, team.id)).rejects.toThrow(
        /not qualified to participate in this round based on upstream round results/
      );
    });
  });

  // ==========================================================================
  // Check 5: Asynchronous Quarantine Cleanup & Reconciliation Recovery
  // ==========================================================================
  describe('5. Asynchronous Quarantine Cleanup & Reconciliation Recovery', () => {
    it('commits finalization successfully when quarantine cleanup encounters storage failure, and recovers via sweeper and retry', async () => {
      const storage = new MockStorageDriverWithFaultInjection();
      const stateMachine = new UploadStateMachine(storage, prisma);

      const sub = await prisma.teamSubmission.create({
        data: { roomId, roundId: round.id, teamId: team.id },
      });

      const attemptId = randomUUID();
      const quarantineKey = `quarantine/${round.id}/${team.id}/${attemptId}.bin`;
      const pdfBytes = Buffer.from('%PDF-1.7 Simulated PDF Content for Failure Injection');

      storage.addObject(
        'test-quarantine',
        quarantineKey,
        {
          versionId: 'ver_src_1',
          eTag: '"etag1"',
          contentLength: BigInt(pdfBytes.length),
          lastModified: new Date(),
          sha256: createHash('sha256').update(pdfBytes).digest('hex'),
        },
        pdfBytes
      );

      await prisma.uploadAttempt.create({
        data: {
          id: attemptId,
          submissionId: sub.id,
          quarantineKey,
          expectedMimeType: 'application/pdf',
          maxBytes: BigInt(52428800),
          clientIp: '127.0.0.1',
          expiresAtUtc: new Date(Date.now() + 3600000),
          createdAtUtc: new Date(Date.now() - 30 * 60 * 1000), // Created 30 mins ago
        },
      });

      // Inject transient storage deletion failure
      storage.shouldFailDelete = true;

      // Finalization must succeed and commit atomically in PostgreSQL despite the cleanup failure
      const finalResult = await stateMachine.finalizeAttempt({
        attemptId,
        quarantineBucket: 'test-quarantine',
        acceptedBucket: 'test-accepted',
        fileName: 'solution.pdf',
        mimeType: 'application/pdf',
      });

      expect(finalResult.status).toBe('ACCEPTED');
      expect(finalResult.versionNumber).toBe(1);

      // Verify database reflects FINALIZED status and committed version
      const dbAttempt = await prisma.uploadAttempt.findUniqueOrThrow({
        where: { id: attemptId },
        include: { submissionVersion: true },
      });
      expect(dbAttempt.status).toBe(UploadAttemptStatus.FINALIZED);
      expect(dbAttempt.submissionVersion).toBeDefined();

      // The quarantine object is still in storage due to the injected failure
      expect(storage.objects.has(`test-quarantine/${quarantineKey}`)).toBe(true);

      // Now restore storage health
      storage.shouldFailDelete = false;

      // Recovery Path A: Idempotent client retry triggers opportunistic cleanup retry
      const retryResult = await stateMachine.finalizeAttempt({
        attemptId,
        quarantineBucket: 'test-quarantine',
        acceptedBucket: 'test-accepted',
        fileName: 'solution.pdf',
        mimeType: 'application/pdf',
      });
      expect(retryResult.status).toBe('ALREADY_FINALIZED');

      // Allow background microtask to complete
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(storage.objects.has(`test-quarantine/${quarantineKey}`)).toBe(false);

      // Recovery Path B: Test UploadQueueWorker.sweepOrphanedQuarantineObjects
      // Re-inject another orphan object for a finalized attempt
      const attemptId2 = randomUUID();
      const qKey2 = `quarantine/${round.id}/${team.id}/${attemptId2}.bin`;
      storage.addObject(
        'test-quarantine',
        qKey2,
        {
          versionId: 'ver_src_2',
          eTag: '"etag2"',
          contentLength: BigInt(pdfBytes.length),
          lastModified: new Date(),
        },
        pdfBytes
      );

      await prisma.uploadAttempt.create({
        data: {
          id: attemptId2,
          submissionId: sub.id,
          quarantineKey: qKey2,
          expectedMimeType: 'application/pdf',
          maxBytes: BigInt(52428800),
          clientIp: '127.0.0.1',
          status: UploadAttemptStatus.FINALIZED,
          expiresAtUtc: new Date(Date.now() - 3600000),
          createdAtUtc: new Date(Date.now() - 30 * 60 * 1000), // 30 minutes old
        },
      });

      expect(storage.objects.has(`test-quarantine/${qKey2}`)).toBe(true);

      const worker = new UploadQueueWorker(storage as any, prisma);
      const sweepResult = await worker.sweepOrphanedQuarantineObjects('test-quarantine', 15);

      expect(sweepResult.sweptCount).toBeGreaterThanOrEqual(1);
      expect(sweepResult.failedCount).toBe(0);
      expect(storage.objects.has(`test-quarantine/${qKey2}`)).toBe(false);
    });
  });

  // ==========================================================================
  // Check 6: Migration 12 Stored Procedure Invariants
  // ==========================================================================
  describe('6. Migration 12 Stored Procedure Invariants', () => {
    it('executes finalize_submission_attempt with consolidated 11 parameters atomically', async () => {
      const sub = await prisma.teamSubmission.create({
        data: { roomId, roundId: round.id, teamId: team.id },
      });

      const attemptId = randomUUID();
      const leaseToken = randomUUID();
      const qKey = `quarantine/${round.id}/${team.id}/${attemptId}.bin`;

      await prisma.uploadAttempt.create({
        data: {
          id: attemptId,
          submissionId: sub.id,
          quarantineKey: qKey,
          expectedMimeType: 'application/pdf',
          maxBytes: BigInt(52428800),
          clientIp: '127.0.0.1',
          status: UploadAttemptStatus.VERIFYING,
          leaseToken,
          leaseExpiresAtUtc: new Date(Date.now() + 90000),
          expiresAtUtc: new Date(Date.now() + 3600000),
        },
      });

      const verifiedSha256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
      const receiptTime = new Date('2026-10-27T12:00:00Z');

      // Call stored procedure with 11 parameters
      const result = await prisma.$queryRaw<
        Array<{
          o_version_id: string;
          o_version_number: number;
          o_version_status: SubmissionVersionStatus;
          o_is_current: boolean;
        }>
      >`
        SELECT * FROM finalize_submission_attempt(
          ${attemptId},
          ${leaseToken},
          ${sub.id},
          'accepted/test.pdf',
          'dest_ver_1',
          'submission.pdf',
          'application/pdf',
          'source_ver_1',
          ${verifiedSha256},
          ${BigInt(1024)},
          ${receiptTime}
        );
      `;

      expect(result).toHaveLength(1);
      expect(result[0].o_version_number).toBe(1);
      expect(result[0].o_version_status).toBe('ACCEPTED');
      expect(result[0].o_is_current).toBe(true);

      // Verify metadata consolidated atomically into UploadAttempt in Step 11
      const updatedAttempt = await prisma.uploadAttempt.findUniqueOrThrow({
        where: { id: attemptId },
      });
      expect(updatedAttempt.status).toBe(UploadAttemptStatus.FINALIZED);
      expect(updatedAttempt.quarantineSourceVersionId).toBe('source_ver_1');
      expect(updatedAttempt.verifiedChecksumSha256).toBe(verifiedSha256);
      expect(updatedAttempt.verifiedSizeBytes).toBe(BigInt(1024));
      expect(updatedAttempt.storageReceiptTimestampUtc?.toISOString()).toBe(receiptTime.toISOString());
    });

    it('rolls back atomic transaction when deadline is exceeded and late submissions are disallowed', async () => {
      // Set round deadline in the past, late disallowed
      await prisma.round.update({
        where: { id: round.id },
        data: {
          deadlineUtc: new Date(Date.now() - 1800000), // 30 minutes ago (> scheduledReleaseUtc of 60 mins ago, but in the past)
          gracePeriodSeconds: 0,
          allowLateSubmissions: false,
        },
      });

      const sub = await prisma.teamSubmission.create({
        data: { roomId, roundId: round.id, teamId: team.id },
      });

      const attemptId = randomUUID();
      const leaseToken = randomUUID();
      const qKey = `quarantine/${round.id}/${team.id}/${attemptId}.bin`;

      await prisma.uploadAttempt.create({
        data: {
          id: attemptId,
          submissionId: sub.id,
          quarantineKey: qKey,
          expectedMimeType: 'application/pdf',
          maxBytes: BigInt(52428800),
          clientIp: '127.0.0.1',
          status: UploadAttemptStatus.VERIFYING,
          leaseToken,
          leaseExpiresAtUtc: new Date(Date.now() + 90000),
          expiresAtUtc: new Date(Date.now() + 3600000),
        },
      });

      // S3 receipt timestamp is after deadline cutoff (15 mins ago > deadline of 30 mins ago)
      const lateReceiptTime = new Date(Date.now() - 900000);

      await expect(
        prisma.$queryRaw`
          SELECT * FROM finalize_submission_attempt(
            ${attemptId},
            ${leaseToken},
            ${sub.id},
            'accepted/test.pdf',
            'dest_ver_late',
            'submission.pdf',
            'application/pdf',
            'source_ver_late',
            'dummy_sha',
            ${BigInt(2048)},
            ${lateReceiptTime}
          );
        `
      ).rejects.toThrow(/Upload receipt time .+ exceeds deadline cutoff and late submissions are disallowed/);

      // Verify atomic rollback: attempt remains in VERIFYING state, no SubmissionVersion was created
      const attemptAfter = await prisma.uploadAttempt.findUniqueOrThrow({
        where: { id: attemptId },
      });
      expect(attemptAfter.status).toBe(UploadAttemptStatus.VERIFYING);

      const versions = await prisma.submissionVersion.findMany({
        where: { submissionId: sub.id },
      });
      expect(versions).toHaveLength(0);
    });
  });
});
