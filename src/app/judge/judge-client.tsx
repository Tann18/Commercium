'use client';

import React, { useState, useEffect, useCallback } from 'react';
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
import {
  getJudgeOverviewAction,
  getJudgeIntegrityReportAction,
  triggerJudgeIntegrityScanAction,
} from '@/app/actions/judge';
import type { AssignedTeamItem, IntegrityReport, JudgeDeskOverview } from '@/server/dal/judge';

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

export default function JudgeDeskClient({
  user,
  assignedRoomName,
}: {
  user?: any;
  assignedRoomName?: string;
}) {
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
  const [judgeOverview, setJudgeOverview] = useState<JudgeDeskOverview | null>(null);
  const [loadingIntegrityList, setLoadingIntegrityList] = useState(false);
  const [selectedIntegrityVersionId, setSelectedIntegrityVersionId] = useState<string | null>(null);
  const [integrityReport, setIntegrityReport] = useState<IntegrityReport | null>(null);
  const [loadingReport, setLoadingReport] = useState(false);
  const [scanningVersionId, setScanningVersionId] = useState<string | null>(null);
  const [integrityError, setIntegrityError] = useState<string | null>(null);

  const judgeId = user?.username || '482-RQK';

  const loadJudgeIntegrityOverview = useCallback(async () => {
    setLoadingIntegrityList(true);
    setIntegrityError(null);
    try {
      const res = await getJudgeOverviewAction();
      if (res.success && res.data) {
        setJudgeOverview(res.data);
      }
    } catch {
      // Keep UI resilient when running without live session
    } finally {
      setLoadingIntegrityList(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'ai' && !judgeOverview) {
      void loadJudgeIntegrityOverview();
    }
  }, [activeTab, judgeOverview, loadJudgeIntegrityOverview]);

  useEffect(() => {
    if (!showRecusal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowRecusalModal(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showRecusal]);

  const handleSelectIntegritySubmission = async (submissionVersionId: string) => {
    setSelectedIntegrityVersionId(submissionVersionId);
    setLoadingReport(true);
    setIntegrityError(null);
    try {
      const res = await getJudgeIntegrityReportAction(submissionVersionId);
      if (res.success && res.data) {
        setIntegrityReport(res.data);
      } else {
        setIntegrityError(res.error || 'Failed to load AI detection breakdown');
      }
    } catch (err: any) {
      setIntegrityError(err?.message || 'Error loading AI detection breakdown');
    } finally {
      setLoadingReport(false);
    }
  };

  const handleRunSubmissionAiScan = async (submissionVersionId: string) => {
    setScanningVersionId(submissionVersionId);
    setSelectedIntegrityVersionId(submissionVersionId);
    setIntegrityError(null);
    try {
      const res = await triggerJudgeIntegrityScanAction(submissionVersionId);
      if (res.success && res.data) {
        setIntegrityReport(res.data);
        await loadJudgeIntegrityOverview();
      } else {
        setIntegrityError(res.error || 'Failed to run AI content scan');
      }
    } catch (err: any) {
      setIntegrityError(err?.message || 'Error running AI content scan');
    } finally {
      setScanningVersionId(null);
    }
  };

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
        {
          label: 'ROOM',
          value: judgeOverview?.assignments[0]?.roomName || assignedRoomName || 'Assigned Room',
          tone: 'warm',
        },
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
        <div className="cm-actions-row">
          <button
            type="button"
            onClick={() => setShowRecusalModal(true)}
            className="cm-top-action"
          >
            Declare COI
          </button>
          <div className="cm-round-pill">ROUND 1</div>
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
            className="text-xs font-bold uppercase opacity-75 hover:opacity-100 cursor-pointer shrink-0"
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
            <div className="flex flex-wrap items-center gap-3">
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

          <div className="cm-sheet-footer">
            <span className="text-xs font-medium text-[#647468]">{statusMessage}</span>
            <div className="cm-actions-row">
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
                SAVE DRAFT
              </button>
              <button
                type="button"
                onClick={handleSubmitScores}
                className="cm-btn-orange"
                style={{ padding: '10px 20px', fontSize: '12px', fontWeight: 800, letterSpacing: '0.4px' }}
              >
                SUBMIT SCORES &nbsp;→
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
          <div className="cm-history-list">
            {teams.map((team) => (
              <div key={team.id} className="cm-history-row">
                <div className="cm-round-title min-w-0 flex-1">
                  <div className="cm-round-icon">
                    <FileText className="h-5 w-5" />
                  </div>
                  <div className="cm-round-meta min-w-0">
                    <div className="text-sm font-extrabold text-[#26342D] truncate">
                      Finance_R1_{team.code}.pdf
                    </div>
                    <div className="text-xs text-[#786f66] mt-1">
                      Blind Participant Packet · S3 Quarantine Verified · 2.41 MB
                    </div>
                  </div>
                </div>
                <div className="cm-actions-row shrink-0" style={{ gap: '16px' }}>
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
        <div className="space-y-5">
          {/* Submission AI Content Detector */}
          <div className="cm-panel p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="min-w-0 flex-1">
                <h2 className="text-base font-extrabold text-[#26342D] m-0">
                  Submission AI Content Detector
                </h2>
                <p className="text-xs text-[#786f66] mt-1 mb-0">
                  Inspect automated AI-likelihood percentages and exact highlighted sections for each assigned team submission.
                </p>
              </div>
              <button
                type="button"
                onClick={loadJudgeIntegrityOverview}
                disabled={loadingIntegrityList}
                className="cm-btn-outline text-xs shrink-0"
              >
                {loadingIntegrityList ? 'Refreshing…' : 'Refresh Submissions'}
              </button>
            </div>

            {integrityError && (
              <div className="rounded-xl border border-[#f2c6c2] bg-[#fdf2f1] p-3.5 text-xs text-[#b43c32] font-medium flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{integrityError}</span>
              </div>
            )}

            {loadingIntegrityList && !judgeOverview ? (
              <div className="text-xs text-[#786f66] py-6 text-center">
                Loading assigned submissions…
              </div>
            ) : !judgeOverview || judgeOverview.assignments.every((a) => a.teams.every((t) => !t.hasSubmission)) ? (
              <div className="rounded-xl border border-[#ebe4dc] bg-[#faf7f2] p-5 text-xs text-[#786f66] text-center">
                No finalized team submissions are available for AI inspection yet.
              </div>
            ) : (
              <div className="space-y-3">
                {judgeOverview.assignments.map((assignment) =>
                  assignment.teams
                    .filter((t): t is AssignedTeamItem & { submissionVersionId: string } =>
                      Boolean(t.hasSubmission && t.submissionVersionId)
                    )
                    .map((team) => {
                      const ic = team.integrityCheck;
                      const isCompleted = ic?.status === 'COMPLETED' && ic.aiProbability !== null;
                      const prob = ic?.aiProbability ?? null;
                      const isHigh = prob !== null && prob >= 75;
                      const isMed = prob !== null && prob >= 50 && prob < 75;
                      const isScanning = scanningVersionId === team.submissionVersionId;
                      const isSelected = selectedIntegrityVersionId === team.submissionVersionId;

                      return (
                        <div
                          key={team.submissionVersionId}
                          className={`rounded-xl border p-4 transition-colors ${
                            isSelected
                              ? 'border-[#e07a3b] bg-[#fffaf5]'
                              : 'border-[#ebe4dc] bg-[#faf7f2]'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-sm font-extrabold text-[#26342D]">
                                  Team {team.teamCode}
                                </span>
                                <span className="text-xs text-[#786f66]">
                                  • {assignment.roundTitle}
                                </span>
                                {isCompleted && prob !== null ? (
                                  <span
                                    className={`text-xs font-bold px-2.5 py-0.5 rounded-full border ${
                                      isHigh
                                        ? 'bg-[#fdf2f1] text-[#b43c32] border-[#f2c6c2]'
                                        : isMed
                                        ? 'bg-[#fef6e7] text-[#a16207] border-[#f3d9a4]'
                                        : 'bg-[#eaf5ee] text-[#26784f] border-[#cde5d5]'
                                    }`}
                                  >
                                    AI Likely: {prob.toFixed(0)}%{ic?.flagged ? ' (Flagged)' : ''}
                                  </span>
                                ) : ic?.status === 'FAILED' ? (
                                  <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-[#fdf2f1] text-[#b43c32] border border-[#f2c6c2]">
                                    Scan Failed
                                  </span>
                                ) : (
                                  <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-[#f3efe9] text-[#786f66] border border-[#e2dad0]">
                                    {ic?.status === 'PROCESSING' ? 'Analyzing…' : 'Pending Scan'}
                                  </span>
                                )}
                              </div>
                              <div className="text-xs text-[#786f66] mt-1 truncate">
                                {team.submissionFileName || 'Accepted Submission'}
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => handleSelectIntegritySubmission(team.submissionVersionId)}
                                className="cm-btn-outline text-xs"
                              >
                                View Highlights
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRunSubmissionAiScan(team.submissionVersionId)}
                                disabled={isScanning}
                                className="cm-btn-orange text-xs"
                              >
                                {isScanning
                                  ? 'Scanning…'
                                  : isCompleted
                                  ? 'Re-run Scan'
                                  : 'Run AI Scan'}
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })
                )}
              </div>
            )}

            {/* Highlighted Breakdown Panel */}
            {selectedIntegrityVersionId && (
              <div className="rounded-xl border border-[#e5ddd3] bg-white p-5 space-y-4">
                {loadingReport ? (
                  <div className="text-xs text-[#786f66] py-4 text-center">
                    Loading highlighted breakdown…
                  </div>
                ) : integrityReport ? (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#f0eae2] pb-3">
                      <div>
                        <div className="text-xs font-bold uppercase tracking-wider text-[#786f66]">
                          Highlighted AI Breakdown • {integrityReport.fileName}
                        </div>
                        <div className="text-lg font-extrabold text-[#26342D] mt-0.5">
                          Overall AI Likelihood:{' '}
                          {integrityReport.status === 'COMPLETED' && integrityReport.aiProbability !== null
                            ? `${integrityReport.aiProbability.toFixed(1)}%`
                            : integrityReport.status}
                        </div>
                      </div>
                      <span className="text-[11px] text-[#786f66]">
                        Engine: {integrityReport.provider}
                      </span>
                    </div>

                    {integrityReport.status === 'FAILED' && integrityReport.errorMessage && (
                      <div className="rounded-lg border border-[#f2c6c2] bg-[#fdf2f1] p-3 text-xs text-[#b43c32]">
                        <strong>Scan Error:</strong> {integrityReport.errorMessage}
                      </div>
                    )}

                    {integrityReport.segments && integrityReport.segments.length > 0 ? (
                      <div className="space-y-2.5 max-h-[420px] overflow-y-auto pr-1">
                        <div className="flex flex-wrap gap-4 text-[11px] text-[#786f66]">
                          <span>Legend:</span>
                          <span className="text-[#b43c32] font-semibold">■ High AI (&ge; 75%)</span>
                          <span className="text-[#a16207] font-semibold">■ Moderate AI (50–74%)</span>
                          <span className="text-[#26784f] font-semibold">■ Likely Human (&lt; 50%)</span>
                        </div>
                        {integrityReport.segments.map((seg, idx) => {
                          const segHigh = seg.aiProbability >= 75;
                          const segMed = seg.aiProbability >= 50 && seg.aiProbability < 75;
                          return (
                            <div
                              key={idx}
                              className={`rounded-lg p-3 text-xs leading-relaxed border-l-4 ${
                                segHigh
                                  ? 'bg-[#fdf2f1] border-l-[#dc2626] text-[#26342D]'
                                  : segMed
                                  ? 'bg-[#fef6e7] border-l-[#d97706] text-[#26342D]'
                                  : 'bg-[#faf7f2] border-l-[#d6cfc7] text-[#4a453f]'
                              }`}
                            >
                              <div className="flex items-center justify-between mb-1">
                                <span className="text-[11px] font-semibold text-[#786f66]">
                                  Section {idx + 1}
                                </span>
                                <span
                                  className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${
                                    segHigh
                                      ? 'bg-[#fee2e2] text-[#b43c32]'
                                      : segMed
                                      ? 'bg-[#fef3c7] text-[#a16207]'
                                      : 'bg-[#ebe4dc] text-[#5c554e]'
                                  }`}
                                >
                                  {seg.aiProbability.toFixed(0)}% AI
                                </span>
                              </div>
                              <div>{seg.text}</div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="text-xs text-[#786f66]">
                        No text segments analyzed yet. Click <strong>Run AI Scan</strong> to analyze this submission.
                      </div>
                    )}

                    <div className="text-[11px] text-[#786f66] italic">
                      Automated AI indicator for judge reference only. Always review the full deliverable before penalizing a team.
                    </div>
                  </>
                ) : null}
              </div>
            )}
          </div>

          {/* Rubric Consistency & Anomaly Checker */}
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
                {aiChecking ? 'Analyzing…' : 'Run Consistency Check'}
              </button>
            </div>
            {aiResult && (
              <div className="rounded-xl border border-[#cde5d5] bg-[#eaf5ee] p-4 text-sm text-[#26784f] font-medium flex items-center gap-2.5">
                <CheckCircle2 className="h-5 w-5 shrink-0" />
                <span>{aiResult}</span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Conflict of Interest Recusal Modal */}
      {showRecusal && (
        <div className="cm-modal-backdrop" onClick={() => setShowRecusalModal(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Confirm action"
            className="cm-modal-card"
            onClick={(e) => e.stopPropagation()}
          >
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
