import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'crypto';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { UploadReservationDAL } from '../../src/server/upload/reservation';
import { UploadStateMachine } from '../../src/server/upload/state-machine';
import { StorageDriver, StorageObjectMetadata } from '../../src/server/upload/types';
import { AuthDAL } from '../../src/server/dal/auth';
import { RateLimiter } from '../../src/server/auth/rate-limiter';
import { extractClientIp } from '../../src/server/auth/proxy-ip';
import { Role, RoundStatus, UploadAttemptStatus, SubmissionVersionStatus } from '@prisma/client';
import { SessionContext } from '../../src/server/dal/types';
import { NextRequest } from 'next/server';
import { POST as sweepRoute } from '../../src/app/api/cases/sweep/route';

// In-memory test storage driver simulating MinIO/S3
class MockSecurityStorageDriver implements StorageDriver {
  private objects = new Map<string, { body: Buffer; metadata: StorageObjectMetadata }>();

  seedObject(bucket: string, key: string, body: Buffer, metadata: Partial<StorageObjectMetadata> = {}) {
    this.objects.set(`${bucket}/${key}`, {
      body,
      metadata: {
        versionId: metadata.versionId || randomUUID(),
        eTag: metadata.eTag || 'etag-1234',
        contentLength: BigInt(body.length),
        lastModified: metadata.lastModified || new Date(),
        sha256: metadata.sha256 || 'fake-sha256',
      },
    });
  }

  async headObject(bucket: string, key: string): Promise<StorageObjectMetadata | null> {
    const entry = this.objects.get(`${bucket}/${key}`);
    return entry ? entry.metadata : null;
  }

  async getRangedBytes(bucket: string, key: string, versionId: string, start: number, end: number): Promise<Buffer> {
    const entry = this.objects.get(`${bucket}/${key}`);
    if (!entry) throw new Error('NoSuchKey');
    return entry.body.subarray(start, end + 1);
  }

  async copyObject(params: {
    sourceBucket: string;
    sourceKey: string;
    destBucket: string;
    destKey: string;
  }): Promise<{ destVersionId: string }> {
    const entry = this.objects.get(`${params.sourceBucket}/${params.sourceKey}`);
    if (!entry) throw new Error('Source key not found');
    const destVersionId = randomUUID();
    this.objects.set(`${params.destBucket}/${params.destKey}`, {
      body: entry.body,
      metadata: {
        ...entry.metadata,
        versionId: destVersionId,
      },
    });
    return { destVersionId };
  }

  async deleteObject(bucket: string, key: string): Promise<void> {
    this.objects.delete(`${bucket}/${key}`);
  }

  async getPresignedUploadUrl(): Promise<string> {
    return 'https://s3.example.com/upload-presigned';
  }

  async getPresignedDownloadUrl(): Promise<string> {
    return 'https://s3.example.com/download-presigned';
  }
}

