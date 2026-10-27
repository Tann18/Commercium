'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import {
  Users,
  ClipboardCheck,
  FileText,
  Eye,
  Save,
  Send,
  AlertTriangle,
  CheckCircle2,
  Lock,
  ShieldAlert,
  Download,
  Info,
  Table,
  Sliders
} from 'lucide-react';
import { AppShell, Section, StatCard, Badge, Button, NavItem } from '@/components/AppShell';
import { SpreadsheetScoringGrid } from '@/components/judge/SpreadsheetScoringGrid';

interface AssignedTeam {
  code: string;
  id: string;
  status: 'In progress' | 'Finalised' | 'Not started';
  score?: number;
  active?: boolean;
}

interface Criterion {
  name: string;
  max: number;
  score: number;
}

const INITIAL_TEAMS: AssignedTeam[] = [
  { code: 'COM-041', id: 't1', status: 'In progress', score: 20, active: true },
  { code: 'COM-017', id: 't2', status: 'Finalised', score: 23 },
  { code: 'COM-023', id: 't3', status: 'Not started', score: 0 },
  { code: 'COM-056', id: 't4', status: 'Not started', score: 0 },
  { code: 'COM-009', id: 't5', status: 'Finalised', score: 24 },
];

const INITIAL_CRITERIA: Criterion[] = [
  { name: 'Problem understanding', max: 5, score: 4 },
  { name: 'Financial analysis', max: 5, score: 5 },
  { name: 'Valuation logic', max: 5, score: 3 },
  { name: 'Recommendations', max: 5, score: 4 },
  { name: 'Presentation & Deck', max: 5, score: 4 },
];

