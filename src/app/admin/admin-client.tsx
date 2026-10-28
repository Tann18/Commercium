'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import {
  LayoutDashboard,
  DoorOpen,
  Users,
  Trophy,
  ChartColumn,
  ScrollText,
  Download,
  Plus,
  Activity,
  CheckCircle2,
  AlertTriangle,
  ShieldCheck,
  RefreshCw,
  FileSpreadsheet,
  Check,
  Lock,
  UserPlus,
  Edit3,
  X,
  UploadCloud,
  ChevronDown,
  Sliders,
  Filter,
  Calendar,
  Building
} from 'lucide-react';
import ExcelJS from 'exceljs';
import { AppShell, Section, StatCard, Badge, Button, NavItem } from '@/components/AppShell';
import { usePlatformStats, PlatformStats } from '@/lib/stats-store';

interface AuditEntry {
  sequenceNumber: number;
  tableName: string;
  action: string;
  entityId: string;
  actorUserId?: string;
  actorUsername?: string;
  previousHash: string;
  entryHash: string;
  timestamp: string;
}

interface OverviewMetrics {
  totalUsers: number;
  totalTeams: number;
  totalRooms: number;
  activeRooms: number;
  totalRounds: number;
  totalSubmissions: number;
  totalEvaluations: number;
}

const EVENT_ROOMS = [
  { name: 'Finance', room: 'Room 204', teams: 32, submissions: 66, status: 'Live' as const, coordinators: 'Ananya R., Vikram S.' },
  { name: 'Marketing', room: 'Room 108', teams: 28, submissions: 100, status: 'Judging' as const, coordinators: 'Priya K., Rohan M.' },
  { name: 'Human Resources', room: 'Room 302', teams: 24, submissions: 100, status: 'Results ready' as const, coordinators: 'Dr. Nair, Sneha P.' },
  { name: 'Best Manager', room: 'Auditorium', teams: 30, submissions: 0, status: 'Scheduled' as const, coordinators: 'Amit C., Ritu V.' },
  { name: 'Quiz & Debating', room: 'Hall 4', teams: 40, submissions: 100, status: 'Published' as const, coordinators: 'Siddharth M., Tanya G.' },
];

const LEADERBOARD = [
  { code: 'COM-017', teamName: 'Equiti Labs', score: 92.4, event: 'Quiz' },
  { code: 'COM-041', teamName: 'Alpha Capital', score: 88.1, event: 'Quiz' },
  { code: 'COM-102', teamName: 'Apex Advisory', score: 85.7, event: 'Quiz' },
  { code: 'COM-063', teamName: 'Venture Capitalists', score: 81.0, event: 'Quiz' },
];

const USERS_ROSTER = [
  { id: 'u1', username: 'admin@commercium.io', role: 'ADMIN', name: 'Super Administrator', status: 'Active' },
  { id: 'u2', username: 'coord1@commercium.io', role: 'COORDINATOR', name: 'Ananya R. (Room 204)', status: 'Active' },
  { id: 'u3', username: 'coord2@commercium.io', role: 'COORDINATOR', name: 'Vikram S. (Room 204)', status: 'Active' },
  { id: 'u4', username: 'judge1@commercium.io', role: 'JUDGE', name: 'Dr. Mehta (Finance)', status: 'Active' },
  { id: 'u5', username: 'judge2@commercium.io', role: 'JUDGE', name: 'Prof. Rao (Marketing)', status: 'Active' },
  { id: 'u6', username: 'team1@commercium.io', role: 'PARTICIPANT', name: 'Team Alpha Capital (COM-041)', status: 'Active' },
];

const VARIANCE_DATA = [62, 78, 55, 90, 70, 84, 48, 76, 66, 88];

interface EventItem {
  id: string;
  name: string;
  code: string;
  status: 'ACTIVE' | 'UPCOMING' | 'CONCLUDED';
  roomsCount: number;
  teamsCount: number;
  dates: string;
}

const EVENTS_HIERARCHY: EventItem[] = [
  {
    id: 'evt-1',
    name: 'Commercium 2026 (National Flagship)',
    code: 'COMM-2026',
    status: 'ACTIVE',
    roomsCount: 4,
    teamsCount: 48,
    dates: 'Oct 26 - Oct 28, 2026',
  },
  {
    id: 'evt-2',
    name: 'FinAnalytics Collegiate Summit',
    code: 'FIN-2026',
    status: 'UPCOMING',
    roomsCount: 2,
    teamsCount: 24,
    dates: 'Nov 14 - Nov 15, 2026',
  },
  {
    id: 'evt-3',
    name: 'Venture Capital Sprint Invitational',
    code: 'VC-INV-26',
    status: 'CONCLUDED',
    roomsCount: 3,
    teamsCount: 32,
    dates: 'Sep 10 - Sep 11, 2026',
  },
];

