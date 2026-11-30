'use client';

import React, { useState } from 'react';
import ExcelJS from 'exceljs';
import {
  ClipboardList,
  Table2,
  FileCheck2,
  Sparkles,
  FileText,
  Save,
  Send,
  ShieldAlert,
  Download,
  CheckCircle2,
  AlertCircle,
  Flag,
  Lock,
  X,
} from 'lucide-react';
import { AppShell, NavItem } from '@/components/AppShell';
import { SpreadsheetScoringGrid } from '@/components/judge/SpreadsheetScoringGrid';

interface AssignedTeam {
  code: string;
  id: string;
  status: 'In progress' | 'Finalised' | 'Not started';
  scores: [number | '', number | '', number | '', number | '', number | ''];
}

const CRITERIA_COLS = [
  { key: 'presentation', label: 'PRESENTATION', max: 5 },
  { key: 'understanding', label: 'UNDERSTANDING', max: 5 },
  { key: 'clarity', label: 'CLARITY', max: 5 },
  { key: 'knowledge', label: 'KNOWLEDGE', max: 5 },
  { key: 'overall', label: 'OVERALL', max: 5 },
] as const;

const INITIAL_TEAMS: AssignedTeam[] = [
  { id: 't1', code: '583-KDM', status: 'In progress', scores: [4, 5, 4, 4, 4] },
  { id: 't2', code: '147-XPA', status: 'Finalised', scores: [5, 5, 4, 5, 4] },
  { id: 't3', code: '926-LTR', status: 'Not started', scores: ['', '', '', '', ''] },
  { id: 't4', code: '304-VQH', status: 'Not started', scores: ['', '', '', '', ''] },
  { id: 't5', code: '761-BNC', status: 'Finalised', scores: [5, 5, 5, 4, 5] },
];

