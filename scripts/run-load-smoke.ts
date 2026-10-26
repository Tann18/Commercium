import { S3StorageDriver } from '../src/server/storage/s3-driver';
import { validateTestDatabaseUrl } from '../src/server/db/test-db-guard';

export interface LatencyStats {
  count: number;
  min: number;
  max: number;
  avg: number;
  p50: number;
  p90: number;
  p95: number;
  p99: number;
}

function calculatePercentiles(durations: number[]): LatencyStats {
  if (durations.length === 0) {
    return { count: 0, min: 0, max: 0, avg: 0, p50: 0, p90: 0, p95: 0, p99: 0 };
  }
  const sorted = [...durations].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const getP = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];

  return {
    count: sorted.length,
    min: Math.round(sorted[0]),
    max: Math.round(sorted[sorted.length - 1]),
    avg: Math.round(sum / sorted.length),
    p50: Math.round(getP(50)),
    p90: Math.round(getP(90)),
    p95: Math.round(getP(95)),
    p99: Math.round(getP(99)),
  };
}

// Generate valid synthetic PDF binary (1 MiB)
function generateSyntheticPdf(sizeBytes = 1024 * 1024): Buffer {
  const header = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Title (Synthetic Load Test Document) >>\nendobj\n');
  const trailer = Buffer.from('\nxref\n0 2\n0000000000 65535 f \n0000000010 00000 n \ntrailer\n<< /Size 2 /Root 1 0 R >>\nstartxref\n100\n%%EOF\n');
  const body = Buffer.alloc(sizeBytes - header.length - trailer.length, 0x41);
  return Buffer.concat([header, body, trailer]);
}

