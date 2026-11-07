import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { execSync } from 'child_process';
import { createHash, randomUUID } from 'crypto';
import { PrismaClient, Role, RoundStatus, SubmissionVersionStatus, UploadAttemptStatus, JudgeAssignmentStatus } from '@prisma/client';
import { S3StorageDriver } from '../../src/server/storage/s3-driver';
import { createDatabaseBackup } from '../../scripts/backup-db';
import { restoreDatabase } from '../../scripts/restore-db';
import { createStorageBackup } from '../../scripts/backup-storage';
import { restoreStorage } from '../../scripts/restore-storage';
import { verifyDatabaseInvariants } from '../../scripts/verify-migrations';
import { SubmissionDAL } from '../../src/server/dal/submission';
import { JudgeDAL } from '../../src/server/dal/judge';
import { SessionContext, AuthorizationError } from '../../src/server/dal/types';
import {
  S3Client,
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectsCommand,
  DeleteObjectCommand,
  ListObjectVersionsCommand,
  PutBucketVersioningCommand,
  PutObjectCommand,
  GetObjectCommand,
} from '@aws-sdk/client-s3';
import { createCoordinatedSnapshot } from '../../scripts/backup-coordinated';
import { SnapshotCoordinator, QuiescenceActiveError } from '../../src/server/backup/snapshot-coordinator';
import { signManifest, verifyManifestSignature } from '../../src/server/backup/manifest-auth';
import { UploadReservationDAL } from '../../src/server/upload/reservation';
import { UploadStateMachine } from '../../src/server/upload/state-machine';
import { assertApprovedDisposableDatabase } from '../../src/server/db/test-db-guard';

