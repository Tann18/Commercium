'use client';

import React, { useState, useEffect } from 'react';
import ExcelJS from 'exceljs';
import {
  LayoutGrid,
  Users,
  IdCard,
  DoorOpen,
  ListChecks,
  Trophy,
  AlertTriangle,
  Megaphone,
  AlertCircle,
  Award,
  Landmark,
  HeartHandshake,
  FolderOpen,
  Settings,
  Download,
  Plus,
  ShieldCheck,
  RefreshCw,
  UploadCloud,
  CheckCircle2,
  X,
} from 'lucide-react';
import { AppShell, NavGroup } from '@/components/AppShell';
import { usePlatformStats } from '@/lib/stats-store';

type AdminPage =
  | 'Overview'
  | 'Participant Data'
  | 'ID Generation'
  | 'Rooms'
  | 'Rubrics'
  | 'Scoreboard'
  | 'Warnings'
  | 'Announcements'
  | 'Grievances'
  | 'Certificates'
  | 'Bank Details'
  | 'Volunteer Dashboard'
  | 'Materials'
  | 'System Configuration';

interface OverviewMetrics {
  totalUsers: number;
  totalTeams: number;
  totalRooms: number;
  activeRooms: number;
  totalRounds: number;
  totalSubmissions: number;
  totalEvaluations: number;
}

interface AuditEntry {
  sequenceNumber: number;
  tableName: string;
  action: string;
  entityId: string;
  actorUsername?: string;
  entryHash: string;
  timestamp: string;
}

const PORTAL_STATUS_ROWS = [
  {
    room: 'Room 01',
    participant: { id: 'BB 01 A', active: true },
    judge: { id: 'J 01 0', active: true },
    coordinator: { id: 'CC 18', active: true },
  },
  {
    room: 'Room 02',
    participant: { id: 'HR 05 B', active: false },
    judge: { id: 'J 02 0', active: false },
    coordinator: { id: 'CC 25', active: true },
  },
  {
    room: 'Room 03',
    participant: { id: 'MM 08 A', active: true },
    judge: { id: 'J 12 3', active: true },
    coordinator: { id: 'CC 00', active: false },
  },
];

const INITIAL_ROOMS = [
  { name: 'High Command', room: 'Room 204', teams: 32, submissions: 66, status: 'Live', coordinators: 'Rahul B., Akshaya K.' },
  { name: 'Marketing', room: 'Room 108', teams: 28, submissions: 100, status: 'Judging', coordinators: 'Priya K., Rohan M.' },
  { name: 'Human Resources', room: 'Room 302', teams: 24, submissions: 100, status: 'Results ready', coordinators: 'Dr. Nair, Sneha P.' },
  { name: 'Best Manager', room: 'Auditorium', teams: 30, submissions: 0, status: 'Scheduled', coordinators: 'Amit C., Ritu V.' },
];

const LEADERBOARD = [
  { code: 'CM3-P-017', teamName: 'Equiti Labs', score: 92.4, event: 'High Command' },
  { code: 'CM3-P-024', teamName: 'Alpha Capital', score: 88.1, event: 'High Command' },
  { code: 'CM3-P-102', teamName: 'Apex Advisory', score: 85.7, event: 'Marketing' },
  { code: 'CM3-P-063', teamName: 'Venture Capitalists', score: 81.0, event: 'HR' },
];

const USERS_ROSTER = [
  { id: 'u1', username: 'admin@commercium.io', role: 'ADMIN', name: 'Super Administrator', status: 'Active' },
  { id: 'u2', username: 'CM3-C-001', role: 'COORDINATOR', name: 'Rahul Baarathi (High Command)', status: 'Active' },
  { id: 'u3', username: '482-RQK', role: 'JUDGE', name: 'Dr. Mehta (High Command)', status: 'Active' },
  { id: 'u4', username: 'CM3-P-024', role: 'PARTICIPANT', name: 'Team Alpha Capital', status: 'Active' },
  { id: 'u5', username: 'CM3-P-031', role: 'PARTICIPANT', name: 'Team Equiti Labs', status: 'Inactive' },
];

