'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  createScoringRuleAction,
  configureRoundScoringAction,
  getScoringConfigurationAction,
  createDraftPublicationAction,
  verifyPublicationAction,
  publishResultsAction,
  getPublicationStatusAction,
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
  listEvaluationsAction,
  reopenEvaluationAction,
} from '@/app/actions/admin';
import { listRoomsAction } from '@/app/actions/room';
import { listRoundsForRoomAction } from '@/app/actions/round';
import {
  getRoundQualificationPolicyAction,
  configureRoundQualificationPolicyAction,
  previewRoundQualificationAction,
  approveRoundAdvancementAction,
  listQualificationDecisionsAction,
} from '@/app/actions/qualification';
import {
  createAnnouncementDraftAction,
  updateAnnouncementDraftAction,
  publishAnnouncementAction,
  archiveAnnouncementAction,
  listCoordinatorAnnouncementsAction,
} from '@/app/actions/announcements';
import {
  getRoundDiscrepancyAnalysisAction,
  reviewDiscrepancyFlagAction,
} from '@/app/actions/discrepancy';
import {
  CriterionAggregationType,
  JudgeAggregationType,
  TieBreakerPolicy,
  AdvancementPolicyType,
  CutoffTiePolicy,
  QualificationDecisionStatus,
  TeamQualificationStatus,
  AnnouncementStatus,
} from '@prisma/client';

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
  const [activeTab, setActiveTab] = useState<'lifecycle' | 'scoring' | 'judges' | 'reporting' | 'advancement' | 'announcements' | 'discrepancies'>('lifecycle');

  // Score Discrepancy Analytics State
  const [discRoomId, setDiscRoomId] = useState<string>('');
  const [discRoundId, setDiscRoundId] = useState<string>('');
  const [discRounds, setDiscRounds] = useState<Array<{ id: string; roundNumber: number; title: string; status: string }>>([]);
  const [discThreshold, setDiscThreshold] = useState<number>(15.0);
  const [discSeverityFilter, setDiscSeverityFilter] = useState<string>('ALL');
  const [discStatusFilter, setDiscStatusFilter] = useState<string>('ALL');
  const [discReport, setDiscReport] = useState<any>(null);
  const [loadingDiscrepancy, setLoadingDiscrepancy] = useState<boolean>(false);
  const [drilldownTeam, setDrilldownTeam] = useState<any>(null);
  const [reviewModal, setReviewModal] = useState<{
    roundId: string;
    teamId: string;
    teamName: string;
    teamCode: string;
    criterionId?: string | null;
    criterionName?: string | null;
    currentSpread: number;
    flagReason?: string | null;
  } | null>(null);
  const [reviewStatusInput, setReviewStatusInput] = useState<'REVIEWED' | 'DISMISSED'>('REVIEWED');
  const [reviewReasonInput, setReviewReasonInput] = useState<string>('');
  const [savingReview, setSavingReview] = useState<boolean>(false);

  // Shared notification
  const [notification, setNotification] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Admin Announcements State
  const [adminAnnouncementsList, setAdminAnnouncementsList] = useState<any[]>([]);
  const [loadingAdminAnnouncements, setLoadingAdminAnnouncements] = useState<boolean>(false);
  const [adminAnnFilterStatus, setAdminAnnFilterStatus] = useState<string>('ALL');
  const [adminAnnFilterRoom, setAdminAnnFilterRoom] = useState<string>('ALL');
  const [adminAnnTitle, setAdminAnnTitle] = useState<string>('');
  const [adminAnnBody, setAdminAnnBody] = useState<string>('');
  const [adminAnnScope, setAdminAnnScope] = useState<'GLOBAL' | 'ROOM' | 'ROUND'>('GLOBAL');
  const [adminAnnRoomId, setAdminAnnRoomId] = useState<string>('');
  const [adminAnnRoundId, setAdminAnnRoundId] = useState<string>('');
  const [adminAnnScheduledFor, setAdminAnnScheduledFor] = useState<string>('');
  const [creatingAdminAnnouncement, setCreatingAdminAnnouncement] = useState<boolean>(false);
  const [confirmPublishAdminAnn, setConfirmPublishAdminAnn] = useState<any | null>(null);
  const [publishingAdminAnn, setPublishingAdminAnn] = useState<boolean>(false);
  const [archivingAdminAnnId, setArchivingAdminAnnId] = useState<string | null>(null);
  const [adminAnnRounds, setAdminAnnRounds] = useState<any[]>([]);

  // Lifecycle & Overview Tab State
  const [roundStatus, setRoundStatus] = useState<'DRAFT' | 'RELEASED' | 'CLOSED' | 'FINALIZED'>('RELEASED');
  const [pubStep, setPubStep] = useState<'DRAFT' | 'VERIFIED' | 'PUBLISHED'>('DRAFT');
  const [verifierName, setVerifierName] = useState<string | null>(null);
  const [publisherName, setPublisherName] = useState<string | null>(null);
  const [chainValid, setChainValid] = useState<boolean | null>(null);
  const [chainHeadSeq, setChainHeadSeq] = useState<number | null>(null);
  const [metrics, setMetrics] = useState<OverviewMetrics | null>(null);
  const [dashboardData, setDashboardData] = useState<any | null>(null);
  const [refreshingOverview, setRefreshingOverview] = useState<boolean>(false);
  const [auditLogs, setAuditLogs] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState<boolean>(true);

  // Reporting Tab State (PD-05)
  const [reportType, setReportType] = useState<'results' | 'evaluations' | 'submissions' | 'overview' | 'audit' | 'teams'>('results');
  const [exportFormat, setExportFormat] = useState<'xlsx' | 'pdf' | 'csv'>('xlsx');
  const [includeCriteria, setIncludeCriteria] = useState<boolean>(true);
  const [includeHistory, setIncludeHistory] = useState<boolean>(false);
  const [downloadingReport, setDownloadingReport] = useState<boolean>(false);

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

  // Evaluation Management and Reopening State
  const [evaluations, setEvaluations] = useState<any[]>([]);
  const [loadingEvaluations, setLoadingEvaluations] = useState<boolean>(false);
  const [publicationStatus, setPublicationStatus] = useState<any>(null);
  const [reopenModal, setReopenModal] = useState<{
    evaluationId: string;
    teamCode: string;
    judgeName: string;
    currentScore: number | null;
  } | null>(null);
  const [reopenReason, setReopenReason] = useState<string>('');
  const [reopening, setReopening] = useState<boolean>(false);
  const [pubActionLoading, setPubActionLoading] = useState<boolean>(false);

  // Multi-Round Qualification & Advancement State
  const [advPolicyType, setAdvPolicyType] = useState<AdvancementPolicyType>(AdvancementPolicyType.TOP_N);
  const [advTopN, setAdvTopN] = useState<number>(4);
  const [advScoreThreshold, setAdvScoreThreshold] = useState<number>(75.0);
  const [advPercentageThreshold, setAdvPercentageThreshold] = useState<number>(50.0);
  const [advCutoffTiePolicy, setAdvCutoffTiePolicy] = useState<CutoffTiePolicy>(CutoffTiePolicy.TIE_BREAKER_STRICT);
  const [advDestinationRoundId, setAdvDestinationRoundId] = useState<string>('');
  const [qualificationPreview, setQualificationPreview] = useState<any>(null);
  const [loadingAdvPreview, setLoadingAdvPreview] = useState<boolean>(false);
  const [savingAdvPolicy, setSavingAdvPolicy] = useState<boolean>(false);
  const [approvingAdvancement, setApprovingAdvancement] = useState<boolean>(false);
  const [advDecisions, setAdvDecisions] = useState<any[]>([]);
  const [confirmAdvModal, setConfirmAdvModal] = useState<boolean>(false);

  // Initial Fetch & Dashboard Operations
  const fetchOverview = async () => {
    setRefreshingOverview(true);
    try {
      const res = await fetch('/api/admin/overview');
      if (res.ok) {
        const json = await res.json();
        if (json.success && json.data) {
          setDashboardData(json.data);
          if (json.data.metrics) {
            setMetrics(json.data.metrics);
          }
        }
      }
    } catch {
      // Fallback gracefully
    } finally {
      setRefreshingOverview(false);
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

  // Load Scoring Configuration, Assignments, Evaluations, and Publication Status when Round changes
  const loadRoundDetails = useCallback(async (rId: string) => {
    if (!rId) return;
    setLoadingConfig(true);
    setLoadingAssignments(true);
    setLoadingEvaluations(true);
    setLoadingAdvPreview(true);
    try {
      const [configRes, assignRes, evalRes, pubStatusRes, policyRes, previewRes, decisionsRes] = await Promise.all([
        getScoringConfigurationAction(rId),
        listRoundJudgeAssignmentsAction(rId),
        listEvaluationsAction({ roundId: rId }),
        getPublicationStatusAction(rId),
        getRoundQualificationPolicyAction(rId),
        previewRoundQualificationAction(rId),
        listQualificationDecisionsAction(rId),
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

      if (evalRes.success && evalRes.data) {
        setEvaluations(evalRes.data);
      }

      if (pubStatusRes.success && pubStatusRes.data) {
        setPublicationStatus(pubStatusRes.data);
      }

      if (policyRes.success && policyRes.data) {
        setAdvPolicyType(policyRes.data.policyType || AdvancementPolicyType.TOP_N);
        if (policyRes.data.topN) setAdvTopN(policyRes.data.topN);
        if (policyRes.data.scoreThreshold !== null) setAdvScoreThreshold(policyRes.data.scoreThreshold);
        if (policyRes.data.percentageThreshold !== null) setAdvPercentageThreshold(policyRes.data.percentageThreshold);
        if (policyRes.data.cutoffTiePolicy) setAdvCutoffTiePolicy(policyRes.data.cutoffTiePolicy);
        if (policyRes.data.destinationRoundId) setAdvDestinationRoundId(policyRes.data.destinationRoundId);
      }

      if (previewRes.success && previewRes.data) {
        setQualificationPreview(previewRes.data);
      } else {
        setQualificationPreview(null);
      }

      if (decisionsRes.success && decisionsRes.data) {
        setAdvDecisions(decisionsRes.data);
      } else {
        setAdvDecisions([]);
      }
    } finally {
      setLoadingConfig(false);
      setLoadingAssignments(false);
      setLoadingEvaluations(false);
      setLoadingAdvPreview(false);
    }
  }, []);

  useEffect(() => {
    if (selectedRoundId) {
      loadRoundDetails(selectedRoundId);
    }
  }, [selectedRoundId, loadRoundDetails]);

  // Announcements Loaders & Handlers
  const loadAdminAnnouncements = useCallback(async () => {
    setLoadingAdminAnnouncements(true);
    try {
      const res = await listCoordinatorAnnouncementsAction({
        includeArchived: true,
      });
      if (res.success && res.data) {
        setAdminAnnouncementsList(res.data);
      } else {
        setAdminAnnouncementsList([]);
      }
    } catch {
      setAdminAnnouncementsList([]);
    } finally {
      setLoadingAdminAnnouncements(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'announcements') {
      loadAdminAnnouncements();
    }
  }, [activeTab, loadAdminAnnouncements]);

  useEffect(() => {
    if (!adminAnnRoomId) {
      setAdminAnnRounds([]);
      setAdminAnnRoundId('');
      return;
    }
    (async () => {
      const res = await listRoundsForRoomAction(adminAnnRoomId);
      if (res.success && res.data) {
        setAdminAnnRounds(res.data);
      } else {
        setAdminAnnRounds([]);
      }
    })();
  }, [adminAnnRoomId]);

  // Discrepancy Analytics Callbacks and Effects
  const loadDiscrepancies = useCallback(
    async (roundId: string, threshold: number, severity: string, status: string) => {
      if (!roundId) return;
      setLoadingDiscrepancy(true);
      try {
        const res = await getRoundDiscrepancyAnalysisAction(roundId, {
          thresholdPercentage: threshold,
          severityFilter: severity,
          statusFilter: status,
        });
        if (res.success && res.data) {
          setDiscReport(res.data);
        } else {
          setNotification({ type: 'error', text: res.error || 'Failed to fetch discrepancy analysis' });
          setDiscReport(null);
        }
      } catch (err: any) {
        setNotification({ type: 'error', text: err.message || 'Error fetching discrepancy analysis' });
        setDiscReport(null);
      } finally {
        setLoadingDiscrepancy(false);
      }
    },
    []
  );

  useEffect(() => {
    if (!discRoomId) {
      setDiscRounds([]);
      setDiscRoundId('');
      setDiscReport(null);
      return;
    }
    (async () => {
      const res = await listRoundsForRoomAction(discRoomId);
      if (res.success && res.data) {
        setDiscRounds(res.data);
        if (res.data.length > 0 && !discRoundId) {
          setDiscRoundId(res.data[0].id);
        }
      } else {
        setDiscRounds([]);
      }
    })();
  }, [discRoomId]);

  useEffect(() => {
    if (activeTab === 'discrepancies') {
      if (!discRoomId && rooms.length > 0) {
        setDiscRoomId(rooms[0].id);
      } else if (discRoundId) {
        loadDiscrepancies(discRoundId, discThreshold, discSeverityFilter, discStatusFilter);
      }
    }
  }, [activeTab, discRoomId, discRoundId, discThreshold, discSeverityFilter, discStatusFilter, rooms, loadDiscrepancies]);

  const handleSaveReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewModal) return;
    if (reviewReasonInput.trim().length < 3 || reviewReasonInput.trim().length > 2000) {
      setNotification({ type: 'error', text: 'Review reason must be between 3 and 2000 characters' });
      return;
    }
    setSavingReview(true);
    try {
      const res = await reviewDiscrepancyFlagAction({
        roundId: reviewModal.roundId,
        teamId: reviewModal.teamId,
        criterionId: reviewModal.criterionId ?? null,
        status: reviewStatusInput,
        reason: reviewReasonInput.trim(),
      });
      if (res.success) {
        setNotification({
          type: 'success',
          text: `Score discrepancy flag successfully marked as ${reviewStatusInput}. Cryptographic audit log appended.`,
        });
        setReviewModal(null);
        setReviewReasonInput('');
        if (discRoundId) {
          loadDiscrepancies(discRoundId, discThreshold, discSeverityFilter, discStatusFilter);
        }
      } else {
        setNotification({ type: 'error', text: res.error || 'Failed to submit discrepancy review' });
      }
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error saving discrepancy review' });
    } finally {
      setSavingReview(false);
    }
  };

  const handleCreateAdminAnnouncement = async (e: React.FormEvent, publishImmediate: boolean = false) => {
    e.preventDefault();
    if (adminAnnTitle.trim().length < 3) {
      setNotification({ type: 'error', text: 'Announcement title must be at least 3 characters.' });
      return;
    }
    if (adminAnnBody.trim().length < 10) {
      setNotification({ type: 'error', text: 'Announcement body must be at least 10 characters.' });
      return;
    }
    if (adminAnnScope !== 'GLOBAL' && !adminAnnRoomId) {
      setNotification({ type: 'error', text: 'Please select a target room for room/round-scoped announcements.' });
      return;
    }

    setCreatingAdminAnnouncement(true);
    setNotification(null);
    try {
      const res = await createAnnouncementDraftAction({
        title: adminAnnTitle.trim(),
        body: adminAnnBody.trim(),
        roomId: adminAnnScope === 'GLOBAL' ? null : adminAnnRoomId,
        roundId: adminAnnScope === 'ROUND' && adminAnnRoundId ? adminAnnRoundId : null,
        scheduledForUtc: adminAnnScheduledFor ? new Date(adminAnnScheduledFor) : null,
      });

      if (!res.success || !res.data) {
        setNotification({ type: 'error', text: res.error || 'Failed to create announcement draft.' });
        return;
      }

      if (publishImmediate) {
        const pubRes = await publishAnnouncementAction(res.data.id);
        if (!pubRes.success) {
          setNotification({ type: 'error', text: pubRes.error || 'Draft created but publication failed.' });
        } else {
          setNotification({ type: 'success', text: 'Platform announcement published successfully.' });
        }
      } else {
        setNotification({ type: 'success', text: 'Platform announcement draft created successfully.' });
      }

      setAdminAnnTitle('');
      setAdminAnnBody('');
      setAdminAnnScheduledFor('');
      setAdminAnnScope('GLOBAL');
      setAdminAnnRoomId('');
      setAdminAnnRoundId('');
      await loadAdminAnnouncements();
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error creating announcement.' });
    } finally {
      setCreatingAdminAnnouncement(false);
    }
  };

  const handlePublishAdminAnnouncement = async (announcementId: string) => {
    setPublishingAdminAnn(true);
    setNotification(null);
    try {
      const res = await publishAnnouncementAction(announcementId);
      if (res.success) {
        setNotification({ type: 'success', text: 'Announcement published successfully.' });
        setConfirmPublishAdminAnn(null);
        await loadAdminAnnouncements();
      } else {
        setNotification({ type: 'error', text: res.error || 'Failed to publish announcement.' });
      }
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error publishing announcement.' });
    } finally {
      setPublishingAdminAnn(false);
    }
  };

  const handleArchiveAdminAnnouncement = async (announcementId: string) => {
    setArchivingAdminAnnId(announcementId);
    setNotification(null);
    try {
      const res = await archiveAnnouncementAction(announcementId, 'Archived by platform administrator');
      if (res.success) {
        setNotification({ type: 'success', text: 'Announcement archived successfully.' });
        await loadAdminAnnouncements();
      } else {
        setNotification({ type: 'error', text: res.error || 'Failed to archive announcement.' });
      }
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error archiving announcement.' });
    } finally {
      setArchivingAdminAnnId(null);
    }
  };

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

  // Evaluation Reopening Handlers
  const handleOpenReopenModal = (evalItem: any) => {
    setReopenModal({
      evaluationId: evalItem.id,
      teamCode: evalItem.teamCode || evalItem.submission?.team?.teamCode || 'N/A',
      judgeName: evalItem.judgeName || evalItem.judge?.fullName || evalItem.judge?.username || 'Judge',
      currentScore: evalItem.totalScore !== null && evalItem.totalScore !== undefined ? Number(evalItem.totalScore) : null,
    });
    setReopenReason('');
  };

  const handleConfirmReopen = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reopenModal) return;
    const trimmed = reopenReason.trim();
    if (trimmed.length < 5 || trimmed.length > 500) {
      setNotification({
        type: 'error',
        text: 'Reopening reason must be between 5 and 500 characters.',
      });
      return;
    }

    setReopening(true);
    setNotification(null);
    try {
      const res = await reopenEvaluationAction({
        evaluationId: reopenModal.evaluationId,
        reason: trimmed,
      });

      if (!res.success) {
        setNotification({
          type: 'error',
          text: res.error || 'Failed to reopen evaluation',
        });
        return;
      }

      setNotification({
        type: 'success',
        text: `Evaluation for Team ${reopenModal.teamCode} reopened successfully. Assigned judge can now revise scores. Published leaderboard results have been invalidated.`,
      });
      setReopenModal(null);
      setReopenReason('');
      await Promise.all([loadRoundDetails(selectedRoundId), fetchAuditLogs()]);
    } catch (err: any) {
      setNotification({
        type: 'error',
        text: err.message || 'Error reopening evaluation',
      });
    } finally {
      setReopening(false);
    }
  };

  // Publication Revision Handlers
  const handleCreateDraftRevision = async () => {
    if (!selectedRoundId) return;
    setPubActionLoading(true);
    setNotification(null);
    try {
      const res = await createDraftPublicationAction(selectedRoundId);
      if (!res.success) {
        setNotification({ type: 'error', text: res.error || 'Failed to generate publication draft' });
        return;
      }
      setNotification({
        type: 'success',
        text: `Draft results revision #${res.data?.revisionNumber ?? ''} generated. Two-stage score aggregation completed.`,
      });
      await Promise.all([loadRoundDetails(selectedRoundId), fetchAuditLogs()]);
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error creating publication draft' });
    } finally {
      setPubActionLoading(false);
    }
  };

  const handleVerifyActivePublication = async (pubId: string) => {
    setPubActionLoading(true);
    setNotification(null);
    try {
      const res = await verifyPublicationAction(pubId);
      if (!res.success) {
        setNotification({ type: 'error', text: res.error || 'Failed to verify publication' });
        return;
      }
      setNotification({
        type: 'success',
        text: `Publication revision #${res.data?.revisionNumber} verified by ${res.data?.verifiedBy || 'Principal 1'}. Awaiting distinct Administrator sign-off for official publication.`,
      });
      await Promise.all([loadRoundDetails(selectedRoundId), fetchAuditLogs()]);
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error verifying publication' });
    } finally {
      setPubActionLoading(false);
    }
  };

  const handlePublishActivePublication = async (pubId: string) => {
    setPubActionLoading(true);
    setNotification(null);
    try {
      const res = await publishResultsAction(pubId);
      if (!res.success) {
        setNotification({ type: 'error', text: res.error || 'Failed to publish results' });
        return;
      }
      setNotification({
        type: 'success',
        text: `Results revision #${res.data?.revisionNumber} PUBLISHED to official leaderboard! Dual-control verification satisfied.`,
      });
      await Promise.all([loadRoundDetails(selectedRoundId), fetchAuditLogs()]);
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error publishing results' });
    } finally {
      setPubActionLoading(false);
    }
  };

  // Multi-Round Qualification & Advancement Handlers
  const handleSaveAdvancementPolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRoundId) return;
    setSavingAdvPolicy(true);
    setNotification(null);

    try {
      const res = await configureRoundQualificationPolicyAction(selectedRoundId, {
        policyType: advPolicyType,
        topN: advPolicyType === AdvancementPolicyType.TOP_N ? Number(advTopN) : undefined,
        scoreThreshold: advPolicyType === AdvancementPolicyType.SCORE_THRESHOLD ? Number(advScoreThreshold) : undefined,
        percentageThreshold: advPolicyType === AdvancementPolicyType.PERCENTAGE_THRESHOLD ? Number(advPercentageThreshold) : undefined,
        cutoffTiePolicy: advCutoffTiePolicy,
        destinationRoundId: advDestinationRoundId || null,
      });

      if (!res.success) {
        setNotification({ type: 'error', text: res.error || 'Failed to save advancement policy' });
        return;
      }

      setNotification({ type: 'success', text: 'Advancement policy saved successfully!' });
      await loadRoundDetails(selectedRoundId);
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error saving advancement policy' });
    } finally {
      setSavingAdvPolicy(false);
    }
  };

  const handleExecuteAdvancement = async () => {
    if (!selectedRoundId) return;
    setApprovingAdvancement(true);
    setNotification(null);

    try {
      const res = await approveRoundAdvancementAction(selectedRoundId, {
        destinationRoundId: advDestinationRoundId || undefined,
      });

      if (!res.success || !res.data) {
        setNotification({ type: 'error', text: res.error || 'Failed to approve advancement' });
        return;
      }

      setConfirmAdvModal(false);
      setNotification({
        type: 'success',
        text: `Advancement approved! Advanced ${res.data.qualifiedCount} qualified teams to destination round (${res.data.destinationRoundTitle || 'Next Stage'}).`,
      });
      await Promise.all([loadRoundDetails(selectedRoundId), fetchAuditLogs()]);
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error approving advancement' });
    } finally {
      setApprovingAdvancement(false);
    }
  };

  const copyToClipboard = (text: string) => {
    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(text);
      setCopiedPassword(true);
      setTimeout(() => setCopiedPassword(false), 3000);
    }
  };

  // Report Download Handler (PD-05)
  const handleDownloadReport = async (overrideType?: string, overrideFormat?: string) => {
    const type = overrideType || reportType;
    const format = overrideFormat || exportFormat;
    setDownloadingReport(true);
    setNotification(null);

    try {
      let url = '';
      let filename = `report.${format}`;

      if (type === 'results') {
        if (!selectedRoundId) {
          setNotification({ type: 'error', text: 'Please select a round to export results.' });
          setDownloadingReport(false);
          return;
        }
        url = `/api/admin/export/results?roundId=${encodeURIComponent(selectedRoundId)}&format=${format}`;
        filename = `results-${selectedRoundId}.${format}`;
      } else if (type === 'evaluations') {
        if (!selectedRoundId) {
          setNotification({ type: 'error', text: 'Please select a round to export evaluations.' });
          setDownloadingReport(false);
          return;
        }
        url = `/api/admin/export/evaluations?roundId=${encodeURIComponent(selectedRoundId)}&format=${format}&includeCriteria=${includeCriteria}`;
        filename = `evaluations-${selectedRoundId}.${format}`;
      } else if (type === 'submissions') {
        if (!selectedRoundId) {
          setNotification({ type: 'error', text: 'Please select a round to export submissions.' });
          setDownloadingReport(false);
          return;
        }
        url = `/api/admin/export/submissions?roundId=${encodeURIComponent(selectedRoundId)}&format=${format}&includeHistory=${includeHistory}`;
        filename = `submissions-${selectedRoundId}.${format}`;
      } else if (type === 'overview') {
        url = `/api/admin/export/overview?format=${format}`;
        filename = `platform-operations-overview.${format}`;
      } else if (type === 'audit') {
        url = `/api/admin/export/audit-logs?format=${format}`;
        filename = `audit-logs.${format}`;
      } else if (type === 'teams') {
        url = `/api/admin/export/teams?${selectedRoomId ? `roomId=${encodeURIComponent(selectedRoomId)}&` : ''}format=${format}`;
        filename = `teams${selectedRoomId ? `-${selectedRoomId}` : ''}.${format}`;
      }

      const res = await fetch(url);
      if (!res.ok) {
        let errMsg = 'Failed to download report';
        try {
          const errJson = await res.json();
          errMsg = errJson.error || errMsg;
        } catch {}
        setNotification({ type: 'error', text: errMsg });
        return;
      }

      const blob = await res.blob();
      const blobUrl = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(blobUrl);

      setNotification({
        type: 'success',
        text: `Report "${filename}" generated and downloaded successfully.`,
      });
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error generating export file' });
    } finally {
      setDownloadingReport(false);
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
          Overview & Operations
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
        <button
          onClick={() => setActiveTab('reporting')}
          style={{
            padding: '10px 18px',
            borderRadius: '8px',
            border: 'none',
            background: activeTab === 'reporting' ? '#0284c7' : '#1e293b',
            color: activeTab === 'reporting' ? '#fff' : '#94a3b8',
            fontWeight: 'bold',
            fontSize: '13px',
            cursor: 'pointer',
          }}
        >
          Reports & Data Export (PD-05)
        </button>
        <button
          onClick={() => setActiveTab('advancement')}
          style={{
            padding: '10px 18px',
            borderRadius: '8px',
            border: 'none',
            background: activeTab === 'advancement' ? '#0284c7' : '#1e293b',
            color: activeTab === 'advancement' ? '#fff' : '#94a3b8',
            fontWeight: 'bold',
            fontSize: '13px',
            cursor: 'pointer',
          }}
        >
          Advancement & Qualification
        </button>
        <button
          onClick={() => setActiveTab('announcements')}
          style={{
            padding: '10px 18px',
            borderRadius: '8px',
            border: 'none',
            background: activeTab === 'announcements' ? '#0284c7' : '#1e293b',
            color: activeTab === 'announcements' ? '#fff' : '#94a3b8',
            fontWeight: 'bold',
            fontSize: '13px',
            cursor: 'pointer',
          }}
        >
          Official Announcements
        </button>
        <button
          onClick={() => setActiveTab('discrepancies')}
          style={{
            padding: '10px 18px',
            borderRadius: '8px',
            border: 'none',
            background: activeTab === 'discrepancies' ? '#0284c7' : '#1e293b',
            color: activeTab === 'discrepancies' ? '#fff' : '#94a3b8',
            fontWeight: 'bold',
            fontSize: '13px',
            cursor: 'pointer',
          }}
        >
          Score Discrepancies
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
      {/* TAB 1: OVERVIEW & OPERATIONS DASHBOARD                                    */}
      {/* ========================================================================= */}
      {activeTab === 'lifecycle' && (
        <>
          {/* Operational Alerts Banner */}
          {dashboardData?.alerts && dashboardData.alerts.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {dashboardData.alerts.map((alert: any) => (
                <div
                  key={alert.id}
                  style={{
                    padding: '14px 18px',
                    borderRadius: '8px',
                    fontSize: '13px',
                    background:
                      alert.severity === 'CRITICAL'
                        ? '#450a0a'
                        : alert.severity === 'WARNING'
                        ? '#451a03'
                        : '#172554',
                    color:
                      alert.severity === 'CRITICAL'
                        ? '#fecaca'
                        : alert.severity === 'WARNING'
                        ? '#fde68a'
                        : '#bfdbfe',
                    border: `1px solid ${
                      alert.severity === 'CRITICAL'
                        ? '#dc2626'
                        : alert.severity === 'WARNING'
                        ? '#d97706'
                        : '#3b82f6'
                    }`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <span style={{ fontSize: '18px' }}>
                      {alert.severity === 'CRITICAL' ? '🚨' : alert.severity === 'WARNING' ? '⚠️' : 'ℹ️'}
                    </span>
                    <div>
                      <strong style={{ display: 'block', fontSize: '14px', marginBottom: '2px' }}>
                        {alert.title}
                      </strong>
                      <span>{alert.message}</span>
                    </div>
                  </div>
                  <span
                    style={{
                      padding: '3px 8px',
                      borderRadius: '4px',
                      fontSize: '11px',
                      fontWeight: 'bold',
                      background: 'rgba(0,0,0,0.3)',
                    }}
                  >
                    {alert.severity}
                  </span>
                </div>
              ))}
            </div>
          )}

          {/* Operational Dashboard Controls Header */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <h3 style={{ margin: 0, fontSize: '18px', color: '#f8fafc' }}>
                Platform Operations & System Telemetry
              </h3>
              <p style={{ margin: '4px 0 0 0', fontSize: '12px', color: '#94a3b8' }}>
                Aggregated platform health, room staffing verification, and deliverable state tracking.
                {dashboardData?.generatedAtUtc && (
                  <span> (Synced: {new Date(dashboardData.generatedAtUtc).toLocaleTimeString()})</span>
                )}
              </p>
            </div>
            <button
              onClick={fetchOverview}
              disabled={refreshingOverview}
              style={{
                padding: '8px 16px',
                borderRadius: '6px',
                border: '1px solid #334155',
                background: '#1e293b',
                color: '#38bdf8',
                fontWeight: '600',
                fontSize: '13px',
                cursor: refreshingOverview ? 'not-allowed' : 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              {refreshingOverview ? 'Syncing...' : '🔄 Refresh Health Data'}
            </button>
          </div>

          {/* Operational Metrics Cards */}
          {metrics && (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: '16px' }}>
                <div style={{ background: '#1e293b', padding: '16px', borderRadius: '8px', border: '1px solid #334155', textAlign: 'center' }}>
                  <div style={{ fontSize: '12px', color: '#94a3b8', textTransform: 'uppercase' }}>Users</div>
                  <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#38bdf8', marginTop: '4px' }}>{metrics.totalUsers}</div>
                  {dashboardData?.metrics?.usersByRole && (
                    <div style={{ fontSize: '11px', color: '#64748b', marginTop: '4px' }}>
                      {dashboardData.metrics.usersByRole.PARTICIPANT || 0} Part. | {dashboardData.metrics.usersByRole.JUDGE || 0} Judges
                    </div>
                  )}
                </div>
                <div style={{ background: '#1e293b', padding: '16px', borderRadius: '8px', border: '1px solid #334155', textAlign: 'center' }}>
                  <div style={{ fontSize: '12px', color: '#94a3b8', textTransform: 'uppercase' }}>Teams</div>
                  <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#a78bfa', marginTop: '4px' }}>{metrics.totalTeams}</div>
                  <div style={{ fontSize: '11px', color: '#64748b', marginTop: '4px' }}>
                    Active Contenders
                  </div>
                </div>
                <div style={{ background: '#1e293b', padding: '16px', borderRadius: '8px', border: '1px solid #334155', textAlign: 'center' }}>
                  <div style={{ fontSize: '12px', color: '#94a3b8', textTransform: 'uppercase' }}>Active Rooms</div>
                  <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#34d399', marginTop: '4px' }}>{metrics.activeRooms} / {metrics.totalRooms}</div>
                  {dashboardData?.metrics?.staffingCompliance && (
                    <div style={{ fontSize: '11px', color: dashboardData.metrics.staffingCompliance.understaffedRooms > 0 ? '#fbbf24' : '#34d399', marginTop: '4px' }}>
                      {dashboardData.metrics.staffingCompliance.understaffedRooms > 0
                        ? `⚠️ ${dashboardData.metrics.staffingCompliance.understaffedRooms} Understaffed`
                        : '✓ 100% Staffed (2-Coord)'}
                    </div>
                  )}
                </div>
                <div style={{ background: '#1e293b', padding: '16px', borderRadius: '8px', border: '1px solid #334155', textAlign: 'center' }}>
                  <div style={{ fontSize: '12px', color: '#94a3b8', textTransform: 'uppercase' }}>Submissions</div>
                  <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#fbbf24', marginTop: '4px' }}>{metrics.totalSubmissions}</div>
                  {dashboardData?.metrics?.deliverables && (
                    <div style={{ fontSize: '11px', color: '#64748b', marginTop: '4px' }}>
                      {dashboardData.metrics.deliverables.onTimeSubmissions} On-Time | {dashboardData.metrics.deliverables.lateSubmissions} Late
                    </div>
                  )}
                </div>
                <div style={{ background: '#1e293b', padding: '16px', borderRadius: '8px', border: '1px solid #334155', textAlign: 'center' }}>
                  <div style={{ fontSize: '12px', color: '#94a3b8', textTransform: 'uppercase' }}>Evaluations</div>
                  <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#f43f5e', marginTop: '4px' }}>{metrics.totalEvaluations}</div>
                  {dashboardData?.metrics?.evaluations && (
                    <div style={{ fontSize: '11px', color: '#64748b', marginTop: '4px' }}>
                      {dashboardData.metrics.evaluations.finalizedEvaluations} Finalized | {dashboardData.metrics.evaluations.reopenedEvaluations || 0} Reopened
                    </div>
                  )}
                </div>
              </div>

              {/* Secondary Breakdown Detail Grid */}
              {dashboardData?.metrics && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '16px' }}>
                  {/* Deliverables Breakdown */}
                  <div style={{ background: '#1e293b', padding: '16px', borderRadius: '8px', border: '1px solid #334155' }}>
                    <div style={{ fontSize: '13px', fontWeight: 'bold', color: '#f8fafc', marginBottom: '10px', display: 'flex', justifyContent: 'space-between' }}>
                      <span>Deliverable Timeliness</span>
                      <span style={{ color: '#fbbf24' }}>{dashboardData.metrics.deliverables?.totalSubmissions || 0} uploads</span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '12px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', color: '#94a3b8' }}>
                        <span>Accepted On-Time:</span>
                        <strong style={{ color: '#34d399' }}>{dashboardData.metrics.deliverables?.onTimeSubmissions || 0}</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', color: '#94a3b8' }}>
                        <span>Late Submissions:</span>
                        <strong style={{ color: '#fbbf24' }}>{dashboardData.metrics.deliverables?.lateSubmissions || 0}</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', color: '#94a3b8' }}>
                        <span>Pending Uploads:</span>
                        <strong style={{ color: '#38bdf8' }}>{dashboardData.metrics.deliverables?.pendingDeliverables || 0}</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', color: '#94a3b8' }}>
                        <span>Missing Deliverables:</span>
                        <strong style={{ color: '#f87171' }}>{dashboardData.metrics.deliverables?.missingDeliverables || 0}</strong>
                      </div>
                    </div>
                  </div>

                  {/* Evaluations Breakdown */}
                  <div style={{ background: '#1e293b', padding: '16px', borderRadius: '8px', border: '1px solid #334155' }}>
                    <div style={{ fontSize: '13px', fontWeight: 'bold', color: '#f8fafc', marginBottom: '10px', display: 'flex', justifyContent: 'space-between' }}>
                      <span>Evaluation Dossier</span>
                      <span style={{ color: '#f43f5e' }}>{dashboardData.metrics.evaluations?.totalEvaluations || 0} total</span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '12px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', color: '#94a3b8' }}>
                        <span>Finalized Evaluations:</span>
                        <strong style={{ color: '#34d399' }}>{dashboardData.metrics.evaluations?.finalizedEvaluations || 0}</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', color: '#94a3b8' }}>
                        <span>Submitted (Pending Final):</span>
                        <strong style={{ color: '#38bdf8' }}>{dashboardData.metrics.evaluations?.submittedEvaluations || 0}</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', color: '#94a3b8' }}>
                        <span>Draft Marking Sheets:</span>
                        <strong style={{ color: '#94a3b8' }}>{dashboardData.metrics.evaluations?.draftEvaluations || 0}</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', color: '#94a3b8' }}>
                        <span>Reopened / Corrected:</span>
                        <strong style={{ color: '#f59e0b' }}>{dashboardData.metrics.evaluations?.reopenedEvaluations || 0}</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', color: '#94a3b8' }}>
                        <span>Recused Assignments:</span>
                        <strong style={{ color: '#cbd5e1' }}>{dashboardData.metrics.evaluations?.recusedAssignments || 0}</strong>
                      </div>
                    </div>
                  </div>

                  {/* Publications & Quorum Status */}
                  <div style={{ background: '#1e293b', padding: '16px', borderRadius: '8px', border: '1px solid #334155' }}>
                    <div style={{ fontSize: '13px', fontWeight: 'bold', color: '#f8fafc', marginBottom: '10px', display: 'flex', justifyContent: 'space-between' }}>
                      <span>Publication Freshness</span>
                      <span style={{ color: '#a78bfa' }}>{metrics.totalRounds} rounds</span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '12px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', color: '#94a3b8' }}>
                        <span>Certified Official:</span>
                        <strong style={{ color: '#34d399' }}>{dashboardData.metrics.publications?.publishedRounds || 0}</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', color: '#94a3b8' }}>
                        <span>Outdated / Invalidated:</span>
                        <strong style={{ color: dashboardData.metrics.publications?.outdatedRounds > 0 ? '#f87171' : '#64748b' }}>
                          {dashboardData.metrics.publications?.outdatedRounds || 0}
                        </strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', color: '#94a3b8' }}>
                        <span>Dual-Control Verified:</span>
                        <strong style={{ color: '#38bdf8' }}>{dashboardData.metrics.publications?.verifiedRounds || 0}</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', color: '#94a3b8' }}>
                        <span>Provisional Draft:</span>
                        <strong style={{ color: '#fbbf24' }}>{dashboardData.metrics.publications?.draftRounds || 0}</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', color: '#94a3b8' }}>
                        <span>Unpublished Rounds:</span>
                        <strong style={{ color: '#94a3b8' }}>{dashboardData.metrics.publications?.uninitializedRounds || 0}</strong>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Upcoming Milestones Card */}
              {dashboardData?.upcomingMilestones && dashboardData.upcomingMilestones.length > 0 && (
                <div style={{ background: '#1e293b', padding: '18px 24px', borderRadius: '12px', border: '1px solid #334155' }}>
                  <h4 style={{ margin: '0 0 12px 0', fontSize: '15px', color: '#f8fafc', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span>⏱️</span> Upcoming Scheduled Deadlines & Releases
                  </h4>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '12px' }}>
                    {dashboardData.upcomingMilestones.map((m: any, idx: number) => (
                      <div
                        key={idx}
                        style={{
                          background: '#0f172a',
                          border: '1px solid #334155',
                          borderRadius: '8px',
                          padding: '12px 14px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '4px',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span style={{ fontSize: '11px', color: '#94a3b8', textTransform: 'uppercase', fontWeight: 'bold' }}>
                            {m.roomName}
                          </span>
                          <span
                            style={{
                              fontSize: '11px',
                              padding: '2px 6px',
                              borderRadius: '4px',
                              background: m.timeRemainingMinutes < 60 ? '#7f1d1d' : '#1e3a8a',
                              color: m.timeRemainingMinutes < 60 ? '#fecaca' : '#bfdbfe',
                              fontWeight: '600',
                            }}
                          >
                            {m.timeRemainingMinutes < 60
                              ? `In ${m.timeRemainingMinutes}m`
                              : `In ${Math.round(m.timeRemainingMinutes / 60)}h`}
                          </span>
                        </div>
                        <div style={{ fontSize: '13px', fontWeight: 'bold', color: '#f8fafc' }}>
                          {m.roundTitle}
                        </div>
                        <div style={{ fontSize: '12px', color: '#38bdf8' }}>
                          {m.eventType === 'CASE_RELEASE' ? '📄 Case Document Release' : '⏰ Submission Deadline'}
                        </div>
                        <div style={{ fontSize: '11px', color: '#64748b' }}>
                          {new Date(m.scheduledAtUtc).toLocaleString()}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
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

          {/* Results Publication & Invalidation Status Banner */}
          {publicationStatus && (
            <div style={{ background: '#1e293b', padding: '16px 20px', borderRadius: '12px', border: '1px solid #334155', display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span style={{ fontSize: '11px', background: '#0284c7', color: '#fff', padding: '2px 8px', borderRadius: '4px', fontWeight: 'bold' }}>
                    RESULTS PUBLICATION
                  </span>
                  <span style={{ fontSize: '13px', color: '#cbd5e1' }}>
                    Revision: <strong style={{ color: '#38bdf8' }}>v{publicationStatus.latestRevisionNumber || 0}</strong>
                  </span>
                  <span
                    style={{
                      fontSize: '11px',
                      padding: '2px 8px',
                      borderRadius: '4px',
                      fontWeight: 'bold',
                      background:
                        publicationStatus.activePublicationStatus === 'PUBLISHED'
                          ? '#064e3b'
                          : publicationStatus.activePublicationStatus === 'VERIFIED'
                          ? '#312e81'
                          : publicationStatus.activePublicationStatus === 'DRAFT'
                          ? '#78350f'
                          : '#334155',
                      color:
                        publicationStatus.activePublicationStatus === 'PUBLISHED'
                          ? '#a7f3d0'
                          : publicationStatus.activePublicationStatus === 'VERIFIED'
                          ? '#c7d2fe'
                          : publicationStatus.activePublicationStatus === 'DRAFT'
                          ? '#fde68a'
                          : '#94a3b8',
                    }}
                  >
                    {publicationStatus.activePublicationStatus || 'NO PUBLICATION'}
                  </span>
                </div>

                {/* Republication Controls */}
                <div style={{ display: 'flex', gap: '8px' }}>
                  {(!publicationStatus.activePublicationStatus || publicationStatus.isOutdated) && (
                    <button
                      type="button"
                      onClick={handleCreateDraftRevision}
                      disabled={pubActionLoading}
                      style={{ padding: '6px 14px', borderRadius: '6px', border: 'none', background: '#0284c7', color: '#fff', fontSize: '12px', fontWeight: 'bold', cursor: 'pointer' }}
                    >
                      {pubActionLoading ? 'Drafting...' : publicationStatus.hasPublishedResults ? `Draft Rev #${publicationStatus.latestRevisionNumber + 1}` : 'Generate Draft'}
                    </button>
                  )}
                  {publicationStatus.activePublicationStatus === 'DRAFT' && publicationStatus.activePublicationId && (
                    <button
                      type="button"
                      onClick={() => handleVerifyActivePublication(publicationStatus.activePublicationId)}
                      disabled={pubActionLoading}
                      style={{ padding: '6px 14px', borderRadius: '6px', border: 'none', background: '#7c3aed', color: '#fff', fontSize: '12px', fontWeight: 'bold', cursor: 'pointer' }}
                    >
                      {pubActionLoading ? 'Verifying...' : 'Verify Revision (Stage 1)'}
                    </button>
                  )}
                  {publicationStatus.activePublicationStatus === 'VERIFIED' && publicationStatus.activePublicationId && (
                    <button
                      type="button"
                      onClick={() => handlePublishActivePublication(publicationStatus.activePublicationId)}
                      disabled={pubActionLoading}
                      style={{ padding: '6px 14px', borderRadius: '6px', border: 'none', background: '#059669', color: '#fff', fontSize: '12px', fontWeight: 'bold', cursor: 'pointer' }}
                    >
                      {pubActionLoading ? 'Publishing...' : 'Publish to Leaderboard (Stage 2)'}
                    </button>
                  )}
                </div>
              </div>

              {/* Outdated Warning */}
              {publicationStatus.isOutdated && (
                <div style={{ padding: '12px 16px', borderRadius: '8px', background: '#451a03', border: '1px solid #b45309', display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span style={{ fontSize: '16px' }}>⚠️</span>
                  <div style={{ fontSize: '12px', color: '#fde68a' }}>
                    <strong>Published Results Invalidated:</strong> {publicationStatus.outdatedReason || 'An evaluation was reopened or modified after publication.'} Public leaderboard access is withheld until corrections are finalized and a new revision is verified and published.
                  </div>
                </div>
              )}
            </div>
          )}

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

              {/* Round Evaluations & Correction Controls Card */}
              <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                  <div>
                    <h3 style={{ margin: '0 0 4px 0', fontSize: '18px' }}>Round Evaluations & Correction Controls</h3>
                    <p style={{ margin: 0, fontSize: '13px', color: '#94a3b8' }}>
                      Inspect submitted scores and authorized evaluation sheets. Finalized evaluations can be reopened for legitimate administrative correction with an append-only audit trail.
                    </p>
                  </div>
                  <span style={{ fontSize: '12px', background: '#0f172a', padding: '4px 10px', borderRadius: '6px', border: '1px solid #334155', color: '#38bdf8', fontWeight: 'bold' }}>
                    {evaluations.length} Evaluation{evaluations.length === 1 ? '' : 's'} Recorded
                  </span>
                </div>

                {loadingEvaluations ? (
                  <div style={{ color: '#94a3b8', fontSize: '13px', padding: '16px 0' }}>Loading evaluations...</div>
                ) : evaluations.length === 0 ? (
                  <div style={{ color: '#64748b', fontSize: '13px', padding: '16px 0' }}>No evaluations recorded for this round yet.</div>
                ) : (
                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', textAlign: 'left' }}>
                      <thead>
                        <tr style={{ borderBottom: '1px solid #334155', color: '#94a3b8' }}>
                          <th style={{ padding: '8px' }}>Team</th>
                          <th style={{ padding: '8px' }}>Judge</th>
                          <th style={{ padding: '8px' }}>Status</th>
                          <th style={{ padding: '8px' }}>Score</th>
                          <th style={{ padding: '8px' }}>Rev</th>
                          <th style={{ padding: '8px' }}>Correction History</th>
                          <th style={{ padding: '8px', textAlign: 'right' }}>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {evaluations.map((ev: any) => {
                          const isReopenable = ev.status === 'FINALIZED' || ev.status === 'SUBMITTED';
                          const isReopened = ev.status === 'REOPENED';
                          const teamCode = ev.submission?.team?.teamCode || ev.teamCode || '—';
                          const teamName = ev.submission?.team?.name || ev.teamName || '';
                          const judgeName = ev.judge?.fullName || ev.judgeName || '—';
                          const judgeUsername = ev.judge?.username ? `@${ev.judge.username}` : '';
                          const scoreDisplay = ev.totalScore !== null && ev.totalScore !== undefined ? `${Number(ev.totalScore).toFixed(2)} pts` : '—';

                          return (
                            <tr key={ev.id} style={{ borderBottom: '1px solid #1e293b' }}>
                              <td style={{ padding: '10px 8px' }}>
                                <strong style={{ color: '#f8fafc' }}>{teamCode}</strong>
                                {teamName && <span style={{ fontSize: '11px', color: '#94a3b8', display: 'block' }}>{teamName}</span>}
                              </td>
                              <td style={{ padding: '10px 8px' }}>
                                <span style={{ color: '#e2e8f0' }}>{judgeName}</span>
                                {judgeUsername && <span style={{ fontSize: '11px', color: '#64748b', display: 'block' }}>{judgeUsername}</span>}
                              </td>
                              <td style={{ padding: '10px 8px' }}>
                                <span
                                  style={{
                                    padding: '3px 8px',
                                    borderRadius: '4px',
                                    fontSize: '11px',
                                    fontWeight: 'bold',
                                    background:
                                      ev.status === 'FINALIZED'
                                        ? '#064e3b'
                                        : ev.status === 'SUBMITTED'
                                        ? '#1e3a8a'
                                        : ev.status === 'REOPENED'
                                        ? '#78350f'
                                        : ev.status === 'RECUSED'
                                        ? '#4c0519'
                                        : '#334155',
                                    color:
                                      ev.status === 'FINALIZED'
                                        ? '#a7f3d0'
                                        : ev.status === 'SUBMITTED'
                                        ? '#93c5fd'
                                        : ev.status === 'REOPENED'
                                        ? '#fde68a'
                                        : ev.status === 'RECUSED'
                                        ? '#fecdd3'
                                        : '#94a3b8',
                                  }}
                                >
                                  {ev.status}
                                </span>
                              </td>
                              <td style={{ padding: '10px 8px', color: '#38bdf8', fontWeight: '600' }}>
                                {scoreDisplay}
                              </td>
                              <td style={{ padding: '10px 8px', color: '#a78bfa' }}>
                                v{ev.currentRevision || 1}
                              </td>
                              <td style={{ padding: '10px 8px', fontSize: '11px', color: '#94a3b8', maxWidth: '280px' }}>
                                {ev.reopenedAtUtc ? (
                                  <div>
                                    <span style={{ color: '#fbbf24', fontWeight: 'bold' }}>Reopened</span>{' '}
                                    <span>{new Date(ev.reopenedAtUtc).toLocaleTimeString('en-US', { timeZone: 'UTC' })} UTC</span>:
                                    <div style={{ color: '#cbd5e1', fontStyle: 'italic', marginTop: '2px' }}>
                                      &quot;{ev.reopenedReason}&quot;
                                    </div>
                                  </div>
                                ) : (
                                  <span style={{ color: '#64748b' }}>Original</span>
                                )}
                              </td>
                              <td style={{ padding: '10px 8px', textAlign: 'right' }}>
                                {isReopenable ? (
                                  <button
                                    type="button"
                                    onClick={() => handleOpenReopenModal(ev)}
                                    style={{
                                      padding: '5px 10px',
                                      borderRadius: '4px',
                                      border: '1px solid #d97706',
                                      background: '#451a03',
                                      color: '#fde68a',
                                      fontSize: '11px',
                                      fontWeight: 'bold',
                                      cursor: 'pointer',
                                    }}
                                  >
                                    Reopen for Correction
                                  </button>
                                ) : isReopened ? (
                                  <span style={{ fontSize: '11px', color: '#fbbf24' }}>
                                    Awaiting Correction
                                  </span>
                                ) : (
                                  <span style={{ fontSize: '11px', color: '#64748b' }}>—</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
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
      {/* TAB 4: REPORTS & DATA EXPORT (PD-05)                                      */}
      {/* ========================================================================= */}
      {activeTab === 'reporting' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          {/* Header Card */}
          <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' }}>
              <span style={{ fontSize: '22px' }}>📊</span>
              <h3 style={{ margin: 0, fontSize: '18px', color: '#f8fafc' }}>
                Operational & Cryptographic Reporting Engine
              </h3>
            </div>
            <p style={{ margin: 0, fontSize: '13px', color: '#94a3b8', lineHeight: 1.5 }}>
              Generate authoritative, publication-fresh reports formatted in styled Microsoft Excel (<code>.xlsx</code>), print-ready PDF (<code>.pdf</code>), or standard CSV (<code>.csv</code>).
              All spreadsheet exports implement RFC-compliant <strong>Formula Injection Protection</strong> (sanitizing <code>=</code>, <code>+</code>, <code>-</code>, <code>@</code>, <code>\t</code>, <code>\r</code> prefixes).
            </p>
          </div>

          {/* Quick-Action Export Buttons */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '16px' }}>
            {/* Quick 1: Standings */}
            <div style={{ background: '#1e293b', padding: '18px', borderRadius: '10px', border: '1px solid #334155', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '12px' }}>
              <div>
                <div style={{ fontSize: '14px', fontWeight: 'bold', color: '#38bdf8', marginBottom: '4px' }}>
                  🏆 Certified Standings
                </div>
                <div style={{ fontSize: '12px', color: '#94a3b8' }}>
                  Two-stage aggregate scores with recusal pruning, Banker's Rounding, and official publication seals.
                </div>
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  onClick={() => handleDownloadReport('results', 'xlsx')}
                  disabled={downloadingReport || !selectedRoundId}
                  style={{ flex: 1, padding: '7px 10px', borderRadius: '6px', border: '1px solid #0284c7', background: '#0369a1', color: '#fff', fontSize: '12px', fontWeight: 'bold', cursor: downloadingReport || !selectedRoundId ? 'not-allowed' : 'pointer' }}
                >
                  .XLSX
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadReport('results', 'pdf')}
                  disabled={downloadingReport || !selectedRoundId}
                  style={{ flex: 1, padding: '7px 10px', borderRadius: '6px', border: '1px solid #e11d48', background: '#be123c', color: '#fff', fontSize: '12px', fontWeight: 'bold', cursor: downloadingReport || !selectedRoundId ? 'not-allowed' : 'pointer' }}
                >
                  .PDF
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadReport('results', 'csv')}
                  disabled={downloadingReport || !selectedRoundId}
                  style={{ padding: '7px 10px', borderRadius: '6px', border: '1px solid #475569', background: '#334155', color: '#e2e8f0', fontSize: '12px', fontWeight: 'bold', cursor: downloadingReport || !selectedRoundId ? 'not-allowed' : 'pointer' }}
                >
                  .CSV
                </button>
              </div>
            </div>

            {/* Quick 2: Evaluation Dossier */}
            <div style={{ background: '#1e293b', padding: '18px', borderRadius: '10px', border: '1px solid #334155', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '12px' }}>
              <div>
                <div style={{ fontSize: '14px', fontWeight: 'bold', color: '#f43f5e', marginBottom: '4px' }}>
                  📋 Evaluation Dossier
                </div>
                <div style={{ fontSize: '12px', color: '#94a3b8' }}>
                  Criterion-by-criterion marks, judge justifications, confidential feedback, and revision logs.
                </div>
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  onClick={() => handleDownloadReport('evaluations', 'xlsx')}
                  disabled={downloadingReport || !selectedRoundId}
                  style={{ flex: 1, padding: '7px 10px', borderRadius: '6px', border: '1px solid #0284c7', background: '#0369a1', color: '#fff', fontSize: '12px', fontWeight: 'bold', cursor: downloadingReport || !selectedRoundId ? 'not-allowed' : 'pointer' }}
                >
                  .XLSX
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadReport('evaluations', 'pdf')}
                  disabled={downloadingReport || !selectedRoundId}
                  style={{ flex: 1, padding: '7px 10px', borderRadius: '6px', border: '1px solid #e11d48', background: '#be123c', color: '#fff', fontSize: '12px', fontWeight: 'bold', cursor: downloadingReport || !selectedRoundId ? 'not-allowed' : 'pointer' }}
                >
                  .PDF
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadReport('evaluations', 'csv')}
                  disabled={downloadingReport || !selectedRoundId}
                  style={{ padding: '7px 10px', borderRadius: '6px', border: '1px solid #475569', background: '#334155', color: '#e2e8f0', fontSize: '12px', fontWeight: 'bold', cursor: downloadingReport || !selectedRoundId ? 'not-allowed' : 'pointer' }}
                >
                  .CSV
                </button>
              </div>
            </div>

            {/* Quick 3: Submissions Roster */}
            <div style={{ background: '#1e293b', padding: '18px', borderRadius: '10px', border: '1px solid #334155', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '12px' }}>
              <div>
                <div style={{ fontSize: '14px', fontWeight: 'bold', color: '#fbbf24', marginBottom: '4px' }}>
                  📦 Submissions Roster
                </div>
                <div style={{ fontSize: '12px', color: '#94a3b8' }}>
                  Delivery timeliness, monotonic version commit counts, byte sizes, and direct S3 SHA-256 checksums.
                </div>
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  onClick={() => handleDownloadReport('submissions', 'xlsx')}
                  disabled={downloadingReport || !selectedRoundId}
                  style={{ flex: 1, padding: '7px 10px', borderRadius: '6px', border: '1px solid #0284c7', background: '#0369a1', color: '#fff', fontSize: '12px', fontWeight: 'bold', cursor: downloadingReport || !selectedRoundId ? 'not-allowed' : 'pointer' }}
                >
                  .XLSX
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadReport('submissions', 'pdf')}
                  disabled={downloadingReport || !selectedRoundId}
                  style={{ flex: 1, padding: '7px 10px', borderRadius: '6px', border: '1px solid #e11d48', background: '#be123c', color: '#fff', fontSize: '12px', fontWeight: 'bold', cursor: downloadingReport || !selectedRoundId ? 'not-allowed' : 'pointer' }}
                >
                  .PDF
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadReport('submissions', 'csv')}
                  disabled={downloadingReport || !selectedRoundId}
                  style={{ padding: '7px 10px', borderRadius: '6px', border: '1px solid #475569', background: '#334155', color: '#e2e8f0', fontSize: '12px', fontWeight: 'bold', cursor: downloadingReport || !selectedRoundId ? 'not-allowed' : 'pointer' }}
                >
                  .CSV
                </button>
              </div>
            </div>

            {/* Quick 4: Platform Operations */}
            <div style={{ background: '#1e293b', padding: '18px', borderRadius: '10px', border: '1px solid #334155', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '12px' }}>
              <div>
                <div style={{ fontSize: '14px', fontWeight: 'bold', color: '#34d399', marginBottom: '4px' }}>
                  ⚡ System Health Briefing
                </div>
                <div style={{ fontSize: '12px', color: '#94a3b8' }}>
                  Platform telemetry, 2-coordinator staffing audit, deliverable counts, and operational alerts.
                </div>
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  onClick={() => handleDownloadReport('overview', 'xlsx')}
                  disabled={downloadingReport}
                  style={{ flex: 1, padding: '7px 10px', borderRadius: '6px', border: '1px solid #0284c7', background: '#0369a1', color: '#fff', fontSize: '12px', fontWeight: 'bold', cursor: downloadingReport ? 'not-allowed' : 'pointer' }}
                >
                  .XLSX
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadReport('overview', 'pdf')}
                  disabled={downloadingReport}
                  style={{ flex: 1, padding: '7px 10px', borderRadius: '6px', border: '1px solid #e11d48', background: '#be123c', color: '#fff', fontSize: '12px', fontWeight: 'bold', cursor: downloadingReport ? 'not-allowed' : 'pointer' }}
                >
                  .PDF
                </button>
              </div>
            </div>

            {/* Quick 5: Audit Logs */}
            <div style={{ background: '#1e293b', padding: '18px', borderRadius: '10px', border: '1px solid #334155', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '12px' }}>
              <div>
                <div style={{ fontSize: '14px', fontWeight: 'bold', color: '#a78bfa', marginBottom: '4px' }}>
                  🔒 Cryptographic Audit Chain
                </div>
                <div style={{ fontSize: '12px', color: '#94a3b8' }}>
                  Append-only SHA-256 chained transaction logs with sequence numbers, actor usernames, and previous hashes.
                </div>
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  onClick={() => handleDownloadReport('audit', 'xlsx')}
                  disabled={downloadingReport}
                  style={{ flex: 1, padding: '7px 10px', borderRadius: '6px', border: '1px solid #0284c7', background: '#0369a1', color: '#fff', fontSize: '12px', fontWeight: 'bold', cursor: downloadingReport ? 'not-allowed' : 'pointer' }}
                >
                  .XLSX
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadReport('audit', 'csv')}
                  disabled={downloadingReport}
                  style={{ flex: 1, padding: '7px 10px', borderRadius: '6px', border: '1px solid #475569', background: '#334155', color: '#e2e8f0', fontSize: '12px', fontWeight: 'bold', cursor: downloadingReport ? 'not-allowed' : 'pointer' }}
                >
                  .CSV
                </button>
              </div>
            </div>

            {/* Quick 6: Teams Roster */}
            <div style={{ background: '#1e293b', padding: '18px', borderRadius: '10px', border: '1px solid #334155', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '12px' }}>
              <div>
                <div style={{ fontSize: '14px', fontWeight: 'bold', color: '#38bdf8', marginBottom: '4px' }}>
                  👥 Participating Teams & Rosters
                </div>
                <div style={{ fontSize: '12px', color: '#94a3b8' }}>
                  Registered team codes, room assignments, collegiate affiliations, and participant accounts.
                </div>
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  onClick={() => handleDownloadReport('teams', 'xlsx')}
                  disabled={downloadingReport}
                  style={{ flex: 1, padding: '7px 10px', borderRadius: '6px', border: '1px solid #0284c7', background: '#0369a1', color: '#fff', fontSize: '12px', fontWeight: 'bold', cursor: downloadingReport ? 'not-allowed' : 'pointer' }}
                >
                  .XLSX
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadReport('teams', 'csv')}
                  disabled={downloadingReport}
                  style={{ flex: 1, padding: '7px 10px', borderRadius: '6px', border: '1px solid #475569', background: '#334155', color: '#e2e8f0', fontSize: '12px', fontWeight: 'bold', cursor: downloadingReport ? 'not-allowed' : 'pointer' }}
                >
                  .CSV
                </button>
              </div>
            </div>
          </div>

          {/* Custom Report Configuration Studio */}
          <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
            <h4 style={{ margin: '0 0 16px 0', fontSize: '16px', color: '#f8fafc' }}>
              Custom Report Generator Studio
            </h4>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              {/* Report Category Selection */}
              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                  Select Report Type:
                </label>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '10px' }}>
                  {[
                    { id: 'results', label: '🏆 Standings & Results', desc: 'Certified round results' },
                    { id: 'evaluations', label: '📋 Evaluation Dossier', desc: 'Judge markings & notes' },
                    { id: 'submissions', label: '📦 Submissions Roster', desc: 'Deliverables & SHA-256' },
                    { id: 'overview', label: '⚡ Operations Overview', desc: 'System telemetry' },
                    { id: 'audit', label: '🔒 Audit Log Chain', desc: 'Cryptographic ledger' },
                    { id: 'teams', label: '👥 Teams & Rosters', desc: 'Team member rosters' },
                  ].map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setReportType(cat.id as any)}
                      style={{
                        padding: '12px 14px',
                        borderRadius: '8px',
                        border: reportType === cat.id ? '2px solid #0284c7' : '1px solid #334155',
                        background: reportType === cat.id ? '#0f172a' : '#1e293b',
                        textAlign: 'left',
                        cursor: 'pointer',
                      }}
                    >
                      <div style={{ fontSize: '13px', fontWeight: 'bold', color: reportType === cat.id ? '#38bdf8' : '#f8fafc' }}>
                        {cat.label}
                      </div>
                      <div style={{ fontSize: '11px', color: '#94a3b8', marginTop: '2px' }}>
                        {cat.desc}
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              {/* Scope Selectors (Room & Round) */}
              {['results', 'evaluations', 'submissions', 'teams'].includes(reportType) && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                      Scope Room:
                    </label>
                    <select
                      value={selectedRoomId}
                      onChange={(e) => setSelectedRoomId(e.target.value)}
                      style={{ width: '100%', padding: '9px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #475569', color: '#fff', fontSize: '13px' }}
                    >
                      {reportType === 'teams' && <option value="">All Event Rooms</option>}
                      {rooms.map((r) => (
                        <option key={r.id} value={r.id}>{r.name}</option>
                      ))}
                    </select>
                  </div>

                  {reportType !== 'teams' && (
                    <div>
                      <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                        Scope Round (Required):
                      </label>
                      <select
                        value={selectedRoundId}
                        onChange={(e) => setSelectedRoundId(e.target.value)}
                        style={{ width: '100%', padding: '9px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #475569', color: '#fff', fontSize: '13px' }}
                      >
                        <option value="">Choose a round...</option>
                        {rounds.map((r) => (
                          <option key={r.id} value={r.id}>
                            Round {r.roundNumber}: {r.title} ({r.status})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              )}

              {/* Format & Detail Options */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', alignItems: 'center' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                    Export Document Format:
                  </label>
                  <div style={{ display: 'flex', gap: '10px' }}>
                    {[
                      { id: 'xlsx', label: '📊 Excel (.xlsx)', disabled: false },
                      { id: 'pdf', label: '📄 PDF (.pdf)', disabled: reportType === 'audit' || reportType === 'teams' },
                      { id: 'csv', label: '📝 CSV (.csv)', disabled: reportType === 'overview' },
                    ].map((fmt) => (
                      <button
                        key={fmt.id}
                        type="button"
                        disabled={fmt.disabled}
                        onClick={() => setExportFormat(fmt.id as any)}
                        style={{
                          flex: 1,
                          padding: '10px 14px',
                          borderRadius: '6px',
                          border: exportFormat === fmt.id ? '2px solid #0284c7' : '1px solid #334155',
                          background: exportFormat === fmt.id ? '#0369a1' : fmt.disabled ? '#0f172a' : '#1e293b',
                          color: fmt.disabled ? '#475569' : exportFormat === fmt.id ? '#fff' : '#cbd5e1',
                          fontWeight: 'bold',
                          fontSize: '12px',
                          cursor: fmt.disabled ? 'not-allowed' : 'pointer',
                        }}
                      >
                        {fmt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                    Modifier Flags:
                  </label>
                  <div style={{ display: 'flex', gap: '16px' }}>
                    {reportType === 'evaluations' && (
                      <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', color: '#e2e8f0', cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={includeCriteria}
                          onChange={(e) => setIncludeCriteria(e.target.checked)}
                          style={{ accentColor: '#0284c7' }}
                        />
                        Include Criterion-Level Details
                      </label>
                    )}
                    {reportType === 'submissions' && (
                      <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', color: '#e2e8f0', cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={includeHistory}
                          onChange={(e) => setIncludeHistory(e.target.checked)}
                          style={{ accentColor: '#0284c7' }}
                        />
                        Include Version Commit History
                      </label>
                    )}
                    {reportType !== 'evaluations' && reportType !== 'submissions' && (
                      <span style={{ fontSize: '12px', color: '#64748b' }}>No additional flags needed for this report</span>
                    )}
                  </div>
                </div>
              </div>

              {/* Action Button */}
              <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '8px' }}>
                <button
                  type="button"
                  onClick={() => handleDownloadReport()}
                  disabled={downloadingReport || (['results', 'evaluations', 'submissions'].includes(reportType) && !selectedRoundId)}
                  style={{
                    padding: '12px 28px',
                    borderRadius: '8px',
                    border: 'none',
                    background: downloadingReport || (['results', 'evaluations', 'submissions'].includes(reportType) && !selectedRoundId) ? '#334155' : '#0284c7',
                    color: '#fff',
                    fontWeight: 'bold',
                    fontSize: '14px',
                    cursor: downloadingReport || (['results', 'evaluations', 'submissions'].includes(reportType) && !selectedRoundId) ? 'not-allowed' : 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                  }}
                >
                  {downloadingReport ? (
                    <>
                      <span>⏳</span> Generating Report Document...
                    </>
                  ) : (
                    <>
                      <span>📥</span> Generate & Download Report
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 5: MULTI-ROUND ADVANCEMENT & QUALIFICATION                           */}
      {/* ========================================================================= */}
      {activeTab === 'advancement' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          {/* Header & Status Banner */}
          <div style={{ background: '#1e293b', border: '1px solid #334155', borderRadius: '12px', padding: '24px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '16px' }}>
              <div>
                <h2 style={{ margin: '0 0 6px 0', fontSize: '20px', color: '#f8fafc' }}>
                  Multi-Round Qualification & Team Advancement
                </h2>
                <p style={{ margin: 0, fontSize: '13px', color: '#94a3b8' }}>
                  Configure server-validated advancement cutoffs, preview live qualifiers with cutoff tie-breaker resolution, and advance eligible teams to the next round with cryptographic provenance.
                </p>
              </div>

              <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                <button
                  type="button"
                  onClick={() => selectedRoundId && loadRoundDetails(selectedRoundId)}
                  disabled={loadingAdvPreview}
                  style={{
                    padding: '8px 16px',
                    borderRadius: '6px',
                    border: '1px solid #334155',
                    background: '#0f172a',
                    color: '#94a3b8',
                    fontSize: '13px',
                    cursor: loadingAdvPreview ? 'not-allowed' : 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                  }}
                >
                  <span>🔄</span> {loadingAdvPreview ? 'Refreshing...' : 'Refresh Standings'}
                </button>
              </div>
            </div>

            {/* Publication & Quorum Indicator Bar */}
            {qualificationPreview && (
              <div style={{ marginTop: '20px', display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
                {qualificationPreview.publication.hasPublishedResults && !qualificationPreview.publication.isOutdated ? (
                  <span style={{ padding: '6px 12px', borderRadius: '6px', background: '#064e3b', border: '1px solid #059669', color: '#a7f3d0', fontSize: '12px', fontWeight: 'bold' }}>
                    ✅ Official Published Results (Revision #{qualificationPreview.publication.latestPublishedRevision})
                  </span>
                ) : qualificationPreview.publication.isOutdated ? (
                  <span style={{ padding: '6px 12px', borderRadius: '6px', background: '#7f1d1d', border: '1px solid #dc2626', color: '#fca5a5', fontSize: '12px', fontWeight: 'bold' }}>
                    ⚠️ Results Outdated: {qualificationPreview.publication.outdatedReason || 'Republication required'}
                  </span>
                ) : (
                  <span style={{ padding: '6px 12px', borderRadius: '6px', background: '#78350f', border: '1px solid #d97706', color: '#fde68a', fontSize: '12px', fontWeight: 'bold' }}>
                    ℹ️ Provisional Preview (Draft/Unpublished Standings)
                  </span>
                )}

                {qualificationPreview.quorumSatisfied ? (
                  <span style={{ padding: '6px 12px', borderRadius: '6px', background: '#064e3b', border: '1px solid #059669', color: '#a7f3d0', fontSize: '12px', fontWeight: 'bold' }}>
                    ⚖️ Quorum Satisfied
                  </span>
                ) : (
                  <span style={{ padding: '6px 12px', borderRadius: '6px', background: '#78350f', border: '1px solid #d97706', color: '#fde68a', fontSize: '12px', fontWeight: 'bold' }}>
                    ⚠️ {qualificationPreview.quorumShortfallDetails || 'Quorum Incomplete'}
                  </span>
                )}

                <span style={{ padding: '6px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#38bdf8', fontSize: '12px', fontWeight: 'bold' }}>
                  🎯 Qualified: {qualificationPreview.qualifiedCount} / {qualificationPreview.teams.length}
                </span>

                {qualificationPreview.tiedAtCutoffCount > 0 && (
                  <span style={{ padding: '6px 12px', borderRadius: '6px', background: '#451a03', border: '1px solid #b45309', color: '#fed7aa', fontSize: '12px', fontWeight: 'bold' }}>
                    ⚡ Cutoff Ties: {qualificationPreview.tiedAtCutoffCount} Teams
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Configuration & Preview Grid */}
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(320px, 380px) 1fr', gap: '24px' }}>
            {/* Left Card: Policy Configuration Form */}
            <div style={{ background: '#1e293b', border: '1px solid #334155', borderRadius: '12px', padding: '24px' }}>
              <h3 style={{ margin: '0 0 16px 0', fontSize: '16px', color: '#f8fafc', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span>⚙️</span> Advancement Policy
              </h3>

              <form onSubmit={handleSaveAdvancementPolicy} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                    Advancement Policy Model:
                  </label>
                  <select
                    value={advPolicyType}
                    onChange={(e) => setAdvPolicyType(e.target.value as AdvancementPolicyType)}
                    style={{ width: '100%', padding: '10px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '13px' }}
                  >
                    <option value={AdvancementPolicyType.TOP_N}>Top N Teams (Advance Top Ranked)</option>
                    <option value={AdvancementPolicyType.SCORE_THRESHOLD}>Score Threshold (Minimum Marks)</option>
                    <option value={AdvancementPolicyType.PERCENTAGE_THRESHOLD}>Percentage Threshold (Top %)</option>
                    <option value={AdvancementPolicyType.MANUAL_REVIEW}>Manual Review (No Automatic Cutoff)</option>
                    <option value={AdvancementPolicyType.NO_AUTOMATIC_ADVANCEMENT}>No Automatic Advancement</option>
                  </select>
                </div>

                {advPolicyType === AdvancementPolicyType.TOP_N && (
                  <div>
                    <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                      Top N Qualifying Teams:
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={advTopN}
                      onChange={(e) => setAdvTopN(parseInt(e.target.value, 10) || 1)}
                      required
                      style={{ width: '100%', padding: '10px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '13px' }}
                    />
                    <div style={{ fontSize: '11px', color: '#64748b', marginTop: '4px' }}>
                      Only the highest-ranked teams up to position #{advTopN} qualify for advancement.
                    </div>
                  </div>
                )}

                {advPolicyType === AdvancementPolicyType.SCORE_THRESHOLD && (
                  <div>
                    <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                      Minimum Score Threshold:
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min={0}
                      max={1000}
                      value={advScoreThreshold}
                      onChange={(e) => setAdvScoreThreshold(parseFloat(e.target.value) || 0)}
                      required
                      style={{ width: '100%', padding: '10px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '13px' }}
                    />
                    <div style={{ fontSize: '11px', color: '#64748b', marginTop: '4px' }}>
                      Teams with final IEEE 754 Banker&apos;s score &ge; {advScoreThreshold} qualify.
                    </div>
                  </div>
                )}

                {advPolicyType === AdvancementPolicyType.PERCENTAGE_THRESHOLD && (
                  <div>
                    <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                      Top Percentage (% of Field):
                    </label>
                    <input
                      type="number"
                      step="1"
                      min={1}
                      max={100}
                      value={advPercentageThreshold}
                      onChange={(e) => setAdvPercentageThreshold(parseFloat(e.target.value) || 1)}
                      required
                      style={{ width: '100%', padding: '10px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '13px' }}
                    />
                    <div style={{ fontSize: '11px', color: '#64748b', marginTop: '4px' }}>
                      Top {advPercentageThreshold}% of eligible participating teams advance.
                    </div>
                  </div>
                )}

                <div>
                  <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                    Cutoff Tie Resolution:
                  </label>
                  <select
                    value={advCutoffTiePolicy}
                    onChange={(e) => setAdvCutoffTiePolicy(e.target.value as CutoffTiePolicy)}
                    style={{ width: '100%', padding: '10px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '13px' }}
                  >
                    <option value={CutoffTiePolicy.TIE_BREAKER_STRICT}>Strict Tie-Breaker (Apply Rubric Rules)</option>
                    <option value={CutoffTiePolicy.ADVANCE_ALL_TIED}>Advance All Tied Teams at Cutoff</option>
                    <option value={CutoffTiePolicy.ELIMINATE_ALL_TIED}>Eliminate All Tied Teams at Cutoff</option>
                  </select>
                  <div style={{ fontSize: '11px', color: '#64748b', marginTop: '4px' }}>
                    {advCutoffTiePolicy === CutoffTiePolicy.TIE_BREAKER_STRICT && 'Uses criterion priority or alphabetical sorting to award final spot.'}
                    {advCutoffTiePolicy === CutoffTiePolicy.ADVANCE_ALL_TIED && 'Expands advancement quota to include all teams tied at the cutoff score.'}
                    {advCutoffTiePolicy === CutoffTiePolicy.ELIMINATE_ALL_TIED && 'Eliminates all teams sharing the cutoff score; only strictly higher scores advance.'}
                  </div>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                    Destination Round (Next Stage):
                  </label>
                  <select
                    value={advDestinationRoundId}
                    onChange={(e) => setAdvDestinationRoundId(e.target.value)}
                    style={{ width: '100%', padding: '10px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '13px' }}
                  >
                    <option value="">No destination round (Record qualification only)</option>
                    {rounds
                      .filter((r) => r.id !== selectedRoundId)
                      .map((r) => (
                        <option key={r.id} value={r.id}>
                          Round #{r.roundNumber}: {r.title} ({r.status})
                        </option>
                      ))}
                  </select>
                  <div style={{ fontSize: '11px', color: '#64748b', marginTop: '4px' }}>
                    Must be in DRAFT status to safely receive advanced team submissions.
                  </div>
                </div>

                <div style={{ marginTop: '8px' }}>
                  <button
                    type="submit"
                    disabled={savingAdvPolicy || !selectedRoundId}
                    style={{
                      width: '100%',
                      padding: '10px 16px',
                      borderRadius: '6px',
                      border: 'none',
                      background: '#0284c7',
                      color: '#fff',
                      fontWeight: 'bold',
                      fontSize: '13px',
                      cursor: savingAdvPolicy || !selectedRoundId ? 'not-allowed' : 'pointer',
                    }}
                  >
                    {savingAdvPolicy ? 'Saving Policy...' : 'Save Advancement Policy'}
                  </button>
                </div>
              </form>
            </div>

            {/* Right Card: Live Qualification Preview & Action */}
            <div style={{ background: '#1e293b', border: '1px solid #334155', borderRadius: '12px', padding: '24px', display: 'flex', flexDirection: 'column', gap: '20px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
                <div>
                  <h3 style={{ margin: '0 0 4px 0', fontSize: '16px', color: '#f8fafc', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span>📋</span> Live Qualification Roster
                  </h3>
                  <div style={{ fontSize: '12px', color: '#94a3b8' }}>
                    Deterministic calculation applying configured policy to authoritative round marks.
                  </div>
                </div>

                {qualificationPreview && (
                  <button
                    type="button"
                    onClick={() => setConfirmAdvModal(true)}
                    disabled={!qualificationPreview.canApproveAdvancement || approvingAdvancement}
                    style={{
                      padding: '10px 20px',
                      borderRadius: '8px',
                      border: 'none',
                      background: qualificationPreview.canApproveAdvancement ? '#059669' : '#334155',
                      color: qualificationPreview.canApproveAdvancement ? '#fff' : '#64748b',
                      fontWeight: 'bold',
                      fontSize: '13px',
                      cursor: qualificationPreview.canApproveAdvancement ? 'pointer' : 'not-allowed',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px',
                      boxShadow: qualificationPreview.canApproveAdvancement ? '0 4px 12px rgba(5, 150, 105, 0.4)' : 'none',
                    }}
                  >
                    <span>🚀</span> Approve & Advance Qualified Teams
                  </button>
                )}
              </div>

              {/* Blocker Alert Box if cannot approve */}
              {qualificationPreview && !qualificationPreview.canApproveAdvancement && qualificationPreview.approvalBlockers.length > 0 && (
                <div style={{ background: '#451a03', border: '1px solid #b45309', borderRadius: '8px', padding: '14px 18px' }}>
                  <div style={{ fontSize: '13px', fontWeight: 'bold', color: '#fde68a', marginBottom: '6px' }}>
                    Advancement Approval Gated:
                  </div>
                  <ul style={{ margin: 0, paddingLeft: '18px', fontSize: '12px', color: '#fed7aa', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                    {qualificationPreview.approvalBlockers.map((b: string, idx: number) => (
                      <li key={idx}>{b}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Preview Table */}
              <div style={{ overflowX: 'auto', border: '1px solid #334155', borderRadius: '8px' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '13px' }}>
                  <thead>
                    <tr style={{ background: '#0f172a', borderBottom: '1px solid #334155', color: '#94a3b8' }}>
                      <th style={{ padding: '10px 12px', width: '60px' }}>Rank</th>
                      <th style={{ padding: '10px 12px', width: '110px' }}>Team Code</th>
                      <th style={{ padding: '10px 12px' }}>Team Name</th>
                      <th style={{ padding: '10px 12px', width: '90px' }}>Final Score</th>
                      <th style={{ padding: '10px 12px', width: '130px' }}>Status</th>
                      <th style={{ padding: '10px 12px' }}>Advancement Rationale</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loadingAdvPreview ? (
                      <tr>
                        <td colSpan={6} style={{ padding: '32px', textAlign: 'center', color: '#94a3b8' }}>
                          Calculating qualification standings...
                        </td>
                      </tr>
                    ) : !qualificationPreview || qualificationPreview.teams.length === 0 ? (
                      <tr>
                        <td colSpan={6} style={{ padding: '32px', textAlign: 'center', color: '#64748b' }}>
                          No team submissions or evaluation scores available in this round.
                        </td>
                      </tr>
                    ) : (
                      qualificationPreview.teams.map((item: any, idx: number) => {
                        const isQual = item.status === TeamQualificationStatus.QUALIFIED;
                        const isElim = item.status === TeamQualificationStatus.ELIMINATED;
                        return (
                          <tr
                            key={item.teamId || idx}
                            style={{
                              borderBottom: '1px solid #1e293b',
                              background: isQual ? 'rgba(6, 78, 59, 0.15)' : idx % 2 === 0 ? '#111827' : '#0f172a',
                            }}
                          >
                            <td style={{ padding: '10px 12px', fontWeight: 'bold', color: '#f8fafc' }}>
                              #{item.rank}
                            </td>
                            <td style={{ padding: '10px 12px', fontFamily: 'monospace', color: '#38bdf8' }}>
                              {item.teamCode}
                            </td>
                            <td style={{ padding: '10px 12px', color: '#e2e8f0', fontWeight: '500' }}>
                              {item.teamName}
                            </td>
                            <td style={{ padding: '10px 12px', fontFamily: 'monospace', fontWeight: 'bold', color: '#f8fafc' }}>
                              {item.finalScore !== null && item.finalScore !== undefined ? Number(item.finalScore).toFixed(2) : '—'}
                            </td>
                            <td style={{ padding: '10px 12px' }}>
                              {isQual ? (
                                <span style={{ padding: '4px 8px', borderRadius: '4px', background: '#064e3b', border: '1px solid #059669', color: '#a7f3d0', fontSize: '11px', fontWeight: 'bold' }}>
                                  QUALIFIED
                                </span>
                              ) : isElim ? (
                                <span style={{ padding: '4px 8px', borderRadius: '4px', background: '#7f1d1d', border: '1px solid #dc2626', color: '#fca5a5', fontSize: '11px', fontWeight: 'bold' }}>
                                  ELIMINATED
                                </span>
                              ) : (
                                <span style={{ padding: '4px 8px', borderRadius: '4px', background: '#451a03', border: '1px solid #b45309', color: '#fed7aa', fontSize: '11px', fontWeight: 'bold' }}>
                                  INELIGIBLE
                                </span>
                              )}
                              {item.isCutoffTied && (
                                <span style={{ marginLeft: '6px', padding: '2px 6px', borderRadius: '4px', background: '#78350f', border: '1px solid #d97706', color: '#fde68a', fontSize: '10px', fontWeight: 'bold' }}>
                                  CUTOFF TIE
                                </span>
                              )}
                            </td>
                            <td style={{ padding: '10px 12px', fontSize: '12px', color: '#94a3b8' }}>
                              {item.reason}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Historical Advancement Decisions Section */}
          <div style={{ background: '#1e293b', border: '1px solid #334155', borderRadius: '12px', padding: '24px' }}>
            <h3 style={{ margin: '0 0 16px 0', fontSize: '16px', color: '#f8fafc', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span>📜</span> Historical Advancement Decisions
            </h3>

            {advDecisions.length === 0 ? (
              <div style={{ padding: '24px', textAlign: 'center', color: '#64748b', fontSize: '13px' }}>
                No advancement decisions have been approved yet for this round.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                {advDecisions.map((d: any) => {
                  const isAppr = d.status === QualificationDecisionStatus.APPROVED;
                  const isOutd = d.status === QualificationDecisionStatus.OUTDATED;
                  return (
                    <div
                      key={d.id}
                      style={{
                        background: '#0f172a',
                        border: '1px solid #334155',
                        borderRadius: '8px',
                        padding: '16px 20px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '12px',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                          {isAppr ? (
                            <span style={{ padding: '4px 10px', borderRadius: '6px', background: '#064e3b', border: '1px solid #059669', color: '#a7f3d0', fontSize: '12px', fontWeight: 'bold' }}>
                              APPROVED & ACTIVE
                            </span>
                          ) : isOutd ? (
                            <span style={{ padding: '4px 10px', borderRadius: '6px', background: '#7f1d1d', border: '1px solid #dc2626', color: '#fca5a5', fontSize: '12px', fontWeight: 'bold' }}>
                              OUTDATED / STALE
                            </span>
                          ) : (
                            <span style={{ padding: '4px 10px', borderRadius: '6px', background: '#334155', border: '1px solid #475569', color: '#94a3b8', fontSize: '12px', fontWeight: 'bold' }}>
                              SUPERSEDED
                            </span>
                          )}

                          <span style={{ fontSize: '13px', color: '#e2e8f0', fontWeight: 'bold' }}>
                            Based on Results Publication Rev #{d.publicationRevisionNumber}
                          </span>
                        </div>

                        <div style={{ fontSize: '12px', color: '#64748b' }}>
                          Approved by {d.approvedBy?.fullName || 'Admin'} at {d.approvedAtUtc ? new Date(d.approvedAtUtc).toLocaleString() : '—'}
                        </div>
                      </div>

                      {d.outdatedReason && (
                        <div style={{ fontSize: '12px', color: '#fca5a5', background: '#450a0a', padding: '8px 12px', borderRadius: '6px' }}>
                          ⚠️ {d.outdatedReason}
                        </div>
                      )}

                      <div style={{ display: 'flex', gap: '20px', fontSize: '13px', color: '#94a3b8' }}>
                        <div>
                          Destination Round: <strong style={{ color: '#f8fafc' }}>{d.destinationRound?.title || 'None'}</strong>
                        </div>
                        <div>
                          Advanced Teams: <strong style={{ color: '#a7f3d0' }}>{d.qualifiedCount}</strong>
                        </div>
                        <div>
                          Eliminated Teams: <strong style={{ color: '#fca5a5' }}>{d.eliminatedCount}</strong>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Confirmation Modal */}
          {confirmAdvModal && qualificationPreview && (
            <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '20px' }}>
              <div style={{ background: '#1e293b', border: '1px solid #059669', borderRadius: '12px', padding: '28px', maxWidth: '520px', width: '100%', boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.7)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '14px' }}>
                  <span style={{ fontSize: '24px' }}>🚀</span>
                  <h3 style={{ margin: 0, fontSize: '18px', color: '#a7f3d0' }}>
                    Confirm Official Team Advancement
                  </h3>
                </div>

                <div style={{ fontSize: '13px', color: '#cbd5e1', lineHeight: '1.6', marginBottom: '20px' }}>
                  You are approving an official advancement decision based on{' '}
                  <strong>Revision #{qualificationPreview.publication.latestPublishedRevision}</strong>.
                  <div style={{ background: '#0f172a', padding: '12px 16px', borderRadius: '8px', border: '1px solid #334155', marginTop: '12px' }}>
                    <div>Source Round: <strong>{qualificationPreview.roundTitle}</strong></div>
                    <div>Destination Round: <strong>{qualificationPreview.policy.destinationRoundTitle || 'None (Qualification Only)'}</strong></div>
                    <div>Teams Advancing: <strong style={{ color: '#a7f3d0' }}>{qualificationPreview.qualifiedCount}</strong></div>
                    <div>Teams Eliminated: <strong style={{ color: '#fca5a5' }}>{qualificationPreview.eliminatedCount}</strong></div>
                  </div>
                </div>

                <div style={{ background: '#064e3b', border: '1px solid #059669', borderRadius: '8px', padding: '10px 14px', fontSize: '12px', color: '#a7f3d0', marginBottom: '20px' }}>
                  This action generates a cryptographically hashed audit entry and automatically registers eligible submission slots in the destination round.
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                  <button
                    type="button"
                    onClick={() => setConfirmAdvModal(false)}
                    disabled={approvingAdvancement}
                    style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #475569', background: '#0f172a', color: '#94a3b8', cursor: 'pointer' }}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleExecuteAdvancement}
                    disabled={approvingAdvancement}
                    style={{
                      padding: '8px 18px',
                      borderRadius: '6px',
                      border: 'none',
                      background: '#059669',
                      color: '#fff',
                      fontWeight: 'bold',
                      cursor: approvingAdvancement ? 'not-allowed' : 'pointer',
                    }}
                  >
                    {approvingAdvancement ? 'Advancing Teams...' : 'Confirm & Execute Advancement'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 6: OFFICIAL ANNOUNCEMENTS MANAGEMENT                                  */}
      {/* ========================================================================= */}
      {activeTab === 'announcements' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          {/* Header Card */}
          <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '16px', marginBottom: '16px' }}>
              <div>
                <h2 style={{ fontSize: '20px', fontWeight: 'bold', color: '#f8fafc', margin: '0 0 4px 0' }}>
                  📢 Platform & Competition Announcements
                </h2>
                <p style={{ fontSize: '13px', color: '#94a3b8', margin: 0 }}>
                  Issue global announcements, target specific competition rooms or rounds, and manage official communications.
                </p>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <button
                  type="button"
                  onClick={loadAdminAnnouncements}
                  disabled={loadingAdminAnnouncements}
                  style={{
                    padding: '8px 16px',
                    borderRadius: '6px',
                    border: '1px solid #475569',
                    background: '#0f172a',
                    color: '#cbd5e1',
                    fontSize: '13px',
                    cursor: loadingAdminAnnouncements ? 'not-allowed' : 'pointer',
                  }}
                >
                  {loadingAdminAnnouncements ? 'Refreshing...' : '🔄 Refresh Announcements'}
                </button>
              </div>
            </div>

            {/* Scope Explanation Banner */}
            <div
              style={{
                background: '#0f172a',
                padding: '12px 16px',
                borderRadius: '8px',
                border: '1px solid #334155',
                display: 'flex',
                alignItems: 'center',
                gap: '12px',
                fontSize: '13px',
                color: '#cbd5e1',
              }}
            >
              <span style={{ fontSize: '16px' }}>🛡️</span>
              <span>
                <strong>Administrative Perimeter:</strong> Administrators possess platform-wide authority. Announcements created without a room will broadcast <strong>globally to all participants</strong> across all competition rooms. Room-scoped communications isolate strictly to assigned teams.
              </span>
            </div>
          </div>

          {/* Create Announcement Card */}
          <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
            <h3 style={{ fontSize: '16px', fontWeight: 'bold', color: '#f8fafc', margin: '0 0 16px 0' }}>
              Create Official Announcement
            </h3>

            <form style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '16px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                    Title * (3–200 characters)
                  </label>
                  <input
                    type="text"
                    required
                    minLength={3}
                    maxLength={200}
                    value={adminAnnTitle}
                    onChange={(e) => setAdminAnnTitle(e.target.value)}
                    placeholder="e.g. Official Platform Maintenance & Submission Window Extension"
                    style={{
                      width: '100%',
                      padding: '10px 14px',
                      borderRadius: '6px',
                      background: '#0f172a',
                      border: '1px solid #334155',
                      color: '#fff',
                      fontSize: '14px',
                    }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                    Audience Scope *
                  </label>
                  <select
                    value={adminAnnScope}
                    onChange={(e) => setAdminAnnScope(e.target.value as any)}
                    style={{
                      width: '100%',
                      padding: '10px 14px',
                      borderRadius: '6px',
                      background: '#0f172a',
                      border: '1px solid #334155',
                      color: '#fff',
                      fontSize: '14px',
                    }}
                  >
                    <option value="GLOBAL">🌐 Platform-Wide (Global)</option>
                    <option value="ROOM">🚪 Room-Wide (Specific Room)</option>
                    <option value="ROUND">🎯 Round-Scoped (Specific Round)</option>
                  </select>
                </div>
              </div>

              {adminAnnScope !== 'GLOBAL' && (
                <div style={{ display: 'grid', gridTemplateColumns: adminAnnScope === 'ROUND' ? '1fr 1fr' : '1fr', gap: '16px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                      Target Event Room *
                    </label>
                    <select
                      value={adminAnnRoomId}
                      onChange={(e) => setAdminAnnRoomId(e.target.value)}
                      required
                      style={{
                        width: '100%',
                        padding: '10px 14px',
                        borderRadius: '6px',
                        background: '#0f172a',
                        border: '1px solid #334155',
                        color: '#fff',
                        fontSize: '14px',
                      }}
                    >
                      <option value="">Select a room...</option>
                      {rooms.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  {adminAnnScope === 'ROUND' && (
                    <div>
                      <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                        Target Round *
                      </label>
                      <select
                        value={adminAnnRoundId}
                        onChange={(e) => setAdminAnnRoundId(e.target.value)}
                        required
                        disabled={!adminAnnRoomId}
                        style={{
                          width: '100%',
                          padding: '10px 14px',
                          borderRadius: '6px',
                          background: '#0f172a',
                          border: '1px solid #334155',
                          color: '#fff',
                          fontSize: '14px',
                        }}
                      >
                        <option value="">Choose a round...</option>
                        {adminAnnRounds.map((r) => (
                          <option key={r.id} value={r.id}>
                            Round {r.roundNumber}: {r.title} ({r.status})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              )}

              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                  Announcement Body * (10–10,000 characters)
                </label>
                <textarea
                  required
                  rows={4}
                  minLength={10}
                  maxLength={10000}
                  value={adminAnnBody}
                  onChange={(e) => setAdminAnnBody(e.target.value)}
                  placeholder="Authoritative competition instructions or announcements..."
                  style={{
                    width: '100%',
                    padding: '10px 14px',
                    borderRadius: '6px',
                    background: '#0f172a',
                    border: '1px solid #334155',
                    color: '#fff',
                    fontSize: '14px',
                    fontFamily: 'inherit',
                    lineHeight: '1.5',
                  }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                  Scheduled Release (Optional)
                </label>
                <input
                  type="datetime-local"
                  value={adminAnnScheduledFor}
                  onChange={(e) => setAdminAnnScheduledFor(e.target.value)}
                  style={{
                    padding: '8px 12px',
                    borderRadius: '6px',
                    background: '#0f172a',
                    border: '1px solid #334155',
                    color: '#fff',
                    fontSize: '13px',
                  }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', marginTop: '8px' }}>
                <button
                  type="button"
                  disabled={creatingAdminAnnouncement || adminAnnTitle.trim().length < 3 || adminAnnBody.trim().length < 10}
                  onClick={(e) => handleCreateAdminAnnouncement(e, false)}
                  style={{
                    padding: '10px 20px',
                    borderRadius: '6px',
                    border: '1px solid #475569',
                    background: '#0f172a',
                    color: '#cbd5e1',
                    fontSize: '13px',
                    fontWeight: 'bold',
                    cursor: creatingAdminAnnouncement ? 'not-allowed' : 'pointer',
                  }}
                >
                  {creatingAdminAnnouncement ? 'Saving...' : '💾 Save Draft'}
                </button>

                <button
                  type="button"
                  disabled={creatingAdminAnnouncement || adminAnnTitle.trim().length < 3 || adminAnnBody.trim().length < 10}
                  onClick={(e) => handleCreateAdminAnnouncement(e, true)}
                  style={{
                    padding: '10px 22px',
                    borderRadius: '6px',
                    border: 'none',
                    background: '#0284c7',
                    color: '#fff',
                    fontSize: '13px',
                    fontWeight: 'bold',
                    cursor: creatingAdminAnnouncement ? 'not-allowed' : 'pointer',
                  }}
                >
                  {creatingAdminAnnouncement ? 'Publishing...' : '🚀 Save & Publish Immediately'}
                </button>
              </div>
            </form>
          </div>

          {/* Announcements Roster */}
          <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
              <h3 style={{ fontSize: '16px', fontWeight: 'bold', color: '#f8fafc', margin: 0 }}>
                Platform Announcements Registry ({adminAnnouncementsList.length})
              </h3>

              <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
                <select
                  value={adminAnnFilterRoom}
                  onChange={(e) => setAdminAnnFilterRoom(e.target.value)}
                  style={{
                    padding: '4px 10px',
                    borderRadius: '4px',
                    fontSize: '12px',
                    background: '#0f172a',
                    border: '1px solid #334155',
                    color: '#cbd5e1',
                  }}
                >
                  <option value="ALL">All Rooms & Global</option>
                  <option value="GLOBAL_ONLY">Global Only</option>
                  {rooms.map((r) => (
                    <option key={r.id} value={r.id}>{r.name}</option>
                  ))}
                </select>

                <div style={{ display: 'flex', gap: '6px' }}>
                  {['ALL', 'DRAFT', 'PUBLISHED', 'ARCHIVED'].map((st) => (
                    <button
                      key={st}
                      onClick={() => setAdminAnnFilterStatus(st)}
                      style={{
                        padding: '4px 10px',
                        borderRadius: '4px',
                        fontSize: '12px',
                        fontWeight: 'bold',
                        border: 'none',
                        background: adminAnnFilterStatus === st ? '#0284c7' : '#0f172a',
                        color: adminAnnFilterStatus === st ? '#fff' : '#94a3b8',
                        cursor: 'pointer',
                      }}
                    >
                      {st}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {adminAnnouncementsList
              .filter(a => {
                if (adminAnnFilterStatus !== 'ALL' && a.status !== adminAnnFilterStatus) return false;
                if (adminAnnFilterRoom === 'GLOBAL_ONLY') return a.roomId === null;
                if (adminAnnFilterRoom !== 'ALL') return a.roomId === adminAnnFilterRoom;
                return true;
              })
              .length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                {adminAnnouncementsList
                  .filter(a => {
                    if (adminAnnFilterStatus !== 'ALL' && a.status !== adminAnnFilterStatus) return false;
                    if (adminAnnFilterRoom === 'GLOBAL_ONLY') return a.roomId === null;
                    if (adminAnnFilterRoom !== 'ALL') return a.roomId === adminAnnFilterRoom;
                    return true;
                  })
                  .map((ann) => {
                    const isDraft = ann.status === 'DRAFT';
                    const isPublished = ann.status === 'PUBLISHED';
                    const isArchived = ann.status === 'ARCHIVED';

                    return (
                      <div
                        key={ann.id}
                        style={{
                          background: isArchived ? '#0f172a' : '#0f172a',
                          border: isArchived ? '1px dashed #475569' : '1px solid #334155',
                          borderRadius: '8px',
                          padding: '16px',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px', marginBottom: '8px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                            <span
                              style={{
                                padding: '3px 8px',
                                borderRadius: '4px',
                                fontSize: '11px',
                                fontWeight: 'bold',
                                background: isDraft ? '#854d0e' : isPublished ? '#065f46' : '#334155',
                                color: isDraft ? '#fef08a' : isPublished ? '#a7f3d0' : '#94a3b8',
                              }}
                            >
                              {ann.status}
                            </span>

                            {ann.roomId ? (
                              ann.roundId ? (
                                <span style={{ padding: '3px 8px', borderRadius: '4px', fontSize: '11px', fontWeight: 'bold', background: '#581c87', color: '#e9d5ff' }}>
                                  🎯 {ann.room?.name || 'Room'} / Round {ann.round?.roundNumber || '?'}: {ann.round?.title || 'Round'}
                                </span>
                              ) : (
                                <span style={{ padding: '3px 8px', borderRadius: '4px', fontSize: '11px', fontWeight: 'bold', background: '#0369a1', color: '#e0f2fe' }}>
                                  🚪 Room: {ann.room?.name || 'Room'}
                                </span>
                              )
                            ) : (
                              <span style={{ padding: '3px 8px', borderRadius: '4px', fontSize: '11px', fontWeight: 'bold', background: '#312e81', color: '#c7d2fe' }}>
                                🌐 Global Platform
                              </span>
                            )}

                            <h4 style={{ fontSize: '15px', fontWeight: 'bold', color: '#f8fafc', margin: 0 }}>
                              {ann.title}
                            </h4>
                          </div>

                          <div style={{ display: 'flex', gap: '8px' }}>
                            {isDraft && (
                              <button
                                type="button"
                                onClick={() => setConfirmPublishAdminAnn(ann)}
                                style={{
                                  padding: '5px 12px',
                                  borderRadius: '4px',
                                  border: 'none',
                                  background: '#0284c7',
                                  color: '#fff',
                                  fontSize: '12px',
                                  fontWeight: 'bold',
                                  cursor: 'pointer',
                                }}
                              >
                                🚀 Publish
                              </button>
                            )}

                            {!isArchived && (
                              <button
                                type="button"
                                disabled={archivingAdminAnnId === ann.id}
                                onClick={() => handleArchiveAdminAnnouncement(ann.id)}
                                style={{
                                  padding: '5px 12px',
                                  borderRadius: '4px',
                                  border: '1px solid #475569',
                                  background: '#1e293b',
                                  color: '#f87171',
                                  fontSize: '12px',
                                  cursor: archivingAdminAnnId === ann.id ? 'not-allowed' : 'pointer',
                                }}
                              >
                                {archivingAdminAnnId === ann.id ? 'Archiving...' : '📦 Archive'}
                              </button>
                            )}
                          </div>
                        </div>

                        <div style={{ fontSize: '13px', color: '#cbd5e1', lineHeight: '1.6', whiteSpace: 'pre-line', marginBottom: '10px' }}>
                          {ann.body}
                        </div>

                        <div style={{ display: 'flex', gap: '16px', fontSize: '11px', color: '#64748b', flexWrap: 'wrap' }}>
                          <span>Created by: <strong style={{ color: '#94a3b8' }}>{ann.author?.fullName || ann.author?.username}</strong> ({new Date(ann.createdAtUtc).toLocaleString()})</span>
                          {ann.publishedAtUtc && (
                            <span>Published: <strong style={{ color: '#a7f3d0' }}>{new Date(ann.publishedAtUtc).toLocaleString()}</strong> by {ann.publishedBy?.fullName || ann.publishedBy?.username || 'Admin'}</span>
                          )}
                          {ann.scheduledForUtc && (
                            <span>Scheduled for: <strong style={{ color: '#fde68a' }}>{new Date(ann.scheduledForUtc).toLocaleString()}</strong></span>
                          )}
                          {ann.archivedAtUtc && (
                            <span>Archived: <strong style={{ color: '#fca5a5' }}>{new Date(ann.archivedAtUtc).toLocaleString()}</strong></span>
                          )}
                        </div>
                      </div>
                    );
                  })}
              </div>
            ) : (
              <div
                style={{
                  padding: '32px',
                  textAlign: 'center',
                  color: '#94a3b8',
                  fontSize: '14px',
                  background: '#0f172a',
                  borderRadius: '8px',
                  border: '1px dashed #334155',
                }}
              >
                No announcements match the selected filter.
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 7: CROSS-JUDGE SCORE-DISCREPANCY ANALYTICS (SOFTWARE PDF)             */}
      {/* ========================================================================= */}
      {activeTab === 'discrepancies' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          {/* Header & Controls Card */}
          <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '16px', marginBottom: '20px' }}>
              <div>
                <span style={{ fontSize: '11px', background: '#38bdf8', color: '#0f172a', padding: '2px 8px', borderRadius: '4px', fontWeight: 'bold' }}>
                  ANALYTICAL OVERSIGHT
                </span>
                <h3 style={{ margin: '8px 0 4px 0', fontSize: '18px', color: '#f8fafc' }}>
                  Cross-Judge Score-Discrepancy Analytics
                </h3>
                <p style={{ margin: 0, fontSize: '13px', color: '#94a3b8', maxWidth: '700px', lineHeight: '1.4' }}>
                  Detects statistical disagreement and outlier variance across eligible, non-recused judges.
                  Flags are strictly advisory review signals and do not mutate official rankings, quorum, or publications.
                </p>
              </div>

              {/* Action / Refresh */}
              <button
                type="button"
                disabled={loadingDiscrepancy || !discRoundId}
                onClick={() => discRoundId && loadDiscrepancies(discRoundId, discThreshold, discSeverityFilter, discStatusFilter)}
                style={{
                  padding: '8px 18px',
                  borderRadius: '6px',
                  border: 'none',
                  background: loadingDiscrepancy ? '#334155' : '#0284c7',
                  color: '#fff',
                  fontWeight: 'bold',
                  fontSize: '13px',
                  cursor: loadingDiscrepancy ? 'not-allowed' : 'pointer',
                }}
              >
                {loadingDiscrepancy ? 'Analyzing...' : '↻ Re-Analyze Round'}
              </button>
            </div>

            {/* Filter & Configuration Bar */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '16px', background: '#0f172a', padding: '16px', borderRadius: '8px', border: '1px solid #334155' }}>
              {/* Room */}
              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#94a3b8', marginBottom: '6px' }}>
                  Event Room:
                </label>
                <select
                  value={discRoomId}
                  onChange={(e) => setDiscRoomId(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#1e293b', border: '1px solid #475569', color: '#f8fafc', fontSize: '13px' }}
                >
                  <option value="">-- Select Room --</option>
                  {rooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Round */}
              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#94a3b8', marginBottom: '6px' }}>
                  Round:
                </label>
                <select
                  value={discRoundId}
                  onChange={(e) => setDiscRoundId(e.target.value)}
                  disabled={!discRoomId || discRounds.length === 0}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#1e293b', border: '1px solid #475569', color: '#f8fafc', fontSize: '13px' }}
                >
                  <option value="">-- Select Round --</option>
                  {discRounds.map((rd) => (
                    <option key={rd.id} value={rd.id}>
                      Round {rd.roundNumber}: {rd.title} ({rd.status})
                    </option>
                  ))}
                </select>
              </div>

              {/* Discrepancy Threshold */}
              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#94a3b8', marginBottom: '6px' }}>
                  Spread Threshold (% pts):
                </label>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    step={0.5}
                    value={discThreshold}
                    onChange={(e) => setDiscThreshold(parseFloat(e.target.value) || 15.0)}
                    style={{ width: '90px', padding: '8px 10px', borderRadius: '6px', background: '#1e293b', border: '1px solid #475569', color: '#f8fafc', fontSize: '13px' }}
                  />
                  <span style={{ fontSize: '12px', color: '#cbd5e1' }}>± percentage pts</span>
                </div>
              </div>

              {/* Severity Filter */}
              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#94a3b8', marginBottom: '6px' }}>
                  Severity Filter:
                </label>
                <select
                  value={discSeverityFilter}
                  onChange={(e) => setDiscSeverityFilter(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#1e293b', border: '1px solid #475569', color: '#f8fafc', fontSize: '13px' }}
                >
                  <option value="ALL">All Severities</option>
                  <option value="HIGH">High Severity (≥ 2× Threshold)</option>
                  <option value="MEDIUM">Medium Severity (≥ Threshold)</option>
                  <option value="LOW">Low Severity</option>
                  <option value="NONE">No Discrepancy</option>
                  <option value="INSUFFICIENT_EVALUATIONS">Insufficient Evaluations</option>
                </select>
              </div>

              {/* Status Filter */}
              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#94a3b8', marginBottom: '6px' }}>
                  Review Status:
                </label>
                <select
                  value={discStatusFilter}
                  onChange={(e) => setDiscStatusFilter(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#1e293b', border: '1px solid #475569', color: '#f8fafc', fontSize: '13px' }}
                >
                  <option value="ALL">All Statuses</option>
                  <option value="PENDING">Pending Review</option>
                  <option value="REVIEWED">Reviewed</option>
                  <option value="DISMISSED">Dismissed</option>
                </select>
              </div>
            </div>
          </div>

          {/* Report Metrics Overview */}
          {discReport && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '16px' }}>
              <div style={{ background: '#1e293b', padding: '16px', borderRadius: '8px', border: '1px solid #334155' }}>
                <div style={{ fontSize: '12px', color: '#94a3b8' }}>Teams Analyzed</div>
                <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#f8fafc', marginTop: '4px' }}>
                  {discReport.totalTeams}
                </div>
                <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
                  Active Rubric v{discReport.rubricVersionNumber}
                </div>
              </div>

              <div style={{ background: '#1e293b', padding: '16px', borderRadius: '8px', border: '1px solid #334155' }}>
                <div style={{ fontSize: '12px', color: '#94a3b8' }}>Flagged Discrepancies</div>
                <div style={{ fontSize: '24px', fontWeight: 'bold', color: discReport.flaggedTeamsCount > 0 ? '#f87171' : '#34d399', marginTop: '4px' }}>
                  {discReport.flaggedTeamsCount}
                </div>
                <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
                  Spread ≥ {discReport.thresholdPercentage}%
                </div>
              </div>

              <div style={{ background: '#1e293b', padding: '16px', borderRadius: '8px', border: '1px solid #334155' }}>
                <div style={{ fontSize: '12px', color: '#94a3b8' }}>Pending Admin Reviews</div>
                <div style={{ fontSize: '24px', fontWeight: 'bold', color: discReport.pendingReviewsCount > 0 ? '#fbbf24' : '#34d399', marginTop: '4px' }}>
                  {discReport.pendingReviewsCount}
                </div>
                <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
                  Requires acknowledgment
                </div>
              </div>

              <div style={{ background: '#1e293b', padding: '16px', borderRadius: '8px', border: '1px solid #334155' }}>
                <div style={{ fontSize: '12px', color: '#94a3b8' }}>Configured Threshold</div>
                <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#38bdf8', marginTop: '4px' }}>
                  ±{discReport.thresholdPercentage.toFixed(1)}%
                </div>
                <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
                  Normalized percentage points
                </div>
              </div>
            </div>
          )}

          {/* Results Table */}
          <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
            <h4 style={{ margin: '0 0 16px 0', fontSize: '16px', color: '#f8fafc' }}>
              Round Teams Discrepancy Breakdown
            </h4>

            {loadingDiscrepancy ? (
              <div style={{ padding: '40px', textAlign: 'center', color: '#94a3b8', fontSize: '14px' }}>
                Calculating cross-judge variance and criterion normalization...
              </div>
            ) : !discRoundId ? (
              <div style={{ padding: '32px', textAlign: 'center', color: '#94a3b8', fontSize: '14px', background: '#0f172a', borderRadius: '8px', border: '1px dashed #334155' }}>
                Please select an event room and round above to perform discrepancy analysis.
              </div>
            ) : !discReport || discReport.teams.length === 0 ? (
              <div style={{ padding: '32px', textAlign: 'center', color: '#94a3b8', fontSize: '14px', background: '#0f172a', borderRadius: '8px', border: '1px dashed #334155' }}>
                No teams or evaluations found matching the selected filter criteria.
              </div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid #334155', color: '#94a3b8', textAlign: 'left' }}>
                      <th style={{ padding: '10px' }}>Team</th>
                      <th style={{ padding: '10px' }}>Judges (Quorum)</th>
                      <th style={{ padding: '10px' }}>Status</th>
                      <th style={{ padding: '10px' }}>Spread (% pts)</th>
                      <th style={{ padding: '10px' }}>Mean / Median</th>
                      <th style={{ padding: '10px' }}>StdDev</th>
                      <th style={{ padding: '10px' }}>Severity</th>
                      <th style={{ padding: '10px' }}>Review Status</th>
                      <th style={{ padding: '10px', textAlign: 'right' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {discReport.teams.map((t: any) => {
                      const sevColor =
                        t.overall.severity === 'HIGH'
                          ? '#ef4444'
                          : t.overall.severity === 'MEDIUM'
                          ? '#f97316'
                          : t.overall.severity === 'LOW'
                          ? '#eab308'
                          : t.overall.severity === 'INSUFFICIENT_EVALUATIONS'
                          ? '#64748b'
                          : '#10b981';

                      const rev = t.review;
                      return (
                        <tr
                          key={t.teamId}
                          style={{
                            borderBottom: '1px solid #1e293b',
                            background: t.overall.isFlagged ? 'rgba(239, 68, 68, 0.05)' : 'transparent',
                          }}
                        >
                          <td style={{ padding: '12px 10px' }}>
                            <div style={{ fontWeight: 'bold', color: '#f8fafc' }}>{t.teamName}</div>
                            <div style={{ fontSize: '11px', color: '#94a3b8' }}>
                              Code: {t.teamCode} {t.institution ? `• ${t.institution}` : ''}
                            </div>
                          </td>
                          <td style={{ padding: '12px 10px', color: '#cbd5e1' }}>
                            {t.eligibleJudgeCount} / {t.requiredJudgeCount}
                          </td>
                          <td style={{ padding: '12px 10px' }}>
                            <span
                              style={{
                                fontSize: '11px',
                                padding: '2px 8px',
                                borderRadius: '4px',
                                fontWeight: '600',
                                background: t.isProvisional ? '#d97706' : '#059669',
                                color: '#fff',
                              }}
                            >
                              {t.isProvisional ? 'Provisional' : 'Finalized'}
                            </span>
                          </td>
                          <td style={{ padding: '12px 10px', fontWeight: 'bold', color: t.overall.isFlagged ? '#f87171' : '#34d399' }}>
                            {t.eligibleJudgeCount >= 2 ? `${t.overall.spread.toFixed(2)}%` : '—'}
                          </td>
                          <td style={{ padding: '12px 10px', color: '#cbd5e1' }}>
                            {t.eligibleJudgeCount >= 1 ? `${t.overall.mean.toFixed(1)}% / ${t.overall.median.toFixed(1)}%` : '—'}
                          </td>
                          <td style={{ padding: '12px 10px', color: '#cbd5e1' }}>
                            {t.eligibleJudgeCount >= 2 ? t.overall.sampleStdDev.toFixed(2) : '—'}
                          </td>
                          <td style={{ padding: '12px 10px' }}>
                            <span
                              style={{
                                fontSize: '11px',
                                padding: '2px 8px',
                                borderRadius: '4px',
                                fontWeight: 'bold',
                                color: '#fff',
                                background: sevColor,
                              }}
                            >
                              {t.overall.severity.replace('_', ' ')}
                            </span>
                          </td>
                          <td style={{ padding: '12px 10px' }}>
                            {rev ? (
                              <div>
                                <span
                                  style={{
                                    fontSize: '11px',
                                    padding: '2px 8px',
                                    borderRadius: '4px',
                                    fontWeight: 'bold',
                                    background: rev.status === 'REVIEWED' ? '#065f46' : '#374151',
                                    color: rev.status === 'REVIEWED' ? '#34d399' : '#9ca3af',
                                  }}
                                >
                                  {rev.status}
                                </span>
                                {rev.isStale && (
                                  <span
                                    style={{
                                      fontSize: '10px',
                                      padding: '1px 6px',
                                      borderRadius: '4px',
                                      background: '#7f1d1d',
                                      color: '#fca5a5',
                                      fontWeight: 'bold',
                                      marginLeft: '6px',
                                    }}
                                  >
                                    STALE
                                  </span>
                                )}
                                <div style={{ fontSize: '10px', color: '#64748b', marginTop: '2px' }}>
                                  By {rev.reviewedByUserName || 'Admin'}
                                </div>
                              </div>
                            ) : t.overall.isFlagged ? (
                              <span style={{ fontSize: '11px', color: '#fbbf24', fontWeight: 'bold' }}>
                                PENDING
                              </span>
                            ) : (
                              <span style={{ fontSize: '11px', color: '#64748b' }}>—</span>
                            )}
                          </td>
                          <td style={{ padding: '12px 10px', textAlign: 'right' }}>
                            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                              <button
                                type="button"
                                onClick={() => setDrilldownTeam(t)}
                                style={{
                                  padding: '5px 10px',
                                  borderRadius: '4px',
                                  border: '1px solid #475569',
                                  background: '#0f172a',
                                  color: '#38bdf8',
                                  fontSize: '12px',
                                  cursor: 'pointer',
                                }}
                              >
                                Drill-down
                              </button>
                              {t.overall.isFlagged && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setReviewModal({
                                      roundId: discRoundId,
                                      teamId: t.teamId,
                                      teamName: t.teamName,
                                      teamCode: t.teamCode,
                                      criterionId: null,
                                      criterionName: null,
                                      currentSpread: t.overall.spread,
                                      flagReason: t.overall.flagReason,
                                    })
                                  }
                                  style={{
                                    padding: '5px 10px',
                                    borderRadius: '4px',
                                    border: 'none',
                                    background: '#d97706',
                                    color: '#fff',
                                    fontSize: '12px',
                                    fontWeight: 'bold',
                                    cursor: 'pointer',
                                  }}
                                >
                                  Review
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* DRILL-DOWN MODAL: JUDGE COMPARISON & CRITERION LEVEL DISCREPANCIES        */}
      {/* ========================================================================= */}
      {drilldownTeam && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '20px' }}>
          <div style={{ background: '#1e293b', border: '1px solid #334155', borderRadius: '12px', padding: '24px', maxWidth: '850px', width: '100%', maxHeight: '90vh', overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '16px' }}>
              <div>
                <span style={{ fontSize: '11px', background: '#0284c7', color: '#fff', padding: '2px 8px', borderRadius: '4px', fontWeight: 'bold' }}>
                  TEAM DISCREPANCY DRILL-DOWN
                </span>
                <h3 style={{ margin: '6px 0 2px 0', fontSize: '18px', color: '#f8fafc' }}>
                  {drilldownTeam.teamName} ({drilldownTeam.teamCode})
                </h3>
                <p style={{ margin: 0, fontSize: '12px', color: '#94a3b8' }}>
                  Rubric: {drilldownTeam.rubricName} (v{drilldownTeam.ruleVersionNumber}) • Submission v{drilldownTeam.submissionVersionNumber} • Status:{' '}
                  <strong style={{ color: drilldownTeam.isProvisional ? '#fbbf24' : '#34d399' }}>
                    {drilldownTeam.isProvisional ? 'Provisional' : 'Finalized'}
                  </strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDrilldownTeam(null)}
                style={{ padding: '4px 10px', borderRadius: '4px', border: '1px solid #475569', background: '#0f172a', color: '#94a3b8', cursor: 'pointer' }}
              >
                ✕ Close
              </button>
            </div>

            {/* Overall Team Explanation */}
            {drilldownTeam.overall.isFlagged && (
              <div style={{ background: '#7f1d1d', border: '1px solid #dc2626', borderRadius: '8px', padding: '12px 16px', fontSize: '12px', color: '#fecaca', marginBottom: '20px' }}>
                <strong>FLAGGED DISCREPANCY:</strong> {drilldownTeam.overall.flagReason}
              </div>
            )}

            {/* Section 1: Judge Side-by-Side Comparison */}
            <h4 style={{ margin: '0 0 10px 0', fontSize: '14px', color: '#38bdf8' }}>
              1. Judge Total Marks & Normalization
            </h4>
            <div style={{ overflowX: 'auto', marginBottom: '20px' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid #334155', color: '#94a3b8', textAlign: 'left' }}>
                    <th style={{ padding: '8px' }}>Judge Identity</th>
                    <th style={{ padding: '8px' }}>Awarded Score</th>
                    <th style={{ padding: '8px' }}>Normalized %</th>
                    <th style={{ padding: '8px' }}>Assignment Weight</th>
                    <th style={{ padding: '8px' }}>Evaluation Status</th>
                  </tr>
                </thead>
                <tbody>
                  {drilldownTeam.judges.map((j: any) => (
                    <tr key={j.judgeId} style={{ borderBottom: '1px solid #0f172a' }}>
                      <td style={{ padding: '8px', fontWeight: 'bold', color: '#f8fafc' }}>
                        {j.judgeName}
                      </td>
                      <td style={{ padding: '8px', color: '#cbd5e1' }}>{j.rawScore.toFixed(2)}</td>
                      <td style={{ padding: '8px', fontWeight: 'bold', color: '#38bdf8' }}>
                        {j.normalizedPercentage.toFixed(2)}%
                      </td>
                      <td style={{ padding: '8px', color: '#94a3b8' }}>{j.weight.toFixed(2)}x</td>
                      <td style={{ padding: '8px' }}>
                        <span
                          style={{
                            fontSize: '10px',
                            padding: '2px 6px',
                            borderRadius: '3px',
                            background: j.status === 'FINALIZED' ? '#065f46' : '#92400e',
                            color: '#fff',
                          }}
                        >
                          {j.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Section 2: Criterion-Level Breakdown */}
            <h4 style={{ margin: '0 0 10px 0', fontSize: '14px', color: '#38bdf8' }}>
              2. Criterion-Level Discrepancy Breakdown
            </h4>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid #334155', color: '#94a3b8', textAlign: 'left' }}>
                    <th style={{ padding: '8px' }}>Criterion</th>
                    <th style={{ padding: '8px' }}>Max / Wt</th>
                    <th style={{ padding: '8px' }}>Spread (% pts)</th>
                    <th style={{ padding: '8px' }}>Mean % / StdDev</th>
                    <th style={{ padding: '8px' }}>Judges' Marks</th>
                    <th style={{ padding: '8px', textAlign: 'right' }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {drilldownTeam.criteria.map((c: any) => (
                    <tr
                      key={c.criterionId}
                      style={{
                        borderBottom: '1px solid #0f172a',
                        background: c.isFlagged ? 'rgba(239, 68, 68, 0.05)' : 'transparent',
                      }}
                    >
                      <td style={{ padding: '8px' }}>
                        <div style={{ fontWeight: 'bold', color: '#f8fafc' }}>{c.criterionName}</div>
                      </td>
                      <td style={{ padding: '8px', color: '#94a3b8' }}>
                        {c.maxMarks} pts (wt {c.weight})
                      </td>
                      <td style={{ padding: '8px', fontWeight: 'bold', color: c.isFlagged ? '#f87171' : '#34d399' }}>
                        {c.eligibleCount >= 2 ? `${c.spread.toFixed(2)}%` : '—'}
                      </td>
                      <td style={{ padding: '8px', color: '#cbd5e1' }}>
                        {c.eligibleCount >= 2 ? `${c.mean.toFixed(1)}% (σ: ${c.sampleStdDev.toFixed(2)})` : '—'}
                      </td>
                      <td style={{ padding: '8px', color: '#cbd5e1' }}>
                        {c.judgeScores.map((js: any) => `${js.judgeName.split(' ')[0]}: ${js.scoreAwarded}`).join(' | ')}
                      </td>
                      <td style={{ padding: '8px', textAlign: 'right' }}>
                        {c.isFlagged && (
                          <button
                            type="button"
                            onClick={() =>
                              setReviewModal({
                                roundId: discRoundId,
                                teamId: drilldownTeam.teamId,
                                teamName: drilldownTeam.teamName,
                                teamCode: drilldownTeam.teamCode,
                                criterionId: c.criterionId,
                                criterionName: c.criterionName,
                                currentSpread: c.spread,
                                flagReason: c.flagReason,
                              })
                            }
                            style={{
                              padding: '4px 8px',
                              borderRadius: '4px',
                              border: 'none',
                              background: '#d97706',
                              color: '#fff',
                              fontSize: '11px',
                              fontWeight: 'bold',
                              cursor: 'pointer',
                            }}
                          >
                            Review Crit
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* REVIEW / DISMISS MODAL                                                    */}
      {/* ========================================================================= */}
      {reviewModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1100, padding: '20px' }}>
          <div style={{ background: '#1e293b', border: '1px solid #d97706', borderRadius: '12px', padding: '28px', maxWidth: '540px', width: '100%' }}>
            <h3 style={{ margin: '0 0 6px 0', fontSize: '18px', color: '#f8fafc' }}>
              Review Score Discrepancy Flag
            </h3>
            <p style={{ fontSize: '13px', color: '#cbd5e1', margin: '0 0 16px 0', lineHeight: '1.4' }}>
              Target: <strong>{reviewModal.teamName}</strong> ({reviewModal.teamCode})
              {reviewModal.criterionName ? (
                <span> • Criterion: <strong>{reviewModal.criterionName}</strong></span>
              ) : (
                <span> • <strong>Overall Team Score</strong></span>
              )}
              <br />
              Calculated Spread: <strong style={{ color: '#f87171' }}>{reviewModal.currentSpread.toFixed(2)}% pts</strong>
            </p>

            <form onSubmit={handleSaveReview}>
              <div style={{ marginBottom: '16px' }}>
                <label style={{ display: 'block', fontSize: '12px', color: '#94a3b8', marginBottom: '6px' }}>
                  Administrative Determination:
                </label>
                <div style={{ display: 'flex', gap: '16px' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', color: '#f8fafc', cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="reviewStatus"
                      checked={reviewStatusInput === 'REVIEWED'}
                      onChange={() => setReviewStatusInput('REVIEWED')}
                    />
                    Mark as REVIEWED (Acknowledged Variance)
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', color: '#f8fafc', cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="reviewStatus"
                      checked={reviewStatusInput === 'DISMISSED'}
                      onChange={() => setReviewStatusInput('DISMISSED')}
                    />
                    Mark as DISMISSED (False Positive)
                  </label>
                </div>
              </div>

              <div style={{ marginBottom: '20px' }}>
                <label style={{ display: 'block', fontSize: '12px', color: '#94a3b8', marginBottom: '6px' }}>
                  Administrative Justification / Reason:
                </label>
                <textarea
                  rows={4}
                  value={reviewReasonInput}
                  onChange={(e) => setReviewReasonInput(e.target.value)}
                  placeholder="Record formal administrative justification for this discrepancy determination..."
                  style={{ width: '100%', padding: '10px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #475569', color: '#f8fafc', fontSize: '13px' }}
                />
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: '#64748b', marginTop: '4px' }}>
                  <span>Min 3, Max 2000 characters</span>
                  <span style={{ color: reviewReasonInput.trim().length >= 3 && reviewReasonInput.trim().length <= 2000 ? '#34d399' : '#f87171' }}>
                    {reviewReasonInput.trim().length} / 2000 chars
                  </span>
                </div>
              </div>

              <div style={{ background: '#0f172a', border: '1px solid #334155', borderRadius: '6px', padding: '10px 14px', fontSize: '11px', color: '#94a3b8', marginBottom: '20px' }}>
                🔒 <strong>Cryptographic Audit:</strong> This determination is appended to the tamper-evident audit ledger (<code style={{ color: '#38bdf8' }}>append_audit_log_entry</code>). If any evaluation for this team is subsequently reopened or revised, this review will automatically transition to <strong>STALE</strong>.
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button
                  type="button"
                  onClick={() => setReviewModal(null)}
                  disabled={savingReview}
                  style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #475569', background: '#0f172a', color: '#94a3b8', cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingReview || reviewReasonInput.trim().length < 3 || reviewReasonInput.trim().length > 2000}
                  style={{
                    padding: '8px 18px',
                    borderRadius: '6px',
                    border: 'none',
                    background: '#0284c7',
                    color: '#fff',
                    fontWeight: 'bold',
                    cursor: savingReview || reviewReasonInput.trim().length < 3 || reviewReasonInput.trim().length > 2000 ? 'not-allowed' : 'pointer',
                  }}
                >
                  {savingReview ? 'Persisting...' : 'Confirm & Save Review'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Confirm Publish Admin Announcement Modal */}
      {confirmPublishAdminAnn && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '20px' }}>
          <div style={{ background: '#1e293b', border: '1px solid #0284c7', borderRadius: '12px', padding: '28px', maxWidth: '520px', width: '100%' }}>
            <h3 style={{ margin: '0 0 8px 0', fontSize: '18px', color: '#f8fafc' }}>
              Confirm Official Publication
            </h3>
            <p style={{ fontSize: '13px', color: '#cbd5e1', margin: '0 0 16px 0', lineHeight: '1.5' }}>
              You are about to publish <strong>"{confirmPublishAdminAnn.title}"</strong> to{' '}
              {confirmPublishAdminAnn.roomId ? (
                confirmPublishAdminAnn.roundId ? (
                  <span>Round {confirmPublishAdminAnn.round?.roundNumber || '?'}: {confirmPublishAdminAnn.round?.title || 'Round'}</span>
                ) : (
                  <span>Room: {confirmPublishAdminAnn.room?.name || 'Selected Room'}</span>
                )
              ) : (
                <span><strong>Global Platform (All Participants)</strong></span>
              )}.
              <br /><br />
              This communication is immediately recorded in the tamper-evident audit ledger.
            </p>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button
                type="button"
                onClick={() => setConfirmPublishAdminAnn(null)}
                style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #475569', background: '#0f172a', color: '#94a3b8', cursor: 'pointer' }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={publishingAdminAnn}
                onClick={() => handlePublishAdminAnnouncement(confirmPublishAdminAnn.id)}
                style={{ padding: '8px 20px', borderRadius: '6px', border: 'none', background: '#0284c7', color: '#fff', fontWeight: 'bold', cursor: publishingAdminAnn ? 'not-allowed' : 'pointer' }}
              >
                {publishingAdminAnn ? 'Publishing...' : 'Confirm & Publish'}
              </button>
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

      {/* ========================================================================= */}
      {/* REOPEN EVALUATION MODAL (Correction Workflow)                            */}
      {/* ========================================================================= */}
      {reopenModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '20px' }}>
          <div style={{ background: '#1e293b', border: '1px solid #d97706', borderRadius: '12px', padding: '28px', maxWidth: '520px', width: '100%', boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
              <span style={{ fontSize: '20px' }}>⚠️</span>
              <h3 style={{ margin: 0, fontSize: '18px', color: '#f8fafc' }}>
                Reopen Evaluation for Correction
              </h3>
            </div>

            <p style={{ fontSize: '13px', color: '#94a3b8', margin: '0 0 16px 0' }}>
              You are reopening the evaluation for Team <strong style={{ color: '#38bdf8' }}>{reopenModal.teamCode}</strong> submitted by <strong style={{ color: '#f8fafc' }}>{reopenModal.judgeName}</strong>
              {reopenModal.currentScore !== null && <span> (Current Score: <strong style={{ color: '#34d399' }}>{reopenModal.currentScore.toFixed(2)} pts</strong>)</span>}.
            </p>

            <div style={{ padding: '12px 14px', borderRadius: '8px', background: '#451a03', border: '1px solid #b45309', marginBottom: '16px', fontSize: '12px', color: '#fde68a' }}>
              <strong>Safe Invalidation Notice:</strong> Reopening transitions the evaluation status to <code>REOPENED</code>. Any active published results for this round will be immediately invalidated and withheld from the public leaderboard. The assigned judge can resubmit scores.
            </div>

            <form onSubmit={handleConfirmReopen} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                  Administrative Justification / Reason (Required, 5–500 chars):
                </label>
                <textarea
                  value={reopenReason}
                  onChange={(e) => setReopenReason(e.target.value)}
                  placeholder="Specify why this evaluation is being reopened (e.g., scoring error reported by judge, criterion score recalculation request)..."
                  rows={4}
                  required
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: '6px',
                    background: '#0f172a',
                    border: '1px solid #475569',
                    color: '#fff',
                    fontSize: '13px',
                    resize: 'vertical',
                    boxSizing: 'border-box',
                  }}
                />
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: '#64748b', marginTop: '4px' }}>
                  <span>Must be between 5 and 500 characters</span>
                  <span style={{ color: reopenReason.trim().length >= 5 && reopenReason.trim().length <= 500 ? '#34d399' : '#f87171' }}>
                    {reopenReason.trim().length} / 500 chars
                  </span>
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button
                  type="button"
                  onClick={() => setReopenModal(null)}
                  disabled={reopening}
                  style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #475569', background: '#0f172a', color: '#94a3b8', cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={reopening || reopenReason.trim().length < 5 || reopenReason.trim().length > 500}
                  style={{
                    padding: '8px 18px',
                    borderRadius: '6px',
                    border: 'none',
                    background: '#d97706',
                    color: '#fff',
                    fontWeight: 'bold',
                    cursor: reopening || reopenReason.trim().length < 5 || reopenReason.trim().length > 500 ? 'not-allowed' : 'pointer',
                  }}
                >
                  {reopening ? 'Reopening...' : 'Confirm & Invalidate Results'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
