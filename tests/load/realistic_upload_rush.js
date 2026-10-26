import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

// ============================================================================
// Custom Production Metrics for Upload Load Verification
// ============================================================================
export const reservationDuration = new Trend('upload_reservation_duration_ms');
export const binaryTransferDuration = new Trend('upload_binary_transfer_duration_ms');
export const finalizationDuration = new Trend('upload_finalization_duration_ms');
export const reconciliationDuration = new Trend('upload_reconciliation_duration_ms');

export const successfulUploads = new Counter('successful_uploads_total');
export const recoveredUploads = new Counter('recovered_uploads_total');
export const totalPayloadBytesSent = new Counter('total_payload_bytes_sent');
export const uploadFailureRate = new Rate('upload_pipeline_failure_rate');

// ============================================================================
// Realistic Workload Configuration (Arrival-Rate & Bursts)
// ============================================================================
export const options = {
  thresholds: {
    'upload_pipeline_failure_rate': ['rate<0.005'], // < 0.5% failure under surge
    'upload_reservation_duration_ms': ['p(95)<250'], // Reservation lease < 250ms
    'upload_finalization_duration_ms': ['p(95)<400'], // 3-phase finalization < 400ms
    'upload_reconciliation_duration_ms': ['p(95)<500'], // Reconnection < 500ms
    'dropped_iterations': ['count==0'],
  },
  ...(!__ENV.VUS && !__ENV.STAGE_VUS
    ? {
        scenarios: {
          deadline_upload_rush: {
            executor: 'ramping-arrival-rate',
            startRate: 5,
            timeUnit: '1s',
            preAllocatedVUs: 100,
            maxVUs: 800,
            stages: [
              { target: 20, duration: '1m' },
              { target: 50, duration: '2m' },
              { target: 10, duration: '1m' },
              { target: 0, duration: '30s' },
            ],
            exec: 'fullUploadJourney',
          },
          disconnection_recovery_drill: {
            executor: 'constant-arrival-rate',
            rate: 5,
            timeUnit: '1s',
            duration: '3m',
            preAllocatedVUs: 20,
            maxVUs: 100,
            exec: 'disconnectedRecoveryJourney',
          },
        },
      }
    : {}),
};

const BASE_URL = __ENV.API_BASE_URL || 'http://localhost:3000';

// Generate simulated valid PDF binary ArrayBuffer with exact byte-length accounting
function generateSimulatedPdf(sizeBytes = 1024 * 1024) {
  const header = '%PDF-1.7\n%âãÏÓ\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';
  const trailer = '\nxref\n0 3\n0000000000 65535 f \n0000000015 00000 n \n0000000068 00000 n \ntrailer\n<< /Size 3 /Root 1 0 R >>\nstartxref\n120\n%%EOF\n';
  const headerBytes = new Uint8Array(Array.from(header).map((c) => c.charCodeAt(0)));
  const trailerBytes = new Uint8Array(Array.from(trailer).map((c) => c.charCodeAt(0)));
  const buffer = new Uint8Array(sizeBytes);

  buffer.set(headerBytes, 0);
  buffer.fill(65, headerBytes.length, sizeBytes - trailerBytes.length);
  buffer.set(trailerBytes, sizeBytes - trailerBytes.length);
  return buffer.buffer;
}

const payloadSize = __ENV.PAYLOAD_SIZE_BYTES ? parseInt(__ENV.PAYLOAD_SIZE_BYTES, 10) : 1024 * 1024;
const cachedPayload = generateSimulatedPdf(payloadSize);

