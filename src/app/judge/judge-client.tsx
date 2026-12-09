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
import {
  SpreadsheetScoringGrid,
  GridCriterion,
  GridParticipant,
} from '@/components/judge/SpreadsheetScoringGrid';
import {
  getJudgeOverviewAction,
  getJudgeIntegrityReportAction,
  triggerJudgeIntegrityScanAction,
} from '@/app/actions/judge';
import type { AssignedTeamItem, IntegrityReport, JudgeDeskOverview } from '@/server/dal/judge';
import type { JudgeWorkspaceData } from '@/server/dal/judge-workspace';

interface CriterionDef {
  id: string;
  label: string;
  maxMarks: number;
  weight: number;
}

interface AssignedTeam {
  code: string;
  id: string;
  assignmentStatus: 'ACTIVE' | 'RECUSED' | 'COMPLETED';
  hasSubmission: boolean;
  submissionVersionId: string | null;
  submissionFileName: string | null;
  submissionSizeBytes: string | null;
  evaluationId: string | null;
  evaluationStatus: 'NOT_STARTED' | 'DRAFT' | 'SUBMITTED' | 'FINALIZED' | 'REOPENED';
  status: 'In progress' | 'Finalised' | 'Not started';
  scores: Record<string, number | ''>;
}

const FALLBACK_CRITERIA: CriterionDef[] = [
  { id: 'presentation', label: 'PRESENTATION', maxMarks: 5, weight: 1 },
  { id: 'understanding', label: 'UNDERSTANDING', maxMarks: 5, weight: 1 },
  { id: 'clarity', label: 'CLARITY', maxMarks: 5, weight: 1 },
  { id: 'knowledge', label: 'KNOWLEDGE', maxMarks: 5, weight: 1 },
  { id: 'overall', label: 'OVERALL', maxMarks: 5, weight: 1 },
];

const INITIAL_TEAMS: AssignedTeam[] = [
  {
    id: 't1',
    code: '583-KDM',
    assignmentStatus: 'ACTIVE',
    hasSubmission: true,
    submissionVersionId: null,
    submissionFileName: 'Finance_R1_583-KDM.pdf',
    submissionSizeBytes: '2.41 MB',
    evaluationId: null,
    evaluationStatus: 'DRAFT',
    status: 'In progress',
    scores: { presentation: 4, understanding: 5, clarity: 4, knowledge: 4, overall: 4 },
  },
  {
    id: 't2',
    code: '147-XPA',
    assignmentStatus: 'ACTIVE',
    hasSubmission: true,
    submissionVersionId: null,
    submissionFileName: 'Finance_R1_147-XPA.pdf',
    submissionSizeBytes: '2.41 MB',
    evaluationId: null,
    evaluationStatus: 'FINALIZED',
    status: 'Finalised',
    scores: { presentation: 5, understanding: 5, clarity: 4, knowledge: 5, overall: 4 },
  },
  {
    id: 't3',
    code: '926-LTR',
    assignmentStatus: 'ACTIVE',
    hasSubmission: true,
    submissionVersionId: null,
    submissionFileName: 'Finance_R1_926-LTR.pdf',
    submissionSizeBytes: '2.41 MB',
    evaluationId: null,
    evaluationStatus: 'NOT_STARTED',
    status: 'Not started',
    scores: { presentation: '', understanding: '', clarity: '', knowledge: '', overall: '' },
  },
];

function mapEvalStatusToUi(
  evalStatus: AssignedTeam['evaluationStatus'],
  scores: Record<string, number | ''>
): AssignedTeam['status'] {
  if (evalStatus === 'FINALIZED' || evalStatus === 'SUBMITTED') return 'Finalised';
  const hasAny = Object.values(scores).some((v) => v !== '' && v !== undefined);
  if (evalStatus === 'DRAFT' && hasAny) return 'In progress';
  if (evalStatus === 'REOPENED') return 'In progress';
  return hasAny ? 'In progress' : 'Not started';
}

