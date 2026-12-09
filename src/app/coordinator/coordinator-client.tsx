'use client';

import React, { useState, useEffect } from 'react';
import {
  Users,
  Upload,
  Megaphone,
  History,
  CheckCircle2,
  AlertTriangle,
  KeyRound,
  Eye,
  EyeOff,
  Lock,
  Unlock,
  X,
  Trash2,
} from 'lucide-react';
import { AppShell, NavItem } from '@/components/AppShell';
import { uploadCaseDocumentAction } from '@/app/actions/case';

interface ParticipantRow {
  id: string;
  code: string;
  online: boolean;
  checkedIn: boolean;
  hasGrievance: boolean;
  warnings: number;
}

interface DeskVerificationItem {
  id: string;
  userId: string;
  fullName: string;
  username: string;
  teamCode: string;
  teamName: string;
  code: string;
  status: 'PENDING' | 'CHECKED_IN' | 'EXPIRED';
  createdAtUtc: string;
  expiresAtUtc: string;
  usedAtUtc: string | null;
}

const INITIAL_PARTICIPANTS: ParticipantRow[] = [
  { id: 'p1', code: 'CM3-P-024', online: true, checkedIn: true, hasGrievance: true, warnings: 0 },
  { id: 'p2', code: 'CM3-P-031', online: false, checkedIn: false, hasGrievance: true, warnings: 0 },
  { id: 'p3', code: 'CM3-P-046', online: true, checkedIn: true, hasGrievance: true, warnings: 0 },
  { id: 'p4', code: 'CM3-P-052', online: false, checkedIn: false, hasGrievance: true, warnings: 0 },
  { id: 'p5', code: 'CM3-P-067', online: true, checkedIn: true, hasGrievance: true, warnings: 0 },
];

const INITIAL_VERIFICATIONS: DeskVerificationItem[] = [
  {
    id: 'v1',
    userId: 'u1',
    fullName: 'Rohan Sharma',
    username: 'rohan.s@mice.edu',
    teamCode: 'CM3-P-024',
    teamName: 'Alpha Capital',
    code: '849201',
    status: 'CHECKED_IN',
    createdAtUtc: new Date(Date.now() - 15 * 60000).toISOString(),
    expiresAtUtc: new Date(Date.now() + 10 * 60000).toISOString(),
    usedAtUtc: new Date().toISOString(),
  },
  {
    id: 'v2',
    userId: 'u2',
    fullName: 'Priya Patel',
    username: 'priya.p@mice.edu',
    teamCode: 'CM3-P-031',
    teamName: 'Equiti Labs',
    code: '517392',
    status: 'PENDING',
    createdAtUtc: new Date(Date.now() - 5 * 60000).toISOString(),
    expiresAtUtc: new Date(Date.now() + 20 * 60000).toISOString(),
    usedAtUtc: null,
  },
];

interface HistoryEntry {
  time: string;
  actor: string;
  action: string;
}

const INITIAL_HISTORY: HistoryEntry[] = [
  { time: '10:58 AM', actor: 'CM3-C-001', action: 'Verified desk check-in for CM3-P-024' },
  { time: '10:14 AM', actor: 'CM3-C-001', action: 'Opened room for Round 1' },
  { time: '09:00 AM', actor: 'admin@commercium.io', action: 'Round 1 Case Document officially released' },
];