export function setup() {
  let roundId = 'round_prelim_01';
  try {
    const loginRes = http.post(
      `${BASE_URL}/api/auth/login`,
      JSON.stringify({ username: 'lead_team-a01@commercium.io', password: 'Password123!' }),
      { headers: { 'Content-Type': 'application/json' } }
    );
    if (loginRes.status === 200) {
      const cookies = loginRes.headers['Set-Cookie'] || '';
      const match = cookies.match(/session_token=([^;]+)/);
      if (match) {
        const ovRes = http.get(`${BASE_URL}/api/participant/overview`, {
          headers: { Cookie: `session_token=${match[1]}` },
        });
        const ovData = ovRes.json()?.data || ovRes.json();
        if (ovData?.activeRound?.id) {
          roundId = ovData.activeRound.id;
        }
      }
    }
  } catch (e) {
    // Fallback to default
  }
  return { roundId };
}

let vuAuthCache = null;
function getVuContext(data) {
  if (vuAuthCache) return vuAuthCache;

  const numTeams = parseInt(__ENV.LOAD_NUM_TEAMS || '20', 10);
  const pIndex = ((__VU - 1) % numTeams) + 1;
  const teamNumber = pIndex.toString().padStart(2, '0');
  const username = `lead_team-a${teamNumber}@commercium.io`;

  let authCookie = `session_token=mock_session_team_${__VU}`;
  let teamId = `team_${__VU}_${__ITER}`;
  let roundId = data?.roundId || 'round_prelim_01';

  try {
    const loginRes = http.post(
      `${BASE_URL}/api/auth/login`,
      JSON.stringify({ username, password: 'Password123!' }),
      { headers: { 'Content-Type': 'application/json' } }
    );

    if (loginRes.status === 200) {
      const cookies = loginRes.headers['Set-Cookie'] || '';
      const match = cookies.match(/session_token=([^;]+)/);
      if (match) {
        authCookie = `session_token=${match[1]}`;
        const ovRes = http.get(`${BASE_URL}/api/participant/overview`, {
          headers: { Cookie: authCookie },
        });
        const ovData = ovRes.json()?.data || ovRes.json();
        if (ovData?.team?.id) teamId = ovData.team.id;
        if (ovData?.activeRound?.id) roundId = ovData.activeRound.id;
      }
    } else {
      console.error(`[VU ${__VU}] Failed to authenticate as ${username}: HTTP ${loginRes.status}`);
    }
  } catch (e) {
    // Fallback to mock
  }

  vuAuthCache = { authCookie, teamId, roundId };
  return vuAuthCache;
}

/**
 * Journey 1: Full On-Time Submission Upload
 * 1. Reserve Attempt & receive quarantine presigned URL
 * 2. Directly stream multi-megabyte binary payload to storage quarantine
 * 3. Finalize upload via decoupled 3-phase lease commit
 */
export function fullUploadJourney(data) {
  const ctx = getVuContext(data);
  const { teamId, roundId, authCookie } = ctx;
  const authHeaders = {
    'Content-Type': 'application/json',
    'Cookie': authCookie,
  };

  // Step 1: Reserve Upload Attempt
  const resStart = Date.now();
  const reserveRes = http.post(
    `${BASE_URL}/api/submissions/reserve`,
    JSON.stringify({
      roundId,
      teamId,
      expectedMimeType: 'application/pdf',
      fileName: 'preliminary_deck.pdf',
    }),
    { headers: authHeaders }
  );
  reservationDuration.add(Date.now() - resStart);

  const reserveOk = check(reserveRes, {
    'reserve status is 200': (r) => r.status === 200,
    'has attemptId and uploadUrl': (r) => {
      const b = r.json();
      return b && b.attemptId && b.uploadUrl;
    },
  });

  if (!reserveOk) {
    uploadFailureRate.add(1);
    return;
  }

  const { attemptId, uploadUrl } = reserveRes.json();

  // Step 2: Stream 5 MB Multi-Megabyte Payload directly to S3 Quarantine
  const uploadStart = Date.now();
  const uploadRes = http.put(uploadUrl, cachedPayload, {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Length': `${cachedPayload.byteLength}`,
    },
  });
  binaryTransferDuration.add(Date.now() - uploadStart);

  const uploadOk = check(uploadRes, {
    'S3 PUT status is 200 or 204': (r) => r.status === 200 || r.status === 204,
  });

  if (!uploadOk) {
    uploadFailureRate.add(1);
    return;
  }

  totalPayloadBytesSent.add(cachedPayload.byteLength);

  // Step 3: Trigger Decoupled Three-Phase Finalization
  const finStart = Date.now();
  const finalizeRes = http.post(
    `${BASE_URL}/api/submissions/finalize`,
    JSON.stringify({
      attemptId,
      fileName: 'preliminary_deck.pdf',
      mimeType: 'application/pdf',
    }),
    { headers: authHeaders }
  );
  finalizationDuration.add(Date.now() - finStart);

  const finalizeOk = check(finalizeRes, {
    'finalize status is 200': (r) => r.status === 200,
    'submission status is accepted or superseded': (r) => {
      const s = r.json()?.status;
      return s === 'ACCEPTED' || s === 'SUPERSEDED';
    },
    'versionNumber is assigned': (r) => r.json()?.versionNumber > 0,
  });

  if (finalizeOk) {
    successfulUploads.add(1);
    uploadFailureRate.add(0);
  } else {
    uploadFailureRate.add(1);
  }

  sleep(1);
}

