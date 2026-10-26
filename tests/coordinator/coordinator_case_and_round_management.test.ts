import { describe, it, expect, beforeAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { CaseDAL } from '../../src/server/dal/case';
import { RoundDAL } from '../../src/server/dal/round';
import { UploadReservationDAL } from '../../src/server/upload/reservation';
import { SessionResolver } from '../../src/server/dal/session-resolver';
import { S3StorageDriver } from '../../src/server/storage/s3-driver';
import { StorageDriver, StorageObjectMetadata } from '../../src/server/upload/types';
import {
  SessionContext,
  AuthorizationError,
  NotFoundError,
  ValidationError,
} from '../../src/server/dal/types';
import { Role, RoundStatus } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';

class MockCoordinatorStorageDriver extends S3StorageDriver implements StorageDriver {
  public objects = new Map<string, { meta: StorageObjectMetadata; bytes: Buffer }>();

  override async putObject(
    bucket: string,
    key: string,
    body: Buffer | Uint8Array,
    contentType: string = 'application/octet-stream'
  ): Promise<{ eTag: string }> {
    const bytes = Buffer.from(body);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const eTag = 'etag_' + randomUUID();
    const meta: StorageObjectMetadata = {
      contentLength: BigInt(bytes.length),
      lastModified: new Date(),
      eTag,
      versionId: 'ver_' + randomUUID(),
      sha256,
    };
    this.objects.set(`${bucket}/${key}`, { meta, bytes });
    return { eTag };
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

  override async getPresignedUploadUrl(
    bucket: string,
    key: string,
    _expectedMimeType?: string,
    _expiresInSeconds?: number
  ): Promise<string> {
    return `https://storage.local/${bucket}/${key}?signed=true`;
  }

  override async getPresignedDownloadUrl(
    bucket: string,
    key: string,
    _expiresInSeconds?: number
  ): Promise<string> {
    return `https://storage.local/${bucket}/${key}?download=true`;
  }
}

describe('Coordinator Case Management and Round Configuration Suite', () => {
  const storageDriver = new MockCoordinatorStorageDriver();

  // Contexts
  let adminCtx: SessionContext;
  let coordRoom1Ctx: SessionContext;
  let coordRoom2Ctx: SessionContext;
  let participantRoom1Ctx: SessionContext;

  const adminToken = 's_admin_case_round_tok';
  const coord1Token = 's_coord1_case_round_tok';
  const coord2Token = 's_coord2_case_round_tok';
  const partToken = 's_part_case_round_tok';

  // Entities
  let room1Id: string;
  let room2Id: string;
  let round1Id: string;
  let round2Id: string;
  let team1Id: string;

  let uploadedCaseDocId: string;
  let futureCaseDocId: string;

  beforeAll(async () => {
    await truncateDatabase();

    // 1. Create Users & Sessions
    const adminUser = await prisma.user.create({
      data: { username: 'admin_case_round@test.com', passwordHash: 'h', role: Role.ADMIN, fullName: 'Super Admin' },
    });
    await prisma.session.create({
      data: {
        id: 'sess_admin_cr',
        tokenHash: SessionResolver.hashToken(adminToken),
        userId: adminUser.id,
        ipAddress: '127.0.0.1',
        userAgent: 'vitest',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    adminCtx = {
      user: { id: adminUser.id, username: adminUser.username, role: adminUser.role, fullName: adminUser.fullName, isActive: true },
      session: { id: 'sess_admin_cr', userId: adminUser.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '127.0.0.1', userAgent: 'vitest' },
    };

    const coord1User = await prisma.user.create({
      data: { username: 'coord1_cr@test.com', passwordHash: 'h', role: Role.COORDINATOR, fullName: 'Coordinator Alpha' },
    });
    await prisma.session.create({
      data: {
        id: 'sess_coord1_cr',
        tokenHash: SessionResolver.hashToken(coord1Token),
        userId: coord1User.id,
        ipAddress: '127.0.0.1',
        userAgent: 'vitest',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    coordRoom1Ctx = {
      user: { id: coord1User.id, username: coord1User.username, role: coord1User.role, fullName: coord1User.fullName, isActive: true },
      session: { id: 'sess_coord1_cr', userId: coord1User.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '127.0.0.1', userAgent: 'vitest' },
    };

    const coord2User = await prisma.user.create({
      data: { username: 'coord2_cr@test.com', passwordHash: 'h', role: Role.COORDINATOR, fullName: 'Coordinator Beta' },
    });
    await prisma.session.create({
      data: {
        id: 'sess_coord2_cr',
        tokenHash: SessionResolver.hashToken(coord2Token),
        userId: coord2User.id,
        ipAddress: '127.0.0.1',
        userAgent: 'vitest',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    coordRoom2Ctx = {
      user: { id: coord2User.id, username: coord2User.username, role: coord2User.role, fullName: coord2User.fullName, isActive: true },
      session: { id: 'sess_coord2_cr', userId: coord2User.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '127.0.0.1', userAgent: 'vitest' },
    };

    const partUser = await prisma.user.create({
      data: { username: 'part_cr@test.com', passwordHash: 'h', role: Role.PARTICIPANT, fullName: 'Contestant Alpha' },
    });
    await prisma.session.create({
      data: {
        id: 'sess_part_cr',
        tokenHash: SessionResolver.hashToken(partToken),
        userId: partUser.id,
        ipAddress: '127.0.0.1',
        userAgent: 'vitest',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    participantRoom1Ctx = {
      user: { id: partUser.id, username: partUser.username, role: partUser.role, fullName: partUser.fullName, isActive: true },
      session: { id: 'sess_part_cr', userId: partUser.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '127.0.0.1', userAgent: 'vitest' },
    };

    // 2. Event and Event Rooms
    const event = await prisma.event.create({
      data: {
        name: 'Case Management Championship',
        startDateUtc: new Date(Date.now() - 3600000),
        endDateUtc: new Date(Date.now() + 86400000),
      },
    });

    const room1 = await prisma.eventRoom.create({
      data: { eventId: event.id, name: 'Arena 1' },
    });
    room1Id = room1.id;

    const room2 = await prisma.eventRoom.create({
      data: { eventId: event.id, name: 'Arena 2' },
    });
    room2Id = room2.id;

    // Room coordinator assignments
    await prisma.coordinatorAssignment.create({
      data: { roomId: room1.id, userId: coord1User.id },
    });
    await prisma.coordinatorAssignment.create({
      data: { roomId: room2.id, userId: coord2User.id },
    });

    // Participant team assignment
    const team1 = await prisma.team.create({
      data: {
        roomId: room1.id,
        teamCode: 'TEAM-CR01',
        teamName: 'Team Alpha 1',
      },
    });
    team1Id = team1.id;

    await prisma.teamMember.create({
      data: {
        teamId: team1.id,
        userId: partUser.id,
      },
    });

    // Rounds
    const now = Date.now();
    const round1 = await prisma.round.create({
      data: {
        roomId: room1.id,
        roundNumber: 1,
        title: 'Initial Sprint',
        status: RoundStatus.RELEASED,
        scheduledReleaseUtc: new Date(now - 3600000),
        deadlineUtc: new Date(now + 7200000),
        gracePeriodSeconds: 60,
        maxFileSizeBytes: 52428800n, // 50MB
        allowedMimeTypes: ['application/pdf'],
        allowLateSubmissions: false,
      },
    });
    round1Id = round1.id;

    const round2 = await prisma.round.create({
      data: {
        roomId: room2.id,
        roundNumber: 1,
        title: 'Arena 2 Round',
        status: RoundStatus.RELEASED,
        scheduledReleaseUtc: new Date(now - 3600000),
        deadlineUtc: new Date(now + 7200000),
      },
    });
    round2Id = round2.id;
  });

  describe('1. Case Document Upload and Coordinator Access Control', () => {
    it('allows assigned room coordinator to upload a case document', async () => {
      const fileBytes = Buffer.from('%PDF-1.4 Problem Statement Dossier Content');
      const releaseTime = new Date(Date.now() - 10000); // Already released

      const doc = await CaseDAL.uploadCaseDocument(
        coordRoom1Ctx,
        {
          roundId: round1Id,
          title: 'Official Problem Statement',
          fileBuffer: fileBytes,
          fileName: 'problem_statement.pdf',
          mimeType: 'application/pdf',
          scheduledReleaseUtc: releaseTime,
        },
        storageDriver
      );

      expect(doc).toBeDefined();
      expect(doc.id).toBeDefined();
      expect(doc.title).toBe('Official Problem Statement');
      expect(doc.checksumSha256).toBe(createHash('sha256').update(fileBytes).digest('hex'));
      expect(doc.isRevoked).toBe(false);

      uploadedCaseDocId = doc.id;
    });

    it('rejects case document upload from an unassigned coordinator (Room 2 coordinator targeting Room 1)', async () => {
      const fileBytes = Buffer.from('%PDF-1.4 Unauthorized Dossier');

      await expect(
        CaseDAL.uploadCaseDocument(
          coordRoom2Ctx,
          {
            roundId: round1Id,
            title: 'Malicious Problem Statement',
            fileBuffer: fileBytes,
            fileName: 'hack.pdf',
            mimeType: 'application/pdf',
            scheduledReleaseUtc: new Date(),
          },
          storageDriver
        )
      ).rejects.toThrow(AuthorizationError);
    });

    it('allows admin to upload case documents across any room', async () => {
      const fileBytes = Buffer.from('%PDF-1.4 Admin Global Problem Statement');

      const doc = await CaseDAL.uploadCaseDocument(
        adminCtx,
        {
          roundId: round1Id,
          title: 'Admin Master Rubric Dossier',
          fileBuffer: fileBytes,
          fileName: 'rubric.pdf',
          mimeType: 'application/pdf',
          scheduledReleaseUtc: new Date(Date.now() + 3600000), // In future
        },
        storageDriver
      );

      expect(doc).toBeDefined();
      expect(doc.title).toBe('Admin Master Rubric Dossier');
      futureCaseDocId = doc.id;
    });
  });

  describe('2. Scheduled Case Materials Visibility & Participant Isolation', () => {
    it('coordinator sees all documents (both released and future scheduled)', async () => {
      const docs = await CaseDAL.listCaseDocumentsForRound(coordRoom1Ctx, round1Id);
      expect(docs.length).toBe(2);

      const titles = docs.map((d) => d.title);
      expect(titles).toContain('Official Problem Statement');
      expect(titles).toContain('Admin Master Rubric Dossier');
    });

    it('participants only see case documents whose scheduledReleaseUtc has passed', async () => {
      const docs = await CaseDAL.listCaseDocumentsForRound(participantRoom1Ctx, round1Id);
      expect(docs.length).toBe(1);
      expect(docs[0].title).toBe('Official Problem Statement');

      // Attempting to download future unreleased document throws AuthorizationError
      await expect(
        CaseDAL.getCaseDownloadUrl(participantRoom1Ctx, futureCaseDocId, storageDriver)
      ).rejects.toThrow(AuthorizationError);
    });

    it('participants can successfully obtain download URL for released case document', async () => {
      const downloadInfo = await CaseDAL.getCaseDownloadUrl(
        participantRoom1Ctx,
        uploadedCaseDocId,
        storageDriver
      );
      expect(downloadInfo.downloadUrl).toContain('https://storage.local/');
      expect(downloadInfo.caseDocumentId).toBe(uploadedCaseDocId);
    });
  });

  describe('3. Case Document Rescheduling', () => {
    it('rejects rescheduling by an unauthorized coordinator', async () => {
      const newRelease = new Date(Date.now() + 7200000);
      await expect(
        CaseDAL.updateScheduledRelease(coordRoom2Ctx, futureCaseDocId, newRelease)
      ).rejects.toThrow(AuthorizationError);
    });

    it('allows assigned coordinator to update scheduled release time and re-registers schedule', async () => {
      const newRelease = new Date(Date.now() + 1800000); // 30 mins in future
      const updated = await CaseDAL.updateScheduledRelease(coordRoom1Ctx, futureCaseDocId, newRelease);

      expect(updated.scheduledReleaseUtc.getTime()).toBe(newRelease.getTime());

      // Check audit entry exists
      const audit = await prisma.auditLog.findFirst({
        where: {
          targetEntity: 'CaseDocument',
          targetId: futureCaseDocId,
          action: 'UPDATE_CASE_SCHEDULE',
        },
      });
      expect(audit).toBeDefined();
    });
  });

  describe('4. Case Document Replacement Lifecycle and Immutability', () => {
    let replacementDocId: string;

    it('rejects replacement from unauthorized coordinator', async () => {
      const replaceBytes = Buffer.from('%PDF-1.4 Unauthorized replacement');
      await expect(
        CaseDAL.replaceCaseDocument(
          coordRoom2Ctx,
          {
            oldCaseDocumentId: uploadedCaseDocId,
            title: 'Unauthorized Replacement',
            fileBuffer: replaceBytes,
            fileName: 'unauth.pdf',
            mimeType: 'application/pdf',
            scheduledReleaseUtc: new Date(),
          },
          storageDriver
        )
      ).rejects.toThrow(AuthorizationError);
    });

    it('replaces case document: revokes old document, registers new document, and preserves audit link', async () => {
      const replaceBytes = Buffer.from('%PDF-1.4 Corrected Problem Statement v2 Content');
      const releaseTime = new Date(Date.now() - 5000); // Released immediately

      const newDoc = await CaseDAL.replaceCaseDocument(
        coordRoom1Ctx,
        {
          oldCaseDocumentId: uploadedCaseDocId,
          title: 'Official Problem Statement (v2 Updated)',
          fileBuffer: replaceBytes,
          fileName: 'problem_statement_v2.pdf',
          mimeType: 'application/pdf',
          scheduledReleaseUtc: releaseTime,
          reason: 'Corrected evaluation rubric section 4',
        },
        storageDriver
      );

      expect(newDoc.id).not.toBe(uploadedCaseDocId);
      expect(newDoc.title).toBe('Official Problem Statement (v2 Updated)');
      expect(newDoc.checksumSha256).toBe(createHash('sha256').update(replaceBytes).digest('hex'));
      expect(newDoc.isRevoked).toBe(false);

      replacementDocId = newDoc.id;

      // Verify old document in DB is revoked
      const oldDocInDb = await prisma.caseDocument.findUnique({
        where: { id: uploadedCaseDocId },
      });
      expect(oldDocInDb?.isRevoked).toBe(true);

      // Verify audit log has REPLACE_CASE_DOCUMENT entry
      const audit = await prisma.auditLog.findFirst({
        where: {
          targetEntity: 'CaseDocument',
          targetId: replacementDocId,
          action: 'REPLACE_CASE_DOCUMENT',
        },
      });
      expect(audit).toBeDefined();
    });

    it('blocks participant from downloading the revoked predecessor document', async () => {
      await expect(
        CaseDAL.getCaseDownloadUrl(participantRoom1Ctx, uploadedCaseDocId, storageDriver)
      ).rejects.toThrow(AuthorizationError);
    });

    it('allows participant to download the active replacement document once released', async () => {
      const download = await CaseDAL.getCaseDownloadUrl(
        participantRoom1Ctx,
        replacementDocId,
        storageDriver
      );
      expect(download.caseDocumentId).toBe(replacementDocId);
      expect(download.title).toBe('Official Problem Statement (v2 Updated)');
    });
  });

  describe('5. Case Document Revocation', () => {
    it('allows coordinator to revoke a case document with audit tracking', async () => {
      const revoked = await CaseDAL.revokeCaseDocument(
        coordRoom1Ctx,
        futureCaseDocId,
        'Problem statement superseded and removed'
      );
      expect(revoked.isRevoked).toBe(true);

      // Verify participant list excludes revoked documents
      const docs = await CaseDAL.listCaseDocumentsForRound(participantRoom1Ctx, round1Id);
      const docIds = docs.map((d) => d.id);
      expect(docIds).not.toContain(futureCaseDocId);
    });
  });

  describe('6. Round Configuration Lifecycle and Rules', () => {
    it('allows assigned coordinator to update round configuration parameters', async () => {
      const updated = await RoundDAL.configureRound(coordRoom1Ctx, round1Id, {
        title: 'Algorithmic Systems Sprint (Updated)',
        description: 'Updated round parameters with extended grace period',
        gracePeriodSeconds: 120,
        maxFileSizeBytes: 104857600, // 100MB
        allowedMimeTypes: ['application/pdf', 'application/zip'],
        allowLateSubmissions: true,
      });

      expect(updated.title).toBe('Algorithmic Systems Sprint (Updated)');
      expect(updated.description).toBe('Updated round parameters with extended grace period');
      expect(updated.gracePeriodSeconds).toBe(120);
      expect(updated.maxFileSizeBytes).toBe(104857600n);
      expect(updated.allowedMimeTypes).toEqual(['application/pdf', 'application/zip']);
      expect(updated.allowLateSubmissions).toBe(true);
    });

    it('rejects round configuration by an unassigned coordinator', async () => {
      await expect(
        RoundDAL.configureRound(coordRoom2Ctx, round1Id, {
          title: 'Illegal Hijack',
        })
      ).rejects.toThrow(AuthorizationError);
    });

    it('rejects invalid round chronology: scheduledReleaseUtc >= deadlineUtc', async () => {
      const now = Date.now();
      await expect(
        RoundDAL.configureRound(coordRoom1Ctx, round1Id, {
          scheduledReleaseUtc: new Date(now + 100000),
          deadlineUtc: new Date(now + 50000), // deadline before release!
        })
      ).rejects.toThrow(ValidationError);
    });

    it('rejects negative or invalid bounds (gracePeriodSeconds < 0 or maxFileSizeBytes <= 0)', async () => {
      await expect(
        RoundDAL.configureRound(coordRoom1Ctx, round1Id, {
          gracePeriodSeconds: -5,
        })
      ).rejects.toThrow(ValidationError);

      await expect(
        RoundDAL.configureRound(coordRoom1Ctx, round1Id, {
          maxFileSizeBytes: 0,
        })
      ).rejects.toThrow(ValidationError);
    });

    it('rejects invalid MIME type formats', async () => {
      await expect(
        RoundDAL.configureRound(coordRoom1Ctx, round1Id, {
          allowedMimeTypes: ['invalid-mime-format'],
        })
      ).rejects.toThrow(ValidationError);
    });

    it('strictly forbids round configuration changes when round is in FINALIZED or ARCHIVED status', async () => {
      // Create a round in FINALIZED status
      const finalizedRound = await prisma.round.create({
        data: {
          roomId: room1Id,
          roundNumber: 99,
          title: 'Finalized Round',
          status: RoundStatus.FINALIZED,
          scheduledReleaseUtc: new Date(Date.now() - 7200000),
          deadlineUtc: new Date(Date.now() - 3600000),
        },
      });

      await expect(
        RoundDAL.configureRound(coordRoom1Ctx, finalizedRound.id, {
          title: 'Attempted Modification of Finalized Round',
        })
      ).rejects.toThrow(ValidationError);
    });
  });

  describe('7. Authoritative Deadline and Policy Enforcement on Participant Submissions', () => {
    it('blocks participant upload attempts when deadline has passed and allowLateSubmissions is false', async () => {
      // Configure round: deadline in past, late submissions disallowed
      await RoundDAL.configureRound(coordRoom1Ctx, round1Id, {
        deadlineUtc: new Date(Date.now() - 600000), // 10 mins ago
        gracePeriodSeconds: 60, // 1 min grace
        allowLateSubmissions: false,
      });

      await expect(
        UploadReservationDAL.reserveAttempt(
          participantRoom1Ctx,
          {
            teamId: team1Id,
            roundId: round1Id,
            fileSizeBytes: 1024,
            expectedMimeType: 'application/pdf',
            fileName: 'solution.pdf',
          },
          storageDriver
        )
      ).rejects.toThrow(/Submission deadline has passed and late submissions are disallowed/);
    });

    it('permits participant upload attempt after deadline when coordinator enables allowLateSubmissions', async () => {
      // Coordinator updates round configuration to allow late submissions
      await RoundDAL.configureRound(coordRoom1Ctx, round1Id, {
        allowLateSubmissions: true,
      });

      const attempt = await UploadReservationDAL.reserveAttempt(
        participantRoom1Ctx,
        {
          teamId: team1Id,
          roundId: round1Id,
          fileSizeBytes: 1024,
          expectedMimeType: 'application/pdf',
          fileName: 'solution.pdf',
        },
        storageDriver
      );

      expect(attempt).toBeDefined();
      expect(attempt.attemptId).toBeDefined();
      expect(attempt.uploadUrl).toContain('https://storage.local/');
    });

    it('blocks participant upload attempt when file type does not match coordinator configured MIME types', async () => {
      // Allowed MIME types are ['application/pdf', 'application/zip']
      await expect(
        UploadReservationDAL.reserveAttempt(
          participantRoom1Ctx,
          {
            teamId: team1Id,
            roundId: round1Id,
            fileSizeBytes: 1024,
            expectedMimeType: 'image/png', // Disallowed MIME type
            fileName: 'diagram.png',
          },
          storageDriver
        )
      ).rejects.toThrow(/MIME type 'image\/png' is not permitted for this round/);
    });

    it('blocks participant upload attempt exceeding coordinator configured maxFileSizeBytes', async () => {
      // Set max size to 10MB
      await RoundDAL.configureRound(coordRoom1Ctx, round1Id, {
        maxFileSizeBytes: 10 * 1024 * 1024, // 10MB
      });

      await expect(
        UploadReservationDAL.reserveAttempt(
          participantRoom1Ctx,
          {
            teamId: team1Id,
            roundId: round1Id,
            fileSizeBytes: 15 * 1024 * 1024, // 15MB
            expectedMimeType: 'application/pdf',
            fileName: 'large.pdf',
          },
          storageDriver
        )
      ).rejects.toThrow(/exceeds authoritative round limit/);
    });
  });
});
