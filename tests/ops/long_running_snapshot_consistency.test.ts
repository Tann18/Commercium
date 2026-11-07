import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { execSync } from 'child_process';
import { createHash } from 'crypto';
import { PrismaClient, Role, RoundStatus, UploadAttemptStatus } from '@prisma/client';
import {
  S3Client,
  CreateBucketCommand,
  PutBucketVersioningCommand,
  PutObjectCommand,
  DeleteObjectsCommand,
  DeleteBucketCommand,
  ListObjectVersionsCommand,
  ListObjectsV2Command,
  ListObjectsV2CommandOutput,
  GetObjectCommand,
} from '@aws-sdk/client-s3';
import {
  SnapshotCoordinator,
  QuiescenceActiveError,
  QuiescenceLostError,
  QuiescenceAcquisitionError,
  SnapshotBoundaryViolationError,
  QuiescenceSettlingError,
} from '../../src/server/backup/snapshot-coordinator';
import { createCoordinatedSnapshot } from '../../scripts/backup-coordinated';
import { restoreDatabase } from '../../scripts/restore-db';
import { restoreStorage } from '../../scripts/restore-storage';
import { verifyDatabaseInvariants } from '../../scripts/verify-migrations';
import { S3StorageDriver } from '../../src/server/storage/s3-driver';
import { assertApprovedDisposableDatabase } from '../../src/server/db/test-db-guard';
import { UploadStateMachine } from '../../src/server/upload/state-machine';
import { UploadQueueWorker } from '../../src/server/queue/upload-worker';
import { CaseReleaseWorker } from '../../src/server/queue/case-worker';