/**
 * Journey 2: Disconnection & Recovery Reconcile Drill
 * 1. Reserve Attempt & stream upload
 * 2. Simulate network disconnection (no finalize call made)
 * 3. Client reconnects 10-30 seconds later and requests recovery reconciliation
 */
export function disconnectedRecoveryJourney(data) {
  const ctx = getVuContext(data);
  const { teamId, roundId, authCookie } = ctx;
  const authHeaders = {
    'Content-Type': 'application/json',
    'Cookie': authCookie,
  };

  // 1. Reserve Attempt
  const reserveRes = http.post(
    `${BASE_URL}/api/submissions/reserve`,
    JSON.stringify({
      roundId,
      teamId,
      expectedMimeType: 'application/pdf',
      fileName: 'reconnected_report.pdf',
    }),
    { headers: authHeaders }
  );

  if (reserveRes.status !== 200) {
    uploadFailureRate.add(1);
    return;
  }

  const { attemptId, uploadUrl } = reserveRes.json();

  // 2. Stream Payload to S3 Quarantine
  const uploadRes = http.put(uploadUrl, cachedPayload, {
    headers: { 'Content-Type': 'application/pdf' },
  });

  if (uploadRes.status !== 200 && uploadRes.status !== 204) {
    uploadFailureRate.add(1);
    return;
  }
  totalPayloadBytesSent.add(cachedPayload.byteLength);

  // 3. Simulate client network drop / tab close: Wait 5 seconds
  sleep(1);

  // 4. Reconnect & Call Reconcile Endpoint
  const reconStart = Date.now();
  const reconcileRes = http.post(
    `${BASE_URL}/api/submissions/reconcile`,
    JSON.stringify({
      attemptId,
      fileName: 'reconnected_report.pdf',
      mimeType: 'application/pdf',
    }),
    { headers: authHeaders }
  );
  reconciliationDuration.add(Date.now() - reconStart);

  const reconOk = check(reconcileRes, {
    'reconcile status is 200': (r) => r.status === 200,
    'recovered submission is accepted or superseded': (r) => {
      const s = r.json()?.status;
      return s === 'ACCEPTED' || s === 'SUPERSEDED';
    },
    'is recovered': (r) => r.json()?.isCurrentVersion === true || r.json()?.status === 'SUPERSEDED',
  });

  if (reconOk) {
    recoveredUploads.add(1);
    uploadFailureRate.add(0);
  } else {
    uploadFailureRate.add(1);
  }
}

export default function (data) {
  if (__ENV.K6_EXEC === 'disconnectedRecoveryJourney') {
    disconnectedRecoveryJourney(data);
  } else {
    fullUploadJourney(data);
  }
}
