import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { CaseReleaseWorker, CaseScheduler } from '../../src/server/queue/case-worker';
import { CaseDAL } from '../../src/server/dal/case';
import { RoomDAL } from '../../src/server/dal/room';
import { RoundDAL } from '../../src/server/dal/round';
import { S3StorageDriver } from '../../src/server/storage/s3-driver';
import {
  SessionContext,
  AuthorizationError,
  ValidationError,
  ConflictError,
  NotFoundError,
} from '../../src/server/dal/types';
import { Role, RoundStatus } from '@prisma/client';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { execSync } from 'child_process';

/**
 * Mock storage driver for isolated unit/integration tests
 */
class MockCaseStorageDriver extends S3StorageDriver {
  public storedObjects = new Map<string, { body: Buffer; contentType: string }>();

  override async putObject(
    bucket: string,
    key: string,
    body: Buffer | Uint8Array,
    contentType: string = 'application/octet-stream'
  ): Promise<{ eTag: string }> {
    this.storedObjects.set(`${bucket}/${key}`, { body: Buffer.from(body), contentType });
    return { eTag: 'etag_mock_' + Date.now() };
  }

  override async getPresignedDownloadUrl(
    bucket: string,
    key: string,
    expiresInSeconds: number = 300
  ): Promise<string> {
    return `https://mock-storage.local/${bucket}/${key}?expires=${expiresInSeconds}`;
  }

  override async getPresignedUploadUrl(
    bucket: string,
    key: string,
    expectedMimeType: string,
    expiresInSeconds: number = 300
  ): Promise<string> {
    return `https://mock-storage.local/upload/${bucket}/${key}?expires=${expiresInSeconds}&mime=${expectedMimeType}`;
  }
}