describe('Phase 9: Adversarial Security Vulnerability Reproduction & Regression Suite', () => {
  beforeEach(async () => {
    await truncateDatabase();
  });

  afterEach(async () => {
    await truncateDatabase();
  });

  // =========================================================================
  // Scenario 1: File Upload Magic Bytes & MIME Type Spoofing
  // =========================================================================
  describe('Vulnerability 1: File Upload Magic Bytes & MIME Type Spoofing Defense', () => {
    it('rejects upload finalization when file magic bytes mismatch claimed MIME type (ZIP uploaded as PDF)', async () => {
      const storage = new MockSecurityStorageDriver();
      const stateMachine = new UploadStateMachine(storage, prisma);

      // Create an event, room, round (strictly allowing application/pdf only), team, and user
      const event = await prisma.event.create({
        data: {
          name: 'Security Test Event',
          startDateUtc: new Date(),
          endDateUtc: new Date(Date.now() + 86400000),
        },
      });

      const room = await prisma.eventRoom.create({
        data: { eventId: event.id, name: 'Security Room', isActive: false },
      });

      const round = await prisma.round.create({
        data: {
          roomId: room.id,
          roundNumber: 1,
          title: 'PDF-Only Round',
          status: RoundStatus.RELEASED,
          scheduledReleaseUtc: new Date(Date.now() - 3600000),
          deadlineUtc: new Date(Date.now() + 3600000),
          maxFileSizeBytes: 10485760n, // 10MB
          allowedMimeTypes: ['application/pdf'],
        },
      });

      const team = await prisma.team.create({
        data: { roomId: room.id, teamCode: 'SEC-TEAM-01', teamName: 'Security Team' },
      });

      const user = await prisma.user.create({
        data: {
          username: `participant_${randomUUID().substring(0, 8)}`,
          fullName: 'Security Participant',
          passwordHash: 'dummy',
          role: Role.PARTICIPANT,
          isActive: true,
        },
      });

      await prisma.teamMember.create({
        data: { teamId: team.id, userId: user.id, roleInTeam: 'LEAD' },
      });

      const ctx: SessionContext = {
        session: {
          id: `sess_${randomUUID()}`,
          userId: user.id,
          expiresAtUtc: new Date(Date.now() + 3600000),
          ipAddress: '127.0.0.1',
          userAgent: 'test-agent',
        },
        user: {
          id: user.id,
          username: user.username,
          role: user.role,
          fullName: user.fullName,
          isActive: user.isActive,
        },
      };

      // Participant reserves an upload attempt expecting application/pdf
      const reservation = await UploadReservationDAL.reserveAttempt(ctx, {
        roundId: round.id,
        teamId: team.id,
        fileName: 'solution.pdf',
        expectedMimeType: 'application/pdf',
      });

      // Attacker actually uploads a ZIP file (PK\x03\x04) instead of a PDF (%PDF-)
      const zipBytes = Buffer.from([
        0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, // PK\x03\x04
        0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      ]);
      const zipSha256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

      storage.seedObject(
        'commercium-quarantine',
        reservation.quarantineKey,
        zipBytes,
        {
          versionId: 'quarantine-v1',
          sha256: zipSha256,
          contentLength: BigInt(zipBytes.length),
        }
      );

      // Attempt to finalize claiming it is application/pdf (or attempting to pass application/zip)
      const finalizeResult = await stateMachine.finalizeAttempt({
        attemptId: reservation.attemptId,
        quarantineBucket: 'commercium-quarantine',
        acceptedBucket: 'commercium-accepted',
        fileName: 'solution.pdf',
        mimeType: 'application/pdf',
      });

      // Defense: MUST be rejected due to magic bytes mismatch with claimed MIME type
      expect(finalizeResult.status).toBe('REJECTED');
      expect(finalizeResult.rejectionReason).toMatch(/MAGIC_BYTES_MIME_MISMATCH|CORRUPTED_OR_DISALLOWED_MAGIC_BYTES/);
    });

    it('rejects upload finalization when claimed MIME type is disallowed by the round', async () => {
      const storage = new MockSecurityStorageDriver();
      const stateMachine = new UploadStateMachine(storage, prisma);

      const event = await prisma.event.create({
        data: {
          name: 'Security Test Event 2',
          startDateUtc: new Date(),
          endDateUtc: new Date(Date.now() + 86400000),
        },
      });

      const room = await prisma.eventRoom.create({
        data: { eventId: event.id, name: 'Security Room 2', isActive: false },
      });

      const round = await prisma.round.create({
        data: {
          roomId: room.id,
          roundNumber: 1,
          title: 'PDF-Only Round 2',
          status: RoundStatus.RELEASED,
          scheduledReleaseUtc: new Date(Date.now() - 3600000),
          deadlineUtc: new Date(Date.now() + 3600000),
          maxFileSizeBytes: 10485760n,
          allowedMimeTypes: ['application/pdf'],
        },
      });

      const team = await prisma.team.create({
        data: { roomId: room.id, teamCode: 'SEC-TEAM-02', teamName: 'Security Team 2' },
      });

      const user = await prisma.user.create({
        data: {
          username: `participant_${randomUUID().substring(0, 8)}`,
          fullName: 'Security Participant 2',
          passwordHash: 'dummy',
          role: Role.PARTICIPANT,
          isActive: true,
        },
      });

      await prisma.teamMember.create({
        data: { teamId: team.id, userId: user.id, roleInTeam: 'LEAD' },
      });

      const ctx: SessionContext = {
        session: {
          id: `sess_${randomUUID()}`,
          userId: user.id,
          expiresAtUtc: new Date(Date.now() + 3600000),
          ipAddress: '127.0.0.1',
          userAgent: 'test-agent',
        },
        user: {
          id: user.id,
          username: user.username,
          role: user.role,
          fullName: user.fullName,
          isActive: user.isActive,
        },
      };

      const reservation = await UploadReservationDAL.reserveAttempt(ctx, {
        roundId: round.id,
        teamId: team.id,
        fileName: 'archive.zip',
        expectedMimeType: 'application/pdf',
      });

      const zipBytes = Buffer.from([
        0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00,
        0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      ]);
      const zipSha256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

      storage.seedObject(
        'commercium-quarantine',
        reservation.quarantineKey,
        zipBytes,
        {
          versionId: 'quarantine-v2',
          sha256: zipSha256,
          contentLength: BigInt(zipBytes.length),
        }
      );

      // Attempt to finalize claiming application/zip on a round that only permits application/pdf
      const finalizeResult = await stateMachine.finalizeAttempt({
        attemptId: reservation.attemptId,
        quarantineBucket: 'commercium-quarantine',
        acceptedBucket: 'commercium-accepted',
        fileName: 'archive.zip',
        mimeType: 'application/zip',
      });

      expect(finalizeResult.status).toBe('REJECTED');
      expect(finalizeResult.rejectionReason).toMatch(/MIME_TYPE_DISALLOWED|MIME_TYPE_MISMATCH/);
    });
  });

  // =========================================================================
  // Scenario 2: Unauthenticated Sweep Route Hardcoded Secret Fallback
  // =========================================================================
  describe('Vulnerability 2: Sweep Route Fails Closed Without Hardcoded Fallback Secret', () => {
    it('blocks unauthenticated sweep invocation when CRON_SECRET is not configured', async () => {
      const origSecret = process.env.CRON_SECRET;
      delete process.env.CRON_SECRET;

      try {
        // Attempting to invoke using the legacy hardcoded default secret
        const req = new NextRequest('http://localhost:3000/api/cases/sweep?secret=commercium_cron_default', {
          method: 'POST',
        });

        const res = await sweepRoute(req);
        // Defense: MUST fail closed with 401 Unauthorized
        expect(res.status).toBe(401);
      } finally {
        if (origSecret !== undefined) {
          process.env.CRON_SECRET = origSecret;
        }
      }
    });
  });

  // =========================================================================
  // Scenario 3: Rate Limiter Length Overflow Bypass
  // =========================================================================
  describe('Vulnerability 3: Rate Limiter Handles Long Usernames Without Database Error Bypass', () => {
    it('correctly throttles login attempts with oversized usernames instead of silently failing open', async () => {
      const testIp = '198.51.100.222';
      await RateLimiter.resetLoginIp(testIp);

      const oversizedUsername = 'attacker_' + 'a'.repeat(240) + '@example.com';
      await RateLimiter.resetLoginUserIp(testIp, oversizedUsername);

      // Record failures up to threshold
      for (let i = 0; i < 10; i++) {
        await RateLimiter.recordLoginFailure(testIp, oversizedUsername);
      }

      // Check user-IP limit
      const limitStatus = await RateLimiter.checkLoginUserIpLimit(testIp, oversizedUsername);
      // Defense: MUST be rate-limited (allowed: false), not bypass rate limiting
      expect(limitStatus.allowed).toBe(false);

      await RateLimiter.resetLoginIp(testIp);
      await RateLimiter.resetLoginUserIp(testIp, oversizedUsername);
    });
  });

  // =========================================================================
  // Scenario 4: Proxy IP Precedence Spoofing
  // =========================================================================
  describe('Vulnerability 4: Authoritative Edge Proxy IP Extraction Precedence', () => {
    it('prioritizes cf-connecting-ip over untrusted x-forwarded-for header', () => {
      const headers = new Headers({
        'x-forwarded-for': '203.0.113.195, 70.41.3.18',
        'x-origin-verify': 'test-ingress-secret',
        'cf-connecting-ip': '198.51.100.44',
      });

      expect(extractClientIp(headers, { trustedProxySecret: '' })).toBe('127.0.0.1');
      expect(extractClientIp(headers, { trustedProxyType: 'auto', trustedProxySecret: 'test-ingress-secret' })).toBe('198.51.100.44');
    });

    it('prioritizes x-real-ip over untrusted x-forwarded-for header when cf-connecting-ip is absent', () => {
      const headers = new Headers({
        'x-forwarded-for': '203.0.113.195, 70.41.3.18',
        'x-origin-verify': 'test-ingress-secret',
        'x-real-ip': '198.51.100.88',
      });

      // Defense: MUST return the reverse-proxy x-real-ip
      expect(extractClientIp(headers, { trustedProxyType: 'auto', trustedProxySecret: 'test-ingress-secret' })).toBe('198.51.100.88');
    });
  });

  // =========================================================================
  // Scenario 5: Unbounded Upload Reservation Flooding (DoS)
  // =========================================================================
  describe('Vulnerability 5: Upload Reservation Concurrent Active Attempt Bounding', () => {
    it('throttles excessive active pending upload reservations per team in a round', async () => {
      const event = await prisma.event.create({
        data: {
          name: 'Reservation Flood Event',
          startDateUtc: new Date(),
          endDateUtc: new Date(Date.now() + 86400000),
        },
      });

      const room = await prisma.eventRoom.create({
        data: { eventId: event.id, name: 'Reservation Flood Room', isActive: false },
      });

      const round = await prisma.round.create({
        data: {
          roomId: room.id,
          roundNumber: 1,
          title: 'Flood Round',
          status: RoundStatus.RELEASED,
          scheduledReleaseUtc: new Date(Date.now() - 3600000),
          deadlineUtc: new Date(Date.now() + 3600000),
          maxFileSizeBytes: 10485760n,
          allowedMimeTypes: ['application/pdf'],
        },
      });

      const team = await prisma.team.create({
        data: { roomId: room.id, teamCode: 'FLOOD-TEAM-01', teamName: 'Flood Team' },
      });

      const user = await prisma.user.create({
        data: {
          username: `participant_${randomUUID().substring(0, 8)}`,
          fullName: 'Flood Participant',
          passwordHash: 'dummy',
          role: Role.PARTICIPANT,
          isActive: true,
        },
      });

      await prisma.teamMember.create({
        data: { teamId: team.id, userId: user.id, roleInTeam: 'LEAD' },
      });

      const ctx: SessionContext = {
        session: {
          id: `sess_${randomUUID()}`,
          userId: user.id,
          expiresAtUtc: new Date(Date.now() + 3600000),
          ipAddress: '127.0.0.1',
          userAgent: 'test-agent',
        },
        user: {
          id: user.id,
          username: user.username,
          role: user.role,
          fullName: user.fullName,
          isActive: user.isActive,
        },
      };

      // Create 5 reservations (permitted maximum concurrent active attempts)
      for (let i = 0; i < 5; i++) {
        await UploadReservationDAL.reserveAttempt(ctx, {
          roundId: round.id,
          teamId: team.id,
          fileName: `attempt_${i}.pdf`,
          expectedMimeType: 'application/pdf',
        });
      }

      // The 6th concurrent active reservation MUST be rejected
      await expect(
        UploadReservationDAL.reserveAttempt(ctx, {
          roundId: round.id,
          teamId: team.id,
          fileName: 'attempt_excessive.pdf',
          expectedMimeType: 'application/pdf',
        })
      ).rejects.toThrow(/Too many active unfinalized upload attempts/);
    });
  });
});
