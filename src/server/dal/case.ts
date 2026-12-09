import { randomUUID, createHash } from 'crypto';
import { prisma } from '../db/client';
import { SessionContext, AuthorizationError, NotFoundError, ValidationError } from './types';
import { AuthDAL } from './auth';
import { S3StorageDriver } from '../storage/s3-driver';
import { getDefaultStorageDriver } from '../storage/default-driver';
import { CaseScheduler } from '../queue/case-worker';
import { Role } from '@prisma/client';

export interface UploadCaseDocumentInput {
  roundId: string;
  title: string;
  fileBuffer: Buffer;
  fileName: string;
  mimeType: string;
  scheduledReleaseUtc: Date;
}

export class CaseDAL {
  private static sanitizeFileName(fileName: string): string {
    return fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
  }

  /**
   * Uploads and registers a case document into secure storage (Admin or room coordinator only)
   */
  static async uploadCaseDocument(
    ctx: SessionContext,
    input: UploadCaseDocumentInput,
    storageDriver?: S3StorageDriver
  ) {
    const { roundId, title, fileBuffer, fileName, mimeType, scheduledReleaseUtc } = input;

    if (!title || title.trim().length === 0) {
      throw new ValidationError('Case document title cannot be empty');
    }
    if (!fileBuffer || fileBuffer.length === 0) {
      throw new ValidationError('File buffer cannot be empty');
    }

    const releaseTime = new Date(scheduledReleaseUtc);
    if (isNaN(releaseTime.getTime())) {
      throw new ValidationError('scheduledReleaseUtc must be a valid date');
    }

    // Verify round and authorization
    const round = await prisma.round.findUnique({
      where: { id: roundId },
    });
    if (!round) {
      throw new NotFoundError('Round not found');
    }

    // Authorization: Admin or Coordinator of this round's room
    await AuthDAL.requireCoordinatorRoom(ctx, round.roomId);

    // Compute cryptographic checksum and file size
    const checksumSha256 = createHash('sha256').update(fileBuffer).digest('hex');
    const fileSizeBytes = BigInt(fileBuffer.length);

    // Generate isolated object key in accepted/cases bucket
    const driver = storageDriver || getDefaultStorageDriver();
    const bucket = process.env.CASES_BUCKET || process.env.ACCEPTED_BUCKET || 'commercium-accepted';
    const safeName = this.sanitizeFileName(fileName || 'case.pdf');
    const objectKey = `cases/${roundId}/${randomUUID()}_${safeName}`;

    // Upload to S3 storage first (fails safely before DB commit)
    await driver.putObject(bucket, objectKey, fileBuffer, mimeType || 'application/pdf');

    const ip = ctx.session?.ipAddress || '127.0.0.1';

    const doc = await prisma.$transaction(async (tx) => {
      const created = await tx.caseDocument.create({
        data: {
          roundId,
          title: title.trim(),
          objectKey,
          fileSizeBytes,
          checksumSha256,
          scheduledReleaseUtc: releaseTime,
          isRevoked: false,
        },
      });

      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'UPLOAD_CASE_DOCUMENT',
          'CaseDocument',
          ${created.id},
          NULL,
          ${JSON.stringify({
            roundId,
            title: created.title,
            objectKey,
            fileSizeBytes: fileSizeBytes.toString(),
            checksumSha256,
            scheduledReleaseUtc: releaseTime.toISOString(),
          })}::JSONB,
          'Uploaded and registered case document',
          ${ip}
        );
      `;

      return created;
    });

    // Automatically register release work with the scheduler/queue
    await CaseScheduler.scheduleCaseRelease(doc.id, releaseTime, roundId);

    return doc;
  }

  /**
   * Fetches case document metadata with strict release time and room boundary checks
   */
  static async getCaseDocument(ctx: SessionContext, caseDocumentId: string) {
    const caseDoc = await prisma.caseDocument.findUnique({
      where: { id: caseDocumentId },
      include: {
        round: true,
      },
    });

    if (!caseDoc) {
      throw new NotFoundError('Case document not found');
    }

    // Authorization & Room boundary checks
    if (ctx.user.role === Role.ADMIN) {
      return caseDoc;
    }

    if (ctx.user.role === Role.COORDINATOR) {
      await AuthDAL.requireCoordinatorRoom(ctx, caseDoc.round.roomId);
      return caseDoc;
    }

    if (ctx.user.role === Role.PARTICIPANT) {
      // Must belong to a team in this room
      const membership = await prisma.teamMember.findFirst({
        where: {
          userId: ctx.user.id,
          team: { roomId: caseDoc.round.roomId },
        },
      });
      if (!membership) {
        throw new AuthorizationError('Participant does not belong to the room for this case document');
      }

      if (caseDoc.isRevoked) {
        throw new AuthorizationError('Case document has been revoked');
      }

      // Strict server-side time verification
      const now = new Date();
      if (now.getTime() < caseDoc.scheduledReleaseUtc.getTime()) {
        throw new AuthorizationError('Case document is not yet released');
      }

      return caseDoc;
    }

    if (ctx.user.role === Role.JUDGE) {
      const assignment = await prisma.judgeAssignment.findFirst({
        where: {
          judgeId: ctx.user.id,
          roundId: caseDoc.roundId,
        },
      });
      if (!assignment) {
        throw new AuthorizationError('Judge is not assigned to evaluate this round');
      }

      if (caseDoc.isRevoked) {
        throw new AuthorizationError('Case document has been revoked');
      }

      const now = new Date();
      if (now.getTime() < caseDoc.scheduledReleaseUtc.getTime()) {
        throw new AuthorizationError('Case document is not yet released');
      }

      return caseDoc;
    }

    throw new AuthorizationError('Access denied');
  }

  /**
   * Issues presigned download URL for an authorized and released case document
   */
  static async getCaseDownloadUrl(
    ctx: SessionContext,
    caseDocumentId: string,
    storageDriver?: S3StorageDriver
  ) {
    // getCaseDocument enforces all authorization, room boundaries, revocation, and release time checks
    const caseDoc = await this.getCaseDocument(ctx, caseDocumentId);

    const driver = storageDriver || getDefaultStorageDriver();
    const bucket = process.env.CASES_BUCKET || process.env.ACCEPTED_BUCKET || 'commercium-accepted';
    const downloadUrl = await driver.getPresignedDownloadUrl(bucket, caseDoc.objectKey, 300);

    return {
      caseDocumentId: caseDoc.id,
      title: caseDoc.title,
      downloadUrl,
      fileSizeBytes: caseDoc.fileSizeBytes,
      checksumSha256: caseDoc.checksumSha256,
      expiresInSeconds: 300,
    };
  }

  /**
   * Lists case documents for a round, filtering unreleased documents for participants
   */
  static async listCaseDocumentsForRound(ctx: SessionContext, roundId: string) {
    const round = await prisma.round.findUnique({
      where: { id: roundId },
    });
    if (!round) {
      throw new NotFoundError('Round not found');
    }

    if (ctx.user.role === Role.ADMIN) {
      return await prisma.caseDocument.findMany({
        where: { roundId },
        orderBy: { createdAtUtc: 'asc' },
      });
    }

    if (ctx.user.role === Role.COORDINATOR) {
      await AuthDAL.requireCoordinatorRoom(ctx, round.roomId);
      return await prisma.caseDocument.findMany({
        where: { roundId },
        orderBy: { createdAtUtc: 'asc' },
      });
    }

    if (ctx.user.role === Role.PARTICIPANT) {
      const membership = await prisma.teamMember.findFirst({
        where: {
          userId: ctx.user.id,
          team: { roomId: round.roomId },
        },
      });
      if (!membership) {
        throw new AuthorizationError('Participant does not belong to the room for this round');
      }

      const now = new Date();
      return await prisma.caseDocument.findMany({
        where: {
          roundId,
          isRevoked: false,
          scheduledReleaseUtc: { lte: now },
        },
        orderBy: { scheduledReleaseUtc: 'asc' },
      });
    }

    if (ctx.user.role === Role.JUDGE) {
      const assignment = await prisma.judgeAssignment.findFirst({
        where: {
          judgeId: ctx.user.id,
          roundId,
        },
      });
      if (!assignment) {
        throw new AuthorizationError('Judge is not assigned to this round');
      }

      const now = new Date();
      return await prisma.caseDocument.findMany({
        where: {
          roundId,
          isRevoked: false,
          scheduledReleaseUtc: { lte: now },
        },
        orderBy: { scheduledReleaseUtc: 'asc' },
      });
    }

    return [];
  }

  /**
   * Revokes a case document (Admin or room coordinator only)
   */
  static async revokeCaseDocument(
    ctx: SessionContext,
    caseDocumentId: string,
    reason?: string
  ) {
    const caseDoc = await prisma.caseDocument.findUnique({
      where: { id: caseDocumentId },
      include: { round: true },
    });
    if (!caseDoc) {
      throw new NotFoundError('Case document not found');
    }

    await AuthDAL.requireCoordinatorRoom(ctx, caseDoc.round.roomId);

    const ip = ctx.session?.ipAddress || '127.0.0.1';

    return await prisma.$transaction(async (tx) => {
      const updated = await tx.caseDocument.update({
        where: { id: caseDocumentId },
        data: { isRevoked: true },
      });

      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'REVOKE_CASE_DOCUMENT',
          'CaseDocument',
          ${caseDocumentId},
          ${JSON.stringify({ isRevoked: false })}::JSONB,
          ${JSON.stringify({ isRevoked: true, reason: reason || 'Revoked by coordinator' })}::JSONB,
          'Revoked case document',
          ${ip}
        );
      `;

      return updated;
    });
  }

  /**
   * Updates scheduled release time for a case document (Admin or room coordinator only)
   */
  static async updateScheduledRelease(
    ctx: SessionContext,
    caseDocumentId: string,
    newScheduledReleaseUtc: Date
  ) {
    const caseDoc = await prisma.caseDocument.findUnique({
      where: { id: caseDocumentId },
      include: { round: true },
    });
    if (!caseDoc) {
      throw new NotFoundError('Case document not found');
    }

    await AuthDAL.requireCoordinatorRoom(ctx, caseDoc.round.roomId);

    const releaseTime = new Date(newScheduledReleaseUtc);
    if (isNaN(releaseTime.getTime())) {
      throw new ValidationError('Invalid date for scheduledReleaseUtc');
    }

    const ip = ctx.session?.ipAddress || '127.0.0.1';

    const updated = await prisma.$transaction(async (tx) => {
      const res = await tx.caseDocument.update({
        where: { id: caseDocumentId },
        data: { scheduledReleaseUtc: releaseTime },
      });

      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'UPDATE_CASE_SCHEDULE',
          'CaseDocument',
          ${caseDocumentId},
          ${JSON.stringify({ scheduledReleaseUtc: caseDoc.scheduledReleaseUtc.toISOString() })}::JSONB,
          ${JSON.stringify({ scheduledReleaseUtc: releaseTime.toISOString() })}::JSONB,
          'Updated case document scheduled release time',
          ${ip}
        );
      `;

      return res;
    });

    // Re-register with the scheduler/queue
    await CaseScheduler.scheduleCaseRelease(caseDocumentId, releaseTime, caseDoc.roundId);

    return updated;
  }

  /**
   * Replaces an existing case document by revoking the old document and registering the replacement (Admin or room coordinator only).
   * Preserves historical records without silent deletion.
   */
  static async replaceCaseDocument(
    ctx: SessionContext,
    input: {
      oldCaseDocumentId: string;
      title: string;
      fileBuffer: Buffer;
      fileName: string;
      mimeType: string;
      scheduledReleaseUtc: Date;
      reason?: string;
    },
    storageDriver?: S3StorageDriver
  ) {
    const { oldCaseDocumentId, title, fileBuffer, fileName, mimeType, scheduledReleaseUtc, reason } = input;

    const oldDoc = await prisma.caseDocument.findUnique({
      where: { id: oldCaseDocumentId },
      include: { round: true },
    });
    if (!oldDoc) {
      throw new NotFoundError('Case document to replace not found');
    }

    await AuthDAL.requireCoordinatorRoom(ctx, oldDoc.round.roomId);

    if (oldDoc.isRevoked) {
      throw new ValidationError('Cannot replace an already revoked case document');
    }

    if (!title || title.trim().length === 0) {
      throw new ValidationError('Case document title cannot be empty');
    }
    if (!fileBuffer || fileBuffer.length === 0) {
      throw new ValidationError('File buffer cannot be empty');
    }

    const releaseTime = new Date(scheduledReleaseUtc);
    if (isNaN(releaseTime.getTime())) {
      throw new ValidationError('scheduledReleaseUtc must be a valid date');
    }

    const checksumSha256 = createHash('sha256').update(fileBuffer).digest('hex');
    const fileSizeBytes = BigInt(fileBuffer.length);

    const driver = storageDriver || getDefaultStorageDriver();
    const bucket = process.env.CASES_BUCKET || process.env.ACCEPTED_BUCKET || 'commercium-accepted';
    const safeName = this.sanitizeFileName(fileName || 'case.pdf');
    const objectKey = `cases/${oldDoc.roundId}/${randomUUID()}_${safeName}`;

    await driver.putObject(bucket, objectKey, fileBuffer, mimeType || 'application/pdf');

    const ip = ctx.session?.ipAddress || '127.0.0.1';

    const result = await prisma.$transaction(async (tx) => {
      // 1. Revoke the old document
      const revokedOld = await tx.caseDocument.update({
        where: { id: oldCaseDocumentId },
        data: { isRevoked: true },
      });

      // 2. Create replacement document
      const createdNew = await tx.caseDocument.create({
        data: {
          roundId: oldDoc.roundId,
          title: title.trim(),
          objectKey,
          fileSizeBytes,
          checksumSha256,
          scheduledReleaseUtc: releaseTime,
          isRevoked: false,
        },
      });

      // 3. Append cryptographic audit log linking the replacement
      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'REPLACE_CASE_DOCUMENT',
          'CaseDocument',
          ${createdNew.id},
          ${JSON.stringify({ replacedDocumentId: oldCaseDocumentId, oldTitle: oldDoc.title })}::JSONB,
          ${JSON.stringify({
            newDocumentId: createdNew.id,
            title: createdNew.title,
            objectKey,
            fileSizeBytes: fileSizeBytes.toString(),
            checksumSha256,
            scheduledReleaseUtc: releaseTime.toISOString(),
            reason: reason || 'Document replaced with updated version',
          })}::JSONB,
          'Replaced case document with updated deliverable',
          ${ip}
        );
      `;

      return {
        replacedDocument: revokedOld,
        newDocument: createdNew,
      };
    });

    // Schedule release for new document
    await CaseScheduler.scheduleCaseRelease(result.newDocument.id, releaseTime, oldDoc.roundId);

    return result.newDocument;
  }
}
