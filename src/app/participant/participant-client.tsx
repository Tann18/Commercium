'use client';

import React, { useState, useEffect, useRef } from 'react';
import {
  LayoutGrid,
  FileText,
  Megaphone,
  Flag,
  CheckCircle2,
  AlertCircle,
  ArrowLeft,
  Plus,
  X,
  Lock,
  Send,
} from 'lucide-react';
import { AppShell, NavItem } from '@/components/AppShell';

interface VersionItem {
  id: string;
  versionNumber: number;
  fileName: string;
  fileSizeBytes: string;
  mimeType: string;
  roundLabel?: string;
  checksumSha256: string;
  status: 'ACCEPTED' | 'LATE' | 'SUPERSEDED' | 'REJECTED';
  submittedAtUtc: string;
}

interface CaseSections {
  overview: string;
  context: string;
  deliverables: string[];
}

interface CaseDocItem {
  id: string;
  title: string;
  mimeType: string;
}

interface RoundCardItem {
  id: string;
  roundLabel: string;
  caseLabel: string;
  initialSeconds: number | null;
  status: 'new' | 'completed' | 'incomplete';
  statusText: string;
  hint: string;
  caseSections?: CaseSections;
  caseDocuments?: CaseDocItem[];
}

const DEFAULT_CASE_SECTIONS: CaseSections = {
  overview:
    'Kestrel Mobility Pvt. Ltd. is a mid-stage electric two-wheeler manufacturer evaluating a Series C capital raise of INR 420 Crore. Management has shared three-year unit economics, battery pack BOM projections, and regional dealership expansion plans.',
  context:
    'Over the past four quarters, lithium-ion cell prices declined 14%, while warranty claims in Tier-2 hubs rose 2.1% due to thermal stress. Your team must evaluate whether Kestrel should verticalize battery pack assembly or lock in a 36-month Tier-1 supplier contract, and construct a 5-year DCF valuation under base, upside, and stress scenarios.',
  deliverables: [
    'Executive Summary Deck (PDF/PPTX, max 12 slides) covering strategic recommendation and capital allocation.',
    '5-Year DCF & Unit Economics Model (XLSX or PDF export) with WACC sensitivity table.',
    'Risk Matrix addressing supplier concentration, FAME subsidy phase-out, and working capital cycle.',
  ],
};

const INITIAL_ROUNDS: RoundCardItem[] = [
  {
    id: 'r1-c1',
    roundLabel: 'Round 1',
    caseLabel: 'Case 1 · Valuation & DCF Model',
    initialSeconds: 5400,
    status: 'new',
    statusText: 'New',
    hint: 'Click to open case & submit',
    caseSections: DEFAULT_CASE_SECTIONS,
  },
  {
    id: 'r2-c2',
    roundLabel: 'Round 2',
    caseLabel: 'Case 2 · Brand Repositioning',
    initialSeconds: 3600,
    status: 'completed',
    statusText: 'Completed ✓',
    hint: 'Submission received',
    caseSections: {
      overview:
        'Aurelia Naturals, a heritage personal-care brand with strong offline presence in South India, is experiencing stagnant urban Gen-Z market share despite 18% category growth in D2C channels.',
      context:
        'Competitors are capturing 62% of digital discovery through ingredient-led positioning and micro-creator campaigns. Design a 12-month omnichannel repositioning roadmap without cannibalizing existing general-trade distributor margins.',
      deliverables: [
        'Brand Architecture & Positioning Memo (PDF/DOCX).',
        '12-Month Marketing Mix & CAC/LTV Forecast (PDF/XLSX).',
      ],
    },
  },
  {
    id: 'r3-c1',
    roundLabel: 'Round 3',
    caseLabel: 'Case 1 · Strategic M&A',
    initialSeconds: 2700,
    status: 'incomplete',
    statusText: 'Incomplete ×',
    hint: 'Submission required',
    caseSections: {
      overview:
        'Vanguard Logistics is considering acquiring 70% of SwiftCold Chain, a temperature-controlled pharma freight operator with 140 refrigerated vehicles and INR 88 Crore in net debt.',
      context:
        'Assess post-merger synergies, fleet utilization uplift, regulatory cold-chain compliance CapEx, and propose an earn-out structure that protects Vanguard against customer churn in the top 5 pharma accounts.',
      deliverables: [
        'M&A Deal Thesis & Valuation Bridge (PDF/PPTX).',
        'Post-Merger Integration 100-Day Plan (PDF/DOCX).',
      ],
    },
  },
  {
    id: 'r2-sub',
    roundLabel: 'Sub-Crisis',
    caseLabel: 'Sub-Crisis · Macroeconomic Shock',
    initialSeconds: null,
    status: 'new',
    statusText: 'New',
    hint: 'Click to open case & submit',
    caseSections: {
      overview:
        'Breaking Macro Update: Central Bank unexpectedly hikes benchmark repo rates by 75 bps while import tariffs on specialty components increase by 8% effective immediately.',
      context:
        'Revise your working capital assumptions, debt-service coverage ratio, and pricing pass-through strategy to preserve EBITDA margins over the next four quarters.',
      deliverables: [
        'Crisis Response Brief (PDF, max 4 pages) detailing revised financing and pricing actions.',
      ],
    },
  },
];

