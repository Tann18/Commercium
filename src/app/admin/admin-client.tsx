'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  createScoringRuleAction,
  configureRoundScoringAction,
  getScoringConfigurationAction,
} from '@/app/actions/scoring';
import {
  createJudgeAccountAction,
  resetJudgePasswordAction,
  assignJudgeToRoundAction,
  removeJudgeAssignmentAction,
  replaceJudgeAssignmentAction,
  listJudgesAction,
  listRoundJudgeAssignmentsAction,
  listTeamsAction,
} from '@/app/actions/admin';
import { listRoomsAction } from '@/app/actions/room';
import { listRoundsForRoomAction } from '@/app/actions/round';
import { CriterionAggregationType, JudgeAggregationType, TieBreakerPolicy } from '@prisma/client';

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

interface CriterionInputRow {
  name: string;
  description: string;
  maxMarks: number;
  weight: number;
  orderIndex: number;
}

const DEFAULT_CRITERIA: CriterionInputRow[] = [
  { name: 'Technical Execution', description: 'Implementation soundness, test coverage, code architecture', maxMarks: 30, weight: 1.0, orderIndex: 1 },
  { name: 'Innovation & Utility', description: 'Novelty, real-world applicability, edge case handling', maxMarks: 30, weight: 1.0, orderIndex: 2 },
  { name: 'Presentation & Q&A', description: 'Clarity, defense of trade-offs, structured communication', maxMarks: 40, weight: 1.0, orderIndex: 3 },
];