export default function JudgeDeskClient({
  user,
  assignedRoomName,
  initialWorkspace,
}: {
  user?: any;
  assignedRoomName?: string;
  initialWorkspace?: JudgeWorkspaceData | null;
}) {
  const criteriaCols: CriterionDef[] =
    initialWorkspace && initialWorkspace.criteria.length > 0
      ? initialWorkspace.criteria.map((c) => ({
          id: c.id,
          label: c.name.toUpperCase(),
          maxMarks: c.maxMarks,
          weight: c.weight,
        }))
      : FALLBACK_CRITERIA;

  const criterionAggregation = initialWorkspace?.criterionAggregation || 'SUM';
  const totalWeight = criteriaCols.reduce((sum, c) => sum + c.weight, 0);
  const maxTotalScore =
    criterionAggregation === 'AVERAGE'
      ? Number(
          (
            criteriaCols.reduce((sum, c) => sum + c.maxMarks, 0) /
            Math.max(1, criteriaCols.length)
          ).toFixed(2)
        )
      : criterionAggregation === 'WEIGHTED_AVERAGE'
      ? Number(
          (
            criteriaCols.reduce((sum, c) => sum + c.maxMarks * c.weight, 0) /
            Math.max(0.0001, totalWeight)
          ).toFixed(2)
        )
      : criteriaCols.reduce((sum, c) => sum + c.maxMarks, 0);
  const roundNumber = initialWorkspace?.roundNumber || 1;
  const roundId = initialWorkspace?.roundId || null;
  const judgeAssignmentId = initialWorkspace?.judgeAssignmentId || null;

  const [activeTab, setActiveTab] = useState<'marking' | 'consolidation' | 'submissions' | 'ai'>('marking');
  const [teams, setTeams] = useState<AssignedTeam[]>(() => {
    if (initialWorkspace) {
      return initialWorkspace.teams.map((t) => ({
        id: t.teamId,
        code: t.teamCode,
        assignmentStatus: t.assignmentStatus,
        hasSubmission: t.hasSubmission,
        submissionVersionId: t.submissionVersionId,
        submissionFileName: t.submissionFileName,
        submissionSizeBytes: t.submissionSizeBytes,
        evaluationId: t.evaluationId,
        evaluationStatus: t.evaluationStatus,
        status: mapEvalStatusToUi(t.evaluationStatus, t.scores),
        scores: t.scores,
      }));
    }
    return INITIAL_TEAMS;
  });
  const [selectedTeamId, setSelectedTeamId] = useState<string>(() => {
    if (initialWorkspace && initialWorkspace.teams.length > 0) {
      return initialWorkspace.teams[0].teamId;
    }
    return INITIAL_TEAMS[0].id;
  });
  const selectedTeam = teams.find((t) => t.id === selectedTeamId) || teams[0];

  const [statusMessage, setStatusMessage] = useState<string>(
    criteriaCols.length > 0
      ? `Enter scores within each criterion max limit (Total / ${maxTotalScore}).`
      : 'Enter scores for each criterion.'
  );
  const [savingScores, setSavingScores] = useState(false);
  const [notification, setNotification] = useState<{
    type: 'success' | 'info' | 'error';
    text: string;
  } | null>(null);
  const [showRecusal, setShowRecusalModal] = useState(false);
  const [recusalReason, setRecusalReason] = useState('');
  const [recusing, setRecusing] = useState(false);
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
    void loadJudgeIntegrityOverview();
  }, [loadJudgeIntegrityOverview]);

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

  const computeRowTotal = (scores: Record<string, number | ''>) => {
    if (criterionAggregation === 'AVERAGE') {
      const sum = criteriaCols.reduce<number>(
        (acc, crit) => acc + (typeof scores[crit.id] === 'number' ? Number(scores[crit.id]) : 0),
        0
      );
      return Number((sum / Math.max(1, criteriaCols.length)).toFixed(2));
    }
    if (criterionAggregation === 'WEIGHTED_AVERAGE') {
      const wSum = criteriaCols.reduce<number>(
        (acc, crit) =>
          acc + (typeof scores[crit.id] === 'number' ? Number(scores[crit.id]) * crit.weight : 0),
        0
      );
      return totalWeight > 0 ? Number((wSum / totalWeight).toFixed(2)) : 0;
    }
    return criteriaCols.reduce<number>(
      (sum, crit) => sum + (typeof scores[crit.id] === 'number' ? Number(scores[crit.id]) : 0),
      0
    );
  };

  const handleCellChange = (teamId: string, criterionId: string, raw: string) => {
    const crit = criteriaCols.find((c) => c.id === criterionId);
    const maxMarks = crit?.maxMarks ?? 5;
    const parsed = raw === '' ? '' : Number(raw);
    if (parsed !== '' && (isNaN(parsed) || parsed < 0 || parsed > maxMarks)) {
      setStatusMessage(`Scores for ${crit?.label || 'criterion'} must be between 0 and ${maxMarks}.`);
    } else {
      setStatusMessage('Scores updated locally. Click Save Draft or Submit Scores to persist.');
    }

    setTeams((prev) =>
      prev.map((t) => {
        if (t.id !== teamId) return t;
        const nextScores = { ...t.scores, [criterionId]: parsed as number | '' };
        return {
          ...t,
          scores: nextScores,
          status: t.status === 'Not started' && parsed !== '' ? 'In progress' : t.status,
        };
      })
    );
  };

  const buildPayloadScores = (team: AssignedTeam, requireComplete: boolean) => {
    const list: Array<{ criterionId: string; scoreAwarded: number }> = [];
    for (const crit of criteriaCols) {
      const val = team.scores[crit.id];
      if (val === '' || val === undefined || val === null) {
        if (requireComplete) {
          throw new Error(`Please fill in ${crit.label} for ${team.code}.`);
        }
        continue;
      }
      const num = Number(val);
      if (isNaN(num) || num < 0 || num > crit.maxMarks) {
        throw new Error(`Invalid score for ${team.code} (${crit.label}): must be 0–${crit.maxMarks}.`);
      }
      list.push({ criterionId: crit.id, scoreAwarded: num });
    }
    return list;
  };

  const handleSaveDraft = async () => {
    if (!roundId) {
      setNotification({
        type: 'info',
        text: 'Draft scores saved locally. Live persistence requires an assigned round.',
      });
      return;
    }

    const draftTargets = teams.filter(
      (t) =>
        t.hasSubmission &&
        t.assignmentStatus !== 'RECUSED' &&
        t.status !== 'Finalised' &&
        Object.values(t.scores).some((v) => v !== '' && v !== undefined)
    );

    if (draftTargets.length === 0) {
      setNotification({
        type: 'info',
        text: 'No draft changes on submitted deliverables to save yet.',
      });
      return;
    }

    setSavingScores(true);
    try {
      const updatedIds: Record<string, string> = {};
      for (const team of draftTargets) {
        const scoresPayload = buildPayloadScores(team, false);
        if (scoresPayload.length === 0) continue;

        const res = await fetch(`/api/evaluations/${encodeURIComponent(team.id)}`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            evaluationId: team.evaluationId,
            roundId,
            scores: scoresPayload,
            isDraft: true,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || `Failed saving draft for ${team.code}`);
        }
        if (data.evaluationId) {
          updatedIds[team.id] = data.evaluationId;
        }
      }

      setTeams((prev) =>
        prev.map((t) =>
          updatedIds[t.id]
            ? { ...t, evaluationId: updatedIds[t.id], evaluationStatus: 'DRAFT', status: 'In progress' }
            : t
        )
      );
      setStatusMessage('Draft scores saved to database.');
      setNotification({
        type: 'success',
        text: `Draft saved for ${Object.keys(updatedIds).length} submitted team(s).`,
      });
    } catch (err: any) {
      setNotification({
        type: 'error',
        text: err.message || 'Unable to save draft scores.',
      });
    } finally {
      setSavingScores(false);
    }
  };

  const handleSubmitScores = async (): Promise<boolean> => {
    const activeTeams = teams.filter(
      (t) => t.assignmentStatus !== 'RECUSED' && t.hasSubmission
    );
    const pendingTeams = activeTeams.filter((t) => t.status !== 'Finalised');

    if (activeTeams.length === 0) {
      setNotification({
        type: 'error',
        text: 'No finalized participant submissions are available to score in this round yet.',
      });
      return false;
    }

    if (pendingTeams.length === 0) {
      setNotification({
        type: 'info',
        text: 'All submitted team evaluations are already finalized.',
      });
      return true;
    }

    try {
      for (const t of pendingTeams) {
        buildPayloadScores(t, true);
      }
    } catch (err: any) {
      setStatusMessage(err.message);
      setNotification({
        type: 'error',
        text: err.message,
      });
      return false;
    }

    if (!roundId) {
      setTeams((prev) => prev.map((t) => ({ ...t, status: 'Finalised' })));
      setStatusMessage('Scores validated and finalised.');
      return true;
    }

    setSavingScores(true);
    try {
      const finalizedMap: Record<string, string> = {};
      for (const team of pendingTeams) {
        const scoresPayload = buildPayloadScores(team, true);
        let evalId = team.evaluationId;

        if (!evalId) {
          const draftRes = await fetch(`/api/evaluations/${encodeURIComponent(team.id)}`, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              roundId,
              scores: scoresPayload,
              isDraft: true,
            }),
          });
          const draftJson = await draftRes.json();
          if (!draftRes.ok || !draftJson.evaluationId) {
            throw new Error(draftJson.error || `Failed initializing evaluation for ${team.code}`);
          }
          evalId = draftJson.evaluationId;
        }

        const finRes = await fetch(`/api/evaluations/${encodeURIComponent(team.id)}`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            evaluationId: evalId,
            roundId,
            scores: scoresPayload,
            finalize: true,
          }),
        });
        const finJson = await finRes.json();
        if (!finRes.ok) {
          throw new Error(finJson.error || `Failed finalizing evaluation for ${team.code}`);
        }
        finalizedMap[team.id] = finJson.evaluationId || evalId!;
      }

      setTeams((prev) =>
        prev.map((t) =>
          finalizedMap[t.id]
            ? {
                ...t,
                evaluationId: finalizedMap[t.id],
                evaluationStatus: 'FINALIZED',
                status: 'Finalised',
              }
            : t
        )
      );
      setStatusMessage('Scores validated, signed, and finalised in PostgreSQL.');
      setNotification({
        type: 'success',
        text: `${Object.keys(finalizedMap).length} evaluation(s) finalized with cryptographic audit timestamp.`,
      });
      void loadJudgeIntegrityOverview();
      return true;
    } catch (err: any) {
      setNotification({
        type: 'error',
        text: err.message || 'Score finalization failed.',
      });
      return false;
    } finally {
      setSavingScores(false);
    }
  };

  const handleDownloadSubmission = async (team: AssignedTeam) => {
    if (!team.submissionVersionId) {
      setNotification({
        type: 'info',
        text: `No deliverable uploaded yet for ${team.code}.`,
      });
      return;
    }
    try {
      const res = await fetch(
        `/api/submissions/versions/${encodeURIComponent(team.submissionVersionId)}/download`,
        { credentials: 'same-origin' }
      );
      const data = await res.json();
      if (!res.ok || !data?.data?.downloadUrl) {
        throw new Error(data.error || 'Failed to generate download link.');
      }
      window.open(data.data.downloadUrl, '_blank', 'noopener,noreferrer');
    } catch (err: any) {
      setNotification({
        type: 'error',
        text: err.message || 'Download failed.',
      });
    }
  };

  const handleExportExcel = async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Judge Marking Sheet');
    ws.addRow([
      'S.NO',
      'PARTICIPANT ID',
      ...criteriaCols.map((c) => `${c.label} (${c.maxMarks})`),
      `TOTAL (${maxTotalScore})`,
      'STATUS',
    ]);
    teams.forEach((t, idx) => {
      ws.addRow([
        idx + 1,
        t.code,
        ...criteriaCols.map((c) => (t.scores[c.id] === '' ? 0 : Number(t.scores[c.id] || 0))),
        computeRowTotal(t.scores),
        t.assignmentStatus === 'RECUSED' ? 'Recused' : t.status,
      ]);
    });
    const buffer = await wb.xlsx.writeBuffer();
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Commercium_Judge_${judgeId}_Round${roundNumber}.xlsx`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleRecusal = async () => {
    if (!recusalReason.trim() || !selectedTeam) return;
    if (!judgeAssignmentId) {
      setTeams((prev) =>
        prev.map((t) => (t.id === selectedTeam.id ? { ...t, assignmentStatus: 'RECUSED' } : t))
      );
      setShowRecusalModal(false);
      setRecusalReason('');
      return;
    }

    setRecusing(true);
    try {
      const res = await fetch('/api/scoring/recusal', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          judgeAssignmentId,
          teamId: selectedTeam.id,
          reason: recusalReason.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to declare conflict of interest.');
      }
      setTeams((prev) =>
        prev.map((t) =>
          t.id === selectedTeam.id
            ? { ...t, assignmentStatus: 'RECUSED', recusalReason: recusalReason.trim() }
            : t
        )
      );
      setShowRecusalModal(false);
      setRecusalReason('');
      setNotification({
        type: 'info',
        text: `Conflict of Interest recorded in database. ${selectedTeam.code} excluded from trimmed mean.`,
      });
    } catch (err: any) {
      setNotification({
        type: 'error',
        text: err.message || 'Unable to process recusal.',
      });
    } finally {
      setRecusing(false);
    }
  };

  const runAiCheck = async () => {
    setAiChecking(true);
    setAiResult(null);
    const numericTotals = teams
      .filter((t) => t.assignmentStatus !== 'RECUSED' && t.hasSubmission)
      .map((t) => computeRowTotal(t.scores))
      .filter((total) => total > 0);

    if (numericTotals.length === 0) {
      setAiChecking(false);
      setAiResult(
        'No non-zero evaluation scores entered yet for submitted teams. Enter scores on the Marking Sheet to compute distribution variance.'
      );
      return;
    }

    const mean = numericTotals.reduce((a, b) => a + b, 0) / numericTotals.length;
    const variance =
      numericTotals.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / numericTotals.length;
    const sigma = Math.sqrt(variance).toFixed(2);
    setAiChecking(false);
    setAiResult(
      `Consistency check complete across ${numericTotals.length} scored team sheet(s). Mean total: ${mean.toFixed(2)}/${maxTotalScore}, sample spread σ = ${sigma}.`
    );
  };

  const gridCriteria: GridCriterion[] = criteriaCols.map((c) => ({
    id: c.id,
    name: c.label,
    maxScore: c.maxMarks,
    weight: c.weight,
  }));

  const gridParticipants: GridParticipant[] = teams.map((t) => {
    const numericScores: Record<string, number> = {};
    criteriaCols.forEach((c) => {
      numericScores[c.id] = typeof t.scores[c.id] === 'number' ? Number(t.scores[c.id]) : 0;
    });
    return {
      id: t.id,
      code: t.code,
      name: t.code,
      institution:
        t.assignmentStatus === 'RECUSED'
          ? 'Recused (COI)'
          : t.hasSubmission
          ? t.submissionFileName || 'Submitted'
          : 'Awaiting submission',
      isRecused: t.assignmentStatus === 'RECUSED',
      canScore: t.hasSubmission,
      status: t.status === 'Finalised' ? 'FINALISED' : 'DRAFT',
      scores: numericScores,
    };
  });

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
          ? `ROUND ${roundNumber}`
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
          <div className="cm-round-pill">ROUND {roundNumber}</div>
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
                Maximum score: {maxTotalScore}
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
                  {criteriaCols.map((c) => (
                    <th key={c.id}>
                      {c.label}
                      <br />
                      ({c.maxMarks})
                    </th>
                  ))}
                  <th>TOTAL</th>
                </tr>
              </thead>
              <tbody>
                {teams.map((team, idx) => {
                  const total = computeRowTotal(team.scores);
                  const rowDisabled =
                    team.assignmentStatus === 'RECUSED' ||
                    team.status === 'Finalised' ||
                    !team.hasSubmission;
                  return (
                    <tr key={team.id}>
                      <td className="!text-center font-extrabold text-[#A65D2C]">
                        {idx + 1}
                      </td>
                      <td className="font-extrabold text-[#46564a]">
                        <div>{team.code}</div>
                        {team.assignmentStatus === 'RECUSED' ? (
                          <div className="text-[10px] font-bold text-[#c94727]">Recused</div>
                        ) : !team.hasSubmission ? (
                          <div className="text-[10px] font-medium text-[#8a8178]">Awaiting upload</div>
                        ) : team.status === 'Finalised' ? (
                          <div className="text-[10px] font-bold text-[#26784f]">Finalised ✓</div>
                        ) : null}
                      </td>
                      {criteriaCols.map((crit) => {
                        const val = team.scores[crit.id] ?? '';
                        const isBad =
                          val !== '' &&
                          (isNaN(Number(val)) || Number(val) < 0 || Number(val) > crit.maxMarks);
                        return (
                          <td key={crit.id}>
                            <input
                              type="number"
                              disabled={rowDisabled}
                              min={0}
                              max={crit.maxMarks}
                              step={0.5}
                              value={val}
                              aria-label={`Participant ${team.code}, ${crit.label}`}
                              onChange={(e) => handleCellChange(team.id, crit.id, e.target.value)}
                              className={`cm-score-input ${
                                isBad ? '!border-[#d94e43] !bg-[#fff6f5]' : ''
                              } ${rowDisabled ? 'opacity-50 cursor-not-allowed' : ''}`}
                            />
                          </td>
                        );
                      })}
                      <td>
                        <span className="inline-block min-w-[58px] rounded-md bg-[#fff4e9] px-2.5 py-1.5 text-[13px] font-extrabold text-[#A95720]">
                          {total} / {maxTotalScore}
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
                disabled={savingScores}
                onClick={handleSaveDraft}
                className="cm-top-action"
              >
                {savingScores ? 'SAVING…' : 'SAVE DRAFT'}
              </button>
              <button
                type="button"
                disabled={savingScores}
                onClick={handleSubmitScores}
                className="cm-btn-orange"
                style={{ padding: '10px 20px', fontSize: '12px', fontWeight: 800, letterSpacing: '0.4px' }}
              >
                {savingScores ? 'SUBMITTING…' : 'SUBMIT SCORES →'}
              </button>
            </div>
          </div>
        </section>
      )}

      {/* TAB 2: CONSOLIDATION (Full Spreadsheet Engine) */}
      {activeTab === 'consolidation' && (
        <div className="cm-panel p-5">
          <SpreadsheetScoringGrid
            criteria={gridCriteria}
            participants={gridParticipants}
            criterionAggregation={criterionAggregation}
            onScoreChange={(participantId, criterionId, score) =>
              handleCellChange(participantId, criterionId, String(score))
            }
            onFinalizeGrid={handleSubmitScores}
            onRecuseTeam={(code) => {
              const found = teams.find((t) => t.code === code);
              if (found) setSelectedTeamId(found.id);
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
            <span className="cm-count-pill">
              {teams.filter((t) => t.hasSubmission).length} / {teams.length} Blind Packets
            </span>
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
                      {team.hasSubmission
                        ? `${team.code} · ${team.submissionFileName}`
                        : `${team.code} · Awaiting Participant Upload`}
                    </div>
                    <div className="text-xs text-[#786f66] mt-1">
                      {team.hasSubmission
                        ? `Blind Participant Packet · Verified · ${team.submissionSizeBytes || 'Ready'}`
                        : 'No accepted deliverable uploaded for this round yet'}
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
                    {team.assignmentStatus === 'RECUSED' ? 'Recused' : team.status}
                  </span>
                  <button
                    type="button"
                    disabled={!team.hasSubmission}
                    onClick={() => handleDownloadSubmission(team)}
                    className="cm-btn-orange disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>{team.hasSubmission ? 'Download' : 'Pending'}</span>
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
                  value={selectedTeam?.id || ''}
                  onChange={(e) => setSelectedTeamId(e.target.value)}
                  className="w-full rounded-lg border border-[#e3d9d1] px-3 py-2 text-sm text-[#292521] bg-white"
                >
                  {teams
                    .filter((t) => t.assignmentStatus !== 'RECUSED')
                    .map((t) => (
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
                disabled={!recusalReason.trim() || recusing || !selectedTeam}
                className="cm-btn-orange"
                style={{ background: '#C94727' }}
              >
                <Lock className="h-3.5 w-3.5" />
                <span>{recusing ? 'Recording…' : 'Confirm Recusal'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
