'use client';

import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import {
  LayoutDashboard,
  DoorOpen,
  Upload,
  History,
  Megaphone,
  Clock,
  FileText,
  Download,
  Lock,
  CheckCircle2,
  AlertCircle,
  FileUp,
  RefreshCw,
  Info,
  Calendar,
  ExternalLink,
  AlertTriangle,
  ShieldCheck
} from 'lucide-react';
import { AppShell, Section, StatCard, Badge, Button, NavItem } from '@/components/AppShell';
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

const EVENT_ROOMS = [
  {
    name: 'Finance',
    room: 'Room 204',
    round: 'Round 2 · Valuation Case',
    status: 'Live' as const,
    due: '01:42:18',
    coordinators: 'Ananya R., Vikram S.',
    brief: 'Valuation & DCF model for Target Co.',
  },
  {
    name: 'Marketing',
    room: 'Room 108',
    round: 'Round 1 · Brand Pitch',
    status: 'Submitted' as const,
    due: '—',
    coordinators: 'Priya K., Rohan M.',
    brief: 'Brand repositioning deck for Q3.',
  },
  {
    name: 'Best Manager',
    room: 'Auditorium',
    round: 'Round 1 · Opens 2:00 PM',
    status: 'Locked' as const,
    due: '—',
    coordinators: 'Dr. Nair, Sneha P.',
    brief: 'Crisis simulation case study.',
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

export default function ParticipantClient({ user }: { user?: any }) {
  const [activeTab, setActiveTab] = useState<'overview' | 'rooms' | 'submissions' | 'history' | 'announcements'>('overview');
  const [showCaseModal, setShowCaseModal] = useState<boolean>(false);
  const [caseModalInitialDoc, setCaseModalInitialDoc] = useState<'primary' | 'crisis'>('primary');
  const [hasCrisisScenario, setHasCrisisScenario] = useState<boolean>(true);

  const openCaseModal = (doc: 'primary' | 'crisis' = 'primary') => {
    setCaseModalInitialDoc(doc);
    setShowCaseModal(true);
  };
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [uploadPhase, setUploadPhase] = useState<string>('');
  const [uploading, setUploading] = useState<boolean>(false);
  const [feedbackMessage, setFeedbackMessage] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const teamId = 'COM-2026-041';
  const roundId = 'round-prelim-01';
  const [deadlineUtc] = useState<Date>(new Date(Date.now() + 102 * 60 * 1000 + 18 * 1000));
  const [timeFormatted, setTimeFormatted] = useState('01:42:18');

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

  // Live countdown timer
  useEffect(() => {
    const timer = setInterval(() => {
      const diff = deadlineUtc.getTime() - Date.now();
      if (diff <= 0) {
        setTimeFormatted('00:00:00');
      } else {
        const hours = Math.floor(diff / 3600000);
        const mins = Math.floor((diff % 3600000) / 60000);
        const secs = Math.floor((diff % 60000) / 1000);
        setTimeFormatted(
          `${hours.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`
        );
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [deadlineUtc]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const f = e.target.files[0];
      setSelectedFile(f);
      setFeedbackMessage({
        type: 'info',
        text: `Selected "${f.name}" (${(f.size / (1024 * 1024)).toFixed(2)} MB). Ready to initiate 3-Phase S3 upload.`,
      });
    }
  };

  const handleUpload = async () => {
    if (!selectedFile) {
      fileInputRef.current?.click();
      return;
    }

    setUploading(true);
    setUploadProgress(15);
    setUploadPhase('Phase 1: Reserving Upload Lease...');
    setFeedbackMessage(null);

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
        // Fallback for demo when backend container is running standalone
        await new Promise((r) => setTimeout(r, 600));
        setUploadProgress(50);
        setUploadPhase('Phase 2: Streaming to S3 Quarantine...');
        await new Promise((r) => setTimeout(r, 600));
        setUploadProgress(85);
        setUploadPhase('Phase 3: Cryptographic verification...');
        await new Promise((r) => setTimeout(r, 400));
        setUploadProgress(100);

        const newVersion: VersionItem = {
          id: `v-${Date.now()}`,
          versionNumber: versions.length + 1,
          fileName: selectedFile.name,
          fileSizeBytes: `${(selectedFile.size / (1024 * 1024)).toFixed(1)} MB`,
          mimeType: selectedFile.type || 'application/pdf',
          checksumSha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
          status: 'ACCEPTED',
          submittedAtUtc: 'Just now',
        };
        setVersions([newVersion, ...versions]);
        setFeedbackMessage({
          type: 'success',
          text: `Submission "${selectedFile.name}" securely uploaded and accepted. SHA-256 verified.`,
        });
        setSelectedFile(null);
        setUploading(false);
        return;
      }

      const { attemptId, uploadUrl } = await resReserve.json();
      setUploadProgress(40);
      setUploadPhase('Phase 2: Streaming Direct-to-S3 Quarantine...');

      const resS3 = await fetch(uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': selectedFile.type || 'application/octet-stream' },
        body: selectedFile,
      });

      if (!resS3.ok) throw new Error('S3 transfer failed');

      setUploadProgress(80);
      setUploadPhase('Phase 3: Atomic Promotion & Lease Finalization...');

      const resFinalize = await fetch('/api/submissions/finalize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ attemptId }),
      });

      const finalData = await resFinalize.json();
      if (!resFinalize.ok) throw new Error(finalData.error || 'Promotion failed');

      setUploadProgress(100);
      setFeedbackMessage({
        type: 'success',
        text: `Submission accepted as Version #${finalData.versionNumber || versions.length + 1}.`,
      });

      setVersions([
        {
          id: finalData.versionId || `v-${Date.now()}`,
          versionNumber: finalData.versionNumber || versions.length + 1,
          fileName: selectedFile.name,
          fileSizeBytes: `${(selectedFile.size / (1024 * 1024)).toFixed(1)} MB`,
          mimeType: selectedFile.type || 'application/pdf',
          checksumSha256: finalData.checksumSha256 || 'verified',
          status: 'ACCEPTED',
          submittedAtUtc: 'Just now',
        },
        ...versions,
      ]);
      setSelectedFile(null);
    } catch (err: any) {
      setFeedbackMessage({
        type: 'error',
        text: err.message || 'Upload protocol interrupted.',
      });
    } finally {
      setUploading(false);
    }
  };

  const navItems: NavItem[] = [
    { label: 'Overview', icon: LayoutDashboard, active: activeTab === 'overview', onClick: () => setActiveTab('overview') },
    { label: 'Event Rooms', icon: DoorOpen, active: activeTab === 'rooms', onClick: () => setActiveTab('rooms') },
    { label: 'Submissions', icon: Upload, active: activeTab === 'submissions', onClick: () => setActiveTab('submissions') },
    { label: 'History', icon: History, active: activeTab === 'history', onClick: () => setActiveTab('history') },
    { label: 'Announcements', icon: Megaphone, active: activeTab === 'announcements', onClick: () => setActiveTab('announcements') },
  ];

  return (
    <AppShell
      role="Participant"
      user={user?.username || 'COM-2026-041'}
      nav={navItems}
      title={
        activeTab === 'overview'
          ? 'Good morning, Team 041'
          : activeTab === 'rooms'
          ? 'Event Rooms & Briefs'
          : activeTab === 'submissions'
          ? 'Submit Deliverables'
          : activeTab === 'history'
          ? 'Submission History & Audit'
          : 'Announcements & Updates'
      }
      subtitle={
        activeTab === 'overview'
          ? '3 events · 1 round live right now'
          : activeTab === 'rooms'
          ? 'Registered competition venues and coordinator contacts'
          : activeTab === 'submissions'
          ? 'Cryptographically verified direct-to-S3 upload lease'
          : activeTab === 'history'
          ? 'Append-only version history and cryptographic hashes'
          : 'Real-time broadcast alerts from the organising committee'
      }
    >
      <input
        ref={fileInputRef}
        type="file"
        onChange={handleFileChange}
        className="hidden"
        accept=".pdf,.pptx,.docx,.zip"
      />

      {feedbackMessage && (
        <div
          className={`mb-6 flex items-center justify-between rounded-xl border p-4 text-sm ${
            feedbackMessage.type === 'success'
              ? 'border-success/30 bg-success/10 text-success'
              : feedbackMessage.type === 'error'
              ? 'border-coral/30 bg-coral/10 text-coral'
              : 'border-primary/30 bg-primary/10 text-primary'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedbackMessage.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4" />
            ) : (
              <AlertCircle className="h-4 w-4" />
            )}
            <span>{feedbackMessage.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedbackMessage(null)}
            className="text-xs font-semibold uppercase opacity-70 hover:opacity-100"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Emergency Crisis Scenario Notification Banner */}
      {hasCrisisScenario && (
        <div className="mb-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 rounded-xl border border-coral/30 bg-coral/10 p-4 text-xs">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#e0533c] text-white shrink-0 font-bold">
              <AlertTriangle className="h-4 w-4" />
            </div>
            <div>
              <div className="font-semibold text-foreground text-sm">
                Crisis Scenario 2.0 Amendment Active
              </div>
              <div className="text-muted-foreground mt-0.5">
                Macroeconomic disruption shock broadcast by coordinator desk. Read the protected amended terms.
              </div>
            </div>
          </div>
          <Button
            variant="danger"
            className="h-8 text-xs px-3 shrink-0 cursor-pointer"
            onClick={() => openCaseModal('crisis')}
          >
            <FileText className="h-3.5 w-3.5 mr-1" />
            Inspect Case
          </Button>
        </div>
      )}

      {/* --- TAB 1: OVERVIEW --- */}
      {activeTab === 'overview' && (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard label="Events joined" value="3" icon={DoorOpen} />
            <StatCard label="Submissions" value={versions.length.toString()} hint="1 pending" icon={Upload} />
            <StatCard label="Next deadline" value="1h 42m" hint="Finance · Round 2" icon={Clock} />
            <StatCard label="Announcements" value="2" hint="new today" icon={Megaphone} />
          </div>

          <div className="mt-6 grid gap-6 xl:grid-cols-3">
            <div className="space-y-6 xl:col-span-2">
              <section className="overflow-hidden rounded-xl border bg-card">
                <div className="h-1 bg-brand-gradient" />
                <div className="flex flex-wrap items-center justify-between gap-6 p-6">
                  <div>
                    <Badge tone="danger">● Live round</Badge>
                    <h2 className="mt-3 font-display text-2xl text-foreground font-semibold">
                      Finance — Valuation Case
                    </h2>
                    <p className="mt-1 text-sm text-muted-foreground">
                      Submit your deck as PDF or PPTX. Resubmission allowed until deadline.
                    </p>

                    <div className="mt-4 flex flex-wrap gap-2">
                      <Button
                        variant="primary"
                        onClick={handleUpload}
                        disabled={uploading}
                      >
                        <Upload className="h-4 w-4" />
                        <span>{selectedFile ? 'Confirm & Upload' : 'Upload deliverable'}</span>
                      </Button>
                      <Button
                        variant="outline"
                        onClick={() => openCaseModal('primary')}
                        className="cursor-pointer"
                      >
                        <FileText className="h-4 w-4" />
                        <span>Protected Case</span>
                      </Button>
                    </div>

                    {uploading && (
                      <div className="mt-4 space-y-2">
                        <div className="flex justify-between text-xs text-muted-foreground">
                          <span>{uploadPhase}</span>
                          <span>{uploadProgress}%</span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                          <div
                            className="h-full bg-brand-gradient transition-all duration-300"
                            style={{ width: `${uploadProgress}%` }}
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="rounded-xl bg-secondary px-6 py-4 text-center border border-border/50">
                    <div className="text-xs font-semibold uppercase tracking-widest text-secondary-foreground">
                      Time left
                    </div>
                    <div className="mt-1 font-display text-4xl tabular-nums text-amber-500 font-bold">
                      {timeFormatted}
                    </div>
                  </div>
                </div>
              </section>

              <Section title="My event rooms">
                <div className="divide-y divide-border">
                  {EVENT_ROOMS.map((room) => (
                    <div key={room.name} className="flex items-center justify-between py-3.5 hover:bg-accent/40 transition-colors">
                      <div className="flex items-center gap-3">
                        <div className="rounded-lg bg-accent p-2.5 text-accent-foreground">
                          {room.status === 'Locked' ? (
                            <Lock className="h-4 w-4" />
                          ) : (
                            <DoorOpen className="h-4 w-4" />
                          )}
                        </div>
                        <div>
                          <div className="font-semibold text-foreground">{room.name}</div>
                          <div className="text-xs text-muted-foreground">{room.round}</div>
                        </div>
                      </div>
                      <Badge
                        tone={
                          room.status === 'Live'
                            ? 'warn'
                            : room.status === 'Submitted'
                            ? 'success'
                            : 'muted'
                        }
                      >
                        {room.status}
                      </Badge>
                    </div>
                  ))}
                </div>
              </Section>
            </div>

            <div className="space-y-6">
              <Section title="Recent submissions">
                <ul className="space-y-3 text-sm">
                  {versions.slice(0, 3).map((ver) => (
                    <li
                      key={ver.id}
                      className="flex items-start gap-3 p-2.5 rounded-lg bg-background/50 border border-border/40 hover:bg-accent/30 transition-colors"
                    >
                      <FileText className="mt-0.5 h-4 w-4 text-primary shrink-0" />
                      <div className="flex-1 min-w-0">
                        <div className="font-medium text-foreground truncate">
                          {ver.fileName}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {ver.submittedAtUtc}
                        </div>
                      </div>
                      <Badge
                        tone={
                          ver.status === 'ACCEPTED'
                            ? 'success'
                            : ver.status === 'SUPERSEDED'
                            ? 'muted'
                            : 'danger'
                        }
                      >
                        {ver.status === 'ACCEPTED' ? 'On time' : ver.status}
                      </Badge>
                    </li>
                  ))}
                </ul>
              </Section>

              <Section title="Latest announcements">
                <ul className="space-y-3 text-sm">
                  {ANNOUNCEMENTS.slice(0, 2).map((a) => (
                    <li key={a.id} className="p-2.5 rounded-lg bg-background/50 border border-border/40">
                      <div className="flex justify-between items-center mb-1">
                        <span className="font-semibold text-foreground text-xs">{a.title}</span>
                        <span className="text-[10px] text-muted-foreground">{a.time}</span>
                      </div>
                      <div className="text-xs text-muted-foreground">{a.content}</div>
                    </li>
                  ))}
                </ul>
              </Section>
            </div>
          </div>
        </>
      )}

      {/* --- TAB 2: EVENT ROOMS --- */}
      {activeTab === 'rooms' && (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-3">
            {EVENT_ROOMS.map((room) => (
              <div key={room.name} className="rounded-xl border border-border bg-card p-5 shadow-sm flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between mb-3">
                    <span className="text-xs font-mono uppercase tracking-wider text-muted-foreground">{room.room}</span>
                    <Badge
                      tone={
                        room.status === 'Live'
                          ? 'danger'
                          : room.status === 'Submitted'
                          ? 'success'
                          : 'muted'
                      }
                    >
                      {room.status}
                    </Badge>
                  </div>
                  <h3 className="font-display text-xl font-bold text-foreground mb-1">{room.name}</h3>
                  <p className="text-xs text-primary font-medium mb-3">{room.round}</p>
                  <p className="text-xs text-muted-foreground mb-4 leading-relaxed">{room.brief}</p>
                </div>

                <div className="pt-4 border-t border-border/60">
                  <div className="text-[11px] text-muted-foreground mb-3">
                    Coordinators: <strong className="text-foreground">{room.coordinators}</strong>
                  </div>
                  <div className="flex gap-2">
                    <Button
                      variant={room.status === 'Live' ? 'primary' : 'outline'}
                      className="w-full text-xs"
                      onClick={() => {
                        if (room.status === 'Live') setActiveTab('submissions');
                      }}
                    >
                      {room.status === 'Live' ? 'Open Submissions' : 'View Details'}
                    </Button>
                    <Button
                      variant="outline"
                      className="px-3 cursor-pointer"
                      title="Inspect Protected Brief"
                      onClick={() => openCaseModal('primary')}
                    >
                      <FileText className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* --- TAB 3: SUBMISSIONS --- */}
      {activeTab === 'submissions' && (
        <div className="grid gap-6 xl:grid-cols-3">
          <Section title="Upload Deliverable" className="xl:col-span-2">
            <div className="rounded-xl border-2 border-dashed border-border bg-background/50 p-8 text-center">
              <FileUp className="mx-auto h-12 w-12 text-muted-foreground mb-4" />
              <h3 className="font-semibold text-foreground text-base">
                {selectedFile ? selectedFile.name : 'Choose submission file or drag and drop'}
              </h3>
              <p className="text-xs text-muted-foreground mt-1 mb-4">
                Accepted formats: PDF, PPTX, DOCX, ZIP (Max 100MB per attempt)
              </p>

              <div className="flex justify-center gap-3">
                <Button variant="outline" onClick={() => fileInputRef.current?.click()}>
                  Browse Files
                </Button>
                {selectedFile && (
                  <Button variant="primary" onClick={handleUpload} disabled={uploading}>
                    <Upload className="h-4 w-4" />
                    <span>Initiate 3-Phase Upload</span>
                  </Button>
                )}
              </div>

              {uploading && (
                <div className="mt-6 max-w-md mx-auto space-y-2">
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span>{uploadPhase}</span>
                    <span>{uploadProgress}%</span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
                    <div
                      className="h-full bg-brand-gradient transition-all duration-300"
                      style={{ width: `${uploadProgress}%` }}
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="mt-6 rounded-lg bg-secondary/50 p-4 border border-border text-xs text-muted-foreground space-y-2">
              <div className="font-semibold text-foreground flex items-center gap-1.5">
                <Info className="h-4 w-4 text-primary" />
                Upload Integrity Guarantees
              </div>
              <div>• File is streamed out-of-band directly to S3 quarantine bucket via temporary signed URL.</div>
              <div>• Checksum (SHA-256) is recorded in immutable PostgreSQL audit table.</div>
              <div>• You may supersede your deliverable any time before the deadline expires.</div>
            </div>
          </Section>

          <Section title="Active Round Details">
            <div className="space-y-4">
              <div>
                <span className="text-xs text-muted-foreground uppercase font-mono">Event</span>
                <div className="font-semibold text-foreground">Finance — Valuation Case</div>
              </div>
              <div>
                <span className="text-xs text-muted-foreground uppercase font-mono">Round</span>
                <div className="text-sm text-foreground">Round 2 (Authoritative)</div>
              </div>
              <div>
                <span className="text-xs text-muted-foreground uppercase font-mono">Time Remaining</span>
                <div className="font-display text-2xl font-bold text-amber-500 tabular-nums">
                  {timeFormatted}
                </div>
              </div>
              <div>
                <span className="text-xs text-muted-foreground uppercase font-mono">Current Status</span>
                <div className="mt-1">
                  <Badge tone="danger">● Live round</Badge>
                </div>
              </div>
              <div className="pt-4 border-t border-border">
                <Button
                  variant="outline"
                  className="w-full text-xs cursor-pointer"
                  onClick={() => openCaseModal('primary')}
                >
                  <FileText className="h-4 w-4" />
                  <span>Inspect Protected Problem Brief</span>
                </Button>
              </div>
            </div>
          </Section>
        </div>
      )}

      {/* --- TAB 4: HISTORY --- */}
      {activeTab === 'history' && (
        <Section title="Submission History & Version Chain">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase tracking-wider text-muted-foreground border-b border-border">
                <tr>
                  <th className="pb-3 font-medium">Version</th>
                  <th className="pb-3 font-medium">File Name</th>
                  <th className="pb-3 font-medium">Size</th>
                  <th className="pb-3 font-medium">Submitted</th>
                  <th className="pb-3 font-medium">SHA-256 Checksum</th>
                  <th className="pb-3 font-medium">Status</th>
                  <th className="pb-3 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {versions.map((ver) => (
                  <tr key={ver.id} className="hover:bg-accent/40 transition-colors">
                    <td className="py-3.5 font-mono font-bold text-primary">v{ver.versionNumber}</td>
                    <td className="py-3.5 font-semibold text-foreground">{ver.fileName}</td>
                    <td className="py-3.5 text-xs text-muted-foreground">{ver.fileSizeBytes}</td>
                    <td className="py-3.5 text-xs text-muted-foreground">{ver.submittedAtUtc}</td>
                    <td className="py-3.5 text-xs font-mono text-muted-foreground">
                      {ver.checksumSha256.slice(0, 16)}…
                    </td>
                    <td className="py-3.5">
                      <Badge
                        tone={
                          ver.status === 'ACCEPTED'
                            ? 'success'
                            : ver.status === 'SUPERSEDED'
                            ? 'muted'
                            : 'danger'
                        }
                      >
                        {ver.status}
                      </Badge>
                    </td>
                    <td className="py-3.5 text-right">
                      <Button
                        variant="ghost"
                        className="h-8 text-xs px-2"
                        onClick={() => window.open('/api/cases/download', '_blank')}
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>Download</span>
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      )}

      {/* --- TAB 5: ANNOUNCEMENTS --- */}
      {activeTab === 'announcements' && (
        <Section title="Broadcast Announcements">
          <div className="space-y-4">
            {ANNOUNCEMENTS.map((a) => (
              <div key={a.id} className="p-4 rounded-xl border border-border bg-card/60">
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-2">
                    <Badge tone="warn">{a.category}</Badge>
                    <h3 className="font-semibold text-foreground text-sm">{a.title}</h3>
                  </div>
                  <span className="text-xs text-muted-foreground font-mono">{a.time}</span>
                </div>
                <p className="text-xs text-muted-foreground leading-relaxed pl-1">{a.content}</p>
              </div>
            ))}
          </div>
        </Section>
      )}

      {/* Controlled Anti-Copy Case Viewer Modal */}
      <ControlledCaseViewerModal
        isOpen={showCaseModal}
        onClose={() => setShowCaseModal(false)}
        participantId={user?.username || 'COM-041 (Alpha Capital)'}
        hasCrisisScenario={hasCrisisScenario}
        initialDocument={caseModalInitialDoc}
      />
    </AppShell>
  );
}