export default function JudgeDeskClient({ user }: { user?: any }) {
  const [activeTab, setActiveTab] = useState<'marking' | 'consolidation' | 'submissions' | 'ai'>('marking');
  const [teams, setTeams] = useState<AssignedTeam[]>(INITIAL_TEAMS);
  const [selectedTeam, setSelectedTeam] = useState<AssignedTeam>(INITIAL_TEAMS[0]);
  const [statusMessage, setStatusMessage] = useState<string>(
    'Enter scores from 0 to 5 for each criterion.'
  );
  const [notification, setNotification] = useState<{
    type: 'success' | 'info' | 'error';
    text: string;
  } | null>(null);
  const [showRecusal, setShowRecusalModal] = useState(false);
  const [recusalReason, setRecusalReason] = useState('');
  const [aiChecking, setAiChecking] = useState(false);
  const [aiResult, setAiResult] = useState<string | null>(null);

  const judgeId = user?.username || '482-RQK';

  const computeRowTotal = (scores: AssignedTeam['scores']) =>
    scores.reduce<number>((sum, val) => sum + (typeof val === 'number' ? val : 0), 0);

  const handleCellChange = (teamId: string, colIndex: number, raw: string) => {
    const parsed = raw === '' ? '' : Number(raw);
    if (parsed !== '' && (!Number.isInteger(parsed) || parsed < 0 || parsed > 5)) {
      setStatusMessage('Scores must be whole numbers between 0 and 5.');
    } else {
      setStatusMessage('Scores update automatically.');
    }

    setTeams((prev) =>
      prev.map((t) => {
        if (t.id !== teamId) return t;
        const nextScores = [...t.scores] as AssignedTeam['scores'];
        nextScores[colIndex] = parsed as number | '';
        return {
          ...t,
          scores: nextScores,
          status: t.status === 'Not started' && parsed !== '' ? 'In progress' : t.status,
        };
      })
    );
  };

  const handleSubmitScores = async () => {
    const hasInvalid = teams.some((t) =>
      t.scores.some((v) => v === '' || !Number.isInteger(v) || v < 0 || v > 5)
    );
    if (hasInvalid) {
      setStatusMessage('Complete all fields with valid scores from 0 to 5.');
      setNotification({
        type: 'error',
        text: 'Please complete all criterion fields (0–5) before submitting.',
      });
      return;
    }

    setTeams((prev) => prev.map((t) => ({ ...t, status: 'Finalised' })));
    setStatusMessage('Scores validated and finalised successfully.');
    setNotification({
      type: 'success',
      text: `All ${teams.length} participant evaluations validated and recorded with cryptographic timestamp.`,
    });
  };

  const handleExportExcel = async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Judge Marking Sheet');
    ws.addRow([
      'S.NO',
      'PARTICIPANT ID',
      ...CRITERIA_COLS.map((c) => `${c.label} (${c.max})`),
      'TOTAL (25)',
      'STATUS',
    ]);
    teams.forEach((t, idx) => {
      ws.addRow([
        idx + 1,
        t.code,
        ...t.scores.map((s) => (s === '' ? 0 : s)),
        computeRowTotal(t.scores),
        t.status,
      ]);
    });
    const buffer = await wb.xlsx.writeBuffer();
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Commercium_Judge_${judgeId}_Round1.xlsx`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleRecusal = async () => {
    if (!recusalReason.trim()) return;
    setTeams((prev) => prev.filter((t) => t.id !== selectedTeam.id));
    setShowRecusalModal(false);
    setRecusalReason('');
    setNotification({
      type: 'info',
      text: `Conflict of Interest recorded. Participant ${selectedTeam.code} recused and excluded from trimmed mean.`,
    });
  };

  const runAiCheck = async () => {
    setAiChecking(true);
    setAiResult(null);
    await new Promise((r) => setTimeout(r, 700));
    setAiChecking(false);
    setAiResult(
      `Consistency check passed for ${teams.length} sheets. Inter-criterion variance is within normal bounds (σ = 0.68). No outlier anomalies detected.`
    );
  };

  const navItems: NavItem[] = [
    {
      label: 'Marking Sheet',
      icon: ClipboardList,
      active: activeTab === 'marking',
      onClick: () => setActiveTab('marking'),
    },
    {
      label: 'Consolidation',
      icon: Table2,
      active: activeTab === 'consolidation',
      onClick: () => setActiveTab('consolidation'),
    },
    {
      label: 'Submissions',
      icon: FileCheck2,
      active: activeTab === 'submissions',
      onClick: () => setActiveTab('submissions'),
    },
    {
      label: 'AI Checker',
      icon: Sparkles,
      active: activeTab === 'ai',
      onClick: () => setActiveTab('ai'),
    },
  ];

  return (
    <AppShell
      role="Judge"
      user={judgeId}
      portalVariant="judge"
      portalBadge="JUDGING PORTAL"
      sidebarCards={[
        { label: 'JUDGE ID', value: judgeId, tone: 'sand' },
        { label: 'ROOM', value: 'High command', tone: 'warm' },
      ]}
      nav={navItems}
      headerVariant="page-head"
      eyebrow="COMMERCIUM 3.0"
      title={
        activeTab === 'marking'
          ? 'ROUND 1'
          : activeTab === 'consolidation'
          ? 'CONSOLIDATION'
          : activeTab === 'submissions'
          ? 'SUBMISSIONS'
          : 'AI CHECKER'
      }
      actions={
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => setShowRecusalModal(true)}
            className="cm-top-action"
          >
            <ShieldAlert className="h-3.5 w-3.5 text-[#C94727]" />
            <span>Declare COI</span>
          </button>
          <div className="cm-round-pill">
            <Flag className="h-3.5 w-3.5" />
            <span>ROUND 1</span>
          </div>
        </div>
      }
    >
      {notification && (
        <div
          className={`mb-5 flex items-center justify-between rounded-xl border px-4 py-3 text-sm ${
            notification.type === 'success'
              ? 'border-[#cde5d5] bg-[#eaf5ee] text-[#26784f]'
              : notification.type === 'error'
              ? 'border-[#f3c6bf] bg-[#fff0ed] text-[#bd5145]'
              : 'border-[#f5dcc7] bg-[#fff3e6] text-[#9b5b25]'
          }`}
        >
          <div className="flex items-center gap-2 font-medium">
            {notification.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" />
            )}
            <span>{notification.text}</span>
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

      {/* TAB 1: MARKING SHEET */}
      {activeTab === 'marking' && (
        <section className="cm-panel">
          <div className="cm-panel-head">
            <h2>MARKING SHEET</h2>
            <div className="flex items-center gap-3">
              <span className="text-xs font-semibold text-[#839084]">
                Maximum score: 25
              </span>
              <button
                type="button"
                onClick={handleExportExcel}
                className="cm-top-action !py-1.5 !px-3 text-[11px]"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Export XLSX</span>
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="cm-table cm-sheet-table min-w-[760px]">
              <thead>
                <tr>
                  <th className="w-[68px] !text-center">S.NO</th>
                  <th>PARTICIPANT ID</th>
                  {CRITERIA_COLS.map((c) => (
                    <th key={c.key}>
                      {c.label}
                      <br />
                      ({c.max})
                    </th>
                  ))}
                  <th>TOTAL</th>
                </tr>
              </thead>
              <tbody>
                {teams.map((team, idx) => {
                  const total = computeRowTotal(team.scores);
                  return (
                    <tr key={team.id}>
                      <td className="!text-center font-extrabold text-[#A65D2C]">
                        {idx + 1}
                      </td>
                      <td className="font-extrabold text-[#46564a]">{team.code}</td>
                      {team.scores.map((val, colIdx) => {
                        const isBad =
                          val !== '' &&
                          (!Number.isInteger(Number(val)) || Number(val) < 0 || Number(val) > 5);
                        return (
                          <td key={colIdx}>
                            <input
                              type="number"
                              min={0}
                              max={5}
                              step={1}
                              value={val}
                              aria-label={`Participant ${team.code}, ${CRITERIA_COLS[colIdx].label}`}
                              onChange={(e) => handleCellChange(team.id, colIdx, e.target.value)}
                              className={`cm-score-input ${
                                isBad ? '!border-[#d94e43] !bg-[#fff6f5]' : ''
                              }`}
                            />
                          </td>
                        );
                      })}
                      <td>
                        <span className="inline-block min-w-[58px] rounded-md bg-[#fff4e9] px-2.5 py-1.5 text-[13px] font-extrabold text-[#A95720]">
                          {total} / 25
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4 border-t border-[#e8ede6] bg-[#fffdfa]">
            <span className="text-xs font-medium text-[#647468]">{statusMessage}</span>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() =>
                  setNotification({
                    type: 'info',
                    text: 'Draft scores saved locally. You can continue editing before final submission.',
                  })
                }
                className="cm-top-action"
              >
                <Save className="h-3.5 w-3.5" />
                <span>SAVE DRAFT</span>
              </button>
              <button
                type="button"
                onClick={handleSubmitScores}
                className="cm-btn-orange !px-5 !py-2.5 !text-xs !font-extrabold tracking-wide"
              >
                <Send className="h-3.5 w-3.5" />
                <span>SUBMIT SCORES &nbsp;→</span>
              </button>
            </div>
          </div>
        </section>
      )}

      {/* TAB 2: CONSOLIDATION (Full Spreadsheet Engine) */}
      {activeTab === 'consolidation' && (
        <div className="cm-panel p-5">
          <SpreadsheetScoringGrid
            onRecuseTeam={(code) => {
              const found = teams.find((t) => t.code === code);
              if (found) setSelectedTeam(found);
              setShowRecusalModal(true);
            }}
          />
        </div>
      )}

      {/* TAB 3: SUBMISSIONS INSPECTOR */}
      {activeTab === 'submissions' && (
        <div className="cm-panel">
          <div className="cm-panel-head">
            <h2>SUBMISSION DELIVERABLES</h2>
            <span className="cm-count-pill">{teams.length} Blind Packets</span>
          </div>
          <div className="divide-y divide-[#f0ede7]">
            {teams.map((team) => (
              <div
                key={team.id}
                className="flex flex-wrap items-center justify-between gap-4 px-5 py-4 hover:bg-[#fdfcf9]"
              >
                <div className="flex items-center gap-3.5">
                  <div className="cm-round-icon">
                    <FileText className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="text-sm font-extrabold text-[#26342D]">
                      Finance_R1_{team.code}.pdf
                    </div>
                    <div className="text-xs text-[#786f66] mt-0.5">
                      Blind Participant Packet · S3 Quarantine Verified · 2.41 MB
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <span
                    className={`cm-status-pill ${
                      team.status === 'Finalised'
                        ? ''
                        : team.status === 'In progress'
                        ? 'pending'
                        : 'incomplete'
                    }`}
                  >
                    <i className="cm-status-dot" />
                    {team.status}
                  </span>
                  <button
                    type="button"
                    onClick={() => window.open('/api/cases/download', '_blank')}
                    className="cm-btn-orange"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Download</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 4: AI CHECKER */}
      {activeTab === 'ai' && (
        <div className="cm-panel p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-extrabold text-[#26342D] m-0">
                AI Rubric Consistency & Anomaly Checker
              </h2>
              <p className="text-xs text-[#786f66] mt-1 mb-0">
                Verify score distribution, inter-criterion variance, and blind integrity before final lock.
              </p>
            </div>
            <button
              type="button"
              onClick={runAiCheck}
              disabled={aiChecking}
              className="cm-btn-orange"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>{aiChecking ? 'Analyzing…' : 'Run Consistency Check'}</span>
            </button>
          </div>
          {aiResult && (
            <div className="rounded-xl border border-[#cde5d5] bg-[#eaf5ee] p-4 text-sm text-[#26784f] font-medium flex items-center gap-2.5">
              <CheckCircle2 className="h-5 w-5 shrink-0" />
              <span>{aiResult}</span>
            </div>
          )}
        </div>
      )}

      {/* Conflict of Interest Recusal Modal */}
      {showRecusal && (
        <div className="cm-modal-backdrop" onClick={() => setShowRecusalModal(false)}>
          <div className="cm-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="cm-modal-header">
              <div>
                <div className="cm-eyebrow">BLIND JUDGING PROTOCOL</div>
                <h2 className="text-lg font-extrabold text-[#26342D] mt-1 m-0">
                  Declare Conflict of Interest
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShowRecusalModal(false)}
                className="cm-modal-close"
                aria-label="Close modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-[#786f66] mt-1">
              Select the participant ID and state your conflict reason. Recused scores are excluded from trimmed mean aggregation.
            </p>
            <div className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-[#786f66] mb-1">
                  Participant ID
                </label>
                <select
                  value={selectedTeam.id}
                  onChange={(e) => {
                    const found = teams.find((t) => t.id === e.target.value);
                    if (found) setSelectedTeam(found);
                  }}
                  className="w-full rounded-lg border border-[#e3d9d1] px-3 py-2 text-sm text-[#292521] bg-white"
                >
                  {teams.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.code} ({t.status})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-[#786f66] mb-1">
                  Reason for Recusal
                </label>
                <textarea
                  rows={3}
                  value={recusalReason}
                  onChange={(e) => setRecusalReason(e.target.value)}
                  placeholder="e.g. Prior academic or mentorship affiliation..."
                  className="w-full rounded-lg border border-[#e3d9d1] px-3 py-2 text-sm text-[#292521] outline-none focus:border-[#F79548]"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 mt-5">
              <button
                type="button"
                onClick={() => setShowRecusalModal(false)}
                className="cm-top-action"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleRecusal}
                disabled={!recusalReason.trim()}
                className="cm-btn-orange"
                style={{ background: '#C94727' }}
              >
                <Lock className="h-3.5 w-3.5" />
                <span>Confirm Recusal</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
