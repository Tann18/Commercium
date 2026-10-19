'use client';

import React, { useState, useEffect } from 'react';

interface VersionItem {
  id: string;
  versionNumber: number;
  fileName: string;
  fileSizeBytes: string;
  mimeType: string;
  checksumSha256: string;
  status: 'ACCEPTED' | 'LATE' | 'SUPERSEDED' | 'REJECTED';
  submittedAtUtc: string;
}

export default function ParticipantClient({ user }: { user?: any }) {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [uploadPhase, setUploadPhase] = useState<string>('');
  const [uploading, setUploading] = useState<boolean>(false);
  const [feedbackMessage, setFeedbackMessage] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);
  const [recoveryAttemptId, setRecoveryAttemptId] = useState<string>('');

  // Mock initial session data (in a real flow, fetched from Server Component or API)
  const teamId = 'team-a01';
  const roundId = 'round-prelim-01';
  const [deadlineUtc] = useState<Date>(new Date(Date.now() + 45 * 60 * 1000));
  const [timeLeft, setTimeLeft] = useState<string>('');

  const [versions, setVersions] = useState<VersionItem[]>([
    {
      id: 'v1',
      versionNumber: 1,
      fileName: 'preliminary_presentation_v1.pdf',
      fileSizeBytes: '2415919',
      mimeType: 'application/pdf',
      checksumSha256: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
      status: 'ACCEPTED',
      submittedAtUtc: new Date(Date.now() - 3600000).toISOString(),
    },
  ]);

  // Live countdown timer to server deadline
  useEffect(() => {
    const timer = setInterval(() => {
      const diff = deadlineUtc.getTime() - Date.now();
      if (diff <= 0) {
        setTimeLeft('DEADLINE REACHED (Grace Period Active)');
      } else {
        const mins = Math.floor(diff / 60000);
        const secs = Math.floor((diff % 60000) / 1000);
        setTimeLeft(`${mins}m ${secs < 10 ? '0' : ''}${secs}s remaining`);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [deadlineUtc]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      setSelectedFile(e.target.files[0]);
      setFeedbackMessage(null);
    }
  };

  const handleUpload = async () => {
    if (!selectedFile) return;

    setUploading(true);
    setUploadProgress(10);
    setUploadPhase('Phase 1: Reserving Upload Lease...');
    setFeedbackMessage(null);

    try {
      // Step 1: Reserve attempt via API
      const resReserve = await fetch('/api/submissions/reserve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          roundId,
          teamId,
          expectedMimeType: selectedFile.type || 'application/pdf',
          fileName: selectedFile.name,
          fileSizeBytes: selectedFile.size,
        }),
      });

      if (!resReserve.ok) {
        const err = await resReserve.json();
        throw new Error(err.error || 'Failed to obtain upload reservation');
      }

      const { attemptId, uploadUrl } = await resReserve.json();
      setRecoveryAttemptId(attemptId);
      setUploadProgress(40);
      setUploadPhase('Phase 2: Streaming Direct-to-S3 Quarantine Storage...');

      // Step 2: Upload direct to S3 Quarantine via Presigned URL
      const resS3 = await fetch(uploadUrl, {
        method: 'PUT',
        headers: {
          'Content-Type': selectedFile.type || 'application/pdf',
        },
        body: selectedFile,
      });

      if (!resS3.ok) {
        throw new Error('S3 direct upload failed during quarantine binary transfer');
      }

      setUploadProgress(80);
      setUploadPhase('Phase 3: Fencing & Database 3-Phase Lease Commit...');

      // Step 3: Finalize attempt with storage verification and PL/pgSQL fence
      const resFinalize = await fetch('/api/submissions/finalize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          attemptId,
          fileName: selectedFile.name,
          mimeType: selectedFile.type || 'application/pdf',
        }),
      });

      const finData = await resFinalize.json();
      if (!resFinalize.ok || finData.error) {
        throw new Error(finData.error || 'Upload rejected during finalization verification');
      }

      setUploadProgress(100);
      setUploadPhase('Complete');
      setFeedbackMessage({
        type: 'success',
        text: `Submission Version #${finData.versionNumber} successfully accepted with status: ${finData.status}!`,
      });

      // Update version table
      setVersions((prev) => [
        {
          id: finData.submissionVersionId,
          versionNumber: finData.versionNumber,
          fileName: selectedFile.name,
          fileSizeBytes: selectedFile.size.toString(),
          mimeType: selectedFile.type || 'application/pdf',
          checksumSha256: 'Verified SHA-256 promoted',
          status: finData.status as any,
          submittedAtUtc: new Date().toISOString(),
        },
        ...prev.map((v) => ({ ...v, status: 'SUPERSEDED' as const })),
      ]);
      setSelectedFile(null);
    } catch (err: any) {
      setFeedbackMessage({
        type: 'error',
        text: err.message || 'An unexpected error occurred during upload',
      });
    } finally {
      setUploading(false);
    }
  };

  const handleRecoveryReconcile = async () => {
    if (!recoveryAttemptId) {
      setFeedbackMessage({ type: 'error', text: 'No recent attempt ID available for recovery' });
      return;
    }

    setUploading(true);
    setUploadPhase('Triggering Disconnected Recovery Lease Reconcile...');
    try {
      const res = await fetch('/api/submissions/reconcile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          attemptId: recoveryAttemptId,
          fileName: 'recovered_submission.pdf',
          mimeType: 'application/pdf',
        }),
      });

      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || 'Recovery failed: attempt ineligible or expired');
      }

      setFeedbackMessage({
        type: 'success',
        text: `Successfully recovered submission Version #${data.versionNumber} (${data.status})!`,
      });
    } catch (err: any) {
      setFeedbackMessage({ type: 'error', text: err.message || 'Recovery failed' });
    } finally {
      setUploading(false);
    }
  };

  return (
    <div style={{ maxWidth: '960px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '24px' }}>
      {/* Top Banner */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#1e293b', padding: '20px 24px', borderRadius: '12px', border: '1px solid #334155' }}>
        <div>
          <span style={{ fontSize: '12px', background: '#0284c7', color: '#fff', padding: '2px 8px', borderRadius: '4px', fontWeight: 'bold' }}>
            PARTICIPANT PORTAL
          </span>
          <h2 style={{ margin: '8px 0 4px 0', fontSize: '22px' }}>Team Alpha (DAL-T01)</h2>
          <p style={{ margin: 0, fontSize: '14px', color: '#94a3b8' }}>Room: Main Auditorium | Round 1: Preliminary Problem Statement</p>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: '13px', color: '#94a3b8' }}>Authoritative Deadline Countdown</div>
          <div style={{ fontSize: '20px', fontWeight: 'bold', color: timeLeft.includes('REACHED') ? '#f43f5e' : '#38bdf8' }}>
            {timeLeft || 'Calculating...'}
          </div>
          <div style={{ fontSize: '12px', color: '#64748b' }}>Includes 5-min grace period buffer</div>
        </div>
      </div>

      {/* Notifications */}
      {feedbackMessage && (
        <div
          style={{
            padding: '16px',
            borderRadius: '8px',
            fontSize: '14px',
            background: feedbackMessage.type === 'success' ? '#064e3b' : feedbackMessage.type === 'error' ? '#7f1d1d' : '#1e293b',
            color: feedbackMessage.type === 'success' ? '#a7f3d0' : feedbackMessage.type === 'error' ? '#fecaca' : '#e2e8f0',
            border: `1px solid ${feedbackMessage.type === 'success' ? '#059669' : feedbackMessage.type === 'error' ? '#dc2626' : '#475569'}`,
          }}
        >
          {feedbackMessage.text}
        </div>
      )}

      {/* Upload Dropzone Card */}
      <div style={{ background: '#1e293b', padding: '28px', borderRadius: '12px', border: '1px solid #334155' }}>
        <h3 style={{ margin: '0 0 12px 0', fontSize: '18px' }}>Direct Storage Upload</h3>
        <p style={{ fontSize: '14px', color: '#94a3b8', margin: '0 0 20px 0' }}>
          Submissions stream directly to encrypted quarantine storage via presigned URLs and are promoted atomically upon validation. Accepted file types: <code>.pdf</code>, <code>.docx</code>, <code>.zip</code> (Max: 50MB).
        </p>

        <div
          style={{
            border: '2px dashed #475569',
            borderRadius: '8px',
            padding: '36px',
            textAlign: 'center',
            backgroundColor: '#0f172a',
            cursor: 'pointer',
            marginBottom: '20px',
          }}
          onClick={() => document.getElementById('file-input')?.click()}
        >
          <input
            id="file-input"
            type="file"
            accept=".pdf,.docx,.zip,application/pdf,application/zip"
            style={{ display: 'none' }}
            onChange={handleFileChange}
          />
          <div style={{ fontSize: '32px', marginBottom: '8px' }}>📁</div>
          {selectedFile ? (
            <div>
              <div style={{ fontWeight: 'bold', color: '#38bdf8', fontSize: '15px' }}>{selectedFile.name}</div>
              <div style={{ fontSize: '13px', color: '#94a3b8' }}>
                {(selectedFile.size / (1024 * 1024)).toFixed(2)} MB | {selectedFile.type || 'application/octet-stream'}
              </div>
            </div>
          ) : (
            <div>
              <div style={{ color: '#cbd5e1', fontSize: '15px', fontWeight: '500' }}>Click to browse or drag file here</div>
              <div style={{ color: '#64748b', fontSize: '13px', marginTop: '4px' }}>PDF or Office documents preferred</div>
            </div>
          )}
        </div>

        {uploading && (
          <div style={{ marginBottom: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', marginBottom: '6px', color: '#38bdf8' }}>
              <span>{uploadPhase}</span>
              <span>{uploadProgress}%</span>
            </div>
            <div style={{ height: '8px', background: '#334155', borderRadius: '4px', overflow: 'hidden' }}>
              <div style={{ width: `${uploadProgress}%`, height: '100%', background: '#38bdf8', transition: 'width 0.3s ease' }} />
            </div>
          </div>
        )}

        <div style={{ display: 'flex', gap: '12px' }}>
          <button
            onClick={handleUpload}
            disabled={!selectedFile || uploading}
            style={{
              padding: '12px 24px',
              borderRadius: '6px',
              border: 'none',
              background: !selectedFile || uploading ? '#475569' : '#0284c7',
              color: '#fff',
              fontWeight: 'bold',
              cursor: !selectedFile || uploading ? 'not-allowed' : 'pointer',
              fontSize: '14px',
            }}
          >
            {uploading ? 'Processing Protocol...' : 'Submit Version to S3'}
          </button>

          {recoveryAttemptId && (
            <button
              onClick={handleRecoveryReconcile}
              disabled={uploading}
              style={{
                padding: '12px 20px',
                borderRadius: '6px',
                border: '1px solid #d97706',
                background: '#451a03',
                color: '#fde68a',
                fontSize: '13px',
                fontWeight: '600',
                cursor: uploading ? 'not-allowed' : 'pointer',
              }}
            >
              🔄 Disconnection Recovery Drill
            </button>
          )}
        </div>
      </div>

      {/* Version History Table */}
      <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
        <h3 style={{ margin: '0 0 16px 0', fontSize: '18px' }}>Monotonic Submission Version History</h3>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', textAlign: 'left' }}>
          <thead>
            <tr style={{ borderBottom: '1px solid #334155', color: '#94a3b8' }}>
              <th style={{ padding: '10px 8px' }}>Version</th>
              <th style={{ padding: '10px 8px' }}>File Name</th>
              <th style={{ padding: '10px 8px' }}>Size</th>
              <th style={{ padding: '10px 8px' }}>SHA-256 Checksum</th>
              <th style={{ padding: '10px 8px' }}>Timeliness Status</th>
              <th style={{ padding: '10px 8px' }}>Submitted At</th>
            </tr>
          </thead>
          <tbody>
            {versions.map((ver) => (
              <tr key={ver.id} style={{ borderBottom: '1px solid #1e293b' }}>
                <td style={{ padding: '12px 8px', fontWeight: 'bold' }}>v{ver.versionNumber}</td>
                <td style={{ padding: '12px 8px', color: '#cbd5e1' }}>{ver.fileName}</td>
                <td style={{ padding: '12px 8px', color: '#94a3b8' }}>{(parseInt(ver.fileSizeBytes) / 1024).toFixed(1)} KB</td>
                <td style={{ padding: '12px 8px', fontFamily: 'monospace', color: '#64748b' }}>
                  {ver.checksumSha256.substring(0, 16)}...
                </td>
                <td style={{ padding: '12px 8px' }}>
                  <span
                    style={{
                      padding: '2px 8px',
                      borderRadius: '4px',
                      fontSize: '11px',
                      fontWeight: 'bold',
                      background:
                        ver.status === 'ACCEPTED'
                          ? '#064e3b'
                          : ver.status === 'LATE'
                          ? '#78350f'
                          : '#334155',
                      color:
                        ver.status === 'ACCEPTED'
                          ? '#a7f3d0'
                          : ver.status === 'LATE'
                          ? '#fde68a'
                          : '#94a3b8',
                    }}
                  >
                    {ver.status}
                  </span>
                </td>
                <td style={{ padding: '12px 8px', color: '#94a3b8' }}>
                  {new Date(ver.submittedAtUtc).toLocaleTimeString()}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