export default function CoordinatorClient({
  user,
  assignedRoomId,
  assignedRoomName,
  activeRoundId,
  initialIsLoginLocked = true,
  initialParticipants,
  initialHistory,
}: {
  user?: any;
  assignedRoomId?: string;
  assignedRoomName?: string;
  activeRoundId?: string;
  initialIsLoginLocked?: boolean;
  initialParticipants?: ParticipantRow[];
  initialHistory?: HistoryEntry[];
}) {
  const [activeTab, setActiveTab] = useState<'participants' | 'upload' | 'announcements' | 'history'>(
    'participants'
  );
  const resolvedParticipants =
    initialParticipants && initialParticipants.length > 0
      ? initialParticipants
      : INITIAL_PARTICIPANTS;
  const [participants, setParticipants] = useState<ParticipantRow[]>(resolvedParticipants);
  const [verifications, setVerifications] = useState<DeskVerificationItem[]>(
    assignedRoomId ? [] : INITIAL_VERIFICATIONS
  );
  const [revealedCodes, setRevealedCodes] = useState<Record<string, boolean>>({});
  const [history, setHistory] = useState<HistoryEntry[]>(
    initialHistory && initialHistory.length > 0 ? initialHistory : INITIAL_HISTORY
  );
  const [notification, setNotification] = useState<string | null>(null);

  // Modals for top-right Check In & Warnings buttons
  const [showCheckInModal, setShowCheckInModal] = useState(false);
  const [pendingDeleteVerification, setPendingDeleteVerification] =
    useState<DeskVerificationItem | null>(null);
  const [deletingVerification, setDeletingVerification] = useState(false);
  const [deleteVerificationError, setDeleteVerificationError] = useState<string | null>(null);
  const [showWarningsModal, setShowWarningsModal] = useState(false);
  const [warningTargetId, setWarningTargetId] = useState<string>(resolvedParticipants[0].id);
  const [warningReason, setWarningReason] = useState('');

  useEffect(() => {
    if (!showCheckInModal && !showWarningsModal && !pendingDeleteVerification) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (pendingDeleteVerification) setPendingDeleteVerification(null);
        else if (showWarningsModal) setShowWarningsModal(false);
        else if (showCheckInModal) setShowCheckInModal(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showCheckInModal, showWarningsModal, pendingDeleteVerification]);

  // Upload & Announcement state
  const [uploadedFileName, setUploadedFileName] = useState<string>('');
  const [uploadingCaseFile, setUploadingCaseFile] = useState<boolean>(false);
  const [annTitle, setAnnTitle] = useState('');
  const [annBody, setAnnBody] = useState('');
  const [annPublished, setAnnPublished] = useState(false);
  const [annSubmitting, setAnnSubmitting] = useState(false);
  const [annError, setAnnError] = useState<string | null>(null);
  const [roomAnnouncements, setRoomAnnouncements] = useState<Array<{
    id: string;
    title: string;
    body: string;
    status: string;
    publishedAtUtc?: string | null;
    createdAtUtc?: string;
  }>>([]);
  const [isLoginLocked, setIsLoginLocked] = useState(initialIsLoginLocked);
  const [togglingRoomLock, setTogglingRoomLock] = useState(false);
  const [roomLockError, setRoomLockError] = useState<string | null>(null);
  const [roomName, setRoomName] = useState<string>(assignedRoomName || 'Unassigned Room');

  const coordId = user?.username || 'CM3-C-001';

  useEffect(() => {
    const verificationsUrl = assignedRoomId
      ? `/api/coordinator/verifications?roomId=${encodeURIComponent(assignedRoomId)}`
      : '/api/coordinator/verifications';
    fetch(verificationsUrl, { credentials: 'same-origin', cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (Array.isArray(data?.verifications) && (assignedRoomId || data.verifications.length > 0)) {
          setVerifications(data.verifications);
        }
      })
      .catch(() => {});

    const roomLockUrl = assignedRoomId
      ? `/api/coordinator/room-lock?roomId=${encodeURIComponent(assignedRoomId)}`
      : '/api/coordinator/room-lock';
    fetch(roomLockUrl, { credentials: 'same-origin', cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (typeof data?.isLoginLocked === 'boolean') {
          setIsLoginLocked(data.isLoginLocked);
        }
        if (data?.roomName) {
          setRoomName(data.roomName);
        }
      })
      .catch(() => {});

    const announcementsUrl = assignedRoomId
      ? `/api/coordinator/announcements?roomId=${encodeURIComponent(assignedRoomId)}`
      : '/api/coordinator/announcements';
    fetch(announcementsUrl, { credentials: 'same-origin', cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (Array.isArray(data?.data)) {
          setRoomAnnouncements(data.data);
        }
      })
      .catch(() => {});
  }, [assignedRoomId]);

  const addHistory = (action: string) => {
    setHistory((prev) => [
      {
        time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        actor: coordId,
        action,
      },
      ...prev,
    ]);
  };

  const handleToggleCheckIn = async (id: string) => {
    const target = participants.find((p) => p.id === id);
    if (!target) return;
    const nextChecked = !target.checkedIn;
    setParticipants((prev) =>
      prev.map((p) => (p.id === id ? { ...p, checkedIn: nextChecked } : p))
    );
    addHistory(`${nextChecked ? 'Checked in' : 'Reverted check-in for'} ${target.code}`);
    try {
      const res = await fetch('/api/coordinator/actions', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'TOGGLE_CHECKIN',
          targetId: target.id,
          teamCode: target.code,
          checkedIn: nextChecked,
        }),
      });
      if (!res.ok) {
        setParticipants((prev) =>
          prev.map((p) => (p.id === id ? { ...p, checkedIn: !nextChecked } : p))
        );
        setRoomLockError('Failed to save check-in status.');
      }
    } catch {
      setParticipants((prev) =>
        prev.map((p) => (p.id === id ? { ...p, checkedIn: !nextChecked } : p))
      );
      setRoomLockError('Unable to reach server to save check-in status.');
    }
  };

  const handleToggleRoomLock = async () => {
    const nextLocked = !isLoginLocked;
    setTogglingRoomLock(true);
    setRoomLockError(null);
    try {
      const res = await fetch('/api/coordinator/room-lock', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          isLoginLocked: nextLocked,
          ...(assignedRoomId ? { roomId: assignedRoomId } : {}),
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        const msg = err.error || `Failed to update room lock status (HTTP ${res.status}).`;
        setRoomLockError(msg);
        setNotification(null);
        return;
      }
      const data = await res.json();
      setIsLoginLocked(Boolean(data.isLoginLocked));
      addHistory(
        data.isLoginLocked
          ? 'Locked room (participants now require 6-digit desk code to log in)'
          : 'Opened room (participants can now log in directly without desk code)'
      );
      setNotification(
        data.isLoginLocked
          ? 'Room locked: participants must enter their 6-digit desk check-in code to log in.'
          : 'Room opened: participants can now log in directly without a desk code.'
      );
    } catch {
      setRoomLockError('Unable to reach server to update room lock.');
      setNotification(null);
    } finally {
      setTogglingRoomLock(false);
    }
  };

  const handleConfirmDeleteVerification = async () => {
    if (!pendingDeleteVerification) return;
    setDeletingVerification(true);
    setDeleteVerificationError(null);
    try {
      const res = await fetch(
        `/api/coordinator/verifications/${encodeURIComponent(pendingDeleteVerification.id)}`,
        { method: 'DELETE', credentials: 'same-origin' }
      );
      if (!res.ok && res.status !== 404) {
        const err = await res.json().catch(() => ({}));
        const msg = err.error || `Failed to remove check-in code (HTTP ${res.status}).`;
        setDeleteVerificationError(msg);
        setNotification(msg);
        return;
      }
      setVerifications((prev) =>
        prev.filter((v) => v.id !== pendingDeleteVerification.id)
      );
      addHistory(
        `Removed check-in code for ${pendingDeleteVerification.fullName} (${pendingDeleteVerification.teamCode})`
      );
      setNotification(
        `Removed check-in record for ${pendingDeleteVerification.fullName}.`
      );
      setPendingDeleteVerification(null);
    } catch {
      const msg = 'Network error while deleting check-in code.';
      setDeleteVerificationError(msg);
      setNotification(msg);
    } finally {
      setDeletingVerification(false);
    }
  };

  const handleIssueWarning = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = participants.find((p) => p.id === warningTargetId);
    if (!target) return;
    try {
      const res = await fetch('/api/coordinator/actions', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'ISSUE_WARNING',
          targetId: target.id,
          teamCode: target.code,
          reason: warningReason,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setRoomLockError(err?.error || 'Failed to record warning.');
        return;
      }
      setParticipants((prev) =>
        prev.map((p) => (p.id === warningTargetId ? { ...p, warnings: p.warnings + 1 } : p))
      );
      addHistory(`Issued warning to ${target.code}: ${warningReason}`);
      setNotification(`Warning issued to ${target.code}.`);
      setWarningReason('');
      setShowWarningsModal(false);
    } catch {
      setRoomLockError('Unable to reach server to record warning.');
    }
  };

  const handlePublishAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (annSubmitting) return;
    setAnnSubmitting(true);
    setAnnError(null);
    setAnnPublished(false);
    try {
      const res = await fetch('/api/coordinator/announcements', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: annTitle,
          body: annBody,
          ...(assignedRoomId ? { roomId: assignedRoomId } : {}),
          publish: true,
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok || !payload?.success) {
        setAnnError(payload?.error || `Failed to publish announcement (HTTP ${res.status}).`);
        return;
      }
      if (payload.data) {
        setRoomAnnouncements((prev) => [payload.data, ...prev]);
      }
      setAnnPublished(true);
      addHistory(`Published announcement: "${annTitle}"`);
      setNotification(`Announcement "${annTitle}" broadcast to ${roomName}.`);
      setAnnTitle('');
      setAnnBody('');
    } catch {
      setAnnError('Unable to reach server to publish announcement.');
    } finally {
      setAnnSubmitting(false);
    }
  };

  const navItems: NavItem[] = [
    {
      label: 'Participants',
      icon: Users,
      active: activeTab === 'participants',
      onClick: () => setActiveTab('participants'),
    },
    {
      label: 'Upload',
      icon: Upload,
      active: activeTab === 'upload',
      onClick: () => setActiveTab('upload'),
    },
    {
      label: 'Announcements',
      icon: Megaphone,
      active: activeTab === 'announcements',
      onClick: () => setActiveTab('announcements'),
    },
    {
      label: 'History',
      icon: History,
      active: activeTab === 'history',
      onClick: () => setActiveTab('history'),
    },
  ];

  return (
    <AppShell
      role="Coordinator"
      user={coordId}
      portalVariant="coordinator"
      portalBadge="COORDINATOR PORTAL"
      sidebarCards={[
        { label: 'COORDINATOR ID', value: coordId, tone: 'sage' },
        { label: 'ROOM', value: roomName, tone: 'sage' },
      ]}
      nav={navItems}
      headerVariant="topline"
      eyebrow="COMMERCIUM 3.0"
      title={`ROOM: ${roomName.toUpperCase()}`}
      actions={
        <div className="cm-actions-row">
          <button
            type="button"
            onClick={handleToggleRoomLock}
            disabled={togglingRoomLock}
            className={isLoginLocked ? 'cm-btn-orange' : 'cm-top-action'}
            title={
              isLoginLocked
                ? 'Room is locked (6-digit desk code required). Click to open for direct login.'
                : 'Room is open (direct login allowed). Click to lock and require desk code.'
            }
          >
            {isLoginLocked ? (
              <Lock className="h-3.5 w-3.5" />
            ) : (
              <Unlock className="h-3.5 w-3.5" />
            )}
            <span>
              {togglingRoomLock
                ? 'Updating…'
                : isLoginLocked
                ? 'Room Locked'
                : 'Room Open'}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setShowCheckInModal(true)}
            className="cm-top-action"
          >
            Check In
          </button>
          <button
            type="button"
            onClick={() => setShowWarningsModal(true)}
            className="cm-top-action"
          >
            Warnings
          </button>
        </div>
      }
    >
      {roomLockError && (
        <div className="mb-5 flex items-center justify-between rounded-xl border border-[#f5c2b8] bg-[#fbe9e3] px-4 py-3 text-sm font-medium text-[#c94727]">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{roomLockError}</span>
          </div>
          <button
            type="button"
            onClick={() => setRoomLockError(null)}
            className="text-xs font-bold uppercase opacity-75 hover:opacity-100 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}
      {notification && (
        <div className="mb-5 flex items-center justify-between rounded-xl border border-[#cde5d5] bg-[#eaf5ee] px-4 py-3 text-sm font-medium text-[#26784f]">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{notification}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotification(null)}
            className="text-xs font-bold uppercase opacity-75 hover:opacity-100 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* TAB 1: PARTICIPANTS */}
      {activeTab === 'participants' && (
        <div className="cm-panel">
          <div className="cm-panel-head">
            <h2>Participant Dashboard</h2>
            <span className="cm-count-pill">{participants.length} Participants</span>
          </div>
          <div className="overflow-x-auto">
            <table className="cm-table min-w-[720px]">
              <thead>
                <tr>
                  <th className="w-[65px] !text-center">S.No</th>
                  <th>Participant ID</th>
                  <th>Status</th>
                  <th>Check In</th>
                  <th>Grievance</th>
                  <th>Warnings</th>
                </tr>
              </thead>
              <tbody>
                {participants.map((p, idx) => (
                  <tr key={p.id}>
                    <td className="!text-center font-semibold">{idx + 1}</td>
                    <td className="font-bold tracking-wide text-[#25231f]">{p.code}</td>
                    <td>
                      <span className="inline-flex items-center gap-2 text-xs font-semibold">
                        <i
                          className="inline-block h-2 w-2 rounded-full"
                          style={{ background: p.online ? '#57966b' : '#b7a28e' }}
                        />
                        {p.online ? 'Online' : 'Offline'}
                      </span>
                    </td>
                    <td>
                      <button
                        type="button"
                        onClick={() => handleToggleCheckIn(p.id)}
                        className={`text-xs font-bold whitespace-nowrap cursor-pointer hover:underline ${
                          p.checkedIn ? 'text-[#527d59]' : 'text-[#a07843]'
                        }`}
                        title="Click to toggle check-in"
                      >
                        {p.checkedIn ? 'Checked In' : 'Not Checked In'}
                      </button>
                    </td>
                    <td>
                      {p.hasGrievance ? (
                        <span className="inline-flex h-[26px] w-[26px] items-center justify-center rounded-full bg-[#fbe9e3] text-[#c94727] font-extrabold text-sm">
                          !
                        </span>
                      ) : (
                        <span className="text-[#aaa69e]">—</span>
                      )}
                    </td>
                    <td>
                      {p.warnings > 0 ? (
                        <span className="inline-flex h-[26px] min-w-[26px] px-1.5 items-center justify-center rounded-full bg-[#fbe9e3] text-[#c94727] font-bold text-xs">
                          {p.warnings}
                        </span>
                      ) : (
                        <span className="text-[#aaa69e]">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: UPLOAD */}
      {activeTab === 'upload' && (
        <div className="cm-panel">
          <div className="cm-panel-head">
            <h2>Upload</h2>
          </div>
          <div className="cm-upload-box">
            <strong className="text-[15px] font-bold text-[#25231f]">Upload a file</strong>
            <p className="text-xs text-[#77746d] m-0">
              Choose a case document or room resource to upload
            </p>
            <label className="cm-upload-trigger">
              <span>{uploadingCaseFile ? 'Uploading…' : 'Choose File'}</span>
              <input
                type="file"
                disabled={uploadingCaseFile}
                className="hidden"
                accept=".pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.zip"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;

                  setUploadedFileName(file.name);
                  if (!activeRoundId) {
                    setNotification(
                      `Unable to upload "${file.name}": no active round exists in this room yet.`
                    );
                    return;
                  }

                  setUploadingCaseFile(true);
                  setNotification(`Uploading "${file.name}" to room storage...`);
                  try {
                    const formData = new FormData();
                    formData.append('roundId', activeRoundId);
                    formData.append('title', file.name);
                    formData.append('scheduledReleaseUtc', new Date().toISOString());
                    formData.append('file', file);

                    const res = await uploadCaseDocumentAction(formData);
                    if (!res.success) {
                      throw new Error(res.error || 'Upload failed');
                    }

                    addHistory(`Uploaded room file: ${file.name}`);
                    setNotification(`File "${file.name}" uploaded and released for room distribution.`);
                  } catch (err: any) {
                    setNotification(err?.message || `Failed to upload "${file.name}".`);
                  } finally {
                    setUploadingCaseFile(false);
                  }
                }}
              />
            </label>
            <p className="text-xs font-medium text-[#77746d] m-0">
              {uploadedFileName ? (
                <span className="font-semibold text-[#527d59]">Selected: {uploadedFileName}</span>
              ) : (
                'No file chosen'
              )}
            </p>
          </div>
        </div>
      )}

      {/* TAB 3: ANNOUNCEMENTS */}
      {activeTab === 'announcements' && (
        <div className="cm-panel">
          <div className="cm-panel-head">
            <h2>Announcements</h2>
          </div>
          <form onSubmit={handlePublishAnnouncement} className="cm-announcement-form">
            <input
              type="text"
              placeholder="Announcement title"
              required
              value={annTitle}
              onChange={(e) => {
                setAnnTitle(e.target.value);
                setAnnPublished(false);
              }}
              className="cm-field"
            />
            <textarea
              placeholder="Write an announcement..."
              required
              rows={5}
              value={annBody}
              onChange={(e) => {
                setAnnBody(e.target.value);
                setAnnPublished(false);
              }}
              className="cm-field"
              style={{ minHeight: '130px', resize: 'vertical' }}
            />
            {annError && (
              <div className="rounded-xl border border-[#f5c2b8] bg-[#fbe9e3] px-4 py-2.5 text-xs font-medium text-[#c94727]">
                {annError}
              </div>
            )}
            <div className="flex items-center gap-3 pt-1">
              <button
                type="submit"
                disabled={annSubmitting}
                className="cm-btn-orange"
                style={{ background: '#c94727', padding: '10px 18px' }}
              >
                {annSubmitting ? 'Publishing…' : 'Publish announcement'}
              </button>
              {annPublished && (
                <span className="text-xs font-semibold text-[#527d59]">
                  Announcement published to {roomName}.
                </span>
              )}
            </div>
          </form>
          {roomAnnouncements.length > 0 && (
            <div className="border-t border-[#efe7dc] px-6 pt-5 pb-6 space-y-3">
              <div className="text-xs font-bold uppercase tracking-wider text-[#8d857b]">
                Published &amp; Draft Announcements ({roomAnnouncements.length})
              </div>
              {roomAnnouncements.map((a) => (
                <div key={a.id} className="rounded-xl border border-[#ebe3d8] bg-[#fcfaf7] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-bold text-[#25231f]">{a.title}</span>
                    <span className="rounded-full bg-[#eaf5ee] px-2.5 py-0.5 text-[11px] font-bold text-[#26784f]">
                      {a.status}
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs text-[#554f48] whitespace-pre-wrap">{a.body}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: HISTORY */}
      {activeTab === 'history' && (
        <div className="cm-panel">
          <div className="cm-panel-head">
            <h2>History</h2>
            <span className="cm-count-pill">{history.length} Events</span>
          </div>
          <div className="cm-history-list">
            {history.map((item, i) => (
              <div key={i} className="cm-history-row">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold text-[#25231f]">{item.action}</div>
                  <div className="text-xs text-[#77746d] mt-1">Actor: {item.actor}</div>
                </div>
                <span className="text-xs font-mono text-[#77746d] shrink-0">{item.time}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Check-In Desk Verification Modal */}
      {showCheckInModal && (
        <div className="cm-modal-backdrop" onClick={() => setShowCheckInModal(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Participant Check-In Codes"
            className="cm-modal-card cm-modal-card--wide"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="cm-modal-header">
              <div>
                <div className="cm-eyebrow">DESK VERIFICATION</div>
                <h2 className="text-lg font-extrabold text-[#25231f] mt-1 m-0">
                  Participant Check-In Codes
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShowCheckInModal(false)}
                className="cm-modal-close"
                aria-label="Close modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#e7dfd5] bg-[#faf7f2] px-4 py-3 text-xs">
              <div className="text-[#4a453f] min-w-0 flex-1">
                {isLoginLocked ? (
                  <span>
                    <strong className="text-[#c94727]">Room Locked:</strong> Participants must enter their 6-digit code below to sign in. Sharing the code automatically marks them Checked In upon entry.
                  </span>
                ) : (
                  <span>
                    <strong className="text-[#26784f]">Room Open:</strong> Participants can sign in directly with username and password without a desk code.
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={handleToggleRoomLock}
                disabled={togglingRoomLock}
                className={isLoginLocked ? 'cm-top-action' : 'cm-btn-orange'}
              >
                {togglingRoomLock
                  ? 'Updating…'
                  : isLoginLocked
                  ? 'Open Room'
                  : 'Lock Room'}
              </button>
            </div>
            {roomLockError && (
              <div className="mb-3 flex items-center justify-between gap-2 rounded-xl border border-[#f5c2b8] bg-[#fbe9e3] px-4 py-2.5 text-xs font-medium text-[#c94727]">
                <span>{roomLockError}</span>
                <button
                  type="button"
                  onClick={() => setRoomLockError(null)}
                  className="font-bold uppercase opacity-75 hover:opacity-100 cursor-pointer shrink-0"
                >
                  Dismiss
                </button>
              </div>
            )}
            <div className="cm-modal-list">
              {verifications.map((v) => (
                <div key={v.id} className="cm-modal-row">
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-[#25231f]">
                      {v.fullName} · <span className="text-[#c94727]">{v.teamCode}</span>
                    </div>
                    <div className="text-xs text-[#77746d] mt-0.5">{v.teamName}</div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="cm-code-pill">
                      {revealedCodes[v.id] ? v.code : '••••••'}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setRevealedCodes((prev) => ({ ...prev, [v.id]: !prev[v.id] }))
                      }
                      className="cm-modal-close"
                      title="Toggle code visibility"
                      aria-label={revealedCodes[v.id] ? `Hide code for ${v.teamCode}` : `Reveal code for ${v.teamCode}`}
                    >
                      {revealedCodes[v.id] ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                    {v.status === 'CHECKED_IN' ? (
                      <span className="cm-status-pill">Checked In</span>
                    ) : v.status === 'EXPIRED' ? (
                      <span className="inline-flex items-center rounded-full border border-[#f2c6c2] bg-[#fdf2f1] px-2.5 py-0.5 text-xs font-bold text-[#b43c32]">
                        Expired
                      </span>
                    ) : (
                      <span className="inline-flex items-center rounded-full border border-[#f3d9a4] bg-[#fef6e7] px-2.5 py-0.5 text-xs font-bold text-[#a16207]">
                        Pending Code
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setDeleteVerificationError(null);
                        setPendingDeleteVerification(v);
                      }}
                      className="cm-modal-close"
                      style={{ color: '#c94727' }}
                      title="Remove check-in code"
                      aria-label={`Remove check-in code for ${v.fullName}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {pendingDeleteVerification && (
              <div
                style={{
                  marginTop: '16px',
                  padding: '14px 16px',
                  borderRadius: '10px',
                  border: '1px solid #f3c6bf',
                  background: '#fff6f5',
                }}
              >
                <div className="text-sm font-bold text-[#25231f]">
                  Delete check-in code for {pendingDeleteVerification.fullName} (
                  {pendingDeleteVerification.teamCode})?
                </div>
                <p className="text-xs text-[#77746d] mt-1 mb-3">
                  This permanently deletes the verification record from the database and cannot be undone.
                </p>
                {deleteVerificationError && (
                  <p className="text-xs font-semibold text-[#c94727] mb-3">
                    {deleteVerificationError}
                  </p>
                )}
                <div className="cm-actions-row">
                  <button
                    type="button"
                    disabled={deletingVerification}
                    onClick={() => {
                      setDeleteVerificationError(null);
                      setPendingDeleteVerification(null);
                    }}
                    className="cm-top-action"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={deletingVerification}
                    onClick={handleConfirmDeleteVerification}
                    className="cm-btn-orange"
                    style={{ background: '#c94727' }}
                  >
                    {deletingVerification ? 'Deleting…' : 'Confirm Delete'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Issue Warning Modal */}
      {showWarningsModal && (
        <div className="cm-modal-backdrop" onClick={() => setShowWarningsModal(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Issue Participant Warning"
            className="cm-modal-card"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="cm-modal-header">
              <div>
                <div className="cm-eyebrow">DISCIPLINARY LOG</div>
                <h2 className="text-lg font-extrabold text-[#25231f] mt-1 m-0">
                  Issue Participant Warning
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShowWarningsModal(false)}
                className="cm-modal-close"
                aria-label="Close modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleIssueWarning} className="space-y-3">
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-[#77746d] mb-1">
                  Participant ID
                </label>
                <select
                  value={warningTargetId}
                  onChange={(e) => setWarningTargetId(e.target.value)}
                  className="w-full rounded-lg border border-[#e5dfd5] p-2.5 text-sm bg-white"
                >
                  {participants.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} (Warnings: {p.warnings})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-[#77746d] mb-1">
                  Warning Reason
                </label>
                <textarea
                  required
                  rows={3}
                  value={warningReason}
                  onChange={(e) => setWarningReason(e.target.value)}
                  placeholder="Describe violation or time infraction..."
                  className="w-full rounded-lg border border-[#e5dfd5] p-2.5 text-sm outline-none focus:border-[#c94727]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowWarningsModal(false)}
                  className="cm-top-action"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="cm-btn-orange"
                  style={{ background: '#c94727' }}
                >
                  Issue Warning
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppShell>
  );
}
