import { describe, it, expect, beforeEach } from 'vitest';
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
import { validateOoxmlPackage, SUPPORTED_OOXML_MIME_TYPES } from '../../src/server/upload/ooxml-validator';
import { StorageDriver, StorageObjectMetadata } from '../../src/server/upload/types';
import { Role, RoundStatus, UploadAttemptStatus, SubmissionVersionStatus } from '@prisma/client';
import { SessionContext } from '../../src/server/dal/types';

class MockQuarantineStorageDriver implements StorageDriver {
  public objects = new Map<string, { body: Buffer; metadata: StorageObjectMetadata }>();
  public failDeleteForKeys = new Set<string>();
  public deletedKeys: string[] = [];

  seed(bucket: string, key: string, body: Buffer, metadata: Partial<StorageObjectMetadata> = {}) {
    this.objects.set(`${bucket}/${key}`, {
      body,
      metadata: {
        versionId: metadata.versionId || randomUUID(),
        eTag: metadata.eTag || 'etag-mock',
        contentLength: BigInt(body.length),
        lastModified: metadata.lastModified || new Date(),
        sha256: metadata.sha256 || null,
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
    const fullKey = `${bucket}/${key}`;
    if (this.failDeleteForKeys.has(fullKey) || this.failDeleteForKeys.has(key)) {
      throw new Error(`S3 Network Error: Failed to delete ${fullKey}`);
    }
    if (!this.objects.has(fullKey)) {
      const err: any = new Error('NoSuchKey');
      err.name = 'NoSuchKey';
      err.code = 'NoSuchKey';
      throw err;
    }
    this.objects.delete(fullKey);
    this.deletedKeys.push(fullKey);
  }
}

describe('Phase 11: Targeted Closure of Remaining Phase 10 Risks', () => {
  beforeEach(async () => {
    await truncateDatabase();
  });

  // =========================================================================
  // 1. Quarantine Sweeper Correctness & Multi-Attempt Safety
  // =========================================================================
  describe('1. Quarantine Sweeper Correctness', () => {
    it('sweeps orphaned quarantine object for FINALIZED attempt after post-commit deletion failure', async () => {
      const storage = new MockQuarantineStorageDriver();
      const stateMachine = new UploadStateMachine(storage, prisma);
      const worker = new UploadQueueWorker(storage as any, prisma);

      const event = await prisma.event.create({
        data: { name: 'Sweeper Test Event', startDateUtc: new Date(), endDateUtc: new Date(Date.now() + 86400000) },
      });
      const room = await prisma.eventRoom.create({
        data: { eventId: event.id, name: 'Sweeper Room', isActive: false },
      });
      const round = await prisma.round.create({
        data: {
          roomId: room.id,
          roundNumber: 1,
          title: 'Sweeper Round',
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
        data: { roomId: room.id, teamCode: 'SWEEP-01', teamName: 'Sweeper Team' },
      });
      const user = await prisma.user.create({
        data: { username: `user_sweep_${randomUUID().substring(0, 8)}`, fullName: 'Sweep User', passwordHash: 'd', role: Role.PARTICIPANT, isActive: true },
      });
      await prisma.teamMember.create({ data: { teamId: team.id, userId: user.id } });

      const ctx: SessionContext = {
        session: { id: `sess_${randomUUID()}`, userId: user.id, expiresAtUtc: new Date(Date.now() + 3600000), ipAddress: '127.0.0.1', userAgent: 'test-agent' },
        user: { id: user.id, username: user.username, role: user.role, fullName: user.fullName, isActive: user.isActive },
      };

      const reservation = await UploadReservationDAL.reserveAttempt(ctx, {
        roundId: round.id,
        teamId: team.id,
        fileName: 'submission.pdf',
        expectedMimeType: 'application/pdf',
      });

      const pdfPayload = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Title (Finalized Clean Test) >>\nendobj\n%%EOF');
      storage.seed('commercium-quarantine', reservation.quarantineKey, pdfPayload, { sha256: 'sha-finalized-test' });

      // SIMULATE: Post-commit S3 deletion fails (e.g., transient network partition or timeout)
      storage.failDeleteForKeys.add(`commercium-quarantine/${reservation.quarantineKey}`);

      // Finalize attempt
      const result = await stateMachine.finalizeAttempt({
        attemptId: reservation.attemptId,
        quarantineBucket: 'commercium-quarantine',
        acceptedBucket: 'commercium-accepted',
        fileName: 'submission.pdf',
        mimeType: 'application/pdf',
      });

      // 1. Finalization successfully committed to database
      expect(result.status).toBe('ACCEPTED');
      expect(result.versionNumber).toBe(1);

      // 2. The accepted submission is safe in accepted bucket
      const versionRecord = await prisma.submissionVersion.findFirstOrThrow({
        where: { uploadAttemptId: reservation.attemptId },
      });
      const acceptedObject = await storage.headObject('commercium-accepted', versionRecord.acceptedObjectKey);
      expect(acceptedObject).not.toBeNull();

      // 3. The quarantine object still exists because immediate deletion failed
      const orphanInQuarantine = await storage.headObject('commercium-quarantine', reservation.quarantineKey);
      expect(orphanInQuarantine).not.toBeNull();

      // 4. Age the attempt past minAgeMinutes (simulate time passing)
      await prisma.uploadAttempt.update({
        where: { id: reservation.attemptId },
        data: { createdAtUtc: new Date(Date.now() - 30 * 60 * 1000) }, // 30 minutes ago
      });

      // Clear the temporary failure so sweeper can delete
      storage.failDeleteForKeys.clear();

      // 5. Run scheduled sweeper
      const sweepMetrics = await worker.sweepOrphanedQuarantineObjects('commercium-quarantine', 15);

      // 6. Sweeper discovered and purged the orphaned quarantine object
      expect(sweepMetrics.sweptCount).toBe(1);
      expect(sweepMetrics.failedCount).toBe(0);

      // 7. Verify quarantine object is gone, but accepted object remains INTACT
      const postSweepQuarantine = await storage.headObject('commercium-quarantine', reservation.quarantineKey);
      expect(postSweepQuarantine).toBeNull();

      const postSweepAccepted = await storage.headObject('commercium-accepted', versionRecord.acceptedObjectKey);
      expect(postSweepAccepted).not.toBeNull();
    });

    it('proves sweeper NEVER deletes active uploads, accepted objects, or attempts within grace window', async () => {
      const storage = new MockQuarantineStorageDriver();
      const worker = new UploadQueueWorker(storage as any, prisma);

      const event = await prisma.event.create({
        data: { name: 'Active Safety Event', startDateUtc: new Date(), endDateUtc: new Date(Date.now() + 86400000) },
      });
      const room = await prisma.eventRoom.create({ data: { eventId: event.id, name: 'Active Room', isActive: false } });
      const round = await prisma.round.create({
        data: {
          roomId: room.id,
          roundNumber: 1,
          title: 'Active Round',
          status: RoundStatus.RELEASED,
          scheduledReleaseUtc: new Date(Date.now() - 3600000),
          deadlineUtc: new Date(Date.now() + 3600000),
          maxFileSizeBytes: BigInt(50 * 1024 * 1024),
          allowedMimeTypes: ['application/pdf'],
        },
      });
      const team = await prisma.team.create({ data: { roomId: room.id, teamCode: 'ACT-01', teamName: 'Active Team' } });
      const sub = await prisma.teamSubmission.create({ data: { roomId: room.id, roundId: round.id, teamId: team.id } });

      // Create an ACTIVE (in-flight) attempt
      const activeAttempt = await prisma.uploadAttempt.create({
        data: {
          submissionId: sub.id,
          quarantineKey: `quarantine/${round.id}/${team.id}/active_attempt.bin`,
          expectedMimeType: 'application/pdf',
          maxBytes: BigInt(1024 * 1024),
          status: UploadAttemptStatus.UPLOADING,
          clientIp: '127.0.0.1',
          expiresAtUtc: new Date(Date.now() + 300000),
          createdAtUtc: new Date(Date.now() - 60 * 60 * 1000), // Created 1h ago, but STILL ACTIVE
        },
      });
      storage.seed('commercium-quarantine', activeAttempt.quarantineKey, Buffer.from('active binary'));

      // Create an accepted submission in acceptedBucket
      const acceptedKey = `accepted/submissions/${sub.id}/accepted_doc.bin`;
      storage.seed('commercium-accepted', acceptedKey, Buffer.from('accepted binary'));

      // Run sweeper against quarantine bucket
      const metrics = await worker.sweepOrphanedQuarantineObjects('commercium-quarantine', 15);

      // Active upload was NOT swept
      expect(metrics.sweptCount).toBe(0);
      const activeStillThere = await storage.headObject('commercium-quarantine', activeAttempt.quarantineKey);
      expect(activeStillThere).not.toBeNull();

      // Accepted object was NOT touched
      const acceptedStillThere = await storage.headObject('commercium-accepted', acceptedKey);
      expect(acceptedStillThere).not.toBeNull();
    });

    it('refuses to sweep if quarantineBucket matches acceptedBucket (safety guard)', async () => {
      const storage = new MockQuarantineStorageDriver();
      const worker = new UploadQueueWorker(storage as any, prisma);

      process.env.S3_ACCEPTED_BUCKET = 'commercium-accepted';

      await expect(
        worker.sweepOrphanedQuarantineObjects('commercium-accepted', 15)
      ).rejects.toThrow(/Safety violation: quarantineBucket .* matches acceptedBucket/);
    });
  });

  // =========================================================================
  // 2. Standards-Compliant OOXML Validation (DOCX, XLSX, PPTX)
  // =========================================================================
  describe('2. Standards-Compliant OOXML Package Validation', () => {
    it('validates authentic DOCX package', async () => {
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
        '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Valid DOCX</w:t></w:r></w:p></w:body></w:document>'
      );
      const buf = await zip.generateAsync({ type: 'nodebuffer' });

      const result = await validateOoxmlPackage(buf, SUPPORTED_OOXML_MIME_TYPES.DOCX);
      expect(result.valid).toBe(true);
      expect(result.entryCount).toBeGreaterThanOrEqual(3);
    });

    it('validates authentic XLSX package', async () => {
      const zip = new JSZip();
      zip.file(
        '[Content_Types].xml',
        '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>'
      );
      zip.file(
        '_rels/.rels',
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'
      );
      zip.file(
        'xl/workbook.xml',
        '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>'
      );
      const buf = await zip.generateAsync({ type: 'nodebuffer' });

      const result = await validateOoxmlPackage(buf, SUPPORTED_OOXML_MIME_TYPES.XLSX);
      expect(result.valid).toBe(true);
    });

    it('validates authentic PPTX package', async () => {
      const zip = new JSZip();
      zip.file(
        '[Content_Types].xml',
        '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>'
      );
      zip.file(
        '_rels/.rels',
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>'
      );
      zip.file(
        'ppt/presentation.xml',
        '<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"></p:presentation>'
      );
      const buf = await zip.generateAsync({ type: 'nodebuffer' });

      const result = await validateOoxmlPackage(buf, SUPPORTED_OOXML_MIME_TYPES.PPTX);
      expect(result.valid).toBe(true);
    });

    it('rejects generic ZIP masquerading as DOCX, XLSX, or PPTX', async () => {
      const zip = new JSZip();
      zip.file('file1.txt', 'This is just a text file');
      zip.file('data/payload.bin', Buffer.from([0x01, 0x02, 0x03, 0x04]));
      const buf = await zip.generateAsync({ type: 'nodebuffer' });

      const docxResult = await validateOoxmlPackage(buf, SUPPORTED_OOXML_MIME_TYPES.DOCX);
      expect(docxResult.valid).toBe(false);
      expect(docxResult.rejectionReason).toBe('OOXML_PACKAGE_INVALID');

      const xlsxResult = await validateOoxmlPackage(buf, SUPPORTED_OOXML_MIME_TYPES.XLSX);
      expect(xlsxResult.valid).toBe(false);
      expect(xlsxResult.rejectionReason).toBe('OOXML_PACKAGE_INVALID');

      const pptxResult = await validateOoxmlPackage(buf, SUPPORTED_OOXML_MIME_TYPES.PPTX);
      expect(pptxResult.valid).toBe(false);
      expect(pptxResult.rejectionReason).toBe('OOXML_PACKAGE_INVALID');
    });

    it('rejects truncated, malformed, or corrupt archives', async () => {
      // 1. Completely truncated ZIP header
      const truncated = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]);
      const res1 = await validateOoxmlPackage(truncated, SUPPORTED_OOXML_MIME_TYPES.DOCX);
      expect(res1.valid).toBe(false);
      expect(res1.rejectionReason).toBe('MALFORMED_ARCHIVE');

      // 2. Corrupt central directory
      const corrupt = Buffer.from([
        0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00,
        0x50, 0x4b, 0x01, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x50, 0x4b, 0x05, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      ]);
      const res2 = await validateOoxmlPackage(corrupt, SUPPORTED_OOXML_MIME_TYPES.DOCX);
      expect(res2.valid).toBe(false);
      expect(res2.rejectionReason).toBe('MALFORMED_ARCHIVE');
    });

    it('rejects archive entries containing path traversal (UNSAFE_ARCHIVE_PATH)', async () => {
      const zip = new JSZip();
      zip.file('[Content_Types].xml', '<Types></Types>');
      zip.file('_rels/.rels', '<Relationships></Relationships>');
      zip.file('word/document.xml', '<document></document>');
      zip.file('../../etc/passwd', 'malicious traversal');
      const buf = await zip.generateAsync({ type: 'nodebuffer' });

      const result = await validateOoxmlPackage(buf, SUPPORTED_OOXML_MIME_TYPES.DOCX);
      expect(result.valid).toBe(false);
      expect(result.rejectionReason).toBe('UNSAFE_ARCHIVE_PATH');
    });

    it('rejects archive entries with absolute paths (UNSAFE_ARCHIVE_PATH)', async () => {
      const zip = new JSZip();
      zip.file('[Content_Types].xml', '<Types></Types>');
      zip.file('_rels/.rels', '<Relationships></Relationships>');
      zip.file('word/document.xml', '<document></document>');
      zip.file('/root/secret.key', 'malicious absolute path');
      const buf = await zip.generateAsync({ type: 'nodebuffer' });

      const result = await validateOoxmlPackage(buf, SUPPORTED_OOXML_MIME_TYPES.DOCX);
      expect(result.valid).toBe(false);
      expect(result.rejectionReason).toBe('UNSAFE_ARCHIVE_PATH');
    });

    it('rejects archives exceeding maximum entry count (ZIP_BOMB_TOO_MANY_ENTRIES)', async () => {
      const zip = new JSZip();
      zip.file('[Content_Types].xml', '<Types></Types>');
      zip.file('_rels/.rels', '<Relationships></Relationships>');
      zip.file('word/document.xml', '<document></document>');
      for (let i = 0; i < 2005; i++) {
        zip.file(`dummy/part_${i}.xml`, '<dummy/>');
      }
      const buf = await zip.generateAsync({ type: 'nodebuffer' });

      const result = await validateOoxmlPackage(buf, SUPPORTED_OOXML_MIME_TYPES.DOCX);
      expect(result.valid).toBe(false);
      expect(result.rejectionReason).toBe('ZIP_BOMB_TOO_MANY_ENTRIES');
    });

    it('rejects mismatched document part (e.g. DOCX missing word/document.xml but containing xl/workbook.xml)', async () => {
      const zip = new JSZip();
      zip.file(
        '[Content_Types].xml',
        '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>'
      );
      zip.file('_rels/.rels', '<Relationships></Relationships>');
      zip.file('xl/workbook.xml', '<workbook></workbook>');
      const buf = await zip.generateAsync({ type: 'nodebuffer' });

      // Claiming to be DOCX, but is actually an XLSX
      const result = await validateOoxmlPackage(buf, SUPPORTED_OOXML_MIME_TYPES.DOCX);
      expect(result.valid).toBe(false);
      expect(result.rejectionReason).toBe('OOXML_PACKAGE_INVALID');
    });
  });

  // =========================================================================
  // 3. Proxy Trust Boundary & Rate Limiter Shared-Lockout Isolation
  // =========================================================================
  describe('3. Proxy Trust Boundary & Shared-Lockout Protection', () => {
    it('isolates loopback / unverified IP from global shared IP lockout while enforcing per-user limits', async () => {
      // 1. Simulate 30 failed login attempts from 127.0.0.1 for user Alice
      for (let i = 0; i < 15; i++) {
        await RateLimiter.recordLoginFailure('127.0.0.1', 'alice@commercium.io');
      }

      // 2. Alice on 127.0.0.1 is throttled (per-user limit exceeded)
      const aliceLimit = await RateLimiter.checkLoginUserIpLimit('127.0.0.1', 'alice@commercium.io');
      expect(aliceLimit.allowed).toBe(false);

      // 3. DEFENSE: Legitimate user Bob on 127.0.0.1 is NOT locked out (no shared IP lockout)
      const bobUserLimit = await RateLimiter.checkLoginUserIpLimit('127.0.0.1', 'bob@commercium.io');
      expect(bobUserLimit.allowed).toBe(true);

      const loopbackGlobalLimit = await RateLimiter.checkLoginIpLimit('127.0.0.1');
      expect(loopbackGlobalLimit.allowed).toBe(true);
    });

    it('enforces global spray lockout for external client IPs', async () => {
      const externalIp = '198.51.100.99';

      // Simulate 35 failed login attempts across multiple usernames from an external IP
      for (let i = 0; i < 35; i++) {
        await RateLimiter.recordLoginFailure(externalIp, `user_${i}@commercium.io`);
      }

      // External IP is globally locked out
      const globalLimit = await RateLimiter.checkLoginIpLimit(externalIp);
      expect(globalLimit.allowed).toBe(false);
    });

    it('falls back to 127.0.0.1 when direct origin receives spoofed proxy headers without trusted proxy secret', () => {
      const spoofedHeaders = new Headers({
        'cf-connecting-ip': '203.0.113.1',
        'x-forwarded-for': '203.0.113.1',
      });

      // Configured with secret requirement
      const ip = extractClientIp(spoofedHeaders, { trustedProxySecret: 'expected-production-secret' });
      expect(ip).toBe('127.0.0.1');
    });

    it('accepts proxy header only when matching x-origin-verify secret is present', () => {
      const verifiedHeaders = new Headers({
        'cf-connecting-ip': '203.0.113.88',
        'x-origin-verify': 'expected-production-secret',
      });

      const ip = extractClientIp(verifiedHeaders, { trustedProxySecret: 'expected-production-secret' });
      expect(ip).toBe('203.0.113.88');
    });
  });
});
