import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'crypto';
import JSZip from 'jszip';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { extractClientIp, isValidIp } from '../../src/server/auth/proxy-ip';
import { RateLimiter } from '../../src/server/auth/rate-limiter';
import { AuthDAL } from '../../src/server/dal/auth';
import { UploadReservationDAL } from '../../src/server/upload/reservation';
import { UploadStateMachine } from '../../src/server/upload/state-machine';
import { UploadQueueWorker } from '../../src/server/queue/upload-worker';
import { StorageDriver, StorageObjectMetadata } from '../../src/server/upload/types';
import { Role, RoundStatus, UploadAttemptStatus, SubmissionVersionStatus } from '@prisma/client';
import { SessionContext } from '../../src/server/dal/types';
import { NextRequest } from 'next/server';
import { POST as sweepRoute } from '../../src/app/api/cases/sweep/route';

class MockMemoryStorageDriver implements StorageDriver {
  public objects = new Map<string, { body: Buffer; metadata: StorageObjectMetadata }>();
  public shouldFailDeleteOnKey: string | null = null;
  public deletedKeys: string[] = [];

  seedObject(bucket: string, key: string, body: Buffer, metadata: Partial<StorageObjectMetadata> = {}) {
    this.objects.set(`${bucket}/${key}`, {
      body,
      metadata: {
        versionId: metadata.versionId || randomUUID(),
        eTag: metadata.eTag || 'etag-test',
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

  async getObject(bucket: string, key: string): Promise<Buffer> {
    const entry = this.objects.get(`${bucket}/${key}`);
    if (!entry) throw new Error('NoSuchKey');
    return entry.body;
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
    if (this.shouldFailDeleteOnKey && key.includes(this.shouldFailDeleteOnKey)) {
      throw new Error('S3 500: Internal Storage Failure during delete');
    }
    const fullKey = `${bucket}/${key}`;
    if (!this.objects.has(fullKey)) {
      const err: any = new Error('NoSuchKey');
      err.name = 'NoSuchKey';
      err.code = 'NoSuchKey';
      throw err;
    }
    this.objects.delete(fullKey);
    this.deletedKeys.push(fullKey);
  }

  async getPresignedUploadUrl(): Promise<string> {
    return 'https://s3.example.com/upload-presigned';
  }

  async getPresignedDownloadUrl(): Promise<string> {
    return 'https://s3.example.com/download-presigned';
  }
}

describe('Phase 10: Security Closure & Verification Regression Suite', () => {
  beforeEach(async () => {
    await truncateDatabase();
  });

  afterEach(async () => {
    await truncateDatabase();
  });

  // =========================================================================
  // 1. Proxy Trust Model & Origin-Access Validation
  // =========================================================================
  describe('1. Proxy Trust Model & Direct Origin Access Protection', () => {
    it('rejects spoofed headers when TRUSTED_PROXY_TYPE is direct or none', () => {
      const headers = new Headers({
        'cf-connecting-ip': '198.51.100.44',
        'x-real-ip': '198.51.100.88',
        'x-forwarded-for': '203.0.113.195',
      });

      // Direct origin topology: client-supplied headers MUST NOT be trusted
      expect(extractClientIp(headers, { trustedProxyType: 'direct' })).toBe('127.0.0.1');
      expect(extractClientIp(headers, { trustedProxyType: 'none' })).toBe('127.0.0.1');
    });

    it('enforces origin secret verification when TRUSTED_PROXY_SECRET is configured', () => {
      const headersWithoutSecret = new Headers({
        'cf-connecting-ip': '198.51.100.44',
      });
      expect(
        extractClientIp(headersWithoutSecret, { trustedProxySecret: 'cf-secret-token-123' })
      ).toBe('127.0.0.1');

      const headersWithWrongSecret = new Headers({
        'cf-connecting-ip': '198.51.100.44',
        'x-origin-verify': 'wrong-secret',
      });
      expect(
        extractClientIp(headersWithWrongSecret, { trustedProxySecret: 'cf-secret-token-123' })
      ).toBe('127.0.0.1');

      const headersWithValidSecret = new Headers({
        'cf-connecting-ip': '198.51.100.44',
        'x-origin-verify': 'cf-secret-token-123',
      });
      expect(
        extractClientIp(headersWithValidSecret, { trustedProxySecret: 'cf-secret-token-123' })
      ).toBe('198.51.100.44');
    });

    it('rejects malformed, injected, or invalid IP header values and safely defaults', () => {
      expect(isValidIp('192.168.1.1')).toBe(true);
      expect(isValidIp('2001:0db8:85a3:0000:0000:8a2e:0370:7334')).toBe(true);
      expect(isValidIp('192.168.1.1; DROP TABLE users;')).toBe(false);
      expect(isValidIp('malformed-ip-string')).toBe(false);
      expect(isValidIp('127.0.0.1\r\nX-Injected: header')).toBe(false);

      const injectedHeaders = new Headers({
        'cf-connecting-ip': '127.0.0.1; DROP TABLE users;',
        'x-real-ip': 'malicious-string',
      });
      expect(extractClientIp(injectedHeaders)).toBe('127.0.0.1');
    });

    it('strictly confines header extraction to configured reverse-proxy topology', () => {
      // In cloudflare topology, ignores x-real-ip and x-forwarded-for if cf-connecting-ip is absent
      const headersWithoutCf = new Headers({
        'x-real-ip': '198.51.100.88',
        'x-forwarded-for': '203.0.113.195',
      });
      expect(extractClientIp(headersWithoutCf, { trustedProxyType: 'cloudflare' })).toBe('127.0.0.1');

      // In nginx topology, ignores cf-connecting-ip and trusts x-real-ip
      const headersWithBoth = new Headers({
        'cf-connecting-ip': '198.51.100.44',
        'x-real-ip': '198.51.100.88',
        'x-origin-verify': 'test-ingress-secret',
      });
      expect(extractClientIp(headersWithBoth, { trustedProxyType: 'nginx', trustedProxySecret: 'test-ingress-secret' })).toBe('198.51.100.88');
    });
  });

  // =========================================================================
  // 2. Fail-Closed Rate Limiter Storage Failure Handling
  // =========================================================================
  describe('2. Fail-Closed Rate Limiter & Database Fault Behavior', () => {
    it('fails closed when database fails during rate limit check, preventing bypass', async () => {
      // Temporarily mock prisma.$queryRaw to simulate database connection loss
      const originalQueryRaw = prisma.$queryRaw;
      (prisma as any).$queryRaw = async () => {
        throw new Error('Connection pool exhausted: fatal database timeout');
      };

      try {
        const status = await RateLimiter.checkLimit('test_fault_key', 5, 60);
        // DEFENSE: Must NOT fail open to allowed: true
        expect(status.allowed).toBe(false);
        expect(status.serviceUnavailable).toBe(true);

        const failStatus = await RateLimiter.recordFailure('test_fault_key', 5, 60);
        expect(failStatus.allowed).toBe(false);
        expect(failStatus.serviceUnavailable).toBe(true);
      } finally {
        (prisma as any).$queryRaw = originalQueryRaw;
      }
    });

    it('returns SERVICE_UNAVAILABLE from AuthDAL when rate-limiting storage is degraded', async () => {
      const originalQueryRaw = prisma.$queryRaw;
      (prisma as any).$queryRaw = async () => {
        throw new Error('Connection pool exhausted: database unavailable');
      };

      try {
        const result = await AuthDAL.loginWithCredentials(
          'admin',
          'secretpassword',
          '127.0.0.1',
          'test-agent'
        );
        // DEFENSE: Controlled denial with SERVICE_UNAVAILABLE, never leaking database error
        expect(result.status).toBe('SERVICE_UNAVAILABLE');
        expect(result.message).toContain('Authentication service temporarily unavailable');
      } finally {
        (prisma as any).$queryRaw = originalQueryRaw;
      }
    });
  });

  // =========================================================================
  // 3. Atomically Serialized Upload Reservation Limits
  // =========================================================================
  describe('3. Atomically Serialized Upload Reservation Limits', () => {
    it('strictly throttles 10 simultaneous reservations for the same team so active count never exceeds 5', async () => {
      const event = await prisma.event.create({
        data: {
          name: 'Concurrent Reservation Limit Event',
          startDateUtc: new Date(),
          endDateUtc: new Date(Date.now() + 86400000),
        },
      });

      const room = await prisma.eventRoom.create({
        data: { eventId: event.id, name: 'Reservation Limit Room', isActive: false },
      });

      const round = await prisma.round.create({
        data: {
          roomId: room.id,
          roundNumber: 1,
          title: 'Concurrency Limit Round',
          status: RoundStatus.RELEASED,
          scheduledReleaseUtc: new Date(Date.now() - 3600000),
          deadlineUtc: new Date(Date.now() + 3600000),
          gracePeriodSeconds: 300,
          allowLateSubmissions: false,
          maxFileSizeBytes: BigInt(50 * 1024 * 1024),
          allowedMimeTypes: ['application/pdf'],
        },
      });

      const team = await prisma.team.create({
        data: { roomId: room.id, teamCode: 'CONC-LIMIT-01', teamName: 'Concurrency Team' },
      });

      const user = await prisma.user.create({
        data: {
          username: `user_conc_${randomUUID().substring(0, 8)}`,
          fullName: 'Concurrency User',
          passwordHash: 'dummy',
          role: Role.PARTICIPANT,
          isActive: true,
        },
      });

      await prisma.teamMember.create({
        data: { teamId: team.id, userId: user.id },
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

      // Fire 10 genuinely concurrent reservation requests simultaneously
      const reservationPromises = Array.from({ length: 10 }).map((_, i) =>
        UploadReservationDAL.reserveAttempt(ctx, {
          roundId: round.id,
          teamId: team.id,
          fileName: `solution_${i}.pdf`,
          expectedMimeType: 'application/pdf',
        }).then(
          (res) => ({ success: true, attemptId: res.attemptId }),
          (err) => ({ success: false, error: err.message })
        )
      );

      const results = await Promise.all(reservationPromises);

      const successfulReservations = results.filter((r) => r.success);
      const throttledReservations = results.filter(
        (r): r is { success: false; error: string } => !r.success
      );

      // DEFENSE: Exactly 5 reservations succeed and exactly 5 are rejected
      expect(successfulReservations.length).toBe(5);
      expect(throttledReservations.length).toBe(5);

      for (const throttled of throttledReservations) {
        expect(throttled.error).toMatch(/Too many active unfinalized upload attempts/);
      }

      // Authoritative database check: count active attempts in PostgreSQL
      const activeAttemptsCount = await prisma.uploadAttempt.count({
        where: {
          submission: { roundId: round.id, teamId: team.id },
          status: { in: [UploadAttemptStatus.RESERVED, UploadAttemptStatus.UPLOADING, UploadAttemptStatus.VERIFYING] },
          expiresAtUtc: { gt: new Date() },
        },
      });

      expect(activeAttemptsCount).toBe(5);
    });
  });

  // =========================================================================
  // 4. OOXML Package Structure & MIME Spoofing Verification
  // =========================================================================
  describe('4. OOXML Package Structure & MIME Spoofing Verification', () => {
    it('rejects arbitrary ZIP archive claiming to be OOXML DOCX when [Content_Types].xml is absent', async () => {
      const storage = new MockMemoryStorageDriver();
      const stateMachine = new UploadStateMachine(storage, prisma);

      const event = await prisma.event.create({
        data: { name: 'OOXML Test Event', startDateUtc: new Date(), endDateUtc: new Date(Date.now() + 86400000) },
      });
      const room = await prisma.eventRoom.create({
        data: { eventId: event.id, name: 'OOXML Room', isActive: false },
      });
      const round = await prisma.round.create({
        data: {
          roomId: room.id,
          roundNumber: 1,
          title: 'OOXML Round',
          status: RoundStatus.RELEASED,
          scheduledReleaseUtc: new Date(Date.now() - 3600000),
          deadlineUtc: new Date(Date.now() + 3600000),
          gracePeriodSeconds: 300,
          allowLateSubmissions: false,
          maxFileSizeBytes: BigInt(50 * 1024 * 1024),
          allowedMimeTypes: [
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          ],
        },
      });
      const team = await prisma.team.create({
        data: { roomId: room.id, teamCode: 'OOXML-01', teamName: 'OOXML Team' },
      });
      const user = await prisma.user.create({
        data: { username: `user_ooxml_${randomUUID().substring(0, 8)}`, fullName: 'OOXML User', passwordHash: 'd', role: Role.PARTICIPANT, isActive: true },
      });
      await prisma.teamMember.create({ data: { teamId: team.id, userId: user.id } });

      const ctx: SessionContext = {
        session: { id: `sess_${randomUUID()}`, userId: user.id, expiresAtUtc: new Date(Date.now() + 3600000), ipAddress: '127.0.0.1', userAgent: 'test-agent' },
        user: { id: user.id, username: user.username, role: user.role, fullName: user.fullName, isActive: user.isActive },
      };

      const docxMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      const reservation = await UploadReservationDAL.reserveAttempt(ctx, {
        roundId: round.id,
        teamId: team.id,
        fileName: 'report.docx',
        expectedMimeType: docxMime,
      });

      // Construct an arbitrary ZIP file containing 'malicious_payload.bin' instead of OOXML parts
      const fakeZip = new JSZip();
      fakeZip.file('malicious_payload.bin', Buffer.from('malicious payload bytes'));
      const arbitraryZipBuffer = await fakeZip.generateAsync({ type: 'nodebuffer' });

      storage.seedObject(
        'commercium-quarantine',
        reservation.quarantineKey,
        arbitraryZipBuffer,
        { sha256: 'fake-docx-sha' }
      );

      const result = await stateMachine.finalizeAttempt({
        attemptId: reservation.attemptId,
        quarantineBucket: 'commercium-quarantine',
        acceptedBucket: 'commercium-accepted',
        fileName: 'report.docx',
        mimeType: docxMime,
      });

      // DEFENSE: Must reject with OOXML_PACKAGE_INVALID
      expect(result.status).toBe('REJECTED');
      expect(result.rejectionReason).toBe('OOXML_PACKAGE_INVALID');
    });

    it('accepts synthetic valid OOXML package containing [Content_Types].xml', async () => {
      const storage = new MockMemoryStorageDriver();
      const stateMachine = new UploadStateMachine(storage, prisma);

      const event = await prisma.event.create({
        data: { name: 'Valid OOXML Event', startDateUtc: new Date(), endDateUtc: new Date(Date.now() + 86400000) },
      });
      const room = await prisma.eventRoom.create({
        data: { eventId: event.id, name: 'Valid OOXML Room', isActive: false },
      });
      const round = await prisma.round.create({
        data: {
          roomId: room.id,
          roundNumber: 1,
          title: 'Valid OOXML Round',
          status: RoundStatus.RELEASED,
          scheduledReleaseUtc: new Date(Date.now() - 3600000),
          deadlineUtc: new Date(Date.now() + 3600000),
          gracePeriodSeconds: 300,
          allowLateSubmissions: false,
          maxFileSizeBytes: BigInt(50 * 1024 * 1024),
          allowedMimeTypes: [
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          ],
        },
      });
      const team = await prisma.team.create({
        data: { roomId: room.id, teamCode: 'VALID-OOXML-01', teamName: 'Valid OOXML Team' },
      });
      const user = await prisma.user.create({
        data: { username: `user_val_ooxml_${randomUUID().substring(0, 8)}`, fullName: 'Valid User', passwordHash: 'd', role: Role.PARTICIPANT, isActive: true },
      });
      await prisma.teamMember.create({ data: { teamId: team.id, userId: user.id } });

      const ctx: SessionContext = {
        session: { id: `sess_${randomUUID()}`, userId: user.id, expiresAtUtc: new Date(Date.now() + 3600000), ipAddress: '127.0.0.1', userAgent: 'test-agent' },
        user: { id: user.id, username: user.username, role: user.role, fullName: user.fullName, isActive: user.isActive },
      };

      const docxMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      const reservation = await UploadReservationDAL.reserveAttempt(ctx, {
        roundId: round.id,
        teamId: team.id,
        fileName: 'solution.docx',
        expectedMimeType: docxMime,
      });

      // Construct an authentic OOXML DOCX package with required parts and content types
      const zip = new JSZip();
      zip.file(
        '[Content_Types].xml',
        '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
      );
      zip.file(
        '_rels/.rels',
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
      );
      zip.file(
        'word/document.xml',
        '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Commercium DOCX Valid</w:t></w:r></w:p></w:body></w:document>'
      );
      const validOoxmlBuffer = await zip.generateAsync({ type: 'nodebuffer' });

      storage.seedObject(
        'commercium-quarantine',
        reservation.quarantineKey,
        validOoxmlBuffer,
        { sha256: 'valid-docx-sha' }
      );

      const result = await stateMachine.finalizeAttempt({
        attemptId: reservation.attemptId,
        quarantineBucket: 'commercium-quarantine',
        acceptedBucket: 'commercium-accepted',
        fileName: 'solution.docx',
        mimeType: docxMime,
      });

      // DEFENSE: Synthetic valid OOXML is accepted
      expect(result.status).toBe('ACCEPTED');
      expect(result.versionNumber).toBe(1);
    });
  });

  // =========================================================================
  // 5. Quarantine Cleanup Lifecycle & Safety Invariants
  // =========================================================================
  describe('5. Quarantine Cleanup Lifecycle & Sweeper Invariants', () => {
    it('purges orphaned quarantine objects for terminal attempts older than threshold, preserving non-terminal and accepted', async () => {
      const storage = new MockMemoryStorageDriver();
      const worker = new UploadQueueWorker(storage as any, prisma);

      const event = await prisma.event.create({
        data: { name: 'Cleanup Event', startDateUtc: new Date(), endDateUtc: new Date(Date.now() + 86400000) },
      });
      const room = await prisma.eventRoom.create({
        data: { eventId: event.id, name: 'Cleanup Room', isActive: false },
      });
      const round = await prisma.round.create({
        data: {
          roomId: room.id,
          roundNumber: 1,
          title: 'Cleanup Round',
          status: RoundStatus.RELEASED,
          scheduledReleaseUtc: new Date(Date.now() - 3600000),
          deadlineUtc: new Date(Date.now() + 3600000),
          gracePeriodSeconds: 300,
          allowLateSubmissions: false,
          maxFileSizeBytes: BigInt(50 * 1024 * 1024),
          allowedMimeTypes: ['application/pdf'],
        },
      });
      const team = await prisma.team.create({
        data: { roomId: room.id, teamCode: 'CLEAN-01', teamName: 'Cleanup Team' },
      });
      const sub = await prisma.teamSubmission.create({
        data: { roomId: room.id, roundId: round.id, teamId: team.id },
      });

      const qBucket = 'commercium-quarantine';
      const oldDate = new Date(Date.now() - 30 * 60 * 1000); // 30 minutes ago (> 15m threshold)

      // 1. Terminal FINALIZED attempt (orphaned in quarantine)
      const finalizedAttemptId = randomUUID();
      const finalizedKey = `quarantine/${round.id}/${team.id}/${finalizedAttemptId}.bin`;
      await prisma.uploadAttempt.create({
        data: {
          id: finalizedAttemptId,
          submissionId: sub.id,
          quarantineKey: finalizedKey,
          expectedMimeType: 'application/pdf',
          maxBytes: BigInt(1024),
          clientIp: '127.0.0.1',
          status: UploadAttemptStatus.FINALIZED,
          createdAtUtc: oldDate,
          expiresAtUtc: oldDate,
        },
      });
      storage.seedObject(qBucket, finalizedKey, Buffer.from('%PDF-1.7 final'));

      // 2. Terminal REJECTED attempt
      const rejectedAttemptId = randomUUID();
      const rejectedKey = `quarantine/${round.id}/${team.id}/${rejectedAttemptId}.bin`;
      await prisma.uploadAttempt.create({
        data: {
          id: rejectedAttemptId,
          submissionId: sub.id,
          quarantineKey: rejectedKey,
          expectedMimeType: 'application/pdf',
          maxBytes: BigInt(1024),
          clientIp: '127.0.0.1',
          status: UploadAttemptStatus.REJECTED,
          createdAtUtc: oldDate,
          expiresAtUtc: oldDate,
        },
      });
      storage.seedObject(qBucket, rejectedKey, Buffer.from('%PDF-1.7 rejected'));

      // 3. Non-terminal active RESERVED attempt (MUST NOT BE PURGED)
      const reservedAttemptId = randomUUID();
      const reservedKey = `quarantine/${round.id}/${team.id}/${reservedAttemptId}.bin`;
      await prisma.uploadAttempt.create({
        data: {
          id: reservedAttemptId,
          submissionId: sub.id,
          quarantineKey: reservedKey,
          expectedMimeType: 'application/pdf',
          maxBytes: BigInt(1024),
          clientIp: '127.0.0.1',
          status: UploadAttemptStatus.RESERVED,
          createdAtUtc: new Date(),
          expiresAtUtc: new Date(Date.now() + 900000),
        },
      });
      storage.seedObject(qBucket, reservedKey, Buffer.from('%PDF-1.7 reserved active'));

      // 4. Accepted object in accepted bucket (MUST NEVER BE PURGED)
      const acceptedKey = `accepted/${round.id}/${team.id}/v1.pdf`;
      storage.seedObject('commercium-accepted', acceptedKey, Buffer.from('%PDF-1.7 accepted'));

      // Execute sweeper
      const metrics = await worker.sweepOrphanedQuarantineObjects(qBucket, 15, 50);

      expect(metrics.sweptCount).toBe(2);
      expect(metrics.failedCount).toBe(0);

      // Verify that finalized and rejected quarantine objects were purged
      expect(await storage.headObject(qBucket, finalizedKey)).toBeNull();
      expect(await storage.headObject(qBucket, rejectedKey)).toBeNull();

      // INVARIANT: Active non-terminal upload is untouched
      expect(await storage.headObject(qBucket, reservedKey)).not.toBeNull();

      // INVARIANT: Accepted object is untouched
      expect(await storage.headObject('commercium-accepted', acceptedKey)).not.toBeNull();
    });

    it('gracefully handles transient storage failures, records metrics, and succeeds idempotently', async () => {
      const storage = new MockMemoryStorageDriver();
      const worker = new UploadQueueWorker(storage as any, prisma);

      const event = await prisma.event.create({
        data: { name: 'Retry Event', startDateUtc: new Date(), endDateUtc: new Date(Date.now() + 86400000) },
      });
      const room = await prisma.eventRoom.create({
        data: { eventId: event.id, name: 'Retry Room', isActive: false },
      });
      const round = await prisma.round.create({
        data: {
          roomId: room.id,
          roundNumber: 1,
          title: 'Retry Round',
          status: RoundStatus.RELEASED,
          scheduledReleaseUtc: new Date(Date.now() - 3600000),
          deadlineUtc: new Date(Date.now() + 3600000),
          gracePeriodSeconds: 300,
          allowLateSubmissions: false,
          maxFileSizeBytes: BigInt(50 * 1024 * 1024),
          allowedMimeTypes: ['application/pdf'],
        },
      });
      const team = await prisma.team.create({
        data: { roomId: room.id, teamCode: 'RETRY-01', teamName: 'Retry Team' },
      });
      const sub = await prisma.teamSubmission.create({
        data: { roomId: room.id, roundId: round.id, teamId: team.id },
      });

      const qBucket = 'commercium-quarantine';
      const oldDate = new Date(Date.now() - 30 * 60 * 1000);

      const attemptId = randomUUID();
      const qKey = `quarantine/${round.id}/${team.id}/${attemptId}.bin`;
      await prisma.uploadAttempt.create({
        data: {
          id: attemptId,
          submissionId: sub.id,
          quarantineKey: qKey,
          expectedMimeType: 'application/pdf',
          maxBytes: BigInt(1024),
          clientIp: '127.0.0.1',
          status: UploadAttemptStatus.FINALIZED,
          createdAtUtc: oldDate,
          expiresAtUtc: oldDate,
        },
      });
      storage.seedObject(qBucket, qKey, Buffer.from('%PDF-1.7 retry test'));

      // Inject transient storage failure on this key
      storage.shouldFailDeleteOnKey = attemptId;

      const firstRun = await worker.sweepOrphanedQuarantineObjects(qBucket, 15, 50);
      expect(firstRun.failedCount).toBe(1);
      expect(firstRun.sweptCount).toBe(0);
      expect(firstRun.errors.length).toBe(1);

      // Simulate recovery: clear injected failure and rerun
      storage.shouldFailDeleteOnKey = null;
      const secondRun = await worker.sweepOrphanedQuarantineObjects(qBucket, 15, 50);
      expect(secondRun.sweptCount).toBe(1);
      expect(secondRun.failedCount).toBe(0);

      // Rerun third time: already cleaned up -> tracked in alreadyCleanedCount without error
      const thirdRun = await worker.sweepOrphanedQuarantineObjects(qBucket, 15, 50);
      expect(thirdRun.alreadyCleanedCount).toBe(1);
      expect(thirdRun.failedCount).toBe(0);
    });

    it('executes quarantine cleanup through authorized sweep route', async () => {
      process.env.CRON_SECRET = 'test_cron_secret_closure';
      const req = new NextRequest('http://localhost:3000/api/cases/sweep', {
        method: 'POST',
        headers: {
          'x-cron-secret': 'test_cron_secret_closure',
        },
      });

      const res = await sweepRoute(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.data.quarantineSweep).toBeDefined();
      expect(json.data.quarantineSweep.sweptCount).toBeGreaterThanOrEqual(0);
      expect(json.data.expiredAttempts).toBeDefined();
    });
  });
});
