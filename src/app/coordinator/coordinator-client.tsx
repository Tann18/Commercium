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
  Check,
  X,
} from 'lucide-react';
import { AppShell, NavItem } from '@/components/AppShell';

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
  { time: '10:14 AM', actor: 'CM3-C-001', action: 'Opened Room High Command for Round 1' },
  { time: '09:00 AM', actor: 'admin@commercium.io', action: 'Round 1 Case Document officially released' },
];

export default function CoordinatorClient({ user }: { user?: any }) {
  const [activeTab, setActiveTab] = useState<'participants' | 'upload' | 'announcements' | 'history'>(
    'participants'
  );
  const [participants, setParticipants] = useState<ParticipantRow[]>(INITIAL_PARTICIPANTS);
  const [verifications, setVerifications] = useState<DeskVerificationItem[]>(INITIAL_VERIFICATIONS);
  const [revealedCodes, setRevealedCodes] = useState<Record<string, boolean>>({});
  const [history, setHistory] = useState<HistoryEntry[]>(INITIAL_HISTORY);
  const [notification, setNotification] = useState<string | null>(null);

  // Modals for top-right Check In & Warnings buttons
  const [showCheckInModal, setShowCheckInModal] = useState(false);
  const [showWarningsModal, setShowWarningsModal] = useState(false);
  const [warningTargetId, setWarningTargetId] = useState<string>(INITIAL_PARTICIPANTS[0].id);
  const [warningReason, setWarningReason] = useState('');

  // Upload & Announcement state
  const [uploadedFileName, setUploadedFileName] = useState<string>('');
  const [annTitle, setAnnTitle] = useState('');
  const [annBody, setAnnBody] = useState('');
  const [annPublished, setAnnPublished] = useState(false);

  const coordId = user?.username || 'CM3-C-001';

  useEffect(() => {
    fetch('/api/coordinator/verifications')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.verifications && data.verifications.length > 0) {
          setVerifications(data.verifications);
        }
      })
      .catch(() => {});
  }, []);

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

  const handleToggleCheckIn = (id: string) => {
    setParticipants((prev) =>
      prev.map((p) => {
        if (p.id !== id) return p;
        const nextChecked = !p.checkedIn;
        addHistory(`${nextChecked ? 'Checked in' : 'Reverted check-in for'} ${p.code}`);
        return { ...p, checkedIn: nextChecked };
      })
    );
  };

  const handleApproveVerification = async (verificationId: string) => {
    try {
      await fetch(`/api/coordinator/verifications/${verificationId}/approve`, {
        method: 'POST',
      });
    } catch {}

    setVerifications((prev) =>
      prev.map((v) =>
        v.id === verificationId
          ? { ...v, status: 'CHECKED_IN', usedAtUtc: new Date().toISOString() }
          : v
      )
    );
    const target = verifications.find((v) => v.id === verificationId);
    if (target) {
      setParticipants((prev) =>
        prev.map((p) => (p.code === target.teamCode ? { ...p, checkedIn: true } : p))
      );
      addHistory(`Approved 6-digit desk code for ${target.teamCode}`);
    }
    setNotification('Participant desk check-in verified and terminal unlocked.');
  };

  const handleIssueWarning = (e: React.FormEvent) => {
    e.preventDefault();
    const target = participants.find((p) => p.id === warningTargetId);
    if (!target) return;
    setParticipants((prev) =>
      prev.map((p) => (p.id === warningTargetId ? { ...p, warnings: p.warnings + 1 } : p))
    );
    addHistory(`Issued warning to ${target.code}: ${warningReason}`);
    setNotification(`Warning issued to ${target.code}.`);
    setWarningReason('');
    setShowWarningsModal(false);
  };

  const handlePublishAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await fetch('/api/coordinator/announcements', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: annTitle, content: annBody }),
      });
    } catch {}
    setAnnPublished(true);
    addHistory(`Published announcement: "${annTitle}"`);
    setNotification(`Announcement "${annTitle}" broadcast to High Command room.`);
    setAnnTitle('');
    setAnnBody('');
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
        { label: 'ROOM', value: 'High command', tone: 'sage' },
      ]}
      nav={navItems}
      headerVariant="topline"
      eyebrow="COMMERCIUM 3.0"
      title={
        <>
          COORDINATOR <span style={{ color: '#c94727' }}>ROOM</span>
        </>
      }
      actions={
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => setShowCheckInModal(true)}
            className="cm-top-action"
          >
            <KeyRound className="h-3.5 w-3.5" />
            <span>Check In</span>
          </button>
          <button
            type="button"
            onClick={() => setShowWarningsModal(true)}
            className="cm-top-action"
          >
            <AlertTriangle className="h-3.5 w-3.5 text-[#c94727]" />
            <span>Warnings</span>
          </button>
        </div>
      }
    >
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
          <div className="p-6">
            <div className="rounded-xl border border-dashed border-[#d8d0c4] bg-[#fdfcf9] p-10 text-center">
              <strong className="block text-base text-[#25231f]">Upload a file</strong>
              <p className="text-xs text-[#77746d] mt-1 mb-4">
                Choose a case document or room resource to upload
              </p>
              <input
                type="file"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    setUploadedFileName(file.name);
                    addHistory(`Uploaded room file: ${file.name}`);
                    setNotification(`File "${file.name}" staged for room distribution.`);
                  }
                }}
                className="mx-auto block text-xs text-[#514e48]"
              />
              {uploadedFileName && (
                <p className="mt-3 text-xs font-semibold text-[#527d59]">
                  Selected: {uploadedFileName}
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: ANNOUNCEMENTS */}
      {activeTab === 'announcements' && (
        <div className="cm-panel">
          <div className="cm-panel-head">
            <h2>Announcements</h2>
          </div>
          <form onSubmit={handlePublishAnnouncement} className="p-6 grid gap-3.5">
            <input
              type="text"
              placeholder="Announcement title"
              required
              value={annTitle}
              onChange={(e) => {
                setAnnTitle(e.target.value);
                setAnnPublished(false);
              }}
              className="w-full rounded-lg border border-[#e5dfd5] p-3 text-sm outline-none focus:border-[#c94727]"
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
              className="w-full rounded-lg border border-[#e5dfd5] p-3 text-sm outline-none focus:border-[#c94727]"
            />
            <div className="flex items-center gap-3">
              <button
                type="submit"
                className="cm-btn-orange"
                style={{ background: '#c94727' }}
              >
                Publish announcement
              </button>
              {annPublished && (
                <span className="text-xs font-semibold text-[#527d59]">
                  Announcement published to High Command.
                </span>
              )}
            </div>
          </form>
        </div>
      )}

      {/* TAB 4: HISTORY */}
      {activeTab === 'history' && (
        <div className="cm-panel">
          <div className="cm-panel-head">
            <h2>History</h2>
            <span className="cm-count-pill">{history.length} Events</span>
          </div>
          <div className="divide-y divide-[#f0ede7]">
            {history.map((item, i) => (
              <div key={i} className="flex items-center justify-between gap-4 px-5 py-4 text-sm">
                <div>
                  <div className="font-semibold text-[#25231f]">{item.action}</div>
                  <div className="text-xs text-[#77746d] mt-0.5">Actor: {item.actor}</div>
                </div>
                <span className="text-xs font-mono text-[#77746d] shrink-0">{item.time}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Check-In Desk Verification Modal */}
      {showCheckInModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-xl rounded-2xl border border-[#e8e3da] bg-white p-6 shadow-2xl">
            <div className="flex items-center justify-between mb-4">
              <div>
                <div className="cm-eyebrow">DESK VERIFICATION</div>
                <h2 className="text-lg font-extrabold text-[#25231f] mt-1">
                  Participant Check-In Codes
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShowCheckInModal(false)}
                className="rounded-lg p-1.5 text-[#77746d] hover:bg-[#f3eee6]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="divide-y divide-[#f0ede7] max-h-80 overflow-y-auto">
              {verifications.map((v) => (
                <div key={v.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <div className="text-sm font-bold text-[#25231f]">
                      {v.fullName} · <span className="text-[#c94727]">{v.teamCode}</span>
                    </div>
                    <div className="text-xs text-[#77746d]">{v.teamName}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-bold bg-[#f7f5f0] px-2.5 py-1 rounded border border-[#e8e3da]">
                      {revealedCodes[v.id] ? v.code : '••••••'}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setRevealedCodes((prev) => ({ ...prev, [v.id]: !prev[v.id] }))
                      }
                      className="p-1.5 rounded border border-[#e8e3da] text-[#514e48]"
                      title="Toggle code visibility"
                    >
                      {revealedCodes[v.id] ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                    {v.status === 'CHECKED_IN' ? (
                      <span className="cm-status-pill">Checked In</span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleApproveVerification(v.id)}
                        className="cm-btn-orange !py-1.5 !px-3"
                      >
                        <Check className="h-3.5 w-3.5" />
                        <span>Approve</span>
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Issue Warning Modal */}
      {showWarningsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-2xl border border-[#e8e3da] bg-white p-6 shadow-2xl">
            <div className="flex items-center justify-between mb-4">
              <div>
                <div className="cm-eyebrow">DISCIPLINARY LOG</div>
                <h2 className="text-lg font-extrabold text-[#25231f] mt-1">
                  Issue Participant Warning
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShowWarningsModal(false)}
                className="rounded-lg p-1.5 text-[#77746d] hover:bg-[#f3eee6]"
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
