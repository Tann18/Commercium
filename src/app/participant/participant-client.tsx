'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  getParticipantOverviewAction,
  getParticipantRoundsAction,
  getParticipantSubmissionHistoryAction,
} from '@/app/actions/participant';
import { getCaseDownloadUrlAction } from '@/app/actions/case';
import {
  reserveUploadAction,
  finalizeUploadAction,
  getSubmissionVersionDownloadUrlAction,
} from '@/app/actions/submissions';
import { listParticipantAnnouncementsAction } from '@/app/actions/announcements';
import { ParticipantOverview } from '@/server/dal/participant';
import { ParticipantAnnouncementItem } from '@/server/dal/announcement';

interface CaseDocumentItem {
  id: string;
  roundId: string;
  title: string;
  fileSizeBytes: string;
  checksumSha256: string;
  scheduledReleaseUtc: Date | string;
}

interface ParticipantRound {
  id: string;
  roomId: string;
  roundNumber: number;
  title: string;
  description: string | null;
  status: string;
  scheduledReleaseUtc: Date | string;
  deadlineUtc: Date | string;
  gracePeriodSeconds: number;
  allowLateSubmissions: boolean;
  maxFileSizeBytes: string;
  allowedMimeTypes: string[];
  monitoringEnabled?: boolean;
  monitoringThreshold?: number;
  caseDocuments: CaseDocumentItem[];
}

interface SubmissionVersionItem {
  id: string;
  versionNumber: number;
  fileName: string;
  fileSizeBytes: string;
  mimeType: string;
  checksumSha256: string;
  status: string;
  submittedAtUtc: Date | string;
}

interface SubmissionHistoryData {
  submissionId: string;
  currentVersionId: string | null;
  currentVersion: any | null;
  versions: SubmissionVersionItem[];
  recentAttempts: any[];
}

