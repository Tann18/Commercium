import { PrismaClient, Role, UploadAttemptStatus } from '@prisma/client';
import { validateTestDatabaseUrl } from '../src/server/db/test-db-guard';
import { S3StorageDriver } from '../src/server/storage/s3-driver';
import { SnapshotCoordinator } from '../src/server/backup/snapshot-coordinator';
import { performance } from 'perf_hooks';
import { randomUUID } from 'crypto';

interface StepTimings {
  authTime: number;
  attemptAccessTime: number;
  quiescenceTime: number;
  phase1LeaseTime: number;
  submissionFetchTime: number;
  minioHeadTime: number;
  minioShaTime: number;
  minioMagicBytesTime: number;
  minioCopyTime: number;
  attemptMetadataTime: number;
  storedProcTime: number;
  minioDeleteTime: number;
  totalTime: number;
}

export async function runDiagnostic(dbUrl: string, concurrency: number = 20) {
  const validated = validateTestDatabaseUrl(dbUrl);
  const prisma = new PrismaClient({
    datasources: { db: { url: validated.connectionUrl } },
  });
  const storageDriver = new S3StorageDriver();
  const quarantineBucket = process.env.S3_QUARANTINE_BUCKET || 'commercium-quarantine';
  const acceptedBucket = process.env.S3_ACCEPTED_BUCKET || 'commercium-accepted';

  console.log(`\n================================================================`);
  console.log(`RUNNING DIAGNOSTIC PROFILING: ${concurrency} Concurrent Finalizations`);
  console.log(`Database: ${validated.databaseName}`);
  console.log(`================================================================`);

  // 1. Fetch round and teams
  const round = await prisma.round.findFirstOrThrow({
    where: { roundNumber: 1 },
  });

  const teams = await prisma.team.findMany({
    where: { roomId: round.roomId },
    take: concurrency,
  });

  // 2. Prepare reservations and upload test binaries to quarantine
  console.log(`Preparing ${teams.length} test uploads in MinIO quarantine...`);
  const dummyPdf = Buffer.from(
    '%PDF-1.4\n1 0 obj\n<< /Title (Diagnostic Test) >>\nendobj\n' +
    'xref\n0 2\n0000000000 65535 f \n0000000010 00000 n \ntrailer\n<< /Size 2 /Root 1 0 R >>\nstartxref\n100\n%%EOF\n' +
    'A'.repeat(1024 * 1024)
  );

  const testAttempts: Array<{
    attemptId: string;
    submissionId: string;
    teamId: string;
    quarantineKey: string;
    userId: string;
  }> = [];

  for (let i = 0; i < teams.length; i++) {
    const team = teams[i];
    const member = await prisma.teamMember.findFirstOrThrow({
      where: { teamId: team.id },
    });

    let sub = await prisma.teamSubmission.findUnique({
      where: { roundId_teamId: { roundId: round.id, teamId: team.id } },
    });
    if (!sub) {
      sub = await prisma.teamSubmission.create({
        data: { roomId: round.roomId, roundId: round.id, teamId: team.id },
      });
    }

    const attemptId = randomUUID();
    const quarantineKey = `quarantine/${round.id}/${team.id}/${attemptId}.bin`;

    await storageDriver.putObject(quarantineBucket, quarantineKey, dummyPdf, 'application/pdf');

    await prisma.uploadAttempt.create({
      data: {
        id: attemptId,
        submissionId: sub.id,
        quarantineKey,
        expectedMimeType: 'application/pdf',
        maxBytes: round.maxFileSizeBytes,
        status: UploadAttemptStatus.RESERVED,
        clientIp: '127.0.0.1',
        expiresAtUtc: new Date(Date.now() + 900000),
      },
    });

    testAttempts.push({
      attemptId,
      submissionId: sub.id,
      teamId: team.id,
      quarantineKey,
      userId: member.userId,
    });
  }

  console.log(`Running concurrent profiled finalization across ${testAttempts.length} workers...`);

  const results: StepTimings[] = [];

  const runWorker = async (item: typeof testAttempts[0]): Promise<StepTimings> => {
    const tStart = performance.now();

    // Step 1: requireAttemptAccess simulation
    const t0 = performance.now();
    const attempt = await prisma.uploadAttempt.findUnique({
      where: { id: item.attemptId },
      include: { submission: { include: { team: true, round: true } } },
    });
    await prisma.teamMember.findFirst({
      where: { teamId: item.teamId, userId: item.userId },
    });
    const authTime = performance.now() - t0;

    // Step 2: assertNotQuiesced
    const tQ = performance.now();
    await SnapshotCoordinator.assertNotQuiesced(prisma);
    const quiescenceTime = performance.now() - tQ;

    // Step 3: Phase 1 Lease Acquisition
    const leaseToken = randomUUID();
    const tL = performance.now();
    const leaseRows = await prisma.$queryRaw<any[]>`
      UPDATE "UploadAttempt"
      SET status = 'VERIFYING'::"UploadAttemptStatus",
          "leaseToken" = ${leaseToken},
          "leaseExpiresAtUtc" = NOW() + INTERVAL '90 seconds'
      WHERE id = ${item.attemptId}
        AND (status IN ('RESERVED'::"UploadAttemptStatus", 'UPLOADING'::"UploadAttemptStatus") AND "expiresAtUtc" > NOW())
      RETURNING id, "submissionId", "quarantineKey", "maxBytes", status, "createdAtUtc", "expiresAtUtc"
    `;
    const phase1LeaseTime = performance.now() - tL;

    // Step 4: Submission fetch
    const tSub = performance.now();
    const submission = await prisma.teamSubmission.findUniqueOrThrow({
      where: { id: item.submissionId },
      include: { round: true },
    });
    const submissionFetchTime = performance.now() - tSub;

    // Step 5: MinIO HeadObject
    const tHead = performance.now();
    const storageObj = await storageDriver.headObject(quarantineBucket, item.quarantineKey);
    const minioHeadTime = performance.now() - tHead;

    // Step 6: MinIO Compute SHA-256
    const tSha = performance.now();
    const verifiedSha256 = await storageDriver.computeObjectSha256(
      quarantineBucket,
      item.quarantineKey,
      storageObj!.versionId
    );
    const minioShaTime = performance.now() - tSha;

    // Step 7: MinIO GetRangedBytes
    const tMagic = performance.now();
    await storageDriver.getRangedBytes(
      quarantineBucket,
      item.quarantineKey,
      storageObj!.versionId,
      0,
      7
    );
    const minioMagicBytesTime = performance.now() - tMagic;

    // Step 8: MinIO CopyObject
    const destKey = `accepted/submissions/${item.submissionId}/${item.attemptId}_${verifiedSha256}.bin`;
    const tCopy = performance.now();
    const copyResult = await storageDriver.copyObject({
      sourceBucket: quarantineBucket,
      sourceKey: item.quarantineKey,
      sourceVersionId: storageObj!.versionId,
      sourceETag: storageObj!.eTag,
      destBucket: acceptedBucket,
      destKey,
    });
    const minioCopyTime = performance.now() - tCopy;

    // Step 9: Attempt metadata update
    const tMeta = performance.now();
    await prisma.uploadAttempt.updateMany({
      where: { id: item.attemptId, leaseToken },
      data: {
        quarantineSourceVersionId: storageObj!.versionId,
        verifiedChecksumSha256: verifiedSha256,
        verifiedSizeBytes: storageObj!.contentLength,
        storageReceiptTimestampUtc: storageObj!.lastModified,
      },
    });
    const attemptMetadataTime = performance.now() - tMeta;

    // Step 10: Phase 3 Stored Procedure commit
    const tProc = performance.now();
    await prisma.$queryRaw`
      SELECT o_version_id, o_version_number, o_version_status, o_is_current
      FROM finalize_submission_attempt(
        ${item.attemptId},
        ${leaseToken},
        ${item.submissionId},
        ${destKey},
        ${copyResult.destVersionId},
        ${'diagnostic.pdf'},
        ${'application/pdf'}
      );
    `;
    const storedProcTime = performance.now() - tProc;

    // Step 11: MinIO Delete Object
    const tDel = performance.now();
    await storageDriver.deleteObject(quarantineBucket, item.quarantineKey);
    const minioDeleteTime = performance.now() - tDel;

    const totalTime = performance.now() - tStart;

    return {
      authTime,
      attemptAccessTime: authTime,
      quiescenceTime,
      phase1LeaseTime,
      submissionFetchTime,
      minioHeadTime,
      minioShaTime,
      minioMagicBytesTime,
      minioCopyTime,
      attemptMetadataTime,
      storedProcTime,
      minioDeleteTime,
      totalTime,
    };
  };

  const workerPromises = testAttempts.map((item) => runWorker(item));
  const stepResults = await Promise.all(workerPromises);

  const getStats = (arr: number[]) => {
    const sorted = [...arr].sort((a, b) => a - b);
    const avg = sorted.reduce((a, b) => a + b, 0) / sorted.length;
    const p50 = sorted[Math.floor(sorted.length * 0.5)];
    const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
    const max = sorted[sorted.length - 1];
    return { avg: avg.toFixed(1), p50: p50.toFixed(1), p95: p95.toFixed(1), max: max.toFixed(1) };
  };

  console.log(`\n================================================================`);
  console.log(`PROFILED STEP BREAKDOWN FOR FINALIZATION (ms):`);
  console.log(`================================================================`);
  const steps: Array<[string, keyof StepTimings]> = [
    ['1. Auth / Access Check', 'authTime'],
    ['2. Quiescence Check', 'quiescenceTime'],
    ['3. Phase 1 Lease Acquisition', 'phase1LeaseTime'],
    ['4. Submission Fetch', 'submissionFetchTime'],
    ['5. MinIO HeadObject', 'minioHeadTime'],
    ['6. MinIO Compute SHA-256', 'minioShaTime'],
    ['7. MinIO Magic Bytes (Ranged)', 'minioMagicBytesTime'],
    ['8. MinIO CopyObject', 'minioCopyTime'],
    ['9. Attempt Metadata Update', 'attemptMetadataTime'],
    ['10. Phase 3 Stored Proc (Lock & Commit)', 'storedProcTime'],
    ['11. MinIO Delete Quarantine', 'minioDeleteTime'],
    ['TOTAL FINALIZATION DURATION', 'totalTime'],
  ];

  for (const [name, key] of steps) {
    const s = getStats(stepResults.map((r) => r[key]));
    console.log(
      `${name.padEnd(42)}: avg=${s.avg.padStart(6)}ms, p50=${s.p50.padStart(6)}ms, p95=${s.p95.padStart(6)}ms, max=${s.max.padStart(6)}ms`
    );
  }
  console.log(`================================================================\n`);

  await prisma.$disconnect();
}

if (require.main === module) {
  const dbUrl = process.env.DATABASE_URL || 'postgresql://ledgermind:ledgermind@localhost:5432/commercium_disposable_diag_01';
  const concurrency = parseInt(process.argv[2] || '20', 10);
  runDiagnostic(dbUrl, concurrency).catch(console.error);
}