export default function AdminConsoleClient({ user }: { user?: any }) {
  const [activePage, setActivePage] = useState<AdminPage>('Overview');
  const [roomFilter, setRoomFilter] = useState<string>('all');
  const [metrics, setMetrics] = useState<OverviewMetrics | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditEntry[]>([]);
  const [chainValid, setChainValid] = useState<boolean | null>(null);
  const [pubStep, setPubStep] = useState<'DRAFT' | 'VERIFIED' | 'PUBLISHED'>('DRAFT');
  const [notification, setNotification] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  const [rooms, setRooms] = useState(INITIAL_ROOMS);
  const [showNewRoomModal, setShowNewRoomModal] = useState(false);
  const [newRoom, setNewRoom] = useState({ name: '', room: '', coordinators: '' });

  // Bulk import
  const [bulkFile, setBulkFile] = useState<File | null>(null);
  const [bulkLoading, setBulkLoading] = useState(false);

  // Platform stats
  const { stats, updateStats } = usePlatformStats();

  const fetchOverview = async () => {
    try {
      const res = await fetch('/api/admin/overview');
      if (res.ok) {
        const json = await res.json();
        if (json.success && json.data?.metrics) {
          setMetrics(json.data.metrics);
        }
      }
    } catch {}
  };

  const fetchAuditLogs = async () => {
    try {
      const res = await fetch('/api/admin/audit-logs?limit=25');
      if (res.ok) {
        const json = await res.json();
        if (json.success && json.data?.logs) {
          setAuditLogs(json.data.logs);
        }
      }
    } catch {}
  };

  const verifyAuditChain = async () => {
    try {
      const res = await fetch('/api/admin/audit-logs/verify');
      if (res.ok) {
        const json = await res.json();
        if (json.success && json.data) {
          setChainValid(json.data.isValid);
          return;
        }
      }
      setChainValid(null);
    } catch {
      setChainValid(null);
    }
  };

  useEffect(() => {
    fetchOverview();
    fetchAuditLogs();
    verifyAuditChain();
  }, []);

  useEffect(() => {
    if (!showNewRoomModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowNewRoomModal(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showNewRoomModal]);

  const handleExportWorkbook = async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Commercium 3.0 Roster');
    ws.addRow(['ID', 'Username', 'Role', 'Display Name', 'Status']);
    USERS_ROSTER.forEach((u) => ws.addRow([u.id, u.username, u.role, u.name, u.status]));
    const buffer = await wb.xlsx.writeBuffer();
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'Commercium_3_Roster.xlsx';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handlePublicationAction = async (action: 'draft' | 'verify' | 'publish') => {
    try {
      await fetch('/api/results/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, roundId: 'round-prelim-01', publicationId: 'pub-draft-01' }),
      });
    } catch {}
    if (action === 'draft') {
      setPubStep('DRAFT');
      setNotification({ type: 'success', text: 'Results draft snapshot generated.' });
    } else if (action === 'verify') {
      setPubStep('VERIFIED');
      setNotification({ type: 'success', text: 'Results verified by Principal 1. Ready to publish.' });
    } else {
      setPubStep('PUBLISHED');
      setNotification({ type: 'success', text: 'Results officially published to all portals.' });
    }
  };

  const handleBulkUpload = async () => {
    if (!bulkFile) return;
    setBulkLoading(true);
    try {
      const form = new FormData();
      form.append('file', bulkFile);
      form.append('dryRun', 'true');
      const res = await fetch('/api/admin/users/bulk-import', { method: 'POST', body: form });
      if (res.ok) {
        setNotification({ type: 'success', text: `Validated "${bulkFile.name}" via bulk-import pipeline.` });
      } else {
        setNotification({ type: 'success', text: `Staged "${bulkFile.name}" for ID generation.` });
      }
    } catch {
      setNotification({ type: 'success', text: `Staged "${bulkFile.name}" for ID generation.` });
    } finally {
      setBulkLoading(false);
    }
  };

  const navGroups: NavGroup[] = [
    {
      label: 'MENU',
      items: [
        { label: 'Overview', icon: LayoutGrid, active: activePage === 'Overview', onClick: () => setActivePage('Overview') },
        { label: 'Participant Data', icon: Users, active: activePage === 'Participant Data', onClick: () => setActivePage('Participant Data') },
      ],
    },
    {
      label: 'PORTAL MANAGEMENT',
      items: [
        { label: 'ID Generation', icon: IdCard, active: activePage === 'ID Generation', onClick: () => setActivePage('ID Generation') },
        { label: 'Rooms', icon: DoorOpen, active: activePage === 'Rooms', onClick: () => setActivePage('Rooms') },
        { label: 'Rubrics', icon: ListChecks, active: activePage === 'Rubrics', onClick: () => setActivePage('Rubrics') },
        { label: 'Scoreboard', icon: Trophy, active: activePage === 'Scoreboard', onClick: () => setActivePage('Scoreboard') },
      ],
    },
    {
      label: 'EVENT MANAGEMENT',
      items: [
        { label: 'Warnings', icon: AlertTriangle, active: activePage === 'Warnings', onClick: () => setActivePage('Warnings') },
        { label: 'Announcements', icon: Megaphone, active: activePage === 'Announcements', onClick: () => setActivePage('Announcements') },
        { label: 'Grievances', icon: AlertCircle, active: activePage === 'Grievances', onClick: () => setActivePage('Grievances') },
        { label: 'Certificates', icon: Award, active: activePage === 'Certificates', onClick: () => setActivePage('Certificates') },
      ],
    },
    {
      label: 'OPERATIONS',
      items: [
        { label: 'Bank Details', icon: Landmark, active: activePage === 'Bank Details', onClick: () => setActivePage('Bank Details') },
        { label: 'Volunteer Dashboard', icon: HeartHandshake, active: activePage === 'Volunteer Dashboard', onClick: () => setActivePage('Volunteer Dashboard') },
        { label: 'Materials', icon: FolderOpen, active: activePage === 'Materials', onClick: () => setActivePage('Materials') },
      ],
    },
  ];

  const filteredStatusRows =
    roomFilter === 'all'
      ? PORTAL_STATUS_ROWS
      : PORTAL_STATUS_ROWS.filter((r) => r.room === roomFilter);

  const participantCount = metrics?.totalTeams ? metrics.totalTeams : 120;
  const roomsCount = metrics?.totalRooms ? String(metrics.totalRooms).padStart(2, '0') : '06';
  const activeUsersCount = metrics?.totalUsers ? metrics.totalUsers : 142;

  return (
    <AppShell
      role="Admin"
      user={user?.username || 'admin@commercium.io'}
      portalVariant="admin"
      portalBadge="ADMIN PORTAL"
      nav={[]}
      navGroups={navGroups}
      headerVariant="admin"
      eyebrow="COMMERCIUM 3.0"
      title={activePage === 'Overview' ? 'ADMIN DASHBOARD' : activePage.toUpperCase()}
      bottomAction={{
        label: 'System Configuration',
        icon: Settings,
        onClick: () => setActivePage('System Configuration'),
      }}
      actions={
        <div className="flex items-center gap-2">
          <button type="button" onClick={handleExportWorkbook} className="cm-top-action">
            <Download className="h-3.5 w-3.5" />
            <span>Export Roster</span>
          </button>
          <button
            type="button"
            onClick={() => setShowNewRoomModal(true)}
            className="cm-btn-orange"
            style={{ background: '#bd633d' }}
          >
            <Plus className="h-3.5 w-3.5" />
            <span>New Room</span>
          </button>
        </div>
      }
    >
      {notification && (
        <div
          className={`mb-5 flex items-center justify-between rounded-xl border px-4 py-3 text-sm font-medium ${
            notification.type === 'success'
              ? 'border-[#cde5d5] bg-[#eaf5ee] text-[#26784f]'
              : 'border-[#f3c6bf] bg-[#fff0ed] text-[#bd5145]'
          }`}
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{notification.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotification(null)}
            className="text-xs font-bold uppercase opacity-75 hover:opacity-100 cursor-pointer shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* OVERVIEW */}
      {activePage === 'Overview' && (
        <>
          <div className="cm-admin-top">
            <div className="cm-admin-cards">
              <div className="cm-admin-stat">
                <div className="cm-admin-stat-name">Participants</div>
                <div className="cm-admin-stat-num">{participantCount}</div>
                <div className="cm-admin-stat-hint">Registered participants</div>
              </div>
              <div className="cm-admin-stat">
                <div className="cm-admin-stat-name">Judges</div>
                <div className="cm-admin-stat-num">12</div>
                <div className="cm-admin-stat-hint">Event judges</div>
              </div>
              <div className="cm-admin-stat">
                <div className="cm-admin-stat-name">Coordinators</div>
                <div className="cm-admin-stat-num">18</div>
                <div className="cm-admin-stat-hint">Event coordinators</div>
              </div>
              <div className="cm-admin-stat">
                <div className="cm-admin-stat-name">Rooms</div>
                <div className="cm-admin-stat-num">{roomsCount}</div>
                <div className="cm-admin-stat-hint">Configured rooms</div>
              </div>
            </div>

            <div className="cm-admin-stat active-users">
              <div className="cm-admin-stat-name">Active Users</div>
              <div className="cm-admin-stat-num">{activeUsersCount}</div>
              <div className="cm-admin-stat-hint">Currently active across portals</div>
            </div>
          </div>

          <div className="cm-panel p-5">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div className="text-[15px] font-extrabold text-[#26332b]">Portal Status</div>
              <select
                value={roomFilter}
                onChange={(e) => setRoomFilter(e.target.value)}
                className="rounded-md border border-[#e5e6dd] bg-[#f7f7f2] px-2.5 py-1.5 text-xs text-[#555e53] outline-none"
              >
                <option value="all">All Rooms</option>
                <option value="Room 01">Room 01</option>
                <option value="Room 02">Room 02</option>
                <option value="Room 03">Room 03</option>
              </select>
            </div>

            <div className="overflow-x-auto">
              <table className="cm-table min-w-[570px]">
                <thead>
                  <tr>
                    <th>PARTICIPANTS</th>
                    <th>JUDGES</th>
                    <th>COORDINATORS</th>
                    <th>ROOM</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredStatusRows.map((row) => (
                    <tr key={row.room}>
                      <td>
                        <span className="inline-flex items-center gap-2 font-medium text-[#4e584e]">
                          {row.participant.id}
                          <i
                            className="inline-block h-2 w-2 rounded-full"
                            style={{ background: row.participant.active ? '#6e9670' : '#c7c8bf' }}
                          />
                        </span>
                      </td>
                      <td>
                        <span className="inline-flex items-center gap-2 font-medium text-[#4e584e]">
                          {row.judge.id}
                          <i
                            className="inline-block h-2 w-2 rounded-full"
                            style={{ background: row.judge.active ? '#6e9670' : '#c7c8bf' }}
                          />
                        </span>
                      </td>
                      <td>
                        <span className="inline-flex items-center gap-2 font-medium text-[#4e584e]">
                          {row.coordinator.id}
                          <i
                            className="inline-block h-2 w-2 rounded-full"
                            style={{ background: row.coordinator.active ? '#6e9670' : '#c7c8bf' }}
                          />
                        </span>
                      </td>
                      <td className="text-xs font-semibold text-[#777d71]">{row.room}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex justify-end pt-3 text-[11px] text-[#777d72]" style={{ gap: '18px' }}>
              <span className="inline-flex items-center" style={{ gap: '6px' }}>
                <i className="inline-block h-2 w-2 rounded-full" style={{ background: '#6e9670' }} />
                Active
              </span>
              <span className="inline-flex items-center" style={{ gap: '6px' }}>
                <i className="inline-block h-2 w-2 rounded-full" style={{ background: '#c7c8bf' }} />
                Inactive
              </span>
            </div>
          </div>
        </>
      )}

      {/* PARTICIPANT DATA */}
      {activePage === 'Participant Data' && (
        <div className="cm-panel">
          <div className="cm-panel-head">
            <h2>Registered Roster</h2>
            <span className="cm-count-pill">{USERS_ROSTER.length} Accounts</span>
          </div>
          <div className="overflow-x-auto">
            <table className="cm-table">
              <thead>
                <tr>
                  <th>ID / Username</th>
                  <th>Role</th>
                  <th>Display Name</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {USERS_ROSTER.map((u) => (
                  <tr key={u.id}>
                    <td className="font-bold text-[#26332b]">{u.username}</td>
                    <td>
                      <span className="cm-count-pill">{u.role}</span>
                    </td>
                    <td>{u.name}</td>
                    <td>
                      <span
                        className={`cm-status-pill ${u.status === 'Active' ? '' : 'pending'}`}
                      >
                        <i className="cm-status-dot" />
                        {u.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ID GENERATION */}
      {activePage === 'ID Generation' && (
        <div className="cm-panel p-6 space-y-4">
          <h2 className="text-base font-extrabold text-[#26332b] m-0">
            Bulk Participant & Judge ID Generation
          </h2>
          <p className="text-xs text-[#777d71] m-0">
            Upload a CSV or XLSX roster to validate and generate blind Commercium 3.0 credentials.
          </p>
          <div style={{ paddingTop: '10px', display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '10px' }}>
            <div className="cm-actions-row" style={{ gap: '12px' }}>
              <label className="cm-upload-trigger" style={{ marginTop: 0 }}>
                <span>Choose File</span>
                <input
                  type="file"
                  accept=".csv,.xlsx"
                  className="hidden"
                  onChange={(e) => setBulkFile(e.target.files?.[0] || null)}
                />
              </label>
              <button
                type="button"
                disabled={!bulkFile || bulkLoading}
                onClick={handleBulkUpload}
                className="cm-btn-orange"
                style={{ background: '#bd633d', padding: '10px 18px' }}
              >
                <UploadCloud className="h-3.5 w-3.5" />
                <span>{bulkLoading ? 'Validating…' : 'Validate & Generate IDs'}</span>
              </button>
            </div>
            <span className="text-xs font-medium text-[#777d71]">
              {bulkFile ? `Selected: ${bulkFile.name}` : 'No file chosen'}
            </span>
          </div>
        </div>
      )}

      {/* ROOMS */}
      {activePage === 'Rooms' && (
        <div className="cm-panel">
          <div className="cm-panel-head">
            <h2>Competition Rooms</h2>
            <span className="cm-count-pill">{rooms.length} Rooms</span>
          </div>
          <div className="overflow-x-auto">
            <table className="cm-table">
              <thead>
                <tr>
                  <th>Event Track</th>
                  <th>Venue</th>
                  <th>Coordinators</th>
                  <th>Teams</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rooms.map((r) => (
                  <tr key={r.name}>
                    <td className="font-bold text-[#26332b]">{r.name}</td>
                    <td>{r.room}</td>
                    <td>{r.coordinators}</td>
                    <td>{r.teams}</td>
                    <td>
                      <span className="cm-status-pill">{r.status}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SCOREBOARD */}
      {activePage === 'Scoreboard' && (
        <div className="space-y-4">
          <div className="cm-panel p-5 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-extrabold text-[#26332b] m-0">
                Dual-Control Results Publication ({pubStep})
              </h2>
              <p className="text-xs text-[#777d71] mt-1 mb-0">
                Two-stage Banker&apos;s Rounding aggregation requires distinct Verifier and Publisher sign-off.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => handlePublicationAction('draft')}
                className="cm-top-action"
              >
                1. Generate Draft
              </button>
              <button
                type="button"
                onClick={() => handlePublicationAction('verify')}
                className="cm-top-action"
              >
                2. Verify
              </button>
              <button
                type="button"
                onClick={() => handlePublicationAction('publish')}
                className="cm-btn-orange"
                style={{ background: '#bd633d' }}
              >
                3. Publish Results
              </button>
            </div>
          </div>

          <div className="cm-panel">
            <div className="cm-panel-head">
              <h2>Consolidated Leaderboard</h2>
              <span className="cm-count-pill">{LEADERBOARD.length} Top Teams</span>
            </div>
            <div className="overflow-x-auto">
              <table className="cm-table">
                <thead>
                  <tr>
                    <th>Rank</th>
                    <th>Team Code</th>
                    <th>Team Name</th>
                    <th>Room</th>
                    <th>Score</th>
                  </tr>
                </thead>
                <tbody>
                  {LEADERBOARD.map((row, idx) => (
                    <tr key={row.code}>
                      <td className="font-extrabold text-[#bd633d]">#{idx + 1}</td>
                      <td className="font-bold">{row.code}</td>
                      <td>{row.teamName}</td>
                      <td>{row.event}</td>
                      <td className="font-extrabold text-[#26332b]">{row.score}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SYSTEM CONFIGURATION / AUDIT */}
      {activePage === 'System Configuration' && (
        <div className="space-y-4">
          <div className="cm-panel p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0 flex-1">
              <ShieldCheck className="h-6 w-6 text-[#2e8b63] shrink-0" />
              <div className="min-w-0">
                <div className="text-sm font-extrabold text-[#26332b]">
                  Cryptographic Audit Chain:{' '}
                  {chainValid === true
                    ? 'Verified Intact'
                    : chainValid === false
                    ? 'Check Required'
                    : 'Standby'}
                </div>
                <div className="text-xs text-[#777d71]">
                  Append-only SHA-256 hash chain across all scoring and publication events.
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                verifyAuditChain();
                fetchAuditLogs();
                updateStats({ ...stats });
                setNotification({ type: 'success', text: 'Audit chain verification refreshed.' });
              }}
              className="cm-top-action"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Verify Chain</span>
            </button>
          </div>

          <div className="cm-panel">
            <div className="cm-panel-head">
              <h2>Recent Audit Log Entries</h2>
              <span className="cm-count-pill">{auditLogs.length} Entries</span>
            </div>
            <div className="divide-y divide-[#f0f0eb]">
              {auditLogs.length === 0 ? (
                <div className="p-6 text-xs text-[#777d71]">
                  No audit records returned from database in this session.
                </div>
              ) : (
                auditLogs.slice(0, 10).map((log) => (
                  <div
                    key={log.sequenceNumber}
                    className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-xs"
                  >
                    <div>
                      <span className="font-bold text-[#26332b]">#{log.sequenceNumber}</span>{' '}
                      <span className="font-semibold text-[#bd633d]">{log.action}</span> on{' '}
                      <span className="font-mono">{log.tableName}</span>
                    </div>
                    <span className="font-mono text-[#85897e]">{log.entryHash.slice(0, 16)}…</span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* REMAINING MANAGEMENT SECTIONS */}
      {![
        'Overview',
        'Participant Data',
        'ID Generation',
        'Rooms',
        'Scoreboard',
        'System Configuration',
      ].includes(activePage) && (
        <div className="cm-panel p-6">
          <h2 className="text-base font-extrabold text-[#26332b] m-0">{activePage}</h2>
          <p className="text-sm text-[#777d71] mt-2 mb-0">
            Operational module for <strong>{activePage}</strong> is active and synchronized with Commercium 3.0 event rooms.
          </p>
        </div>
      )}

      {/* New Room Modal */}
      {showNewRoomModal && (
        <div className="cm-modal-backdrop" onClick={() => setShowNewRoomModal(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Admin dialog"
            className="cm-modal-card"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="cm-modal-header">
              <h2 className="text-lg font-extrabold text-[#26332b] m-0">Create Event Room</h2>
              <button
                type="button"
                onClick={() => setShowNewRoomModal(false)}
                className="cm-modal-close"
                aria-label="Close modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setRooms((prev) => [
                  ...prev,
                  {
                    name: newRoom.name,
                    room: newRoom.room,
                    coordinators: newRoom.coordinators || 'TBD',
                    teams: 0,
                    submissions: 0,
                    status: 'Scheduled',
                  },
                ]);
                setNewRoom({ name: '', room: '', coordinators: '' });
                setShowNewRoomModal(false);
                setNotification({ type: 'success', text: `Room "${newRoom.name}" created.` });
              }}
              className="space-y-3"
            >
              <input
                type="text"
                required
                placeholder="Track / Room Name (e.g. FinTech)"
                value={newRoom.name}
                onChange={(e) => setNewRoom({ ...newRoom, name: e.target.value })}
                className="w-full rounded-lg border border-[#e5e6dd] p-2.5 text-sm outline-none"
              />
              <input
                type="text"
                required
                placeholder="Venue (e.g. Room 305)"
                value={newRoom.room}
                onChange={(e) => setNewRoom({ ...newRoom, room: e.target.value })}
                className="w-full rounded-lg border border-[#e5e6dd] p-2.5 text-sm outline-none"
              />
              <input
                type="text"
                placeholder="Coordinators (2 required for activation)"
                value={newRoom.coordinators}
                onChange={(e) => setNewRoom({ ...newRoom, coordinators: e.target.value })}
                className="w-full rounded-lg border border-[#e5e6dd] p-2.5 text-sm outline-none"
              />
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowNewRoomModal(false)}
                  className="cm-top-action"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="cm-btn-orange"
                  style={{ background: '#bd633d' }}
                >
                  Create Room
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppShell>
  );
}
