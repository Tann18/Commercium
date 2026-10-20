'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  createScoringRuleAction,
  configureRoundScoringAction,
  getScoringConfigurationAction,
} from '@/app/actions/scoring';
import {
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

interface TeamProgress {
  teamId: string;
  teamCode: string;
  teamName: string;
  version: number | null;
  status: 'ACCEPTED' | 'LATE' | 'PENDING' | 'RESERVED';
  receiptTime: string | null;
  delayMinutes: number;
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

export default function CoordinatorClient({ user }: { user?: any }) {
  const [activeTab, setActiveTab] = useState<'monitor' | 'scoring' | 'judges'>('monitor');
  const [notification, setNotification] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Monitor tab state
  const [roomName, setRoomName] = useState('Room Alpha (Auditorium)');
  const [coordinators, setCoordinators] = useState<string[]>(['coord1@commercium.io', 'coord2@commercium.io']);
  const [teams, setTeams] = useState<TeamProgress[]>([
    {
      teamId: 't1',
      teamCode: 'DAL-T01',
      teamName: 'CyberTitans',
      version: 2,
      status: 'ACCEPTED',
      receiptTime: '10:14:22 UTC',
      delayMinutes: 0,
    },
    {
      teamId: 't2',
      teamCode: 'DAL-T02',
      teamName: 'QuantumCoders',
      version: 1,
      status: 'LATE',
      receiptTime: '10:18:45 UTC',
      delayMinutes: 3,
    },
    {
      teamId: 't3',
      teamCode: 'DAL-T03',
      teamName: 'LogicGates',
      version: 1,
      status: 'ACCEPTED',
      receiptTime: '10:11:05 UTC',
      delayMinutes: 0,
    },
    {
      teamId: 't4',
      teamCode: 'DAL-T04',
      teamName: 'DataWizards',
      version: null,
      status: 'RESERVED',
      receiptTime: null,
      delayMinutes: 0,
    },
    {
      teamId: 't5',
      teamCode: 'DAL-T05',
      teamName: 'NeuralNetters',
      version: null,
      status: 'PENDING',
      receiptTime: null,
      delayMinutes: 0,
    },
  ]);

  // Coordinator Room-Scoped Navigation State
  const [rooms, setRooms] = useState<Array<{ id: string; name: string; coordinators?: any[] }>>([]);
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

  // Judge Staffing State (PD-04)
  const [judges, setJudges] = useState<Array<{ id: string; username: string; fullName: string; isActive: boolean }>>([]);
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

  // Load Rooms assigned to this Coordinator
  const loadCoordinatorRooms = async () => {
    const res = await listRoomsAction();
    if (res.success && res.data && res.data.length > 0) {
      setRooms(res.data as any);
      const firstRoom: any = res.data[0];
      setSelectedRoomId(firstRoom.id);
      setRoomName(firstRoom.name);
      if (firstRoom.coordinators && firstRoom.coordinators.length > 0) {
        setCoordinators(firstRoom.coordinators.map((c: any) => c.user?.username || c.user?.fullName));
      }
    }
  };

  const loadJudges = async () => {
    const res = await listJudgesAction();
    if (res.success && res.data) {
      setJudges(res.data);
    }
  };

  useEffect(() => {
    loadCoordinatorRooms();
    loadJudges();
  }, []);

  // When room changes, load its rounds and roster
  useEffect(() => {
    if (!selectedRoomId) return;
    (async () => {
      const currentRoom = rooms.find((r) => r.id === selectedRoomId);
      if (currentRoom) {
        setRoomName(currentRoom.name);
        if (currentRoom.coordinators) {
          setCoordinators(currentRoom.coordinators.map((c: any) => c.user?.username || c.user?.fullName));
        }
      }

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

      const teamsRes = await listTeamsAction({ roomId: selectedRoomId, limit: 100 });
      if (teamsRes.success && teamsRes.data?.teams) {
        setTeamsInRoom(teamsRes.data.teams);
      }
    })();
  }, [selectedRoomId, rooms]);

  // Load Scoring Configuration and Judge Assignments for Selected Round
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

  // Scoring configuration handlers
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

  // Judge Assignment Handlers (PD-04)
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

  const acceptedCount = teams.filter((t) => t.status === 'ACCEPTED').length;
  const lateCount = teams.filter((t) => t.status === 'LATE').length;
  const pendingCount = teams.filter((t) => t.status === 'PENDING' || t.status === 'RESERVED').length;
  const isFrozen = scoringConfig?.roundStatus && scoringConfig.roundStatus !== 'DRAFT';

  return (
    <div style={{ maxWidth: '1000px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '24px' }}>
      {/* Header Banner */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#1e293b', padding: '20px 24px', borderRadius: '12px', border: '1px solid #334155' }}>
        <div>
          <span style={{ fontSize: '12px', background: '#6366f1', color: '#fff', padding: '2px 8px', borderRadius: '4px', fontWeight: 'bold' }}>
            COORDINATOR CONSOLE
          </span>
          <h2 style={{ margin: '8px 0 4px 0', fontSize: '22px' }}>{roomName}</h2>
          <p style={{ margin: 0, fontSize: '13px', color: '#94a3b8' }}>
            Assigned Principal: <strong style={{ color: '#f8fafc' }}>{user?.username || 'coordinator'}</strong> ({user?.fullName || 'Room Coordinator'}) | Room Coordinators ({coordinators.length}/2 max): {coordinators.join(', ')}
          </p>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: '11px', background: '#064e3b', color: '#a7f3d0', padding: '4px 10px', borderRadius: '6px', fontWeight: '600' }}>
            🔒 trg_coordinator_limit Active
          </div>
          <div style={{ fontSize: '12px', color: '#64748b', marginTop: '6px' }}>Serialized PostgreSQL Row-Lock</div>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div style={{ display: 'flex', gap: '8px', borderBottom: '1px solid #334155', paddingBottom: '12px' }}>
        <button
          onClick={() => setActiveTab('monitor')}
          style={{
            padding: '10px 18px',
            borderRadius: '8px',
            border: 'none',
            background: activeTab === 'monitor' ? '#6366f1' : '#1e293b',
            color: activeTab === 'monitor' ? '#fff' : '#94a3b8',
            fontWeight: 'bold',
            fontSize: '13px',
            cursor: 'pointer',
          }}
        >
          Live Submission Monitor
        </button>
        <button
          onClick={() => setActiveTab('scoring')}
          style={{
            padding: '10px 18px',
            borderRadius: '8px',
            border: 'none',
            background: activeTab === 'scoring' ? '#6366f1' : '#1e293b',
            color: activeTab === 'scoring' ? '#fff' : '#94a3b8',
            fontWeight: 'bold',
            fontSize: '13px',
            cursor: 'pointer',
          }}
        >
          Room Scoring & Rubrics (PD-03)
        </button>
        <button
          onClick={() => setActiveTab('judges')}
          style={{
            padding: '10px 18px',
            borderRadius: '8px',
            border: 'none',
            background: activeTab === 'judges' ? '#6366f1' : '#1e293b',
            color: activeTab === 'judges' ? '#fff' : '#94a3b8',
            fontWeight: 'bold',
            fontSize: '13px',
            cursor: 'pointer',
          }}
        >
          Judge Staffing (PD-04)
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
      {/* TAB 1: LIVE SUBMISSION MONITOR                                            */}
      {/* ========================================================================= */}
      {activeTab === 'monitor' && (
        <>
          {/* Metric Cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '16px' }}>
            <div style={{ background: '#1e293b', padding: '16px 20px', borderRadius: '8px', border: '1px solid #334155' }}>
              <div style={{ fontSize: '12px', color: '#94a3b8' }}>TOTAL ROSTER TEAMS</div>
              <div style={{ fontSize: '26px', fontWeight: 'bold', color: '#f8fafc', marginTop: '4px' }}>{teams.length}</div>
            </div>
            <div style={{ background: '#1e293b', padding: '16px 20px', borderRadius: '8px', border: '1px solid #334155' }}>
              <div style={{ fontSize: '12px', color: '#94a3b8' }}>ON-TIME ACCEPTED</div>
              <div style={{ fontSize: '26px', fontWeight: 'bold', color: '#34d399', marginTop: '4px' }}>{acceptedCount}</div>
            </div>
            <div style={{ background: '#1e293b', padding: '16px 20px', borderRadius: '8px', border: '1px solid #334155' }}>
              <div style={{ fontSize: '12px', color: '#94a3b8' }}>LATE SUBMISSIONS</div>
              <div style={{ fontSize: '26px', fontWeight: 'bold', color: '#fbbf24', marginTop: '4px' }}>{lateCount}</div>
            </div>
            <div style={{ background: '#1e293b', padding: '16px 20px', borderRadius: '8px', border: '1px solid #334155' }}>
              <div style={{ fontSize: '12px', color: '#94a3b8' }}>PENDING / RESERVED</div>
              <div style={{ fontSize: '26px', fontWeight: 'bold', color: '#f87171', marginTop: '4px' }}>{pendingCount}</div>
            </div>
          </div>

          {/* Live Room Roster Table */}
          <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h3 style={{ margin: 0, fontSize: '18px' }}>Live Room Submission Monitor</h3>
              <span style={{ fontSize: '12px', color: '#94a3b8' }}>Auto-refreshed via PostgreSQL notification bus</span>
            </div>

            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', textAlign: 'left' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid #334155', color: '#94a3b8' }}>
                  <th style={{ padding: '10px 8px' }}>Code</th>
                  <th style={{ padding: '10px 8px' }}>Team Name</th>
                  <th style={{ padding: '10px 8px' }}>Current Version</th>
                  <th style={{ padding: '10px 8px' }}>Storage Receipt (UTC)</th>
                  <th style={{ padding: '10px 8px' }}>Timeliness Status</th>
                  <th style={{ padding: '10px 8px' }}>Penalty / Delay</th>
                </tr>
              </thead>
              <tbody>
                {teams.map((t) => (
                  <tr key={t.teamId} style={{ borderBottom: '1px solid #1e293b' }}>
                    <td style={{ padding: '12px 8px', fontWeight: 'bold', color: '#38bdf8' }}>{t.teamCode}</td>
                    <td style={{ padding: '12px 8px', color: '#e2e8f0' }}>{t.teamName}</td>
                    <td style={{ padding: '12px 8px' }}>
                      {t.version ? <span style={{ fontWeight: '600' }}>v{t.version}</span> : <span style={{ color: '#64748b' }}>None</span>}
                    </td>
                    <td style={{ padding: '12px 8px', color: '#cbd5e1' }}>{t.receiptTime || '—'}</td>
                    <td style={{ padding: '12px 8px' }}>
                      <span
                        style={{
                          padding: '2px 8px',
                          borderRadius: '4px',
                          fontSize: '11px',
                          fontWeight: 'bold',
                          background:
                            t.status === 'ACCEPTED'
                              ? '#064e3b'
                              : t.status === 'LATE'
                              ? '#78350f'
                              : t.status === 'RESERVED'
                              ? '#1e3a8a'
                              : '#334155',
                          color:
                            t.status === 'ACCEPTED'
                              ? '#a7f3d0'
                              : t.status === 'LATE'
                              ? '#fde68a'
                              : t.status === 'RESERVED'
                              ? '#93c5fd'
                              : '#94a3b8',
                        }}
                      >
                        {t.status}
                      </span>
                    </td>
                    <td style={{ padding: '12px 8px', color: t.delayMinutes > 0 ? '#fbbf24' : '#64748b' }}>
                      {t.delayMinutes > 0 ? `+${t.delayMinutes} min late flag` : 'No delay'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* ========================================================================= */}
      {/* TAB 2: ROOM SCORING & RUBRICS (PD-03)                                     */}
      {/* ========================================================================= */}
      {activeTab === 'scoring' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          {/* Room and Round Selector */}
          <div style={{ background: '#1e293b', padding: '18px 20px', borderRadius: '12px', border: '1px solid #334155', display: 'flex', gap: '16px', alignItems: 'center' }}>
            <div style={{ flex: 1 }}>
              <label style={{ display: 'block', fontSize: '12px', color: '#94a3b8', marginBottom: '6px', fontWeight: 'bold' }}>
                ASSIGNED ROOM:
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
            <div style={{ color: '#94a3b8', textAlign: 'center', padding: '32px' }}>Loading scoring configuration...</div>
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

              {/* Rubric Configuration Form */}
              <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
                <h3 style={{ margin: '0 0 6px 0', fontSize: '18px' }}>Configure Room Rubric & Criteria</h3>
                <p style={{ fontSize: '13px', color: '#94a3b8', margin: '0 0 20px 0' }}>
                  Room Coordinator control to establish custom scoring criteria and formulas for this room before judging begins.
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
                          placeholder="e.g. Room Evaluation Rubric"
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
                          style={{ padding: '6px 12px', borderRadius: '6px', border: 'none', background: '#6366f1', color: '#fff', fontSize: '12px', fontWeight: 'bold', cursor: 'pointer' }}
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
                        {savingConfig ? 'Activating Scoring Rule...' : '✓ Activate Room Scoring Rule'}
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
      {/* TAB 3: JUDGE STAFFING (PD-04)                                             */}
      {/* ========================================================================= */}
      {activeTab === 'judges' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
            <h3 style={{ margin: '0 0 6px 0', fontSize: '18px' }}>Room Judge Staffing</h3>
            <p style={{ fontSize: '13px', color: '#94a3b8', margin: '0 0 20px 0' }}>
              Assign verified judges to submissions within your designated room. (Judge identity creation is strictly restricted to central administrators).
            </p>

            {/* Select Round in Room */}
            <div style={{ marginBottom: '20px' }}>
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
                              style={{ padding: '4px 10px', borderRadius: '4px', border: '1px solid #6366f1', background: '#0f172a', color: '#a5b4fc', fontSize: '12px', cursor: 'pointer' }}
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
                      background: '#6366f1',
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

      {/* Replace Judge Modal */}
      {replaceModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '20px' }}>
          <div style={{ background: '#1e293b', border: '1px solid #6366f1', borderRadius: '12px', padding: '28px', maxWidth: '480px', width: '100%' }}>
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
                  style={{ padding: '8px 16px', borderRadius: '6px', border: 'none', background: '#6366f1', color: '#fff', fontWeight: 'bold', cursor: replacingJudge || !replacementJudgeId ? 'not-allowed' : 'pointer' }}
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