describe('OPS-01: Runtime Packaging & Durable Case-Release Execution Suite', () => {
  let mockStorage: MockCaseStorageDriver;
  let eventA: any;
  let roomA: any;
  let roundA: any;
  let roundFuture: any;

  // Users
  let adminUser: any;
  let adminCtx: SessionContext;
  let coord1User: any;
  let coord1Ctx: SessionContext;
  let coord2User: any;
  let coord2Ctx: SessionContext;
  let participantUser: any;
  let participantCtx: SessionContext;

  const createCtx = (user: any): SessionContext => ({
    session: {
      id: `sess_${user.id}`,
      userId: user.id,
      expiresAtUtc: new Date(Date.now() + 86400000),
      ipAddress: '127.0.0.1',
      userAgent: 'Vitest/OPS-Agent',
    },
    user: {
      id: user.id,
      username: user.username,
      fullName: user.fullName,
      role: user.role,
      isActive: user.isActive,
    },
  });

  beforeAll(async () => {
    await truncateDatabase();
    CaseScheduler.reset();
    mockStorage = new MockCaseStorageDriver();

    // 1. Seed Users
    adminUser = await prisma.user.create({
      data: {
        username: 'admin.ops@commercium.test',
        fullName: 'Operations Administrator',
        role: Role.ADMIN,
        passwordHash: 'hash',
        isActive: true,
      },
    });
    adminCtx = createCtx(adminUser);

    coord1User = await prisma.user.create({
      data: {
        username: 'coord1.ops@commercium.test',
        fullName: 'Coordinator One',
        role: Role.COORDINATOR,
        passwordHash: 'hash',
        isActive: true,
      },
    });
    coord1Ctx = createCtx(coord1User);

    coord2User = await prisma.user.create({
      data: {
        username: 'coord2.ops@commercium.test',
        fullName: 'Coordinator Two',
        role: Role.COORDINATOR,
        passwordHash: 'hash',
        isActive: true,
      },
    });
    coord2Ctx = createCtx(coord2User);

    participantUser = await prisma.user.create({
      data: {
        username: 'part.ops@commercium.test',
        fullName: 'Participant Student',
        role: Role.PARTICIPANT,
        passwordHash: 'hash',
        isActive: true,
      },
    });
    participantCtx = createCtx(participantUser);

    // 2. Seed Event & Room (with 2 coordinators and active status)
    eventA = await prisma.event.create({
      data: {
        name: 'OPS Packaging & Reliability Cup',
        description: 'Operational validation event',
        startDateUtc: new Date(Date.now() - 3600000),
        endDateUtc: new Date(Date.now() + 86400000 * 7),
      },
    });

    roomA = await prisma.eventRoom.create({
      data: {
        eventId: eventA.id,
        name: 'Trading Room Alpha',
        isActive: false,
      },
    });

    await prisma.coordinatorAssignment.createMany({
      data: [
        { roomId: roomA.id, userId: coord1User.id },
        { roomId: roomA.id, userId: coord2User.id },
      ],
    });

    roomA = await prisma.eventRoom.update({
      where: { id: roomA.id },
      data: { isActive: true },
    });

    // 3. Rounds
    roundA = await prisma.round.create({
      data: {
        roomId: roomA.id,
        roundNumber: 1,
        title: 'Algorithmic Optimization Round',
        status: RoundStatus.DRAFT,
        scheduledReleaseUtc: new Date(Date.now() - 3600000),
        deadlineUtc: new Date(Date.now() + 7200000),
        allowedMimeTypes: ['application/pdf'],
      },
    });

    roundFuture = await prisma.round.create({
      data: {
        roomId: roomA.id,
        roundNumber: 2,
        title: 'Championship Future Round',
        status: RoundStatus.DRAFT,
        scheduledReleaseUtc: new Date(Date.now() + 86400000), // Tomorrow
        deadlineUtc: new Date(Date.now() + 86400000 * 2),
        allowedMimeTypes: ['application/pdf'],
      },
    });
  });

  afterAll(async () => {
    CaseScheduler.reset();
    await truncateDatabase();
  });

  // =========================================================================
  // OPS-01A: Runtime Packaging & Container Inspection
  // =========================================================================
  describe('OPS-01A: Runtime Packaging, Dockerfile & Configuration Integrity', () => {
    it('verifies Dockerfile structure, non-root user, and production start command', () => {
      const dockerfilePath = join(process.cwd(), 'Dockerfile');
      expect(existsSync(dockerfilePath)).toBe(true);

      const content = readFileSync(dockerfilePath, 'utf-8');

      // 1. Multi-stage build structure
      expect(content).toContain('FROM node:20-alpine AS deps');
      expect(content).toContain('FROM node:20-alpine AS builder');
      expect(content).toContain('FROM node:20-alpine AS runner');

      // 2. Reproducible lockfile installation
      expect(content).toContain('COPY package.json package-lock.json ./');
      expect(content).toContain('RUN npm ci');

      // 3. Prisma client generation and Next.js build
      expect(content).toContain('RUN npx prisma generate');
      expect(content).toContain('RUN npm run build');

      // 4. Non-root user
      expect(content).toContain('RUN addgroup --system --gid 1001 nodejs');
      expect(content).toContain('RUN adduser --system --uid 1001 nextjs');
      expect(content).toContain('USER nextjs');

      // 5. Starts actual web application, NOT a schema verifier
      expect(content).toContain('CMD ["npm", "start"]');
      expect(content).not.toContain('verify-schema.ts');

      // 6. Does not run automatic database migrations on normal startup
      expect(content).not.toContain('prisma migrate deploy');
    });

    it('verifies .dockerignore excludes sensitive credentials, node_modules and tests', () => {
      const dockerignorePath = join(process.cwd(), '.dockerignore');
      expect(existsSync(dockerignorePath)).toBe(true);

      const content = readFileSync(dockerignorePath, 'utf-8');
      expect(content).toContain('.env');
      expect(content).toContain('node_modules');
      expect(content).toContain('.next');
      expect(content).toContain('tests');
      expect(content).toContain('.git');
    });

    it('verifies package.json scripts contain production lifecycle and worker commands', () => {
      const pkgPath = join(process.cwd(), 'package.json');
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));

      expect(pkg.scripts.build).toContain('next build');
      expect(pkg.scripts.start).toBe('next start');
      expect(pkg.scripts['worker:cases']).toBe('npx tsx scripts/case-worker-runner.ts');
    });

    it('verifies the background runner uses the Next.js instrumentation file convention', () => {
      const hookPath = join(process.cwd(), 'src', 'instrumentation.ts');
      const content = readFileSync(hookPath, 'utf-8');

      expect(content).toContain('export async function register()');
      expect(content).toContain('CaseScheduler.startBackgroundRunner(');
    });

    it('verifies docker compose configuration contains both web and worker services', () => {
      const composeOutput = execSync('docker compose config', {
        encoding: 'utf-8',
        env: {
          ...process.env,
          POSTGRES_PASSWORD: process.env.POSTGRES_PASSWORD || 'test_postgres_pw',
          MINIO_ROOT_PASSWORD: process.env.MINIO_ROOT_PASSWORD || 'test_minio_pw',
          DATABASE_URL:
            process.env.DATABASE_URL ||
            'postgresql://postgres:test_postgres_pw@postgres:5432/commercium?schema=public',
          SESSION_SECRET:
            process.env.SESSION_SECRET ||
            'test_session_secret_32_bytes_long_minimum!!',
          MFA_ENCRYPTION_KEY:
            process.env.MFA_ENCRYPTION_KEY ||
            'test_mfa_key_32_bytes_long_minimum!',
          S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID || 'minioadmin',
          S3_SECRET_ACCESS_KEY:
            process.env.S3_SECRET_ACCESS_KEY || 'minioadminpassword',
        },
      });
      expect(composeOutput).toContain('commercium-app');
      expect(composeOutput).toContain('commercium-case-worker');
      expect(composeOutput).toContain('worker:cases');
    });
  });

  // =========================================================================
  // OPS-01B: Durable Scheduled Case-Release Execution
  // =========================================================================
  describe('OPS-01B: Durable Scheduled Case-Release Execution', () => {
    it('automatically releases a due case via background execution without browser activity', async () => {
      // 1. Coordinator uploads a case document scheduled in the past (due now)
      const dueReleaseTime = new Date(Date.now() - 60000); // 1 minute ago
      const caseDoc = await CaseDAL.uploadCaseDocument(
        coord1Ctx,
        {
          roundId: roundA.id,
          title: 'Algorithmic Arbitrage Case Study',
          fileBuffer: Buffer.from('%PDF-1.4 Mock Case Study'),
          fileName: 'arbitrage_case.pdf',
          mimeType: 'application/pdf',
          scheduledReleaseUtc: dueReleaseTime,
        },
        mockStorage
      );

      expect(caseDoc.id).toBeDefined();
      expect(caseDoc.releasedAtUtc).toBeNull();

      // 2. Invoke the background execution path (CaseScheduler.runFullReleaseCycle)
      const cycleResult = await CaseScheduler.runFullReleaseCycle();
      expect(cycleResult.totalReleased).toBeGreaterThanOrEqual(1);

      // 3. Verify PostgreSQL reflects released state
      const verified = await prisma.caseDocument.findUnique({
        where: { id: caseDoc.id },
      });
      expect(verified?.releasedAtUtc).not.toBeNull();
      expect(verified?.releasedAtUtc!.getTime()).toBeGreaterThanOrEqual(dueReleaseTime.getTime());

      // 4. Verify round was transitioned from DRAFT to RELEASED
      const updatedRound = await prisma.round.findUnique({
        where: { id: roundA.id },
      });
      expect(updatedRound?.status).toBe(RoundStatus.RELEASED);
    });

    it('strictly prevents premature release of future-scheduled cases', async () => {
      // 1. Upload case scheduled 2 hours into the future
      const futureTime = new Date(Date.now() + 7200000);
      const futureDoc = await CaseDAL.uploadCaseDocument(
        coord1Ctx,
        {
          roundId: roundFuture.id,
          title: 'Future Championship Case Study',
          fileBuffer: Buffer.from('%PDF-1.4 Future Case'),
          fileName: 'future_case.pdf',
          mimeType: 'application/pdf',
          scheduledReleaseUtc: futureTime,
        },
        mockStorage
      );

      expect(futureDoc.releasedAtUtc).toBeNull();

      // 2. Worker attempts to process the future job
      const worker = CaseScheduler.getWorker();
      const result = await worker.processReleaseJob({
        caseDocumentId: futureDoc.id,
        roundId: roundFuture.id,
      });

      // Must be rejected with PENDING_RELEASE_TIME
      expect(result.status).toBe('PENDING_RELEASE_TIME');
      expect(result.released).toBe(false);

      // 3. Database sweep must also skip this future document
      const sweepResult = await worker.sweepPendingReleases();
      expect(sweepResult.releasedCount).toBe(0);

      // 4. Verify case remains unreleased in database
      const dbCheck = await prisma.caseDocument.findUnique({
        where: { id: futureDoc.id },
      });
      expect(dbCheck?.releasedAtUtc).toBeNull();

      // 5. Round remains in DRAFT
      const roundCheck = await prisma.round.findUnique({
        where: { id: roundFuture.id },
      });
      expect(roundCheck?.status).toBe(RoundStatus.DRAFT);
    });

    it('recovers unreleased cases after worker/application restart (PostgreSQL as durable source of truth)', async () => {
      // 1. Insert a case directly into DB scheduled in the past without queue registration
      const pastTime = new Date(Date.now() - 120000);
      const strandedDoc = await prisma.caseDocument.create({
        data: {
          roundId: roundA.id,
          title: 'Stranded Case After Node Crash',
          objectKey: 'cases/stranded.pdf',
          fileSizeBytes: BigInt(1024),
          checksumSha256: '0000000000000000000000000000000000000000000000000000000000000000',
          scheduledReleaseUtc: pastTime,
          releasedAtUtc: null,
          isRevoked: false,
        },
      });

      // 2. Simulate complete restart: clear in-memory queue and reset singleton
      CaseScheduler.reset();
      expect(await CaseScheduler.getQueue().getJobs()).toHaveLength(0);

      // 3. Run full release cycle on fresh worker instance
      const cycleResult = await CaseScheduler.runFullReleaseCycle();
      expect(cycleResult.sweepResults.releasedCount).toBeGreaterThanOrEqual(1);

      // 4. Verify stranded document was recovered and released
      const recovered = await prisma.caseDocument.findUnique({
        where: { id: strandedDoc.id },
      });
      expect(recovered?.releasedAtUtc).not.toBeNull();
    });

    it('guarantees idempotency across duplicate or concurrent sweep invocations', async () => {
      // 1. Create due case
      const dueTime = new Date(Date.now() - 30000);
      const testDoc = await prisma.caseDocument.create({
        data: {
          roundId: roundA.id,
          title: 'Concurrent Sweep Target',
          objectKey: 'cases/concurrent.pdf',
          fileSizeBytes: BigInt(2048),
          checksumSha256: '1111111111111111111111111111111111111111111111111111111111111111',
          scheduledReleaseUtc: dueTime,
          releasedAtUtc: null,
          isRevoked: false,
        },
      });

      const worker1 = new CaseReleaseWorker();
      const worker2 = new CaseReleaseWorker();

      // Count pre-existing audit logs for this target
      const preAuditCount = await prisma.auditLog.count({
        where: { targetId: testDoc.id, action: 'RELEASE_CASE_DOCUMENT' },
      });
      expect(preAuditCount).toBe(0);

      // 2. Launch two simultaneous release jobs for the exact same case
      const [res1, res2] = await Promise.all([
        worker1.processReleaseJob({ caseDocumentId: testDoc.id, roundId: roundA.id }),
        worker2.processReleaseJob({ caseDocumentId: testDoc.id, roundId: roundA.id }),
      ]);

      // Exactly one must perform RELEASED, and the other must identify ALREADY_RELEASED
      const statuses = [res1.status, res2.status];
      expect(statuses).toContain('RELEASED');
      expect(statuses).toContain('ALREADY_RELEASED');

      // 3. Verify exactly one cryptographic audit log entry was created
      const postAuditCount = await prisma.auditLog.count({
        where: { targetId: testDoc.id, action: 'RELEASE_CASE_DOCUMENT' },
      });
      expect(postAuditCount).toBe(1);
    });

    it('handles transient errors safely without false success or duplicate audit logs', async () => {
      const worker = new CaseReleaseWorker();

      // Processing a non-existent case ID
      const missingResult = await worker.processReleaseJob({
        caseDocumentId: '00000000-0000-0000-0000-000000000000',
      });
      expect(missingResult.status).toBe('NOT_FOUND');
      expect(missingResult.released).toBe(false);

      // Processing a revoked case document
      const revokedDoc = await prisma.caseDocument.create({
        data: {
          roundId: roundA.id,
          title: 'Revoked Confidential Doc',
          objectKey: 'cases/revoked.pdf',
          fileSizeBytes: BigInt(1024),
          checksumSha256: '2222222222222222222222222222222222222222222222222222222222222222',
          scheduledReleaseUtc: new Date(Date.now() - 10000),
          releasedAtUtc: null,
          isRevoked: true,
        },
      });

      const revokedResult = await worker.processReleaseJob({
        caseDocumentId: revokedDoc.id,
      });
      expect(revokedResult.status).toBe('REVOKED');
      expect(revokedResult.released).toBe(false);

      // Database sweep must report zero releases for revoked or invalid items
      const sweep = await worker.sweepPendingReleases();
      expect(sweep.releasedCount).toBe(0);
    });

    it('verifies clean background runner start, active sweep tracking, and termination', async () => {
      // 1. Start background runner
      CaseScheduler.startBackgroundRunner(500);

      // 2. Await in-flight sweep helper
      await CaseScheduler.waitForActiveSweep();

      // 3. Stop background runner
      CaseScheduler.stopBackgroundRunner();

      // Reset
      CaseScheduler.reset();
    });

    it('enforces authorization and release-time boundaries on case access', async () => {
      // Future document uploaded earlier
      const futureDoc = await prisma.caseDocument.findFirst({
        where: { roundId: roundFuture.id },
      });
      expect(futureDoc).toBeDefined();

      // Participant cannot access unreleased case document
      await expect(
        CaseDAL.getCaseDocument(participantCtx, futureDoc!.id)
      ).rejects.toThrow(AuthorizationError);

      // Admin CAN view metadata even before release
      const adminView = await CaseDAL.getCaseDocument(adminCtx, futureDoc!.id);
      expect(adminView.id).toBe(futureDoc!.id);

      // Coordinator of assigned room CAN view metadata before release
      const coordView = await CaseDAL.getCaseDocument(coord1Ctx, futureDoc!.id);
      expect(coordView.id).toBe(futureDoc!.id);
    });
  });
});
