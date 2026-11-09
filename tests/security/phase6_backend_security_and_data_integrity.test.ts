import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { AdminDAL } from '../../src/server/dal/admin';
import { AuthDAL } from '../../src/server/dal/auth';
import { UploadReservationDAL } from '../../src/server/upload/reservation';
import { UploadStateMachine } from '../../src/server/upload/state-machine';
import { QualificationEngine } from '../../src/server/scoring/qualification';
import { PublicationDAL } from '../../src/server/scoring/publication';
import { RateLimiter } from '../../src/server/auth/rate-limiter';
import { extractClientIp } from '../../src/server/auth/proxy-ip';
import { SessionContext } from '../../src/server/dal/types';
import {
  Role,
  RoundStatus,
  AdvancementPolicyType,
  CutoffTiePolicy,
  TeamQualificationStatus,
  UploadAttemptStatus,
  SubmissionVersionStatus,
} from '@prisma/client';
import { randomUUID, createHash } from 'crypto';

describe('Phase 6: Backend Security & Data Integrity Audit Regression Suite', () => {
  let adminUser: any;
  let adminSession: any;
  let adminCtx: SessionContext;

  beforeAll(async () => {
    await truncateDatabase();

    // Create Admin User and Session for privileged operations
    adminUser = await prisma.user.create({
      data: {
        username: 'audit_sec_admin',
        fullName: 'Audit Security Admin',
        passwordHash: 'dummy_hash',
        role: Role.ADMIN,
        isActive: true,
      },
    });

    const token = 'audit_admin_token_' + randomUUID();
    const tokenHash = createHash('sha256').update(token).digest('hex');

    adminSession = await prisma.session.create({
      data: {
        userId: adminUser.id,
        tokenHash,
        ipAddress: '127.0.0.1',
        userAgent: 'audit-test-agent',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });

    adminCtx = {
      session: {
        id: adminSession.id,
        userId: adminUser.id,
        expiresAtUtc: adminSession.expiresAtUtc,
        ipAddress: '127.0.0.1',
        userAgent: 'audit-test-agent',
      },
      user: {
        id: adminUser.id,
        username: adminUser.username,
        role: Role.ADMIN,
        fullName: adminUser.fullName,
        isActive: true,
      },
    };
  });

  afterAll(async () => {
    await truncateDatabase();
  });

  // =========================================================================
  // 1. Audit Chain Cryptographic Verification & Tamper Detection
  // =========================================================================
  describe('1. Audit Chain Cryptographic Verification & Tamper Detection', () => {
    it('verifies genesis state and valid chain after append_audit_log_entry', async () => {
      // Append two valid entries via append_audit_log_entry
      await prisma.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${adminUser.id},
          ${adminUser.username},
          'ADMIN'::"Role",
          'TEST_AUDIT_ACTION_1',
          'TestEntity',
          'target_1',
          NULL,
          ${JSON.stringify({ value: 'initial' })}::JSONB,
          'Test reason 1',
          '127.0.0.1'
        );
      `;

      await prisma.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${adminUser.id},
          ${adminUser.username},
          'ADMIN'::"Role",
          'TEST_AUDIT_ACTION_2',
          'TestEntity',
          'target_2',
          ${JSON.stringify({ value: 'initial' })}::JSONB,
          ${JSON.stringify({ value: 'updated' })}::JSONB,
          'Test reason 2',
          '127.0.0.1'
        );
      `;

      const verification = await AdminDAL.verifyAuditChain(adminCtx);
      expect(verification.isValid).toBe(true);
      expect(verification.headSequenceNumber).toBe(2);
      expect(verification.totalRecords).toBe(2);
      expect(verification.headHash).toHaveLength(64);
    });

    it('detects in-place payload content tampering when a row attribute is modified in database', async () => {
      // Fetch the second audit log row
      const secondLog = await prisma.auditLog.findUniqueOrThrow({
        where: { sequenceNumber: 2n },
      });

      // Attacker tampers in-place with the action or reason without updating entryHash
      await prisma.$executeRawUnsafe(`
        UPDATE "AuditLog"
        SET reason = 'Tampered reason unauthorized alteration'
        WHERE id = '${secondLog.id}';
      `);

      // Enhanced verifyAuditChain must detect the mismatch between entryHash and recomputed payload digest
      const verification = await AdminDAL.verifyAuditChain(adminCtx);
      expect(verification.isValid).toBe(false);
      expect(verification.reason).toContain('Payload content tampering detected at seq 2');

      // Restore the original reason to restore chain validity
      await prisma.$executeRawUnsafe(`
        UPDATE "AuditLog"
        SET reason = 'Test reason 2'
        WHERE id = '${secondLog.id}';
      `);

      const restoredVerification = await AdminDAL.verifyAuditChain(adminCtx);
      expect(restoredVerification.isValid).toBe(true);
    });

    it('detects intermediate record deletion (sequence gap) even if pointer hashes match', async () => {
      // Append a 3rd record
      await prisma.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${adminUser.id},
          ${adminUser.username},
          'ADMIN'::"Role",
          'TEST_AUDIT_ACTION_3',
          'TestEntity',
          'target_3',
          NULL,
          ${JSON.stringify({ value: 'third' })}::JSONB,
          'Test reason 3',
          '127.0.0.1'
        );
      `;

      // Chain should be valid at seq 3
      expect((await AdminDAL.verifyAuditChain(adminCtx)).isValid).toBe(true);

      // Now simulate attacker deleting row 2
      await prisma.$executeRawUnsafe(`DELETE FROM "AuditLog" WHERE "sequenceNumber" = 2;`);

      // verifyAuditChain must detect the sequence anomaly (index 1 has sequenceNumber 3 instead of 2)
      const verification = await AdminDAL.verifyAuditChain(adminCtx);
      expect(verification.isValid).toBe(false);
      expect(verification.reason).toContain('Sequence anomaly');
    });
  });

  // =========================================================================
  // 2. Initial Upload Reservation Concurrency & Race Safety
  // =========================================================================
  describe('2. Initial Upload Reservation Concurrency & Race Safety', () => {
    it('safely handles concurrent upload reservations without P2002 unique constraint violations', async () => {
      // Create Event, Room, Round, and Team
      const event = await prisma.event.create({
        data: {
          name: 'Race Event ' + randomUUID(),
          startDateUtc: new Date(Date.now() - 86400000),
          endDateUtc: new Date(Date.now() + 86400000),
        },
      });

      const room = await prisma.eventRoom.create({
        data: {
          eventId: event.id,
          name: 'Race Room ' + randomUUID(),
          isActive: false,
        },
      });

      const round = await prisma.round.create({
        data: {
          roomId: room.id,
          roundNumber: 1,
          title: 'Race Round 1',
          status: RoundStatus.RELEASED,
          deadlineUtc: new Date(Date.now() + 3600000),
          scheduledReleaseUtc: new Date(Date.now() - 3600000),
          maxFileSizeBytes: BigInt(50 * 1024 * 1024),
          allowedMimeTypes: ['application/pdf'],
        },
      });

      const team = await prisma.team.create({
        data: {
          roomId: room.id,
          teamCode: 'RACE-TEAM-01',
          teamName: 'Race Team 01',
        },
      });

      // Create 3 team member users
      const memberCtxs: SessionContext[] = [];
      for (let i = 1; i <= 3; i++) {
        const u = await prisma.user.create({
          data: {
            username: `race_member_${i}_${randomUUID().substring(0, 6)}`,
            fullName: `Race Member ${i}`,
            passwordHash: 'dummy',
            role: Role.PARTICIPANT,
            isActive: true,
          },
        });

        await prisma.teamMember.create({
          data: {
            teamId: team.id,
            userId: u.id,
          },
        });

        memberCtxs.push({
          session: {
            id: 'sess_' + randomUUID(),
            userId: u.id,
            expiresAtUtc: new Date(Date.now() + 86400000),
            ipAddress: '127.0.0.1',
            userAgent: 'race-test',
          },
          user: {
            id: u.id,
            username: u.username,
            role: Role.PARTICIPANT,
            fullName: u.fullName,
            isActive: true,
          },
        });
      }

      // Verify no TeamSubmission exists yet
      const initialSub = await prisma.teamSubmission.findUnique({
        where: { roundId_teamId: { roundId: round.id, teamId: team.id } },
      });
      expect(initialSub).toBeNull();

      // Mock storage driver to avoid network calls to S3/MinIO
      const mockStorage = {
        getPresignedUploadUrl: async () => 'https://mock-s3.local/upload',
      } as any;

      // Fire 3 simultaneous upload reservation requests concurrently
      const results = await Promise.allSettled(
        memberCtxs.map((ctx) =>
          UploadReservationDAL.reserveAttempt(
            ctx,
            {
              roundId: round.id,
              teamId: team.id,
              expectedMimeType: 'application/pdf',
              fileName: 'submission.pdf',
            },
            mockStorage
          )
        )
      );

      // Assert all 3 calls succeeded (0 rejections, 0 P2002 errors)
      const rejected = results.filter((r) => r.status === 'rejected');
      expect(rejected.length).toBe(0);

      const fulfilled = results as PromiseFulfilledResult<any>[];
      expect(fulfilled.length).toBe(3);

      // Verify each received a distinct attemptId
      const attemptIds = fulfilled.map((f) => f.value.attemptId);
      const uniqueAttemptIds = new Set(attemptIds);
      expect(uniqueAttemptIds.size).toBe(3);

      // Verify exactly ONE TeamSubmission was created
      const submissions = await prisma.teamSubmission.findMany({
        where: { roundId: round.id, teamId: team.id },
      });
      expect(submissions.length).toBe(1);
    });
  });

  // =========================================================================
  // 3. Primary Login IP Rate Limiting
  // =========================================================================
  describe('3. Primary Login IP Rate Limiting', () => {
    it('throttles excessive failed credential attempts from the same IP', async () => {
      const testIp = '198.51.100.42';

      // Reset any previous counters for testIp
      await RateLimiter.resetLoginIp(testIp);

      // Attempt 30 failed logins
      for (let i = 0; i < 30; i++) {
        const res = await AuthDAL.loginWithCredentials(
          'non_existent_user_' + i,
          'wrong_password',
          testIp,
          'attack-simulation'
        );
        expect(res.status).toBe('INVALID_CREDENTIALS');
      }

      // The 31st attempt from this IP must be blocked by the IP rate limiter
      const throttledRes = await AuthDAL.loginWithCredentials(
        'admin',
        'any_password',
        testIp,
        'attack-simulation'
      );

      expect(throttledRes.status).toBe('LOCKED');
      expect(throttledRes.message).toContain('Too many failed login attempts from this network');

      // Reset the test IP
      await RateLimiter.resetLoginIp(testIp);

      const resetLimit = await RateLimiter.checkLoginIpLimit(testIp);
      expect(resetLimit.allowed).toBe(true);
    });

    it('prevents one user failed attempts on a shared campus NAT IP from blocking other legitimate users', async () => {
      const sharedCampusNatIp = '198.51.100.99';

      // Reset test IP and test accounts
      await RateLimiter.resetLoginIp(sharedCampusNatIp);

      // Create two campus users: Alice and Bob
      const password = 'Password@123';
      const passwordHash = await (await import('../../src/server/auth/credentials')).CredentialService.hashPassword(password);

      const alice = await prisma.user.create({
        data: {
          username: `campus_alice_${randomUUID().substring(0, 6)}`,
          fullName: 'Campus Alice',
          passwordHash,
          role: Role.PARTICIPANT,
          isActive: true,
        },
      });

      const bob = await prisma.user.create({
        data: {
          username: `campus_bob_${randomUUID().substring(0, 6)}`,
          fullName: 'Campus Bob',
          passwordHash,
          role: Role.PARTICIPANT,
          isActive: true,
        },
      });

      // Reset counters for both users on this IP
      await RateLimiter.resetLoginUserIp(sharedCampusNatIp, alice.username);
      await RateLimiter.resetLoginUserIp(sharedCampusNatIp, bob.username);

      // Attacker makes 10 failed attempts specifically targeting Alice from shared campus IP
      for (let i = 0; i < 10; i++) {
        const failRes = await AuthDAL.loginWithCredentials(
          alice.username,
          'wrong_password',
          sharedCampusNatIp,
          'campus-attacker'
        );
        expect(['INVALID_CREDENTIALS', 'LOCKED']).toContain(failRes.status);
      }

      // Alice is now rate-limited for (campus IP, alice)
      const aliceAttempt = await AuthDAL.loginWithCredentials(
        alice.username,
        password,
        sharedCampusNatIp,
        'campus-alice'
      );
      expect(aliceAttempt.status).toBe('LOCKED');

      // Legitimate user Bob on the SAME campus NAT IP must NOT be blocked and should log in successfully!
      const bobAttempt = await AuthDAL.loginWithCredentials(
        bob.username,
        password,
        sharedCampusNatIp,
        'campus-bob'
      );
      expect(bobAttempt.status).toBe('AUTHENTICATED');
      expect(bobAttempt.userId).toBe(bob.id);

      // Cleanup
      await RateLimiter.resetLoginIp(sharedCampusNatIp);
      await RateLimiter.resetLoginUserIp(sharedCampusNatIp, alice.username);
      await RateLimiter.resetLoginUserIp(sharedCampusNatIp, bob.username);
    });

    it('authoritatively extracts client IP behind production reverse proxies and normalizes IPv6', () => {
      const proxy = { trustedProxyType: 'auto', trustedProxySecret: 'test-ingress-secret' } as const;
      // Multi-hop x-forwarded-for chain: first IP is original client
      const headersForwarded = new Headers({
        'x-origin-verify': proxy.trustedProxySecret,
        'x-forwarded-for': '203.0.113.195, 70.41.3.18, 150.172.238.178',
      });
      expect(extractClientIp(headersForwarded, proxy)).toBe('203.0.113.195');

      // x-real-ip header
      const headersRealIp = new Headers({
        'x-origin-verify': proxy.trustedProxySecret,
        'x-real-ip': '198.51.100.77',
      });
      expect(extractClientIp(headersRealIp, proxy)).toBe('198.51.100.77');

      // Cloudflare cf-connecting-ip header
      const headersCf = new Headers({
        'x-origin-verify': proxy.trustedProxySecret,
        'cf-connecting-ip': '192.0.2.44',
      });
      expect(extractClientIp(headersCf, proxy)).toBe('192.0.2.44');

      // IPv4-mapped IPv6 address normalization
      const headersIpv6 = new Headers({
        'x-origin-verify': proxy.trustedProxySecret,
        'x-forwarded-for': '::ffff:198.51.100.5',
      });
      expect(extractClientIp(headersIpv6, proxy)).toBe('198.51.100.5');

      // Direct local connection fallback
      const headersEmpty = new Headers({});
      expect(extractClientIp(headersEmpty, proxy)).toBe('127.0.0.1');
    });
  });

  // =========================================================================
  // 4. Multi-Round Qualification Re-Advancement Ghost Submission Cleanup
  // =========================================================================
  describe('4. Multi-Round Qualification Re-Advancement Ghost Submission Cleanup', () => {
    it('cleans up destination round placeholders for teams eliminated during re-advancement', async () => {
      // Create Event, Room, Round 1 (Source), Round 2 (Destination)
      const event = await prisma.event.create({
        data: {
          name: 'Qual Event ' + randomUUID(),
          startDateUtc: new Date(Date.now() - 86400000),
          endDateUtc: new Date(Date.now() + 86400000),
        },
      });

      const room = await prisma.eventRoom.create({
        data: { eventId: event.id, name: 'Qual Room ' + randomUUID(), isActive: false },
      });

      const round1 = await prisma.round.create({
        data: {
          roomId: room.id,
          roundNumber: 1,
          title: 'Preliminary Round',
          status: RoundStatus.FINALIZED,
          deadlineUtc: new Date(Date.now() - 7200000),
          scheduledReleaseUtc: new Date(Date.now() - 14400000),
          maxFileSizeBytes: BigInt(10 * 1024 * 1024),
          requiredJudgeCount: 1,
        },
      });

      const round2 = await prisma.round.create({
        data: {
          roomId: room.id,
          roundNumber: 2,
          title: 'Final Round',
          status: RoundStatus.DRAFT,
          deadlineUtc: new Date(Date.now() + 86400000),
          scheduledReleaseUtc: new Date(Date.now() + 43200000),
          maxFileSizeBytes: BigInt(10 * 1024 * 1024),
          requiredJudgeCount: 1,
        },
      });

      // Create 3 Teams
      const teams = await Promise.all([
        prisma.team.create({ data: { roomId: room.id, teamCode: 'TEAM-01', teamName: 'Alpha' } }),
        prisma.team.create({ data: { roomId: room.id, teamCode: 'TEAM-02', teamName: 'Beta' } }),
        prisma.team.create({ data: { roomId: room.id, teamCode: 'TEAM-03', teamName: 'Gamma' } }),
      ]);

      // Create dummy published results snapshot ranking Team 01 (1st), Team 02 (2nd), Team 03 (3rd)
      const snapshot: any = {
        roundId: round1.id,
        roundTitle: round1.title,
        requiredJudgeCount: 1,
        rankings: [
          { teamId: teams[0].id, teamCode: 'TEAM-01', teamName: 'Alpha', rank: 1, finalScore: 95, evaluationsCount: 1, hasRequiredEvaluations: true, judgeScores: [{ judgeId: 'j1', score: 95 }] },
          { teamId: teams[1].id, teamCode: 'TEAM-02', teamName: 'Beta', rank: 2, finalScore: 85, evaluationsCount: 1, hasRequiredEvaluations: true, judgeScores: [{ judgeId: 'j1', score: 85 }] },
          { teamId: teams[2].id, teamCode: 'TEAM-03', teamName: 'Gamma', rank: 3, finalScore: 75, evaluationsCount: 1, hasRequiredEvaluations: true, judgeScores: [{ judgeId: 'j1', score: 75 }] },
        ],
      };

      const verifierUser = await prisma.user.create({
        data: {
          username: `verifier_${randomUUID().substring(0, 8)}`,
          fullName: 'Verifier User',
          passwordHash: 'dummy',
          role: Role.ADMIN,
          isActive: true,
        },
      });

      await prisma.resultPublication.create({
        data: {
          roundId: round1.id,
          revisionNumber: 1,
          status: 'PUBLISHED',
          resultsSnapshot: snapshot,
          publishedByUserId: adminUser.id,
          verifiedByUserId: verifierUser.id,
          verifiedAtUtc: new Date(),
          publishedAtUtc: new Date(),
        },
      });

      // Policy 1: Top 3 advance
      await prisma.roundQualificationPolicy.create({
        data: {
          roundId: round1.id,
          policyType: AdvancementPolicyType.TOP_N,
          topN: 3,
          cutoffTiePolicy: CutoffTiePolicy.TIE_BREAKER_STRICT,
          destinationRoundId: round2.id,
        },
      });

      // Spy on validatePublicationFreshness to isolate qualification destination cleanup logic
      const freshnessSpy = vi
        .spyOn(PublicationDAL, 'validatePublicationFreshness')
        .mockResolvedValue(undefined as any);

      try {
        // Approve initial advancement
        const initialAdvancement = await QualificationEngine.approveAdvancement(adminCtx, round1.id);
        expect(initialAdvancement.qualifiedCount).toBe(3);

        // Verify all 3 teams have a TeamSubmission in round2
        let round2Subs = await prisma.teamSubmission.findMany({ where: { roundId: round2.id } });
        expect(round2Subs.length).toBe(3);

        // Policy 2: Admin revises policy to Top 2 advance
        await prisma.roundQualificationPolicy.update({
          where: { roundId: round1.id },
          data: { topN: 2 },
        });

        // Re-approve advancement
        const revisedAdvancement = await QualificationEngine.approveAdvancement(adminCtx, round1.id);
        expect(revisedAdvancement.qualifiedCount).toBe(2);
        expect(revisedAdvancement.eliminatedCount).toBe(1);

        // Verify that Team-03 was cleanly removed from round 2 (leaving exactly 2 teams)
        round2Subs = await prisma.teamSubmission.findMany({ where: { roundId: round2.id } });
        expect(round2Subs.length).toBe(2);
        const remainingTeamIds = round2Subs.map((s) => s.teamId);
        expect(remainingTeamIds).toContain(teams[0].id);
        expect(remainingTeamIds).toContain(teams[1].id);
        expect(remainingTeamIds).not.toContain(teams[2].id);
      } finally {
        freshnessSpy.mockRestore();
      }
    });
  });

  // =========================================================================
  // 5. Post-Commit Quarantine Cleanup Resilience
  // =========================================================================
  describe('5. Post-Commit Quarantine Cleanup Resilience', () => {
    it('gracefully handles quarantine deletion failure without failing committed upload promotions', async () => {
      // Mock Storage Driver
      const mockDriver: any = {
        headObject: async () => ({
          contentLength: BigInt(1024),
          eTag: 'etag123',
          sha256: 'a'.repeat(64),
          versionId: 's3-ver-1',
          lastModified: new Date(),
        }),
        getRangedBytes: async () => Buffer.from('%PDF-1.4\n'),
        copyObject: async () => ({ destVersionId: 's3-dest-ver-1' }),
        // Simulate S3 transient error on deleteObject
        deleteObject: async () => {
          throw new Error('S3 500 Internal Error: Transient S3 connection reset');
        },
      };

      const stateMachine = new UploadStateMachine(mockDriver, prisma);

      // Create Event, Room, Round, Team, TeamSubmission, and UploadAttempt in VERIFYING state
      const event = await prisma.event.create({
        data: {
          name: 'Resilience Event ' + randomUUID(),
          startDateUtc: new Date(Date.now() - 86400000),
          endDateUtc: new Date(Date.now() + 86400000),
        },
      });

      const room = await prisma.eventRoom.create({
        data: {
          eventId: event.id,
          name: 'Resilience Room ' + randomUUID(),
          isActive: false,
        },
      });

      const round = await prisma.round.create({
        data: {
          roomId: room.id,
          roundNumber: 99,
          title: 'Resilience Round',
          status: RoundStatus.RELEASED,
          deadlineUtc: new Date(Date.now() + 3600000),
          scheduledReleaseUtc: new Date(Date.now() - 3600000),
          maxFileSizeBytes: BigInt(10 * 1024 * 1024),
          allowedMimeTypes: ['application/pdf'],
        },
      });

      const team = await prisma.team.create({
        data: {
          roomId: round.roomId,
          teamCode: 'RESILIENT-01',
          teamName: 'Resilient Team',
        },
      });

      const submission = await prisma.teamSubmission.create({
        data: {
          roomId: round.roomId,
          roundId: round.id,
          teamId: team.id,
        },
      });

      const attemptId = randomUUID();
      const attempt = await prisma.uploadAttempt.create({
        data: {
          id: attemptId,
          submissionId: submission.id,
          quarantineKey: `quarantine/${round.id}/${team.id}/${attemptId}.bin`,
          expectedMimeType: 'application/pdf',
          maxBytes: BigInt(10 * 1024 * 1024),
          status: UploadAttemptStatus.RESERVED,
          clientIp: '127.0.0.1',
          expiresAtUtc: new Date(Date.now() + 900000),
        },
      });

      // Finalize the attempt - even though deleteObject throws, finalizeAttempt must succeed!
      const result = await stateMachine.finalizeAttempt({
        attemptId: attempt.id,
        quarantineBucket: 'test-quarantine',
        acceptedBucket: 'test-accepted',
        fileName: 'resilient_submission.pdf',
        mimeType: 'application/pdf',
      });

      expect(result.status).toBe(SubmissionVersionStatus.ACCEPTED);
      expect(result.isCurrentVersion).toBe(true);

      // Verify DB record was promoted to FINALIZED
      const updatedAttempt = await prisma.uploadAttempt.findUnique({
        where: { id: attempt.id },
      });
      expect(updatedAttempt?.status).toBe(UploadAttemptStatus.FINALIZED);
    });
  });
});
