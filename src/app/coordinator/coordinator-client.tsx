'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import {
  LayoutDashboard,
  Users,
  Upload,
  Calendar,
  ScrollText,
  Clock,
  Lock,
  DoorOpen,
  CheckCircle2,
  AlertTriangle,
  FileText,
  Plus,
  PlayCircle,
  Download,
  Search,
  Check,
  ShieldCheck,
  Eye,
  EyeOff,
  Radio,
  Zap,
  KeyRound
} from 'lucide-react';
import { AppShell, Section, StatCard, Badge, Button, NavItem } from '@/components/AppShell';

interface TeamProgress {
  teamId: string;
  teamCode: string;
  teamName: string;
  checkIn: 'Checked in' | 'Pending';
  version: number | null;
  status: 'On time' | 'Late' | 'Pending';
  receiptTime: string | null;
  fileName: string;
}

const TEAMS_DATA: TeamProgress[] = [
  {
    teamId: 't1',
    teamCode: 'COM-041',
    teamName: 'Alpha Capital',
    checkIn: 'Checked in',
    version: 2,
    status: 'On time',
    receiptTime: '10:52 AM',
    fileName: 'Finance_R2.pdf (2.4 MB)',
  },
  {
    teamId: 't2',
    teamCode: 'COM-017',
    teamName: 'Equiti Labs',
    checkIn: 'Checked in',
    version: 1,
    status: 'On time',
    receiptTime: '10:48 AM',
    fileName: 'Valuation_v1.pdf (3.1 MB)',
  },
  {
    teamId: 't3',
    teamCode: 'COM-088',
    teamName: 'Bulls & Bears',
    checkIn: 'Checked in',
    version: 1,
    status: 'Late',
    receiptTime: '10:58 AM (+3m)',
    fileName: 'Deck_R2_Draft.pptx (5.2 MB)',
  },
  {
    teamId: 't4',
    teamCode: 'COM-023',
    teamName: 'Derivatives Unit',
    checkIn: 'Checked in',
    version: null,
    status: 'Pending',
    receiptTime: 'In progress',
    fileName: 'Upload in progress…',
  },
  {
    teamId: 't5',
    teamCode: 'COM-056',
    teamName: 'Stox Corp',
    checkIn: 'Pending',
    version: null,
    status: 'Pending',
    receiptTime: '—',
    fileName: 'No file uploaded',
  },
];

const SCHEDULE = [
  { time: '09:00 AM', event: 'Case release & briefing', status: 'done', detail: 'Released by admin; verified by coordinator' },
  { time: '11:00 AM', event: 'Submission deadline', status: 'current', detail: 'Grace period countdown active' },
  { time: '11:30 AM', event: 'Judging commences (Double-blind)', status: 'upcoming', detail: 'Assigned to Dr. Mehta, Dr. Rao' },
  { time: '01:00 PM', event: 'Lunch & score reconciliation', status: 'upcoming', detail: 'Banker’s rounding & trimmed mean' },
  { time: '03:00 PM', event: 'Final results verification', status: 'upcoming', detail: 'Dual-control sign-off required' },
];

const AUDIT_LOGS = [
  { time: '10:58 AM', actor: 'coord1@commercium.io', action: 'Late flag flagged on COM-088 (+3m)' },
  { time: '10:52 AM', actor: 'system (S3)', action: 'Object lease finalized for COM-041 (Version 2)' },
  { time: '10:14 AM', actor: 'coord2@commercium.io', action: 'Team COM-023 checked into Room 204' },
  { time: '09:00 AM', actor: 'admin@commercium.io', action: 'Round 2 Case Document officially released' },
];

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

const INITIAL_VERIFICATIONS: DeskVerificationItem[] = [
  {
    id: 'v1',
    userId: 'u1',
    fullName: 'Rohan Sharma',
    username: 'rohan.s@mice.edu',
    teamCode: 'COM-041',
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
    teamCode: 'COM-017',
    teamName: 'Equiti Labs',
    code: '517392',
    status: 'CHECKED_IN',
    createdAtUtc: new Date(Date.now() - 10 * 60000).toISOString(),
    expiresAtUtc: new Date(Date.now() + 15 * 60000).toISOString(),
    usedAtUtc: new Date().toISOString(),
  },
  {
    id: 'v3',
    userId: 'u3',
    fullName: 'Aditya Verma',
    username: 'aditya.v@mice.edu',
    teamCode: 'COM-088',
    teamName: 'Bulls & Bears',
    code: '632048',
    status: 'PENDING',
    createdAtUtc: new Date(Date.now() - 2 * 60000).toISOString(),
    expiresAtUtc: new Date(Date.now() + 13 * 60000).toISOString(),
    usedAtUtc: null,
  },
  {
    id: 'v4',
    userId: 'u4',
    fullName: 'Kavya Nair',
    username: 'kavya.n@mice.edu',
    teamCode: 'COM-023',
    teamName: 'Derivatives Unit',
    code: '901452',
    status: 'PENDING',
    createdAtUtc: new Date(Date.now() - 1 * 60000).toISOString(),
    expiresAtUtc: new Date(Date.now() + 14 * 60000).toISOString(),
    usedAtUtc: null,
  },
];