describe('OPS-03: Backup, Restore and Migration-Upgrade Verification Suite', () => {
  const S3_ENDPOINT = process.env.S3_ENDPOINT || 'http://localhost:9000';
  const S3_REGION = process.env.S3_REGION || 'us-east-1';
  const S3_ACCESS_KEY =
    process.env.S3_ACCESS_KEY_ID || process.env.AWS_ACCESS_KEY_ID || 'minioadmin';
  const S3_SECRET_KEY =
    process.env.S3_SECRET_ACCESS_KEY || process.env.AWS_SECRET_ACCESS_KEY || 'minioadminpassword';

  const testRunId = Date.now().toString();
  const testSigningKey = 'test_manifest_secret_key_12345';
  process.env.BACKUP_MANIFEST_SIGNING_KEY = testSigningKey;

  const configuredDbUrl =
    process.env.TEST_DATABASE_URL ||
    process.env.DATABASE_URL ||
    'postgresql://ledgermind:ledgermind@localhost:5432/commercium_disposable_ci';
  const parsedDb = new URL(configuredDbUrl);
  const baseDbHost = `${parsedDb.protocol}//${parsedDb.username}${parsedDb.password ? ':' + parsedDb.password : ''}@${parsedDb.host}`;

  // Dedicated disposable databases
  const srcDbName = `commercium_disp_ops03_src_${testRunId}`;
  const dstDbName = `commercium_disp_ops03_dst_${testRunId}`;
  const cleanDbName = `commercium_disp_ops03_clean_${testRunId}`;
  const upgDbName = `commercium_disp_ops03_upg_${testRunId}`;
  const snapDbName = `commercium_disp_ops03_snap_${testRunId}`;

  const srcDbUrl = `${baseDbHost}/${srcDbName}?schema=public`;
  const dstDbUrl = `${baseDbHost}/${dstDbName}?schema=public`;
  const cleanDbUrl = `${baseDbHost}/${cleanDbName}?schema=public`;
  const upgDbUrl = `${baseDbHost}/${upgDbName}?schema=public`;
  const snapDbUrl = `${baseDbHost}/${snapDbName}?schema=public`;

  // Dedicated disposable S3 buckets
  const srcAcceptedBucket = `ops03-src-accepted-${testRunId}`;
  const srcQuarantineBucket = `ops03-src-quarantine-${testRunId}`;
  const dstAcceptedBucket = `ops03-dst-accepted-${testRunId}`;
  const dstQuarantineBucket = `ops03-dst-quarantine-${testRunId}`;
  const verSrcBucket = `ops03-ver-src-${testRunId}`;
  const verDstBucket = `ops03-ver-dst-${testRunId}`;
  const emptyBucket = `ops03-empty-${testRunId}`;

  let storageDriver: S3StorageDriver;
  let s3Client: S3Client;
  let backupDumpPath: string;
  let backupManifestPath: string;
  let storageBackupDir: string;

  // Track seeded entities for assertions
  let seededUserId: string;
  let seededJudgeId: string;
  let seededTeam1Id: string;
  let seededTeam2Id: string;
  let seededRoomId: string;
  let seededRoundId: string;
  let seededSubmissionVersionId: string;
  let seededCaseDocId: string;

  const samplePdfBytes = Buffer.from(
    '%PDF-1.4\n1 0 obj\n<< /Title (Commercium OPS-03 Synthetic Submission) >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF'
  );
  const samplePdfSha256 = createHash('sha256').update(samplePdfBytes).digest('hex');

  const sampleCaseBytes = Buffer.from(
    '%PDF-1.4\n1 0 obj\n<< /Title (Confidential Executive Case Material) >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF'
  );
  const sampleCaseSha256 = createHash('sha256').update(sampleCaseBytes).digest('hex');

  function executePsql(sql: string) {
    const dbMatch = sql.match(/(?:DROP|CREATE|TRUNCATE)\s+DATABASE\s+(?:IF\s+EXISTS\s+)?["']?([a-zA-Z0-9_-]+)["']?/i);
    if (dbMatch) {
      assertApprovedDisposableDatabase(dbMatch[1]);
    }
    const hasLocalPsql = execSync('which psql 2>/dev/null || true').toString().trim();
    if (hasLocalPsql) {
      execSync(`psql "${baseDbHost}/postgres" -c "${sql.replace(/"/g, '\\"')}"`, {
        stdio: 'pipe',
      });
    } else {
      const container = process.env.POSTGRES_CONTAINER || 'ledgermind-postgres';
      const pgUser = parsedDb.username || 'ledgermind';
      execSync(`docker exec ${container} psql -U ${pgUser} -d postgres -c "${sql.replace(/"/g, '\\"')}"`, {
        stdio: 'pipe',
      });
    }
  }

  async function cleanS3Bucket(bucketName: string) {
    try {
      const versions = await s3Client.send(new ListObjectVersionsCommand({ Bucket: bucketName }));
      const toDelete: Array<{ Key: string; VersionId?: string }> = [];
      for (const v of versions.Versions || []) {
        if (v.Key) toDelete.push({ Key: v.Key, VersionId: v.VersionId });
      }
      for (const m of versions.DeleteMarkers || []) {
        if (m.Key) toDelete.push({ Key: m.Key, VersionId: m.VersionId });
      }
      if (toDelete.length > 0) {
        await s3Client.send(
          new DeleteObjectsCommand({
            Bucket: bucketName,
            Delete: { Objects: toDelete },
          })
        );
      }
      await s3Client.send(new DeleteBucketCommand({ Bucket: bucketName }));
    } catch {
      // Ignore if bucket doesn't exist
    }
  }

  beforeAll(async () => {
    storageDriver = new S3StorageDriver(S3_ENDPOINT, S3_REGION, {
      accessKeyId: S3_ACCESS_KEY,
      secretAccessKey: S3_SECRET_KEY,
    });
    s3Client = storageDriver.getClient();

    // 1. Create disposable source buckets with versioning enabled
    await s3Client.send(new CreateBucketCommand({ Bucket: srcAcceptedBucket }));
    await s3Client.send(
      new PutBucketVersioningCommand({
        Bucket: srcAcceptedBucket,
        VersioningConfiguration: { Status: 'Enabled' },
      })
    );
    await s3Client.send(new CreateBucketCommand({ Bucket: srcQuarantineBucket }));
    await s3Client.send(
      new PutBucketVersioningCommand({
        Bucket: srcQuarantineBucket,
        VersioningConfiguration: { Status: 'Enabled' },
      })
    );

    // 2. Create disposable source database and deploy active migrations
    executePsql(`CREATE DATABASE "${srcDbName}";`);
    execSync(`DATABASE_URL="${srcDbUrl}" npx prisma migrate deploy`, { stdio: 'pipe' });

    // 3. Seed comprehensive synthetic fixture into source database and storage
    const prisma = new PrismaClient({ datasources: { db: { url: srcDbUrl } } });

    try {
      const event = await prisma.event.create({
        data: {
          name: `OPS-03 Backup Fixture Event ${testRunId}`,
          startDateUtc: new Date(Date.now() - 3600000),
          endDateUtc: new Date(Date.now() + 86400000),
        },
      });

      const room = await prisma.eventRoom.create({
        data: {
          eventId: event.id,
          name: `OPS-03 Room ${testRunId}`,
          isActive: false,
        },
      });
      seededRoomId = room.id;

      // Assign 2 coordinators before activating room
      const coord1 = await prisma.user.create({
        data: {
          username: `coord1_${testRunId}`,
          passwordHash: 'dummy_hash',
          role: Role.COORDINATOR,
          fullName: 'Coordinator One',
        },
      });
      const coord2 = await prisma.user.create({
        data: {
          username: `coord2_${testRunId}`,
          passwordHash: 'dummy_hash',
          role: Role.COORDINATOR,
          fullName: 'Coordinator Two',
        },
      });
      await prisma.coordinatorAssignment.createMany({
        data: [
          { roomId: seededRoomId, userId: coord1.id },
          { roomId: seededRoomId, userId: coord2.id },
        ],
      });

      await prisma.eventRoom.update({
        where: { id: seededRoomId },
        data: { isActive: true },
      });

      const round = await prisma.round.create({
        data: {
          roomId: seededRoomId,
          roundNumber: 1,
          title: 'OPS-03 Verification Round',
          status: RoundStatus.RELEASED,
          scheduledReleaseUtc: new Date(Date.now() - 1800000),
          deadlineUtc: new Date(Date.now() + 7200000),
          gracePeriodSeconds: 120,
          allowLateSubmissions: false,
          maxFileSizeBytes: BigInt(50 * 1024 * 1024),
          allowedMimeTypes: ['application/pdf'],
        },
      });
      seededRoundId = round.id;

      // Case document in source bucket
      const caseDocKey = `cases/${round.id}/case_${testRunId}.pdf`;
      await storageDriver.putObject(srcAcceptedBucket, caseDocKey, sampleCaseBytes, 'application/pdf');

      const caseDoc = await prisma.caseDocument.create({
        data: {
          roundId: round.id,
          title: 'Championship Case Prompt',
          objectKey: caseDocKey,
          fileSizeBytes: BigInt(sampleCaseBytes.length),
          checksumSha256: sampleCaseSha256,
          scheduledReleaseUtc: new Date(Date.now() - 1800000),
          releasedAtUtc: new Date(Date.now() - 1800000),
        },
      });
      seededCaseDocId = caseDoc.id;

      // Participant User & Team 1
      const part1User = await prisma.user.create({
        data: {
          username: `participant1_${testRunId}`,
          passwordHash: 'dummy_hash',
          role: Role.PARTICIPANT,
          fullName: 'Participant Alpha',
        },
      });
      seededUserId = part1User.id;

      const team1 = await prisma.team.create({
        data: {
          roomId: seededRoomId,
          teamCode: `TEAM-1-${testRunId}`,
          teamName: 'Team Alpha Recovery',
        },
      });
      seededTeam1Id = team1.id;

      await prisma.teamMember.create({
        data: {
          teamId: team1.id,
          userId: part1User.id,
        },
      });

      // Team 2 (Isolation)
      const team2 = await prisma.team.create({
        data: {
          roomId: seededRoomId,
          teamCode: `TEAM-2-${testRunId}`,
          teamName: 'Team Beta Isolation',
        },
      });
      seededTeam2Id = team2.id;

      // Judge User & Assignment
      const judgeUser = await prisma.user.create({
        data: {
          username: `judge_${testRunId}`,
          passwordHash: 'dummy_hash',
          role: Role.JUDGE,
          fullName: 'Recovery Judge',
        },
      });
      seededJudgeId = judgeUser.id;

      const judgeAssign = await prisma.judgeAssignment.create({
        data: {
          roomId: seededRoomId,
          roundId: round.id,
          judgeId: judgeUser.id,
        },
      });
      await prisma.judgeTeamAssignment.create({
        data: {
          roomId: seededRoomId,
          judgeAssignmentId: judgeAssign.id,
          teamId: team1.id,
          status: JudgeAssignmentStatus.ACTIVE,
        },
      });

      // Submission, Attempt, and Version in source bucket
      const sub = await prisma.teamSubmission.create({
        data: {
          roomId: seededRoomId,
          roundId: round.id,
          teamId: team1.id,
        },
      });

      const submissionObjectKey = `accepted/submissions/${sub.id}/sub_${testRunId}_${samplePdfSha256}.bin`;
      await storageDriver.putObject(srcAcceptedBucket, submissionObjectKey, samplePdfBytes, 'application/pdf');

      const attempt = await prisma.uploadAttempt.create({
        data: {
          submissionId: sub.id,
          quarantineKey: `quarantine/upload_${testRunId}.pdf`,
          expectedMimeType: 'application/pdf',
          clientIp: '127.0.0.1',
          maxBytes: BigInt(50 * 1024 * 1024),
          status: UploadAttemptStatus.FINALIZED,
          verifiedSizeBytes: BigInt(samplePdfBytes.length),
          verifiedChecksumSha256: samplePdfSha256,
          storageReceiptTimestampUtc: new Date(),
          expiresAtUtc: new Date(Date.now() + 300000),
        },
      });

      const version = await prisma.submissionVersion.create({
        data: {
          submissionId: sub.id,
          uploadAttemptId: attempt.id,
          versionNumber: 1,
          status: SubmissionVersionStatus.ACCEPTED,
          fileName: 'final_submission.pdf',
          fileSizeBytes: BigInt(samplePdfBytes.length),
          mimeType: 'application/pdf',
          checksumSha256: samplePdfSha256,
          acceptedObjectKey: submissionObjectKey,
          acceptedVersionId: 'default_version',
          submittedAtUtc: new Date(),
        },
      });
      seededSubmissionVersionId = version.id;

      await prisma.teamSubmission.update({
        where: { id: sub.id },
        data: { currentVersionId: version.id },
      });

      // Seed 2 cryptographically chained AuditLog entries via append_audit_log_entry routine
      await prisma.$executeRawUnsafe(`
        SELECT append_audit_log_entry(
          '${part1User.id}',
          '${part1User.username}',
          '${part1User.role}'::"Role",
          'USER_AUTHENTICATED',
          'User',
          '${part1User.id}',
          '{}'::jsonb,
          '{"event": "login"}'::jsonb,
          'Initial user authentication',
          '127.0.0.1'
        );
      `);

      await prisma.$executeRawUnsafe(`
        SELECT append_audit_log_entry(
          '${part1User.id}',
          '${part1User.username}',
          '${part1User.role}'::"Role",
          'SUBMISSION_FINALIZED',
          'TeamSubmission',
          '${sub.id}',
          '{}'::jsonb,
          '{"versionNumber": 1, "sha256": "${samplePdfSha256}"}'::jsonb,
          'Submission version finalization',
          '127.0.0.1'
        );
      `);
    } finally {
      await prisma.$disconnect();
    }
  });

  afterAll(async () => {
    // Teardown all disposable databases
    executePsql(`DROP DATABASE IF EXISTS "${srcDbName}";`);
    executePsql(`DROP DATABASE IF EXISTS "${dstDbName}";`);
    executePsql(`DROP DATABASE IF EXISTS "${cleanDbName}";`);
    executePsql(`DROP DATABASE IF EXISTS "${upgDbName}";`);
    executePsql(`DROP DATABASE IF EXISTS "${snapDbName}";`);

    // Teardown all disposable S3 buckets
    await cleanS3Bucket(srcAcceptedBucket);
    await cleanS3Bucket(srcQuarantineBucket);
    await cleanS3Bucket(dstAcceptedBucket);
    await cleanS3Bucket(dstQuarantineBucket);
    await cleanS3Bucket(verSrcBucket);
    await cleanS3Bucket(verDstBucket);
    await cleanS3Bucket(emptyBucket);

    // Clean up temporary local backup files
    if (backupDumpPath && fs.existsSync(backupDumpPath)) fs.unlinkSync(backupDumpPath);
    if (backupManifestPath && fs.existsSync(backupManifestPath)) fs.unlinkSync(backupManifestPath);
    if (storageBackupDir && fs.existsSync(storageBackupDir)) {
      fs.rmSync(storageBackupDir, { recursive: true, force: true });
    }
  }, 30000);

  describe('OPS-03A: PostgreSQL Database Backup & Restoration', () => {
    it('creates a compressed custom archive backup with SHA-256 manifest and table counts', async () => {
      const result = await createDatabaseBackup({
        databaseUrl: srcDbUrl,
      });

      expect(fs.existsSync(result.dumpPath)).toBe(true);
      expect(fs.existsSync(result.manifestPath)).toBe(true);
      expect(result.manifest.fileSizeBytes).toBeGreaterThan(0);
      expect(result.manifest.sha256Checksum).toMatch(/^[0-9a-f]{64}$/);
      expect(result.manifest.tables['User']).toBeGreaterThanOrEqual(4); // 2 coords + 1 part + 1 judge
      expect(result.manifest.tables['SubmissionVersion']).toBe(1);
      expect(result.manifest.tables['AuditLog']).toBe(2);
      expect(result.manifest.auditChainHead?.sequenceNumber).toBe('2');

      backupDumpPath = result.dumpPath;
      backupManifestPath = result.manifestPath;
    });

    it('enforces safety perimeter: rejects restoring over protected databases without explicit override', async () => {
      await expect(
        restoreDatabase({
          dumpFilePath: backupDumpPath,
          targetDatabaseUrl: `${baseDbHost}/commercium?schema=public`,
          allowOverwrite: false,
        })
      ).rejects.toThrow(/SAFETY VIOLATION/);
    });

    it('restores backup into a fresh target database and verifies all 17 triggers, 3 routines, and 13 constraints', async () => {
      const result = await restoreDatabase({
        dumpFilePath: backupDumpPath,
        targetDatabaseUrl: dstDbUrl,
      });

      expect(result.success).toBe(true);
      expect(result.invariantsPassed).toBe(true);
      expect(result.tablesVerified).toBeGreaterThan(0);

      // Directly verify restored target database using verifyDatabaseInvariants
      const dstPrisma = new PrismaClient({ datasources: { db: { url: dstDbUrl } } });
      try {
        await verifyDatabaseInvariants(dstPrisma, `Target DB: ${dstDbName}`);

        // Verify record counts and cryptographic audit head match
        const userCount = await dstPrisma.user.count();
        expect(userCount).toBeGreaterThanOrEqual(4);

        const subVersion = await dstPrisma.submissionVersion.findUniqueOrThrow({
          where: { id: seededSubmissionVersionId },
        });
        expect(subVersion.checksumSha256).toBe(samplePdfSha256);

        const auditHead = await dstPrisma.auditChainHead.findUniqueOrThrow({ where: { id: 1 } });
        expect(auditHead.sequenceNumber).toBe(2n);

        const auditLogs = await dstPrisma.auditLog.findMany({ orderBy: { sequenceNumber: 'asc' } });
        expect(auditLogs.length).toBe(2);
        expect(auditLogs[1].entryHash).toBe(auditHead.currentHeadHash);
      } finally {
        await dstPrisma.$disconnect();
      }
    });
  });

  describe('OPS-03B: Object-Storage Backup & Recovery', () => {
    it('creates object storage backup with exact object keys, binary bytes, and SHA-256 manifests', async () => {
      const result = await createStorageBackup({
        buckets: [srcAcceptedBucket],
        storageDriver,
      });

      expect(fs.existsSync(result.backupDir)).toBe(true);
      expect(fs.existsSync(result.manifestPath)).toBe(true);
      expect(result.manifest.totalObjects).toBeGreaterThanOrEqual(2); // 1 submission + 1 case
      expect(result.manifest.totalBytes).toBe(samplePdfBytes.length + sampleCaseBytes.length);

      const subEntry = result.manifest.objects.find((o) => o.sha256 === samplePdfSha256);
      expect(subEntry).toBeDefined();

      const caseEntry = result.manifest.objects.find((o) => o.sha256 === sampleCaseSha256);
      expect(caseEntry).toBeDefined();

      storageBackupDir = result.backupDir;
    });

    it('restores objects to destination buckets and verifies byte length and SHA-256 in target storage', async () => {
      const report = await restoreStorage({
        backupDir: storageBackupDir,
        bucketMapping: {
          [srcAcceptedBucket]: dstAcceptedBucket,
        },
        storageDriver,
      });

      expect(report.success).toBe(true);
      expect(report.totalRestoredObjects).toBeGreaterThanOrEqual(2);

      // Verify directly via S3 GetObject
      const headSub = await storageDriver.headObject(
        dstAcceptedBucket,
        `accepted/submissions/` // verified prefix
      );
      const subSha = await storageDriver.computeObjectSha256(
        dstAcceptedBucket,
        (await s3Client.send(new ListObjectVersionsCommand({ Bucket: dstAcceptedBucket }))).Versions?.find(
          (v) => v.Key?.includes('accepted/submissions/')
        )?.Key!
      );
      expect(subSha).toBe(samplePdfSha256);

      const caseSha = await storageDriver.computeObjectSha256(
        dstAcceptedBucket,
        (await s3Client.send(new ListObjectVersionsCommand({ Bucket: dstAcceptedBucket }))).Versions?.find(
          (v) => v.Key?.includes('cases/')
        )?.Key!
      );
      expect(caseSha).toBe(sampleCaseSha256);
    });
  });

  describe('OPS-03C: Complete Combined Recovery & Cross-Service Reconciliation', () => {
    it('executes cross-service reconciliation between restored database and restored storage', async () => {
      const report = await restoreStorage({
        backupDir: storageBackupDir,
        bucketMapping: {
          [srcAcceptedBucket]: dstAcceptedBucket,
        },
        targetAcceptedBucket: dstAcceptedBucket,
        databaseUrl: dstDbUrl,
        allowOverwrite: true,
        storageDriver,
      });

      expect(report.success).toBe(true);
      expect(report.databaseReconciled).toBe(true);
      expect(report.matchedSubmissionVersions).toBe(1);
      expect(report.matchedCaseDocuments).toBe(1);
      expect(report.missingDatabaseReferencedObjects).toHaveLength(0);
    });

    it('validates application-level DAL reads and download URL generation from restored state', async () => {
      // Set environment variable to target restored accepted bucket
      process.env.S3_ACCEPTED_BUCKET = dstAcceptedBucket;

      const dstPrisma = new PrismaClient({ datasources: { db: { url: dstDbUrl } } });

      try {
        const participantCtx: SessionContext = {
          session: {
            id: randomUUID(),
            userId: seededUserId,
            expiresAtUtc: new Date(Date.now() + 86400000),
            ipAddress: '127.0.0.1',
            userAgent: 'RecoveryDALTest/1.0',
          },
          user: {
            id: seededUserId,
            username: `participant1_${testRunId}`,
            role: Role.PARTICIPANT,
            fullName: 'Participant Alpha',
            isActive: true,
          },
        };

        const judgeCtx: SessionContext = {
          session: {
            id: randomUUID(),
            userId: seededJudgeId,
            expiresAtUtc: new Date(Date.now() + 86400000),
            ipAddress: '127.0.0.1',
            userAgent: 'RecoveryDALTest/1.0',
          },
          user: {
            id: seededJudgeId,
            username: `judge_${testRunId}`,
            role: Role.JUDGE,
            fullName: 'Recovery Judge',
            isActive: true,
          },
        };

        // 1. Authorized participant generates presigned download URL
        const partDownload = await SubmissionDAL.getSubmissionVersionDownloadUrl(
          participantCtx,
          seededSubmissionVersionId,
          storageDriver,
          dstPrisma
        );
        expect(partDownload.downloadUrl).toContain(dstAcceptedBucket);

        const partFetch = await fetch(partDownload.downloadUrl);
        expect(partFetch.status).toBe(200);
        const fetchedSubBytes = Buffer.from(await partFetch.arrayBuffer());
        expect(fetchedSubBytes.equals(samplePdfBytes)).toBe(true);

        // 2. Assigned judge generates presigned download URL
        const judgeDownload = await JudgeDAL.getSubmissionDownloadUrl(
          judgeCtx,
          seededSubmissionVersionId,
          storageDriver,
          dstPrisma
        );
        expect(judgeDownload.downloadUrl).toContain(dstAcceptedBucket);

        const judgeFetch = await fetch(judgeDownload.downloadUrl);
        expect(judgeFetch.status).toBe(200);
        const fetchedJudgeBytes = Buffer.from(await judgeFetch.arrayBuffer());
        expect(fetchedJudgeBytes.equals(samplePdfBytes)).toBe(true);

        // 3. Unauthorized participant from another team is rejected with AuthorizationError
        const unauthorizedCtx: SessionContext = {
          session: {
            id: randomUUID(),
            userId: randomUUID(),
            expiresAtUtc: new Date(Date.now() + 86400000),
            ipAddress: '127.0.0.1',
            userAgent: 'RecoveryDALTest/1.0',
          },
          user: {
            id: randomUUID(),
            username: 'intruder',
            role: Role.PARTICIPANT,
            fullName: 'Unauthorized User',
            isActive: true,
          },
        };

        await expect(
          SubmissionDAL.getSubmissionVersionDownloadUrl(
            unauthorizedCtx,
            seededSubmissionVersionId,
            storageDriver,
            dstPrisma
          )
        ).rejects.toThrow(AuthorizationError);
      } finally {
        await dstPrisma.$disconnect();
        process.env.S3_ACCEPTED_BUCKET = 'commercium-accepted';
      }
    });
  });

  describe('OPS-03D: Migration-Upgrade Safety', () => {
    it('Part 1: executes clean database migration chain from scratch and verifies all invariants', async () => {
      executePsql(`CREATE DATABASE "${cleanDbName}";`);

      // Apply canonical migrations
      execSync(`DATABASE_URL="${cleanDbUrl}" npx prisma migrate deploy`, { stdio: 'pipe' });

      // Run verification
      const cleanPrisma = new PrismaClient({ datasources: { db: { url: cleanDbUrl } } });
      try {
        await verifyDatabaseInvariants(cleanPrisma, `Clean DB: ${cleanDbName}`);
      } finally {
        await cleanPrisma.$disconnect();
      }
    });

    it('Part 2: upgrades a populated prior schema (migrations 1-3) to current schema without data loss', async () => {
      executePsql(`CREATE DATABASE "${upgDbName}";`);

      // 1. Stage partial migration directory with only migrations 1, 2, 3
      const tempMigDir = path.resolve(process.cwd(), `backups/tmp_migrations_${testRunId}`);
      fs.mkdirSync(path.join(tempMigDir, 'migrations'), { recursive: true });

      execSync(`cp -r prisma/migrations/20261012000000_init "${tempMigDir}/migrations/"`);
      execSync(`cp -r prisma/migrations/20261013000000_audit_hardening_and_triggers "${tempMigDir}/migrations/"`);
      execSync(`cp -r prisma/migrations/20261014000000_security_rate_limits "${tempMigDir}/migrations/"`);

      fs.writeFileSync(
        path.join(tempMigDir, 'schema.prisma'),
        `datasource db {\n  provider = "postgresql"\n  url      = env("DATABASE_URL")\n}\n`,
        'utf8'
      );

      // Deploy migrations 1, 2, 3 onto upgrade test database
      execSync(`DATABASE_URL="${upgDbUrl}" npx prisma migrate deploy --schema="${tempMigDir}/schema.prisma"`, {
        stdio: 'pipe',
      });

      // Clean up temporary migration directory
      fs.rmSync(tempMigDir, { recursive: true, force: true });

      // 2. Populate representative application data in the prior schema (before migration 4 was applied)
      const upgPrisma = new PrismaClient({ datasources: { db: { url: upgDbUrl } } });
      let preUpgradeRoomId: string;
      let preUpgradeCoord1Id: string;
      let preUpgradeCoord2Id: string;

      try {
        const eventRes = await upgPrisma.$queryRaw<Array<{ id: string }>>`
          INSERT INTO "Event" (id, name, "startDateUtc", "endDateUtc", "createdAtUtc", "updatedAtUtc")
          VALUES (gen_random_uuid(), 'Prior Schema Event', NOW(), NOW() + INTERVAL '1 day', NOW(), NOW())
          RETURNING id;
        `;
        const eventId = eventRes[0].id;

        // In migration 1-3, EventRoom has NO isActive column
        const roomRes = await upgPrisma.$queryRaw<Array<{ id: string }>>`
          INSERT INTO "EventRoom" (id, "eventId", name, "createdAtUtc")
          VALUES (gen_random_uuid(), ${eventId}, 'Prior Schema Room', NOW())
          RETURNING id;
        `;
        preUpgradeRoomId = roomRes[0].id;

        // Create 2 coordinators
        const u1 = await upgPrisma.user.create({
          data: {
            username: `pre_coord1_${testRunId}`,
            passwordHash: 'dummy_hash',
            role: Role.COORDINATOR,
            fullName: 'Pre Coordinator 1',
          },
        });
        const u2 = await upgPrisma.user.create({
          data: {
            username: `pre_coord2_${testRunId}`,
            passwordHash: 'dummy_hash',
            role: Role.COORDINATOR,
            fullName: 'Pre Coordinator 2',
          },
        });
        preUpgradeCoord1Id = u1.id;
        preUpgradeCoord2Id = u2.id;

        await upgPrisma.coordinatorAssignment.createMany({
          data: [
            { roomId: preUpgradeRoomId, userId: u1.id },
            { roomId: preUpgradeRoomId, userId: u2.id },
          ],
        });

        // Round and CaseDocument (before migration 4, releasedAtUtc does not exist)
        const roundRes = await upgPrisma.$queryRaw<Array<{ id: string }>>`
          INSERT INTO "Round" (id, "roomId", "roundNumber", title, status, "scheduledReleaseUtc", "deadlineUtc", "gracePeriodSeconds", "allowLateSubmissions", "maxFileSizeBytes", "allowedMimeTypes", "createdAtUtc", "updatedAtUtc")
          VALUES (gen_random_uuid(), ${preUpgradeRoomId}, 1, 'Pre Round 1', 'RELEASED'::"RoundStatus", NOW(), NOW() + INTERVAL '2 hours', 60, false, 52428800, ARRAY['application/pdf']::text[], NOW(), NOW())
          RETURNING id;
        `;
        const preRoundId = roundRes[0].id;

        await upgPrisma.$queryRaw`
          INSERT INTO "CaseDocument" (id, "roundId", title, "objectKey", "fileSizeBytes", "checksumSha256", "scheduledReleaseUtc", "createdAtUtc")
          VALUES (gen_random_uuid(), ${preRoundId}, 'Pre Case Doc', 'cases/pre.pdf', 1024, '0000000000000000000000000000000000000000000000000000000000000000', NOW(), NOW());
        `;
      } finally {
        await upgPrisma.$disconnect();
      }

      // 3. Apply canonical migration chain (which deploys migration 4)
      execSync(`DATABASE_URL="${upgDbUrl}" npx prisma migrate deploy`, { stdio: 'pipe' });

      // 4. Verify post-upgrade state and invariant compliance
      const postUpgPrisma = new PrismaClient({ datasources: { db: { url: upgDbUrl } } });
      try {
        await verifyDatabaseInvariants(postUpgPrisma, `Upgraded DB: ${upgDbName}`);

        // A. Verify data survived intact
        const room = await postUpgPrisma.eventRoom.findUniqueOrThrow({
          where: { id: preUpgradeRoomId },
        });
        expect(room.name).toBe('Prior Schema Room');
        expect(room.isActive).toBe(false); // Default false applied to existing rows

        const caseDoc = await postUpgPrisma.caseDocument.findFirstOrThrow({
          where: { title: 'Pre Case Doc' },
        });
        expect(caseDoc.releasedAtUtc).toBeNull(); // Default null applied to existing rows

        // B. Verify trg_room_activation trigger functions on upgraded database:
        // Attempting to activate a room with 0 coordinators should fail
        const emptyRoom = await postUpgPrisma.eventRoom.create({
          data: {
            eventId: room.eventId,
            name: 'Empty Room Post-Upgrade',
            isActive: false,
          },
        });

        await expect(
          postUpgPrisma.eventRoom.update({
            where: { id: emptyRoom.id },
            data: { isActive: true },
          })
        ).rejects.toThrow(/cannot be activated: requires exactly 2 designated coordinators/i);

        // Room with 2 coordinators can be activated
        await postUpgPrisma.eventRoom.update({
          where: { id: preUpgradeRoomId },
          data: { isActive: true },
        });
        const activeRoom = await postUpgPrisma.eventRoom.findUniqueOrThrow({
          where: { id: preUpgradeRoomId },
        });
        expect(activeRoom.isActive).toBe(true);

        // C. Verify trg_active_room_coordinator_removal trigger functions:
        // Removing coordinator from active room should fail
        await expect(
          postUpgPrisma.coordinatorAssignment.delete({
            where: {
              roomId_userId: {
                roomId: preUpgradeRoomId,
                userId: preUpgradeCoord1Id,
              },
            },
          })
        ).rejects.toThrow(/Cannot remove coordinator assignment from active room/i);
      } finally {
        await postUpgPrisma.$disconnect();
      }
    });
  });

  describe('OPS-03CLOSE Part 1: Authenticated Manifest Integrity & Tamper Rejection', () => {
    it('fails closed when BACKUP_MANIFEST_SIGNING_KEY is omitted during restoration', async () => {
      const prevKey = process.env.BACKUP_MANIFEST_SIGNING_KEY;
      delete process.env.BACKUP_MANIFEST_SIGNING_KEY;
      try {
        await expect(
          restoreDatabase({
            dumpFilePath: backupDumpPath,
            targetDatabaseUrl: dstDbUrl,
            allowOverwrite: true,
          })
        ).rejects.toThrow(/BACKUP_MANIFEST_SIGNING_KEY.*required/i);
      } finally {
        process.env.BACKUP_MANIFEST_SIGNING_KEY = prevKey;
      }
    });

    it('fails closed when an incorrect signing key is supplied', async () => {
      await expect(
        restoreDatabase({
          dumpFilePath: backupDumpPath,
          targetDatabaseUrl: dstDbUrl,
          signingKey: 'wrong_secret_signing_key_99999',
          allowOverwrite: true,
        })
      ).rejects.toThrow(/Signature mismatch/i);
    });

    it('fails closed when the manifest payload has been altered or tampered with', async () => {
      // Create a tampered copy of the manifest with altered table row counts
      const originalManifest = JSON.parse(fs.readFileSync(backupManifestPath, 'utf8'));
      const tamperedManifest = {
        ...originalManifest,
        tables: { ...originalManifest.tables, User: 9999 },
      };
      const tamperedManifestPath = path.join(path.dirname(backupManifestPath), 'tampered_manifest.json');
      fs.writeFileSync(tamperedManifestPath, JSON.stringify(tamperedManifest, null, 2), 'utf8');

      try {
        await expect(
          restoreDatabase({
            dumpFilePath: backupDumpPath,
            targetDatabaseUrl: dstDbUrl,
            manifestFilePath: tamperedManifestPath,
            allowOverwrite: true,
          })
        ).rejects.toThrow(/Signature mismatch/i);
      } finally {
        if (fs.existsSync(tamperedManifestPath)) fs.unlinkSync(tamperedManifestPath);
      }
    });

    it('fails closed when the backup archive binary itself is tampered with', async () => {
      // Create a corrupted dump file
      const corruptedDumpPath = path.join(path.dirname(backupDumpPath), 'corrupted_backup.dump');
      const dumpBytes = fs.readFileSync(backupDumpPath);
      const tamperedBytes = Buffer.from(dumpBytes);
      tamperedBytes[tamperedBytes.length - 10] ^= 0xff; // flip bits
      fs.writeFileSync(corruptedDumpPath, tamperedBytes);

      try {
        await expect(
          restoreDatabase({
            dumpFilePath: corruptedDumpPath,
            targetDatabaseUrl: dstDbUrl,
            manifestFilePath: backupManifestPath,
            allowOverwrite: true,
          })
        ).rejects.toThrow(/Checksum mismatch/i);
      } finally {
        if (fs.existsSync(corruptedDumpPath)) fs.unlinkSync(corruptedDumpPath);
      }
    });

    it('fails closed when the manifest is malformed or invalid JSON', async () => {
      const malformedManifestPath = path.join(path.dirname(backupManifestPath), 'malformed_manifest.json');
      fs.writeFileSync(malformedManifestPath, '{ invalid json: [unterminated', 'utf8');

      try {
        await expect(
          restoreDatabase({
            dumpFilePath: backupDumpPath,
            targetDatabaseUrl: dstDbUrl,
            manifestFilePath: malformedManifestPath,
            allowOverwrite: true,
          })
        ).rejects.toThrow(/malformed JSON/i);
      } finally {
        if (fs.existsSync(malformedManifestPath)) fs.unlinkSync(malformedManifestPath);
      }
    });

    it('fails closed when storage manifest is tampered with or unsigned', async () => {
      const storageManifestPath = path.join(storageBackupDir, 'storage_manifest.json');
      const originalManifest = JSON.parse(fs.readFileSync(storageManifestPath, 'utf8'));
      const tamperedManifest = {
        ...originalManifest,
        totalBytes: 999999,
      };
      fs.writeFileSync(storageManifestPath, JSON.stringify(tamperedManifest, null, 2), 'utf8');

      try {
        await expect(
          restoreStorage({
            backupDir: storageBackupDir,
            bucketMapping: { [srcAcceptedBucket]: dstAcceptedBucket },
            allowOverwrite: true,
            storageDriver,
          })
        ).rejects.toThrow(/Signature mismatch/i);
      } finally {
        // Restore genuine manifest
        fs.writeFileSync(storageManifestPath, JSON.stringify(originalManifest, null, 2), 'utf8');
      }
    });
  });

  describe('OPS-03CLOSE Part 2: Version-Aware Storage Backup & Historical Recovery', () => {
    it('backs up and restores multiple versions of a single key, recreating complete version stack', async () => {
      // 1. Create disposable versioned source and destination buckets
      await s3Client.send(new CreateBucketCommand({ Bucket: verSrcBucket }));
      await s3Client.send(
        new PutBucketVersioningCommand({
          Bucket: verSrcBucket,
          VersioningConfiguration: { Status: 'Enabled' },
        })
      );

      const testKey = 'documents/versioned_lifecycle.txt';
      const v1Bytes = Buffer.from('Document Version 1 - Preliminary Draft');
      const v2Bytes = Buffer.from('Document Version 2 - Intermediate Revision');
      const v3Bytes = Buffer.from('Document Version 3 - Final Approved Copy');

      const v1Sha = createHash('sha256').update(v1Bytes).digest('hex');
      const v2Sha = createHash('sha256').update(v2Bytes).digest('hex');
      const v3Sha = createHash('sha256').update(v3Bytes).digest('hex');

      // Put 3 versions in chronological order
      await s3Client.send(
        new PutObjectCommand({ Bucket: verSrcBucket, Key: testKey, Body: v1Bytes, ContentType: 'text/plain' })
      );
      await new Promise((r) => setTimeout(r, 20));

      await s3Client.send(
        new PutObjectCommand({ Bucket: verSrcBucket, Key: testKey, Body: v2Bytes, ContentType: 'text/plain' })
      );
      await new Promise((r) => setTimeout(r, 20));

      await s3Client.send(
        new PutObjectCommand({ Bucket: verSrcBucket, Key: testKey, Body: v3Bytes, ContentType: 'text/plain' })
      );

      // Also create an object and delete it to produce a DeleteMarker
      const deletedKey = 'documents/deleted_policy.txt';
      const delBytes = Buffer.from('Archival Policy To Be Deleted');
      await s3Client.send(
        new PutObjectCommand({ Bucket: verSrcBucket, Key: deletedKey, Body: delBytes, ContentType: 'text/plain' })
      );
      await new Promise((r) => setTimeout(r, 20));
      await s3Client.send(
        new DeleteObjectCommand({ Bucket: verSrcBucket, Key: deletedKey })
      );

      // 2. Perform version-aware storage backup
      const backupResult = await createStorageBackup({
        buckets: [verSrcBucket],
        storageDriver,
      });

      expect(backupResult.manifest.totalVersions).toBe(4); // 3 for testKey + 1 for deletedKey
      expect(backupResult.manifest.totalDeleteMarkers).toBe(1);

      const entriesForTestKey = backupResult.manifest.objects.filter((o) => o.key === testKey);
      expect(entriesForTestKey).toHaveLength(3);
      expect(entriesForTestKey[0].versionOrder).toBe(1);
      expect(entriesForTestKey[0].sha256).toBe(v1Sha);
      expect(entriesForTestKey[1].versionOrder).toBe(2);
      expect(entriesForTestKey[1].sha256).toBe(v2Sha);
      expect(entriesForTestKey[2].versionOrder).toBe(3);
      expect(entriesForTestKey[2].sha256).toBe(v3Sha);
      expect(entriesForTestKey[2].isLatest).toBe(true);

      const delMarkerEntry = backupResult.manifest.objects.find(
        (o) => o.key === deletedKey && o.isDeleteMarker
      );
      expect(delMarkerEntry).toBeDefined();
      expect(delMarkerEntry?.isDeleteMarker).toBe(true);

      // 3. Restore into disposable versioned destination bucket
      const report = await restoreStorage({
        backupDir: backupResult.backupDir,
        bucketMapping: { [verSrcBucket]: verDstBucket },
        allowOverwrite: true,
        storageDriver,
      });

      expect(report.success).toBe(true);
      expect(report.totalRestoredVersions).toBe(4);
      expect(report.totalRestoredDeleteMarkers).toBe(1);
      expect(Object.keys(report.versionMapping).length).toBeGreaterThanOrEqual(4);

      // Verify destination version stack via ListObjectVersionsCommand
      const dstVersions = await s3Client.send(
        new ListObjectVersionsCommand({ Bucket: verDstBucket, Prefix: testKey })
      );
      expect(dstVersions.Versions).toHaveLength(3);

      // The latest version in destination should match v3
      const latestVer = dstVersions.Versions?.find((v) => v.IsLatest);
      expect(latestVer).toBeDefined();
      const latestGet = await s3Client.send(
        new GetObjectCommand({ Bucket: verDstBucket, Key: testKey, VersionId: latestVer?.VersionId })
      );
      const latestBytes = Buffer.from(await latestGet.Body!.transformToByteArray());
      expect(latestBytes.toString()).toBe(v3Bytes.toString());

      // The deleted key in destination should have a DeleteMarker at HEAD
      const delCheck = await s3Client.send(
        new ListObjectVersionsCommand({ Bucket: verDstBucket, Prefix: deletedKey })
      );
      expect(delCheck.DeleteMarkers).toHaveLength(1);
      expect(delCheck.DeleteMarkers![0].IsLatest).toBe(true);
      expect(delCheck.Versions).toHaveLength(1); // Historical version preserved

      // Clean up local test backup dir
      fs.rmSync(backupResult.backupDir, { recursive: true, force: true });
    });

    it('safely handles empty storage buckets without errors and produces valid signed manifest', async () => {
      await s3Client.send(new CreateBucketCommand({ Bucket: emptyBucket }));

      const emptyBackup = await createStorageBackup({
        buckets: [emptyBucket],
        storageDriver,
      });

      expect(emptyBackup.manifest.totalObjects).toBe(0);
      expect(emptyBackup.manifest.totalVersions).toBe(0);
      expect(emptyBackup.manifest.totalDeleteMarkers).toBe(0);
      expect(emptyBackup.manifest.totalBytes).toBe(0);
      expect(emptyBackup.manifest.signature).toBeDefined();

      fs.rmSync(emptyBackup.backupDir, { recursive: true, force: true });
    });

    it('fails closed when an archived object version file on disk is corrupted before restore', async () => {
      const corruptTestBackup = await createStorageBackup({
        buckets: [srcAcceptedBucket],
        storageDriver,
      });

      // Find one archived file on disk and alter a byte
      const firstObj = corruptTestBackup.manifest.objects.find((o) => !o.isDeleteMarker);
      expect(firstObj).toBeDefined();
      const localDiskPath = path.join(corruptTestBackup.backupDir, firstObj!.localRelativePath);
      const originalBytes = fs.readFileSync(localDiskPath);
      const alteredBytes = Buffer.from(originalBytes);
      alteredBytes[0] ^= 0xff;
      fs.writeFileSync(localDiskPath, alteredBytes);

      try {
        await expect(
          restoreStorage({
            backupDir: corruptTestBackup.backupDir,
            bucketMapping: { [srcAcceptedBucket]: dstAcceptedBucket },
            allowOverwrite: true,
            storageDriver,
          })
        ).rejects.toThrow(/Corrupted local backup file.*expected hash/i);
      } finally {
        fs.rmSync(corruptTestBackup.backupDir, { recursive: true, force: true });
      }
    });
  });

  describe('OPS-03CLOSE Part 3: Database-Plus-Storage Snapshot Safety & Quiescence Protocol', () => {
    it('blocks upload reservations during active snapshot quiescence with QuiescenceActiveError (503)', async () => {
      SnapshotCoordinator.setInMemoryQuiescence(true);

      const participantCtx: SessionContext = {
        session: {
          id: randomUUID(),
          userId: seededUserId,
          expiresAtUtc: new Date(Date.now() + 86400000),
          ipAddress: '127.0.0.1',
          userAgent: 'TestAgent/1.0',
        },
        user: {
          id: seededUserId,
          username: `participant1_${testRunId}`,
          role: Role.PARTICIPANT,
          fullName: 'Participant One',
          isActive: true,
        },
      };

      try {
        await expect(
          UploadReservationDAL.reserveAttempt(participantCtx, {
            roundId: seededRoundId,
            teamId: seededTeam1Id,
            expectedMimeType: 'application/pdf',
            fileName: 'submission.pdf',
          })
        ).rejects.toThrow(QuiescenceActiveError);
      } finally {
        SnapshotCoordinator.setInMemoryQuiescence(false);
      }
    });

    it('blocks upload finalization during active snapshot quiescence with QuiescenceActiveError (503)', async () => {
      SnapshotCoordinator.setInMemoryQuiescence(true);
      const stateMachine = new UploadStateMachine(storageDriver);

      try {
        await expect(
          stateMachine.finalizeAttempt({
            attemptId: randomUUID(),
            quarantineBucket: srcQuarantineBucket,
            acceptedBucket: srcAcceptedBucket,
            fileName: 'submission.pdf',
            mimeType: 'application/pdf',
          })
        ).rejects.toThrow(QuiescenceActiveError);
      } finally {
        SnapshotCoordinator.setInMemoryQuiescence(false);
      }
    });

    it('creates coordinated snapshot bundle capturing consistent DB and Storage state within managed quiescence', async () => {
      const snapPrisma = new PrismaClient({ datasources: { db: { url: srcDbUrl } } });
      let coordinatedSnapshotDir = '';

      try {
        const snapshot = await createCoordinatedSnapshot({
          databaseUrl: srcDbUrl,
          buckets: [srcAcceptedBucket],
          dbClient: snapPrisma,
        });

        coordinatedSnapshotDir = snapshot.snapshotDir;

        expect(fs.existsSync(snapshot.manifestPath)).toBe(true);
        expect(snapshot.manifest.databaseDumpSha256).toMatch(/^[0-9a-f]{64}$/);
        expect(snapshot.manifest.totalStorageObjects).toBeGreaterThanOrEqual(2);
        expect(snapshot.manifest.signature).toBeDefined();

        // Verify that quiescence mode is now cleanly released after snapshot completion
        const isStillQuiesced = await SnapshotCoordinator.isQuiesced(snapPrisma);
        expect(isStillQuiesced).toBe(false);
      } finally {
        await snapPrisma.$disconnect();
        if (coordinatedSnapshotDir && fs.existsSync(coordinatedSnapshotDir)) {
          fs.rmSync(coordinatedSnapshotDir, { recursive: true, force: true });
        }
      }
    });
  });

  describe('OPS-03CLOSE Part 4: Restore Destination Safety Hardening', () => {
    it('database: rejects restoring over protected databases (commercium, commercium_clean, commercium_test)', async () => {
      for (const protectedDb of ['commercium', 'commercium_clean', 'commercium_test']) {
        await expect(
          restoreDatabase({
            dumpFilePath: backupDumpPath,
            targetDatabaseUrl: `${baseDbHost}/${protectedDb}?schema=public`,
            allowOverwrite: false,
          })
        ).rejects.toThrow(/SAFETY VIOLATION.*protected persistent database/i);
      }
    });

    it('database: rejects restoring into a non-empty target database unless allowOverwrite is true', async () => {
      // dstDbUrl already contains restored tables from previous test
      await expect(
        restoreDatabase({
          dumpFilePath: backupDumpPath,
          targetDatabaseUrl: dstDbUrl,
          allowOverwrite: false,
        })
      ).rejects.toThrow(/SAFETY VIOLATION.*not empty/i);

      // Succeeds when allowOverwrite is true
      const overwriteResult = await restoreDatabase({
        dumpFilePath: backupDumpPath,
        targetDatabaseUrl: dstDbUrl,
        allowOverwrite: true,
      });
      expect(overwriteResult.success).toBe(true);
    });

    it('storage: rejects restoring into protected persistent storage buckets without allowOverwrite', async () => {
      for (const protectedBucket of ['commercium-accepted', 'commercium-quarantine']) {
        await expect(
          restoreStorage({
            backupDir: storageBackupDir,
            bucketMapping: { [srcAcceptedBucket]: protectedBucket },
            allowOverwrite: false,
            storageDriver,
          })
        ).rejects.toThrow(/SAFETY VIOLATION.*protected persistent storage bucket/i);
      }
    });

    it('storage: rejects restoring into a non-empty target bucket unless allowOverwrite is true', async () => {
      // dstAcceptedBucket already contains restored objects from previous test
      await expect(
        restoreStorage({
          backupDir: storageBackupDir,
          bucketMapping: { [srcAcceptedBucket]: dstAcceptedBucket },
          allowOverwrite: false,
          storageDriver,
        })
      ).rejects.toThrow(/SAFETY VIOLATION.*not empty/i);

      // Succeeds when allowOverwrite is true
      const overwriteReport = await restoreStorage({
        backupDir: storageBackupDir,
        bucketMapping: { [srcAcceptedBucket]: dstAcceptedBucket },
        allowOverwrite: true,
        storageDriver,
      });
      expect(overwriteReport.success).toBe(true);
    });
  });
});
