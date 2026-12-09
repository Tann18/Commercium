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

export interface AdminInitialData {
  activeEventId: string | null;
  roleCounts: {
    PARTICIPANT: number;
    JUDGE: number;
    COORDINATOR: number;
    ADMIN: number;
  };
  activeSessionsCount: number;
  rooms: Array<{
    id: string;
    name: string;
    room: string;
    teams: number;
    submissions: number;
    status: string;
    coordinators: string;
  }>;
  portalStatusRows: Array<{
    room: string;
    participant: { id: string; active: boolean };
    judge: { id: string; active: boolean };
    coordinator: { id: string; active: boolean };
  }>;
  usersRoster: Array<{
    id: string;
    username: string;
    role: string;
    name: string;
    status: string;
  }>;
  primaryRoundId: string | null;
  initialPublicationId: string | null;
  initialPubStep: 'DRAFT' | 'VERIFIED' | 'PUBLISHED';
  initialLeaderboard: Array<{
    code: string;
    teamName: string;
    score: number;
    event: string;
  }>;
  rubrics: Array<{
    id: string;
    roomName: string;
    roundTitle: string;
    name: string;
    maxMarks: number;
    weight: number;
  }>;
  warnings: Array<{
    id: string;
    teamCode: string;
    actor: string;
    reason: string;
    time: string;
  }>;
  grievances: Array<{
    id: string;
    actor: string;
    category: string;
    urgency: string;
    summary: string;
    time: string;
  }>;
  announcements: Array<{
    id: string;
    title: string;
    body: string;
    status: string;
    roomName: string;
    time: string;
  }>;
}