const ANNOUNCEMENTS = [
  {
    id: 1,
    title: 'Round 1 Case Brief Released',
    category: 'Official',
    time: '09:30 AM',
    content:
      'The Round 1 Primary Case Study is now unlocked. Open the round card in your Room tab to read the case and upload your deliverable before the countdown expires.',
  },
  {
    id: 2,
    title: 'File Format Policy',
    category: 'Compliance',
    time: '09:15 AM',
    content:
      'All deliverables must be submitted as PDF, DOCX, PPTX, or XLSX. Ensure team blind codes are used in place of institution names.',
  },
  {
    id: 3,
    title: 'Welcome to Commercium 3.0',
    category: 'General',
    time: '08:30 AM',
    content:
      'All participants must ensure their submissions are finalized prior to the deadline countdown reaching zero.',
  },
];

function formatSeconds(total: number | null): string {
  if (total === null || total < 0) return '—';
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

function getFileTypeLabel(fileName: string, mimeType: string): string {
  const ext = fileName.split('.').pop()?.trim().toUpperCase();
  if (ext && ext.length <= 5) return ext;
  const lower = (mimeType || '').toLowerCase();
  if (lower.includes('pdf')) return 'PDF';
  if (lower.includes('presentation') || lower.includes('powerpoint')) return 'PPTX';
  if (lower.includes('wordprocessing') || lower.includes('msword')) return 'DOCX';
  if (lower.includes('spreadsheet') || lower.includes('excel')) return 'XLSX';
  return 'FILE';
}

function inferMimeType(file: File): string {
  if (file.type && file.type !== 'application/octet-stream') {
    return file.type;
  }
  const ext = file.name.split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'pdf':
      return 'application/pdf';
    case 'docx':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    case 'doc':
      return 'application/msword';
    case 'pptx':
      return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
    case 'xlsx':
      return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    case 'zip':
      return 'application/zip';
    default:
      return file.type || 'application/pdf';
  }
}