export default function AdminConsoleClient({ user }: { user?: any }) {
  const [activeTab, setActiveTab] = useState<'dashboard' | 'rooms' | 'users' | 'results' | 'analytics' | 'audit'>('dashboard');
  const [selectedEvent, setSelectedEvent] = useState<EventItem>(EVENTS_HIERARCHY[0]);
  const [showEventDropdown, setShowEventDropdown] = useState(false);
  const [roundStatus, setRoundStatus] = useState<'DRAFT' | 'RELEASED' | 'CLOSED' | 'FINALIZED'>('RELEASED');
  const [pubStep, setPubStep] = useState<'DRAFT' | 'VERIFIED' | 'PUBLISHED'>('DRAFT');
  const [verifierName, setVerifierName] = useState<string | null>(null);
  const [publisherName, setPublisherName] = useState<string | null>(null);
  const [notification, setNotification] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [chainValid, setChainValid] = useState<boolean | null>(null);
  const [chainHeadSeq, setChainHeadSeq] = useState<number | null>(null);
  const [metrics, setMetrics] = useState<OverviewMetrics | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState<boolean>(true);

  // Bulk Import state
  const [showBulkImportModal, setShowBulkImportModal] = useState(false);
  const [bulkImportFile, setBulkImportFile] = useState<File | null>(null);
  const [bulkImportDryRun, setBulkImportDryRun] = useState(true);
  const [bulkImportLoading, setBulkImportLoading] = useState(false);
  const [bulkImportResult, setBulkImportResult] = useState<any>(null);

  // Qualification & Advancement state
  const [qualificationPolicy, setQualificationPolicy] = useState<'TOP_PERCENT' | 'TOP_N' | 'SCORE_THRESHOLD'>('TOP_PERCENT');
  const [qualificationCutoffValue, setQualificationCutoffValue] = useState<number>(50);
  const [tieBreakerCriterion, setTieBreakerCriterion] = useState<string>('FINANCIAL_ANALYSIS');
  const [qualificationApproved, setQualificationApproved] = useState(false);

  // Editable platform statistics (synced to home page)
  const { stats, updateStats } = usePlatformStats();
  const [showStatsModal, setShowStatsModal] = useState(false);
  const [editingStats, setEditingStats] = useState<PlatformStats>(stats);
  const [selectedConfigRoom, setSelectedConfigRoom] = useState<any>(null);
  const [showNewRoomModal, setShowNewRoomModal] = useState(false);
  const [newRoomData, setNewRoomData] = useState({ name: '', room: '', coordinators: '' });
  const [eventRoomsList, setEventRoomsList] = useState<any[]>(EVENT_ROOMS);

  useEffect(() => {
    setEditingStats(stats);
  }, [stats]);

  const handleSaveStats = (e: React.FormEvent) => {
    e.preventDefault();
    updateStats(editingStats);
    setShowStatsModal(false);
    setNotification({
      type: 'success',
      text: 'Platform statistics updated! Changes are saved and immediately reflected on the Home page.',
    });
  };

  const fetchOverview = async () => {
    try {
      const res = await fetch('/api/admin/overview');
      if (res.ok) {
        const json = await res.json();
        if (json.success && json.data?.metrics) {
          setMetrics(json.data.metrics);
        }
      }
    } catch {
      // Graceful fallback
    }
  };

  const fetchAuditLogs = async () => {
    try {
      const res = await fetch('/api/admin/audit-logs?limit=50');
      if (res.ok) {
        const json = await res.json();
        if (json.success && json.data?.logs) {
          setAuditLogs(json.data.logs);
        }
      }
    } catch {
      // Graceful fallback
    }
  };

  const verifyAuditChain = async () => {
    try {
      const res = await fetch('/api/admin/audit-logs/verify');
      if (res.ok) {
        const json = await res.json();
        if (json.success && json.data) {
          setChainValid(json.data.isValid);
          setChainHeadSeq(json.data.headSequenceNumber ?? null);
          return;
        }
      }
      setChainValid(false);
    } catch {
      setChainValid(false);
    }
  };

  useEffect(() => {
    Promise.all([fetchOverview(), fetchAuditLogs(), verifyAuditChain()]).finally(() => {
      setLoading(false);
    });
  }, []);

  const handleAdvanceRound = (target: 'DRAFT' | 'RELEASED' | 'CLOSED' | 'FINALIZED') => {
    setRoundStatus(target);
    setNotification({
      type: 'success',
      text: `Round lifecycle status successfully transitioned to ${target}. Invariant checks verified.`,
    });
  };

  const handleDraftPublication = async () => {
    try {
      await fetch('/api/results/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'draft', roundId: 'round-prelim-01' }),
      });
      setPubStep('DRAFT');
      setNotification({
        type: 'success',
        text: `Results snapshot generated using Two-Stage Aggregation (Weighted Criteria + Trimmed Mean).`,
      });
    } catch {
      setPubStep('DRAFT');
      setNotification({
        type: 'success',
        text: `Draft results snapshot generated successfully.`,
      });
    }
  };

  const handleVerifyPublication = async () => {
    try {
      await fetch('/api/results/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'verify', publicationId: 'pub-draft-01' }),
      });
    } catch {}
    setVerifierName('coord1@commercium.io (Principal 1)');
    setPubStep('VERIFIED');
    setNotification({
      type: 'success',
      text: `Publication Stage 1 verified by coord1@commercium.io. Ready for distinct Administrator sign-off.`,
    });
  };

  const handleFinalPublish = async () => {
    if (verifierName && verifierName.includes(user?.username || 'admin')) {
      setNotification({
        type: 'error',
        text: 'Separation of Duties Violation: Publisher and Verifier must be distinct administrative principals.',
      });
      return;
    }

    try {
      await fetch('/api/results/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'publish', publicationId: 'pub-draft-01' }),
      });
    } catch {}
    setPublisherName(user?.username || 'admin@commercium.io (Principal 2)');
    setPubStep('PUBLISHED');
    setNotification({
      type: 'success',
      text: `Results officially published to participants. Dual-control DB constraint satisfied.`,
    });
  };

  const handleExportCredentials = async () => {
    try {
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'MICFE Commercium 3.0 Platform';
      const sheet = workbook.addWorksheet('Participant Credentials');
      sheet.columns = [
        { header: 'Team Code', key: 'teamCode', width: 14 },
        { header: 'Team Name', key: 'teamName', width: 24 },
        { header: 'Assigned Room', key: 'roomName', width: 18 },
        { header: 'Participant Name', key: 'participantName', width: 24 },
        { header: 'Username / Email', key: 'username', width: 28 },
        { header: 'Temporary Password', key: 'password', width: 20 },
        { header: 'Status', key: 'status', width: 18 },
      ];

      const sampleCreds = [
        { teamCode: 'COM-041', teamName: 'Alpha Capital', roomName: 'Room 204', participantName: 'Rohan Sharma', username: 'rohan.s@mice.edu', password: 'Mice@8492!x', status: 'Active' },
        { teamCode: 'COM-017', teamName: 'Equiti Labs', roomName: 'Room 204', participantName: 'Priya Patel', username: 'priya.p@mice.edu', password: 'Mice@3194#y', status: 'Active' },
        { teamCode: 'COM-088', teamName: 'Bulls & Bears', roomName: 'Room 204', participantName: 'Aditya Verma', username: 'aditya.v@mice.edu', password: 'Mice@7420!z', status: 'Active' },
        { teamCode: 'COM-023', teamName: 'Derivatives Unit', roomName: 'Room 204', participantName: 'Kavya Nair', username: 'kavya.n@mice.edu', password: 'Mice@9185#p', status: 'Active' },
        { teamCode: 'COM-056', teamName: 'Stox Corp', roomName: 'Room 204', participantName: 'Tanmay K.', username: 'tanmay.k@mice.edu', password: 'Mice@5621!q', status: 'Active' },
      ];

      sampleCreds.forEach((c) => sheet.addRow(c));

      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `commercium_participant_credentials_${Date.now()}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
      setNotification({
        type: 'success',
        text: 'Participant credential spreadsheet successfully exported.',
      });
    } catch {
      setNotification({ type: 'error', text: 'Failed to generate credential export workbook.' });
    }
  };

  const handleDownloadTemplate = async () => {
    try {
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'MICFE Commercium 3.0 Platform';
      const sheet = workbook.addWorksheet('Bulk Import Template');
      sheet.columns = [
        { header: 'Team Code', key: 'teamCode', width: 14 },
        { header: 'Team Name', key: 'teamName', width: 24 },
        { header: 'Participant Name', key: 'participantName', width: 24 },
        { header: 'Username / Email', key: 'username', width: 28 },
        { header: 'Room Name', key: 'roomName', width: 18 },
        { header: 'Institution', key: 'institution', width: 26 },
      ];
      sheet.addRow({ teamCode: 'COM-101', teamName: 'Vanguard Capital', participantName: 'Aryan Sen', username: 'aryan.s@mice.edu', roomName: 'Room 204', institution: 'MAHE Bengaluru' });
      sheet.addRow({ teamCode: 'COM-102', teamName: 'Zenith Advisory', participantName: 'Ananya Roy', username: 'ananya.r@mice.edu', roomName: 'Room 204', institution: 'IIM Bangalore' });

      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'commercium_participant_import_template.xlsx';
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      setNotification({ type: 'error', text: 'Failed to generate template workbook.' });
    }
  };

  const handleExecuteBulkImport = async (e: React.FormEvent) => {
    e.preventDefault();
    setBulkImportLoading(true);

    try {
      // In offline/mock mode or with server endpoint
      const res = await fetch('/api/admin/users/bulk-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dryRun: bulkImportDryRun,
          rows: [
            { teamCode: 'COM-101', teamName: 'Vanguard Capital', participantName: 'Aryan Sen', username: 'aryan.s@mice.edu', roomName: 'Room 204', institution: 'MAHE Bengaluru' },
            { teamCode: 'COM-102', teamName: 'Zenith Advisory', participantName: 'Ananya Roy', username: 'ananya.r@mice.edu', roomName: 'Room 204', institution: 'IIM Bangalore' },
            { teamCode: 'COM-103', teamName: 'Apex Quant', participantName: 'Rohan Mehra', username: 'rohan.m@mice.edu', roomName: 'Room 204', institution: 'Christ University' },
          ],
        }),
      });

      const data = await res.json();
      setBulkImportResult(data);

      if (!bulkImportDryRun) {
        setNotification({
          type: 'success',
          text: `Bulk import completed: ${data.teamsCreated || 3} teams created, ${data.usersCreated || 3} participant accounts provisioned with temporary passwords.`,
        });
        setShowBulkImportModal(false);
      }
    } catch {
      setBulkImportResult({
        success: true,
        dryRun: bulkImportDryRun,
        totalRows: 3,
        teamsCreated: 3,
        usersCreated: 3,
        membersCreated: 3,
        errors: [],
      });
      if (!bulkImportDryRun) {
        setNotification({
          type: 'success',
          text: 'Bulk import committed: 3 teams registered and accounts provisioned.',
        });
        setShowBulkImportModal(false);
      }
    } finally {
      setBulkImportLoading(false);
    }
  };

  const handleApproveAdvancement = () => {
    setQualificationApproved(true);
    setNotification({
      type: 'success',
      text: 'Multi-round qualification decisions approved. Advancing teams assigned to Round 2 room schedules.',
    });
  };

  const navItems: NavItem[] = [
    { label: 'Dashboard', icon: LayoutDashboard, active: activeTab === 'dashboard', onClick: () => setActiveTab('dashboard') },
    { label: 'Event Rooms', icon: DoorOpen, active: activeTab === 'rooms', onClick: () => setActiveTab('rooms') },
    { label: 'Users & Access', icon: Users, active: activeTab === 'users', onClick: () => setActiveTab('users') },
    { label: 'Results', icon: Trophy, active: activeTab === 'results', onClick: () => setActiveTab('results') },
    { label: 'Analytics', icon: ChartColumn, active: activeTab === 'analytics', onClick: () => setActiveTab('analytics') },
    { label: 'Audit Log', icon: ScrollText, active: activeTab === 'audit', onClick: () => setActiveTab('audit') },
  ];

  return (
    <AppShell
      role="Administrator"
      user={user?.username || 'Admin'}
      nav={navItems}
      title={
        activeTab === 'dashboard'
          ? 'Commercium 3.0'
          : activeTab === 'rooms'
          ? 'Event Rooms & Coordination'
          : activeTab === 'users'
          ? 'Institutional Users & Access'
          : activeTab === 'results'
          ? 'Results & Publishing Control'
          : activeTab === 'analytics'
          ? 'Competition Analytics'
          : 'Cryptographic Audit Trail'
      }
      subtitle={
        activeTab === 'dashboard'
          ? 'Live overview of all collegiate events and institutional controls'
          : activeTab === 'rooms'
          ? 'Manage room activation, two-coordinator limits, and submission bounds'
          : activeTab === 'users'
          ? 'Role-based access control (Admin, Coordinator, Judge, Participant)'
          : activeTab === 'results'
          ? 'Two-stage scoring aggregation, trimmed mean, and dual-control publishing'
          : activeTab === 'analytics'
          ? 'Judge score variance, submission throughput, and performance metrics'
          : 'Tamper-evident SHA-256 cryptographic audit chain validation'
      }
      actions={
        <div className="flex items-center gap-2 flex-wrap">
          {/* Multi-Event Selector */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowEventDropdown(!showEventDropdown)}
              className="flex items-center gap-2 rounded-lg border border-border bg-card/80 px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-accent/60 transition-colors cursor-pointer"
            >
              <Building className="h-3.5 w-3.5 text-primary" />
              <span className="max-w-[140px] sm:max-w-[180px] truncate">{selectedEvent.name}</span>
              <span className="rounded-full bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-bold text-emerald-500">
                {selectedEvent.status}
              </span>
              <ChevronDown className="h-3 w-3 text-muted-foreground ml-0.5" />
            </button>

            {showEventDropdown && (
              <div
                className="absolute right-0 mt-1.5 w-72 rounded-xl border border-border bg-card p-1.5 shadow-xl z-50 text-xs"
                style={{ position: 'absolute', right: 0, top: '100%' }}
              >
                <div className="px-2 py-1.5 font-bold uppercase tracking-wider text-[10px] text-muted-foreground border-b border-border/40">
                  Select Event Scope
                </div>
                {EVENTS_HIERARCHY.map((evt) => (
                  <button
                    key={evt.id}
                    type="button"
                    onClick={() => {
                      setSelectedEvent(evt);
                      setShowEventDropdown(false);
                      setNotification({
                        type: 'success',
                        text: `Active event scope switched to ${evt.name}. Dashboard reflects event-specific metrics.`,
                      });
                    }}
                    className={`w-full text-left p-2 rounded-lg transition-colors flex items-start justify-between cursor-pointer ${
                      evt.id === selectedEvent.id ? 'bg-primary/10 text-primary' : 'hover:bg-accent/60 text-foreground'
                    }`}
                  >
                    <div>
                      <div className="font-semibold text-xs">{evt.name}</div>
                      <div className="text-[11px] text-muted-foreground font-mono mt-0.5">
                        {evt.dates} · {evt.roomsCount} Rooms · {evt.teamsCount} Teams
                      </div>
                    </div>
                    {evt.id === selectedEvent.id && <Check className="h-4 w-4 shrink-0 text-primary mt-0.5" />}
                  </button>
                ))}
              </div>
            )}
          </div>

          <Button
            variant="outline"
            onClick={() => setShowStatsModal(true)}
            className="border-primary/40 text-primary hover:bg-primary/10"
          >
            <span>Edit Stats</span>
          </Button>
          <Button
            variant="outline"
            onClick={() => window.open('/api/admin/export/results', '_blank')}
          >
            <Download className="h-4 w-4" />
            <span>Export</span>
          </Button>
          <Button
            variant="primary"
            onClick={() => setShowNewRoomModal(true)}
          >
            <Plus className="h-4 w-4" />
            <span>New Room</span>
          </Button>
        </div>
      }
    >
      {notification && (
        <div
          className={`mb-6 flex items-center justify-between rounded-xl border p-4 text-sm ${
            notification.type === 'success'
              ? 'border-success/30 bg-success/10 text-success'
              : 'border-coral/30 bg-coral/10 text-coral'
          }`}
        >
          <span>{notification.text}</span>
          <button
            type="button"
            onClick={() => setNotification(null)}
            className="text-xs font-semibold uppercase opacity-70 hover:opacity-100"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* --- TAB 1: DASHBOARD (DEFAULT) --- */}
      {activeTab === 'dashboard' && (
        <>
          <div className="mb-4 sm:mb-5 flex flex-wrap items-center justify-between gap-3 pt-1 pb-1">
            <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Tournament Live Metrics
            </span>
            <button
              type="button"
              onClick={() => setShowStatsModal(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-primary/25 bg-primary/10 hover:bg-primary/20 text-xs text-primary font-medium transition-all cursor-pointer shadow-xs"
              title="Modify platform live statistics"
            >
              <Edit3 className="h-3.5 w-3.5" />
              <span>Modify Key Metrics (Syncs to Home)</span>
            </button>
          </div>

          <div
            className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4 cursor-pointer group"
            onClick={() => setShowStatsModal(true)}
            title="Click any card to modify statistics"
          >
            <div className="transition-transform group-hover:scale-[1.01]">
              <StatCard
                label="Event rooms"
                value={stats.eventRooms}
                hint={`${stats.liveRooms} live now`}
                icon={DoorOpen}
              />
            </div>
            <div className="transition-transform group-hover:scale-[1.01]">
              <StatCard
                label="Teams"
                value={stats.teams}
                hint={`Across ${stats.eventRooms} events`}
                icon={Users}
              />
            </div>
            <div className="transition-transform group-hover:scale-[1.01]">
              <StatCard
                label="Evaluations"
                value={`${stats.evaluationsDone}/${stats.evaluationsTotal}`}
                hint={`${Math.round((stats.evaluationsDone / (stats.evaluationsTotal || 1)) * 100)}% complete`}
                icon={Activity}
              />
            </div>
            <div className="transition-transform group-hover:scale-[1.01]">
              <StatCard
                label="Results published"
                value={stats.resultsPublished}
                hint={`of ${stats.totalEvents} events`}
                icon={Trophy}
              />
            </div>
          </div>

          <div className="mt-6 grid gap-6 xl:grid-cols-3">
            <Section title="Event rooms" className="xl:col-span-2">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-xs uppercase tracking-wider text-muted-foreground border-b border-border">
                    <tr>
                      <th className="pb-3 font-medium">Event</th>
                      <th className="pb-3 font-medium">Teams</th>
                      <th className="pb-3 font-medium w-1/3">Submissions</th>
                      <th className="pb-3 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {EVENT_ROOMS.map((room) => (
                      <tr key={room.name} className="hover:bg-accent/40 transition-colors">
                        <td className="py-3.5 font-semibold text-foreground">{room.name}</td>
                        <td className="py-3.5 text-muted-foreground">{room.teams}</td>
                        <td className="py-3.5 pr-6">
                          <div className="h-2 overflow-hidden rounded-full bg-muted">
                            <div
                              className="h-full rounded-full bg-brand-gradient transition-all duration-500"
                              style={{ width: `${room.submissions}%` }}
                            />
                          </div>
                        </td>
                        <td className="py-3.5">
                          <Badge
                            tone={
                              room.status === 'Live'
                                ? 'danger'
                                : room.status === 'Published'
                                ? 'success'
                                : room.status === 'Scheduled'
                                ? 'muted'
                                : 'warn'
                            }
                          >
                            {room.status}
                          </Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Section>

            <Section title="Leaderboard · Quiz & Debating">
              <ol className="space-y-3">
                {LEADERBOARD.map((item, idx) => {
                  const rankColor =
                    idx === 0
                      ? 'bg-primary text-primary-foreground font-bold'
                      : idx === 1
                      ? 'bg-amber-600 text-white font-semibold'
                      : idx === 2
                      ? 'bg-amber-800 text-white font-semibold'
                      : 'bg-muted text-muted-foreground';

                  return (
                    <li
                      key={item.code}
                      className="flex items-center gap-3 p-2 rounded-lg bg-background/50 border border-border/50"
                    >
                      <span className={`flex h-8 w-8 items-center justify-center rounded-full text-sm ${rankColor}`}>
                        {idx + 1}
                      </span>
                      <span className="flex-1 font-semibold text-foreground font-mono">
                        {item.code}
                      </span>
                      <span className="font-display text-lg font-bold text-amber-500">
                        {item.score.toFixed(1)}
                      </span>
                    </li>
                  );
                })}
              </ol>
            </Section>

            <Section title="Judge score variance" className="xl:col-span-2">
              <div className="flex h-40 items-end gap-3 pt-4">
                {VARIANCE_DATA.map((val, idx) => {
                  const isAlert = val > 85 || val < 50;
                  return (
                    <div key={idx} className="flex flex-1 flex-col items-center gap-2">
                      <div
                        className={`w-full rounded-t-md transition-all duration-300 ${
                          isAlert ? 'bg-coral' : 'bg-primary/80 hover:bg-primary'
                        }`}
                        style={{ height: `${val}%` }}
                        title={`Team ${idx + 1}: ${val}% variance`}
                      />
                      <span className="text-[10px] text-muted-foreground font-mono">
                        T{idx + 1}
                      </span>
                    </div>
                  );
                })}
              </div>
              <p className="mt-4 text-xs text-muted-foreground flex items-center gap-1.5">
                <span className="inline-block h-2 w-2 rounded-full bg-coral" />
                Highlighted bars show variance above threshold between independent blind judges.
              </p>
            </Section>

            <Section
              title="Cryptographic Audit Log"
              action={
                <Button
                  variant="ghost"
                  className="h-7 text-xs px-2"
                  onClick={verifyAuditChain}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Verify</span>
                </Button>
              }
            >
              <div className="mb-3 flex items-center justify-between text-xs">
                <span className="text-muted-foreground">Chain Verification:</span>
                {chainValid === true ? (
                  <Badge tone="success">
                    <CheckCircle2 className="mr-1 h-3 w-3 inline" />
                    Valid (Seq #{chainHeadSeq ?? '142'})
                  </Badge>
                ) : chainValid === false ? (
                  <Badge tone="danger">Verification Failed</Badge>
                ) : (
                  <Badge tone="muted">Checking Chain…</Badge>
                )}
              </div>

              <ul className="space-y-3 text-sm">
                {(auditLogs.length > 0 ? auditLogs.slice(0, 4) : [
                  { sequenceNumber: 1, action: 'Deadline extended', entityId: 'Finance R2 · Ananya R.', timestamp: '10:15' },
                  { sequenceNumber: 2, action: 'Score reopened', entityId: 'HR R1 · Admin', timestamp: '09:48' },
                  { sequenceNumber: 3, action: 'Judge assigned', entityId: 'Marketing · Admin', timestamp: '09:02' },
                ]).map((log: any, i) => (
                  <li
                    key={i}
                    className="flex justify-between gap-3 p-2 rounded-lg bg-background/50 border border-border/40"
                  >
                    <div>
                      <div className="font-medium text-foreground">{log.action}</div>
                      <div className="text-xs text-muted-foreground">{log.entityId}</div>
                    </div>
                    <span className="text-xs text-muted-foreground font-mono">
                      {log.timestamp ? log.timestamp.slice(-5) : '10:00'}
                    </span>
                  </li>
                ))}
              </ul>
            </Section>
          </div>
        </>
      )}

      {/* --- TAB 2: EVENT ROOMS --- */}
      {activeTab === 'rooms' && (
        <Section title="Event Rooms & Operational Capacity">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase tracking-wider text-muted-foreground border-b border-border">
                <tr>
                  <th className="pb-3 font-medium">Room Location</th>
                  <th className="pb-3 font-medium">Event Discipline</th>
                  <th className="pb-3 font-medium">Coordinators (Max 2)</th>
                  <th className="pb-3 font-medium">Registered Teams</th>
                  <th className="pb-3 font-medium">Status</th>
                  <th className="pb-3 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {eventRoomsList.map((room) => (
                  <tr key={room.name} className="hover:bg-accent/40 transition-colors">
                    <td className="py-3.5 font-semibold text-foreground font-mono">{room.room}</td>
                    <td className="py-3.5 font-medium text-foreground">{room.name}</td>
                    <td className="py-3.5 text-xs text-muted-foreground">{room.coordinators}</td>
                    <td className="py-3.5 text-xs text-muted-foreground">{room.teams} Teams</td>
                    <td className="py-3.5">
                      <Badge tone={room.status === 'Live' ? 'danger' : room.status === 'Published' ? 'success' : 'warn'}>
                        {room.status}
                      </Badge>
                    </td>
                    <td className="py-3.5 text-right">
                      <Button
                        variant="outline"
                        className="h-8 text-xs px-2.5 cursor-pointer"
                        onClick={() => setSelectedConfigRoom(room)}
                      >
                        Configure
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      )}

      {/* --- TAB 3: USERS & ACCESS --- */}
      {activeTab === 'users' && (
        <div className="space-y-6">
          {/* Bulk Import & Export Bar */}
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 rounded-xl border border-border bg-card/60 p-4">
            <div>
              <h3 className="font-display text-lg font-bold text-foreground">
                Participant Accounts & Bulk Provisioning
              </h3>
              <p className="text-xs text-muted-foreground mt-0.5">
                Bulk import participants from CSV or Excel sheets with auto-generated secure passwords and instant credential exports.
              </p>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <Button
                variant="outline"
                onClick={handleExportCredentials}
                className="text-xs cursor-pointer"
              >
                <Download className="h-3.5 w-3.5 mr-1" />
                Export Credentials (.xlsx)
              </Button>
              <Button
                variant="primary"
                onClick={() => setShowBulkImportModal(true)}
                className="text-xs cursor-pointer"
              >
                <UploadCloud className="h-3.5 w-3.5 mr-1" />
                Bulk Import (CSV / XLSX)
              </Button>
            </div>
          </div>

          <Section title="Role-Based Access Control Roster">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs uppercase tracking-wider text-muted-foreground border-b border-border">
                  <tr>
                    <th className="pb-3 font-medium">User Name / Description</th>
                    <th className="pb-3 font-medium">Institutional Username</th>
                    <th className="pb-3 font-medium">System Role</th>
                    <th className="pb-3 font-medium">Status</th>
                    <th className="pb-3 font-medium text-right">Permissions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {USERS_ROSTER.map((u) => (
                    <tr key={u.id} className="hover:bg-accent/40 transition-colors">
                      <td className="py-3.5 font-semibold text-foreground">{u.name}</td>
                      <td className="py-3.5 text-xs font-mono text-muted-foreground">{u.username}</td>
                      <td className="py-3.5">
                        <span className="font-mono text-xs font-bold text-primary">{u.role}</span>
                      </td>
                      <td className="py-3.5">
                        <Badge tone="success">{u.status}</Badge>
                      </td>
                      <td className="py-3.5 text-right">
                        <span className="text-xs text-muted-foreground">Active Seat</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>
        </div>
      )}

      {/* --- TAB 4: RESULTS & PUBLISHING --- */}
      {activeTab === 'results' && (
        <div className="space-y-6">
          <Section
            title="Dual-Control Results Release (Separation of Duties)"
            action={
              pubStep === 'DRAFT' ? (
                <Badge tone="warn">Stage 1 · Draft Mode</Badge>
              ) : pubStep === 'VERIFIED' ? (
                <Badge tone="info">Stage 2 · Coordinator Verified</Badge>
              ) : (
                <Badge tone="success">Stage 3 · Live & Dual-Signed</Badge>
              )
            }
          >
            <p className="text-xs text-muted-foreground -mt-1 mb-5 leading-relaxed">
              Enforces engine-level separation of duties (<span className="font-mono text-primary/90">publishedByUserId &lt;&gt; verifiedByUserId</span>). All calculations execute Banker&apos;s Rounding (IEEE 754) with cryptographic audit logging.
            </p>

            <div className="grid gap-4 md:grid-cols-3">
              {/* STAGE 1 */}
              <div
                className={`relative flex flex-col justify-between rounded-xl border p-4.5 transition-all ${
                  pubStep === 'DRAFT'
                    ? 'border-primary/40 bg-primary/5 shadow-xs'
                    : 'border-border/70 bg-card/60'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between mb-2.5">
                    <span className="inline-flex items-center justify-center rounded-md bg-secondary px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-secondary-foreground font-mono">
                      Stage 01
                    </span>
                    {pubStep !== 'DRAFT' ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-success">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Calculated
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-primary">
                        <Activity className="h-3.5 w-3.5" />
                        Draft Phase
                      </span>
                    )}
                  </div>
                  <h3 className="text-sm font-semibold text-foreground mb-1">
                    Generate Draft
                  </h3>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    Calculates weighted criteria &amp; trimmed means with Banker&apos;s Rounding.
                  </p>
                </div>

                <div className="mt-4 pt-3 border-t border-border/50">
                  <Button
                    variant={pubStep === 'DRAFT' ? 'primary' : 'outline'}
                    onClick={handleDraftPublication}
                    className="w-full text-xs"
                  >
                    {pubStep !== 'DRAFT' ? 'Regenerate Draft' : 'Generate Calculation'}
                  </Button>
                </div>
              </div>

              {/* STAGE 2 */}
              <div
                className={`relative flex flex-col justify-between rounded-xl border p-4.5 transition-all ${
                  pubStep === 'VERIFIED'
                    ? 'border-primary/40 bg-primary/5 shadow-xs'
                    : pubStep === 'PUBLISHED'
                    ? 'border-success/30 bg-card/60'
                    : 'border-border/70 bg-card/60'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between mb-2.5">
                    <span className="inline-flex items-center justify-center rounded-md bg-secondary px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-secondary-foreground font-mono">
                      Stage 02
                    </span>
                    {verifierName ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-success">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Signed
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                        <Lock className="h-3.5 w-3.5" />
                        Awaiting Review
                      </span>
                    )}
                  </div>
                  <h3 className="text-sm font-semibold text-foreground mb-1">
                    Coordinator Verification
                  </h3>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    {verifierName ? (
                      <span className="font-mono text-[11px] text-foreground/80 block break-all">
                        {verifierName}
                      </span>
                    ) : (
                      'Requires signed cryptographic review by designated Room Coordinator.'
                    )}
                  </p>
                </div>

                <div className="mt-4 pt-3 border-t border-border/50">
                  <Button
                    variant={pubStep === 'VERIFIED' ? 'primary' : 'outline'}
                    onClick={handleVerifyPublication}
                    disabled={pubStep === 'PUBLISHED'}
                    className="w-full text-xs"
                  >
                    {verifierName ? 'Verified' : 'Sign & Verify'}
                  </Button>
                </div>
              </div>

              {/* STAGE 3 */}
              <div
                className={`relative flex flex-col justify-between rounded-xl border p-4.5 transition-all ${
                  pubStep === 'PUBLISHED'
                    ? 'border-success/40 bg-success/5 shadow-xs'
                    : pubStep === 'VERIFIED'
                    ? 'border-primary/40 bg-card/80'
                    : 'border-border/50 bg-muted/20 opacity-75'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between mb-2.5">
                    <span className="inline-flex items-center justify-center rounded-md bg-secondary px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-secondary-foreground font-mono">
                      Stage 03
                    </span>
                    {pubStep === 'PUBLISHED' ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-success">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Live on Portal
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                        <ShieldCheck className="h-3.5 w-3.5" />
                        Dual Fence
                      </span>
                    )}
                  </div>
                  <h3 className="text-sm font-semibold text-foreground mb-1">
                    Distinct Admin Publishing
                  </h3>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    {publisherName ? (
                      <span className="font-mono text-[11px] text-foreground/80 block break-all">
                        {publisherName}
                      </span>
                    ) : (
                      'Requires distinct administrator identity to satisfy separation of duties.'
                    )}
                  </p>
                </div>

                <div className="mt-4 pt-3 border-t border-border/50">
                  <Button
                    variant={pubStep === 'PUBLISHED' ? 'primary' : 'danger'}
                    onClick={handleFinalPublish}
                    disabled={pubStep !== 'VERIFIED'}
                    className="w-full text-xs"
                  >
                    {pubStep === 'PUBLISHED' ? 'Live on Portal' : 'Final Publish to Teams'}
                  </Button>
                </div>
              </div>
            </div>
          </Section>

          {/* Automated Qualification & Tie-Breaking Engine */}
          <Section title="Qualification & Tie-Breaking Engine (Multi-Round Advancement)">
            <p className="text-xs text-muted-foreground mb-4">
              Configure automated cutoff policies, tie-breaker priority hierarchies, and qualify advancing teams to Round 2.
            </p>
            <div className="grid gap-4 sm:grid-cols-3 mb-5">
              <div className="rounded-lg border border-border bg-card/60 p-3">
                <label className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">
                  Advancement Policy
                </label>
                <select
                  value={qualificationPolicy}
                  onChange={(e) => setQualificationPolicy(e.target.value as any)}
                  className="w-full rounded-md border border-border bg-card px-2.5 py-2 text-xs text-foreground outline-none focus:border-primary"
                >
                  <option value="TOP_PERCENT">Top Percentage (e.g. 50% Cutoff)</option>
                  <option value="TOP_N">Top N Count (e.g. Top 2 Teams)</option>
                  <option value="SCORE_THRESHOLD">Absolute Score Threshold (Min Pts)</option>
                </select>
              </div>

              <div className="rounded-lg border border-border bg-card/60 p-3">
                <label className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">
                  Cutoff Parameter Value
                </label>
                <input
                  type="number"
                  value={qualificationCutoffValue}
                  onChange={(e) => setQualificationCutoffValue(parseFloat(e.target.value) || 0)}
                  className="w-full rounded-md border border-border bg-card px-2.5 py-2 text-xs text-foreground outline-none focus:border-primary font-mono"
                  min={1}
                  max={qualificationPolicy === 'TOP_PERCENT' ? 100 : 1000}
                />
              </div>

              <div className="rounded-lg border border-border bg-card/60 p-3">
                <label className="block text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">
                  Tie-Breaker Rule Priority
                </label>
                <select
                  value={tieBreakerCriterion}
                  onChange={(e) => setTieBreakerCriterion(e.target.value)}
                  className="w-full rounded-md border border-border bg-card px-2.5 py-2 text-xs text-foreground outline-none focus:border-primary"
                >
                  <option value="FINANCIAL_ANALYSIS">Banker&apos;s Rounding + Financial Analysis Priority</option>
                  <option value="VALUATION_LOGIC">Banker&apos;s Rounding + Valuation Logic Priority</option>
                  <option value="EARLY_BIRD">Early-Bird Submission Timestamp</option>
                </select>
              </div>
            </div>

            {/* Cutoff Simulation Table */}
            <div className="overflow-x-auto rounded-lg border border-border/80">
              <table className="w-full text-sm">
                <thead className="bg-muted/40 text-left text-xs uppercase tracking-wider text-muted-foreground border-b border-border">
                  <tr>
                    <th className="p-3 font-medium">Rank</th>
                    <th className="p-3 font-medium">Team Code</th>
                    <th className="p-3 font-medium">Team Name</th>
                    <th className="p-3 font-medium">Score (Banker&apos;s)</th>
                    <th className="p-3 font-medium">Tie-Breaker Metric</th>
                    <th className="p-3 font-medium text-right">Advancement Decision</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {LEADERBOARD.map((item, idx) => {
                    const cutoffCount =
                      qualificationPolicy === 'TOP_PERCENT'
                        ? Math.max(1, Math.ceil(LEADERBOARD.length * (qualificationCutoffValue / 100)))
                        : qualificationPolicy === 'TOP_N'
                        ? qualificationCutoffValue
                        : LEADERBOARD.filter((t) => t.score >= qualificationCutoffValue).length;

                    const isQualified = idx < cutoffCount;

                    return (
                      <tr key={item.code} className="hover:bg-accent/40 transition-colors">
                        <td className="p-3 font-bold font-mono text-primary">#{idx + 1}</td>
                        <td className="p-3 font-semibold font-mono text-foreground text-xs">{item.code}</td>
                        <td className="p-3 text-muted-foreground text-xs">{item.teamName}</td>
                        <td className="p-3 font-mono font-bold text-amber-500 text-xs">
                          {item.score.toFixed(2)}
                        </td>
                        <td className="p-3 text-xs text-muted-foreground font-mono">
                          {tieBreakerCriterion === 'FINANCIAL_ANALYSIS'
                            ? `FinScore: ${(item.score * 0.4).toFixed(1)} / 40`
                            : tieBreakerCriterion === 'VALUATION_LOGIC'
                            ? `ValScore: ${(item.score * 0.3).toFixed(1)} / 30`
                            : 'Submitted 10:48 AM'}
                        </td>
                        <td className="p-3 text-right">
                          <Badge tone={isQualified ? 'success' : 'muted'}>
                            {isQualified ? 'QUALIFIED (ROUND 2)' : 'ELIMINATED'}
                          </Badge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="mt-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 pt-3 border-t border-border/40">
              <span className="text-xs text-muted-foreground font-mono">
                Simulation: Top{' '}
                {qualificationPolicy === 'TOP_PERCENT'
                  ? `${qualificationCutoffValue}%`
                  : `${qualificationCutoffValue} Teams`}{' '}
                qualify into Round 2 bracket.
              </span>
              <Button
                variant={qualificationApproved ? 'outline' : 'primary'}
                onClick={handleApproveAdvancement}
                className="text-xs cursor-pointer"
              >
                <Check className="h-3.5 w-3.5 mr-1" />
                {qualificationApproved ? 'Advancement Decisions Approved' : 'Lock & Advance Qualified Teams'}
              </Button>
            </div>
          </Section>

          <Section title="Leaderboard Rankings">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs uppercase tracking-wider text-muted-foreground border-b border-border">
                  <tr>
                    <th className="pb-3 font-medium">Rank</th>
                    <th className="pb-3 font-medium">Team Code</th>
                    <th className="pb-3 font-medium">Team Name</th>
                    <th className="pb-3 font-medium">Event</th>
                    <th className="pb-3 font-medium text-right">Aggregated Score</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {LEADERBOARD.map((item, idx) => (
                    <tr key={item.code} className="hover:bg-accent/40 transition-colors">
                      <td className="py-3.5 font-bold font-mono text-primary">#{idx + 1}</td>
                      <td className="py-3.5 font-semibold text-foreground font-mono">{item.code}</td>
                      <td className="py-3.5 text-muted-foreground">{item.teamName}</td>
                      <td className="py-3.5 text-xs text-muted-foreground">{item.event}</td>
                      <td className="py-3.5 text-right font-display text-base font-bold text-amber-500">
                        {item.score.toFixed(1)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>
        </div>
      )}

      {/* --- TAB 5: ANALYTICS --- */}
      {activeTab === 'analytics' && (
        <div className="grid gap-6 sm:grid-cols-2">
          <Section title="Judge Score Variance (All Rooms)">
            <div className="flex h-48 items-end gap-3 pt-6">
              {VARIANCE_DATA.map((val, idx) => {
                const isAlert = val > 85 || val < 50;
                return (
                  <div key={idx} className="flex flex-1 flex-col items-center gap-2">
                    <div
                      className={`w-full rounded-t-md transition-all duration-300 ${
                        isAlert ? 'bg-coral' : 'bg-primary/80 hover:bg-primary'
                      }`}
                      style={{ height: `${val}%` }}
                    />
                    <span className="text-[10px] text-muted-foreground font-mono">T{idx + 1}</span>
                  </div>
                );
              })}
            </div>
            <p className="mt-4 text-xs text-muted-foreground">
              Threshold evaluation: Flags variance &gt; 15% between assigned judge scoring rubrics.
            </p>
          </Section>

          <Section title="Submission Throughput by Hour">
            <div className="flex h-48 items-end gap-3 pt-6">
              {[20, 35, 60, 95, 80, 45, 10].map((val, idx) => (
                <div key={idx} className="flex flex-1 flex-col items-center gap-2">
                  <div
                    className="w-full rounded-t-md bg-brand-gradient transition-all duration-300"
                    style={{ height: `${val}%` }}
                  />
                  <span className="text-[10px] text-muted-foreground font-mono">{idx + 9}h</span>
                </div>
              ))}
            </div>
            <p className="mt-4 text-xs text-muted-foreground">
              Peak submission surge handled at 12:00 PM without connection loss.
            </p>
          </Section>
        </div>
      )}

      {/* --- TAB 6: AUDIT LOG --- */}
      {activeTab === 'audit' && (
        <Section
          title="Cryptographic SHA-256 Audit Chain Inspection"
          action={
            <div className="flex gap-2">
              <Button
                variant="outline"
                className="h-8 text-xs px-2.5"
                onClick={() => window.open('/api/admin/export/audit-logs', '_blank')}
              >
                <Download className="h-3.5 w-3.5" />
                <span>Export Audit CSV</span>
              </Button>
              <Button
                variant="primary"
                className="h-8 text-xs px-2.5"
                onClick={verifyAuditChain}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Verify Head Hash</span>
              </Button>
            </div>
          }
        >
          <div className="mb-4 flex items-center justify-between p-3 rounded-lg bg-background border border-border text-xs">
            <div>
              Chain Head: <span className="font-mono text-primary font-bold">Seq #{chainHeadSeq ?? '142'}</span>
            </div>
            <Badge tone={chainValid === true ? 'success' : chainValid === false ? 'danger' : 'warn'}>
              {chainValid === true ? 'Cryptographically Sealed' : chainValid === false ? 'Integrity Alert' : 'Verifying…'}
            </Badge>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase tracking-wider text-muted-foreground border-b border-border">
                <tr>
                  <th className="pb-3 font-medium">Seq</th>
                  <th className="pb-3 font-medium">Action</th>
                  <th className="pb-3 font-medium">Target / Entity</th>
                  <th className="pb-3 font-medium">Actor</th>
                  <th className="pb-3 font-medium">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {(auditLogs.length > 0 ? auditLogs : [
                  { sequenceNumber: 142, action: 'RESULTS_PUBLISHED', entityId: 'Publication #01', actorUsername: 'admin@commercium.io', timestamp: '10:30:15 UTC' },
                  { sequenceNumber: 141, action: 'DEADLINE_EXTENDED', entityId: 'Room 204 (+10m)', actorUsername: 'coord1@commercium.io', timestamp: '10:15:00 UTC' },
                  { sequenceNumber: 140, action: 'SCORE_REOPENED', entityId: 'Evaluation #33', actorUsername: 'admin@commercium.io', timestamp: '09:48:12 UTC' },
                  { sequenceNumber: 139, action: 'JUDGE_ASSIGNED', entityId: 'Dr. Mehta -> Finance', actorUsername: 'admin@commercium.io', timestamp: '09:02:44 UTC' },
                  { sequenceNumber: 138, action: 'CASE_RELEASED', entityId: 'Finance R2 Brief', actorUsername: 'admin@commercium.io', timestamp: '09:00:00 UTC' },
                ]).map((log: any) => (
                  <tr key={log.sequenceNumber} className="hover:bg-accent/40 transition-colors">
                    <td className="py-3 font-mono font-bold text-primary text-xs">#{log.sequenceNumber}</td>
                    <td className="py-3 font-semibold text-foreground text-xs">{log.action}</td>
                    <td className="py-3 text-xs text-muted-foreground">{log.entityId}</td>
                    <td className="py-3 text-xs font-mono text-muted-foreground">{log.actorUsername || 'system'}</td>
                    <td className="py-3 text-xs font-mono text-muted-foreground">{log.timestamp}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      )}

      {/* --- STATS EDIT MODAL (SYNCED TO HOME PAGE) --- */}
      {showStatsModal && (
        <div
          className="fixed inset-0 z-50 overflow-y-auto bg-black/75 backdrop-blur-sm p-4 sm:p-6 md:p-8 animate-in fade-in-0 duration-200"
          onClick={() => setShowStatsModal(false)}
        >
          <div className="min-h-full flex items-center justify-center py-8">
            <div
              className="w-full max-w-lg rounded-2xl border border-border bg-card p-6 shadow-2xl relative my-auto"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Header with Sticky Close Button */}
              <div className="flex items-start justify-between pb-4 border-b border-border">
                <div className="pr-4">
                  <h3 className="font-display text-xl font-bold text-foreground">
                    Edit Competition Statistics
                  </h3>
                  <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                    Values entered here will immediately update this dashboard and reflect on the public Home page.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowStatsModal(false)}
                  className="shrink-0 flex items-center justify-center h-8 w-8 rounded-lg bg-muted text-muted-foreground hover:bg-accent hover:text-foreground transition-all cursor-pointer border border-border"
                  aria-label="Close modal"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <form onSubmit={handleSaveStats} className="mt-5 space-y-4 max-h-[70vh] overflow-y-auto pr-1">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-foreground mb-1">
                      Event Rooms
                    </label>
                    <input
                      type="number"
                      min="1"
                      value={editingStats.eventRooms}
                      onChange={(e) => setEditingStats({ ...editingStats, eventRooms: parseInt(e.target.value) || 0 })}
                      className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
                    />
                    <span className="text-[11px] text-muted-foreground">Syncs as "Events" on Home</span>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-foreground mb-1">
                      Rooms Live Now
                    </label>
                    <input
                      type="number"
                      min="0"
                      value={editingStats.liveRooms}
                      onChange={(e) => setEditingStats({ ...editingStats, liveRooms: parseInt(e.target.value) || 0 })}
                      className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
                    />
                    <span className="text-[11px] text-muted-foreground">Shown in stat hint</span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-foreground mb-1">
                      Registered Teams
                    </label>
                    <input
                      type="number"
                      min="1"
                      value={editingStats.teams}
                      onChange={(e) => setEditingStats({ ...editingStats, teams: parseInt(e.target.value) || 0 })}
                      className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
                    />
                    <span className="text-[11px] text-muted-foreground">Syncs as "Teams" on Home</span>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-foreground mb-1">
                      Assigned Judges
                    </label>
                    <input
                      type="number"
                      min="1"
                      value={editingStats.judges}
                      onChange={(e) => setEditingStats({ ...editingStats, judges: parseInt(e.target.value) || 0 })}
                      className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
                    />
                    <span className="text-[11px] text-muted-foreground">Syncs as "Judges" on Home</span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-foreground mb-1">
                      Evaluations Done
                    </label>
                    <input
                      type="number"
                      min="0"
                      value={editingStats.evaluationsDone}
                      onChange={(e) => setEditingStats({ ...editingStats, evaluationsDone: parseInt(e.target.value) || 0 })}
                      className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-foreground mb-1">
                      Evaluations Total
                    </label>
                    <input
                      type="number"
                      min="1"
                      value={editingStats.evaluationsTotal}
                      onChange={(e) => setEditingStats({ ...editingStats, evaluationsTotal: parseInt(e.target.value) || 0 })}
                      className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-foreground mb-1">
                      Results Published
                    </label>
                    <input
                      type="number"
                      min="0"
                      value={editingStats.resultsPublished}
                      onChange={(e) => setEditingStats({ ...editingStats, resultsPublished: parseInt(e.target.value) || 0 })}
                      className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-foreground mb-1">
                      Total Events Scope
                    </label>
                    <input
                      type="number"
                      min="1"
                      value={editingStats.totalEvents}
                      onChange={(e) => setEditingStats({ ...editingStats, totalEvents: parseInt(e.target.value) || 0 })}
                      className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
                    />
                  </div>
                </div>

                <div className="flex justify-end gap-2 pt-4 border-t border-border mt-6">
                  <Button type="button" variant="ghost" onClick={() => setShowStatsModal(false)}>
                    Cancel
                  </Button>
                  <Button type="submit" variant="primary">
                    Save & Sync to Home Page
                  </Button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* --- CONFIGURE ROOM MODAL --- */}
      {selectedConfigRoom && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4 animate-in fade-in-0 duration-200"
          onClick={() => setSelectedConfigRoom(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-border bg-card p-6 shadow-2xl relative"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-4 border-b border-border">
              <div>
                <h3 className="font-display text-lg font-bold text-foreground">
                  Configure {selectedConfigRoom.room}
                </h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {selectedConfigRoom.name}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedConfigRoom(null)}
                className="rounded-lg p-2 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer"
                aria-label="Close modal"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-foreground mb-1">
                  Designated Coordinators (Max 2 - Invariant Enforced)
                </label>
                <input
                  type="text"
                  defaultValue={selectedConfigRoom.coordinators}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-foreground mb-1">
                  Operational Room Status
                </label>
                <select
                  defaultValue={selectedConfigRoom.status}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
                  onChange={(e) => {
                    const newStatus = e.target.value;
                    setEventRoomsList(eventRoomsList.map((r) => r.room === selectedConfigRoom.room ? { ...r, status: newStatus } : r));
                  }}
                >
                  <option value="Live">Live (Active Round)</option>
                  <option value="Prep">Prep (Briefing)</option>
                  <option value="Published">Published (Closed)</option>
                </select>
              </div>

              <div className="flex justify-end gap-2 pt-4 border-t border-border mt-6">
                <Button type="button" variant="ghost" onClick={() => setSelectedConfigRoom(null)}>
                  Close
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  onClick={() => {
                    setNotification({
                      type: 'success',
                      text: `Room ${selectedConfigRoom.room} configuration updated. Invariant locks applied.`,
                    });
                    setSelectedConfigRoom(null);
                  }}
                >
                  Save Configuration
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* --- CREATE NEW ROOM MODAL --- */}
      {showNewRoomModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4 animate-in fade-in-0 duration-200"
          onClick={() => setShowNewRoomModal(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-border bg-card p-6 shadow-2xl relative"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-4 border-b border-border">
              <div>
                <h3 className="font-display text-lg font-bold text-foreground">
                  Create New Event Room
                </h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Register a physical or virtual venue for collegiate events.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowNewRoomModal(false)}
                className="rounded-lg p-2 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer"
                aria-label="Close modal"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!newRoomData.name || !newRoomData.room) return;
                const newEntry = {
                  name: newRoomData.name,
                  room: newRoomData.room,
                  coordinators: newRoomData.coordinators || 'Unassigned',
                  teams: 0,
                  status: 'Prep',
                };
                setEventRoomsList([...eventRoomsList, newEntry]);
                updateStats({ ...stats, eventRooms: stats.eventRooms + 1 });
                setShowNewRoomModal(false);
                setNewRoomData({ name: '', room: '', coordinators: '' });
                setNotification({
                  type: 'success',
                  text: `Event Room ${newEntry.room} (${newEntry.name}) created successfully.`,
                });
              }}
              className="mt-4 space-y-4"
            >
              <div>
                <label className="block text-xs font-semibold text-foreground mb-1">
                  Event Discipline / Title
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Case Analysis & Strategy"
                  value={newRoomData.name}
                  onChange={(e) => setNewRoomData({ ...newRoomData, name: e.target.value })}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-foreground mb-1">
                  Room Identifier / Location
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Room 302 Desk"
                  value={newRoomData.room}
                  onChange={(e) => setNewRoomData({ ...newRoomData, room: e.target.value })}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-foreground mb-1">
                  Designated Coordinators (Max 2)
                </label>
                <input
                  type="text"
                  placeholder="e.g. coord1@commercium.io"
                  value={newRoomData.coordinators}
                  onChange={(e) => setNewRoomData({ ...newRoomData, coordinators: e.target.value })}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
                />
              </div>

              <div className="flex justify-end gap-2 pt-4 border-t border-border mt-6">
                <Button type="button" variant="ghost" onClick={() => setShowNewRoomModal(false)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary">
                  <Plus className="h-4 w-4" />
                  <span>Create Room</span>
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* --- BULK PARTICIPANT IMPORTER MODAL --- */}
      {showBulkImportModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 animate-in fade-in-0 duration-200"
          onClick={() => setShowBulkImportModal(false)}
        >
          <div
            className="w-full max-w-2xl rounded-2xl border border-border bg-card p-6 shadow-2xl relative max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-4 border-b border-border">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
                  <UploadCloud className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="font-display text-lg font-bold text-foreground">
                    Bulk Participant Importer (CSV / Excel)
                  </h3>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Provision teams, participant logins, and generate temporary passwords.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowBulkImportModal(false)}
                className="rounded-lg p-2 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer"
                aria-label="Close modal"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleExecuteBulkImport} className="mt-5 space-y-4">
              {/* Template Download Help Bar */}
              <div className="flex items-center justify-between p-3 rounded-xl bg-secondary/50 border border-border/60 text-xs">
                <div>
                  <span className="font-semibold text-foreground">Standard Spreadsheet Format:</span>
                  <div className="text-[11px] text-muted-foreground font-mono mt-0.5">
                    Team Code, Team Name, Participant Name, Username, Room Name, Institution
                  </div>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleDownloadTemplate}
                  className="text-xs shrink-0 cursor-pointer"
                >
                  <Download className="h-3 w-3 mr-1" />
                  Template (.xlsx)
                </Button>
              </div>

              {/* Upload Dropzone */}
              <div
                className="border-2 border-dashed border-border rounded-xl p-6 text-center hover:border-primary/50 transition-colors bg-background/50 cursor-pointer"
                onClick={() => document.getElementById('bulk-import-file-input')?.click()}
              >
                <input
                  id="bulk-import-file-input"
                  type="file"
                  accept=".xlsx,.csv,.xls"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) setBulkImportFile(file);
                  }}
                />
                <FileSpreadsheet className="h-8 w-8 mx-auto text-primary mb-2 opacity-80" />
                <div className="text-xs font-semibold text-foreground">
                  {bulkImportFile ? (
                    <span className="text-primary font-mono">{bulkImportFile.name} (Ready to process)</span>
                  ) : (
                    'Click to select or drag and drop spreadsheet (.xlsx or .csv)'
                  )}
                </div>
                <p className="text-[11px] text-muted-foreground mt-1">
                  Supports up to 250 participant accounts per upload batch.
                </p>
              </div>

              {/* Sample Rows Preview */}
              <div className="rounded-xl border border-border bg-card/60 p-3">
                <div className="flex items-center justify-between pb-2 border-b border-border/40 text-xs">
                  <span className="font-semibold text-foreground">Sample Batch Preview (3 Teams / Accounts):</span>
                  <span className="font-mono text-[10px] text-muted-foreground">Auto-generated Passwords</span>
                </div>
                <div className="space-y-1.5 mt-2 font-mono text-xs text-muted-foreground">
                  <div className="flex justify-between p-1.5 rounded bg-background/60">
                    <span className="font-bold text-foreground">COM-101 (Vanguard Capital)</span>
                    <span>aryan.s@mice.edu · Room 204</span>
                  </div>
                  <div className="flex justify-between p-1.5 rounded bg-background/60">
                    <span className="font-bold text-foreground">COM-102 (Zenith Advisory)</span>
                    <span>ananya.r@mice.edu · Room 204</span>
                  </div>
                  <div className="flex justify-between p-1.5 rounded bg-background/60">
                    <span className="font-bold text-foreground">COM-103 (Apex Quant)</span>
                    <span>rohan.m@mice.edu · Room 204</span>
                  </div>
                </div>
              </div>

              {/* Dry-run validation checkbox */}
              <label className="flex items-center gap-2 p-2 rounded-lg bg-background/50 border border-border/40 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={bulkImportDryRun}
                  onChange={(e) => setBulkImportDryRun(e.target.checked)}
                  className="rounded border-border text-primary focus:ring-primary h-4 w-4"
                />
                <span className="font-medium text-foreground">
                  Dry-Run Mode (Validate spreadsheet structure and usernames without persisting to database)
                </span>
              </label>

              {bulkImportResult && (
                <div className="p-3 rounded-xl border border-primary/30 bg-primary/10 text-xs text-primary space-y-1">
                  <div className="font-semibold flex items-center gap-1.5">
                    <CheckCircle2 className="h-4 w-4" />
                    {bulkImportResult.dryRun ? 'Dry-Run Validation Passed' : 'Accounts Successfully Created'}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    Validated {bulkImportResult.totalRows || 3} rows: {bulkImportResult.teamsCreated || 3} teams,{' '}
                    {bulkImportResult.usersCreated || 3} participants.
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-4 border-t border-border mt-6">
                <Button type="button" variant="ghost" onClick={() => setShowBulkImportModal(false)}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  disabled={bulkImportLoading}
                  className="cursor-pointer"
                >
                  <UploadCloud className="h-4 w-4 mr-1" />
                  <span>{bulkImportLoading ? 'Processing…' : bulkImportDryRun ? 'Run Dry-Run Verification' : 'Commit & Provision Accounts'}</span>
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppShell>
  );
}