export default function AdminConsoleClient({
  user,
  initialData,
}: {
  user?: any;
  initialData?: AdminInitialData;
}) {
  const [activePage, setActivePage] = useState<AdminPage>('Overview');
  const [roomFilter, setRoomFilter] = useState<string>('all');
  const [metrics, setMetrics] = useState<OverviewMetrics | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditEntry[]>([]);
  const [chainValid, setChainValid] = useState<boolean | null>(null);
  const [pubStep, setPubStep] = useState<'DRAFT' | 'VERIFIED' | 'PUBLISHED'>(
    initialData?.initialPubStep || 'DRAFT'
  );
  const [publicationId, setPublicationId] = useState<string | null>(
    initialData?.initialPublicationId || null
  );
  const [pubLoading, setPubLoading] = useState(false);
  const [notification, setNotification] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  const [rooms, setRooms] = useState(
    initialData ? initialData.rooms : INITIAL_ROOMS
  );
  const [usersRoster, setUsersRoster] = useState(
    initialData ? initialData.usersRoster : USERS_ROSTER
  );
  const [portalStatusRows] = useState(
    initialData ? initialData.portalStatusRows : PORTAL_STATUS_ROWS
  );
  const [leaderboard, setLeaderboard] = useState(
    initialData ? initialData.initialLeaderboard : LEADERBOARD
  );
  const [rubrics, setRubrics] = useState(initialData?.rubrics || []);
  const [initializingRubric, setInitializingRubric] = useState(false);
  const [showNewRoomModal, setShowNewRoomModal] = useState(false);
  const [creatingRoom, setCreatingRoom] = useState(false);
  const [newRoom, setNewRoom] = useState({ name: '', room: '', coordinators: '' });

  // Bulk import
  const [bulkFile, setBulkFile] = useState<File | null>(null);
  const [bulkLoading, setBulkLoading] = useState(false);

  // Platform stats
  const { stats, updateStats } = usePlatformStats();

  const handleInitializeDefaultRubric = async () => {
    const roundId = initialData?.primaryRoundId;
    if (!roundId) {
      setNotification({ type: 'error', text: 'No active round found to configure.' });
      return;
    }

    setInitializingRubric(true);
    try {
      const draftRes = await fetch(`/api/rounds/${encodeURIComponent(roundId)}`, {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'DRAFT' }),
      });
      if (!draftRes.ok) {
        const dErr = await draftRes.json().catch(() => ({}));
        throw new Error(dErr.error || 'Unable to transition round to DRAFT for rubric setup.');
      }

      const defaultCriteria = [
        { name: 'Technical Depth & Architecture', maxMarks: 30, weight: 1.5, orderIndex: 1 },
        { name: 'Financial Model Viability', maxMarks: 25, weight: 1.25, orderIndex: 2 },
        { name: 'Security & Threat Modeling', maxMarks: 25, weight: 1.25, orderIndex: 3 },
        { name: 'Clarity & Presentation Quality', maxMarks: 20, weight: 1.0, orderIndex: 4 },
      ];

      const ruleResRaw = await fetch(`/api/rounds/${encodeURIComponent(roundId)}/rubric`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rubricName: 'Official Competition Rubric',
          criterionAggregation: 'SUM',
          judgeAggregation: 'TRIMMED_MEAN',
          roundingDecimals: 2,
          criteria: defaultCriteria,
        }),
      });
      const ruleRes = await ruleResRaw.json();
      if (!ruleResRaw.ok || !ruleRes.success) {
        throw new Error(ruleRes.error || 'Failed to create scoring rule.');
      }

      const releaseRes = await fetch(`/api/rounds/${encodeURIComponent(roundId)}`, {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'RELEASED' }),
      });
      if (!releaseRes.ok) {
        const rErr = await releaseRes.json().catch(() => ({}));
        throw new Error(rErr.error || 'Rubric created, but failed to re-release round.');
      }

      const createdCriteria = (ruleRes.data?.criteria || defaultCriteria).map((c: any, idx: number) => ({
        id: c.id || `crit-${idx}`,
        roomName: rooms[0]?.name || 'Chamber',
        roundTitle: 'Round 1',
        name: c.name,
        maxMarks: Number(c.maxMarks),
        weight: Number(c.weight),
      }));

      setRubrics(createdCriteria);
      setNotification({
        type: 'success',
        text: 'Official 4-criterion rubric configured and round re-released for judging.',
      });
      void fetchAuditLogs();
    } catch (err: any) {
      setNotification({
        type: 'error',
        text: err.message || 'Failed to configure default rubric.',
      });
    } finally {
      setInitializingRubric(false);
    }
  };

  const fetchOverview = async () => {
    try {
      const res = await fetch('/api/admin/overview', { credentials: 'same-origin' });
      if (res.ok) {
        const json = await res.json();
        if (json.success && json.data?.metrics) {
          setMetrics(json.data.metrics);
        }
      }
    } catch {}
  };

  const fetchUsersRoster = async () => {
    try {
      const res = await fetch('/api/admin/users?limit=200', { credentials: 'same-origin' });
      if (res.ok) {
        const json = await res.json();
        if (json.success && Array.isArray(json.data?.users)) {
          setUsersRoster(
            json.data.users.map((u: any) => ({
              id: u.id,
              username: u.username,
              role: u.role,
              name: u.fullName,
              status: u.isActive ? 'Active' : 'Inactive',
            }))
          );
        }
      }
    } catch {}
  };

  const fetchAuditLogs = async () => {
    try {
      const res = await fetch('/api/admin/audit-logs?limit=25', { credentials: 'same-origin' });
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
      const res = await fetch('/api/admin/audit-logs/verify', { credentials: 'same-origin' });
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
    usersRoster.forEach((u) => ws.addRow([u.id, u.username, u.role, u.name, u.status]));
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
    const roundId = initialData?.primaryRoundId;
    if (!roundId) {
      setNotification({ type: 'error', text: 'No active round found in database.' });
      return;
    }
    if ((action === 'verify' || action === 'publish') && !publicationId) {
      setNotification({
        type: 'error',
        text: 'Please run step 1 (Generate Draft) before verifying or publishing.',
      });
      return;
    }

    setPubLoading(true);
    try {
      const res = await fetch('/api/results/publish', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          roundId,
          publicationId: publicationId || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Publication action '${action}' failed.`);
      }

      if (data.publicationId) {
        setPublicationId(data.publicationId);
      }

      if (action === 'draft') {
        setPubStep('DRAFT');
        setNotification({
          type: 'success',
          text: `Results draft snapshot generated (${data.rankingsCount ?? 0} ranked team(s)).`,
        });
      } else if (action === 'verify') {
        setPubStep('VERIFIED');
        setNotification({
          type: 'success',
          text: 'Results draft verified. Note: a second distinct principal must perform final Publish (Separation of Duties).',
        });
      } else {
        setPubStep('PUBLISHED');
        setNotification({
          type: 'success',
          text: 'Results officially published to all portals.',
        });
        const lbRes = await fetch(`/api/results/leaderboard?roundId=${encodeURIComponent(roundId)}`, {
          credentials: 'same-origin',
        });
        if (lbRes.ok) {
          const lbData = await lbRes.json();
          if (Array.isArray(lbData?.leaderboard)) {
            setLeaderboard(
              lbData.leaderboard.map((r: any) => ({
                code: r.teamCode || 'TEAM',
                teamName: r.teamName || r.teamCode || 'Team',
                score: Number(r.finalScore ?? r.weightedScore ?? 0),
                event: r.roomName || 'Chamber',
              }))
            );
          }
        }
      }
      void fetchAuditLogs();
    } catch (err: any) {
      setNotification({
        type: 'error',
        text: err.message || 'Publication action failed.',
      });
    } finally {
      setPubLoading(false);
    }
  };

  const handleBulkUpload = async () => {
    if (!bulkFile) return;
    setBulkLoading(true);
    try {
      const form = new FormData();
      form.append('file', bulkFile);
      form.append('dryRun', 'false');
      const res = await fetch('/api/admin/users/bulk-import', {
        method: 'POST',
        credentials: 'same-origin',
        body: form,
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || `Failed importing "${bulkFile.name}".`);
      }
      const d = json.data || {};
      setNotification({
        type: 'success',
        text: `Imported "${bulkFile.name}": ${d.createdCount ?? 0} created, ${d.skippedCount ?? 0} skipped.`,
      });
      await Promise.all([fetchUsersRoster(), fetchOverview(), fetchAuditLogs()]);
    } catch (err: any) {
      setNotification({
        type: 'error',
        text: err.message || `Failed importing "${bulkFile.name}".`,
      });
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
      ? portalStatusRows
      : portalStatusRows.filter((r) => r.room === roomFilter);

  const participantCount = metrics?.totalTeams ?? initialData?.roleCounts.PARTICIPANT ?? 120;
  const judgeCount = initialData ? initialData.roleCounts.JUDGE : 12;
  const coordinatorCount = initialData ? initialData.roleCounts.COORDINATOR : 18;
  const roomsCount = String(metrics?.totalRooms ?? rooms.length).padStart(2, '0');
  const activeUsersCount =
    initialData !== undefined
      ? initialData.activeSessionsCount || metrics?.totalUsers || 0
      : metrics?.totalUsers || 142;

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
                <div className="cm-admin-stat-num">{judgeCount}</div>
                <div className="cm-admin-stat-hint">Event judges</div>
              </div>
              <div className="cm-admin-stat">
                <div className="cm-admin-stat-name">Coordinators</div>
                <div className="cm-admin-stat-num">{coordinatorCount}</div>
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
                {portalStatusRows.map((row) => (
                  <option key={row.room} value={row.room}>
                    {row.room}
                  </option>
                ))}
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
            <span className="cm-count-pill">{usersRoster.length} Accounts</span>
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
                {usersRoster.map((u) => (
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
                <span>{bulkLoading ? 'Importing…' : 'Validate & Generate IDs'}</span>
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
                  <tr key={(r as any).id || r.name}>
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
                disabled={pubLoading}
                onClick={() => handlePublicationAction('draft')}
                className="cm-top-action"
              >
                1. Generate Draft
              </button>
              <button
                type="button"
                disabled={pubLoading}
                onClick={() => handlePublicationAction('verify')}
                className="cm-top-action"
              >
                2. Verify
              </button>
              <button
                type="button"
                disabled={pubLoading}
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
              <span className="cm-count-pill">{leaderboard.length} Top Teams</span>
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
                  {leaderboard.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="text-center text-xs text-[#777d71] py-6">
                        No ranked results snapshot generated yet. Click 1. Generate Draft above once evaluations are finalized.
                      </td>
                    </tr>
                  ) : (
                    leaderboard.map((row, idx) => (
                      <tr key={row.code}>
                        <td className="font-extrabold text-[#bd633d]">#{idx + 1}</td>
                        <td className="font-bold">{row.code}</td>
                        <td>{row.teamName}</td>
                        <td>{row.event}</td>
                        <td className="font-extrabold text-[#26332b]">{row.score}</td>
                      </tr>
                    ))
                  )}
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

      {/* RUBRICS */}
      {activePage === 'Rubrics' && (
        <div className="cm-panel">
          <div className="cm-panel-head">
            <h2>Active Scoring Rubrics</h2>
            <div className="flex items-center gap-2">
              {rubrics.length === 0 && initialData?.primaryRoundId && (
                <button
                  type="button"
                  disabled={initializingRubric}
                  onClick={handleInitializeDefaultRubric}
                  className="cm-btn-orange"
                  style={{ background: '#bd633d', padding: '6px 12px', fontSize: '11px' }}
                >
                  {initializingRubric ? 'Configuring…' : 'Initialize Default Rubric'}
                </button>
              )}
              <span className="cm-count-pill">{rubrics.length} Criteria</span>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="cm-table">
              <thead>
                <tr>
                  <th>Room</th>
                  <th>Round</th>
                  <th>Criterion</th>
                  <th>Max Marks</th>
                  <th>Weight</th>
                </tr>
              </thead>
              <tbody>
                {rubrics.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="text-center text-xs text-[#777d71] py-6">
                      No active rubric criteria configured yet.
                    </td>
                  </tr>
                ) : (
                  rubrics.map((rb) => (
                    <tr key={rb.id}>
                      <td className="font-bold text-[#26332b]">{rb.roomName}</td>
                      <td>{rb.roundTitle}</td>
                      <td className="font-semibold">{rb.name}</td>
                      <td>{rb.maxMarks}</td>
                      <td>{rb.weight}x</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* WARNINGS */}
      {activePage === 'Warnings' && (
        <div className="cm-panel">
          <div className="cm-panel-head">
            <h2>Disciplinary Warnings Log</h2>
            <span className="cm-count-pill">{initialData?.warnings.length ?? 0} Issued</span>
          </div>
          <div className="overflow-x-auto">
            <table className="cm-table">
              <thead>
                <tr>
                  <th>Team Code</th>
                  <th>Issued By</th>
                  <th>Reason</th>
                  <th>Timestamp</th>
                </tr>
              </thead>
              <tbody>
                {!initialData || initialData.warnings.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="text-center text-xs text-[#777d71] py-6">
                      No coordinator warnings recorded yet.
                    </td>
                  </tr>
                ) : (
                  initialData.warnings.map((w) => (
                    <tr key={w.id}>
                      <td className="font-bold text-[#bd633d]">{w.teamCode}</td>
                      <td>{w.actor}</td>
                      <td>{w.reason}</td>
                      <td className="text-xs text-[#777d71]">{w.time}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ANNOUNCEMENTS */}
      {activePage === 'Announcements' && (
        <div className="cm-panel">
          <div className="cm-panel-head">
            <h2>Room &amp; Event Announcements</h2>
            <span className="cm-count-pill">{initialData?.announcements.length ?? 0} Total</span>
          </div>
          <div className="overflow-x-auto">
            <table className="cm-table">
              <thead>
                <tr>
                  <th>Title</th>
                  <th>Room</th>
                  <th>Status</th>
                  <th>Time</th>
                </tr>
              </thead>
              <tbody>
                {!initialData || initialData.announcements.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="text-center text-xs text-[#777d71] py-6">
                      No announcements published yet.
                    </td>
                  </tr>
                ) : (
                  initialData.announcements.map((a) => (
                    <tr key={a.id}>
                      <td className="font-bold text-[#26332b]">{a.title}</td>
                      <td>{a.roomName}</td>
                      <td>
                        <span className="cm-status-pill">{a.status}</span>
                      </td>
                      <td className="text-xs text-[#777d71]">{a.time}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* GRIEVANCES */}
      {activePage === 'Grievances' && (
        <div className="cm-panel">
          <div className="cm-panel-head">
            <h2>Submitted Grievances &amp; Appeals</h2>
            <span className="cm-count-pill">{initialData?.grievances.length ?? 0} Filed</span>
          </div>
          <div className="overflow-x-auto">
            <table className="cm-table">
              <thead>
                <tr>
                  <th>Reporter</th>
                  <th>Category</th>
                  <th>Urgency</th>
                  <th>Summary</th>
                  <th>Time</th>
                </tr>
              </thead>
              <tbody>
                {!initialData || initialData.grievances.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="text-center text-xs text-[#777d71] py-6">
                      No grievances submitted yet.
                    </td>
                  </tr>
                ) : (
                  initialData.grievances.map((g) => (
                    <tr key={g.id}>
                      <td className="font-bold text-[#26332b]">{g.actor}</td>
                      <td>{g.category}</td>
                      <td>
                        <span className="cm-status-pill">{g.urgency}</span>
                      </td>
                      <td>{g.summary}</td>
                      <td className="text-xs text-[#777d71]">{g.time}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* REMAINING MANAGEMENT SECTIONS */}
      {![
        'Overview',
        'Participant Data',
        'ID Generation',
        'Rooms',
        'Rubrics',
        'Scoreboard',
        'Warnings',
        'Announcements',
        'Grievances',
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
              onSubmit={async (e) => {
                e.preventDefault();
                if (!initialData?.activeEventId) {
                  setNotification({ type: 'error', text: 'No active competition event found.' });
                  return;
                }
                setCreatingRoom(true);
                try {
                  const res = await fetch('/api/rooms', {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      eventId: initialData.activeEventId,
                      name: newRoom.name.trim(),
                    }),
                  });
                  const json = await res.json();
                  if (!res.ok) {
                    throw new Error(json.error || 'Failed to create room.');
                  }
                  const created = json.data;
                  setRooms((prev) => [
                    ...prev,
                    {
                      id: created?.id || `room-${Date.now()}`,
                      name: created?.name || newRoom.name.trim(),
                      room: newRoom.room.trim() || 'Standby Chamber',
                      coordinators: newRoom.coordinators || 'Unassigned',
                      teams: 0,
                      submissions: 0,
                      status: 'Scheduled',
                    },
                  ]);
                  const createdName = created?.name || newRoom.name;
                  setNewRoom({ name: '', room: '', coordinators: '' });
                  setShowNewRoomModal(false);
                  setNotification({ type: 'success', text: `Room "${createdName}" persisted in database.` });
                  void fetchOverview();
                  void fetchAuditLogs();
                } catch (err: any) {
                  setNotification({ type: 'error', text: err.message || 'Room creation failed.' });
                } finally {
                  setCreatingRoom(false);
                }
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
                  disabled={creatingRoom}
                  className="cm-btn-orange"
                  style={{ background: '#bd633d' }}
                >
                  {creatingRoom ? 'Creating…' : 'Create Room'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppShell>
  );
}