export async function runLoadSmokeTest(options?: {
  baseUrl?: string;
  concurrency?: number;
  iterationsPerWorker?: number;
  databaseUrl?: string;
}) {
  const baseUrl = options?.baseUrl || 'http://localhost:3006';
  const concurrency = options?.concurrency || 5;
  const iterations = options?.iterationsPerWorker || 4;
  const dbUrl = options?.databaseUrl || process.env.DATABASE_URL;

  // Validate isolated target database
  if (dbUrl) {
    const validated = validateTestDatabaseUrl(dbUrl);
    console.log(`[Load-Smoke] Validated target database: ${validated.databaseName}`);
  }

  console.log(`================================================================`);
  console.log(`COMMERCIUM STAGED LOAD & SMOKE HARNESS`);
  console.log(`Target Base URL:       ${baseUrl}`);
  console.log(`Concurrency (Workers): ${concurrency}`);
  console.log(`Iterations / Worker:   ${iterations}`);
  console.log(`Total Workload Runs:   ${concurrency * iterations}`);
  console.log(`================================================================\n`);

  const metrics = {
    authDurations: [] as number[],
    overviewDurations: [] as number[],
    announcementDurations: [] as number[],
    coordTrackerDurations: [] as number[],
    reserveDurations: [] as number[],
    s3UploadDurations: [] as number[],
    finalizeDurations: [] as number[],
    telemetryDurations: [] as number[],
    totalRequests: 0,
    successfulRequests: 0,
    failedRequests: 0,
  };

  const syntheticPdf = generateSyntheticPdf(1024 * 1024);

  // Authenticate coordinator session for coordinator tracker checks
  let coordCookie = '';
  try {
    const coordLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'coord1@commercium.io', password: 'Password123!' }),
    });
    const cookies = (coordLogin.headers as any).getSetCookie
      ? (coordLogin.headers as any).getSetCookie().join('; ')
      : coordLogin.headers.get('set-cookie') || '';
    const match = cookies.match(/session_token=([^;]+)/);
    if (match) coordCookie = `session_token=${match[1]}`;
  } catch (err: any) {
    console.warn(`[Load-Smoke] Coordinator login warning: ${err.message}`);
  }

  const startTime = Date.now();

  // Worker task execution
  const workerPromises: Promise<void>[] = [];

  for (let workerId = 1; workerId <= concurrency; workerId++) {
    const numTeams = parseInt(process.env.SEED_TEAMS_COUNT || '20', 10);
    const pIndex = ((workerId - 1) % numTeams) + 1;
    const teamNumber = pIndex.toString().padStart(2, '0');
    const username = `lead_team-a${teamNumber}@commercium.io`;

    workerPromises.push(
      (async () => {
        for (let iter = 1; iter <= iterations; iter++) {
          try {
            // 1. Authenticate Participant
            const t0 = Date.now();
            const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ username, password: 'Password123!' }),
            });
            metrics.authDurations.push(Date.now() - t0);
            metrics.totalRequests++;

            if (!loginRes.ok) {
              metrics.failedRequests++;
              console.warn(`[Load-Smoke] Login failed (${loginRes.status}) for ${username}`);
              continue;
            }
            metrics.successfulRequests++;

            const resCookies = (loginRes.headers as any).getSetCookie
              ? (loginRes.headers as any).getSetCookie().join('; ')
              : loginRes.headers.get('set-cookie') || '';
            const tokenMatch = resCookies.match(/session_token=([^;]+)/);
            if (!tokenMatch) {
              metrics.failedRequests++;
              console.warn(`[Load-Smoke] Cookie tokenMatch failed for ${username}`);
              continue;
            }
            const authCookie = `session_token=${tokenMatch[1]}`;

            // 2. Fetch Participant Overview
            const t1 = Date.now();
            const ovRes = await fetch(`${baseUrl}/api/participant/overview`, {
              headers: { Cookie: authCookie },
            });
            metrics.overviewDurations.push(Date.now() - t1);
            metrics.totalRequests++;
            if (ovRes.ok) {
              metrics.successfulRequests++;
            } else {
              metrics.failedRequests++;
              console.warn(`[Load-Smoke] Overview failed (${ovRes.status})`);
            }

            const ovData = await ovRes.json().catch(() => ({}));
            const payload = ovData?.data || ovData;
            const activeRoundId = payload?.activeRound?.id;
            const teamId = payload?.team?.id;

            // 3. Fetch Announcements
            const t2 = Date.now();
            const annRes = await fetch(`${baseUrl}/api/participant/announcements`, {
              headers: { Cookie: authCookie },
            });
            metrics.announcementDurations.push(Date.now() - t2);
            metrics.totalRequests++;
            if (annRes.ok) {
              metrics.successfulRequests++;
            } else {
              metrics.failedRequests++;
              console.warn(`[Load-Smoke] Announcements failed (${annRes.status})`);
            }

            // 4. Coordinator Submissions Tracker
            if (coordCookie && activeRoundId) {
              const tCoord = Date.now();
              const coordRes = await fetch(
                `${baseUrl}/api/coordinator/submissions?roundId=${activeRoundId}&page=1&limit=10`,
                { headers: { Cookie: coordCookie } }
              );
              metrics.coordTrackerDurations.push(Date.now() - tCoord);
              metrics.totalRequests++;
              if (coordRes.ok) {
                metrics.successfulRequests++;
              } else {
                metrics.failedRequests++;
                console.warn(`[Load-Smoke] Coordinator tracker failed (${coordRes.status})`);
              }
            }

            // 5. Submit Non-Punitive Browser Telemetry
            if (activeRoundId) {
              const tTel = Date.now();
              const telRes = await fetch(`${baseUrl}/api/participant/telemetry`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Cookie: authCookie },
                body: JSON.stringify({
                  roundId: activeRoundId,
                  eventType: 'WINDOW_BLUR',
                  durationMs: 1500,
                  clientNonce: `nonce_load_${workerId}_${iter}_${Date.now()}`,
                }),
              });
              metrics.telemetryDurations.push(Date.now() - tTel);
              metrics.totalRequests++;
              if (telRes.ok) {
                metrics.successfulRequests++;
              } else {
                metrics.failedRequests++;
                console.warn(`[Load-Smoke] Telemetry failed (${telRes.status})`);
              }
            }

            // 6. Three-Phase Upload Protocol (Phase 1: Reserve)
            if (activeRoundId && teamId) {
              const tRes = Date.now();
              const reserveRes = await fetch(`${baseUrl}/api/submissions/reserve`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Cookie: authCookie },
                body: JSON.stringify({
                  roundId: activeRoundId,
                  teamId,
                  fileName: `worker_${workerId}_iter_${iter}.pdf`,
                  expectedMimeType: 'application/pdf',
                  fileSizeBytes: syntheticPdf.length,
                }),
              });
              metrics.reserveDurations.push(Date.now() - tRes);
              metrics.totalRequests++;

              if (!reserveRes.ok) {
                metrics.failedRequests++;
                console.warn(`[Load-Smoke] Reserve failed (${reserveRes.status})`);
                continue;
              }
              metrics.successfulRequests++;

              const reserveData = await reserveRes.json();
              const { attemptId, uploadUrl } = reserveData;

              // Phase 2: Direct Out-of-Band S3 Upload
              if (uploadUrl) {
                const tS3 = Date.now();
                const s3Res = await fetch(uploadUrl, {
                  method: 'PUT',
                  headers: {
                    'Content-Type': 'application/pdf',
                    'Content-Length': syntheticPdf.length.toString(),
                  },
                  body: new Uint8Array(syntheticPdf),
                });
                metrics.s3UploadDurations.push(Date.now() - tS3);
                metrics.totalRequests++;

                if (!s3Res.ok) {
                  metrics.failedRequests++;
                  console.warn(`[Load-Smoke] S3 PUT failed (${s3Res.status})`);
                  continue;
                }
                metrics.successfulRequests++;

                // Phase 3: Finalize Upload
                const tFin = Date.now();
                const finRes = await fetch(`${baseUrl}/api/submissions/finalize`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', Cookie: authCookie },
                  body: JSON.stringify({
                    attemptId,
                    fileName: `worker_${workerId}_iter_${iter}.pdf`,
                    mimeType: 'application/pdf',
                  }),
                });
                metrics.finalizeDurations.push(Date.now() - tFin);
                metrics.totalRequests++;

                if (finRes.ok) {
                  metrics.successfulRequests++;
                } else {
                  metrics.failedRequests++;
                  const errText = await finRes.text().catch(() => '');
                  console.warn(`[Load-Smoke] Finalize failed (${finRes.status}): ${errText}`);
                }
              }
            }
          } catch (err: any) {
            metrics.failedRequests++;
            console.error(`[Worker ${workerId}] Request error:`, err.message);
          }
        }
      })()
    );
  }

  await Promise.all(workerPromises);

  const totalTimeSeconds = (Date.now() - startTime) / 1000;
  const overallThroughput = Math.round((metrics.totalRequests / totalTimeSeconds) * 10) / 10;
  const failureRatePercent =
    metrics.totalRequests > 0
      ? Math.round((metrics.failedRequests / metrics.totalRequests) * 10000) / 100
      : 0;

  const authStats = calculatePercentiles(metrics.authDurations);
  const overviewStats = calculatePercentiles(metrics.overviewDurations);
  const reserveStats = calculatePercentiles(metrics.reserveDurations);
  const s3Stats = calculatePercentiles(metrics.s3UploadDurations);
  const finalizeStats = calculatePercentiles(metrics.finalizeDurations);
  const coordStats = calculatePercentiles(metrics.coordTrackerDurations);
  const telStats = calculatePercentiles(metrics.telemetryDurations);

  console.log(`\n================================================================`);
  console.log(`MEASURED LOAD & SMOKE TEST RESULTS`);
  console.log(`================================================================`);
  console.log(`Duration:              ${totalTimeSeconds.toFixed(2)}s`);
  console.log(`Total Requests:        ${metrics.totalRequests}`);
  console.log(`Successful Requests:   ${metrics.successfulRequests}`);
  console.log(`Failed Requests:       ${metrics.failedRequests}`);
  console.log(`Measured Throughput:   ${overallThroughput} req/s`);
  console.log(`Measured Failure Rate: ${failureRatePercent}%`);
  console.log(`----------------------------------------------------------------`);
  console.log(`Operation Latencies (ms):`);
  console.log(`  Auth Login:           p50=${authStats.p50}ms, p90=${authStats.p90}ms, p95=${authStats.p95}ms, p99=${authStats.p99}ms (avg=${authStats.avg}ms)`);
  console.log(`  Participant Overview: p50=${overviewStats.p50}ms, p90=${overviewStats.p90}ms, p95=${overviewStats.p95}ms, p99=${overviewStats.p99}ms (avg=${overviewStats.avg}ms)`);
  console.log(`  Coordinator Tracker:  p50=${coordStats.p50}ms, p90=${coordStats.p90}ms, p95=${coordStats.p95}ms, p99=${coordStats.p99}ms (avg=${coordStats.avg}ms)`);
  console.log(`  Telemetry Submit:     p50=${telStats.p50}ms, p90=${telStats.p90}ms, p95=${telStats.p95}ms, p99=${telStats.p99}ms (avg=${telStats.avg}ms)`);
  console.log(`  Phase 1 Reserve:      p50=${reserveStats.p50}ms, p90=${reserveStats.p90}ms, p95=${reserveStats.p95}ms, p99=${reserveStats.p99}ms (avg=${reserveStats.avg}ms)`);
  console.log(`  Phase 2 S3 Binary:    p50=${s3Stats.p50}ms, p90=${s3Stats.p90}ms, p95=${s3Stats.p95}ms, p99=${s3Stats.p99}ms (avg=${s3Stats.avg}ms)`);
  console.log(`  Phase 3 Finalization: p50=${finalizeStats.p50}ms, p90=${finalizeStats.p90}ms, p95=${finalizeStats.p95}ms, p99=${finalizeStats.p99}ms (avg=${finalizeStats.avg}ms)`);
  console.log(`================================================================`);
  console.log(`\nComparison to Documented Production Acceptance Targets:`);
  console.log(`  • Failure Rate Target:      < 0.5%  | Measured: ${failureRatePercent}% (${failureRatePercent <= 0.5 ? 'PASS' : 'FAIL'})`);
  console.log(`  • Phase 1 Lease p(95):      < 250ms | Measured: ${reserveStats.p95}ms (${reserveStats.p95 < 250 ? 'PASS' : 'FAIL'})`);
  console.log(`  • Phase 3 Finalize p(95):   < 400ms | Measured: ${finalizeStats.p95}ms (${finalizeStats.p95 < 400 ? 'PASS' : 'FAIL'})`);
  console.log(`  • Dropped Iterations:       count=0 | Measured: ${metrics.failedRequests} (${metrics.failedRequests === 0 ? 'PASS' : 'FAIL'})`);
  console.log(`================================================================\n`);

  return {
    metrics,
    stats: {
      auth: authStats,
      overview: overviewStats,
      coord: coordStats,
      reserve: reserveStats,
      s3: s3Stats,
      finalize: finalizeStats,
    },
    overallThroughput,
    failureRatePercent,
  };
}

if (require.main === module) {
  runLoadSmokeTest().catch((err) => {
    console.error('Fatal load test error:', err);
    process.exit(1);
  });
}