export default function ParticipantClient({
  user,
  assignedTeamId,
  assignedRoomName,
  assignedTeamCode,
  assignedCoordinators,
  clientIp: _clientIp,
  initialRounds,
  initialVersions,
}: {
  user?: any;
  assignedTeamId?: string;
  assignedRoomName?: string;
  assignedTeamCode?: string;
  assignedCoordinators?: { name: string; contact: string }[];
  clientIp?: string;
  initialRounds?: RoundCardItem[];
  initialVersions?: VersionItem[];
}) {
  const [activeTab, setActiveTab] = useState<'room' | 'submissions' | 'announcements'>('room');
  const resolvedInitialRounds =
    initialRounds && initialRounds.length > 0 ? initialRounds : INITIAL_ROUNDS;
  const [rounds, setRounds] = useState<RoundCardItem[]>(resolvedInitialRounds);
  const [selectedRoundId, setSelectedRoundId] = useState<string | null>(null);
  const [timers, setTimers] = useState<Record<string, number | null>>(() => {
    const map: Record<string, number | null> = {};
    for (const r of resolvedInitialRounds) {
      map[r.id] = r.initialSeconds;
    }
    return map;
  });
  const [announcements, setAnnouncements] = useState(ANNOUNCEMENTS);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [pendingFilesByRound, setPendingFilesByRound] = useState<Record<string, File[]>>({});
  const [uploading, setUploading] = useState<boolean>(false);
  const [uploadPhase, setUploadPhase] = useState<string>('');
  const [copyWarning, setCopyWarning] = useState<string | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);

  const participantId = user?.username || assignedTeamCode || 'CM3-P-024';
  const roomDisplayName = assignedRoomName || 'Unassigned';
  const teamId = assignedTeamId || '';

  const [versions, setVersions] = useState<VersionItem[]>(
    assignedTeamId
      ? initialVersions || []
      : initialVersions && initialVersions.length > 0
      ? initialVersions
      : [
          {
            id: 'v2',
            versionNumber: 2,
            fileName: 'Marketing_R1_v2.pptx',
            fileSizeBytes: '4.8 MB',
            mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            roundLabel: 'Round 2',
            checksumSha256: '8f43b081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
            status: 'ACCEPTED',
            submittedAtUtc: 'Oct 16 · 4:58 PM',
          },
        ]
  );

  useEffect(() => {
    fetch('/api/participant/announcements', { credentials: 'same-origin', cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((payload) => {
        if (Array.isArray(payload?.data) && payload.data.length > 0) {
          setAnnouncements(
            payload.data.map((a: any) => ({
              id: a.id,
              title: a.title,
              category: a.round?.title || a.room?.name || 'Official',
              time: a.publishedAtUtc
                ? new Date(a.publishedAtUtc).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })
                : 'Published',
              content: a.body,
            }))
          );
        }
      })
      .catch(() => {});
  }, []);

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

  // Block copy/print/save shortcuts when viewing a case inline + send visibility telemetry
  useEffect(() => {
    if (activeTab !== 'room' || !selectedRoundId) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && ['c', 'p', 's', 'u', 'a'].includes(e.key.toLowerCase())) {
        e.preventDefault();
        setCopyWarning('Copying or printing case text is disabled during active competition.');
      }
    };
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      selectedRoundId
    );
    const sendTelemetry = (eventType: 'VISIBILITY_HIDDEN' | 'VISIBILITY_VISIBLE') => {
      if (!isUuid || !teamId) return;
      fetch('/api/participant/telemetry', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          roundId: selectedRoundId,
          eventType,
          clientTimestamp: new Date().toISOString(),
        }),
      }).catch(() => {});
    };
    const handleVisibilityChange = () => {
      sendTelemetry(document.hidden ? 'VISIBILITY_HIDDEN' : 'VISIBILITY_VISIBLE');
    };
    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [activeTab, selectedRoundId, teamId]);

  const handleOpenRound = (round: RoundCardItem) => {
    setSelectedRoundId(round.id);
    setCopyWarning(null);
    if (round.status === 'new') {
      setRounds((prev) =>
        prev.map((r) =>
          r.id === round.id
            ? { ...r, status: 'incomplete', statusText: 'Incomplete ×', hint: 'Submission required' }
            : r
        )
      );
    }
  };

  const handleBackToRounds = () => {
    setSelectedRoundId(null);
    setCopyWarning(null);
  };

  const handleFilesSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!selectedRoundId || files.length === 0) return;

    setPendingFilesByRound((prev) => ({
      ...prev,
      [selectedRoundId]: [...(prev[selectedRoundId] || []), ...files],
    }));
  };

  const handleRemovePendingFile = (rId: string, index: number) => {
    setPendingFilesByRound((prev) => ({
      ...prev,
      [rId]: (prev[rId] || []).filter((_, idx) => idx !== index),
    }));
  };

  const uploadSingleFile = async (selectedFile: File, targetRound: RoundCardItem) => {
    if (!teamId) {
      throw new Error('No active team assignment found for your account.');
    }

    const mimeType = inferMimeType(selectedFile);

    const resReserve = await fetch('/api/submissions/reserve', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        roundId: targetRound.id,
        teamId,
        expectedMimeType: mimeType,
        fileName: selectedFile.name,
        fileSizeBytes: selectedFile.size,
      }),
    });

    const formattedNow = new Date().toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });

    if (!resReserve.ok) {
      const errData = await resReserve.json().catch(() => ({}));
      throw new Error(errData.error || 'Unable to reserve upload slot for this round.');
    }

    const { attemptId, uploadUrl } = await resReserve.json();
    setUploadPhase('Phase 2: Streaming Direct-to-Storage Quarantine...');

    const resS3 = await fetch(uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': mimeType },
      body: selectedFile,
    });

    if (!resS3.ok) {
      const errBody = await resS3.json().catch(() => ({}));
      throw new Error(errBody.error || 'Storage transfer failed');
    }

    setUploadPhase('Phase 3: Atomic Promotion & Lease Finalization...');
    const resFinalize = await fetch('/api/submissions/finalize', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        attemptId,
        fileName: selectedFile.name,
        mimeType,
      }),
    });

    const finalData = await resFinalize.json();
    if (!resFinalize.ok) throw new Error(finalData.error || 'Promotion failed');

    if (finalData.status === 'REJECTED') {
      throw new Error(
        finalData.rejectionReason ||
          'File rejected during verification (ensure valid PDF or DOCX/PPTX/XLSX contents).'
      );
    }
    if (finalData.status === 'PENDING_RETRY') {
      throw new Error(
        finalData.rejectionReason ||
          'Upload could not be promoted cleanly right now. Please try submitting again.'
      );
    }

    const persistedStatus =
      finalData.status === 'LATE' ? ('LATE' as const) : ('ACCEPTED' as const);

    setVersions((prev) => [
      {
        id: finalData.submissionVersionId || `v-${Date.now()}`,
        versionNumber: finalData.versionNumber || prev.length + 1,
        fileName: selectedFile.name,
        fileSizeBytes: `${Math.max(0.1, selectedFile.size / (1024 * 1024)).toFixed(1)} MB`,
        mimeType,
        roundLabel: targetRound.roundLabel,
        checksumSha256: finalData.checksumSha256 || 'verified',
        status: persistedStatus,
        submittedAtUtc: formattedNow,
      },
      ...prev,
    ]);
  };

  const handleSubmitWork = async (targetRound: RoundCardItem) => {
    const filesToSubmit = pendingFilesByRound[targetRound.id] || [];
    if (filesToSubmit.length === 0) return;

    setUploading(true);
    setUploadPhase('Phase 1: Reserving Upload Lease...');
    setFeedbackMessage({
      type: 'info',
      text: `Submitting ${filesToSubmit.length} file(s) for ${targetRound.roundLabel}...`,
    });

    try {
      for (const file of filesToSubmit) {
        await uploadSingleFile(file, targetRound);
      }

      setPendingFilesByRound((prev) => ({ ...prev, [targetRound.id]: [] }));
      setRounds((prev) =>
        prev.map((r) =>
          r.id === targetRound.id
            ? { ...r, status: 'completed', statusText: 'Completed ✓', hint: 'Submission received' }
            : r
        )
      );
      setFeedbackMessage({
        type: 'success',
        text: `Submitted ${filesToSubmit.length} file(s) for ${targetRound.roundLabel}. SHA-256 verified.`,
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
      onClick: () => {
        setActiveTab('room');
        setSelectedRoundId(null);
      },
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

  const activeRound = selectedRoundId
    ? rounds.find((r) => r.id === selectedRoundId) || null
    : null;
  const activeCaseSections = activeRound?.caseSections || DEFAULT_CASE_SECTIONS;

  const headerConfig =
    activeTab === 'room' && activeRound
      ? {
          eyebrow: 'COMMERCIUM 3.0',
          title: activeRound.roundLabel,
          subtitle: activeRound.caseLabel,
          headerMeta: undefined,
          actions: (
            <div className="cm-actions-row items-center">
              <div className="text-right mr-2">
                <small className="block text-[10px] tracking-[1.2px] text-[#8a8178] font-extrabold uppercase">
                  TIME LEFT
                </small>
                <div className="cm-timer-time m-0" style={{ fontSize: '18px', lineHeight: 1.15, margin: 0 }}>
                  {formatSeconds(timers[activeRound.id])}
                </div>
              </div>
              <button
                type="button"
                onClick={handleBackToRounds}
                className="cm-top-action flex items-center gap-1.5"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Back</span>
              </button>
            </div>
          ),
        }
      : activeTab === 'room'
      ? {
          eyebrow: 'COMMERCIUM 3.0',
          title: `Room: ${roomDisplayName}`,
          subtitle: undefined,
          headerMeta: (
            <div className="cm-coord-row">
              <strong className="text-[#292521] font-bold">Event coordinators:</strong>
              {assignedCoordinators && assignedCoordinators.length > 0 ? (
                assignedCoordinators.map((c, idx) => (
                  <span key={`${c.contact}-${idx}`}>
                    {c.name}{' '}
                    <span className="text-[#a85d2b] font-semibold ml-1">{c.contact}</span>
                  </span>
                ))
              ) : (
                <>
                  <span>
                    Rahul Baarathi{' '}
                    <span className="text-[#a85d2b] font-semibold ml-1">9944109230</span>
                  </span>
                  <span>
                    Akshaya Krishna{' '}
                    <span className="text-[#a85d2b] font-semibold ml-1">9962047879</span>
                  </span>
                </>
              )}
            </div>
          ),
          actions: undefined,
        }
      : activeTab === 'submissions'
      ? {
          eyebrow: 'COMMERCIUM 3.0',
          title: 'Submission History',
          subtitle: 'Record of all submissions',
          headerMeta: undefined,
          actions: undefined,
        }
      : {
          eyebrow: 'COMMERCIUM 3.0',
          title: 'Announcements',
          subtitle: 'Updates and clarifications from the event coordinators',
          headerMeta: undefined,
          actions: undefined,
        };

  const handleOpenCaseDocument = async (caseDocId: string) => {
    try {
      const res = await fetch(`/api/cases/${encodeURIComponent(caseDocId)}/download`, {
        credentials: 'same-origin',
      });
      const json = await res.json();
      if (!res.ok || !json?.data?.downloadUrl) {
        throw new Error(json?.error || 'Unable to generate download link.');
      }
      window.open(json.data.downloadUrl, '_blank', 'noopener,noreferrer');
    } catch (err: any) {
      setFeedbackMessage({
        type: 'error',
        text: err.message || 'Unable to download case file.',
      });
    }
  };

  return (
    <AppShell
      role="Participant"
      user={participantId}
      portalVariant="participant"
      portalBadge="Participant Portal"
      sidebarCards={[
        { label: 'PARTICIPANT ID', value: participantId, tone: 'sage' },
        { label: 'ROOM', value: roomDisplayName, tone: 'sage' },
      ]}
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
        multiple
        onChange={handleFilesSelected}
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

      {/* TAB 1A: ROOM & ROUND CARDS */}
      {activeTab === 'room' && !activeRound && (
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
              <article
                key={round.id}
                onClick={() => handleOpenRound(round)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleOpenRound(round);
                  }
                }}
                className="cm-round-card cursor-pointer transition-all hover:border-[#e07a3b]"
              >
                <div className="cm-round-title">
                  <div className="cm-round-icon" aria-hidden="true">
                    <Flag className="h-5 w-5" />
                  </div>
                  <div className="cm-round-meta">
                    <h3>{round.roundLabel}</h3>
                    <p>{round.caseLabel}</p>
                  </div>
                </div>

                <div className="text-center">
                  <small className="block text-[10px] tracking-[1.2px] text-[#8a8178] font-extrabold uppercase">
                    TIME LEFT
                  </small>
                  <div className="cm-timer-time">{formatSeconds(seconds)}</div>
                </div>

                <div className="cm-round-state">
                  <span className={statusClass}>
                    <i className="cm-status-dot" />
                    {round.statusText}
                  </span>
                  <span className="cm-round-hint">{round.hint}</span>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* TAB 1B: FULL-PAGE INLINE CASE DISPLAY + SUBMISSION BOX (GOOGLE CLASSROOM STYLE) */}
      {activeTab === 'room' && activeRound && (
        <div className="space-y-5 mt-2">
          {copyWarning && (
            <div className="rounded-xl border border-[#f3c6bf] bg-[#fff0ed] px-4 py-2.5 text-xs font-semibold text-[#bd5145] flex items-center justify-between">
              <span className="flex items-center gap-2">
                <Lock className="h-3.5 w-3.5" />
                {copyWarning}
              </span>
              <button
                type="button"
                onClick={() => setCopyWarning(null)}
                className="text-[11px] uppercase font-bold"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Copy-Protected Scrollable Case Box */}
          <div className="cm-panel p-0 overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 border-b border-[#ebe4dc] bg-[#faf7f2]">
              <span className="text-xs font-extrabold uppercase tracking-wider text-[#655b54]">
                Case Display · Protected View
              </span>
              <span className="text-[11px] font-semibold text-[#8a8178] flex items-center gap-1.5">
                <Lock className="h-3 w-3 shrink-0" />
                Text copying disabled
              </span>
            </div>

            <div
              onCopy={(e) => {
                e.preventDefault();
                setCopyWarning('Copying text from the case brief is disabled.');
              }}
              onCut={(e) => e.preventDefault()}
              onContextMenu={(e) => {
                e.preventDefault();
                setCopyWarning('Right-click is disabled inside the case brief.');
              }}
              className="select-none max-h-[380px] overflow-y-auto p-6 space-y-5 text-sm text-[#292521] leading-relaxed"
            >
              <div>
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#a85d2b] mb-1.5">
                  Executive Overview
                </h3>
                <p className="m-0 text-[#3c352f]">{activeCaseSections.overview}</p>
              </div>

              <div>
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#a85d2b] mb-1.5">
                  Case Context & Constraints
                </h3>
                <p className="m-0 text-[#3c352f]">{activeCaseSections.context}</p>
              </div>

              <div className="rounded-xl border border-[#ebe4dc] bg-[#faf7f2] p-4">
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#292521] mb-2">
                  Required Deliverables
                </h3>
                <ul className="list-disc m-0 pl-5 space-y-1.5 text-[#3c352f]">
                  {activeCaseSections.deliverables.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              </div>

              {activeRound.caseDocuments && activeRound.caseDocuments.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {activeRound.caseDocuments.map((doc) => (
                    <button
                      key={doc.id}
                      type="button"
                      onClick={() => handleOpenCaseDocument(doc.id)}
                      className="cm-top-action flex items-center gap-1.5 text-xs"
                    >
                      <FileText className="h-3.5 w-3.5" />
                      <span>{doc.title}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Google Classroom-style Submissions Box */}
          <div className="cm-panel p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm font-extrabold uppercase tracking-wider text-[#292521] m-0">
                  Submissions
                </h3>
                <p className="text-xs text-[#786f66] mt-0.5 mb-0">
                  Attach your work from your computer or synced Drive folder, then click Submit.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                  className="cm-top-action flex items-center gap-1.5"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add Work</span>
                </button>
                <button
                  type="button"
                  disabled={uploading || (pendingFilesByRound[activeRound.id] || []).length === 0}
                  onClick={() => handleSubmitWork(activeRound)}
                  className="cm-btn-orange flex items-center gap-1.5 disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>{uploading ? 'Submitting…' : 'Submit'}</span>
                </button>
              </div>
            </div>

            {(pendingFilesByRound[activeRound.id] || []).length > 0 ? (
              <div className="space-y-2">
                {(pendingFilesByRound[activeRound.id] || []).map((file, idx) => (
                  <div
                    key={`${file.name}-${idx}`}
                    className="flex items-center justify-between gap-3 rounded-xl border border-[#ebe4dc] bg-[#faf7f2] px-4 py-2.5 text-xs"
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <FileText className="h-4 w-4 text-[#a85d2b] shrink-0" />
                      <span className="font-bold text-[#292521] truncate">{file.name}</span>
                      <span className="text-[#786f66] shrink-0">
                        ({Math.max(0.1, file.size / (1024 * 1024)).toFixed(1)} MB)
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={uploading}
                      onClick={() => handleRemovePendingFile(activeRound.id, idx)}
                      className="text-[#786f66] hover:text-[#bd5145] cursor-pointer shrink-0 p-1"
                      aria-label={`Remove ${file.name}`}
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-[#dfd6cc] bg-[#faf7f2] px-4 py-3 text-xs text-[#8a8178]">
                No files attached yet. Click <strong>+ Add Work</strong> to select your file(s).
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: SUBMISSION HISTORY */}
      {activeTab === 'submissions' && (
        <div className="cm-panel">
          <div className="cm-panel-head">
            <h2>Submission History</h2>
            <span className="cm-count-pill">{versions.length} Submissions</span>
          </div>
          <div className="overflow-x-auto">
            <table className="cm-table">
              <thead>
                <tr>
                  <th>S.No</th>
                  <th>File Name</th>
                  <th>File Type</th>
                  <th>Size</th>
                  <th>Round</th>
                  <th>Date & Time</th>
                </tr>
              </thead>
              <tbody>
                {versions.map((v, idx) => (
                  <tr key={v.id}>
                    <td className="font-bold text-[#A66A3A]">{idx + 1}</td>
                    <td className="font-semibold text-[#292521]">{v.fileName}</td>
                    <td className="text-[#786f66] font-semibold">
                      {getFileTypeLabel(v.fileName, v.mimeType)}
                    </td>
                    <td className="text-[#786f66]">{v.fileSizeBytes}</td>
                    <td className="text-[#292521] font-medium">
                      {v.roundLabel || `Round ${v.versionNumber}`}
                    </td>
                    <td className="text-[#786f66]">{v.submittedAtUtc}</td>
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
          {announcements.map((a) => (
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
    </AppShell>
  );
}