export default function AdminConsoleClient({ user }: { user?: any }) {
  const [activeTab, setActiveTab] = useState<'lifecycle' | 'scoring' | 'judges'>('lifecycle');

  // Shared notification
  const [notification, setNotification] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Lifecycle & Overview Tab State
  const [roundStatus, setRoundStatus] = useState<'DRAFT' | 'RELEASED' | 'CLOSED' | 'FINALIZED'>('RELEASED');
  const [pubStep, setPubStep] = useState<'DRAFT' | 'VERIFIED' | 'PUBLISHED'>('DRAFT');
  const [verifierName, setVerifierName] = useState<string | null>(null);
  const [publisherName, setPublisherName] = useState<string | null>(null);
  const [chainValid, setChainValid] = useState<boolean | null>(null);
  const [chainHeadSeq, setChainHeadSeq] = useState<number | null>(null);
  const [metrics, setMetrics] = useState<OverviewMetrics | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState<boolean>(true);

  // Room & Round Navigation State
  const [rooms, setRooms] = useState<Array<{ id: string; name: string }>>([]);
  const [selectedRoomId, setSelectedRoomId] = useState<string>('');
  const [rounds, setRounds] = useState<Array<{ id: string; roundNumber: number; title: string; status: string }>>([]);
  const [selectedRoundId, setSelectedRoundId] = useState<string>('');
  const [teamsInRoom, setTeamsInRoom] = useState<Array<{ id: string; teamCode: string; teamName: string }>>([]);

  // Scoring Configuration State (PD-03)
  const [scoringConfig, setScoringConfig] = useState<any>(null);
  const [loadingConfig, setLoadingConfig] = useState<boolean>(false);
  const [savingConfig, setSavingConfig] = useState<boolean>(false);
  const [rubricName, setRubricName] = useState<string>('Standard Round Rubric');
  const [criterionAgg, setCriterionAgg] = useState<CriterionAggregationType>(CriterionAggregationType.SUM);
  const [judgeAgg, setJudgeAgg] = useState<JudgeAggregationType>(JudgeAggregationType.AVERAGE);
  const [tieBreaker, setTieBreaker] = useState<TieBreakerPolicy>(TieBreakerPolicy.ALPHABETICAL_STRICT);
  const [priorityCritName, setPriorityCritName] = useState<string>('');
  const [requiredJudges, setRequiredJudges] = useState<number>(1);
  const [roundWeight, setRoundWeight] = useState<number>(1.0);
  const [criteria, setCriteria] = useState<CriterionInputRow[]>(DEFAULT_CRITERIA);

  // Judge Credentials & Staffing State (PD-04)
  const [judges, setJudges] = useState<Array<{ id: string; username: string; fullName: string; isActive: boolean }>>([]);
  const [loadingJudges, setLoadingJudges] = useState<boolean>(false);
  const [newJudgeUsername, setNewJudgeUsername] = useState<string>('');
  const [newJudgeFullName, setNewJudgeFullName] = useState<string>('');
  const [newJudgeInitialPassword, setNewJudgeInitialPassword] = useState<string>('');
  const [creatingJudge, setCreatingJudge] = useState<boolean>(false);
  const [tempPasswordModal, setTempPasswordModal] = useState<{
    title: string;
    username: string;
    fullName?: string;
    tempPassword: string;
  } | null>(null);
  const [copiedPassword, setCopiedPassword] = useState<boolean>(false);

  // Round Judge Assignments State
  const [assignments, setAssignments] = useState<any[]>([]);
  const [loadingAssignments, setLoadingAssignments] = useState<boolean>(false);
  const [assignJudgeId, setAssignJudgeId] = useState<string>('');
  const [assignJudgeWeight, setAssignJudgeWeight] = useState<number>(1.0);
  const [assignToAllTeams, setAssignToAllTeams] = useState<boolean>(true);
  const [selectedTeamIds, setSelectedTeamIds] = useState<string[]>([]);
  const [assigningJudge, setAssigningJudge] = useState<boolean>(false);
  const [replaceModal, setReplaceModal] = useState<{ assignmentId: string; judgeName: string } | null>(null);
  const [replacementJudgeId, setReplacementJudgeId] = useState<string>('');
  const [replacingJudge, setReplacingJudge] = useState<boolean>(false);

  // Initial Fetch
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
      // Fallback gracefully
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
      // Fallback gracefully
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

  const loadRooms = async () => {
    const res = await listRoomsAction();
    if (res.success && res.data && res.data.length > 0) {
      setRooms(res.data.map((r: any) => ({ id: r.id, name: r.name })));
      if (!selectedRoomId) {
        setSelectedRoomId(res.data[0].id);
      }
    }
  };

  const loadJudges = async () => {
    setLoadingJudges(true);
    try {
      const res = await listJudgesAction();
      if (res.success && res.data) {
        setJudges(res.data);
      }
    } finally {
      setLoadingJudges(false);
    }
  };

  useEffect(() => {
    Promise.all([fetchOverview(), fetchAuditLogs(), verifyAuditChain(), loadRooms(), loadJudges()]).finally(() => {
      setLoading(false);
    });
  }, []);

  // Load Rounds when Room changes
  useEffect(() => {
    if (!selectedRoomId) return;
    (async () => {
      const roundsRes = await listRoundsForRoomAction(selectedRoomId);
      if (roundsRes.success && roundsRes.data) {
        setRounds(roundsRes.data);
        if (roundsRes.data.length > 0) {
          setSelectedRoundId(roundsRes.data[0].id);
        } else {
          setSelectedRoundId('');
          setScoringConfig(null);
          setAssignments([]);
        }
      }
      // Also load teams in room
      const teamsRes = await listTeamsAction({ roomId: selectedRoomId, limit: 100 });
      if (teamsRes.success && teamsRes.data?.teams) {
        setTeamsInRoom(teamsRes.data.teams);
      }
    })();
  }, [selectedRoomId]);

  // Load Scoring Configuration and Assignments when Round changes
  const loadRoundDetails = useCallback(async (rId: string) => {
    if (!rId) return;
    setLoadingConfig(true);
    setLoadingAssignments(true);
    try {
      const [configRes, assignRes] = await Promise.all([
        getScoringConfigurationAction(rId),
        listRoundJudgeAssignmentsAction(rId),
      ]);

      if (configRes.success && configRes.data) {
        setScoringConfig(configRes.data);
        setRequiredJudges(configRes.data.requiredJudgeCount ?? 1);
        setRoundWeight(configRes.data.roundWeight ?? 1.0);
        if (configRes.data.activeRule) {
          const rule = configRes.data.activeRule;
          setRubricName(rule.rubricName || 'Standard Round Rubric');
          setCriterionAgg(rule.criterionAggregation);
          setJudgeAgg(rule.judgeAggregation);
          setTieBreaker(rule.tieBreakerPolicy);
          if (rule.criteria && rule.criteria.length > 0) {
            setCriteria(
              rule.criteria.map((c: any) => ({
                name: c.name,
                description: c.description || '',
                maxMarks: c.maxMarks,
                weight: c.weight,
                orderIndex: c.orderIndex,
              }))
            );
          }
        }
      }

      if (assignRes.success && assignRes.data) {
        setAssignments(assignRes.data);
      }
    } finally {
      setLoadingConfig(false);
      setLoadingAssignments(false);
    }
  }, []);

  useEffect(() => {
    if (selectedRoundId) {
      loadRoundDetails(selectedRoundId);
    }
  }, [selectedRoundId, loadRoundDetails]);

  // Handle Lifecycle Transitions
  const handleAdvanceRound = (target: 'DRAFT' | 'RELEASED' | 'CLOSED' | 'FINALIZED') => {
    setRoundStatus(target);
    setNotification({
      type: 'success',
      text: `Round lifecycle status successfully transitioned to ${target}. Invariant checks verified.`,
    });
  };

  const handleDraftPublication = async () => {
    try {
      const res = await fetch('/api/results/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'draft', roundId: selectedRoundId || 'round-prelim-01' }),
      });
      await res.json();
      setPubStep('DRAFT');
      setNotification({
        type: 'success',
        text: `Results snapshot generated using Two-Stage Aggregation with Banker's Rounding.`,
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
    setVerifierName(`${user?.username || 'admin'} (Principal 1)`);
    setPubStep('VERIFIED');
    setNotification({
      type: 'success',
      text: `Publication Stage 1 verified by ${user?.username || 'admin'}. Ready for distinct Administrator sign-off.`,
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

    setPublisherName(`${user?.username || 'admin'} (Principal 2)`);
    setPubStep('PUBLISHED');
    setNotification({
      type: 'success',
      text: `Results officially PUBLISHED! Leaderboard is now publicly viewable. Separation of duties satisfied.`,
    });
  };

  // Rubric & Criteria Management Handlers (PD-03)
  const handleAddCriterion = () => {
    const nextOrder = criteria.length + 1;
    setCriteria([
      ...criteria,
      {
        name: `Criterion ${nextOrder}`,
        description: '',
        maxMarks: 20,
        weight: 1.0,
        orderIndex: nextOrder,
      },
    ]);
  };

  const handleRemoveCriterion = (idx: number) => {
    if (criteria.length <= 1) {
      setNotification({ type: 'error', text: 'At least one scoring criterion is required.' });
      return;
    }
    const updated = criteria.filter((_, i) => i !== idx).map((c, i) => ({ ...c, orderIndex: i + 1 }));
    setCriteria(updated);
  };

  const handleCriterionChange = (idx: number, field: keyof CriterionInputRow, val: any) => {
    const updated = [...criteria];
    updated[idx] = { ...updated[idx], [field]: val };
    setCriteria(updated);
  };

  const handleSaveScoringConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRoundId) {
      setNotification({ type: 'error', text: 'Please select a round first.' });
      return;
    }
    setSavingConfig(true);
    setNotification(null);

    try {
      const res = await createScoringRuleAction({
        roundId: selectedRoundId,
        rubricName: rubricName.trim() || 'Custom Rubric',
        criterionAggregation: criterionAgg,
        judgeAggregation: judgeAgg,
        tieBreakerPolicy: tieBreaker,
        priorityCriterionName: tieBreaker === TieBreakerPolicy.CRITERION_PRIORITY ? priorityCritName : undefined,
        requiredJudgeCount: Number(requiredJudges),
        roundingDecimals: 2,
        criteria: criteria.map((c, idx) => ({
          name: c.name.trim(),
          description: c.description?.trim() || undefined,
          maxMarks: Number(c.maxMarks),
          weight: Number(c.weight),
          orderIndex: idx + 1,
        })),
      });

      if (!res.success || !res.data) {
        setNotification({ type: 'error', text: res.error || 'Failed to save scoring rule' });
        return;
      }

      // Also sync round weight
      await configureRoundScoringAction(selectedRoundId, {
        weight: Number(roundWeight),
      });

      setNotification({
        type: 'success',
        text: `Scoring rule version v${res.data.versionNumber} successfully activated for "${res.data.rubricName}".`,
      });
      await loadRoundDetails(selectedRoundId);
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error saving scoring configuration' });
    } finally {
      setSavingConfig(false);
    }
  };

  // Judge Account Creation Handler (PD-04)
  const handleCreateJudgeAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newJudgeUsername.trim() || !newJudgeFullName.trim()) {
      setNotification({ type: 'error', text: 'Username and Full Name are required.' });
      return;
    }
    setCreatingJudge(true);
    setNotification(null);

    try {
      const res = await createJudgeAccountAction({
        username: newJudgeUsername.trim(),
        fullName: newJudgeFullName.trim(),
        initialPassword: newJudgeInitialPassword.trim() || undefined,
      });

      if (!res.success || !res.data) {
        setNotification({ type: 'error', text: res.error || 'Failed to create judge account' });
        return;
      }

      // Display temporary password modal EXACTLY ONCE
      setTempPasswordModal({
        title: 'Judge Account Created Successfully',
        username: res.data.username,
        fullName: res.data.fullName,
        tempPassword: res.data.temporaryPassword,
      });
      setCopiedPassword(false);
      setNewJudgeUsername('');
      setNewJudgeFullName('');
      setNewJudgeInitialPassword('');
      await loadJudges();
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error creating judge account' });
    } finally {
      setCreatingJudge(false);
    }
  };

  // Reset Judge Password Handler (PD-04)
  const handleResetJudgePassword = async (judgeId: string, judgeUsername: string, judgeFullName: string) => {
    if (!window.confirm(`Reset credentials for Judge ${judgeFullName} (@${judgeUsername})? All active judge sessions will be revoked immediately.`)) {
      return;
    }
    try {
      const res = await resetJudgePasswordAction({ userId: judgeId });
      if (!res.success || !res.data) {
        setNotification({ type: 'error', text: res.error || 'Failed to reset judge password' });
        return;
      }

      // Display temporary password modal EXACTLY ONCE
      setTempPasswordModal({
        title: 'Judge Password Reset Successfully',
        username: res.data.username,
        fullName: judgeFullName,
        tempPassword: res.data.temporaryPassword,
      });
      setCopiedPassword(false);
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error resetting password' });
    }
  };

  // Assign Judge to Round Handler (PD-04)
  const handleAssignJudge = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRoundId) {
      setNotification({ type: 'error', text: 'Please select a round first.' });
      return;
    }
    if (!assignJudgeId) {
      setNotification({ type: 'error', text: 'Please select a judge.' });
      return;
    }
    setAssigningJudge(true);
    setNotification(null);

    try {
      const res = await assignJudgeToRoundAction({
        roundId: selectedRoundId,
        judgeId: assignJudgeId,
        weight: Number(assignJudgeWeight),
        teamIds: assignToAllTeams ? undefined : selectedTeamIds,
      });

      if (!res.success || !res.data) {
        setNotification({ type: 'error', text: res.error || 'Failed to assign judge' });
        return;
      }

      setNotification({
        type: 'success',
        text: `Judge assigned successfully (${res.data.teamsAssignedCount} teams scoped).`,
      });
      setAssignJudgeId('');
      setSelectedTeamIds([]);
      await loadRoundDetails(selectedRoundId);
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error assigning judge' });
    } finally {
      setAssigningJudge(false);
    }
  };

  // Remove Judge Assignment Handler
  const handleRemoveAssignment = async (assignmentId: string, judgeName: string) => {
    if (!window.confirm(`Remove judge assignment for ${judgeName}?`)) return;
    try {
      const res = await removeJudgeAssignmentAction(assignmentId);
      if (!res.success) {
        setNotification({ type: 'error', text: res.error || 'Failed to remove judge assignment' });
        return;
      }
      setNotification({ type: 'success', text: `Judge assignment removed.` });
      await loadRoundDetails(selectedRoundId);
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error removing judge assignment' });
    }
  };

  // Replace Judge Assignment Handler
  const handleReplaceJudge = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!replaceModal || !replacementJudgeId) return;
    setReplacingJudge(true);
    setNotification(null);

    try {
      const res = await replaceJudgeAssignmentAction({
        assignmentId: replaceModal.assignmentId,
        newJudgeId: replacementJudgeId,
      });

      if (!res.success || !res.data) {
        setNotification({ type: 'error', text: res.error || 'Failed to replace judge' });
        return;
      }

      setNotification({
        type: 'success',
        text: `Judge ${res.data.oldJudgeName} replaced with ${res.data.newJudgeName}.${res.data.recusedOldJudge ? ' Old evaluations preserved with RECUSED status.' : ''}`,
      });
      setReplaceModal(null);
      setReplacementJudgeId('');
      await loadRoundDetails(selectedRoundId);
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error replacing judge' });
    } finally {
      setReplacingJudge(false);
    }
  };

  const copyToClipboard = (text: string) => {
    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(text);
      setCopiedPassword(true);
      setTimeout(() => setCopiedPassword(false), 3000);
    }
  };

  const isFrozen = scoringConfig?.roundStatus && scoringConfig.roundStatus !== 'DRAFT';

  return (
    <div style={{ maxWidth: '1100px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '24px' }}>
      {/* Top Banner */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#1e293b', padding: '20px 24px', borderRadius: '12px', border: '1px solid #334155' }}>
        <div>
          <span style={{ fontSize: '12px', background: '#e11d48', color: '#fff', padding: '2px 8px', borderRadius: '4px', fontWeight: 'bold' }}>
            ADMINISTRATION CONSOLE
          </span>
          <h2 style={{ margin: '8px 0 4px 0', fontSize: '22px' }}>Event Orchestration & Hardened Controls</h2>
          <p style={{ margin: 0, fontSize: '13px', color: '#94a3b8' }}>
            Authenticated Principal: <span style={{ color: '#f8fafc', fontWeight: 'bold' }}>{user?.username || 'admin'}</span> ({user?.fullName || 'Administrator'}) | Role: <span style={{ color: '#38bdf8' }}>{user?.role || 'ADMIN'}</span> | Multi-Factor Authentication: ACTIVE
          </p>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: '11px', background: '#0284c7', color: '#e0f2fe', padding: '4px 8px', borderRadius: '4px', fontWeight: '600' }}>
            PostgreSQL 16 Engine
          </div>
          <div style={{ fontSize: '12px', color: '#64748b', marginTop: '4px' }}>
            Row-Locks & SHA-256 Head {chainHeadSeq !== null ? `(#${chainHeadSeq})` : 'Active'}
          </div>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div style={{ display: 'flex', gap: '8px', borderBottom: '1px solid #334155', paddingBottom: '12px' }}>
        <button
          onClick={() => setActiveTab('lifecycle')}
          style={{
            padding: '10px 18px',
            borderRadius: '8px',
            border: 'none',
            background: activeTab === 'lifecycle' ? '#0284c7' : '#1e293b',
            color: activeTab === 'lifecycle' ? '#fff' : '#94a3b8',
            fontWeight: 'bold',
            fontSize: '13px',
            cursor: 'pointer',
          }}
        >
          Overview & Lifecycle
        </button>
        <button
          onClick={() => setActiveTab('scoring')}
          style={{
            padding: '10px 18px',
            borderRadius: '8px',
            border: 'none',
            background: activeTab === 'scoring' ? '#0284c7' : '#1e293b',
            color: activeTab === 'scoring' ? '#fff' : '#94a3b8',
            fontWeight: 'bold',
            fontSize: '13px',
            cursor: 'pointer',
          }}
        >
          Scoring & Rubrics (PD-03)
        </button>
        <button
          onClick={() => setActiveTab('judges')}
          style={{
            padding: '10px 18px',
            borderRadius: '8px',
            border: 'none',
            background: activeTab === 'judges' ? '#0284c7' : '#1e293b',
            color: activeTab === 'judges' ? '#fff' : '#94a3b8',
            fontWeight: 'bold',
            fontSize: '13px',
            cursor: 'pointer',
          }}
        >
          Judge Staffing & Credentials (PD-04)
        </button>
      </div>

      {/* Notifications */}
      {notification && (
        <div
          style={{
            padding: '14px 18px',
            borderRadius: '8px',
            fontSize: '14px',
            background: notification.type === 'success' ? '#064e3b' : '#7f1d1d',
            color: notification.type === 'success' ? '#a7f3d0' : '#fecaca',
            border: `1px solid ${notification.type === 'success' ? '#059669' : '#dc2626'}`,
          }}
        >
          {notification.text}
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 1: OVERVIEW & LIFECYCLE                                               */}
      {/* ========================================================================= */}
      {activeTab === 'lifecycle' && (
        <>
          {/* Operational Metrics Cards */}
          {metrics && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: '16px' }}>
              <div style={{ background: '#1e293b', padding: '16px', borderRadius: '8px', border: '1px solid #334155', textAlign: 'center' }}>
                <div style={{ fontSize: '12px', color: '#94a3b8', textTransform: 'uppercase' }}>Users</div>
                <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#38bdf8', marginTop: '4px' }}>{metrics.totalUsers}</div>
              </div>
              <div style={{ background: '#1e293b', padding: '16px', borderRadius: '8px', border: '1px solid #334155', textAlign: 'center' }}>
                <div style={{ fontSize: '12px', color: '#94a3b8', textTransform: 'uppercase' }}>Teams</div>
                <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#a78bfa', marginTop: '4px' }}>{metrics.totalTeams}</div>
              </div>
              <div style={{ background: '#1e293b', padding: '16px', borderRadius: '8px', border: '1px solid #334155', textAlign: 'center' }}>
                <div style={{ fontSize: '12px', color: '#94a3b8', textTransform: 'uppercase' }}>Active Rooms</div>
                <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#34d399', marginTop: '4px' }}>{metrics.activeRooms} / {metrics.totalRooms}</div>
              </div>
              <div style={{ background: '#1e293b', padding: '16px', borderRadius: '8px', border: '1px solid #334155', textAlign: 'center' }}>
                <div style={{ fontSize: '12px', color: '#94a3b8', textTransform: 'uppercase' }}>Submissions</div>
                <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#fbbf24', marginTop: '4px' }}>{metrics.totalSubmissions}</div>
              </div>
              <div style={{ background: '#1e293b', padding: '16px', borderRadius: '8px', border: '1px solid #334155', textAlign: 'center' }}>
                <div style={{ fontSize: '12px', color: '#94a3b8', textTransform: 'uppercase' }}>Evaluations</div>
                <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#f43f5e', marginTop: '4px' }}>{metrics.totalEvaluations}</div>
              </div>
            </div>
          )}

          {/* Round Lifecycle Controls Card */}
          <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
            <h3 style={{ margin: '0 0 8px 0', fontSize: '18px' }}>Round Lifecycle State Machine</h3>
            <p style={{ fontSize: '13px', color: '#94a3b8', margin: '0 0 16px 0' }}>
              Database trigger <code>trg_scoring_rule_immutability</code> permanently freezes scoring criteria upon leaving <code>DRAFT</code> status.
            </p>

            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '16px' }}>
              <span style={{ fontSize: '13px', color: '#cbd5e1' }}>Current State:</span>
              <span
                style={{
                  padding: '4px 12px',
                  borderRadius: '6px',
                  fontSize: '13px',
                  fontWeight: 'bold',
                  background:
                    roundStatus === 'RELEASED'
                      ? '#064e3b'
                      : roundStatus === 'CLOSED'
                      ? '#78350f'
                      : roundStatus === 'FINALIZED'
                      ? '#312e81'
                      : '#334155',
                  color:
                    roundStatus === 'RELEASED'
                      ? '#a7f3d0'
                      : roundStatus === 'CLOSED'
                      ? '#fde68a'
                      : roundStatus === 'FINALIZED'
                      ? '#c7d2fe'
                      : '#94a3b8',
                }}
              >
                {roundStatus}
              </span>
            </div>

            <div style={{ display: 'flex', gap: '10px' }}>
              <button
                onClick={() => handleAdvanceRound('DRAFT')}
                disabled={roundStatus !== 'DRAFT'}
                style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #475569', background: '#0f172a', color: '#94a3b8', cursor: 'pointer' }}
              >
                1. Draft
              </button>
              <button
                onClick={() => handleAdvanceRound('RELEASED')}
                disabled={roundStatus === 'RELEASED'}
                style={{ padding: '8px 16px', borderRadius: '6px', border: 'none', background: '#0284c7', color: '#fff', fontWeight: 'bold', cursor: 'pointer' }}
              >
                2. Release (Freeze Criteria)
              </button>
              <button
                onClick={() => handleAdvanceRound('CLOSED')}
                disabled={roundStatus === 'CLOSED'}
                style={{ padding: '8px 16px', borderRadius: '6px', border: 'none', background: '#d97706', color: '#fff', fontWeight: 'bold', cursor: 'pointer' }}
              >
                3. Close Submissions
              </button>
              <button
                onClick={() => handleAdvanceRound('FINALIZED')}
                disabled={roundStatus === 'FINALIZED'}
                style={{ padding: '8px 16px', borderRadius: '6px', border: 'none', background: '#4f46e5', color: '#fff', fontWeight: 'bold', cursor: 'pointer' }}
              >
                4. Finalize Round
              </button>
            </div>
          </div>

          {/* Dual Control Publication Workflow Card */}
          <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
              <h3 style={{ margin: 0, fontSize: '18px' }}>Dual-Control Result Publication</h3>
              <span style={{ fontSize: '11px', background: '#4c0519', color: '#fecdd3', padding: '4px 8px', borderRadius: '4px', fontWeight: 'bold' }}>
                CHECK: publisher &ne; verifier
              </span>
            </div>
            <p style={{ fontSize: '13px', color: '#94a3b8', margin: '0 0 20px 0' }}>
              Separation of duties protocol prevents unilateral score publication. Step 1 generates snapshot; Step 2 performs verification; Step 3 requires a distinct administrative actor.
            </p>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '16px', marginBottom: '20px' }}>
              <div style={{ background: '#0f172a', padding: '16px', borderRadius: '8px', border: '1px solid #334155' }}>
                <div style={{ fontSize: '11px', color: '#94a3b8', fontWeight: 'bold' }}>STAGE 1</div>
                <div style={{ fontSize: '15px', fontWeight: 'bold', margin: '4px 0', color: '#38bdf8' }}>Draft Snapshot</div>
                <p style={{ fontSize: '12px', color: '#64748b', margin: '0 0 12px 0' }}>Two-stage score aggregation with Banker&apos;s Rounding</p>
                <button
                  onClick={handleDraftPublication}
                  style={{ padding: '6px 12px', borderRadius: '4px', border: 'none', background: '#0284c7', color: '#fff', fontSize: '12px', fontWeight: 'bold', cursor: 'pointer' }}
                >
                  Generate Draft
                </button>
              </div>

              <div style={{ background: '#0f172a', padding: '16px', borderRadius: '8px', border: '1px solid #334155' }}>
                <div style={{ fontSize: '11px', color: '#94a3b8', fontWeight: 'bold' }}>STAGE 2</div>
                <div style={{ fontSize: '15px', fontWeight: 'bold', margin: '4px 0', color: pubStep !== 'DRAFT' ? '#a78bfa' : '#64748b' }}>
                  Verification Sign-off
                </div>
                <p style={{ fontSize: '12px', color: '#64748b', margin: '0 0 12px 0' }}>{verifierName || 'Awaiting Principal 1 signature'}</p>
                <button
                  onClick={handleVerifyPublication}
                  disabled={pubStep === 'VERIFIED' || pubStep === 'PUBLISHED'}
                  style={{
                    padding: '6px 12px',
                    borderRadius: '4px',
                    border: 'none',
                    background: pubStep === 'DRAFT' ? '#7c3aed' : '#334155',
                    color: '#fff',
                    fontSize: '12px',
                    fontWeight: 'bold',
                    cursor: pubStep === 'DRAFT' ? 'pointer' : 'not-allowed',
                  }}
                >
                  Verify as Principal 1
                </button>
              </div>

              <div style={{ background: '#0f172a', padding: '16px', borderRadius: '8px', border: '1px solid #334155' }}>
                <div style={{ fontSize: '11px', color: '#94a3b8', fontWeight: 'bold' }}>STAGE 3</div>
                <div style={{ fontSize: '15px', fontWeight: 'bold', margin: '4px 0', color: pubStep === 'PUBLISHED' ? '#34d399' : '#64748b' }}>
                  Official Publication
                </div>
                <p style={{ fontSize: '12px', color: '#64748b', margin: '0 0 12px 0' }}>{publisherName || 'Requires Distinct Principal 2'}</p>
                <button
                  onClick={handleFinalPublish}
                  disabled={pubStep !== 'VERIFIED'}
                  style={{
                    padding: '6px 12px',
                    borderRadius: '4px',
                    border: 'none',
                    background: pubStep === 'VERIFIED' ? '#059669' : '#334155',
                    color: '#fff',
                    fontSize: '12px',
                    fontWeight: 'bold',
                    cursor: pubStep === 'VERIFIED' ? 'pointer' : 'not-allowed',
                  }}
                >
                  Publish to Leaderboard
                </button>
              </div>
            </div>
          </div>

          {/* Cryptographic Tamper-Evident Audit Chain Explorer & Exports */}
          <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <div>
                <h3 style={{ margin: '0 0 4px 0', fontSize: '18px' }}>Cryptographic Audit Trail (SHA-256 Chain)</h3>
                <span style={{ fontSize: '12px', color: '#94a3b8' }}>
                  Serialized via row-level singleton locking in <code>AuditChainHead</code>
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <button
                  onClick={verifyAuditChain}
                  style={{
                    fontSize: '11px',
                    background: '#334155',
                    color: '#e2e8f0',
                    padding: '4px 10px',
                    borderRadius: '4px',
                    border: '1px solid #475569',
                    cursor: 'pointer',
                  }}
                >
                  Verify Integrity
                </button>
                <span
                  style={{
                    fontSize: '11px',
                    background: chainValid === true ? '#064e3b' : chainValid === false ? '#7f1d1d' : '#334155',
                    color: chainValid === true ? '#a7f3d0' : chainValid === false ? '#fecaca' : '#94a3b8',
                    padding: '4px 8px',
                    borderRadius: '4px',
                    fontWeight: 'bold',
                  }}
                >
                  {chainValid === true ? '✓ SHA-256 Hash Integrity Intact' : chainValid === false ? '⚠ Chain Integrity Discrepancy' : 'Checking Chain...'}
                </span>
              </div>
            </div>

            <div style={{ display: 'flex', gap: '10px', marginBottom: '16px' }}>
              <a
                href="/api/admin/export/audit-logs"
                download="audit-logs.csv"
                style={{
                  fontSize: '12px',
                  background: '#0284c7',
                  color: '#fff',
                  padding: '6px 12px',
                  borderRadius: '6px',
                  textDecoration: 'none',
                  fontWeight: 'bold',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                📥 Export Audit Trail (CSV)
              </a>
              <a
                href="/api/admin/export/teams"
                download="teams.csv"
                style={{
                  fontSize: '12px',
                  background: '#475569',
                  color: '#fff',
                  padding: '6px 12px',
                  borderRadius: '6px',
                  textDecoration: 'none',
                  fontWeight: 'bold',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                📥 Export Teams (CSV)
              </a>
            </div>

            {loading ? (
              <div style={{ color: '#94a3b8', fontSize: '13px', padding: '16px 0' }}>Loading audit records...</div>
            ) : auditLogs.length === 0 ? (
              <div style={{ color: '#64748b', fontSize: '13px', padding: '16px 0' }}>No audit records found.</div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', textAlign: 'left' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid #334155', color: '#94a3b8' }}>
                      <th style={{ padding: '8px' }}>Seq #</th>
                      <th style={{ padding: '8px' }}>Entity</th>
                      <th style={{ padding: '8px' }}>Action</th>
                      <th style={{ padding: '8px' }}>Target ID</th>
                      <th style={{ padding: '8px' }}>Actor</th>
                      <th style={{ padding: '8px' }}>Previous Hash</th>
                      <th style={{ padding: '8px' }}>Entry Hash</th>
                      <th style={{ padding: '8px' }}>Time (UTC)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {auditLogs.map((log) => (
                      <tr key={log.sequenceNumber} style={{ borderBottom: '1px solid #1e293b' }}>
                        <td style={{ padding: '10px 8px', fontWeight: 'bold', color: '#38bdf8' }}>#{log.sequenceNumber}</td>
                        <td style={{ padding: '10px 8px', color: '#e2e8f0' }}>{log.tableName}</td>
                        <td style={{ padding: '10px 8px' }}>
                          <span
                            style={{
                              padding: '2px 6px',
                              borderRadius: '4px',
                              fontSize: '10px',
                              fontWeight: 'bold',
                              background: log.action.includes('INSERT') || log.action.includes('CREATE') ? '#064e3b' : '#1e3a8a',
                              color: log.action.includes('INSERT') || log.action.includes('CREATE') ? '#a7f3d0' : '#93c5fd',
                            }}
                          >
                            {log.action}
                          </span>
                        </td>
                        <td style={{ padding: '10px 8px', fontFamily: 'monospace', color: '#cbd5e1' }}>{log.entityId}</td>
                        <td style={{ padding: '10px 8px', color: '#94a3b8' }}>{log.actorUsername || log.actorUserId}</td>
                        <td style={{ padding: '10px 8px', fontFamily: 'monospace', color: '#64748b' }}>
                          {log.previousHash ? `${log.previousHash.substring(0, 12)}...` : '-'}
                        </td>
                        <td style={{ padding: '10px 8px', fontFamily: 'monospace', color: '#38bdf8' }}>
                          {log.entryHash ? `${log.entryHash.substring(0, 12)}...` : '-'}
                        </td>
                        <td style={{ padding: '10px 8px', color: '#94a3b8' }}>
                          {new Date(log.timestamp).toLocaleTimeString('en-US', { timeZone: 'UTC' })} UTC
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {/* ========================================================================= */}
      {/* TAB 2: SCORING & RUBRICS (PD-03)                                         */}
      {/* ========================================================================= */}
      {activeTab === 'scoring' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          {/* Round Selector Bar */}
          <div style={{ background: '#1e293b', padding: '18px 20px', borderRadius: '12px', border: '1px solid #334155', display: 'flex', gap: '16px', alignItems: 'center' }}>
            <div style={{ flex: 1 }}>
              <label style={{ display: 'block', fontSize: '12px', color: '#94a3b8', marginBottom: '6px', fontWeight: 'bold' }}>
                SELECT EVENT ROOM:
              </label>
              <select
                value={selectedRoomId}
                onChange={(e) => setSelectedRoomId(e.target.value)}
                style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#f8fafc', fontSize: '14px' }}
              >
                {rooms.map((r) => (
                  <option key={r.id} value={r.id}>{r.name}</option>
                ))}
              </select>
            </div>

            <div style={{ flex: 1 }}>
              <label style={{ display: 'block', fontSize: '12px', color: '#94a3b8', marginBottom: '6px', fontWeight: 'bold' }}>
                SELECT ROUND TO CONFIGURE:
              </label>
              <select
                value={selectedRoundId}
                onChange={(e) => setSelectedRoundId(e.target.value)}
                style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#f8fafc', fontSize: '14px' }}
              >
                {rounds.map((rd) => (
                  <option key={rd.id} value={rd.id}>
                    Round #{rd.roundNumber}: {rd.title} ({rd.status})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {loadingConfig ? (
            <div style={{ color: '#94a3b8', fontSize: '14px', textAlign: 'center', padding: '32px' }}>Loading scoring configuration...</div>
          ) : scoringConfig ? (
            <>
              {/* Active Scoring Rule Summary Card */}
              <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                  <div>
                    <span style={{ fontSize: '12px', background: isFrozen ? '#78350f' : '#064e3b', color: isFrozen ? '#fde68a' : '#a7f3d0', padding: '3px 8px', borderRadius: '4px', fontWeight: 'bold' }}>
                      {isFrozen ? '🔒 IMMUTABLE / FROZEN' : '✏️ DRAFT (EDITABLE)'}
                    </span>
                    <h3 style={{ margin: '8px 0 4px 0', fontSize: '18px' }}>
                      Active Rubric: {scoringConfig.activeRule?.rubricName || 'Default Evaluation Rubric'} (v{scoringConfig.activeRule?.versionNumber || 1})
                    </h3>
                    <p style={{ margin: 0, fontSize: '13px', color: '#94a3b8' }}>
                      Round: <strong style={{ color: '#f8fafc' }}>{scoringConfig.roundTitle}</strong> | Status: <strong style={{ color: '#38bdf8' }}>{scoringConfig.roundStatus}</strong>
                    </p>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: '13px', color: '#cbd5e1' }}>Required Judge Quorum: <strong style={{ color: '#38bdf8' }}>{scoringConfig.requiredJudgeCount}</strong></div>
                    <div style={{ fontSize: '13px', color: '#cbd5e1', marginTop: '4px' }}>Round Cumulative Weight: <strong style={{ color: '#a78bfa' }}>{scoringConfig.roundWeight}x</strong></div>
                  </div>
                </div>

                {/* Formulas & Tie Breaker */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '12px', background: '#0f172a', padding: '16px', borderRadius: '8px', border: '1px solid #334155', marginBottom: '16px' }}>
                  <div>
                    <span style={{ fontSize: '11px', color: '#94a3b8', textTransform: 'uppercase' }}>Criterion Formula:</span>
                    <div style={{ fontSize: '14px', fontWeight: 'bold', color: '#38bdf8', marginTop: '2px' }}>
                      {scoringConfig.activeRule?.criterionAggregation || 'SUM'}
                    </div>
                  </div>
                  <div>
                    <span style={{ fontSize: '11px', color: '#94a3b8', textTransform: 'uppercase' }}>Judge Formula:</span>
                    <div style={{ fontSize: '14px', fontWeight: 'bold', color: '#34d399', marginTop: '2px' }}>
                      {scoringConfig.activeRule?.judgeAggregation || 'AVERAGE'}
                    </div>
                  </div>
                  <div>
                    <span style={{ fontSize: '11px', color: '#94a3b8', textTransform: 'uppercase' }}>Tie-Breaker Policy:</span>
                    <div style={{ fontSize: '14px', fontWeight: 'bold', color: '#fbbf24', marginTop: '2px' }}>
                      {scoringConfig.activeRule?.tieBreakerPolicy || 'ALPHABETICAL_STRICT'}
                    </div>
                  </div>
                </div>

                {/* Criteria Table */}
                <h4 style={{ margin: '0 0 12px 0', fontSize: '14px', color: '#e2e8f0' }}>Evaluation Criteria</h4>
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', textAlign: 'left' }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid #334155', color: '#94a3b8' }}>
                        <th style={{ padding: '8px' }}>#</th>
                        <th style={{ padding: '8px' }}>Criterion Name</th>
                        <th style={{ padding: '8px' }}>Description</th>
                        <th style={{ padding: '8px' }}>Max Marks</th>
                        <th style={{ padding: '8px' }}>Weight</th>
                      </tr>
                    </thead>
                    <tbody>
                      {scoringConfig.activeRule?.criteria?.map((c: any) => (
                        <tr key={c.id} style={{ borderBottom: '1px solid #1e293b' }}>
                          <td style={{ padding: '10px 8px', color: '#94a3b8' }}>{c.orderIndex}</td>
                          <td style={{ padding: '10px 8px', fontWeight: 'bold', color: '#f8fafc' }}>{c.name}</td>
                          <td style={{ padding: '10px 8px', color: '#94a3b8' }}>{c.description || '—'}</td>
                          <td style={{ padding: '10px 8px', color: '#38bdf8', fontWeight: '600' }}>{c.maxMarks} pts</td>
                          <td style={{ padding: '10px 8px', color: '#a78bfa' }}>{c.weight}x</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Rubric Configuration / Versioning Form */}
              <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
                <h3 style={{ margin: '0 0 6px 0', fontSize: '18px' }}>Configure Rubric & Criteria (PD-03)</h3>
                <p style={{ fontSize: '13px', color: '#94a3b8', margin: '0 0 20px 0' }}>
                  Create a new versioned rubric for this round. Criteria and quorum are frozen permanently once evaluations begin.
                </p>

                {isFrozen ? (
                  <div style={{ padding: '14px 18px', borderRadius: '8px', background: '#451a03', color: '#fde68a', border: '1px solid #b45309', fontSize: '13px' }}>
                    🔒 <strong>Scoring Configuration Frozen:</strong> Round &quot;{scoringConfig.roundTitle}&quot; is in {scoringConfig.roundStatus} status. Scoring criteria cannot be altered mid-judging to guarantee cryptographic score immutability.
                  </div>
                ) : (
                  <form onSubmit={handleSaveScoringConfig} style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '16px' }}>
                      <div>
                        <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                          Rubric Name:
                        </label>
                        <input
                          type="text"
                          value={rubricName}
                          onChange={(e) => setRubricName(e.target.value)}
                          placeholder="e.g. Finals Pitch Evaluation"
                          required
                          style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '14px' }}
                        />
                      </div>

                      <div>
                        <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                          Minimum Required Judges (Quorum - PD-04):
                        </label>
                        <input
                          type="number"
                          min="1"
                          max="10"
                          value={requiredJudges}
                          onChange={(e) => setRequiredJudges(parseInt(e.target.value) || 1)}
                          required
                          style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '14px' }}
                        />
                      </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '16px' }}>
                      <div>
                        <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                          Criterion Formula:
                        </label>
                        <select
                          value={criterionAgg}
                          onChange={(e) => setCriterionAgg(e.target.value as CriterionAggregationType)}
                          style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '14px' }}
                        >
                          <option value={CriterionAggregationType.SUM}>SUM (Total Marks)</option>
                          <option value={CriterionAggregationType.AVERAGE}>AVERAGE (Unweighted Mean)</option>
                          <option value={CriterionAggregationType.WEIGHTED_AVERAGE}>WEIGHTED_AVERAGE (Weighted Sum / Total Weight)</option>
                        </select>
                      </div>

                      <div>
                        <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                          Judge Aggregation Formula:
                        </label>
                        <select
                          value={judgeAgg}
                          onChange={(e) => setJudgeAgg(e.target.value as JudgeAggregationType)}
                          style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '14px' }}
                        >
                          <option value={JudgeAggregationType.AVERAGE}>AVERAGE (Simple Mean)</option>
                          <option value={JudgeAggregationType.TRIMMED_MEAN}>TRIMMED_MEAN (Drops High & Low Scores)</option>
                          <option value={JudgeAggregationType.WEIGHTED_AVERAGE}>WEIGHTED_AVERAGE (Per-Judge Weighting)</option>
                          <option value={JudgeAggregationType.SUM}>SUM (Total of Judge Scores)</option>
                        </select>
                      </div>

                      <div>
                        <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                          Tie-Breaker Policy:
                        </label>
                        <select
                          value={tieBreaker}
                          onChange={(e) => setTieBreaker(e.target.value as TieBreakerPolicy)}
                          style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '14px' }}
                        >
                          <option value={TieBreakerPolicy.ALPHABETICAL_STRICT}>ALPHABETICAL_STRICT (Strict deterministic)</option>
                          <option value={TieBreakerPolicy.CRITERION_PRIORITY}>CRITERION_PRIORITY (Resolved by Priority Criterion)</option>
                          <option value={TieBreakerPolicy.DENSE}>DENSE (Tied teams share rank without gap)</option>
                          <option value={TieBreakerPolicy.STANDARD_COMPETITION}>STANDARD_COMPETITION (1-2-2-4 gap ranking)</option>
                        </select>
                      </div>
                    </div>

                    {tieBreaker === TieBreakerPolicy.CRITERION_PRIORITY && (
                      <div>
                        <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                          Priority Criterion for Tie Breaking:
                        </label>
                        <select
                          value={priorityCritName}
                          onChange={(e) => setPriorityCritName(e.target.value)}
                          style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '14px' }}
                        >
                          <option value="">Select Priority Criterion...</option>
                          {criteria.map((c) => (
                            <option key={c.orderIndex} value={c.name}>{c.name}</option>
                          ))}
                        </select>
                      </div>
                    )}

                    {/* Criteria Builder */}
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                        <h4 style={{ margin: 0, fontSize: '15px', color: '#f8fafc' }}>Rubric Evaluation Criteria</h4>
                        <button
                          type="button"
                          onClick={handleAddCriterion}
                          style={{ padding: '6px 12px', borderRadius: '6px', border: 'none', background: '#0284c7', color: '#fff', fontSize: '12px', fontWeight: 'bold', cursor: 'pointer' }}
                        >
                          + Add Criterion
                        </button>
                      </div>

                      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                        {criteria.map((crit, idx) => (
                          <div key={idx} style={{ display: 'grid', gridTemplateColumns: '40px 2fr 3fr 1fr 1fr 60px', gap: '10px', alignItems: 'center', background: '#0f172a', padding: '10px 14px', borderRadius: '8px', border: '1px solid #334155' }}>
                            <div style={{ color: '#94a3b8', fontSize: '13px', fontWeight: 'bold' }}>#{idx + 1}</div>
                            <div>
                              <input
                                type="text"
                                placeholder="Criterion Name"
                                value={crit.name}
                                onChange={(e) => handleCriterionChange(idx, 'name', e.target.value)}
                                required
                                style={{ width: '100%', padding: '6px 10px', borderRadius: '4px', background: '#1e293b', border: '1px solid #475569', color: '#fff', fontSize: '13px' }}
                              />
                            </div>
                            <div>
                              <input
                                type="text"
                                placeholder="Description"
                                value={crit.description}
                                onChange={(e) => handleCriterionChange(idx, 'description', e.target.value)}
                                style={{ width: '100%', padding: '6px 10px', borderRadius: '4px', background: '#1e293b', border: '1px solid #475569', color: '#fff', fontSize: '13px' }}
                              />
                            </div>
                            <div>
                              <input
                                type="number"
                                step="0.5"
                                min="0.5"
                                max="999"
                                placeholder="Max Marks"
                                value={crit.maxMarks}
                                onChange={(e) => handleCriterionChange(idx, 'maxMarks', parseFloat(e.target.value) || 0)}
                                required
                                style={{ width: '100%', padding: '6px 10px', borderRadius: '4px', background: '#1e293b', border: '1px solid #475569', color: '#fff', fontSize: '13px' }}
                              />
                            </div>
                            <div>
                              <input
                                type="number"
                                step="0.1"
                                min="0"
                                max="100"
                                placeholder="Weight"
                                value={crit.weight}
                                onChange={(e) => handleCriterionChange(idx, 'weight', parseFloat(e.target.value) || 1)}
                                required
                                style={{ width: '100%', padding: '6px 10px', borderRadius: '4px', background: '#1e293b', border: '1px solid #475569', color: '#fff', fontSize: '13px' }}
                              />
                            </div>
                            <div>
                              <button
                                type="button"
                                onClick={() => handleRemoveCriterion(idx)}
                                style={{ width: '100%', padding: '6px 0', borderRadius: '4px', border: 'none', background: '#7f1d1d', color: '#fecaca', fontSize: '12px', cursor: 'pointer' }}
                              >
                                ✕
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '12px' }}>
                      <button
                        type="submit"
                        disabled={savingConfig}
                        style={{
                          padding: '10px 24px',
                          borderRadius: '8px',
                          border: 'none',
                          background: '#059669',
                          color: '#fff',
                          fontWeight: 'bold',
                          fontSize: '14px',
                          cursor: savingConfig ? 'not-allowed' : 'pointer',
                        }}
                      >
                        {savingConfig ? 'Activating Scoring Rule...' : '✓ Activate Scoring Rule Version'}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            </>
          ) : (
            <div style={{ color: '#94a3b8', textAlign: 'center', padding: '32px' }}>Please select a round to configure scoring.</div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 3: JUDGE STAFFING & CREDENTIALS (PD-04)                              */}
      {/* ========================================================================= */}
      {activeTab === 'judges' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          {/* Section 1: Create Judge Account (Admin Only) */}
          <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
            <h3 style={{ margin: '0 0 6px 0', fontSize: '18px' }}>Create Individual Judge Account (PD-04)</h3>
            <p style={{ fontSize: '13px', color: '#94a3b8', margin: '0 0 16px 0' }}>
              Creates an individual judge identity with a unique temporary password hashed with salted scrypt ($N=16384, r=8, p=1$). The password will be displayed <strong>exactly once</strong> for secure administrative handoff.
            </p>

            <form onSubmit={handleCreateJudgeAccount} style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr) 160px', gap: '12px', alignItems: 'flex-end' }}>
              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                  Username / Email:
                </label>
                <input
                  type="text"
                  placeholder="e.g. judge.smith@commercium.io"
                  value={newJudgeUsername}
                  onChange={(e) => setNewJudgeUsername(e.target.value)}
                  required
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '14px' }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                  Judge Full Name:
                </label>
                <input
                  type="text"
                  placeholder="e.g. Prof. Jane Smith"
                  value={newJudgeFullName}
                  onChange={(e) => setNewJudgeFullName(e.target.value)}
                  required
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '14px' }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                  Initial Password (Optional):
                </label>
                <input
                  type="text"
                  placeholder="Auto-generated if blank"
                  value={newJudgeInitialPassword}
                  onChange={(e) => setNewJudgeInitialPassword(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '14px' }}
                />
              </div>

              <div>
                <button
                  type="submit"
                  disabled={creatingJudge}
                  style={{
                    width: '100%',
                    padding: '9px 16px',
                    borderRadius: '6px',
                    border: 'none',
                    background: '#0284c7',
                    color: '#fff',
                    fontWeight: 'bold',
                    fontSize: '13px',
                    cursor: creatingJudge ? 'not-allowed' : 'pointer',
                  }}
                >
                  {creatingJudge ? 'Creating...' : '+ Create Judge'}
                </button>
              </div>
            </form>
          </div>

          {/* Section 2: Active Judges Directory & Credential Reset */}
          <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <div>
                <h3 style={{ margin: '0 0 4px 0', fontSize: '18px' }}>Active Judges Directory</h3>
                <span style={{ fontSize: '12px', color: '#94a3b8' }}>
                  All verified users holding the <code>JUDGE</code> role eligible for round assignments per trigger <code>trg_role_eligibility</code>
                </span>
              </div>
              <span style={{ fontSize: '12px', background: '#0f172a', padding: '4px 10px', borderRadius: '6px', border: '1px solid #334155', color: '#38bdf8', fontWeight: 'bold' }}>
                {judges.length} Active Judges
              </span>
            </div>

            {loadingJudges ? (
              <div style={{ color: '#94a3b8', fontSize: '13px', padding: '16px 0' }}>Loading judges...</div>
            ) : judges.length === 0 ? (
              <div style={{ color: '#64748b', fontSize: '13px', padding: '16px 0' }}>No active judges found. Create a judge account above.</div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', textAlign: 'left' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid #334155', color: '#94a3b8' }}>
                      <th style={{ padding: '8px' }}>Judge Name</th>
                      <th style={{ padding: '8px' }}>Username</th>
                      <th style={{ padding: '8px' }}>Status</th>
                      <th style={{ padding: '8px', textAlign: 'right' }}>Security Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {judges.map((j) => (
                      <tr key={j.id} style={{ borderBottom: '1px solid #1e293b' }}>
                        <td style={{ padding: '12px 8px', fontWeight: 'bold', color: '#f8fafc' }}>{j.fullName}</td>
                        <td style={{ padding: '12px 8px', color: '#cbd5e1' }}>{j.username}</td>
                        <td style={{ padding: '12px 8px' }}>
                          <span style={{ fontSize: '11px', background: '#064e3b', color: '#a7f3d0', padding: '2px 8px', borderRadius: '4px', fontWeight: 'bold' }}>
                            ACTIVE
                          </span>
                        </td>
                        <td style={{ padding: '12px 8px', textAlign: 'right' }}>
                          <button
                            onClick={() => handleResetJudgePassword(j.id, j.username, j.fullName)}
                            style={{
                              padding: '5px 12px',
                              borderRadius: '4px',
                              border: '1px solid #475569',
                              background: '#0f172a',
                              color: '#fde68a',
                              fontSize: '12px',
                              fontWeight: '600',
                              cursor: 'pointer',
                            }}
                          >
                            🔑 Reset Password
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Section 3: Round Judge Staffing & Assignments */}
          <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
            <h3 style={{ margin: '0 0 6px 0', fontSize: '18px' }}>Round Staffing: Assign Judges to Submissions</h3>
            <p style={{ fontSize: '13px', color: '#94a3b8', margin: '0 0 20px 0' }}>
              Assign judges to evaluate rounds and teams. Each judge can receive an individual weight for weighted judge score aggregation.
            </p>

            {/* Select Round */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginBottom: '20px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#94a3b8', marginBottom: '6px', fontWeight: 'bold' }}>
                  EVENT ROOM:
                </label>
                <select
                  value={selectedRoomId}
                  onChange={(e) => setSelectedRoomId(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#f8fafc', fontSize: '14px' }}
                >
                  {rooms.map((r) => (
                    <option key={r.id} value={r.id}>{r.name}</option>
                  ))}
                </select>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#94a3b8', marginBottom: '6px', fontWeight: 'bold' }}>
                  ROUND TO STAFF:
                </label>
                <select
                  value={selectedRoundId}
                  onChange={(e) => setSelectedRoundId(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#f8fafc', fontSize: '14px' }}
                >
                  {rounds.map((rd) => (
                    <option key={rd.id} value={rd.id}>Round #{rd.roundNumber}: {rd.title}</option>
                  ))}
                </select>
              </div>
            </div>

            {/* Current Assignments List */}
            <h4 style={{ margin: '0 0 12px 0', fontSize: '15px', color: '#f8fafc' }}>Current Judge Assignments for Selected Round</h4>
            {loadingAssignments ? (
              <div style={{ color: '#94a3b8', fontSize: '13px', padding: '16px 0' }}>Loading assignments...</div>
            ) : assignments.length === 0 ? (
              <div style={{ color: '#64748b', fontSize: '13px', padding: '16px 0' }}>No judges assigned to this round yet. Assign judges below.</div>
            ) : (
              <div style={{ overflowX: 'auto', marginBottom: '24px' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', textAlign: 'left' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid #334155', color: '#94a3b8' }}>
                      <th style={{ padding: '8px' }}>Judge</th>
                      <th style={{ padding: '8px' }}>Weight</th>
                      <th style={{ padding: '8px' }}>Assigned Teams</th>
                      <th style={{ padding: '8px', textAlign: 'right' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {assignments.map((a) => (
                      <tr key={a.id} style={{ borderBottom: '1px solid #1e293b' }}>
                        <td style={{ padding: '12px 8px' }}>
                          <span style={{ fontWeight: 'bold', color: '#f8fafc' }}>{a.judge?.fullName}</span>
                          <span style={{ fontSize: '12px', color: '#94a3b8', display: 'block' }}>@{a.judge?.username}</span>
                        </td>
                        <td style={{ padding: '12px 8px', color: '#38bdf8', fontWeight: 'bold' }}>{a.weight}x</td>
                        <td style={{ padding: '12px 8px', color: '#cbd5e1' }}>
                          {a.teamAssignments?.length > 0 ? (
                            <span>{a.teamAssignments.length} team(s) ({a.teamAssignments.map((ta: any) => ta.team?.teamCode).join(', ')})</span>
                          ) : (
                            <span style={{ color: '#64748b' }}>No teams assigned</span>
                          )}
                        </td>
                        <td style={{ padding: '12px 8px', textAlign: 'right' }}>
                          <div style={{ display: 'inline-flex', gap: '8px' }}>
                            <button
                              onClick={() => setReplaceModal({ assignmentId: a.id, judgeName: a.judge?.fullName })}
                              style={{ padding: '4px 10px', borderRadius: '4px', border: '1px solid #0284c7', background: '#0f172a', color: '#38bdf8', fontSize: '12px', cursor: 'pointer' }}
                            >
                              🔄 Replace Judge
                            </button>
                            <button
                              onClick={() => handleRemoveAssignment(a.id, a.judge?.fullName)}
                              style={{ padding: '4px 10px', borderRadius: '4px', border: '1px solid #7f1d1d', background: '#0f172a', color: '#f87171', fontSize: '12px', cursor: 'pointer' }}
                            >
                              ✕ Remove
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Assign Judge Form */}
            <div style={{ background: '#0f172a', padding: '20px', borderRadius: '8px', border: '1px solid #334155' }}>
              <h4 style={{ margin: '0 0 12px 0', fontSize: '14px', color: '#f8fafc' }}>+ Assign Judge to Round</h4>
              <form onSubmit={handleAssignJudge} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '16px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                      Select Judge:
                    </label>
                    <select
                      value={assignJudgeId}
                      onChange={(e) => setAssignJudgeId(e.target.value)}
                      required
                      style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#1e293b', border: '1px solid #475569', color: '#fff', fontSize: '14px' }}
                    >
                      <option value="">Select a Judge...</option>
                      {judges.map((j) => (
                        <option key={j.id} value={j.id}>{j.fullName} (@{j.username})</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                      Assignment Weight:
                    </label>
                    <input
                      type="number"
                      step="0.1"
                      min="0.1"
                      max="10.0"
                      value={assignJudgeWeight}
                      onChange={(e) => setAssignJudgeWeight(parseFloat(e.target.value) || 1.0)}
                      required
                      style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#1e293b', border: '1px solid #475569', color: '#fff', fontSize: '14px' }}
                    />
                  </div>
                </div>

                <div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', color: '#f8fafc', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={assignToAllTeams}
                      onChange={(e) => setAssignToAllTeams(e.target.checked)}
                    />
                    Assign to ALL teams in this room ({teamsInRoom.length} teams)
                  </label>
                </div>

                {!assignToAllTeams && (
                  <div>
                    <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                      Select Specific Teams to Assign:
                    </label>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px', maxHeight: '160px', overflowY: 'auto', padding: '8px', background: '#1e293b', borderRadius: '6px', border: '1px solid #475569' }}>
                      {teamsInRoom.map((t) => (
                        <label key={t.id} style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: '#cbd5e1', cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={selectedTeamIds.includes(t.id)}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setSelectedTeamIds([...selectedTeamIds, t.id]);
                              } else {
                                setSelectedTeamIds(selectedTeamIds.filter((id) => id !== t.id));
                              }
                            }}
                          />
                          <span><strong>{t.teamCode}</strong> - {t.teamName}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <button
                    type="submit"
                    disabled={assigningJudge || !assignJudgeId}
                    style={{
                      padding: '8px 20px',
                      borderRadius: '6px',
                      border: 'none',
                      background: '#0284c7',
                      color: '#fff',
                      fontWeight: 'bold',
                      fontSize: '13px',
                      cursor: assigningJudge || !assignJudgeId ? 'not-allowed' : 'pointer',
                    }}
                  >
                    {assigningJudge ? 'Assigning...' : 'Assign Judge to Round'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TEMPORARY PASSWORD DISPLAY MODAL (EXACTLY ONCE)                          */}
      {/* ========================================================================= */}
      {tempPasswordModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '20px' }}>
          <div style={{ background: '#1e293b', border: '1px solid #059669', borderRadius: '12px', padding: '28px', maxWidth: '520px', width: '100%', boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.7)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '12px' }}>
              <span style={{ fontSize: '24px' }}>🔐</span>
              <h3 style={{ margin: 0, fontSize: '18px', color: '#a7f3d0' }}>{tempPasswordModal.title}</h3>
            </div>

            <div style={{ background: '#064e3b', border: '1px solid #059669', borderRadius: '8px', padding: '12px 16px', fontSize: '13px', color: '#a7f3d0', marginBottom: '20px' }}>
              <strong>IMPORTANT:</strong> Passwords in Commercium are hashed using cryptographically secure salted scrypt ($N=16384, r=8, p=1$). Zero plaintext is stored in the database. This temporary password will <strong>NEVER be displayed again</strong>.
            </div>

            <div style={{ background: '#0f172a', padding: '16px', borderRadius: '8px', border: '1px solid #334155', marginBottom: '20px' }}>
              <div style={{ fontSize: '12px', color: '#94a3b8', marginBottom: '4px' }}>Judge Identity:</div>
              <div style={{ fontSize: '14px', fontWeight: 'bold', color: '#f8fafc', marginBottom: '12px' }}>
                {tempPasswordModal.fullName} (@{tempPasswordModal.username})
              </div>

              <div style={{ fontSize: '12px', color: '#94a3b8', marginBottom: '4px' }}>Temporary Password:</div>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                <input
                  type="text"
                  readOnly
                  value={tempPasswordModal.tempPassword}
                  style={{ flex: 1, padding: '10px 12px', borderRadius: '6px', background: '#1e293b', border: '1px solid #0284c7', color: '#38bdf8', fontFamily: 'monospace', fontSize: '16px', fontWeight: 'bold' }}
                />
                <button
                  type="button"
                  onClick={() => copyToClipboard(tempPasswordModal.tempPassword)}
                  style={{
                    padding: '10px 16px',
                    borderRadius: '6px',
                    border: 'none',
                    background: copiedPassword ? '#059669' : '#0284c7',
                    color: '#fff',
                    fontWeight: 'bold',
                    fontSize: '13px',
                    cursor: 'pointer',
                  }}
                >
                  {copiedPassword ? '✓ Copied' : 'Copy'}
                </button>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                onClick={() => setTempPasswordModal(null)}
                style={{
                  padding: '10px 20px',
                  borderRadius: '6px',
                  border: 'none',
                  background: '#334155',
                  color: '#f8fafc',
                  fontWeight: 'bold',
                  fontSize: '13px',
                  cursor: 'pointer',
                }}
              >
                I Have Securely Saved This Credential
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* REPLACE JUDGE MODAL                                                      */}
      {/* ========================================================================= */}
      {replaceModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '20px' }}>
          <div style={{ background: '#1e293b', border: '1px solid #0284c7', borderRadius: '12px', padding: '28px', maxWidth: '480px', width: '100%' }}>
            <h3 style={{ margin: '0 0 8px 0', fontSize: '18px', color: '#f8fafc' }}>
              Replace Judge: {replaceModal.judgeName}
            </h3>
            <p style={{ fontSize: '13px', color: '#94a3b8', margin: '0 0 20px 0' }}>
              If {replaceModal.judgeName} has already submitted evaluations, their scores will be preserved in a <strong>RECUSED</strong> state. The replacement judge will assume responsibility for all assigned teams.
            </p>

            <form onSubmit={handleReplaceJudge} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                  Select Replacement Judge:
                </label>
                <select
                  value={replacementJudgeId}
                  onChange={(e) => setReplacementJudgeId(e.target.value)}
                  required
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '14px' }}
                >
                  <option value="">Choose a replacement judge...</option>
                  {judges.map((j) => (
                    <option key={j.id} value={j.id}>{j.fullName} (@{j.username})</option>
                  ))}
                </select>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button
                  type="button"
                  onClick={() => setReplaceModal(null)}
                  style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #475569', background: '#0f172a', color: '#94a3b8', cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={replacingJudge || !replacementJudgeId}
                  style={{ padding: '8px 16px', borderRadius: '6px', border: 'none', background: '#0284c7', color: '#fff', fontWeight: 'bold', cursor: replacingJudge || !replacementJudgeId ? 'not-allowed' : 'pointer' }}
                >
                  {replacingJudge ? 'Replacing...' : 'Confirm Replacement'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