export default function JudgeDeskClient({ user }: { user?: any }) {
  const [activeTab, setActiveTab] = useState<'assigned' | 'marking' | 'submissions'>('marking');
  const [markingView, setMarkingView] = useState<'grid' | 'detailed'>('grid');
  const [teams, setTeams] = useState<AssignedTeam[]>(INITIAL_TEAMS);
  const [selectedTeam, setSelectedTeam] = useState<AssignedTeam>(INITIAL_TEAMS[0]);
  const [criteria, setCriteria] = useState<Criterion[]>(INITIAL_CRITERIA);
  const [remarks, setRemarks] = useState('');
  const [notification, setNotification] = useState<{ type: 'success' | 'info' | 'error'; text: string } | null>(null);
  const [showRecusal, setShowRecusalModal] = useState(false);
  const [recusalReason, setRecusalReason] = useState('');

  const totalScore = criteria.reduce((sum, c) => sum + c.score, 0);
  const maxScore = criteria.reduce((sum, c) => sum + c.max, 0);

  const handleSelectTeam = (team: AssignedTeam) => {
    setSelectedTeam(team);
    setTeams(teams.map((t) => ({ ...t, active: t.code === team.code })));
    setNotification(null);
  };

  const handleScoreChange = (index: number, score: number) => {
    const updated = [...criteria];
    updated[index].score = score;
    setCriteria(updated);
  };

  const handleSaveDraft = async () => {
    setNotification({
      type: 'info',
      text: `Draft evaluation saved for ${selectedTeam.code} (${totalScore}/${maxScore}). Blind identity intact.`,
    });
  };

  const handleFinalise = async () => {
    setTeams(
      teams.map((t) =>
        t.code === selectedTeam.code ? { ...t, status: 'Finalised', score: totalScore } : t
      )
    );
    setSelectedTeam({ ...selectedTeam, status: 'Finalised', score: totalScore });
    setNotification({
      type: 'success',
      text: `Evaluation for ${selectedTeam.code} finalised and recorded with cryptographic timestamp.`,
    });
  };

  const handleRecusal = async () => {
    if (!recusalReason) return;
    setTeams(teams.filter((t) => t.code !== selectedTeam.code));
    setShowRecusalModal(false);
    setNotification({
      type: 'info',
      text: `Conflict of Interest recorded. Team ${selectedTeam.code} recused and reassigned.`,
    });
  };

  const navItems: NavItem[] = [
    { label: 'Assigned Teams', icon: Users, active: activeTab === 'assigned', onClick: () => setActiveTab('assigned') },
    { label: 'Marking Sheets', icon: ClipboardCheck, active: activeTab === 'marking', onClick: () => setActiveTab('marking') },
    { label: 'Submissions', icon: FileText, active: activeTab === 'submissions', onClick: () => setActiveTab('submissions') },
  ];

  return (
    <AppShell
      role="Judge"
      user={user?.username || 'Dr. Mehta'}
      nav={navItems}
      title={
        activeTab === 'assigned'
          ? 'Assigned Competition Teams'
          : activeTab === 'marking'
          ? 'Finance · Round 2 Marking'
          : 'Submission Deliverables Desk'
      }
      subtitle={
        activeTab === 'assigned'
          ? `${teams.length} teams assigned · ${teams.filter((t) => t.status === 'Finalised').length} finalised`
          : activeTab === 'marking'
          ? `Evaluating ${selectedTeam.code} · Double-blind scoring rubric`
          : `Inspecting verified deliverables for ${selectedTeam.code}`
      }
      actions={
        <Button
          variant="outline"
          onClick={() => setShowRecusalModal(true)}
          className="text-xs"
        >
          <ShieldAlert className="h-4 w-4 text-amber-500" />
          <span>Declare Conflict of Interest</span>
        </Button>
      }
    >
      {notification && (
        <div
          className={`mb-6 flex items-center justify-between rounded-xl border p-4 text-sm ${
            notification.type === 'success'
              ? 'border-success/30 bg-success/10 text-success'
              : 'border-primary/30 bg-primary/10 text-primary'
          }`}
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4" />
            <span>{notification.text}</span>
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

      {/* Recusal Modal */}
      {showRecusal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-xl border border-border bg-card p-6 shadow-xl">
            <h3 className="font-display text-xl font-semibold text-foreground">
              Declare Conflict of Interest
            </h3>
            <p className="mt-2 text-xs text-muted-foreground">
              In accordance with Blind Evaluation rules, you must recuse from scoring{' '}
              <strong className="text-foreground">{selectedTeam.code}</strong> if you have an institutional or personal affiliation.
            </p>
            <textarea
              placeholder="Reason for recusal (e.g. Prior mentorship or direct institutional association)..."
              value={recusalReason}
              onChange={(e) => setRecusalReason(e.target.value)}
              className="mt-4 h-24 w-full rounded-lg border border-border bg-background p-3 text-xs outline-none focus:border-primary text-foreground"
            />
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setShowRecusalModal(false)}>
                Cancel
              </Button>
              <Button variant="danger" onClick={handleRecusal}>
                Confirm Recusal
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* --- TAB 1: ASSIGNED TEAMS LIST --- */}
      {activeTab === 'assigned' && (
        <Section title="Assigned Teams Roster (Blind Codes)">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase tracking-wider text-muted-foreground border-b border-border">
                <tr>
                  <th className="pb-3 font-medium">Blind Team Code</th>
                  <th className="pb-3 font-medium">Evaluation Status</th>
                  <th className="pb-3 font-medium">Assigned Score</th>
                  <th className="pb-3 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {teams.map((t) => (
                  <tr key={t.code} className="hover:bg-accent/40 transition-colors">
                    <td className="py-3.5 font-semibold text-foreground font-mono">{t.code}</td>
                    <td className="py-3.5">
                      <Badge
                        tone={
                          t.status === 'Finalised'
                            ? 'success'
                            : t.status === 'In progress'
                            ? 'warn'
                            : 'muted'
                        }
                      >
                        {t.status}
                      </Badge>
                    </td>
                    <td className="py-3.5 text-xs font-mono font-bold text-amber-500">
                      {t.score ? `${t.score} / ${maxScore}` : '—'}
                    </td>
                    <td className="py-3.5 text-right">
                      <Button
                        variant={t.code === selectedTeam.code ? 'primary' : 'outline'}
                        className="h-8 text-xs px-3"
                        onClick={() => {
                          handleSelectTeam(t);
                          setActiveTab('marking');
                        }}
                      >
                        {t.status === 'Finalised' ? 'Review Score' : 'Open Marking Sheet'}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      )}

      {/* --- TAB 2: MARKING SHEETS (DEFAULT) --- */}
      {activeTab === 'marking' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between border-b border-border/60 pb-3">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Evaluation Mode:</span>
              <div className="flex rounded-lg bg-secondary/80 p-0.5 border border-border/50">
                <button
                  type="button"
                  onClick={() => setMarkingView('grid')}
                  className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-all cursor-pointer ${
                    markingView === 'grid'
                      ? 'bg-card text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <Table className="h-3.5 w-3.5" />
                  <span>Spreadsheet Evaluation Grid</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMarkingView('detailed')}
                  className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-all cursor-pointer ${
                    markingView === 'detailed'
                      ? 'bg-card text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <Sliders className="h-3.5 w-3.5" />
                  <span>Single-Team Rubric</span>
                </button>
              </div>
            </div>
          </div>

          {markingView === 'grid' ? (
            <SpreadsheetScoringGrid
              onRecuseTeam={(teamCode) => {
                const found = teams.find((t) => t.code === teamCode);
                if (found) setSelectedTeam(found);
                setShowRecusalModal(true);
              }}
            />
          ) : (
            <div className="grid gap-6 xl:grid-cols-[18rem_1fr]">
          <Section title="Assigned Teams">
            <ul className="space-y-1.5">
              {teams.map((t) => (
                <li
                  key={t.code}
                  onClick={() => handleSelectTeam(t)}
                  className={`flex items-center justify-between rounded-lg px-3 py-2.5 text-sm cursor-pointer transition-colors ${
                    t.code === selectedTeam.code
                      ? 'bg-secondary font-semibold border border-border'
                      : 'hover:bg-muted text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <span className="font-semibold text-foreground font-mono">
                    {t.code}
                  </span>
                  <Badge
                    tone={
                      t.status === 'Finalised'
                        ? 'success'
                        : t.status === 'In progress'
                        ? 'warn'
                        : 'muted'
                    }
                  >
                    {t.status}
                  </Badge>
                </li>
              ))}
            </ul>
          </Section>

          <div className="space-y-6">
            <Section
              title={`Submission · ${selectedTeam.code}`}
              action={
                <Button
                  variant="outline"
                  onClick={() => window.open('/api/cases/download', '_blank')}
                  className="text-xs"
                >
                  <Eye className="h-4 w-4" />
                  <span>Open File</span>
                </Button>
              }
            >
              <div className="flex items-center gap-4 rounded-lg bg-muted p-4">
                <div className="rounded-lg bg-card p-3 text-primary shadow-sm">
                  <FileText className="h-6 w-6" />
                </div>
                <div>
                  <div className="font-semibold text-foreground">
                    Finance_R2_{selectedTeam.code}.pdf
                  </div>
                  <div className="text-xs text-muted-foreground">
                    Submitted 10:52 AM · 2.4 MB · SHA-256 Verified
                  </div>
                </div>
              </div>
            </Section>

            <Section title="Blind Marking Sheet">
              <div className="divide-y divide-border">
                {criteria.map((crit, idx) => (
                  <div
                    key={crit.name}
                    className="flex flex-wrap items-center justify-between gap-3 py-3.5 hover:bg-accent/20 transition-colors"
                  >
                    <div className="text-sm font-medium text-foreground">
                      {crit.name}{' '}
                      <span className="text-muted-foreground text-xs">/ {crit.max}</span>
                    </div>
                    <div className="flex gap-1.5">
                      {[1, 2, 3, 4, 5].map((score) => (
                        <button
                          key={score}
                          type="button"
                          onClick={() => handleScoreChange(idx, score)}
                          className={`h-9 w-9 rounded-lg text-sm font-semibold transition-all ${
                            score <= crit.score
                              ? 'bg-brand-gradient text-primary-foreground shadow-sm'
                              : 'border border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground'
                          }`}
                        >
                          {score}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>

              <textarea
                placeholder="Qualitative remarks & feedback for the team (blind)..."
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                className="mt-4 h-24 w-full rounded-lg border border-border bg-background p-3 text-sm outline-none focus:border-primary text-foreground placeholder:text-muted-foreground"
              />

              <div className="mt-5 flex flex-wrap items-center justify-between gap-4 pt-4 border-t border-border">
                <div className="text-sm text-muted-foreground">
                  Total Score:{' '}
                  <span className="font-display text-2xl font-bold text-amber-500">
                    {totalScore}
                  </span>{' '}
                  / {maxScore}
                </div>

                <div className="flex gap-2">
                  <Button variant="outline" onClick={handleSaveDraft}>
                    <Save className="h-4 w-4" />
                    <span>Save Draft</span>
                  </Button>
                  <Button variant="primary" onClick={handleFinalise}>
                    <Send className="h-4 w-4" />
                    <span>Finalise Score</span>
                  </Button>
                </div>
              </div>
            </Section>
          </div>
        </div>
      )}
    </div>
  )}

      {/* --- TAB 3: SUBMISSIONS INSPECTOR --- */}
      {activeTab === 'submissions' && (
        <div className="space-y-6">
          <Section title="Submission Artifact Inspection">
            <div className="rounded-xl border border-border bg-card p-6">
              <div className="flex items-start justify-between">
                <div className="flex items-center gap-4">
                  <div className="rounded-xl bg-primary/10 p-4 text-primary">
                    <FileText className="h-8 w-8" />
                  </div>
                  <div>
                    <h3 className="font-semibold text-foreground text-lg">
                      Finance_R2_{selectedTeam.code}.pdf
                    </h3>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Target Valuation Deck · Version 2 · Final Commit
                    </p>
                  </div>
                </div>
                <Button
                  variant="primary"
                  onClick={() => window.open('/api/cases/download', '_blank')}
                >
                  <Download className="h-4 w-4" />
                  <span>Download Deliverable</span>
                </Button>
              </div>

              <div className="mt-6 grid gap-4 sm:grid-cols-3 pt-6 border-t border-border text-xs">
                <div>
                  <span className="text-muted-foreground uppercase font-mono">File Size</span>
                  <div className="font-semibold text-foreground mt-1">2.41 MB (2,528,110 bytes)</div>
                </div>
                <div>
                  <span className="text-muted-foreground uppercase font-mono">SHA-256 Checksum</span>
                  <div className="font-mono text-muted-foreground mt-1 truncate">
                    9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08
                  </div>
                </div>
                <div>
                  <span className="text-muted-foreground uppercase font-mono">Promotion Status</span>
                  <div className="mt-1">
                    <Badge tone="success">S3 Quarantine Verified</Badge>
                  </div>
                </div>
              </div>
            </div>
          </Section>
        </div>
      )}
    </AppShell>
  );
}