export default function CoordinatorClient({ user }: { user?: any }) {
  const [activeTab, setActiveTab] = useState<'overview' | 'teams' | 'submissions' | 'schedule' | 'audit'>('overview');
  const [roomLocked, setRoomLocked] = useState(false);
  const [extraMinutes, setExtraMinutes] = useState(0);
  const [notification, setNotification] = useState<string | null>(null);
  const [teams, setTeams] = useState<TeamProgress[]>(TEAMS_DATA);
  const [verifications, setVerifications] = useState<DeskVerificationItem[]>(INITIAL_VERIFICATIONS);
  const [revealedCodes, setRevealedCodes] = useState<Record<string, boolean>>({});
  const [crisisReleased, setCrisisReleased] = useState(false);

  useEffect(() => {
    // Attempt fetching live desk verifications if available
    fetch('/api/coordinator/verifications')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.verifications && data.verifications.length > 0) {
          setVerifications(data.verifications);
        }
      })
      .catch(() => {});
  }, []);

  const handleExtendDeadline = () => {
    setExtraMinutes((prev) => prev + 10);
    setNotification('Deadline extended by 10 minutes. Broadcast dispatched to all teams in Room 204.');
  };

  const handleToggleLock = () => {
    setRoomLocked(!roomLocked);
    setNotification(
      roomLocked
        ? 'Room 204 reopened for submission adjustments.'
        : 'Room 204 locked. Further uploads restricted by server database trigger.'
    );
  };

  const handleToggleCheckIn = (teamId: string) => {
    setTeams(
      teams.map((t) =>
        t.teamId === teamId
          ? { ...t, checkIn: t.checkIn === 'Checked in' ? 'Pending' : 'Checked in' }
          : t
      )
    );
  };

  const handleToggleRevealCode = (id: string) => {
    setRevealedCodes((prev) => ({ ...prev, [id]: !prev[id] }));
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
    setNotification('Participant desk check-in verified and terminal unlocked.');
  };

  const handleReleaseCrisisScenario = () => {
    setCrisisReleased(true);
    setNotification('🚨 Emergency Crisis Scenario 2.0 released! Market disruption alert and amended case document pushed to all active participant portals.');
  };

  const navItems: NavItem[] = [
    { label: 'Overview', icon: LayoutDashboard, active: activeTab === 'overview', onClick: () => setActiveTab('overview') },
    { label: 'Teams', icon: Users, active: activeTab === 'teams', onClick: () => setActiveTab('teams') },
    { label: 'Submissions', icon: Upload, active: activeTab === 'submissions', onClick: () => setActiveTab('submissions') },
    { label: 'Schedule', icon: Calendar, active: activeTab === 'schedule', onClick: () => setActiveTab('schedule') },
    { label: 'Audit', icon: ScrollText, active: activeTab === 'audit', onClick: () => setActiveTab('audit') },
  ];

  return (
    <AppShell
      role="Coordinator"
      user={user?.username || 'Ananya R.'}
      nav={navItems}
      title={
        activeTab === 'overview'
          ? 'Coordinator Console'
          : activeTab === 'teams'
          ? 'Room Teams & Check-in'
          : activeTab === 'submissions'
          ? 'Live Deliverables Tracker'
          : activeTab === 'schedule'
          ? 'Room 204 Schedule'
          : 'Room Audit Trail'
      }
      subtitle={
        activeTab === 'overview'
          ? 'Room 204 · Finance · Round 2'
          : activeTab === 'teams'
          ? 'Manage team attendance and desk verification'
          : activeTab === 'submissions'
          ? 'Real-time receipts, version promotions, and late flags'
          : activeTab === 'schedule'
          ? 'Milestones, briefing checkpoints, and judging phases'
          : 'Immutable operational event trail for Room 204'
      }
      actions={
        <div className="flex gap-2">
          <Button variant="outline" onClick={handleExtendDeadline}>
            <Clock className="h-4 w-4" />
            <span>Extend 10m {extraMinutes > 0 ? `(+${extraMinutes}m)` : ''}</span>
          </Button>
          <Button
            variant={roomLocked ? 'outline' : 'danger'}
            onClick={handleToggleLock}
          >
            <Lock className="h-4 w-4" />
            <span>{roomLocked ? 'Unlock Submissions' : 'Lock Submissions'}</span>
          </Button>
        </div>
      }
    >
      {notification && (
        <div className="mb-6 flex items-center justify-between rounded-xl border border-primary/30 bg-primary/10 p-4 text-sm text-primary">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4" />
            <span>{notification}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotification(null)}
            className="text-xs font-semibold uppercase opacity-70 hover:opacity-100"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* --- TAB 1: OVERVIEW --- */}
      {activeTab === 'overview' && (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard
              label="Teams checked in"
              value={`${teams.filter((t) => t.checkIn === 'Checked in').length} / ${teams.length}`}
              hint="Attendance tracking"
              icon={Users}
            />
            <StatCard
              label="Submissions received"
              value={`${teams.filter((t) => t.status === 'On time' || t.status === 'Late').length} / ${teams.length}`}
              hint="80% submitted"
              icon={Upload}
            />
            <StatCard
              label="Time remaining"
              value={extraMinutes > 0 ? `01:${42 + extraMinutes}:18` : '01:42:18'}
              hint="Deadline: 11:00 AM"
              icon={Clock}
            />
            <StatCard
              label="Room status"
              value={roomLocked ? 'Locked' : 'Live'}
              hint="Max 2 Coordinators active"
              icon={DoorOpen}
            />
          </div>

          <div className="mt-6 grid gap-6 xl:grid-cols-3">
            <Section title="Teams & Submissions" className="xl:col-span-2">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-xs uppercase tracking-wider text-muted-foreground border-b border-border">
                    <tr>
                      <th className="pb-3 font-medium">Team Code</th>
                      <th className="pb-3 font-medium">Team Name</th>
                      <th className="pb-3 font-medium">Deliverable</th>
                      <th className="pb-3 font-medium">Receipt Time</th>
                      <th className="pb-3 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {teams.map((team) => (
                      <tr key={team.teamId} className="hover:bg-accent/40 transition-colors">
                        <td className="py-3.5 font-semibold text-foreground font-mono">
                          {team.teamCode}
                        </td>
                        <td className="py-3.5 text-muted-foreground">{team.teamName}</td>
                        <td className="py-3.5 text-xs text-foreground font-mono">
                          {team.fileName}
                        </td>
                        <td className="py-3.5 text-xs text-muted-foreground">
                          {team.receiptTime}
                        </td>
                        <td className="py-3.5">
                          <Badge
                            tone={
                              team.status === 'On time'
                                ? 'success'
                                : team.status === 'Late'
                                ? 'danger'
                                : 'warn'
                            }
                          >
                            {team.status}
                          </Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Section>

            <div className="space-y-6">
              <Section title="Upcoming Schedule">
                <ol className="relative border-l border-border pl-4 space-y-4 text-sm">
                  {SCHEDULE.slice(0, 3).map((item, idx) => (
                    <li key={idx} className="relative">
                      <span
                        className={`absolute -left-[21px] top-1 h-2.5 w-2.5 rounded-full ${
                          item.status === 'current'
                            ? 'bg-amber-500 ring-4 ring-amber-500/20'
                            : item.status === 'done'
                            ? 'bg-emerald-500'
                            : 'bg-muted'
                        }`}
                      />
                      <div className="font-semibold text-foreground text-xs">{item.time}</div>
                      <div className="text-xs text-muted-foreground">{item.event}</div>
                    </li>
                  ))}
                </ol>
              </Section>

              <Section title="Activity flags">
                <ul className="space-y-3 text-sm">
                  <li className="flex gap-3 p-2.5 rounded-lg bg-background/50 border border-border/40">
                    <AlertTriangle className="mt-0.5 h-4 w-4 text-coral shrink-0" />
                    <div>
                      <div className="font-semibold text-foreground text-xs font-mono">COM-088</div>
                      <div className="text-xs text-muted-foreground">7 tab switches · 4m 12s focus loss</div>
                    </div>
                  </li>
                  <li className="flex gap-3 p-2.5 rounded-lg bg-background/50 border border-border/40">
                    <AlertTriangle className="mt-0.5 h-4 w-4 text-coral shrink-0" />
                    <div>
                      <div className="font-semibold text-foreground text-xs font-mono">COM-012</div>
                      <div className="text-xs text-muted-foreground">Window lost focus 3× during upload</div>
                    </div>
                  </li>
                </ul>
              </Section>
            </div>
          </div>
        </>
      )}

      {/* --- TAB 2: TEAMS ROSTER & DESK VERIFICATION --- */}
      {activeTab === 'teams' && (
        <div className="space-y-6">
          {/* Desk Verification Panel */}
          <Section title="Desk Verification & One-Time Login PINs">
            <p className="text-xs text-muted-foreground mb-4">
              Provide these 6-digit one-time access codes to participants upon in-person ID verification at the room desk.
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs uppercase tracking-wider text-muted-foreground border-b border-border">
                  <tr>
                    <th className="pb-3 font-medium">Participant</th>
                    <th className="pb-3 font-medium">Team Code</th>
                    <th className="pb-3 font-medium">One-Time Desk PIN</th>
                    <th className="pb-3 font-medium">Status</th>
                    <th className="pb-3 font-medium">Issued At</th>
                    <th className="pb-3 font-medium text-right">Desk Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {verifications.map((v) => {
                    const isRevealed = !!revealedCodes[v.id];
                    return (
                      <tr key={v.id} className="hover:bg-accent/40 transition-colors">
                        <td className="py-3.5">
                          <div className="font-semibold text-foreground text-xs">{v.fullName}</div>
                          <div className="text-[11px] text-muted-foreground">{v.username}</div>
                        </td>
                        <td className="py-3.5 font-mono text-xs font-semibold text-primary">{v.teamCode}</td>
                        <td className="py-3.5">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-sm tracking-widest font-bold px-2 py-1 rounded bg-secondary/80 text-foreground border border-border/40">
                              {isRevealed ? v.code : '••••••'}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleToggleRevealCode(v.id)}
                              className="text-muted-foreground hover:text-foreground transition-colors p-1"
                              title={isRevealed ? 'Hide PIN' : 'Reveal PIN'}
                            >
                              {isRevealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                            </button>
                          </div>
                        </td>
                        <td className="py-3.5">
                          <Badge tone={v.status === 'CHECKED_IN' ? 'success' : v.status === 'EXPIRED' ? 'danger' : 'warn'}>
                            {v.status === 'CHECKED_IN' ? 'Checked in' : v.status === 'EXPIRED' ? 'Expired' : 'Awaiting Check-in'}
                          </Badge>
                        </td>
                        <td className="py-3.5 text-xs text-muted-foreground font-mono">
                          {new Date(v.createdAtUtc).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </td>
                        <td className="py-3.5 text-right">
                          {v.status === 'CHECKED_IN' ? (
                            <span className="text-xs text-emerald-500 font-medium inline-flex items-center gap-1">
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              Terminal Active
                            </span>
                          ) : (
                            <Button
                              variant="primary"
                              className="h-8 text-xs px-3"
                              onClick={() => handleApproveVerification(v.id)}
                            >
                              <ShieldCheck className="h-3.5 w-3.5 mr-1" />
                              Approve Check-in
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Section>

          {/* Teams Attendance Roster */}
          <Section title="Room 204 Teams Roster & Attendance">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs uppercase tracking-wider text-muted-foreground border-b border-border">
                  <tr>
                    <th className="pb-3 font-medium">Team Code</th>
                    <th className="pb-3 font-medium">Team Name</th>
                    <th className="pb-3 font-medium">Desk Location</th>
                    <th className="pb-3 font-medium">Check-In Status</th>
                    <th className="pb-3 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {teams.map((team, idx) => (
                    <tr key={team.teamId} className="hover:bg-accent/40 transition-colors">
                      <td className="py-3.5 font-semibold text-foreground font-mono">{team.teamCode}</td>
                      <td className="py-3.5 text-muted-foreground">{team.teamName}</td>
                      <td className="py-3.5 text-xs text-muted-foreground font-mono">Desk #{idx + 1}</td>
                      <td className="py-3.5">
                        <Badge tone={team.checkIn === 'Checked in' ? 'success' : 'warn'}>
                          {team.checkIn}
                        </Badge>
                      </td>
                      <td className="py-3.5 text-right">
                        <Button
                          variant={team.checkIn === 'Checked in' ? 'outline' : 'primary'}
                          className="h-8 text-xs px-3"
                          onClick={() => handleToggleCheckIn(team.teamId)}
                        >
                          {team.checkIn === 'Checked in' ? 'Mark Absent' : 'Check In'}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>
        </div>
      )}

      {/* --- TAB 3: SUBMISSIONS --- */}
      {activeTab === 'submissions' && (
        <div className="space-y-6">
          {/* Emergency Crisis Scenario Injection Banner */}
          <div className="rounded-xl border border-coral/30 bg-coral/5 p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-coral/10 text-coral shrink-0">
                <Zap className="h-5 w-5" />
              </div>
              <div>
                <h4 className="text-sm font-semibold text-foreground">
                  Crisis Scenario 2.0 (Emergency Injection)
                </h4>
                <p className="text-xs text-muted-foreground">
                  {crisisReleased
                    ? 'Crisis Scenario 2.0 amendment is currently LIVE and visible to all participants.'
                    : 'Broadcast an unannounced market shock / regulatory update to all teams in Room 204.'}
                </p>
              </div>
            </div>
            <Button
              variant={crisisReleased ? 'outline' : 'danger'}
              onClick={handleReleaseCrisisScenario}
              className="shrink-0 text-xs cursor-pointer"
            >
              <Zap className="h-3.5 w-3.5 mr-1" />
              {crisisReleased ? 'Crisis Injected (Live)' : 'Release Crisis Scenario 2.0'}
            </Button>
          </div>

          <Section title="Deliverable Receipts & Audit">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase tracking-wider text-muted-foreground border-b border-border">
                <tr>
                  <th className="pb-3 font-medium">Team Code</th>
                  <th className="pb-3 font-medium">File Name</th>
                  <th className="pb-3 font-medium">Version</th>
                  <th className="pb-3 font-medium">Receipt Time</th>
                  <th className="pb-3 font-medium">Status</th>
                  <th className="pb-3 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {teams.map((team) => (
                  <tr key={team.teamId} className="hover:bg-accent/40 transition-colors">
                    <td className="py-3.5 font-semibold text-foreground font-mono">{team.teamCode}</td>
                    <td className="py-3.5 font-medium text-foreground text-xs">{team.fileName}</td>
                    <td className="py-3.5 text-xs font-mono text-primary font-bold">
                      {team.version ? `v${team.version}` : '—'}
                    </td>
                    <td className="py-3.5 text-xs text-muted-foreground">{team.receiptTime}</td>
                    <td className="py-3.5">
                      <Badge
                        tone={
                          team.status === 'On time'
                            ? 'success'
                            : team.status === 'Late'
                            ? 'danger'
                            : 'warn'
                        }
                      >
                        {team.status}
                      </Badge>
                    </td>
                    <td className="py-3.5 text-right">
                      <Button
                        variant="ghost"
                        className="h-8 text-xs px-2"
                        disabled={!team.version}
                        onClick={() => window.open('/api/cases/download', '_blank')}
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>Inspect File</span>
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
        </div>
      )}

      {/* --- TAB 4: SCHEDULE --- */}
      {activeTab === 'schedule' && (
        <Section title="Full Event Timeline & Room Milestones">
          <div className="space-y-4">
            {SCHEDULE.map((s, idx) => (
              <div key={idx} className="flex items-start gap-4 p-4 rounded-xl border border-border bg-card/60">
                <div className="rounded-lg bg-secondary p-3 text-secondary-foreground shrink-0 font-mono text-xs font-bold">
                  {s.time}
                </div>
                <div className="flex-1">
                  <div className="flex items-center gap-2 mb-1">
                    <h4 className="font-semibold text-foreground text-sm">{s.event}</h4>
                    <Badge tone={s.status === 'done' ? 'success' : s.status === 'current' ? 'warn' : 'muted'}>
                      {s.status}
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">{s.detail}</p>
                </div>
              </div>
            ))}
          </div>
        </Section>
      )}

      {/* --- TAB 5: AUDIT TRAIL --- */}
      {activeTab === 'audit' && (
        <Section title="Room 204 Activity Log & State Transitions">
          <ul className="space-y-3 text-sm">
            {AUDIT_LOGS.map((item, idx) => (
              <li
                key={idx}
                className="flex items-center justify-between p-3 rounded-lg bg-background/50 border border-border/40"
              >
                <div>
                  <div className="font-medium text-foreground text-xs">{item.action}</div>
                  <div className="text-[11px] text-muted-foreground font-mono mt-0.5">{item.actor}</div>
                </div>
                <span className="text-xs text-muted-foreground font-mono">{item.time}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </AppShell>
  );
}