function formatBytes(bytesStr: string | number): string {
  const bytes = typeof bytesStr === 'string' ? parseInt(bytesStr, 10) : bytesStr;
  if (isNaN(bytes) || bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${(bytes / Math.pow(k, i)).toFixed(2)} ${sizes[i]}`;
}

export default function ParticipantClient({ user }: { user?: any }) {
  // 1. Workspace State
  const [overview, setOverview] = useState<ParticipantOverview | null>(null);
  const [rounds, setRounds] = useState<ParticipantRound[]>([]);
  const [selectedRoundId, setSelectedRoundId] = useState<string>('');
  const [submissionHistory, setSubmissionHistory] = useState<SubmissionHistoryData | null>(null);
  const [loadingOverview, setLoadingOverview] = useState<boolean>(true);
  const [loadingHistory, setLoadingHistory] = useState<boolean>(false);
  const [currentTimeMs, setCurrentTimeMs] = useState<number>(Date.now());

  // 2. Upload State
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadPhase, setUploadPhase] = useState<
    'idle' | 'reserving' | 'uploading' | 'verifying' | 'finalizing' | 'success' | 'error'
  >('idle');
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [uploadStatusText, setUploadStatusText] = useState<string>('');
  const [recoveryAttemptId, setRecoveryAttemptId] = useState<string>('');
  const [isRecovering, setIsRecovering] = useState<boolean>(false);

  // 3. UI State
  const [notification, setNotification] = useState<{
    type: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);
  const [downloadingCaseId, setDownloadingCaseId] = useState<string | null>(null);
  const [downloadingVersionId, setDownloadingVersionId] = useState<string | null>(null);

  // 4. Announcements State
  const [announcements, setAnnouncements] = useState<ParticipantAnnouncementItem[]>([]);
  const [loadingAnnouncements, setLoadingAnnouncements] = useState<boolean>(false);
  const [showArchivedAnnouncements, setShowArchivedAnnouncements] = useState<boolean>(false);

  const loadAnnouncements = useCallback(async (includeArchived: boolean = false) => {
    setLoadingAnnouncements(true);
    try {
      const res = await listParticipantAnnouncementsAction({ includeArchived });
      if (res.success && res.data) {
        setAnnouncements(res.data);
      }
    } catch {
      // Graceful fallback
    } finally {
      setLoadingAnnouncements(false);
    }
  }, []);

  useEffect(() => {
    loadAnnouncements(showArchivedAnnouncements);
  }, [showArchivedAnnouncements, loadAnnouncements]);

  // Live timer interval
  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentTimeMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  // Fetch submission history for a round
  const loadSubmissionHistory = useCallback(async (roundId: string) => {
    if (!roundId) return;
    setLoadingHistory(true);
    try {
      const res = await getParticipantSubmissionHistoryAction(roundId);
      if (res.success && res.data) {
        setSubmissionHistory(res.data as any);
      } else {
        setSubmissionHistory(null);
      }
    } catch {
      setSubmissionHistory(null);
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  // Fetch participant overview and rounds on mount
  const loadWorkspace = useCallback(async () => {
    setLoadingOverview(true);
    setNotification(null);
    try {
      const [overviewRes, roundsRes] = await Promise.all([
        getParticipantOverviewAction(),
        getParticipantRoundsAction(),
      ]);

      if (!overviewRes.success || !overviewRes.data) {
        setNotification({
          type: 'error',
          message: overviewRes.error || 'Unable to load participant workspace',
        });
        setLoadingOverview(false);
        return;
      }

      const ov = overviewRes.data as ParticipantOverview;
      setOverview(ov);

      let rList: ParticipantRound[] = [];
      if (roundsRes.success && roundsRes.data) {
        rList = roundsRes.data as ParticipantRound[];
        setRounds(rList);
      }

      // Determine initial round: active round or first available round
      const initialRoundId = ov.activeRound?.id || (rList.length > 0 ? rList[0].id : '');
      setSelectedRoundId(initialRoundId);

      if (initialRoundId) {
        await loadSubmissionHistory(initialRoundId);
      }
      await loadAnnouncements(showArchivedAnnouncements);
    } catch (err: any) {
      setNotification({
        type: 'error',
        message: err.message || 'An unexpected error occurred while loading workspace',
      });
    } finally {
      setLoadingOverview(false);
    }
  }, [loadSubmissionHistory, loadAnnouncements, showArchivedAnnouncements]);

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  // Handle round tab change
  const handleSelectRound = async (roundId: string) => {
    setSelectedRoundId(roundId);
    setSelectedFile(null);
    setUploadPhase('idle');
    setUploadProgress(0);
    setUploadStatusText('');
    setNotification(null);
    await loadSubmissionHistory(roundId);
  };

  // Resolve currently selected round
  const currentRound = useMemo(() => {
    if (!selectedRoundId) return overview?.activeRound || null;
    return rounds.find((r) => r.id === selectedRoundId) || overview?.activeRound || null;
  }, [selectedRoundId, rounds, overview]);

  // Resolve case documents for current round
  const currentCases = useMemo<CaseDocumentItem[]>(() => {
    const roundWithCases = rounds.find((r) => r.id === selectedRoundId);
    if (roundWithCases && roundWithCases.caseDocuments) {
      return roundWithCases.caseDocuments;
    }
    if (overview?.releasedCases) {
      return overview.releasedCases.filter(
        (c) => !selectedRoundId || c.roundId === selectedRoundId
      );
    }
    return [];
  }, [selectedRoundId, rounds, overview]);

  // Activity monitoring telemetry references
  const hiddenStartRef = useRef<number | null>(null);
  const lastEventTsRef = useRef<Record<string, number>>({});

  // Browser activity telemetry tracking (Transparent Advisory Monitoring)
  useEffect(() => {
    if (!currentRound || !currentRound.monitoringEnabled || currentRound.status !== 'RELEASED') {
      return;
    }

    const roundId = currentRound.id;
    let isMounted = true;

    const sendEvent = async (eventType: string, durationMs?: number) => {
      const now = Date.now();
      const last = lastEventTsRef.current[eventType] || 0;
      if (now - last < 300) return;
      lastEventTsRef.current[eventType] = now;

      try {
        const nonce = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${now}-${Math.random()}`;
        await fetch('/api/participant/telemetry', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            roundId,
            eventType,
            durationMs: durationMs ?? null,
            clientTimestamp: new Date().toISOString(),
            clientNonce: nonce,
          }),
        });
      } catch {
        // Silently ignore network/telemetry errors to ensure uninterrupted participant experience
      }
    };

    const handleVisibilityChange = () => {
      if (!isMounted) return;
      if (document.visibilityState === 'hidden') {
        hiddenStartRef.current = Date.now();
        sendEvent('VISIBILITY_HIDDEN');
      } else if (document.visibilityState === 'visible') {
        let dur: number | undefined;
        if (hiddenStartRef.current) {
          dur = Date.now() - hiddenStartRef.current;
          hiddenStartRef.current = null;
        }
        sendEvent('VISIBILITY_VISIBLE', dur);
      }
    };

    const handleBlur = () => {
      if (!isMounted) return;
      sendEvent('WINDOW_BLUR');
    };

    const handleFocus = () => {
      if (!isMounted) return;
      sendEvent('WINDOW_FOCUS');
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('blur', handleBlur);
    window.addEventListener('focus', handleFocus);

    return () => {
      isMounted = false;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('focus', handleFocus);
    };
  }, [currentRound?.id, currentRound?.monitoringEnabled, currentRound?.status]);

  // Authoritative countdown derived from current round
  const countdown = useMemo(() => {
    if (!currentRound || !currentRound.deadlineUtc) {
      return { text: 'No active deadline', status: 'unknown', canSubmit: false };
    }

    const deadlineMs = new Date(currentRound.deadlineUtc).getTime();
    const gracePeriodMs = (currentRound.gracePeriodSeconds || 0) * 1000;
    const cutoffMs = deadlineMs + gracePeriodMs;
    const isReleased = currentRound.status === 'RELEASED';

    if (!isReleased) {
      return {
        text: `Round Status: ${currentRound.status.replace(/_/g, ' ')}`,
        status: 'closed',
        canSubmit: false,
      };
    }

    if (currentTimeMs < deadlineMs) {
      const diffMs = deadlineMs - currentTimeMs;
      const hours = Math.floor(diffMs / 3600000);
      const mins = Math.floor((diffMs % 3600000) / 60000);
      const secs = Math.floor((diffMs % 60000) / 1000);
      return {
        text: `${hours > 0 ? `${hours}h ` : ''}${mins}m ${secs < 10 ? '0' : ''}${secs}s remaining`,
        status: 'open',
        canSubmit: true,
      };
    }

    if (currentTimeMs <= cutoffMs) {
      const graceDiffSecs = Math.max(0, Math.floor((cutoffMs - currentTimeMs) / 1000));
      return {
        text: `GRACE PERIOD: ${graceDiffSecs}s buffer remaining`,
        status: 'grace',
        canSubmit: true,
      };
    }

    if (currentRound.allowLateSubmissions) {
      return {
        text: 'Deadline passed — Late submissions accepted',
        status: 'late',
        canSubmit: true,
      };
    }

    return {
      text: 'Submission window closed',
      status: 'closed',
      canSubmit: false,
    };
  }, [currentRound, currentTimeMs]);

  // File selection validation
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const file = e.target.files[0];
      setNotification(null);

      // Validate against current round constraints
      if (currentRound) {
        const maxBytes = parseInt(currentRound.maxFileSizeBytes, 10);
        if (!isNaN(maxBytes) && file.size > maxBytes) {
          setNotification({
            type: 'error',
            message: `Selected file (${formatBytes(file.size)}) exceeds round limit of ${formatBytes(maxBytes)}`,
          });
          return;
        }

        if (currentRound.allowedMimeTypes && currentRound.allowedMimeTypes.length > 0) {
          const mimeMatch = currentRound.allowedMimeTypes.some(
            (m) =>
              m === file.type ||
              (m.includes('/') && file.type.startsWith(m.split('/')[0])) ||
              file.name.toLowerCase().endsWith(m.replace('*', ''))
          );
          if (!mimeMatch && file.type) {
            setNotification({
              type: 'error',
              message: `MIME type '${file.type}' is not allowed for this round. Allowed: ${currentRound.allowedMimeTypes.join(', ')}`,
            });
            return;
          }
        }
      }

      setSelectedFile(file);
      setUploadPhase('idle');
      setUploadProgress(0);
      setUploadStatusText('');
    }
  };

  // Case document download handler
  const handleDownloadCase = async (caseId: string, title: string) => {
    setDownloadingCaseId(caseId);
    try {
      const res = await getCaseDownloadUrlAction(caseId);
      if (res.success && res.data?.downloadUrl) {
        window.open(res.data.downloadUrl, '_blank', 'noopener,noreferrer');
      } else {
        setNotification({
          type: 'error',
          message: res.error || `Failed to download case document '${title}'`,
        });
      }
    } catch (err: any) {
      setNotification({
        type: 'error',
        message: err.message || `Failed to download case document '${title}'`,
      });
    } finally {
      setDownloadingCaseId(null);
    }
  };

  // Submission version download handler
  const handleDownloadVersion = async (versionId: string, fileName: string) => {
    setDownloadingVersionId(versionId);
    try {
      const res = await getSubmissionVersionDownloadUrlAction(versionId);
      if (res.success && res.data?.downloadUrl) {
        window.open(res.data.downloadUrl, '_blank', 'noopener,noreferrer');
      } else {
        setNotification({
          type: 'error',
          message: res.error || `Failed to download submission file '${fileName}'`,
        });
      }
    } catch (err: any) {
      setNotification({
        type: 'error',
        message: err.message || `Failed to download submission file '${fileName}'`,
      });
    } finally {
      setDownloadingVersionId(null);
    }
  };

  // 3-Phase Upload Workflow
  const handleUpload = async () => {
    if (!selectedFile || !currentRound) return;

    if (!countdown.canSubmit) {
      setNotification({
        type: 'error',
        message: 'Submissions are currently closed for this round.',
      });
      return;
    }

    setUploadPhase('reserving');
    setUploadProgress(15);
    setUploadStatusText('Phase 1: Reserving Upload Lease...');
    setNotification(null);

    let attemptId = '';

    try {
      // Phase 1: Reserve attempt via Server Action
      const reserveRes = await reserveUploadAction({
        roundId: currentRound.id,
        fileName: selectedFile.name,
        fileSizeBytes: selectedFile.size,
        expectedMimeType: selectedFile.type || 'application/octet-stream',
      });

      if (!reserveRes.success || !reserveRes.data) {
        throw new Error(reserveRes.error || 'Failed to acquire upload lease from server');
      }

      attemptId = reserveRes.data.attemptId;
      setRecoveryAttemptId(attemptId);
      const uploadUrl = reserveRes.data.uploadUrl;

      // Phase 2: Direct-to-S3 Quarantine Streaming with real progress
      setUploadPhase('uploading');
      setUploadProgress(35);
      setUploadStatusText('Phase 2: Streaming Direct-to-S3 Quarantine Storage...');

      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('PUT', uploadUrl, true);
        if (selectedFile.type) {
          xhr.setRequestHeader('Content-Type', selectedFile.type);
        }

        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable) {
            // Map 0-100% upload to 35-85% overall progress
            const pct = Math.round(35 + (event.loaded / event.total) * 50);
            setUploadProgress(pct);
          }
        };

        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve();
          } else {
            reject(
              new Error(
                `Direct quarantine transfer failed with HTTP status ${xhr.status} (${xhr.statusText || 'Upload Error'})`
              )
            );
          }
        };

        xhr.onerror = () => {
          reject(new Error('Network error occurred during direct storage transfer'));
        };

        xhr.send(selectedFile);
      });

      // Phase 3: S3 Verification, SHA-256 promotion & PL/pgSQL fence
      setUploadPhase('verifying');
      setUploadProgress(90);
      setUploadStatusText('Phase 3: Storage Verification & PL/pgSQL Atomic Lease Commit...');

      const finalizeRes = await finalizeUploadAction({
        attemptId,
        fileName: selectedFile.name,
        mimeType: selectedFile.type || 'application/octet-stream',
      });

      if (!finalizeRes.success || !finalizeRes.data) {
        throw new Error(
          finalizeRes.error || 'Finalization rejected during cryptographic promotion verification'
        );
      }

      setUploadPhase('success');
      setUploadProgress(100);
      setUploadStatusText('Upload Successfully Verified & Committed');
      setNotification({
        type: 'success',
        message: `Submission Version #${finalizeRes.data.versionNumber} successfully accepted with status: ${finalizeRes.data.status}!`,
      });

      setSelectedFile(null);
      // Refresh history & overview
      await loadSubmissionHistory(currentRound.id);
      const ovRes = await getParticipantOverviewAction();
      if (ovRes.success && ovRes.data) {
        setOverview(ovRes.data as ParticipantOverview);
      }
    } catch (err: any) {
      setUploadPhase('error');
      setUploadStatusText('Upload Failed');
      setNotification({
        type: 'error',
        message: err.message || 'An unexpected error occurred during submission',
      });
    }
  };

  // Disconnection recovery drill
  const handleRecoveryReconcile = async () => {
    if (!recoveryAttemptId || !currentRound) {
      setNotification({
        type: 'error',
        message: 'No recent attempt ID available for reconciliation drill',
      });
      return;
    }

    setIsRecovering(true);
    setNotification(null);
    try {
      const res = await finalizeUploadAction({
        attemptId: recoveryAttemptId,
        fileName: 'recovered_submission.pdf',
        mimeType: 'application/octet-stream',
        isRecovery: true,
      });

      if (!res.success || !res.data) {
        throw new Error(res.error || 'Recovery failed: attempt ineligible or expired');
      }

      setNotification({
        type: 'success',
        message: `Successfully reconciled submission Version #${res.data.versionNumber} (${res.data.status})!`,
      });

      await loadSubmissionHistory(currentRound.id);
    } catch (err: any) {
      setNotification({
        type: 'error',
        message: err.message || 'Recovery drill failed',
      });
    } finally {
      setIsRecovering(false);
    }
  };

  // Loading state
  if (loadingOverview) {
    return (
      <div
        style={{
          maxWidth: '1000px',
          margin: '40px auto',
          padding: '32px',
          background: '#0f172a',
          color: '#f8fafc',
          borderRadius: '12px',
          border: '1px solid #1e293b',
          textAlign: 'center',
        }}
      >
        <div style={{ fontSize: '24px', marginBottom: '12px' }}>🔄</div>
        <div style={{ fontSize: '16px', fontWeight: 'bold' }}>Loading Participant Workspace...</div>
        <div style={{ fontSize: '13px', color: '#94a3b8', marginTop: '6px' }}>
          Verifying session identity and assigned competition room...
        </div>
      </div>
    );
  }

  // Error / No-team state
  if (!overview || !overview.team) {
    return (
      <div
        style={{
          maxWidth: '1000px',
          margin: '40px auto',
          padding: '32px',
          background: '#0f172a',
          color: '#f8fafc',
          borderRadius: '12px',
          border: '1px solid #334155',
        }}
      >
        <div
          style={{
            padding: '16px 20px',
            background: '#7f1d1d',
            color: '#fecaca',
            borderRadius: '8px',
            border: '1px solid #dc2626',
            marginBottom: '20px',
          }}
        >
          <strong>Access Notice:</strong>{' '}
          {notification?.message ||
            'No active competition team is assigned to your account. Please contact your event coordinator.'}
        </div>
        <button
          onClick={loadWorkspace}
          style={{
            padding: '10px 20px',
            background: '#0284c7',
            color: '#fff',
            border: 'none',
            borderRadius: '6px',
            cursor: 'pointer',
            fontWeight: 'bold',
          }}
        >
          Retry Connection
        </button>
      </div>
    );
  }

  const { team, user: sessionUser } = overview;
  const room = team.room;
  const event = room?.event;

  return (
    <div
      style={{
        maxWidth: '1080px',
        margin: '0 auto',
        display: 'flex',
        flexDirection: 'column',
        gap: '24px',
        color: '#f8fafc',
        fontFamily: 'system-ui, -apple-system, sans-serif',
      }}
    >
      {/* 1. Header Banner */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          background: '#1e293b',
          padding: '24px 28px',
          borderRadius: '12px',
          border: '1px solid #334155',
          boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.2)',
        }}
      >
        <div>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '8px' }}>
            <span
              style={{
                fontSize: '11px',
                background: '#0284c7',
                color: '#fff',
                padding: '3px 8px',
                borderRadius: '4px',
                fontWeight: 'bold',
                letterSpacing: '0.05em',
              }}
            >
              PARTICIPANT WORKSPACE
            </span>
            <span
              style={{
                fontSize: '11px',
                background: room?.isActive ? '#065f46' : '#78350f',
                color: room?.isActive ? '#6ee7b7' : '#fde68a',
                padding: '3px 8px',
                borderRadius: '4px',
                fontWeight: '600',
              }}
            >
              {room?.isActive ? 'ROOM ACTIVE' : 'ROOM INACTIVE'}
            </span>
          </div>

          <h1 style={{ margin: '0 0 6px 0', fontSize: '24px', fontWeight: '700' }}>
            {team.teamName} <span style={{ color: '#38bdf8' }}>({team.teamCode})</span>
          </h1>

          <div style={{ fontSize: '14px', color: '#94a3b8', display: 'flex', gap: '16px', flexWrap: 'wrap' }}>
            <span>
              🏢 <strong>Institution:</strong> {team.institution || 'Independent'}
            </span>
            <span>
              🚪 <strong>Room:</strong> {room?.name || 'Unassigned'}
            </span>
            <span>
              🏆 <strong>Event:</strong> {event?.name || 'Commercium Competition'}
            </span>
          </div>
        </div>

        <div style={{ textAlign: 'right', display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '8px' }}>
          <div style={{ fontSize: '13px', color: '#94a3b8' }}>
            User: <strong style={{ color: '#f8fafc' }}>{sessionUser?.fullName || sessionUser?.username}</strong>
          </div>
          <button
            onClick={loadWorkspace}
            style={{
              padding: '6px 14px',
              fontSize: '12px',
              background: '#334155',
              color: '#cbd5e1',
              border: '1px solid #475569',
              borderRadius: '6px',
              cursor: 'pointer',
              fontWeight: '500',
            }}
          >
            🔄 Refresh Workspace
          </button>
        </div>
      </div>

      {/* Activity Monitoring Disclosure Notice */}
      {currentRound?.monitoringEnabled ? (
        <div
          role="region"
          aria-label="Activity Monitoring Notice"
          style={{
            background: 'rgba(30, 58, 138, 0.35)',
            padding: '14px 18px',
            borderRadius: '8px',
            border: '1px solid #2563eb',
            fontSize: '13px',
            color: '#e2e8f0',
            display: 'flex',
            alignItems: 'flex-start',
            gap: '12px',
          }}
        >
          <span style={{ fontSize: '18px', lineHeight: '1' }}>👁️</span>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
              <strong>Activity Monitoring Active:</strong>
              <span
                style={{
                  fontSize: '11px',
                  background: '#1d4ed8',
                  color: '#bfdbfe',
                  padding: '2px 6px',
                  borderRadius: '4px',
                  fontWeight: 600,
                }}
              >
                ROUND {currentRound.roundNumber} ADVISORY
              </span>
            </div>
            <div style={{ fontSize: '12px', color: '#cbd5e1', lineHeight: '1.4' }}>
              Transparent browser-visibility monitoring is enabled for this round. We observe window blur/focus and tab visibility changes during the active assessment window to assist coordinators with incident reviews.
              <br />
              <strong style={{ color: '#93c5fd' }}>Privacy Notice:</strong> We strictly DO NOT monitor keystrokes, capture screens, access audio/video, or read your clipboard. Browser events are technical observations only and <em>never</em> result in automatic score deductions, penalties, or disqualification.
            </div>
          </div>
        </div>
      ) : (
        <div
          style={{
            background: '#0f172a',
            padding: '12px 18px',
            borderRadius: '8px',
            border: '1px solid #1e293b',
            fontSize: '12px',
            color: '#94a3b8',
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
          }}
        >
          <span style={{ fontSize: '16px' }}>🛡️</span>
          <span>
            <strong>Operational Notice:</strong> Deliverables are cryptographically verified and recorded under competition audit rules. Browser activity monitoring is disabled for this round.
          </span>
        </div>
      )}

      {/* Notifications */}
      {notification && (
        <div
          style={{
            padding: '14px 20px',
            borderRadius: '8px',
            fontSize: '14px',
            background:
              notification.type === 'success'
                ? '#064e3b'
                : notification.type === 'error'
                ? '#7f1d1d'
                : '#1e293b',
            color:
              notification.type === 'success'
                ? '#a7f3d0'
                : notification.type === 'error'
                ? '#fecaca'
                : '#e2e8f0',
            border: `1px solid ${
              notification.type === 'success'
                ? '#059669'
                : notification.type === 'error'
                ? '#dc2626'
                : '#475569'
            }`,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <span>{notification.message}</span>
          <button
            onClick={() => setNotification(null)}
            style={{
              background: 'transparent',
              border: 'none',
              color: 'inherit',
              cursor: 'pointer',
              fontWeight: 'bold',
            }}
          >
            ✕
          </button>
        </div>
      )}

      {/* Official Announcements Feed */}
      <div
        style={{
          background: '#1e293b',
          borderRadius: '12px',
          border: '1px solid #334155',
          padding: '20px',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: '16px',
            flexWrap: 'wrap',
            gap: '12px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <h2 style={{ fontSize: '18px', fontWeight: '700', color: '#f8fafc', margin: 0 }}>
              📢 Official Announcements
            </h2>
            <span
              style={{
                fontSize: '11px',
                fontWeight: '700',
                padding: '2px 8px',
                borderRadius: '12px',
                background: '#0284c7',
                color: '#f0f9ff',
              }}
            >
              {announcements.length} {announcements.length === 1 ? 'Notice' : 'Notices'}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                fontSize: '12px',
                color: '#94a3b8',
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={showArchivedAnnouncements}
                onChange={(e) => setShowArchivedAnnouncements(e.target.checked)}
                style={{ cursor: 'pointer' }}
              />
              Show Archived
            </label>
            <button
              onClick={() => loadAnnouncements(showArchivedAnnouncements)}
              disabled={loadingAnnouncements}
              style={{
                padding: '5px 12px',
                fontSize: '12px',
                background: '#334155',
                color: '#cbd5e1',
                border: '1px solid #475569',
                borderRadius: '6px',
                cursor: loadingAnnouncements ? 'not-allowed' : 'pointer',
              }}
            >
              {loadingAnnouncements ? 'Refreshing...' : '🔄 Refresh'}
            </button>
          </div>
        </div>

        {announcements.length > 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            {announcements.map((item) => (
              <div
                key={item.id}
                style={{
                  background: item.status === 'ARCHIVED' ? '#0f172a' : '#0f172a',
                  border: item.status === 'ARCHIVED' ? '1px dashed #475569' : '1px solid #334155',
                  borderRadius: '8px',
                  padding: '16px',
                  opacity: item.status === 'ARCHIVED' ? 0.75 : 1,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'flex-start',
                    marginBottom: '8px',
                    gap: '12px',
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    {item.scopeType === 'GLOBAL' && (
                      <span
                        style={{
                          fontSize: '11px',
                          fontWeight: '700',
                          padding: '2px 8px',
                          borderRadius: '4px',
                          background: '#312e81',
                          color: '#c7d2fe',
                        }}
                      >
                        🌐 Global Announcement
                      </span>
                    )}
                    {item.scopeType === 'ROOM' && (
                      <span
                        style={{
                          fontSize: '11px',
                          fontWeight: '700',
                          padding: '2px 8px',
                          borderRadius: '4px',
                          background: '#064e3b',
                          color: '#a7f3d0',
                        }}
                      >
                        🚪 Room: {item.roomName || 'Assigned Room'}
                      </span>
                    )}
                    {item.scopeType === 'ROUND' && (
                      <span
                        style={{
                          fontSize: '11px',
                          fontWeight: '700',
                          padding: '2px 8px',
                          borderRadius: '4px',
                          background: '#581c87',
                          color: '#e9d5ff',
                        }}
                      >
                        🎯 Round {item.roundNumber || '?'}: {item.roundTitle || 'Round Notice'}
                      </span>
                    )}
                    {item.status === 'ARCHIVED' && (
                      <span
                        style={{
                          fontSize: '11px',
                          fontWeight: '700',
                          padding: '2px 8px',
                          borderRadius: '4px',
                          background: '#334155',
                          color: '#94a3b8',
                        }}
                      >
                        📦 Archived
                      </span>
                    )}
                    <h3 style={{ fontSize: '15px', fontWeight: '700', color: '#f8fafc', margin: 0 }}>
                      {item.title}
                    </h3>
                  </div>
                  <div style={{ fontSize: '12px', color: '#64748b', whiteSpace: 'nowrap' }}>
                    {item.publishedAtUtc ? new Date(item.publishedAtUtc).toLocaleString() : 'Recent'}
                  </div>
                </div>

                <div
                  style={{
                    fontSize: '13px',
                    color: '#cbd5e1',
                    lineHeight: '1.6',
                    whiteSpace: 'pre-line',
                    marginBottom: '8px',
                  }}
                >
                  {item.body}
                </div>

                <div style={{ fontSize: '11px', color: '#64748b', display: 'flex', gap: '8px' }}>
                  <span>Issued by: <strong style={{ color: '#94a3b8' }}>{item.authorName}</strong></span>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div
            style={{
              padding: '24px',
              textAlign: 'center',
              color: '#94a3b8',
              fontSize: '13px',
              background: '#0f172a',
              borderRadius: '8px',
              border: '1px dashed #334155',
            }}
          >
            No official announcements posted for your competition room yet.
          </div>
        )}
      </div>

      {/* 2. Round Navigation & Countdown Card */}
      <div
        style={{
          background: '#1e293b',
          borderRadius: '12px',
          border: '1px solid #334155',
          overflow: 'hidden',
        }}
      >
        {/* Round Tabs */}
        {rounds.length > 0 ? (
          <div
            style={{
              display: 'flex',
              borderBottom: '1px solid #334155',
              background: '#0f172a',
              overflowX: 'auto',
            }}
          >
            {rounds.map((r) => {
              const isSelected = r.id === selectedRoundId;
              return (
                <button
                  key={r.id}
                  onClick={() => handleSelectRound(r.id)}
                  style={{
                    padding: '14px 24px',
                    fontSize: '14px',
                    fontWeight: isSelected ? '700' : '500',
                    color: isSelected ? '#38bdf8' : '#94a3b8',
                    background: isSelected ? '#1e293b' : 'transparent',
                    border: 'none',
                    borderBottom: isSelected ? '2px solid #38bdf8' : '2px solid transparent',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    whiteSpace: 'nowrap',
                  }}
                >
                  <span>Round {r.roundNumber}: {r.title}</span>
                  <span
                    style={{
                      fontSize: '10px',
                      padding: '2px 6px',
                      borderRadius: '4px',
                      background:
                        r.status === 'RELEASED'
                          ? '#065f46'
                          : r.status === 'DRAFT'
                          ? '#334155'
                          : '#78350f',
                      color:
                        r.status === 'RELEASED'
                          ? '#6ee7b7'
                          : r.status === 'DRAFT'
                          ? '#94a3b8'
                          : '#fde68a',
                    }}
                  >
                    {r.status}
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <div style={{ padding: '16px 24px', color: '#94a3b8', fontSize: '14px' }}>
            No competition rounds currently assigned to this room.
          </div>
        )}

        {/* Round Details & Live Countdown */}
        {currentRound && (
          <div
            style={{
              padding: '24px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '20px',
            }}
          >
            <div style={{ flex: '1 1 300px' }}>
              <h2 style={{ margin: '0 0 6px 0', fontSize: '18px', fontWeight: '600' }}>
                Round {currentRound.roundNumber}: {currentRound.title}
              </h2>
              <p style={{ margin: '0 0 12px 0', fontSize: '13px', color: '#94a3b8' }}>
                {currentRound.description || 'Complete the case document deliverables before the authoritative deadline.'}
              </p>

              <div style={{ display: 'flex', gap: '16px', fontSize: '12px', color: '#cbd5e1', flexWrap: 'wrap' }}>
                <span>
                  📦 <strong>Max File Size:</strong> {formatBytes(currentRound.maxFileSizeBytes)}
                </span>
                <span>
                  📄 <strong>Allowed Formats:</strong>{' '}
                  {currentRound.allowedMimeTypes && currentRound.allowedMimeTypes.length > 0
                    ? currentRound.allowedMimeTypes.join(', ')
                    : 'Any format'}
                </span>
                <span>
                  ⏱️ <strong>Grace Period:</strong> {currentRound.gracePeriodSeconds}s
                </span>
                <span>
                  ⚠️ <strong>Late Policy:</strong>{' '}
                  {currentRound.allowLateSubmissions ? 'Permitted (Flagged)' : 'Strict cutoff'}
                </span>
              </div>
            </div>

            <div
              style={{
                textAlign: 'right',
                background: '#0f172a',
                padding: '16px 24px',
                borderRadius: '8px',
                border: '1px solid #334155',
                minWidth: '240px',
              }}
            >
              <div style={{ fontSize: '12px', color: '#94a3b8', marginBottom: '4px' }}>
                Authoritative Deadline
              </div>
              <div
                style={{
                  fontSize: '18px',
                  fontWeight: '700',
                  color:
                    countdown.status === 'open'
                      ? '#38bdf8'
                      : countdown.status === 'grace'
                      ? '#f59e0b'
                      : countdown.status === 'late'
                      ? '#fbbf24'
                      : '#f43f5e',
                }}
              >
                {countdown.text}
              </div>
              <div style={{ fontSize: '11px', color: '#64748b', marginTop: '4px' }}>
                {currentRound.deadlineUtc
                  ? new Date(currentRound.deadlineUtc).toLocaleString()
                  : 'N/A'}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 3. Case Materials Section */}
      <div
        style={{
          background: '#1e293b',
          padding: '24px',
          borderRadius: '12px',
          border: '1px solid #334155',
        }}
      >
        <h3 style={{ margin: '0 0 14px 0', fontSize: '18px', display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span>📚 Case Documents & Materials</span>
        </h3>

        {currentCases.length > 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            {currentCases.map((c) => (
              <div
                key={c.id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  background: '#0f172a',
                  padding: '14px 20px',
                  borderRadius: '8px',
                  border: '1px solid #334155',
                  flexWrap: 'wrap',
                  gap: '12px',
                }}
              >
                <div>
                  <div style={{ fontWeight: '600', fontSize: '15px', color: '#f8fafc' }}>{c.title}</div>
                  <div style={{ fontSize: '12px', color: '#94a3b8', marginTop: '4px', display: 'flex', gap: '12px' }}>
                    <span>Size: {formatBytes(c.fileSizeBytes)}</span>
                    <span style={{ fontFamily: 'monospace' }}>
                      SHA-256: {c.checksumSha256?.substring(0, 16)}...
                    </span>
                    <span>
                      Released: {c.scheduledReleaseUtc ? new Date(c.scheduledReleaseUtc).toLocaleTimeString() : 'Now'}
                    </span>
                  </div>
                </div>

                <button
                  onClick={() => handleDownloadCase(c.id, c.title)}
                  disabled={downloadingCaseId === c.id}
                  style={{
                    padding: '8px 16px',
                    fontSize: '13px',
                    fontWeight: '600',
                    background: downloadingCaseId === c.id ? '#475569' : '#0284c7',
                    color: '#fff',
                    border: 'none',
                    borderRadius: '6px',
                    cursor: downloadingCaseId === c.id ? 'not-allowed' : 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                  }}
                >
                  {downloadingCaseId === c.id ? 'Preparing...' : '📥 Download Case Document'}
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div
            style={{
              padding: '20px',
              textAlign: 'center',
              color: '#94a3b8',
              fontSize: '14px',
              background: '#0f172a',
              borderRadius: '8px',
              border: '1px dashed #334155',
            }}
          >
            No released case documents are available for this round yet. Documents will appear automatically upon release.
          </div>
        )}
      </div>

      {/* 4. Three-Phase Upload Protocol Desk */}
      <div
        style={{
          background: '#1e293b',
          padding: '28px',
          borderRadius: '12px',
          border: '1px solid #334155',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
          <h3 style={{ margin: 0, fontSize: '18px' }}>Direct Storage Upload Desk</h3>
          <span
            style={{
              fontSize: '12px',
              color: countdown.canSubmit ? '#34d399' : '#f87171',
              fontWeight: '600',
            }}
          >
            {countdown.canSubmit ? '● Upload Channel Open' : '● Upload Channel Closed'}
          </span>
        </div>

        <p style={{ fontSize: '14px', color: '#94a3b8', margin: '0 0 20px 0' }}>
          Deliverables stream directly to cryptographic quarantine storage via presigned URLs and are committed atomically
          through the three-phase upload lease protocol.
        </p>

        {/* Dropzone */}
        <div
          style={{
            border: selectedFile ? '2px solid #0284c7' : '2px dashed #475569',
            borderRadius: '8px',
            padding: '36px',
            textAlign: 'center',
            backgroundColor: '#0f172a',
            cursor: countdown.canSubmit ? 'pointer' : 'not-allowed',
            marginBottom: '20px',
            opacity: countdown.canSubmit ? 1 : 0.6,
          }}
          onClick={() => {
            if (countdown.canSubmit && uploadPhase !== 'uploading' && uploadPhase !== 'verifying') {
              document.getElementById('participant-file-input')?.click();
            }
          }}
        >
          <input
            id="participant-file-input"
            type="file"
            accept={
              currentRound?.allowedMimeTypes && currentRound.allowedMimeTypes.length > 0
                ? currentRound.allowedMimeTypes.join(',')
                : undefined
            }
            style={{ display: 'none' }}
            onChange={handleFileChange}
            disabled={!countdown.canSubmit || uploadPhase === 'uploading' || uploadPhase === 'verifying'}
          />

          <div style={{ fontSize: '36px', marginBottom: '8px' }}>📁</div>

          {selectedFile ? (
            <div>
              <div style={{ fontWeight: 'bold', color: '#38bdf8', fontSize: '16px' }}>{selectedFile.name}</div>
              <div style={{ fontSize: '13px', color: '#94a3b8', marginTop: '4px' }}>
                {formatBytes(selectedFile.size)} | {selectedFile.type || 'application/octet-stream'}
              </div>
              <div style={{ fontSize: '12px', color: '#6ee7b7', marginTop: '6px' }}>
                ✓ Ready for three-phase lease protocol
              </div>
            </div>
          ) : (
            <div>
              <div style={{ color: '#cbd5e1', fontSize: '15px', fontWeight: '500' }}>
                Click to browse or drop submission file here
              </div>
              <div style={{ color: '#64748b', fontSize: '13px', marginTop: '6px' }}>
                Max size: {currentRound ? formatBytes(currentRound.maxFileSizeBytes) : '50 MB'}
              </div>
            </div>
          )}
        </div>

        {/* Progress Bar */}
        {(uploadPhase === 'reserving' ||
          uploadPhase === 'uploading' ||
          uploadPhase === 'verifying' ||
          uploadPhase === 'finalizing') && (
          <div style={{ marginBottom: '20px' }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                fontSize: '13px',
                marginBottom: '6px',
                color: '#38bdf8',
              }}
            >
              <span>{uploadStatusText}</span>
              <span>{uploadProgress}%</span>
            </div>
            <div style={{ height: '8px', background: '#334155', borderRadius: '4px', overflow: 'hidden' }}>
              <div
                style={{
                  width: `${uploadProgress}%`,
                  height: '100%',
                  background: '#38bdf8',
                  transition: 'width 0.3s ease',
                }}
              />
            </div>
          </div>
        )}

        {/* Action Buttons */}
        <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
          <button
            onClick={handleUpload}
            disabled={
              !selectedFile ||
              !countdown.canSubmit ||
              uploadPhase === 'reserving' ||
              uploadPhase === 'uploading' ||
              uploadPhase === 'verifying'
            }
            style={{
              padding: '12px 24px',
              borderRadius: '6px',
              border: 'none',
              background:
                !selectedFile || !countdown.canSubmit
                  ? '#475569'
                  : uploadPhase === 'uploading' || uploadPhase === 'verifying'
                  ? '#0369a1'
                  : '#0284c7',
              color: '#fff',
              fontWeight: 'bold',
              cursor: !selectedFile || !countdown.canSubmit ? 'not-allowed' : 'pointer',
              fontSize: '14px',
            }}
          >
            {uploadPhase === 'reserving' || uploadPhase === 'uploading' || uploadPhase === 'verifying'
              ? 'Executing Three-Phase Protocol...'
              : 'Submit Solution'}
          </button>

          {recoveryAttemptId && (
            <button
              onClick={handleRecoveryReconcile}
              disabled={isRecovering}
              style={{
                padding: '12px 20px',
                borderRadius: '6px',
                border: '1px solid #d97706',
                background: '#451a03',
                color: '#fde68a',
                fontSize: '13px',
                fontWeight: '600',
                cursor: isRecovering ? 'not-allowed' : 'pointer',
              }}
            >
              {isRecovering ? 'Reconciling...' : '🔄 Reconcile Disconnected Lease'}
            </button>
          )}

          {selectedFile && uploadPhase !== 'uploading' && uploadPhase !== 'verifying' && (
            <button
              onClick={() => {
                setSelectedFile(null);
                setUploadPhase('idle');
                setUploadProgress(0);
                setUploadStatusText('');
              }}
              style={{
                padding: '12px 18px',
                borderRadius: '6px',
                border: '1px solid #475569',
                background: 'transparent',
                color: '#cbd5e1',
                fontSize: '13px',
                cursor: 'pointer',
              }}
            >
              Clear Selection
            </button>
          )}
        </div>
      </div>

      {/* 5. Submission Version History */}
      <div
        style={{
          background: '#1e293b',
          padding: '24px',
          borderRadius: '12px',
          border: '1px solid #334155',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
          <h3 style={{ margin: 0, fontSize: '18px' }}>Monotonic Submission Version History</h3>
          {loadingHistory && <span style={{ fontSize: '12px', color: '#94a3b8' }}>Refreshing history...</span>}
        </div>

        {submissionHistory && submissionHistory.versions && submissionHistory.versions.length > 0 ? (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', textAlign: 'left' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid #334155', color: '#94a3b8' }}>
                  <th style={{ padding: '10px 8px' }}>Version</th>
                  <th style={{ padding: '10px 8px' }}>File Name</th>
                  <th style={{ padding: '10px 8px' }}>Size</th>
                  <th style={{ padding: '10px 8px' }}>SHA-256 Checksum</th>
                  <th style={{ padding: '10px 8px' }}>Timeliness Status</th>
                  <th style={{ padding: '10px 8px' }}>Submitted At</th>
                  <th style={{ padding: '10px 8px', textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {submissionHistory.versions.map((ver) => {
                  const isCurrent = ver.id === submissionHistory.currentVersionId;
                  return (
                    <tr
                      key={ver.id}
                      style={{
                        borderBottom: '1px solid #334155',
                        background: isCurrent ? 'rgba(2, 132, 199, 0.08)' : 'transparent',
                      }}
                    >
                      <td style={{ padding: '12px 8px', fontWeight: 'bold' }}>
                        v{ver.versionNumber}
                        {isCurrent && (
                          <span
                            style={{
                              marginLeft: '6px',
                              fontSize: '10px',
                              background: '#0284c7',
                              color: '#fff',
                              padding: '2px 5px',
                              borderRadius: '4px',
                            }}
                          >
                            ACTIVE
                          </span>
                        )}
                      </td>
                      <td style={{ padding: '12px 8px', color: '#cbd5e1' }}>{ver.fileName}</td>
                      <td style={{ padding: '12px 8px', color: '#94a3b8' }}>{formatBytes(ver.fileSizeBytes)}</td>
                      <td style={{ padding: '12px 8px', fontFamily: 'monospace', color: '#64748b' }}>
                        {ver.checksumSha256 ? `${ver.checksumSha256.substring(0, 16)}...` : 'N/A'}
                      </td>
                      <td style={{ padding: '12px 8px' }}>
                        <span
                          style={{
                            padding: '3px 8px',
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
                        {ver.submittedAtUtc ? new Date(ver.submittedAtUtc).toLocaleString() : 'N/A'}
                      </td>
                      <td style={{ padding: '12px 8px', textAlign: 'right' }}>
                        <button
                          onClick={() => handleDownloadVersion(ver.id, ver.fileName)}
                          disabled={downloadingVersionId === ver.id}
                          style={{
                            padding: '6px 12px',
                            fontSize: '12px',
                            background: downloadingVersionId === ver.id ? '#475569' : '#1e293b',
                            color: '#38bdf8',
                            border: '1px solid #0284c7',
                            borderRadius: '4px',
                            cursor: downloadingVersionId === ver.id ? 'not-allowed' : 'pointer',
                          }}
                        >
                          {downloadingVersionId === ver.id ? 'Loading...' : '📥 Download'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div
            style={{
              padding: '24px',
              textAlign: 'center',
              color: '#94a3b8',
              fontSize: '14px',
              background: '#0f172a',
              borderRadius: '8px',
              border: '1px dashed #334155',
            }}
          >
            No submission versions recorded for this round yet. Use the upload desk above to submit your deliverable.
          </div>
        )}
      </div>
    </div>
  );
}
