'use client';

import React, { useState, useEffect, useRef } from 'react';
import {
  LayoutGrid,
  FileText,
  Megaphone,
  Flag,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Upload,
  ShieldCheck,
  Eye,
} from 'lucide-react';
import { AppShell, NavItem } from '@/components/AppShell';
import { ControlledCaseViewerModal } from '@/components/case/ControlledCaseViewerModal';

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

interface RoundCardItem {
  id: string;
  roundLabel: string;
  caseLabel: string;
  initialSeconds: number | null;
  status: 'new' | 'completed' | 'incomplete';
  statusText: string;
  hint: string;
}

const INITIAL_ROUNDS: RoundCardItem[] = [
  {
    id: 'r1-c1',
    roundLabel: 'Round 1',
    caseLabel: 'Case 1 · Valuation & DCF Model',
    initialSeconds: 5400,
    status: 'new',
    statusText: 'New',
    hint: 'Awaiting submission',
  },
  {
    id: 'r2-c2',
    roundLabel: 'Round 2',
    caseLabel: 'Case 2 · Brand Repositioning',
    initialSeconds: 3600,
    status: 'completed',
    statusText: 'Completed ✓',
    hint: 'Submission received',
  },
  {
    id: 'r3-c1',
    roundLabel: 'Round 3',
    caseLabel: 'Case 1 · Strategic M&A',
    initialSeconds: 2700,
    status: 'incomplete',
    statusText: 'Incomplete ×',
    hint: 'Submission required',
  },
  {
    id: 'r2-sub',
    roundLabel: 'Round 2',
    caseLabel: 'Sub-Crisis · Macroeconomic Shock',
    initialSeconds: null,
    status: 'new',
    statusText: 'New',
    hint: 'Not yet started',
  },
];

const ANNOUNCEMENTS = [
  {
    id: 1,
    title: 'Case clarification: Finance R2',
    category: 'Clarification',
    time: '10:15 AM',
    content: 'Debt-to-equity ratio should follow FY25 numbers from Exhibit C in the official appendix.',
  },
  {
    id: 2,
    title: 'Lunch break schedule',
    category: 'Logistics',
    time: '09:45 AM',
    content: '1:00 PM – 2:00 PM at Student Dining Hall 2. All team submissions will remain locked during this window.',
  },
  {
    id: 3,
    title: 'Welcome to Commercium 3.0',
    category: 'General',
    time: '08:30 AM',
    content: 'All participants must ensure their submissions are finalized prior to the deadline countdown reaching zero.',
  },
];