describe('OPS-03CLOSE-FINAL: Snapshot Consistency Under Long-Running Backups', () => {
  const S3_ENDPOINT = process.env.S3_ENDPOINT || 'http://localhost:9000';
  const S3_REGION = process.env.S3_REGION || 'us-east-1';
  const S3_ACCESS_KEY =
    process.env.S3_ACCESS_KEY_ID || process.env.AWS_ACCESS_KEY_ID || 'minioadmin';
  const S3_SECRET_KEY =
    process.env.S3_SECRET_ACCESS_KEY || process.env.AWS_SECRET_ACCESS_KEY || 'minioadminpassword';

  const testRunId = Date.now().toString();
  const testSigningKey = 'test_snapshot_secret_key_long_running_123';
  process.env.BACKUP_MANIFEST_SIGNING_KEY = testSigningKey;

  const configuredDbUrl =
    process.env.TEST_DATABASE_URL ||
    process.env.DATABASE_URL ||
    'postgresql://ledgermind:ledgermind@localhost:5432/commercium_disposable_ci';
  const parsedDb = new URL(configuredDbUrl);
  const baseDbHost = `${parsedDb.protocol}//${parsedDb.username}${parsedDb.password ? ':' + parsedDb.password : ''}@${parsedDb.host}`;

  // Dedicated disposable test databases
  const srcDbName = `commercium_disp_lr_src_${testRunId}`;
  const dstDbName = `commercium_disp_lr_dst_${testRunId}`;
  const srcDbUrl = `${baseDbHost}/${srcDbName}?schema=public`;
  const dstDbUrl = `${baseDbHost}/${dstDbName}?schema=public`;

  // Dedicated disposable S3 buckets
  const srcAcceptedBucket = `ops03-lr-src-accepted-${testRunId}`;
  const srcQuarantineBucket = `ops03-lr-src-quarantine-${testRunId}`;
  const dstAcceptedBucket = `ops03-lr-dst-accepted-${testRunId}`;

  let s3Client: S3Client;
  let storageDriver: S3StorageDriver;
  let srcPrisma: PrismaClient;

  // Sample data for uploads
  const samplePdf = Buffer.from(
    '%PDF-1.4\n1 0 obj\n<< /Title (Commercium Long-Running Snapshot Verification) >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF'
  );
  const samplePdfSha256 = createHash('sha256').update(samplePdf).digest('hex');

  let testUserId: string;
  let testRoomId: string;
  let testRoundId: string;
  let testTeamId: string;
  let testSubmissionId: string;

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
      // Ignore cleanup error if bucket does not exist
    }
  }

  beforeAll(async () => {
    // 1. Initialize S3 client & driver
    storageDriver = new S3StorageDriver(S3_ENDPOINT, S3_REGION, {
      accessKeyId: S3_ACCESS_KEY,
      secretAccessKey: S3_SECRET_KEY,
    });
    s3Client = storageDriver.getClient();

    // Create buckets
    await s3Client.send(new CreateBucketCommand({ Bucket: srcAcceptedBucket }));
    await s3Client.send(new CreateBucketCommand({ Bucket: srcQuarantineBucket }));
    await s3Client.send(new CreateBucketCommand({ Bucket: dstAcceptedBucket }));

    // Enable versioning on source accepted bucket
    await s3Client.send(
      new PutBucketVersioningCommand({
        Bucket: srcAcceptedBucket,
        VersioningConfiguration: { Status: 'Enabled' },
      })
    );

    // 2. Create disposable source database and apply canonical migrations
    executePsql(`DROP DATABASE IF EXISTS "${srcDbName}";`);
    executePsql(`CREATE DATABASE "${srcDbName}";`);

    execSync(`DATABASE_URL="${srcDbUrl}" npx prisma migrate deploy`, {
      stdio: 'pipe',
      env: { ...process.env, DATABASE_URL: srcDbUrl },
    });

    srcPrisma = new PrismaClient({ datasources: { db: { url: srcDbUrl } } });

    // 3. Seed minimal competition hierarchy (Event, Room with 2 coordinators, Round, Team, Submission)
    const coord1 = await srcPrisma.user.create({
      data: {
        username: `coord1_${testRunId}`,
        passwordHash: 'dummy_hash',
        role: Role.COORDINATOR,
        fullName: 'Coordinator One',
      },
    });
    testUserId = coord1.id;

    const coord2 = await srcPrisma.user.create({
      data: {
        username: `coord2_${testRunId}`,
        passwordHash: 'dummy_hash',
        role: Role.COORDINATOR,
        fullName: 'Coordinator Two',
      },
    });

    const participantUser = await srcPrisma.user.create({
      data: {
        username: `part_${testRunId}`,
        passwordHash: 'dummy_hash',
        role: Role.PARTICIPANT,
        fullName: 'Participant User',
      },
    });

    const event = await srcPrisma.event.create({
      data: {
        name: 'Snapshot Concurrency Championship',
        startDateUtc: new Date(Date.now() - 3600000),
        endDateUtc: new Date(Date.now() + 86400000),
      },
    });

    const room = await srcPrisma.eventRoom.create({
      data: {
        name: 'Snapshot Room Alpha',
        eventId: event.id,
        isActive: false,
      },
    });
    testRoomId = room.id;

    // Assign exactly 2 coordinators to comply with trg_room_activation
    await srcPrisma.coordinatorAssignment.createMany({
      data: [
        { roomId: room.id, userId: coord1.id },
        { roomId: room.id, userId: coord2.id },
      ],
    });

    await srcPrisma.eventRoom.update({
      where: { id: room.id },
      data: { isActive: true },
    });

    const round = await srcPrisma.round.create({
      data: {
        roomId: room.id,
        roundNumber: 1,
        title: 'Round 1: Rapid Upload Rush',
        status: RoundStatus.RELEASED,
        scheduledReleaseUtc: new Date(Date.now() - 1800000),
        deadlineUtc: new Date(Date.now() + 1800000),
        gracePeriodSeconds: 120,
        allowLateSubmissions: false,
        maxFileSizeBytes: BigInt(50 * 1024 * 1024),
        allowedMimeTypes: ['application/pdf'],
      },
    });
    testRoundId = round.id;

    const team = await srcPrisma.team.create({
      data: {
        roomId: room.id,
        teamCode: `TEAM-LR-${testRunId}`,
        teamName: `Team Consistent ${testRunId}`,
      },
    });
    testTeamId = team.id;

    await srcPrisma.teamMember.create({
      data: {
        teamId: team.id,
        userId: participantUser.id,
      },
    });

    const submission = await srcPrisma.teamSubmission.create({
      data: {
        roomId: room.id,
        roundId: round.id,
        teamId: team.id,
      },
    });
    testSubmissionId = submission.id;
  }, 60000);

  afterEach(async () => {
    SnapshotCoordinator.setInMemoryQuiescence(false);
    if (srcPrisma) {
      await srcPrisma.backupQuiescenceLease.deleteMany().catch(() => {});
    }
  });

  afterAll(async () => {
    // Release any leftover quiescence
    await SnapshotCoordinator.exitQuiescence();
    if (srcPrisma) {
      await srcPrisma.$disconnect();
    }

    // Clean up disposable databases
    try {
      executePsql(`DROP DATABASE IF EXISTS "${srcDbName}";`);
      executePsql(`DROP DATABASE IF EXISTS "${dstDbName}";`);
    } catch {
      // Ignore drop error
    }

    // Clean up disposable buckets
    await cleanS3Bucket(srcAcceptedBucket);
    await cleanS3Bucket(srcQuarantineBucket);
    await cleanS3Bucket(dstAcceptedBucket);
  });

  describe('Suite 1: Dedicated Lease Table & Active Heartbeat Renewal', () => {
    it('persists quiescence lease with ownerToken in dedicated _backup_quiescence_lease table', async () => {
      const handle = await SnapshotCoordinator.enterQuiescence({
        dbClient: srcPrisma,
        ttlSeconds: 10,
      });

      try {
        expect(handle.ownerToken).toBeDefined();
        expect(handle.leaseId).toBe('primary_snapshot_lease');

        const rows = await srcPrisma.backupQuiescenceLease.findMany({
          where: { id: handle.leaseId },
        });
        expect(rows.length).toBe(1);
        expect(rows[0].ownerToken).toBe(handle.ownerToken);
        expect(rows[0].leaseExpiresAtUtc.getTime()).toBeGreaterThan(Date.now());

        const isQuiesced = await SnapshotCoordinator.isQuiesced(srcPrisma);
        expect(isQuiesced).toBe(true);

        // Verification call succeeds
        await expect(handle.assertValid()).resolves.toBeUndefined();
      } finally {
        await SnapshotCoordinator.exitQuiescence(handle, srcPrisma);
      }

      const rowsAfter = await srcPrisma.backupQuiescenceLease.findMany();
      expect(rowsAfter.length).toBe(0);
      const isQuiescedAfter = await SnapshotCoordinator.isQuiesced(srcPrisma);
      expect(isQuiescedAfter).toBe(false);
    });

    it('maintains continuous quiescence during backups exceeding initial TTL via active renewal heartbeat', async () => {
      // Configure a very short 2-second TTL with a 400ms renewal heartbeat
      const handle = await SnapshotCoordinator.enterQuiescence({
        dbClient: srcPrisma,
        ttlSeconds: 2,
        heartbeatIntervalMs: 400,
      });

      try {
        // Record initial expiration
        const initial = await srcPrisma.backupQuiescenceLease.findUniqueOrThrow({
          where: { id: handle.leaseId },
        });
        const initialExpires = initial.leaseExpiresAtUtc.getTime();

        // Simulate a long backup phase taking 4.5 seconds (> 2x the 2s initial lease TTL)
        await new Promise((resolve) => setTimeout(resolve, 4500));

        // Lease must STILL be held because the heartbeat renewed it
        const isStillQuiesced = await SnapshotCoordinator.isQuiesced(srcPrisma);
        expect(isStillQuiesced).toBe(true);

        const current = await srcPrisma.backupQuiescenceLease.findUniqueOrThrow({
          where: { id: handle.leaseId },
        });
        expect(current.leaseExpiresAtUtc.getTime()).toBeGreaterThan(initialExpires);
        expect(current.leaseExpiresAtUtc.getTime()).toBeGreaterThan(Date.now());

        // Explicit validity check passes
        await expect(handle.assertValid()).resolves.toBeUndefined();
      } finally {
        await SnapshotCoordinator.exitQuiescence(handle, srcPrisma);
      }
    });
  });

  describe('Suite 2: Competing Coordinators & Rate-Limit Isolation', () => {
    it('rejects a competing coordinator attempting to acquire the same active lease', async () => {
      const handle1 = await SnapshotCoordinator.enterQuiescence({
        dbClient: srcPrisma,
        leaseId: 'contended_lease_alpha',
        ttlSeconds: 15,
      });

      try {
        // Second coordinator attempting to acquire same leaseId must fail with QuiescenceAcquisitionError
        await expect(
          SnapshotCoordinator.enterQuiescence({
            dbClient: srcPrisma,
            leaseId: 'contended_lease_alpha',
            ttlSeconds: 15,
          })
        ).rejects.toThrow(QuiescenceAcquisitionError);
      } finally {
        await SnapshotCoordinator.exitQuiescence(handle1, srcPrisma);
      }

      // After release, a new coordinator can acquire it
      const handle2 = await SnapshotCoordinator.enterQuiescence({
        dbClient: srcPrisma,
        leaseId: 'contended_lease_alpha',
        ttlSeconds: 5,
      });
      expect(handle2.ownerToken).toBeDefined();
      await SnapshotCoordinator.exitQuiescence(handle2, srcPrisma);
    });

    it('proves operator clearing of _security_rate_limits does NOT evict the quiescence lease', async () => {
      const handle = await SnapshotCoordinator.enterQuiescence({
        dbClient: srcPrisma,
        ttlSeconds: 10,
      });

      try {
        // Populate rate limits table and simulate an admin clearing all rate limits
        await srcPrisma.securityRateLimit.create({
          data: {
            key: 'ip:192.168.1.100',
            attempts: 5,
            resetAt: new Date(Date.now() + 60000),
          },
        });

        // Clear rate limits table completely
        await srcPrisma.securityRateLimit.deleteMany();

        // Quiescence lease remains completely intact in dedicated table
        const leaseRow = await srcPrisma.backupQuiescenceLease.findUnique({
          where: { id: handle.leaseId },
        });
        expect(leaseRow).not.toBeNull();
        expect(leaseRow?.ownerToken).toBe(handle.ownerToken);

        await expect(handle.assertValid()).resolves.toBeUndefined();
        expect(await SnapshotCoordinator.isQuiesced(srcPrisma)).toBe(true);
      } finally {
        await SnapshotCoordinator.exitQuiescence(handle, srcPrisma);
      }
    });
  });

  describe('Suite 3: Lease Loss Detection & Fail-Safe Cleanup', () => {
    it('detects lease loss if database lease is stolen or deleted mid-backup and throws QuiescenceLostError', async () => {
      const handle = await SnapshotCoordinator.enterQuiescence({
        dbClient: srcPrisma,
        ttlSeconds: 10,
        heartbeatIntervalMs: 200,
      });

      try {
        // Simulate lease hijack: another process replaces ownerToken
        await srcPrisma.backupQuiescenceLease.update({
          where: { id: handle.leaseId },
          data: { ownerToken: 'stolen_by_competing_process' },
        });

        // Wait for next heartbeat renewal tick
        await new Promise((resolve) => setTimeout(resolve, 500));

        // Assert that assertValid() throws QuiescenceLostError
        await expect(handle.assertValid()).rejects.toThrow(QuiescenceLostError);
      } finally {
        await srcPrisma.backupQuiescenceLease.deleteMany();
        await SnapshotCoordinator.exitQuiescence(handle, srcPrisma);
      }
    });

    it('coordinated backup aborts cleanly and marks manifest incomplete if lease is lost or backup fails', async () => {
      const abortSnapshotDir = path.resolve(process.cwd(), `backups/abort_snap_${testRunId}`);

      await expect(
        createCoordinatedSnapshot({
          databaseUrl: 'postgresql://invalid_host:5432/nonexistent?schema=public',
          buckets: [srcAcceptedBucket],
          outputDir: abortSnapshotDir,
          dbClient: srcPrisma,
          ttlSeconds: 5,
        })
      ).rejects.toThrow();

      // Bundle must have incomplete_snapshot_manifest.json
      const incompleteManifest = path.join(abortSnapshotDir, 'incomplete_snapshot_manifest.json');
      expect(fs.existsSync(incompleteManifest)).toBe(true);

      const markerContent = JSON.parse(fs.readFileSync(incompleteManifest, 'utf8'));
      expect(markerContent.status).toBe('ABORTED');

      // Bundle must NOT have a signed snapshot_manifest.json
      const validManifest = path.join(abortSnapshotDir, 'snapshot_manifest.json');
      expect(fs.existsSync(validManifest)).toBe(false);

      // Clean up
      fs.rmSync(abortSnapshotDir, { recursive: true, force: true });
    });
  });

  describe('Suite 4: In-Flight Upload Settling & Quarantine Isolation', () => {
    it('settle loop waits for in-flight VERIFYING attempts before declaring quiescence', async () => {
      // Seed an in-flight verifying attempt with a short remaining lease
      const inFlightAttempt = await srcPrisma.uploadAttempt.create({
        data: {
          submissionId: testSubmissionId,
          quarantineKey: `quarantine/inflight_${testRunId}.bin`,
          expectedMimeType: 'application/pdf',
          clientIp: '127.0.0.1',
          maxBytes: BigInt(10 * 1024 * 1024),
          status: UploadAttemptStatus.VERIFYING,
          leaseToken: 'inflight_lease_token',
          leaseExpiresAtUtc: new Date(Date.now() + 800), // expires in 800ms
          expiresAtUtc: new Date(Date.now() + 60000),
        },
      });

      // Enter quiescence with settleTimeoutMs: 3000ms
      // The coordinator will poll until the inFlightAttempt lease expires and count drops to 0
      const startTime = Date.now();
      const handle = await SnapshotCoordinator.enterQuiescence({
        dbClient: srcPrisma,
        settleTimeoutMs: 3000,
      });

      const elapsed = Date.now() - startTime;
      expect(elapsed).toBeGreaterThanOrEqual(700); // waited for the 800ms lease to settle

      await SnapshotCoordinator.exitQuiescence(handle, srcPrisma);
      await srcPrisma.uploadAttempt.delete({ where: { id: inFlightAttempt.id } });
    });

    it('quarantine upload via presigned URL is safely isolated: promotion to accepted storage is blocked during quiescence', async () => {
      // 1. Reserve an upload attempt before quiescence (simulating active client)
      const attempt = await srcPrisma.uploadAttempt.create({
        data: {
          submissionId: testSubmissionId,
          quarantineKey: `quarantine/presigned_${testRunId}.pdf`,
          expectedMimeType: 'application/pdf',
          clientIp: '127.0.0.1',
          maxBytes: BigInt(50 * 1024 * 1024),
          status: UploadAttemptStatus.RESERVED,
          expiresAtUtc: new Date(Date.now() + 900000), // 15 min reservation
        },
      });

      // 2. Enter quiescence mode
      const handle = await SnapshotCoordinator.enterQuiescence({
        dbClient: srcPrisma,
        ttlSeconds: 20,
      });

      try {
        // 3. Client writes directly to quarantine using presigned URL during quiescence
        await s3Client.send(
          new PutObjectCommand({
            Bucket: srcQuarantineBucket,
            Key: attempt.quarantineKey,
            Body: samplePdf,
            ContentType: 'application/pdf',
          })
        );

        // Verify object exists in quarantine
        const headQuarantine = await s3Client.send(
          new GetObjectCommand({
            Bucket: srcQuarantineBucket,
            Key: attempt.quarantineKey,
          })
        );
        expect(headQuarantine.ContentLength).toBe(samplePdf.length);

        // 4. Client attempts to finalize upload: state machine MUST block promotion with 503 QuiescenceActiveError
        const stateMachine = new UploadStateMachine(storageDriver, srcPrisma);
        await expect(
          stateMachine.finalizeAttempt({
            attemptId: attempt.id,
            quarantineBucket: srcQuarantineBucket,
            acceptedBucket: srcAcceptedBucket,
            fileName: 'submission.pdf',
            mimeType: 'application/pdf',
          })
        ).rejects.toThrow(QuiescenceActiveError);

        // 5. Verify object did NOT leak into accepted bucket and was NOT committed to DB
        const acceptedObjects = (await s3Client.send(
          new ListObjectsV2Command({
            Bucket: srcAcceptedBucket,
          })
        )) as ListObjectsV2CommandOutput;
        expect(acceptedObjects.KeyCount ?? 0).toBe(0);

        const versionInDb = await srcPrisma.submissionVersion.findFirst({
          where: { submissionId: testSubmissionId },
        });
        expect(versionInDb).toBeNull();
      } finally {
        // 6. Release quiescence
        await SnapshotCoordinator.exitQuiescence(handle, srcPrisma);
      }

      // 7. After quiescence release, the client can finalize successfully
      const stateMachine = new UploadStateMachine(storageDriver, srcPrisma);
      const finalizeResult = await stateMachine.finalizeAttempt({
        attemptId: attempt.id,
        quarantineBucket: srcQuarantineBucket,
        acceptedBucket: srcAcceptedBucket,
        fileName: 'submission.pdf',
        mimeType: 'application/pdf',
      });

      expect(finalizeResult.status).toBe('ACCEPTED');
      expect(finalizeResult.versionNumber).toBe(1);

      // Verify accepted object was created and quarantine was cleaned up
      const acceptedList = (await s3Client.send(
        new ListObjectsV2Command({
          Bucket: srcAcceptedBucket,
        })
      )) as ListObjectsV2CommandOutput;
      expect(acceptedList.KeyCount).toBe(1);
    });
  });

  describe('Suite 5: Background Mutation Workers Protection', () => {
    it('blocks UploadQueueWorker.sweepExpiredAttempts during active quiescence', async () => {
      const handle = await SnapshotCoordinator.enterQuiescence({
        dbClient: srcPrisma,
        ttlSeconds: 10,
      });

      try {
        const worker = new UploadQueueWorker(storageDriver, srcPrisma);
        await expect(worker.sweepExpiredAttempts()).rejects.toThrow(QuiescenceActiveError);
      } finally {
        await SnapshotCoordinator.exitQuiescence(handle, srcPrisma);
      }
    });

    it('defers CaseReleaseWorker.processReleaseJob and sweepPendingReleases during active quiescence', async () => {
      // Seed an unreleased case document
      const caseDoc = await srcPrisma.caseDocument.create({
        data: {
          roundId: testRoundId,
          title: 'Deferred Case Test',
          objectKey: `cases/deferred_${testRunId}.pdf`,
          checksumSha256: samplePdfSha256,
          fileSizeBytes: BigInt(samplePdf.length),
          scheduledReleaseUtc: new Date(Date.now() - 1000), // Due right now
        },
      });

      const handle = await SnapshotCoordinator.enterQuiescence({
        dbClient: srcPrisma,
        ttlSeconds: 10,
      });

      try {
        const worker = new CaseReleaseWorker(undefined, srcPrisma);

        // 1. Single release job is deferred
        const jobResult = await worker.processReleaseJob({
          caseDocumentId: caseDoc.id,
        });
        expect(jobResult.status).toBe('PENDING_RELEASE_TIME');
        expect(jobResult.released).toBe(false);
        expect(jobResult.reason).toContain('quiesced');

        // 2. Scheduler sweep is deferred
        const sweepResult = await worker.sweepPendingReleases();
        expect(sweepResult.releasedCount).toBe(0);
        expect(sweepResult.errors[0]).toContain('quiesced');

        // Verify document remained unreleased in database
        const unreleased = await srcPrisma.caseDocument.findUniqueOrThrow({
          where: { id: caseDoc.id },
        });
        expect(unreleased.releasedAtUtc).toBeNull();
      } finally {
        await SnapshotCoordinator.exitQuiescence(handle, srcPrisma);
      }

      // Cleanup
      await srcPrisma.caseDocument.delete({ where: { id: caseDoc.id } });
    });
  });

  describe('Suite 6: End-to-End Coordinated Snapshot Restoration and Verification', () => {
    let snapshotBundleDir = '';

    it('creates coordinated snapshot bundle capturing consistent DB and Storage state with renewal heartbeat', async () => {
      const result = await createCoordinatedSnapshot({
        databaseUrl: srcDbUrl,
        buckets: [srcAcceptedBucket],
        dbClient: srcPrisma,
        ttlSeconds: 5,
        heartbeatIntervalMs: 500,
      });

      snapshotBundleDir = result.snapshotDir;

      expect(fs.existsSync(result.manifestPath)).toBe(true);
      expect(result.manifest.signature).toBeDefined();
      expect(result.manifest.sourceDatabase).toBe(srcDbName);
      expect(result.manifest.totalStorageObjects).toBeGreaterThanOrEqual(1);
      expect(result.manifest.databaseDumpSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(result.manifest.leaseId).toBe('primary_snapshot_lease');
      expect(result.manifest.ownerToken).toBeDefined();

      // Ensure quiescence is cleanly released upon completion
      const isQuiesced = await SnapshotCoordinator.isQuiesced(srcPrisma);
      expect(isQuiesced).toBe(false);
    });

    it('restores database and storage from coordinated snapshot bundle and verifies all engine invariants', async () => {
      // 1. Create fresh target database
      executePsql(`DROP DATABASE IF EXISTS "${dstDbName}";`);
      executePsql(`CREATE DATABASE "${dstDbName}";`);

      // 2. Restore database from snapshot bundle
      const dbDumpFile = path.join(snapshotBundleDir, 'db/database.dump');
      const dbManifestFile = path.join(snapshotBundleDir, 'db/database_manifest.json');

      const dbRestoreResult = await restoreDatabase({
        targetDatabaseUrl: dstDbUrl,
        dumpFilePath: dbDumpFile,
        manifestFilePath: dbManifestFile,
        signingKey: testSigningKey,
      });
      expect(dbRestoreResult.success).toBe(true);

      // 3. Verify all 17 triggers, 3 routines, 13 check constraints, and audit invariants in target DB
      const dstPrisma = new PrismaClient({ datasources: { db: { url: dstDbUrl } } });
      try {
        await verifyDatabaseInvariants(dstPrisma, `Target DB: ${dstDbName}`);

        // Verify seeded records exist and match
        const restoredTeam = await dstPrisma.team.findUnique({ where: { id: testTeamId } });
        expect(restoredTeam).not.toBeNull();
        expect(restoredTeam?.teamName).toBe(`Team Consistent ${testRunId}`);

        const restoredAttempt = await dstPrisma.uploadAttempt.findFirst({
          where: { submissionId: testSubmissionId, status: 'FINALIZED' },
        });
        expect(restoredAttempt).not.toBeNull();
      } finally {
        await dstPrisma.$disconnect();
      }

      // 4. Restore object storage into target bucket
      const storageBackupDir = path.join(snapshotBundleDir, 'storage');
      const storageRestoreResult = await restoreStorage({
        backupDir: storageBackupDir,
        bucketMapping: { [srcAcceptedBucket]: dstAcceptedBucket },
        signingKey: testSigningKey,
        allowOverwrite: true,
        storageDriver,
      });

      expect(storageRestoreResult.totalRestoredVersions).toBeGreaterThanOrEqual(1);

      // 5. Verify restored storage object matches exact SHA-256
      const targetObjects = (await s3Client.send(
        new ListObjectsV2Command({
          Bucket: dstAcceptedBucket,
        })
      )) as ListObjectsV2CommandOutput;
      expect(targetObjects.KeyCount).toBeGreaterThanOrEqual(1);

      const targetKey = targetObjects.Contents![0].Key!;
      const targetObj = await s3Client.send(
        new GetObjectCommand({
          Bucket: dstAcceptedBucket,
          Key: targetKey,
        })
      );
      const targetBytes = Buffer.from(await targetObj.Body!.transformToByteArray());
      expect(createHash('sha256').update(targetBytes).digest('hex')).toBe(samplePdfSha256);
    });

    it('fails closed when restoring from an aborted/incomplete backup bundle', async () => {
      const brokenBundleDir = path.resolve(process.cwd(), `backups/incomplete_snap_${testRunId}`);
      fs.mkdirSync(brokenBundleDir, { recursive: true });

      // Write incomplete marker instead of signed snapshot_manifest.json
      fs.writeFileSync(
        path.join(brokenBundleDir, 'incomplete_snapshot_manifest.json'),
        JSON.stringify({
          status: 'ABORTED',
          reason: 'LEASE_OWNERSHIP_LOST',
        })
      );

      // Attempting to restore with non-existent or invalid manifest must fail closed
      await expect(
        restoreDatabase({
          targetDatabaseUrl: dstDbUrl,
          dumpFilePath: path.join(brokenBundleDir, 'db/database.dump'),
          manifestFilePath: path.join(brokenBundleDir, 'snapshot_manifest.json'),
          signingKey: testSigningKey,
        })
      ).rejects.toThrow();

      // Cleanup
      fs.rmSync(brokenBundleDir, { recursive: true, force: true });
      if (snapshotBundleDir && fs.existsSync(snapshotBundleDir)) {
        fs.rmSync(snapshotBundleDir, { recursive: true, force: true });
      }
    });
  });

  describe('Suite 7: Real Presigned Upload Boundary & Snapshot Capture Invariants', () => {
    it('aborts coordinated snapshot and fails closed when real presigned PUT races with quarantine backup', async () => {
      // 1. Issue a real presigned quarantine upload URL
      const attemptKey = `quarantine/${testRoundId}/${testTeamId}/presigned_race_${Date.now()}.bin`;
      const presignedUrl = await storageDriver.getPresignedUploadUrl(
        srcQuarantineBucket,
        attemptKey,
        'application/pdf',
        900
      );

      // Create UploadAttempt in RESERVED status
      await srcPrisma.uploadAttempt.create({
        data: {
          submissionId: testSubmissionId,
          quarantineKey: attemptKey,
          expectedMimeType: 'application/pdf',
          maxBytes: BigInt(50 * 1024 * 1024),
          status: UploadAttemptStatus.RESERVED,
          expiresAtUtc: new Date(Date.now() + 900000),
          clientIp: '127.0.0.1',
        },
      });

      const abortSnapshotDir = path.resolve(process.cwd(), `backups/race_snap_${testRunId}`);
      fs.mkdirSync(abortSnapshotDir, { recursive: true });

      // 2. Launch coordinated snapshot including quarantine bucket
      // Concurrently perform the real HTTP PUT to the presigned upload URL
      const snapshotPromise = createCoordinatedSnapshot({
        databaseUrl: srcDbUrl,
        buckets: [srcAcceptedBucket, srcQuarantineBucket],
        outputDir: abortSnapshotDir,
        signingKey: testSigningKey,
        dbClient: srcPrisma,
        ttlSeconds: 15,
      });

      // Execute actual HTTP PUT using presigned URL while snapshot capture is in progress
      await new Promise((resolve) => setTimeout(resolve, 150));
      const putRes = await fetch(presignedUrl, {
        method: 'PUT',
        body: samplePdf,
        headers: { 'Content-Type': 'application/pdf' },
      });
      expect(putRes.status).toBe(200);

      // 3. Snapshot must detect concurrent storage write and abort
      await expect(snapshotPromise).rejects.toThrow(SnapshotBoundaryViolationError);

      // 4. Verify no valid snapshot_manifest.json was published
      expect(fs.existsSync(path.join(abortSnapshotDir, 'snapshot_manifest.json'))).toBe(false);

      // 5. Verify incomplete_snapshot_manifest.json was published with status ABORTED
      const incompleteManifestPath = path.join(abortSnapshotDir, 'incomplete_snapshot_manifest.json');
      expect(fs.existsSync(incompleteManifestPath)).toBe(true);
      const incompleteData = JSON.parse(fs.readFileSync(incompleteManifestPath, 'utf8'));
      expect(incompleteData.status).toBe('ABORTED');
      expect(incompleteData.reason).toBe('SNAPSHOT_BOUNDARY_VIOLATION');

      // 6. Restoration must fail closed
      await expect(
        restoreStorage({
          backupDir: path.join(abortSnapshotDir, 'storage'),
          bucketMapping: { [srcAcceptedBucket]: dstAcceptedBucket },
          signingKey: testSigningKey,
          allowOverwrite: true,
          storageDriver,
        })
      ).rejects.toThrow();

      // Cleanup
      fs.rmSync(abortSnapshotDir, { recursive: true, force: true });
    });

    it('preserves consistency and restorable state when quarantine upload occurs during accepted-storage snapshot', async () => {
      // 1. Issue a real presigned URL
      const attemptKey = `quarantine/${testRoundId}/${testTeamId}/presigned_settle_${Date.now()}.bin`;
      const presignedUrl = await storageDriver.getPresignedUploadUrl(
        srcQuarantineBucket,
        attemptKey,
        'application/pdf',
        900
      );

      const attempt = await srcPrisma.uploadAttempt.create({
        data: {
          submissionId: testSubmissionId,
          quarantineKey: attemptKey,
          expectedMimeType: 'application/pdf',
          maxBytes: BigInt(50 * 1024 * 1024),
          status: UploadAttemptStatus.RESERVED,
          expiresAtUtc: new Date(Date.now() + 900000),
          clientIp: '127.0.0.1',
        },
      });

      // 2. Perform HTTP PUT to quarantine
      const putRes = await fetch(presignedUrl, {
        method: 'PUT',
        body: samplePdf,
        headers: { 'Content-Type': 'application/pdf' },
      });
      expect(putRes.status).toBe(200);

      // 3. Capture coordinated snapshot of persistent accepted state
      const consistentSnapshotDir = path.resolve(process.cwd(), `backups/consistent_snap_${testRunId}`);
      const snapshotResult = await createCoordinatedSnapshot({
        databaseUrl: srcDbUrl,
        buckets: [srcAcceptedBucket],
        outputDir: consistentSnapshotDir,
        signingKey: testSigningKey,
        dbClient: srcPrisma,
        ttlSeconds: 15,
      });

      expect(snapshotResult.manifest.databaseManifestFile).toBeDefined();
      expect(fs.existsSync(path.join(consistentSnapshotDir, 'snapshot_manifest.json'))).toBe(true);

      // 4. Restore database and storage from snapshot into fresh target resources
      const restoredDbResult = await restoreDatabase({
        targetDatabaseUrl: dstDbUrl,
        dumpFilePath: snapshotResult.dbResult.dumpPath,
        manifestFilePath: snapshotResult.dbResult.manifestPath,
        signingKey: testSigningKey,
        allowOverwrite: true,
      });
      expect(restoredDbResult.success).toBe(true);

      const restoredStorageResult = await restoreStorage({
        backupDir: snapshotResult.storageResult.backupDir,
        bucketMapping: { [srcAcceptedBucket]: dstAcceptedBucket },
        signingKey: testSigningKey,
        allowOverwrite: true,
        storageDriver,
      });
      expect(restoredStorageResult.success).toBe(true);

      // 5. Invariant verification on restored database
      const dstPrisma = new PrismaClient({ datasources: { db: { url: dstDbUrl } } });
      try {
        await verifyDatabaseInvariants(dstPrisma, `Target DB: ${dstDbName}`);
      } finally {
        await dstPrisma.$disconnect();
      }

      // 6. Finalize attempt now that quiescence is released
      const stateMachine = new UploadStateMachine(storageDriver, srcPrisma);
      const finalizeRes = await stateMachine.finalizeAttempt({
        attemptId: attempt.id,
        quarantineBucket: srcQuarantineBucket,
        acceptedBucket: srcAcceptedBucket,
        fileName: 'solution.pdf',
        mimeType: 'application/pdf',
      });
      expect(finalizeRes.status).toBe('ACCEPTED');

      // Cleanup
      fs.rmSync(consistentSnapshotDir, { recursive: true, force: true });
    });

    it('rejects entering quiescence under strictSettling when unexpired upload reservations exist', async () => {
      // Seed active unexpired reservation
      const attemptKey = `quarantine/${testRoundId}/${testTeamId}/strict_${Date.now()}.bin`;
      await srcPrisma.uploadAttempt.create({
        data: {
          submissionId: testSubmissionId,
          quarantineKey: attemptKey,
          expectedMimeType: 'application/pdf',
          maxBytes: BigInt(50 * 1024 * 1024),
          status: UploadAttemptStatus.RESERVED,
          expiresAtUtc: new Date(Date.now() + 600000), // 10 minutes in future
          clientIp: '127.0.0.1',
        },
      });

      // With strictSettling: true, enterQuiescence must throw QuiescenceSettlingError
      await expect(
        SnapshotCoordinator.enterQuiescence({
          dbClient: srcPrisma,
          strictSettling: true,
          settleTimeoutMs: 500,
        })
      ).rejects.toThrow(QuiescenceSettlingError);
    });
  });
});
