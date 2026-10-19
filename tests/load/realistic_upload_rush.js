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
  scenarios: {
    // Scenario 1: Normal Deadline Rush (300 to 1,000 participants uploading)
    deadline_upload_rush: {
      executor: 'ramping-arrival-rate',
      startRate: 5,
      timeUnit: '1s',
      preAllocatedVUs: 100,
      maxVUs: 800,
      stages: [
        { target: 20, duration: '1m' },  // Ramp to 20 uploads/sec
        { target: 50, duration: '2m' },  // Peak rush: 50 concurrent uploads/sec
        { target: 10, duration: '1m' },  // Taper down
        { target: 0, duration: '30s' },
      ],
      exec: 'fullUploadJourney',
    },
    // Scenario 2: Disconnection & Recovery Drill (Simulates reconnecting teams)
    disconnection_recovery_drill: {
      executor: 'constant-arrival-rate',
      rate: 5, // 5 recoveries per second
      timeUnit: '1s',
      duration: '3m',
      preAllocatedVUs: 20,
      maxVUs: 100,
      exec: 'disconnectedRecoveryJourney',
    },
  },
  thresholds: {
    'upload_pipeline_failure_rate': ['rate<0.005'], // < 0.5% failure under surge
    'upload_reservation_duration_ms': ['p(95)<250'], // Reservation lease < 250ms
    'upload_finalization_duration_ms': ['p(95)<400'], // 3-phase finalization < 400ms
    'upload_reconciliation_duration_ms': ['p(95)<500'], // Reconnection < 500ms
    'dropped_iterations': ['count==0'],
  },
};

const BASE_URL = __ENV.API_BASE_URL || 'http://localhost:3000';

// Generate simulated valid PDF binary ArrayBuffer with exact byte-length accounting
function generateSimulatedPdf(sizeBytes = 5 * 1024 * 1024) {
  const header = '%PDF-1.7\n%âãÏÓ\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';
  const trailer = '\nxref\n0 3\n0000000000 65535 f \n0000000015 00000 n \n0000000068 00000 n \ntrailer\n<< /Size 3 /Root 1 0 R >>\nstartxref\n120\n%%EOF\n';
  const headerBytes = new Uint8Array(Array.from(header).map(c => c.charCodeAt(0)));
  const trailerBytes = new Uint8Array(Array.from(trailer).map(c => c.charCodeAt(0)));
  const buffer = new Uint8Array(sizeBytes);
  
  buffer.set(headerBytes, 0);
  buffer.fill(65, headerBytes.length, sizeBytes - trailerBytes.length);
  buffer.set(trailerBytes, sizeBytes - trailerBytes.length);
  return buffer.buffer;
}

const cachedPayload = generateSimulatedPdf(5 * 1024 * 1024); // 5 MiB binary buffer (exact byte length: 5242880 bytes)

/**
 * Journey 1: Full On-Time Submission Upload
 * 1. Reserve Attempt & receive quarantine presigned URL
 * 2. Directly stream multi-megabyte binary payload to storage quarantine
 * 3. Finalize upload via decoupled 3-phase lease commit
 */
export function fullUploadJourney() {
  const teamId = `team_${__VU}_${__ITER}`;
  const roundId = 'round_prelim_01';
  const authHeaders = {
    'Content-Type': 'application/json',
    'Cookie': `session_token=mock_session_team_${__VU}`,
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
    'submission status is ACCEPTED': (r) => r.json()?.status === 'ACCEPTED',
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
export function disconnectedRecoveryJourney() {
  const teamId = `team_reconnect_${__VU}_${__ITER}`;
  const roundId = 'round_prelim_01';
  const authHeaders = {
    'Content-Type': 'application/json',
    'Cookie': `session_token=mock_session_recon_${__VU}`,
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
  sleep(5);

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
    'recovered submission is accepted': (r) => r.json()?.status === 'ACCEPTED',
    'is recovered': (r) => r.json()?.isCurrentVersion === true,
  });

  if (reconOk) {
    recoveredUploads.add(1);
    uploadFailureRate.add(0);
  } else {
    uploadFailureRate.add(1);
  }
}