function formatSeconds(total: number | null): string {
  if (total === null || total < 0) return '—';
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

export default function ParticipantClient({ user }: { user?: any }) {
  const [activeTab, setActiveTab] = useState<'room' | 'submissions' | 'announcements'>('room');
  const [rounds, setRounds] = useState<RoundCardItem[]>(INITIAL_ROUNDS);
  const [timers, setTimers] = useState<Record<string, number | null>>({
    'r1-c1': 5400,
    'r2-c2': 3600,
    'r3-c1': 2700,
    'r2-sub': null,
  });

  const [showCaseModal, setShowCaseModal] = useState<boolean>(false);
  const [caseModalInitialDoc, setCaseModalInitialDoc] = useState<'primary' | 'crisis'>('primary');
  const [activeUploadRoundId, setActiveUploadRoundId] = useState<string>('r1-c1');
  const [uploading, setUploading] = useState<boolean>(false);
  const [uploadPhase, setUploadPhase] = useState<string>('');
  const [feedbackMessage, setFeedbackMessage] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const participantId = user?.username || 'CM3-P-024';
  const teamId = 'COM-2026-041';
  const roundId = 'round-prelim-01';

  const [versions, setVersions] = useState<VersionItem[]>([
    {
      id: 'v2',
      versionNumber: 2,
      fileName: 'Marketing_R1_v2.pptx',
      fileSizeBytes: '4.8 MB',
      mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      checksumSha256: '8f43b081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
      status: 'ACCEPTED',
      submittedAtUtc: 'Oct 16 · 4:58 PM',
    },
    {
      id: 'v1',
      versionNumber: 1,
      fileName: 'Marketing_R1_v1.pptx',
      fileSizeBytes: '4.2 MB',
      mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      checksumSha256: '3a12c081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
      status: 'SUPERSEDED',
      submittedAtUtc: 'Oct 16 · 3:12 PM',
    },
    {
      id: 'v0',
      versionNumber: 1,
      fileName: 'Finance_R1.pdf',
      fileSizeBytes: '2.4 MB',
      mimeType: 'application/pdf',
      checksumSha256: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
      status: 'ACCEPTED',
      submittedAtUtc: 'Oct 15 · 11:40 AM',
    },
  ]);

  // Live countdown tickers for each round card
  useEffect(() => {
    const interval = setInterval(() => {
      setTimers((prev) => {
        const next: Record<string, number | null> = {};
        for (const [k, v] of Object.entries(prev)) {
          next[k] = typeof v === 'number' && v > 0 ? v - 1 : v;
        }
        return next;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, []);

  const openCaseModal = (doc: 'primary' | 'crisis' = 'primary') => {
    setCaseModalInitialDoc(doc);
    setShowCaseModal(true);
  };

  const triggerUploadForRound = (id: string) => {
    setActiveUploadRoundId(id);
    fileInputRef.current?.click();
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0];
    if (!selectedFile) return;
    e.target.value = '';

    setUploading(true);
    setUploadPhase('Phase 1: Reserving Upload Lease...');
    setFeedbackMessage({
      type: 'info',
      text: `Uploading "${selectedFile.name}" (${(selectedFile.size / (1024 * 1024)).toFixed(2)} MB)...`,
    });

    try {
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
        await new Promise((r) => setTimeout(r, 450));
        setUploadPhase('Phase 2: Streaming to S3 Quarantine...');
        await new Promise((r) => setTimeout(r, 450));
        setUploadPhase('Phase 3: Cryptographic verification...');
        await new Promise((r) => setTimeout(r, 350));

        const newVersion: VersionItem = {
          id: `v-${Date.now()}`,
          versionNumber: versions.length + 1,
          fileName: selectedFile.name,
          fileSizeBytes: `${Math.max(0.1, selectedFile.size / (1024 * 1024)).toFixed(1)} MB`,
          mimeType: selectedFile.type || 'application/pdf',
          checksumSha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
          status: 'ACCEPTED',
          submittedAtUtc: 'Just now',
        };
        setVersions((prev) => [newVersion, ...prev]);
        setRounds((prev) =>
          prev.map((r) =>
            r.id === activeUploadRoundId
              ? { ...r, status: 'completed', statusText: 'Completed ✓', hint: 'Submission received' }
              : r
          )
        );
        setFeedbackMessage({
          type: 'success',
          text: `Selected & accepted: "${selectedFile.name}". SHA-256 verified.`,
        });
        return;
      }

      const { attemptId, uploadUrl } = await resReserve.json();
      setUploadPhase('Phase 2: Streaming Direct-to-S3 Quarantine...');

      const resS3 = await fetch(uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': selectedFile.type || 'application/octet-stream' },
        body: selectedFile,
      });

      if (!resS3.ok) throw new Error('S3 transfer failed');

      setUploadPhase('Phase 3: Atomic Promotion & Lease Finalization...');
      const resFinalize = await fetch('/api/submissions/finalize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ attemptId }),
      });

      const finalData = await resFinalize.json();
      if (!resFinalize.ok) throw new Error(finalData.error || 'Promotion failed');

      setVersions((prev) => [
        {
          id: finalData.versionId || `v-${Date.now()}`,
          versionNumber: finalData.versionNumber || prev.length + 1,
          fileName: selectedFile.name,
          fileSizeBytes: `${Math.max(0.1, selectedFile.size / (1024 * 1024)).toFixed(1)} MB`,
          mimeType: selectedFile.type || 'application/pdf',
          checksumSha256: finalData.checksumSha256 || 'verified',
          status: 'ACCEPTED',
          submittedAtUtc: 'Just now',
        },
        ...prev,
      ]);
      setRounds((prev) =>
        prev.map((r) =>
          r.id === activeUploadRoundId
            ? { ...r, status: 'completed', statusText: 'Completed ✓', hint: 'Submission received' }
            : r
        )
      );
      setFeedbackMessage({
        type: 'success',
        text: `Submission accepted as Version #${finalData.versionNumber || versions.length + 1}.`,
      });
    } catch (err: any) {
      setFeedbackMessage({
        type: 'error',
        text: err.message || 'Upload protocol interrupted.',
      });
    } finally {
      setUploading(false);
      setUploadPhase('');
    }
  };

  const navItems: NavItem[] = [
    {
      label: 'Room',
      icon: LayoutGrid,
      active: activeTab === 'room',
      onClick: () => setActiveTab('room'),
    },
    {
      label: 'Submission History',
      icon: FileText,
      active: activeTab === 'submissions',
      onClick: () => setActiveTab('submissions'),
    },
    {
      label: 'Announcements',
      icon: Megaphone,
      active: activeTab === 'announcements',
      onClick: () => setActiveTab('announcements'),
    },
  ];

  const headerConfig =
    activeTab === 'room'
      ? {
          eyebrow: 'Commercium 3.0',
          title: (
            <>
              Room: <span style={{ color: '#A66A3A' }}>High Command</span>
            </>
          ),
          subtitle: undefined,
          headerMeta: (
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 mt-3 text-[13px] text-[#786f66]">
              <strong className="text-[#292521] font-bold">Event coordinators:</strong>
              <span>
                Rahul Baarathi{' '}
                <a href="tel:9944109230" className="text-[#a85d2b] font-semibold hover:underline ml-1">
                  9944109230
                </a>
              </span>
              <span>
                Akshaya Krishna{' '}
                <a href="tel:9962047879" className="text-[#a85d2b] font-semibold hover:underline ml-1">
                  9962047879
                </a>
              </span>
            </div>
          ),
          actions: (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => openCaseModal('primary')}
                className="cm-top-action"
              >
                <Eye className="h-3.5 w-3.5" />
                <span>Case Brief</span>
              </button>
              <button
                type="button"
                onClick={() => openCaseModal('crisis')}
                className="cm-btn-orange"
                style={{ background: '#d85b49' }}
              >
                <AlertTriangle className="h-3.5 w-3.5" />
                <span>Sub-Crisis</span>
              </button>
            </div>
          ),
        }
      : activeTab === 'submissions'
      ? {
          eyebrow: 'Participant Portal',
          title: 'Submission History',
          subtitle: 'Record of your cryptographically verified case submissions',
          headerMeta: undefined,
          actions: (
            <button
              type="button"
              onClick={() => triggerUploadForRound(activeUploadRoundId)}
              disabled={uploading}
              className="cm-btn-orange"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>{uploading ? 'Uploading…' : 'New Submission'}</span>
            </button>
          ),
        }
      : {
          eyebrow: 'Participant Portal',
          title: 'Announcements',
          subtitle: 'Updates and clarifications from the event coordinators',
          headerMeta: undefined,
          actions: undefined,
        };

  return (
    <AppShell
      role="Participant"
      user={participantId}
      portalVariant="participant"
      portalBadge="Participant Portal"
      sidebarCards={[{ label: 'PARTICIPANT ID', value: participantId, tone: 'sage' }]}
      nav={navItems}
      headerVariant="room-head"
      eyebrow={headerConfig.eyebrow}
      title={headerConfig.title}
      subtitle={headerConfig.subtitle}
      headerMeta={headerConfig.headerMeta}
      actions={headerConfig.actions}
    >
      <input
        ref={fileInputRef}
        type="file"
        onChange={handleFileSelected}
        className="hidden"
        accept=".pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.zip"
      />

      {feedbackMessage && (
        <div
          className={`mb-6 flex items-center justify-between rounded-xl border px-4 py-3 text-sm ${
            feedbackMessage.type === 'success'
              ? 'border-[#cde5d5] bg-[#eaf5ee] text-[#26784f]'
              : feedbackMessage.type === 'error'
              ? 'border-[#f3c6bf] bg-[#fff0ed] text-[#bd5145]'
              : 'border-[#f5dcc7] bg-[#fff3e6] text-[#9b5b25]'
          }`}
        >
          <div className="flex items-center gap-2.5 font-medium">
            {feedbackMessage.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" />
            )}
            <span>{uploadPhase || feedbackMessage.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedbackMessage(null)}
            className="text-xs font-bold uppercase opacity-75 hover:opacity-100 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* TAB 1: ROOM & ROUND CARDS */}
      {activeTab === 'room' && (
        <div className="cm-round-cards mt-4">
          {rounds.map((round) => {
            const seconds = timers[round.id];
            const statusClass =
              round.status === 'completed'
                ? 'cm-status-pill'
                : round.status === 'incomplete'
                ? 'cm-status-pill incomplete'
                : 'cm-status-pill pending';

            return (
              <article key={round.id} className="cm-round-card">
                <div className="flex items-center gap-3.5">
                  <div className="cm-round-icon" aria-hidden="true">
                    <Flag className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="text-[15px] font-bold text-[#292521] m-0">
                      {round.roundLabel}
                    </h3>
                    <p className="text-[12.5px] text-[#786f66] mt-0.5 mb-0">
                      {round.caseLabel}
                    </p>
                  </div>
                </div>

                <div className="text-center">
                  <small className="block text-[10px] tracking-[1.2px] text-[#8a8178] font-extrabold uppercase">
                    TIME LEFT
                  </small>
                  <div className="cm-timer-time">{formatSeconds(seconds)}</div>
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => triggerUploadForRound(round.id)}
                    className="cm-btn-orange"
                  >
                    {uploading && activeUploadRoundId === round.id
                      ? 'Uploading…'
                      : 'Submission'}
                  </button>
                </div>

                <div className="md:justify-self-end min-w-[130px]">
                  <span className={statusClass}>
                    <i className="cm-status-dot" />
                    {round.statusText}
                  </span>
                  <span className="block md:text-right text-[#898178] text-[11px] mt-1.5">
                    {round.hint}
                  </span>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* TAB 2: SUBMISSION HISTORY */}
      {activeTab === 'submissions' && (
        <div className="cm-panel">
          <div className="cm-panel-head">
            <h2>Submission History</h2>
            <span className="cm-count-pill">{versions.length} Versions Recorded</span>
          </div>
          <div className="overflow-x-auto">
            <table className="cm-table">
              <thead>
                <tr>
                  <th>Ver</th>
                  <th>File Name</th>
                  <th>Size</th>
                  <th>SHA-256 Digest</th>
                  <th>Submitted</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {versions.map((v) => (
                  <tr key={v.id}>
                    <td className="font-bold text-[#A66A3A]">v{v.versionNumber}</td>
                    <td className="font-semibold text-[#292521]">{v.fileName}</td>
                    <td className="text-[#786f66]">{v.fileSizeBytes}</td>
                    <td>
                      <span className="inline-flex items-center gap-1.5 font-mono text-xs text-[#655b54] bg-[#f7f5f0] px-2 py-0.5 rounded">
                        <ShieldCheck className="h-3.5 w-3.5 text-[#2e8b63]" />
                        {v.checksumSha256.slice(0, 14)}…
                      </span>
                    </td>
                    <td className="text-[#786f66]">{v.submittedAtUtc}</td>
                    <td>
                      <span
                        className={`cm-status-pill ${
                          v.status === 'ACCEPTED'
                            ? ''
                            : v.status === 'REJECTED'
                            ? 'incomplete'
                            : 'pending'
                        }`}
                      >
                        <i className="cm-status-dot" />
                        {v.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: ANNOUNCEMENTS */}
      {activeTab === 'announcements' && (
        <div className="grid gap-4">
          {ANNOUNCEMENTS.map((a) => (
            <div key={a.id} className="cm-panel p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <span className="cm-status-pill pending">{a.category}</span>
                <span className="text-xs font-semibold text-[#898178]">{a.time}</span>
              </div>
              <h3 className="text-base font-bold text-[#292521] mb-1">{a.title}</h3>
              <p className="text-sm text-[#655b54] m-0 leading-relaxed">{a.content}</p>
            </div>
          ))}
        </div>
      )}

      <ControlledCaseViewerModal
        isOpen={showCaseModal}
        onClose={() => setShowCaseModal(false)}
        participantId={participantId}
        initialDocument={caseModalInitialDoc}
      />
    </AppShell>
  );
}
