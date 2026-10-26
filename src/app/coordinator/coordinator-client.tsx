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
import {
  listRoundsForRoomAction,
  configureRoundAction,
  getRoundAction,
  createRoundAction,
} from '@/app/actions/round';
import {
  listCaseDocumentsForRoundAction,
  uploadCaseDocumentAction,
  updateCaseScheduledReleaseAction,
  replaceCaseDocumentAction,
  revokeCaseDocumentAction,
  getCaseDownloadUrlAction,
} from '@/app/actions/case';
import {
  listRoundSubmissionsAction,
  getSubmissionVersionDownloadUrlAction,
} from '@/app/actions/submissions';
import {
  ListRoundSubmissionsResult,
  TeamSubmissionProgressItem,
  DerivedSubmissionStatus,
} from '@/server/dal/submission';
import {
  getRoundQualificationPolicyAction,
  configureRoundQualificationPolicyAction,
  previewRoundQualificationAction,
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
  getRoundIncidentOverviewAction,
  reviewIncidentAction,
  configureRoundMonitoringAction,
} from '@/app/actions/activity-monitoring';
import {
  CriterionAggregationType,
  JudgeAggregationType,
  TieBreakerPolicy,
  RoundStatus,
  AdvancementPolicyType,
  CutoffTiePolicy,
  QualificationDecisionStatus,
  TeamQualificationStatus,
  AnnouncementStatus,
  IncidentReviewStatus,
} from '@prisma/client';

function toDatetimeLocal(isoOrDate: string | Date | null | undefined): string {
  if (!isoOrDate) return '';
  const d = new Date(isoOrDate);
  if (isNaN(d.getTime())) return '';
  const pad = (n: number) => (n < 10 ? '0' + n : n);
  const year = d.getFullYear();
  const month = pad(d.getMonth() + 1);
  const day = pad(d.getDate());
  const hours = pad(d.getHours());
  const minutes = pad(d.getMinutes());
  return `${year}-${month}-${day}T${hours}:${minutes}`;
}

function formatBytes(bytesStr: string | number): string {
  const bytes = typeof bytesStr === 'string' ? parseInt(bytesStr, 10) : bytesStr;
  if (isNaN(bytes) || bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${(bytes / Math.pow(k, i)).toFixed(2)} ${sizes[i]}`;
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
  const [activeTab, setActiveTab] = useState<'monitor' | 'cases' | 'round-config' | 'scoring' | 'judges' | 'advancement' | 'announcements' | 'activity-review'>('monitor');
  const [notification, setNotification] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Activity Monitoring & Incident Review State (PD-07)
  const [monitoringOverview, setMonitoringOverview] = useState<any | null>(null);
  const [loadingMonitoring, setLoadingMonitoring] = useState<boolean>(false);
  const [monitoringFilterStatus, setMonitoringFilterStatus] = useState<string>('ALL');
  const [monitoringSearchQuery, setMonitoringSearchQuery] = useState<string>('');
  const [configuringMonitoring, setConfiguringMonitoring] = useState<boolean>(false);
  const [cfgMonitoringEnabled, setCfgMonitoringEnabled] = useState<boolean>(false);
  const [cfgMonitoringThreshold, setCfgMonitoringThreshold] = useState<number>(3);
  const [savingMonitoringConfig, setSavingMonitoringConfig] = useState<boolean>(false);

  // Determination Review Modal State
  const [reviewModalTeam, setReviewModalTeam] = useState<{
    id: string;
    code: string;
    name: string;
    totalEvents: number;
    flagStatus: string;
    currentReviewStatus: string;
  } | null>(null);
  const [reviewStatusChoice, setReviewStatusChoice] = useState<'REVIEWED' | 'DISMISSED'>('REVIEWED');
  const [reviewReasonInput, setReviewReasonInput] = useState<string>('');
  const [submittingReview, setSubmittingReview] = useState<boolean>(false);

  // Timeline Events Modal State
  const [timelineModalTeam, setTimelineModalTeam] = useState<{
    id: string;
    code: string;
    name: string;
    events: any[];
  } | null>(null);

  // Announcements State
  const [announcementsList, setAnnouncementsList] = useState<any[]>([]);
  const [loadingAnnouncements, setLoadingAnnouncements] = useState<boolean>(false);
  const [announcementFilterStatus, setAnnouncementFilterStatus] = useState<string>('ALL');
  const [announcementTitle, setAnnouncementTitle] = useState<string>('');
  const [announcementBody, setAnnouncementBody] = useState<string>('');
  const [announcementTargetScope, setAnnouncementTargetScope] = useState<'ROOM' | 'ROUND'>('ROOM');
  const [announcementRoundId, setAnnouncementRoundId] = useState<string>('');
  const [announcementScheduledFor, setAnnouncementScheduledFor] = useState<string>('');
  const [creatingAnnouncement, setCreatingAnnouncement] = useState<boolean>(false);

  // Modals for Announcements
  const [confirmPublishAnnouncement, setConfirmPublishAnnouncement] = useState<any | null>(null);
  const [publishingAnnouncement, setPublishingAnnouncement] = useState<boolean>(false);
  const [editAnnouncementModal, setEditAnnouncementModal] = useState<any | null>(null);
  const [editTitle, setEditTitle] = useState<string>('');
  const [editBody, setEditBody] = useState<string>('');
  const [editTargetScope, setEditTargetScope] = useState<'ROOM' | 'ROUND'>('ROOM');
  const [editRoundId, setEditRoundId] = useState<string>('');
  const [editScheduledFor, setEditScheduledFor] = useState<string>('');
  const [updatingAnnouncement, setUpdatingAnnouncement] = useState<boolean>(false);
  const [archivingAnnouncementId, setArchivingAnnouncementId] = useState<string | null>(null);

  // Advancement State
  const [advPolicyType, setAdvPolicyType] = useState<AdvancementPolicyType>(AdvancementPolicyType.TOP_N);
  const [advTopN, setAdvTopN] = useState<number>(4);
  const [advScoreThreshold, setAdvScoreThreshold] = useState<number>(75.0);
  const [advPercentageThreshold, setAdvPercentageThreshold] = useState<number>(50.0);
  const [advCutoffTiePolicy, setAdvCutoffTiePolicy] = useState<CutoffTiePolicy>(CutoffTiePolicy.TIE_BREAKER_STRICT);
  const [advDestinationRoundId, setAdvDestinationRoundId] = useState<string>('');
  const [qualificationPreview, setQualificationPreview] = useState<any>(null);
  const [loadingAdvPreview, setLoadingAdvPreview] = useState<boolean>(false);
  const [savingAdvPolicy, setSavingAdvPolicy] = useState<boolean>(false);
  const [advDecisions, setAdvDecisions] = useState<any[]>([]);

  // Case Management State
  const [caseDocs, setCaseDocs] = useState<any[]>([]);
  const [loadingCases, setLoadingCases] = useState<boolean>(false);
  const [caseUploadTitle, setCaseUploadTitle] = useState<string>('');
  const [caseUploadFile, setCaseUploadFile] = useState<File | null>(null);
  const [caseUploadReleaseUtc, setCaseUploadReleaseUtc] = useState<string>('');
  const [uploadingCase, setUploadingCase] = useState<boolean>(false);
  const [downloadingCaseId, setDownloadingCaseId] = useState<string | null>(null);

  // Case Modals
  const [rescheduleModal, setRescheduleModal] = useState<{ docId: string; title: string; currentUtc: string } | null>(null);
  const [rescheduleNewUtc, setRescheduleNewUtc] = useState<string>('');
  const [reschedulingCase, setReschedulingCase] = useState<boolean>(false);

  const [replaceModalCase, setReplaceModalCase] = useState<{ docId: string; title: string; currentUtc: string } | null>(null);
  const [replaceTitle, setReplaceTitle] = useState<string>('');
  const [replaceFile, setReplaceFile] = useState<File | null>(null);
  const [replaceReleaseUtc, setReplaceReleaseUtc] = useState<string>('');
  const [replaceReason, setReplaceReason] = useState<string>('');
  const [replacingCase, setReplacingCase] = useState<boolean>(false);

  const [revokeModalCase, setRevokeModalCase] = useState<{ docId: string; title: string } | null>(null);
  const [revokeReason, setRevokeReason] = useState<string>('');
  const [revokingCase, setRevokingCase] = useState<boolean>(false);

  // Round Configuration State
  const [roundConfigDetails, setRoundConfigDetails] = useState<any | null>(null);
  const [loadingRoundConfig, setLoadingRoundConfig] = useState<boolean>(false);
  const [savingRoundConfig, setSavingRoundConfig] = useState<boolean>(false);
  const [cfgTitle, setCfgTitle] = useState<string>('');
  const [cfgDescription, setCfgDescription] = useState<string>('');
  const [cfgStatus, setCfgStatus] = useState<RoundStatus>(RoundStatus.DRAFT);
  const [cfgScheduledRelease, setCfgScheduledRelease] = useState<string>('');
  const [cfgDeadline, setCfgDeadline] = useState<string>('');
  const [cfgGraceSeconds, setCfgGraceSeconds] = useState<number>(60);
  const [cfgAllowLate, setCfgAllowLate] = useState<boolean>(false);
  const [cfgMaxFileMb, setCfgMaxFileMb] = useState<number>(50);
  const [cfgAllowedMimes, setCfgAllowedMimes] = useState<string>('application/pdf');

  // Create Round Modal State
  const [showCreateRoundModal, setShowCreateRoundModal] = useState<boolean>(false);
  const [newRoundNumber, setNewRoundNumber] = useState<number>(1);
  const [newRoundTitle, setNewRoundTitle] = useState<string>('');
  const [newRoundDescription, setNewRoundDescription] = useState<string>('');
  const [newRoundRelease, setNewRoundRelease] = useState<string>('');
  const [newRoundDeadline, setNewRoundDeadline] = useState<string>('');
  const [creatingRound, setCreatingRound] = useState<boolean>(false);

  // Monitor tab state
  const [roomName, setRoomName] = useState('Room Alpha (Auditorium)');
  const [coordinators, setCoordinators] = useState<string[]>(['coord1@commercium.io', 'coord2@commercium.io']);
  // Monitor tab state: real room-scoped submission tracking
  const [submissionsData, setSubmissionsData] = useState<ListRoundSubmissionsResult | null>(null);
  const [loadingSubmissions, setLoadingSubmissions] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [sortBy, setSortBy] = useState<'teamCode' | 'receivedTime' | 'status' | 'delayMinutes'>('teamCode');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState<number>(1);
  const [downloadingVersionId, setDownloadingVersionId] = useState<string | null>(null);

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

  // Load real submission progress for the selected round
  const loadSubmissions = useCallback(
    async (
      rId: string,
      search = searchQuery,
      status = statusFilter,
      sort = sortBy,
      order = sortOrder,
      pg = page
    ) => {
      if (!rId) {
        setSubmissionsData(null);
        return;
      }
      setLoadingSubmissions(true);
      try {
        const res = await listRoundSubmissionsAction({
          roundId: rId,
          search: search.trim() || undefined,
          status: status !== 'ALL' ? status : undefined,
          sortBy: sort,
          sortOrder: order,
          page: pg,
          limit: 25,
        });
        if (res.success && res.data) {
          setSubmissionsData(res.data);
        } else {
          setNotification({ type: 'error', text: res.error || 'Failed to load round submissions' });
        }
      } catch (err: any) {
        setNotification({ type: 'error', text: err.message || 'Error loading round submissions' });
      } finally {
        setLoadingSubmissions(false);
      }
    },
    [searchQuery, statusFilter, sortBy, sortOrder, page]
  );

  useEffect(() => {
    if (selectedRoundId) {
      loadSubmissions(selectedRoundId, searchQuery, statusFilter, sortBy, sortOrder, page);
    } else {
      setSubmissionsData(null);
    }
  }, [selectedRoundId, searchQuery, statusFilter, sortBy, sortOrder, page, loadSubmissions]);

  const handleDownloadSubmission = async (versionId: string) => {
    if (!versionId) return;
    setDownloadingVersionId(versionId);
    setNotification(null);
    try {
      const res = await getSubmissionVersionDownloadUrlAction(versionId);
      if (res.success && res.data?.downloadUrl) {
        window.open(res.data.downloadUrl, '_blank');
      } else {
        setNotification({ type: 'error', text: res.error || 'Failed to generate download URL' });
      }
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error generating download URL' });
    } finally {
      setDownloadingVersionId(null);
    }
  };

  // Load Scoring Configuration and Judge Assignments for Selected Round
  const loadRoundDetails = useCallback(async (rId: string) => {
    if (!rId) return;
    setLoadingConfig(true);
    setLoadingAssignments(true);
    setLoadingAdvPreview(true);
    try {
      const [configRes, assignRes, policyRes, previewRes, decisionsRes] = await Promise.all([
        getScoringConfigurationAction(rId),
        listRoundJudgeAssignmentsAction(rId),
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
      setLoadingAdvPreview(false);
    }
  }, []);

  useEffect(() => {
    if (selectedRoundId) {
      loadRoundDetails(selectedRoundId);
    }
  }, [selectedRoundId, loadRoundDetails]);

  // Load Case Documents for Selected Round
  const loadCaseDocuments = useCallback(async (rId: string) => {
    if (!rId) {
      setCaseDocs([]);
      return;
    }
    setLoadingCases(true);
    try {
      const res = await listCaseDocumentsForRoundAction(rId);
      if (res.success && res.data) {
        setCaseDocs(res.data);
      } else {
        setNotification({ type: 'error', text: res.error || 'Failed to list case documents' });
      }
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error listing case documents' });
    } finally {
      setLoadingCases(false);
    }
  }, []);

  // Load Round Configuration for Selected Round
  const loadRoundConfig = useCallback(async (rId: string) => {
    if (!rId) {
      setRoundConfigDetails(null);
      return;
    }
    setLoadingRoundConfig(true);
    try {
      const res = await getRoundAction(rId);
      if (res.success && res.data) {
        const rd = res.data;
        setRoundConfigDetails(rd);
        setCfgTitle(rd.title || '');
        setCfgDescription(rd.description || '');
        setCfgStatus(rd.status || RoundStatus.DRAFT);
        setCfgScheduledRelease(toDatetimeLocal(rd.scheduledReleaseUtc));
        setCfgDeadline(toDatetimeLocal(rd.deadlineUtc));
        setCfgGraceSeconds(rd.gracePeriodSeconds ?? 60);
        setCfgAllowLate(Boolean(rd.allowLateSubmissions));
        const maxBytes = parseInt(rd.maxFileSizeBytes || '52428800', 10);
        setCfgMaxFileMb(Math.max(1, Math.round(maxBytes / (1024 * 1024))));
        setCfgAllowedMimes((rd.allowedMimeTypes || ['application/pdf']).join(', '));
      } else {
        setNotification({ type: 'error', text: res.error || 'Failed to fetch round configuration' });
      }
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error fetching round configuration' });
    } finally {
      setLoadingRoundConfig(false);
    }
  }, []);

  // Announcements Loader
  const loadAnnouncements = useCallback(async (roomId?: string) => {
    const targetRoomId = roomId || selectedRoomId;
    if (!targetRoomId) return;
    setLoadingAnnouncements(true);
    try {
      const res = await listCoordinatorAnnouncementsAction({
        roomId: targetRoomId,
        includeArchived: true,
      });
      if (res.success && res.data) {
        setAnnouncementsList(res.data);
      } else {
        setAnnouncementsList([]);
      }
    } catch {
      setAnnouncementsList([]);
    } finally {
      setLoadingAnnouncements(false);
    }
  }, [selectedRoomId]);

  // Tab and Round Change Loader
  const loadMonitoringOverview = useCallback(async (roundId: string) => {
    if (!roundId) return;
    setLoadingMonitoring(true);
    try {
      const res = await getRoundIncidentOverviewAction(roundId);
      if (res.success && res.data) {
        setMonitoringOverview(res.data);
        setCfgMonitoringEnabled(res.data.round.monitoringEnabled);
        setCfgMonitoringThreshold(res.data.round.monitoringThreshold);
      } else {
        setNotification({
          type: 'error',
          text: res.error || 'Failed to load activity incident overview',
        });
      }
    } catch (err: any) {
      setNotification({
        type: 'error',
        text: err.message || 'Error fetching activity incident overview',
      });
    } finally {
      setLoadingMonitoring(false);
    }
  }, []);

  const handleSaveMonitoringConfig = async () => {
    if (!selectedRoundId) return;
    setSavingMonitoringConfig(true);
    try {
      const res = await configureRoundMonitoringAction(selectedRoundId, {
        enabled: cfgMonitoringEnabled,
        threshold: cfgMonitoringThreshold,
      });
      if (res.success) {
        setNotification({
          type: 'success',
          text: `Monitoring configuration updated successfully (Enabled: ${cfgMonitoringEnabled ? 'Yes' : 'No'}, Threshold: ${cfgMonitoringThreshold}).`,
        });
        setConfiguringMonitoring(false);
        await loadMonitoringOverview(selectedRoundId);
      } else {
        setNotification({
          type: 'error',
          text: res.error || 'Failed to update monitoring configuration',
        });
      }
    } catch (err: any) {
      setNotification({
        type: 'error',
        text: err.message || 'Error updating monitoring configuration',
      });
    } finally {
      setSavingMonitoringConfig(false);
    }
  };

  const handleSubmitIncidentReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRoundId || !reviewModalTeam) return;
    const cleanReason = reviewReasonInput.trim();
    if (cleanReason.length < 3) {
      setNotification({ type: 'error', text: 'Review reason must be at least 3 characters' });
      return;
    }
    setSubmittingReview(true);
    try {
      const res = await reviewIncidentAction({
        roundId: selectedRoundId,
        teamId: reviewModalTeam.id,
        status: reviewStatusChoice,
        reason: cleanReason,
      });
      if (res.success) {
        setNotification({
          type: 'success',
          text: `Incident for team ${reviewModalTeam.code} marked as ${reviewStatusChoice} and cryptographically recorded.`,
        });
        setReviewModalTeam(null);
        setReviewReasonInput('');
        await loadMonitoringOverview(selectedRoundId);
      } else {
        setNotification({
          type: 'error',
          text: res.error || 'Failed to submit incident determination',
        });
      }
    } catch (err: any) {
      setNotification({
        type: 'error',
        text: err.message || 'Error submitting incident determination',
      });
    } finally {
      setSubmittingReview(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'announcements') {
      if (selectedRoomId) loadAnnouncements(selectedRoomId);
      return;
    }
    if (!selectedRoundId) return;
    if (activeTab === 'cases') {
      loadCaseDocuments(selectedRoundId);
    } else if (activeTab === 'round-config') {
      loadRoundConfig(selectedRoundId);
    } else if (activeTab === 'activity-review') {
      loadMonitoringOverview(selectedRoundId);
    }
  }, [selectedRoundId, selectedRoomId, activeTab, loadCaseDocuments, loadRoundConfig, loadAnnouncements, loadMonitoringOverview]);

  // Announcement Action Handlers
  const handleCreateAnnouncement = async (e: React.FormEvent, publishImmediate: boolean = false) => {
    e.preventDefault();
    if (!selectedRoomId) {
      setNotification({ type: 'error', text: 'Please select an event room first.' });
      return;
    }
    if (announcementTitle.trim().length < 3) {
      setNotification({ type: 'error', text: 'Announcement title must be at least 3 characters.' });
      return;
    }
    if (announcementBody.trim().length < 10) {
      setNotification({ type: 'error', text: 'Announcement body must be at least 10 characters.' });
      return;
    }

    setCreatingAnnouncement(true);
    setNotification(null);
    try {
      const res = await createAnnouncementDraftAction({
        title: announcementTitle.trim(),
        body: announcementBody.trim(),
        roomId: selectedRoomId,
        roundId: announcementTargetScope === 'ROUND' && announcementRoundId ? announcementRoundId : null,
        scheduledForUtc: announcementScheduledFor ? new Date(announcementScheduledFor) : null,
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
          setNotification({ type: 'success', text: 'Official announcement published successfully.' });
        }
      } else {
        setNotification({ type: 'success', text: 'Official announcement draft created successfully.' });
      }

      setAnnouncementTitle('');
      setAnnouncementBody('');
      setAnnouncementScheduledFor('');
      setAnnouncementTargetScope('ROOM');
      setAnnouncementRoundId('');
      await loadAnnouncements(selectedRoomId);
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error creating announcement.' });
    } finally {
      setCreatingAnnouncement(false);
    }
  };

  const handlePublishAnnouncement = async (announcementId: string) => {
    setPublishingAnnouncement(true);
    setNotification(null);
    try {
      const res = await publishAnnouncementAction(announcementId);
      if (res.success) {
        setNotification({ type: 'success', text: 'Announcement published successfully.' });
        setConfirmPublishAnnouncement(null);
        await loadAnnouncements(selectedRoomId);
      } else {
        setNotification({ type: 'error', text: res.error || 'Failed to publish announcement.' });
      }
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error publishing announcement.' });
    } finally {
      setPublishingAnnouncement(false);
    }
  };

  const handleArchiveAnnouncement = async (announcementId: string) => {
    setArchivingAnnouncementId(announcementId);
    setNotification(null);
    try {
      const res = await archiveAnnouncementAction(announcementId, 'Archived by room coordinator');
      if (res.success) {
        setNotification({ type: 'success', text: 'Announcement archived successfully.' });
        await loadAnnouncements(selectedRoomId);
      } else {
        setNotification({ type: 'error', text: res.error || 'Failed to archive announcement.' });
      }
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error archiving announcement.' });
    } finally {
      setArchivingAnnouncementId(null);
    }
  };

  const handleUpdateDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editAnnouncementModal) return;
    setUpdatingAnnouncement(true);
    setNotification(null);
    try {
      const res = await updateAnnouncementDraftAction(editAnnouncementModal.id, {
        title: editTitle.trim(),
        body: editBody.trim(),
        roundId: editTargetScope === 'ROUND' && editRoundId ? editRoundId : null,
        scheduledForUtc: editScheduledFor ? new Date(editScheduledFor) : null,
      });

      if (res.success) {
        setNotification({ type: 'success', text: 'Announcement draft updated successfully.' });
        setEditAnnouncementModal(null);
        await loadAnnouncements(selectedRoomId);
      } else {
        setNotification({ type: 'error', text: res.error || 'Failed to update announcement draft.' });
      }
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error updating announcement draft.' });
    } finally {
      setUpdatingAnnouncement(false);
    }
  };

  // Case Action Handlers
  const handleUploadCase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRoundId) {
      setNotification({ type: 'error', text: 'Please select a round first.' });
      return;
    }
    if (!caseUploadTitle.trim()) {
      setNotification({ type: 'error', text: 'Document title cannot be empty.' });
      return;
    }
    if (!caseUploadFile) {
      setNotification({ type: 'error', text: 'Please select a file to upload.' });
      return;
    }
    if (!caseUploadReleaseUtc) {
      setNotification({ type: 'error', text: 'Please specify scheduled release time.' });
      return;
    }

    setUploadingCase(true);
    setNotification(null);
    try {
      const formData = new FormData();
      formData.append('roundId', selectedRoundId);
      formData.append('title', caseUploadTitle.trim());
      formData.append('scheduledReleaseUtc', new Date(caseUploadReleaseUtc).toISOString());
      formData.append('file', caseUploadFile);

      const res = await uploadCaseDocumentAction(formData);
      if (res.success) {
        setNotification({ type: 'success', text: `Case document '${caseUploadTitle}' registered successfully.` });
        setCaseUploadTitle('');
        setCaseUploadFile(null);
        setCaseUploadReleaseUtc('');
        await loadCaseDocuments(selectedRoundId);
      } else {
        setNotification({ type: 'error', text: res.error || 'Failed to upload case document.' });
      }
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error uploading case document.' });
    } finally {
      setUploadingCase(false);
    }
  };

  const handleRescheduleCase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rescheduleModal || !rescheduleNewUtc) return;
    setReschedulingCase(true);
    setNotification(null);
    try {
      const res = await updateCaseScheduledReleaseAction(
        rescheduleModal.docId,
        new Date(rescheduleNewUtc).toISOString()
      );
      if (res.success) {
        setNotification({ type: 'success', text: `Release time for '${rescheduleModal.title}' updated successfully.` });
        setRescheduleModal(null);
        await loadCaseDocuments(selectedRoundId);
      } else {
        setNotification({ type: 'error', text: res.error || 'Failed to update release schedule.' });
      }
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error updating release schedule.' });
    } finally {
      setReschedulingCase(false);
    }
  };

  const handleReplaceCase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!replaceModalCase || !replaceFile || !replaceTitle.trim() || !replaceReleaseUtc) {
      setNotification({ type: 'error', text: 'All replacement fields (title, file, release time) are required.' });
      return;
    }
    setReplacingCase(true);
    setNotification(null);
    try {
      const formData = new FormData();
      formData.append('oldCaseDocumentId', replaceModalCase.docId);
      formData.append('title', replaceTitle.trim());
      formData.append('scheduledReleaseUtc', new Date(replaceReleaseUtc).toISOString());
      formData.append('file', replaceFile);
      if (replaceReason.trim()) {
        formData.append('reason', replaceReason.trim());
      }

      const res = await replaceCaseDocumentAction(formData);
      if (res.success) {
        setNotification({
          type: 'success',
          text: `Case document '${replaceModalCase.title}' successfully replaced with new version '${replaceTitle}'.`,
        });
        setReplaceModalCase(null);
        setReplaceFile(null);
        setReplaceTitle('');
        setReplaceReleaseUtc('');
        setReplaceReason('');
        await loadCaseDocuments(selectedRoundId);
      } else {
        setNotification({ type: 'error', text: res.error || 'Failed to replace case document.' });
      }
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error replacing case document.' });
    } finally {
      setReplacingCase(false);
    }
  };

  const handleRevokeCase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!revokeModalCase) return;
    setRevokingCase(true);
    setNotification(null);
    try {
      const res = await revokeCaseDocumentAction(revokeModalCase.docId, revokeReason.trim() || undefined);
      if (res.success) {
        setNotification({ type: 'success', text: `Case document '${revokeModalCase.title}' revoked successfully.` });
        setRevokeModalCase(null);
        setRevokeReason('');
        await loadCaseDocuments(selectedRoundId);
      } else {
        setNotification({ type: 'error', text: res.error || 'Failed to revoke case document.' });
      }
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error revoking case document.' });
    } finally {
      setRevokingCase(false);
    }
  };

  const handleDownloadCase = async (caseId: string) => {
    setDownloadingCaseId(caseId);
    try {
      const res = await getCaseDownloadUrlAction(caseId);
      if (res.success && res.data?.downloadUrl) {
        window.open(res.data.downloadUrl, '_blank', 'noopener,noreferrer');
      } else {
        setNotification({ type: 'error', text: res.error || 'Failed to generate case download URL.' });
      }
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error downloading case document.' });
    } finally {
      setDownloadingCaseId(null);
    }
  };

  // Round Configuration Handlers
  const handleSaveRoundConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRoundId) {
      setNotification({ type: 'error', text: 'Please select a round first.' });
      return;
    }
    if (!cfgTitle.trim()) {
      setNotification({ type: 'error', text: 'Round title cannot be empty.' });
      return;
    }
    if (!cfgScheduledRelease || !cfgDeadline) {
      setNotification({ type: 'error', text: 'Scheduled release time and deadline are required.' });
      return;
    }

    const releaseDate = new Date(cfgScheduledRelease);
    const deadlineDate = new Date(cfgDeadline);
    if (releaseDate.getTime() >= deadlineDate.getTime()) {
      setNotification({ type: 'error', text: 'Scheduled release time must precede submission deadline.' });
      return;
    }
    if (cfgMaxFileMb <= 0) {
      setNotification({ type: 'error', text: 'Maximum file size must be greater than 0 MB.' });
      return;
    }
    if (cfgGraceSeconds < 0) {
      setNotification({ type: 'error', text: 'Grace period seconds cannot be negative.' });
      return;
    }

    const mimeList = cfgAllowedMimes
      .split(',')
      .map((m) => m.trim())
      .filter(Boolean);
    if (mimeList.length === 0) {
      setNotification({ type: 'error', text: 'At least one allowed MIME type is required.' });
      return;
    }

    setSavingRoundConfig(true);
    setNotification(null);
    try {
      const maxBytes = BigInt(cfgMaxFileMb) * 1024n * 1024n;
      const res = await configureRoundAction(selectedRoundId, {
        title: cfgTitle.trim(),
        description: cfgDescription.trim() || undefined,
        status: cfgStatus,
        scheduledReleaseUtc: releaseDate,
        deadlineUtc: deadlineDate,
        gracePeriodSeconds: Number(cfgGraceSeconds),
        allowLateSubmissions: cfgAllowLate,
        maxFileSizeBytes: maxBytes,
        allowedMimeTypes: mimeList,
      });

      if (res.success && res.data) {
        setNotification({ type: 'success', text: `Round '${cfgTitle}' configuration saved successfully.` });
        setRoundConfigDetails(res.data);
        if (selectedRoomId) {
          const roundsRes = await listRoundsForRoomAction(selectedRoomId);
          if (roundsRes.success && roundsRes.data) {
            setRounds(roundsRes.data);
          }
        }
      } else {
        setNotification({ type: 'error', text: res.error || 'Failed to update round configuration.' });
      }
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error updating round configuration.' });
    } finally {
      setSavingRoundConfig(false);
    }
  };

  const handleCreateRound = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRoomId) {
      setNotification({ type: 'error', text: 'Please select an assigned room first.' });
      return;
    }
    if (!newRoundTitle.trim()) {
      setNotification({ type: 'error', text: 'Round title cannot be empty.' });
      return;
    }
    if (!newRoundRelease || !newRoundDeadline) {
      setNotification({ type: 'error', text: 'Scheduled release and deadline are required.' });
      return;
    }

    const relDate = new Date(newRoundRelease);
    const deadDate = new Date(newRoundDeadline);
    if (relDate.getTime() >= deadDate.getTime()) {
      setNotification({ type: 'error', text: 'Scheduled release time must precede submission deadline.' });
      return;
    }

    setCreatingRound(true);
    setNotification(null);
    try {
      const res = await createRoundAction({
        roomId: selectedRoomId,
        roundNumber: Number(newRoundNumber),
        title: newRoundTitle.trim(),
        description: newRoundDescription.trim() || undefined,
        scheduledReleaseUtc: relDate,
        deadlineUtc: deadDate,
        gracePeriodSeconds: 60,
        allowLateSubmissions: false,
        maxFileSizeBytes: 52428800, // 50MB
        allowedMimeTypes: ['application/pdf'],
      });

      if (res.success && res.data) {
        setNotification({ type: 'success', text: `Round ${newRoundNumber}: '${newRoundTitle}' created successfully.` });
        setShowCreateRoundModal(false);
        setNewRoundTitle('');
        setNewRoundDescription('');
        setNewRoundRelease('');
        setNewRoundDeadline('');
        const roundsRes = await listRoundsForRoomAction(selectedRoomId);
        if (roundsRes.success && roundsRes.data) {
          setRounds(roundsRes.data);
          setSelectedRoundId(res.data.id);
        }
      } else {
        setNotification({ type: 'error', text: res.error || 'Failed to create round.' });
      }
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error creating round.' });
    } finally {
      setCreatingRound(false);
    }
  };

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

  // Advancement Policy Handler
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

      setNotification({ type: 'success', text: 'Advancement policy configured successfully!' });
      await loadRoundDetails(selectedRoundId);
    } catch (err: any) {
      setNotification({ type: 'error', text: err.message || 'Error configuring advancement policy' });
    } finally {
      setSavingAdvPolicy(false);
    }
  };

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
      <div style={{ display: 'flex', gap: '8px', borderBottom: '1px solid #334155', paddingBottom: '12px', flexWrap: 'wrap' }}>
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
          onClick={() => setActiveTab('cases')}
          style={{
            padding: '10px 18px',
            borderRadius: '8px',
            border: 'none',
            background: activeTab === 'cases' ? '#6366f1' : '#1e293b',
            color: activeTab === 'cases' ? '#fff' : '#94a3b8',
            fontWeight: 'bold',
            fontSize: '13px',
            cursor: 'pointer',
          }}
        >
          Case Management
        </button>
        <button
          onClick={() => setActiveTab('round-config')}
          style={{
            padding: '10px 18px',
            borderRadius: '8px',
            border: 'none',
            background: activeTab === 'round-config' ? '#6366f1' : '#1e293b',
            color: activeTab === 'round-config' ? '#fff' : '#94a3b8',
            fontWeight: 'bold',
            fontSize: '13px',
            cursor: 'pointer',
          }}
        >
          Round Configuration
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
        <button
          onClick={() => setActiveTab('advancement')}
          style={{
            padding: '10px 18px',
            borderRadius: '8px',
            border: 'none',
            background: activeTab === 'advancement' ? '#6366f1' : '#1e293b',
            color: activeTab === 'advancement' ? '#fff' : '#94a3b8',
            fontWeight: 'bold',
            fontSize: '13px',
            cursor: 'pointer',
          }}
        >
          Advancement Policy
        </button>
        <button
          onClick={() => setActiveTab('announcements')}
          style={{
            padding: '10px 18px',
            borderRadius: '8px',
            border: 'none',
            background: activeTab === 'announcements' ? '#6366f1' : '#1e293b',
            color: activeTab === 'announcements' ? '#fff' : '#94a3b8',
            fontWeight: 'bold',
            fontSize: '13px',
            cursor: 'pointer',
          }}
        >
          Announcements
        </button>
        <button
          onClick={() => setActiveTab('activity-review')}
          style={{
            padding: '10px 18px',
            borderRadius: '8px',
            border: 'none',
            background: activeTab === 'activity-review' ? '#6366f1' : '#1e293b',
            color: activeTab === 'activity-review' ? '#fff' : '#94a3b8',
            fontWeight: 'bold',
            fontSize: '13px',
            cursor: 'pointer',
          }}
        >
          Activity & Incident Review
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          {/* Room and Round Selector for Monitor */}
          <div style={{ background: '#1e293b', padding: '18px 20px', borderRadius: '12px', border: '1px solid #334155', display: 'flex', gap: '16px', alignItems: 'center' }}>
            <div style={{ flex: 1 }}>
              <label style={{ display: 'block', fontSize: '12px', color: '#94a3b8', marginBottom: '6px', fontWeight: 'bold' }}>
                ASSIGNED ROOM:
              </label>
              <select
                value={selectedRoomId}
                onChange={(e) => setSelectedRoomId(e.target.value)}
                style={{ width: '100%', background: '#0f172a', color: '#f8fafc', padding: '10px 12px', borderRadius: '8px', border: '1px solid #334155', fontSize: '14px' }}
              >
                {rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </div>
            <div style={{ flex: 1 }}>
              <label style={{ display: 'block', fontSize: '12px', color: '#94a3b8', marginBottom: '6px', fontWeight: 'bold' }}>
                MONITORING ROUND:
              </label>
              <select
                value={selectedRoundId}
                onChange={(e) => {
                  setSelectedRoundId(e.target.value);
                  setPage(1);
                }}
                style={{ width: '100%', background: '#0f172a', color: '#f8fafc', padding: '10px 12px', borderRadius: '8px', border: '1px solid #334155', fontSize: '14px' }}
              >
                {rounds.map((rd) => (
                  <option key={rd.id} value={rd.id}>
                    Round {rd.roundNumber}: {rd.title} ({rd.status})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Metric Cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: '14px' }}>
            <div style={{ background: '#1e293b', padding: '16px 18px', borderRadius: '8px', border: '1px solid #334155' }}>
              <div style={{ fontSize: '11px', color: '#94a3b8', fontWeight: '600' }}>TOTAL TEAMS</div>
              <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#f8fafc', marginTop: '4px' }}>
                {submissionsData?.metrics.totalTeams ?? 0}
              </div>
            </div>
            <div style={{ background: '#1e293b', padding: '16px 18px', borderRadius: '8px', border: '1px solid #334155' }}>
              <div style={{ fontSize: '11px', color: '#94a3b8', fontWeight: '600' }}>ON-TIME ACCEPTED</div>
              <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#34d399', marginTop: '4px' }}>
                {submissionsData?.metrics.acceptedCount ?? 0}
              </div>
            </div>
            <div style={{ background: '#1e293b', padding: '16px 18px', borderRadius: '8px', border: '1px solid #334155' }}>
              <div style={{ fontSize: '11px', color: '#94a3b8', fontWeight: '600' }}>LATE SUBMISSIONS</div>
              <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#fbbf24', marginTop: '4px' }}>
                {submissionsData?.metrics.lateCount ?? 0}
              </div>
            </div>
            <div style={{ background: '#1e293b', padding: '16px 18px', borderRadius: '8px', border: '1px solid #334155' }}>
              <div style={{ fontSize: '11px', color: '#94a3b8', fontWeight: '600' }}>IN-FLIGHT / PENDING</div>
              <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#60a5fa', marginTop: '4px' }}>
                {submissionsData?.metrics.pendingCount ?? 0}
              </div>
            </div>
            <div style={{ background: '#1e293b', padding: '16px 18px', borderRadius: '8px', border: '1px solid #334155' }}>
              <div style={{ fontSize: '11px', color: '#94a3b8', fontWeight: '600' }}>MISSING DELIVERABLE</div>
              <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#f87171', marginTop: '4px' }}>
                {submissionsData?.metrics.missingCount ?? 0}
              </div>
            </div>
          </div>

          {/* Search, Filter & Sort Controls */}
          <div style={{ background: '#1e293b', padding: '16px 20px', borderRadius: '10px', border: '1px solid #334155', display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ flex: 2, minWidth: '220px' }}>
              <input
                type="text"
                placeholder="Search by team code or name..."
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setPage(1);
                }}
                style={{ width: '100%', background: '#0f172a', border: '1px solid #334155', borderRadius: '8px', padding: '8px 12px', color: '#f8fafc', fontSize: '13px' }}
              />
            </div>
            <div style={{ flex: 1, minWidth: '150px' }}>
              <select
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
                style={{ width: '100%', background: '#0f172a', border: '1px solid #334155', borderRadius: '8px', padding: '8px 12px', color: '#f8fafc', fontSize: '13px' }}
              >
                <option value="ALL">All Statuses</option>
                <option value="ACCEPTED">On-Time (ACCEPTED)</option>
                <option value="LATE">Late (LATE)</option>
                <option value="PENDING">In-Flight (PENDING)</option>
                <option value="MISSING">Missing (MISSING)</option>
              </select>
            </div>
            <div style={{ flex: 1, minWidth: '150px' }}>
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as any)}
                style={{ width: '100%', background: '#0f172a', border: '1px solid #334155', borderRadius: '8px', padding: '8px 12px', color: '#f8fafc', fontSize: '13px' }}
              >
                <option value="teamCode">Sort: Team Code</option>
                <option value="receivedTime">Sort: Receipt Time</option>
                <option value="status">Sort: Status</option>
                <option value="delayMinutes">Sort: Delay</option>
                <option value="teamName">Sort: Team Name</option>
              </select>
            </div>
            <button
              onClick={() => setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc')}
              style={{
                background: '#334155',
                color: '#f8fafc',
                border: 'none',
                borderRadius: '8px',
                padding: '8px 14px',
                fontSize: '13px',
                cursor: 'pointer',
                fontWeight: '600',
              }}
              title="Toggle sort direction"
            >
              {sortOrder === 'asc' ? '▲ Asc' : '▼ Desc'}
            </button>
            <button
              onClick={() => selectedRoundId && loadSubmissions(selectedRoundId, searchQuery, statusFilter, sortBy, sortOrder, page)}
              style={{
                background: '#6366f1',
                color: '#fff',
                border: 'none',
                borderRadius: '8px',
                padding: '8px 14px',
                fontSize: '13px',
                cursor: 'pointer',
                fontWeight: '600',
              }}
            >
              {loadingSubmissions ? 'Refreshing...' : '🔄 Refresh'}
            </button>
          </div>

          {/* Live Room Roster Table */}
          <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '18px' }}>
                  Live Room Submission Monitor
                  {submissionsData?.roundTitle ? ` — ${submissionsData.roundTitle}` : ''}
                </h3>
                {submissionsData?.deadlineUtc && (
                  <p style={{ margin: '4px 0 0 0', fontSize: '12px', color: '#94a3b8' }}>
                    Deadline: {new Date(submissionsData.deadlineUtc).toISOString().replace('T', ' ').substring(0, 19)} UTC
                  </p>
                )}
              </div>
              <span style={{ fontSize: '12px', color: '#94a3b8' }}>
                {loadingSubmissions ? 'Fetching records...' : `Showing ${submissionsData?.items.length ?? 0} of ${submissionsData?.pagination.total ?? 0} teams`}
              </span>
            </div>

            {loadingSubmissions && !submissionsData ? (
              <div style={{ padding: '40px', textAlign: 'center', color: '#94a3b8' }}>Loading submission progress...</div>
            ) : !selectedRoundId ? (
              <div style={{ padding: '40px', textAlign: 'center', color: '#94a3b8' }}>Please select a round above to view submissions.</div>
            ) : submissionsData?.items.length === 0 ? (
              <div style={{ padding: '40px', textAlign: 'center', color: '#94a3b8' }}>
                No teams found matching the current filter criteria.
              </div>
            ) : (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', textAlign: 'left' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid #334155', color: '#94a3b8' }}>
                    <th style={{ padding: '10px 8px' }}>Code</th>
                    <th style={{ padding: '10px 8px' }}>Team Name</th>
                    <th style={{ padding: '10px 8px' }}>Current Version</th>
                    <th style={{ padding: '10px 8px' }}>Storage Receipt (UTC)</th>
                    <th style={{ padding: '10px 8px' }}>Timeliness Status</th>
                    <th style={{ padding: '10px 8px' }}>Penalty / Delay</th>
                    <th style={{ padding: '10px 8px', textAlign: 'center' }}>Deliverable</th>
                  </tr>
                </thead>
                <tbody>
                  {submissionsData?.items.map((t) => (
                    <tr key={t.teamId} style={{ borderBottom: '1px solid #1e293b' }}>
                      <td style={{ padding: '12px 8px', fontWeight: 'bold', color: '#38bdf8' }}>{t.teamCode}</td>
                      <td style={{ padding: '12px 8px', color: '#e2e8f0' }}>{t.teamName}</td>
                      <td style={{ padding: '12px 8px' }}>
                        {t.versionNumber ? (
                          <span style={{ fontWeight: '600' }}>v{t.versionNumber}</span>
                        ) : (
                          <span style={{ color: '#64748b' }}>None</span>
                        )}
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
                                : t.status === 'PENDING'
                                ? '#1e3a8a'
                                : '#334155',
                            color:
                              t.status === 'ACCEPTED'
                                ? '#a7f3d0'
                                : t.status === 'LATE'
                                ? '#fde68a'
                                : t.status === 'PENDING'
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
                      <td style={{ padding: '12px 8px', textAlign: 'center' }}>
                        {t.downloadAvailable && t.currentVersionId ? (
                          <button
                            onClick={() => handleDownloadSubmission(t.currentVersionId!)}
                            disabled={downloadingVersionId === t.currentVersionId}
                            style={{
                              padding: '4px 10px',
                              borderRadius: '6px',
                              border: 'none',
                              background: '#2563eb',
                              color: '#fff',
                              fontSize: '11px',
                              fontWeight: '600',
                              cursor: 'pointer',
                            }}
                          >
                            {downloadingVersionId === t.currentVersionId ? 'Loading...' : '📥 Download'}
                          </button>
                        ) : (
                          <span style={{ color: '#64748b', fontSize: '12px' }}>—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {/* Pagination Controls */}
            {submissionsData && submissionsData.pagination.totalPages > 1 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '20px', paddingTop: '12px', borderTop: '1px solid #334155' }}>
                <div style={{ fontSize: '12px', color: '#94a3b8' }}>
                  Page {submissionsData.pagination.page} of {submissionsData.pagination.totalPages} ({submissionsData.pagination.total} total teams)
                </div>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <button
                    disabled={page <= 1 || loadingSubmissions}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    style={{
                      background: '#334155',
                      color: page <= 1 ? '#64748b' : '#f8fafc',
                      border: 'none',
                      borderRadius: '6px',
                      padding: '6px 12px',
                      fontSize: '12px',
                      cursor: page <= 1 ? 'not-allowed' : 'pointer',
                    }}
                  >
                    Previous
                  </button>
                  <button
                    disabled={page >= submissionsData.pagination.totalPages || loadingSubmissions}
                    onClick={() => setPage((p) => p + 1)}
                    style={{
                      background: '#334155',
                      color: page >= submissionsData.pagination.totalPages ? '#64748b' : '#f8fafc',
                      border: 'none',
                      borderRadius: '6px',
                      padding: '6px 12px',
                      fontSize: '12px',
                      cursor: page >= submissionsData.pagination.totalPages ? 'not-allowed' : 'pointer',
                    }}
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 2: CASE DOCUMENT MANAGEMENT                                           */}
      {/* ========================================================================= */}
      {activeTab === 'cases' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          {/* Room and Round Selector */}
          <div style={{ background: '#1e293b', padding: '18px 20px', borderRadius: '12px', border: '1px solid #334155', display: 'flex', gap: '16px', alignItems: 'center' }}>
            <div style={{ flex: 1 }}>
              <label style={{ display: 'block', fontSize: '12px', color: '#94a3b8', marginBottom: '6px', fontWeight: 'bold' }}>
                ASSIGNED ROOM:
              </label>
              <select
                value={selectedRoomId}
                onChange={(e) => setSelectedRoomId(e.target.value)}
                style={{ width: '100%', padding: '10px 12px', borderRadius: '8px', background: '#0f172a', border: '1px solid #334155', color: '#f8fafc', fontSize: '14px' }}
              >
                {rooms.map((r) => (
                  <option key={r.id} value={r.id}>{r.name}</option>
                ))}
              </select>
            </div>
            <div style={{ flex: 1 }}>
              <label style={{ display: 'block', fontSize: '12px', color: '#94a3b8', marginBottom: '6px', fontWeight: 'bold' }}>
                SELECTED ROUND:
              </label>
              <select
                value={selectedRoundId}
                onChange={(e) => setSelectedRoundId(e.target.value)}
                style={{ width: '100%', padding: '10px 12px', borderRadius: '8px', background: '#0f172a', border: '1px solid #334155', color: '#f8fafc', fontSize: '14px' }}
              >
                {rounds.map((rd) => (
                  <option key={rd.id} value={rd.id}>
                    Round {rd.roundNumber}: {rd.title} ({rd.status})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <button
                type="button"
                onClick={() => selectedRoundId && loadCaseDocuments(selectedRoundId)}
                disabled={loadingCases || !selectedRoundId}
                style={{
                  marginTop: '18px',
                  padding: '10px 16px',
                  borderRadius: '8px',
                  border: '1px solid #475569',
                  background: '#334155',
                  color: '#f8fafc',
                  fontSize: '13px',
                  cursor: loadingCases ? 'not-allowed' : 'pointer',
                  fontWeight: '600',
                }}
              >
                {loadingCases ? 'Refreshing...' : '🔄 Refresh Cases'}
              </button>
            </div>
          </div>

          {/* Upload New Case Material Card */}
          <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
            <h3 style={{ margin: '0 0 8px 0', fontSize: '18px', color: '#f8fafc' }}>
              Upload New Case Document or Resource
            </h3>
            <p style={{ fontSize: '13px', color: '#94a3b8', margin: '0 0 20px 0' }}>
              Materials stream to encrypted accepted storage and remain strictly hidden from participants until their scheduled release time.
            </p>

            <form onSubmit={handleUploadCase} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1.5fr 1fr 1fr', gap: '14px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: '600' }}>
                    Document Title *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Preliminary Problem Statement & Rubric Dossier"
                    value={caseUploadTitle}
                    onChange={(e) => setCaseUploadTitle(e.target.value)}
                    style={{ width: '100%', padding: '10px 12px', borderRadius: '8px', background: '#0f172a', border: '1px solid #334155', color: '#f8fafc', fontSize: '14px' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: '600' }}>
                    Scheduled Release (Local Time) *
                  </label>
                  <input
                    type="datetime-local"
                    required
                    value={caseUploadReleaseUtc}
                    onChange={(e) => setCaseUploadReleaseUtc(e.target.value)}
                    style={{ width: '100%', padding: '10px 12px', borderRadius: '8px', background: '#0f172a', border: '1px solid #334155', color: '#f8fafc', fontSize: '14px' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: '600' }}>
                    Select Deliverable File *
                  </label>
                  <input
                    type="file"
                    required
                    onChange={(e) => e.target.files && setCaseUploadFile(e.target.files[0])}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', background: '#0f172a', border: '1px solid #334155', color: '#cbd5e1', fontSize: '13px' }}
                  />
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '6px' }}>
                <button
                  type="submit"
                  disabled={uploadingCase || !caseUploadFile || !caseUploadTitle.trim() || !caseUploadReleaseUtc}
                  style={{
                    padding: '10px 22px',
                    borderRadius: '8px',
                    border: 'none',
                    background: uploadingCase || !caseUploadFile ? '#475569' : '#0284c7',
                    color: '#fff',
                    fontWeight: 'bold',
                    fontSize: '14px',
                    cursor: uploadingCase || !caseUploadFile ? 'not-allowed' : 'pointer',
                  }}
                >
                  {uploadingCase ? 'Uploading & Registering...' : 'Upload & Register Case Material'}
                </button>
              </div>
            </form>
          </div>

          {/* Existing Case Documents Table */}
          <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h3 style={{ margin: 0, fontSize: '18px', color: '#f8fafc' }}>
                Round Case Documents & Problem Statements
              </h3>
              <span style={{ fontSize: '12px', color: '#94a3b8' }}>
                {caseDocs.length} total document{caseDocs.length === 1 ? '' : 's'} registered
              </span>
            </div>

            {loadingCases ? (
              <div style={{ padding: '32px', textAlign: 'center', color: '#94a3b8', fontSize: '14px' }}>
                Loading case documents...
              </div>
            ) : caseDocs.length === 0 ? (
              <div style={{ padding: '36px', textAlign: 'center', color: '#94a3b8', fontSize: '14px', background: '#0f172a', borderRadius: '8px', border: '1px dashed #334155' }}>
                No case documents registered for this round yet. Use the upload form above to add deliverables.
              </div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', textAlign: 'left' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid #334155', color: '#94a3b8' }}>
                      <th style={{ padding: '10px 8px' }}>Title</th>
                      <th style={{ padding: '10px 8px' }}>Size</th>
                      <th style={{ padding: '10px 8px' }}>SHA-256 Checksum</th>
                      <th style={{ padding: '10px 8px' }}>Scheduled Release</th>
                      <th style={{ padding: '10px 8px' }}>Status</th>
                      <th style={{ padding: '10px 8px', textAlign: 'right' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {caseDocs.map((doc: any) => {
                      const isRevoked = doc.isRevoked;
                      const isReleased = doc.releasedAtUtc || (doc.scheduledReleaseUtc && Date.now() >= new Date(doc.scheduledReleaseUtc).getTime());
                      return (
                        <tr key={doc.id} style={{ borderBottom: '1px solid #1e293b', opacity: isRevoked ? 0.6 : 1 }}>
                          <td style={{ padding: '12px 8px', fontWeight: '600', color: isRevoked ? '#94a3b8' : '#f8fafc' }}>
                            {doc.title}
                            {isRevoked && (
                              <span style={{ marginLeft: '8px', fontSize: '10px', background: '#7f1d1d', color: '#fecaca', padding: '2px 6px', borderRadius: '4px' }}>
                                REVOKED
                              </span>
                            )}
                          </td>
                          <td style={{ padding: '12px 8px', color: '#cbd5e1' }}>
                            {formatBytes(doc.fileSizeBytes)}
                          </td>
                          <td style={{ padding: '12px 8px', fontFamily: 'monospace', color: '#64748b' }}>
                            {doc.checksumSha256 ? doc.checksumSha256.substring(0, 16) + '...' : 'N/A'}
                          </td>
                          <td style={{ padding: '12px 8px', color: '#cbd5e1' }}>
                            {doc.scheduledReleaseUtc ? new Date(doc.scheduledReleaseUtc).toLocaleString() : 'N/A'}
                          </td>
                          <td style={{ padding: '12px 8px' }}>
                            <span
                              style={{
                                padding: '3px 8px',
                                borderRadius: '4px',
                                fontSize: '11px',
                                fontWeight: 'bold',
                                background: isRevoked ? '#7f1d1d' : isReleased ? '#064e3b' : '#78350f',
                                color: isRevoked ? '#fecaca' : isReleased ? '#a7f3d0' : '#fde68a',
                              }}
                            >
                              {isRevoked ? 'REVOKED' : isReleased ? 'RELEASED' : 'SCHEDULED'}
                            </span>
                          </td>
                          <td style={{ padding: '12px 8px', textAlign: 'right' }}>
                            <div style={{ display: 'flex', gap: '6px', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                onClick={() => handleDownloadCase(doc.id)}
                                disabled={downloadingCaseId === doc.id}
                                style={{
                                  padding: '5px 10px',
                                  fontSize: '11px',
                                  borderRadius: '4px',
                                  border: '1px solid #0284c7',
                                  background: '#0f172a',
                                  color: '#38bdf8',
                                  cursor: downloadingCaseId === doc.id ? 'not-allowed' : 'pointer',
                                }}
                              >
                                {downloadingCaseId === doc.id ? 'Loading...' : '📥 Download'}
                              </button>
                              {!isRevoked && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setRescheduleModal({
                                        docId: doc.id,
                                        title: doc.title,
                                        currentUtc: doc.scheduledReleaseUtc,
                                      });
                                      setRescheduleNewUtc(toDatetimeLocal(doc.scheduledReleaseUtc));
                                    }}
                                    style={{
                                      padding: '5px 10px',
                                      fontSize: '11px',
                                      borderRadius: '4px',
                                      border: '1px solid #d97706',
                                      background: '#0f172a',
                                      color: '#fbbf24',
                                      cursor: 'pointer',
                                    }}
                                  >
                                    ⏱️ Reschedule
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setReplaceModalCase({
                                        docId: doc.id,
                                        title: doc.title,
                                        currentUtc: doc.scheduledReleaseUtc,
                                      });
                                      setReplaceTitle(doc.title + ' (Updated)');
                                      setReplaceReleaseUtc(toDatetimeLocal(doc.scheduledReleaseUtc));
                                      setReplaceReason('');
                                      setReplaceFile(null);
                                    }}
                                    style={{
                                      padding: '5px 10px',
                                      fontSize: '11px',
                                      borderRadius: '4px',
                                      border: '1px solid #6366f1',
                                      background: '#0f172a',
                                      color: '#a5b4fc',
                                      cursor: 'pointer',
                                    }}
                                  >
                                    🔄 Replace
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setRevokeModalCase({ docId: doc.id, title: doc.title });
                                      setRevokeReason('');
                                    }}
                                    style={{
                                      padding: '5px 10px',
                                      fontSize: '11px',
                                      borderRadius: '4px',
                                      border: '1px solid #dc2626',
                                      background: '#0f172a',
                                      color: '#f87171',
                                      cursor: 'pointer',
                                    }}
                                  >
                                    🚫 Revoke
                                  </button>
                                </>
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
      {/* TAB 3: ROUND CONFIGURATION                                                */}
      {/* ========================================================================= */}
      {activeTab === 'round-config' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          {/* Room and Round Selector */}
          <div style={{ background: '#1e293b', padding: '18px 20px', borderRadius: '12px', border: '1px solid #334155', display: 'flex', gap: '16px', alignItems: 'center' }}>
            <div style={{ flex: 1 }}>
              <label style={{ display: 'block', fontSize: '12px', color: '#94a3b8', marginBottom: '6px', fontWeight: 'bold' }}>
                ASSIGNED ROOM:
              </label>
              <select
                value={selectedRoomId}
                onChange={(e) => setSelectedRoomId(e.target.value)}
                style={{ width: '100%', padding: '10px 12px', borderRadius: '8px', background: '#0f172a', border: '1px solid #334155', color: '#f8fafc', fontSize: '14px' }}
              >
                {rooms.map((r) => (
                  <option key={r.id} value={r.id}>{r.name}</option>
                ))}
              </select>
            </div>
            <div style={{ flex: 1 }}>
              <label style={{ display: 'block', fontSize: '12px', color: '#94a3b8', marginBottom: '6px', fontWeight: 'bold' }}>
                ROUND TO CONFIGURE:
              </label>
              <select
                value={selectedRoundId}
                onChange={(e) => setSelectedRoundId(e.target.value)}
                style={{ width: '100%', padding: '10px 12px', borderRadius: '8px', background: '#0f172a', border: '1px solid #334155', color: '#f8fafc', fontSize: '14px' }}
              >
                {rounds.map((rd) => (
                  <option key={rd.id} value={rd.id}>
                    Round {rd.roundNumber}: {rd.title} ({rd.status})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <button
                type="button"
                onClick={() => {
                  setShowCreateRoundModal(true);
                  setNewRoundNumber(rounds.length + 1);
                  setNewRoundTitle(`Round ${rounds.length + 1}`);
                  setNewRoundDescription('');
                  setNewRoundRelease('');
                  setNewRoundDeadline('');
                }}
                style={{
                  marginTop: '18px',
                  padding: '10px 16px',
                  borderRadius: '8px',
                  border: 'none',
                  background: '#6366f1',
                  color: '#fff',
                  fontSize: '13px',
                  cursor: 'pointer',
                  fontWeight: 'bold',
                }}
              >
                + Create New Round
              </button>
            </div>
          </div>

          {/* Round Configuration Form */}
          {loadingRoundConfig ? (
            <div style={{ padding: '36px', textAlign: 'center', color: '#94a3b8', fontSize: '14px', background: '#1e293b', borderRadius: '12px' }}>
              Loading round configuration...
            </div>
          ) : !roundConfigDetails ? (
            <div style={{ padding: '36px', textAlign: 'center', color: '#94a3b8', fontSize: '14px', background: '#1e293b', borderRadius: '12px', border: '1px dashed #334155' }}>
              No round selected or rounds available in this room.
            </div>
          ) : (
            <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
              {/* Lifecycle Notice */}
              {(roundConfigDetails.status === 'FINALIZED' || roundConfigDetails.status === 'ARCHIVED') && (
                <div style={{ background: '#7f1d1d', color: '#fecaca', padding: '14px 18px', borderRadius: '8px', marginBottom: '20px', border: '1px solid #dc2626', fontSize: '13px' }}>
                  <strong>Lifecycle Restriction:</strong> This round is currently in <code>{roundConfigDetails.status}</code> state. Configuration changes are frozen under competition invariants.
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
                <div>
                  <h3 style={{ margin: '0 0 4px 0', fontSize: '18px', color: '#f8fafc' }}>
                    Round {roundConfigDetails.roundNumber}: {roundConfigDetails.title}
                  </h3>
                  <div style={{ fontSize: '13px', color: '#94a3b8' }}>
                    Configure authoritative timetable, deliverable limits, and submission policies.
                  </div>
                </div>
                <span
                  style={{
                    padding: '4px 12px',
                    borderRadius: '6px',
                    fontSize: '12px',
                    fontWeight: 'bold',
                    background:
                      roundConfigDetails.status === 'RELEASED'
                        ? '#064e3b'
                        : roundConfigDetails.status === 'DRAFT'
                        ? '#334155'
                        : '#78350f',
                    color:
                      roundConfigDetails.status === 'RELEASED'
                        ? '#a7f3d0'
                        : roundConfigDetails.status === 'DRAFT'
                        ? '#94a3b8'
                        : '#fde68a',
                  }}
                >
                  {roundConfigDetails.status}
                </span>
              </div>

              <form onSubmit={handleSaveRoundConfig} style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '16px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: '600' }}>
                      Round Title *
                    </label>
                    <input
                      type="text"
                      required
                      value={cfgTitle}
                      onChange={(e) => setCfgTitle(e.target.value)}
                      disabled={roundConfigDetails.status === 'FINALIZED' || roundConfigDetails.status === 'ARCHIVED'}
                      style={{ width: '100%', padding: '10px 12px', borderRadius: '8px', background: '#0f172a', border: '1px solid #334155', color: '#f8fafc', fontSize: '14px' }}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: '600' }}>
                      Lifecycle Status *
                    </label>
                    <select
                      value={cfgStatus}
                      onChange={(e) => setCfgStatus(e.target.value as RoundStatus)}
                      disabled={roundConfigDetails.status === 'FINALIZED' || roundConfigDetails.status === 'ARCHIVED'}
                      style={{ width: '100%', padding: '10px 12px', borderRadius: '8px', background: '#0f172a', border: '1px solid #334155', color: '#f8fafc', fontSize: '14px' }}
                    >
                      <option value="DRAFT">DRAFT (Hidden from participants)</option>
                      <option value="RELEASED">RELEASED (Active Competition)</option>
                      <option value="SUBMISSIONS_CLOSED">SUBMISSIONS_CLOSED</option>
                      <option value="EVALUATION">EVALUATION (Judging in progress)</option>
                      <option value="FINALIZED">FINALIZED (Locked)</option>
                      <option value="ARCHIVED">ARCHIVED</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: '600' }}>
                    Description / Deliverable Instructions
                  </label>
                  <textarea
                    rows={3}
                    value={cfgDescription}
                    onChange={(e) => setCfgDescription(e.target.value)}
                    disabled={roundConfigDetails.status === 'FINALIZED' || roundConfigDetails.status === 'ARCHIVED'}
                    placeholder="Describe problem statement, expectations, and judging emphasis..."
                    style={{ width: '100%', padding: '10px 12px', borderRadius: '8px', background: '#0f172a', border: '1px solid #334155', color: '#f8fafc', fontSize: '13px' }}
                  />
                </div>

                {/* Timetable Configuration */}
                <div style={{ background: '#0f172a', padding: '18px', borderRadius: '8px', border: '1px solid #334155' }}>
                  <h4 style={{ margin: '0 0 12px 0', fontSize: '14px', color: '#38bdf8' }}>Authoritative Timetable</h4>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '14px' }}>
                    <div>
                      <label style={{ display: 'block', fontSize: '11px', color: '#94a3b8', marginBottom: '6px', fontWeight: '600' }}>
                        Scheduled Release (Local Time) *
                      </label>
                      <input
                        type="datetime-local"
                        required
                        value={cfgScheduledRelease}
                        onChange={(e) => setCfgScheduledRelease(e.target.value)}
                        disabled={roundConfigDetails.status === 'FINALIZED' || roundConfigDetails.status === 'ARCHIVED'}
                        style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#1e293b', border: '1px solid #334155', color: '#f8fafc', fontSize: '13px' }}
                      />
                    </div>

                    <div>
                      <label style={{ display: 'block', fontSize: '11px', color: '#94a3b8', marginBottom: '6px', fontWeight: '600' }}>
                        Submission Deadline (Local Time) *
                      </label>
                      <input
                        type="datetime-local"
                        required
                        value={cfgDeadline}
                        onChange={(e) => setCfgDeadline(e.target.value)}
                        disabled={roundConfigDetails.status === 'FINALIZED' || roundConfigDetails.status === 'ARCHIVED'}
                        style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#1e293b', border: '1px solid #334155', color: '#f8fafc', fontSize: '13px' }}
                      />
                    </div>

                    <div>
                      <label style={{ display: 'block', fontSize: '11px', color: '#94a3b8', marginBottom: '6px', fontWeight: '600' }}>
                        Grace Period (Seconds) *
                      </label>
                      <input
                        type="number"
                        min={0}
                        required
                        value={cfgGraceSeconds}
                        onChange={(e) => setCfgGraceSeconds(Number(e.target.value))}
                        disabled={roundConfigDetails.status === 'FINALIZED' || roundConfigDetails.status === 'ARCHIVED'}
                        style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#1e293b', border: '1px solid #334155', color: '#f8fafc', fontSize: '13px' }}
                      />
                    </div>
                  </div>

                  {/* Timetable Calculation Preview */}
                  {cfgScheduledRelease && cfgDeadline && (
                    <div style={{ marginTop: '12px', fontSize: '12px', color: '#cbd5e1', display: 'flex', gap: '20px' }}>
                      <span>
                        ⏱️ <strong>Preparation Window:</strong>{' '}
                        {(() => {
                          const diff = new Date(cfgDeadline).getTime() - new Date(cfgScheduledRelease).getTime();
                          if (diff <= 0) return 'Invalid: Release after deadline';
                          const hrs = Math.floor(diff / 3600000);
                          const mins = Math.floor((diff % 3600000) / 60000);
                          return `${hrs > 0 ? `${hrs}h ` : ''}${mins}m duration`;
                        })()}
                      </span>
                      <span>
                        🔒 <strong>Cutoff with Grace Buffer:</strong>{' '}
                        {new Date(new Date(cfgDeadline).getTime() + cfgGraceSeconds * 1000).toLocaleTimeString()}
                      </span>
                    </div>
                  )}
                </div>

                {/* Upload Policy Configuration */}
                <div style={{ background: '#0f172a', padding: '18px', borderRadius: '8px', border: '1px solid #334155' }}>
                  <h4 style={{ margin: '0 0 12px 0', fontSize: '14px', color: '#38bdf8' }}>Submission & Deliverable Rules</h4>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: '14px', alignItems: 'center' }}>
                    <div>
                      <label style={{ display: 'block', fontSize: '11px', color: '#94a3b8', marginBottom: '6px', fontWeight: '600' }}>
                        Max Upload Size (MB) *
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={500}
                        required
                        value={cfgMaxFileMb}
                        onChange={(e) => setCfgMaxFileMb(Number(e.target.value))}
                        disabled={roundConfigDetails.status === 'FINALIZED' || roundConfigDetails.status === 'ARCHIVED'}
                        style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#1e293b', border: '1px solid #334155', color: '#f8fafc', fontSize: '13px' }}
                      />
                    </div>

                    <div>
                      <label style={{ display: 'block', fontSize: '11px', color: '#94a3b8', marginBottom: '6px', fontWeight: '600' }}>
                        Permitted MIME Types (comma-separated) *
                      </label>
                      <input
                        type="text"
                        required
                        placeholder="application/pdf, application/zip"
                        value={cfgAllowedMimes}
                        onChange={(e) => setCfgAllowedMimes(e.target.value)}
                        disabled={roundConfigDetails.status === 'FINALIZED' || roundConfigDetails.status === 'ARCHIVED'}
                        style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#1e293b', border: '1px solid #334155', color: '#f8fafc', fontSize: '13px' }}
                      />
                    </div>
                  </div>

                  <div style={{ marginTop: '16px' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', color: '#f8fafc', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={cfgAllowLate}
                        onChange={(e) => setCfgAllowLate(e.target.checked)}
                        disabled={roundConfigDetails.status === 'FINALIZED' || roundConfigDetails.status === 'ARCHIVED'}
                      />
                      <span>Allow Late Submissions after deadline and grace period (flagged as LATE for scoring penalty)</span>
                    </label>
                  </div>
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px' }}>
                  <button
                    type="button"
                    onClick={() => selectedRoundId && loadRoundConfig(selectedRoundId)}
                    disabled={savingRoundConfig}
                    style={{
                      padding: '10px 18px',
                      borderRadius: '8px',
                      border: '1px solid #475569',
                      background: '#0f172a',
                      color: '#cbd5e1',
                      fontSize: '13px',
                      cursor: 'pointer',
                    }}
                  >
                    Reset Changes
                  </button>
                  <button
                    type="submit"
                    disabled={savingRoundConfig || roundConfigDetails.status === 'FINALIZED' || roundConfigDetails.status === 'ARCHIVED'}
                    style={{
                      padding: '10px 24px',
                      borderRadius: '8px',
                      border: 'none',
                      background: savingRoundConfig || roundConfigDetails.status === 'FINALIZED' || roundConfigDetails.status === 'ARCHIVED' ? '#475569' : '#0284c7',
                      color: '#fff',
                      fontWeight: 'bold',
                      fontSize: '14px',
                      cursor: savingRoundConfig || roundConfigDetails.status === 'FINALIZED' || roundConfigDetails.status === 'ARCHIVED' ? 'not-allowed' : 'pointer',
                    }}
                  >
                    {savingRoundConfig ? 'Saving Configuration...' : 'Save Round Configuration'}
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 4: ROOM SCORING & RUBRICS (PD-03)                                     */}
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

      {/* ========================================================================= */}
      {/* ADVANCEMENT & QUALIFICATION POLICY TAB                                   */}
      {/* ========================================================================= */}
      {activeTab === 'advancement' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          {/* Header */}
          <div style={{ background: '#1e293b', border: '1px solid #334155', borderRadius: '12px', padding: '24px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '16px' }}>
              <div>
                <h2 style={{ margin: '0 0 6px 0', fontSize: '20px', color: '#f8fafc' }}>
                  Round Qualification Policy & Standings Preview
                </h2>
                <p style={{ margin: 0, fontSize: '13px', color: '#94a3b8' }}>
                  Configure room-scoped advancement cutoffs, preview live qualifiers with deterministic tie-breakers, and inspect qualification decisions.
                </p>
              </div>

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

            {qualificationPreview && (
              <div style={{ marginTop: '20px', display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
                {qualificationPreview.publication.hasPublishedResults && !qualificationPreview.publication.isOutdated ? (
                  <span style={{ padding: '6px 12px', borderRadius: '6px', background: '#064e3b', border: '1px solid #059669', color: '#a7f3d0', fontSize: '12px', fontWeight: 'bold' }}>
                    ✅ Official Published Standings (Rev #{qualificationPreview.publication.latestPublishedRevision})
                  </span>
                ) : (
                  <span style={{ padding: '6px 12px', borderRadius: '6px', background: '#78350f', border: '1px solid #d97706', color: '#fde68a', fontSize: '12px', fontWeight: 'bold' }}>
                    ℹ️ Provisional Standings Preview
                  </span>
                )}

                <span style={{ padding: '6px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#818cf8', fontSize: '12px', fontWeight: 'bold' }}>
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

          {/* Configuration and Roster Grid */}
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(320px, 380px) 1fr', gap: '24px' }}>
            {/* Policy Config */}
            <div style={{ background: '#1e293b', border: '1px solid #334155', borderRadius: '12px', padding: '24px' }}>
              <h3 style={{ margin: '0 0 16px 0', fontSize: '16px', color: '#f8fafc', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span>⚙️</span> Room Advancement Policy
              </h3>

              <form onSubmit={handleSaveAdvancementPolicy} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                    Advancement Model:
                  </label>
                  <select
                    value={advPolicyType}
                    onChange={(e) => setAdvPolicyType(e.target.value as AdvancementPolicyType)}
                    style={{ width: '100%', padding: '10px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '13px' }}
                  >
                    <option value={AdvancementPolicyType.TOP_N}>Top N Teams (Advance Top Ranked)</option>
                    <option value={AdvancementPolicyType.SCORE_THRESHOLD}>Score Threshold (Minimum Marks)</option>
                    <option value={AdvancementPolicyType.PERCENTAGE_THRESHOLD}>Percentage Threshold (Top %)</option>
                    <option value={AdvancementPolicyType.MANUAL_REVIEW}>Manual Review</option>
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
                  </div>
                )}

                {advPolicyType === AdvancementPolicyType.SCORE_THRESHOLD && (
                  <div>
                    <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                      Score Threshold:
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
                  </div>
                )}

                {advPolicyType === AdvancementPolicyType.PERCENTAGE_THRESHOLD && (
                  <div>
                    <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                      Top Percentage (%):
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
                  </div>
                )}

                <div>
                  <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                    Cutoff Tie Policy:
                  </label>
                  <select
                    value={advCutoffTiePolicy}
                    onChange={(e) => setAdvCutoffTiePolicy(e.target.value as CutoffTiePolicy)}
                    style={{ width: '100%', padding: '10px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '13px' }}
                  >
                    <option value={CutoffTiePolicy.TIE_BREAKER_STRICT}>Strict Tie-Breaker</option>
                    <option value={CutoffTiePolicy.ADVANCE_ALL_TIED}>Advance All Tied Teams at Cutoff</option>
                    <option value={CutoffTiePolicy.ELIMINATE_ALL_TIED}>Eliminate All Tied Teams at Cutoff</option>
                  </select>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                    Destination Round:
                  </label>
                  <select
                    value={advDestinationRoundId}
                    onChange={(e) => setAdvDestinationRoundId(e.target.value)}
                    style={{ width: '100%', padding: '10px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '13px' }}
                  >
                    <option value="">No destination round (Qualification only)</option>
                    {rounds
                      .filter((r) => r.id !== selectedRoundId)
                      .map((r) => (
                        <option key={r.id} value={r.id}>
                          Round #{r.roundNumber}: {r.title} ({r.status})
                        </option>
                      ))}
                  </select>
                </div>

                <button
                  type="submit"
                  disabled={savingAdvPolicy || !selectedRoundId}
                  style={{
                    width: '100%',
                    padding: '10px 16px',
                    borderRadius: '6px',
                    border: 'none',
                    background: '#6366f1',
                    color: '#fff',
                    fontWeight: 'bold',
                    fontSize: '13px',
                    cursor: savingAdvPolicy || !selectedRoundId ? 'not-allowed' : 'pointer',
                  }}
                >
                  {savingAdvPolicy ? 'Saving...' : 'Save Policy'}
                </button>
              </form>
            </div>

            {/* Live Roster Table */}
            <div style={{ background: '#1e293b', border: '1px solid #334155', borderRadius: '12px', padding: '24px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h3 style={{ margin: 0, fontSize: '16px', color: '#f8fafc' }}>
                  Qualification Standings Preview
                </h3>
                <span style={{ fontSize: '12px', color: '#94a3b8' }}>
                  Official advancement execution is performed by Platform Administrators
                </span>
              </div>

              <div style={{ overflowX: 'auto', border: '1px solid #334155', borderRadius: '8px' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '13px' }}>
                  <thead>
                    <tr style={{ background: '#0f172a', borderBottom: '1px solid #334155', color: '#94a3b8' }}>
                      <th style={{ padding: '10px 12px', width: '60px' }}>Rank</th>
                      <th style={{ padding: '10px 12px', width: '110px' }}>Team Code</th>
                      <th style={{ padding: '10px 12px' }}>Team Name</th>
                      <th style={{ padding: '10px 12px', width: '90px' }}>Final Score</th>
                      <th style={{ padding: '10px 12px', width: '120px' }}>Status</th>
                      <th style={{ padding: '10px 12px' }}>Rationale</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loadingAdvPreview ? (
                      <tr>
                        <td colSpan={6} style={{ padding: '24px', textAlign: 'center', color: '#94a3b8' }}>
                          Calculating qualification preview...
                        </td>
                      </tr>
                    ) : !qualificationPreview || qualificationPreview.teams.length === 0 ? (
                      <tr>
                        <td colSpan={6} style={{ padding: '24px', textAlign: 'center', color: '#64748b' }}>
                          No team submissions or scores available.
                        </td>
                      </tr>
                    ) : (
                      qualificationPreview.teams.map((item: any, idx: number) => {
                        const isQual = item.status === TeamQualificationStatus.QUALIFIED;
                        return (
                          <tr
                            key={item.teamId || idx}
                            style={{
                              borderBottom: '1px solid #1e293b',
                              background: isQual ? 'rgba(99, 102, 241, 0.1)' : idx % 2 === 0 ? '#111827' : '#0f172a',
                            }}
                          >
                            <td style={{ padding: '10px 12px', fontWeight: 'bold', color: '#f8fafc' }}>
                              #{item.rank}
                            </td>
                            <td style={{ padding: '10px 12px', fontFamily: 'monospace', color: '#818cf8' }}>
                              {item.teamCode}
                            </td>
                            <td style={{ padding: '10px 12px', color: '#e2e8f0' }}>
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
                              ) : (
                                <span style={{ padding: '4px 8px', borderRadius: '4px', background: '#7f1d1d', border: '1px solid #dc2626', color: '#fca5a5', fontSize: '11px', fontWeight: 'bold' }}>
                                  ELIMINATED
                                </span>
                              )}
                              {item.isCutoffTied && (
                                <span style={{ marginLeft: '6px', padding: '2px 6px', borderRadius: '4px', background: '#78350f', border: '1px solid #d97706', color: '#fde68a', fontSize: '10px', fontWeight: 'bold' }}>
                                  TIED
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
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 7: OFFICIAL ANNOUNCEMENTS                                            */}
      {/* ========================================================================= */}
      {activeTab === 'announcements' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          {/* Header Card */}
          <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '16px', marginBottom: '16px' }}>
              <div>
                <h2 style={{ fontSize: '20px', fontWeight: 'bold', color: '#f8fafc', margin: '0 0 4px 0' }}>
                  📢 Room Announcements Desk
                </h2>
                <p style={{ fontSize: '13px', color: '#94a3b8', margin: 0 }}>
                  Draft, schedule, publish, and archive official communications for <strong>{roomName || 'selected room'}</strong>.
                </p>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <button
                  type="button"
                  onClick={() => loadAnnouncements(selectedRoomId)}
                  disabled={loadingAnnouncements}
                  style={{
                    padding: '8px 16px',
                    borderRadius: '6px',
                    border: '1px solid #475569',
                    background: '#0f172a',
                    color: '#cbd5e1',
                    fontSize: '13px',
                    cursor: loadingAnnouncements ? 'not-allowed' : 'pointer',
                  }}
                >
                  {loadingAnnouncements ? 'Refreshing...' : '🔄 Refresh Announcements'}
                </button>
              </div>
            </div>

            {/* Target Audience Scope Preview Pill */}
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
              <span style={{ fontSize: '16px' }}>🎯</span>
              <span>
                <strong>Audience Perimeter:</strong>{' '}
                {announcementTargetScope === 'ROOM' ? (
                  <span>
                    Broadcasting to <strong>Entire Room</strong> ({roomName || 'Selected Room'}). All assigned teams and members will receive this communication.
                  </span>
                ) : (
                  <span>
                    Scoped strictly to <strong>Round {rounds.find(r => r.id === announcementRoundId)?.roundNumber || '?'}: {rounds.find(r => r.id === announcementRoundId)?.title || 'Selected Round'}</strong>. Only participating teams in this round will see this notice.
                  </span>
                )}
              </span>
            </div>
          </div>

          {/* Create Announcement Form */}
          <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
            <h3 style={{ fontSize: '16px', fontWeight: 'bold', color: '#f8fafc', margin: '0 0 16px 0' }}>
              Create New Official Announcement
            </h3>

            <form style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '16px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                    Announcement Title * (3–200 characters)
                  </label>
                  <input
                    type="text"
                    required
                    minLength={3}
                    maxLength={200}
                    value={announcementTitle}
                    onChange={(e) => setAnnouncementTitle(e.target.value)}
                    placeholder="e.g. Schedule Update: Round 1 Submissions Extended by 15 Minutes"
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
                    Target Scope *
                  </label>
                  <select
                    value={announcementTargetScope}
                    onChange={(e) => setAnnouncementTargetScope(e.target.value as any)}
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
                    <option value="ROOM">Room-Wide (All Teams in Room)</option>
                    <option value="ROUND">Round-Scoped (Specific Round)</option>
                  </select>
                </div>
              </div>

              {announcementTargetScope === 'ROUND' && (
                <div>
                  <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                    Select Target Round *
                  </label>
                  <select
                    value={announcementRoundId}
                    onChange={(e) => setAnnouncementRoundId(e.target.value)}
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
                    <option value="">Choose a round...</option>
                    {rounds.map((r) => (
                      <option key={r.id} value={r.id}>
                        Round {r.roundNumber}: {r.title} ({r.status})
                      </option>
                    ))}
                  </select>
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
                  value={announcementBody}
                  onChange={(e) => setAnnouncementBody(e.target.value)}
                  placeholder="Provide authoritative competition instructions, clarifications, or schedule adjustments..."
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
                  Scheduled Publication (Optional — leave blank for immediate release upon publication)
                </label>
                <input
                  type="datetime-local"
                  value={announcementScheduledFor}
                  onChange={(e) => setAnnouncementScheduledFor(e.target.value)}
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
                  disabled={creatingAnnouncement || announcementTitle.trim().length < 3 || announcementBody.trim().length < 10}
                  onClick={(e) => handleCreateAnnouncement(e, false)}
                  style={{
                    padding: '10px 20px',
                    borderRadius: '6px',
                    border: '1px solid #475569',
                    background: '#0f172a',
                    color: '#cbd5e1',
                    fontSize: '13px',
                    fontWeight: 'bold',
                    cursor: creatingAnnouncement ? 'not-allowed' : 'pointer',
                  }}
                >
                  {creatingAnnouncement ? 'Saving...' : '💾 Save as Draft'}
                </button>

                <button
                  type="button"
                  disabled={creatingAnnouncement || announcementTitle.trim().length < 3 || announcementBody.trim().length < 10}
                  onClick={(e) => handleCreateAnnouncement(e, true)}
                  style={{
                    padding: '10px 22px',
                    borderRadius: '6px',
                    border: 'none',
                    background: '#16a34a',
                    color: '#fff',
                    fontSize: '13px',
                    fontWeight: 'bold',
                    cursor: creatingAnnouncement ? 'not-allowed' : 'pointer',
                  }}
                >
                  {creatingAnnouncement ? 'Publishing...' : '🚀 Save & Publish Immediately'}
                </button>
              </div>
            </form>
          </div>

          {/* Announcements Roster */}
          <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
              <h3 style={{ fontSize: '16px', fontWeight: 'bold', color: '#f8fafc', margin: 0 }}>
                Existing Communications ({announcementsList.length})
              </h3>

              <div style={{ display: 'flex', gap: '8px' }}>
                {['ALL', 'DRAFT', 'PUBLISHED', 'ARCHIVED'].map((st) => (
                  <button
                    key={st}
                    onClick={() => setAnnouncementFilterStatus(st)}
                    style={{
                      padding: '4px 12px',
                      borderRadius: '4px',
                      fontSize: '12px',
                      fontWeight: 'bold',
                      border: 'none',
                      background: announcementFilterStatus === st ? '#6366f1' : '#0f172a',
                      color: announcementFilterStatus === st ? '#fff' : '#94a3b8',
                      cursor: 'pointer',
                    }}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>

            {announcementsList.filter(a => announcementFilterStatus === 'ALL' || a.status === announcementFilterStatus).length > 0 ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                {announcementsList
                  .filter(a => announcementFilterStatus === 'ALL' || a.status === announcementFilterStatus)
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
                                  🎯 Round {ann.round?.roundNumber || '?'}: {ann.round?.title || 'Round'}
                                </span>
                              ) : (
                                <span style={{ padding: '3px 8px', borderRadius: '4px', fontSize: '11px', fontWeight: 'bold', background: '#0369a1', color: '#e0f2fe' }}>
                                  🚪 Room-Wide ({ann.room?.name || 'Room'})
                                </span>
                              )
                            ) : (
                              <span style={{ padding: '3px 8px', borderRadius: '4px', fontSize: '11px', fontWeight: 'bold', background: '#312e81', color: '#c7d2fe' }}>
                                🌐 Global
                              </span>
                            )}

                            <h4 style={{ fontSize: '15px', fontWeight: 'bold', color: '#f8fafc', margin: 0 }}>
                              {ann.title}
                            </h4>
                          </div>

                          <div style={{ display: 'flex', gap: '8px' }}>
                            {isDraft && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditAnnouncementModal(ann);
                                    setEditTitle(ann.title);
                                    setEditBody(ann.body);
                                    setEditTargetScope(ann.roundId ? 'ROUND' : 'ROOM');
                                    setEditRoundId(ann.roundId || '');
                                    setEditScheduledFor(toDatetimeLocal(ann.scheduledForUtc));
                                  }}
                                  style={{
                                    padding: '5px 12px',
                                    borderRadius: '4px',
                                    border: '1px solid #475569',
                                    background: '#1e293b',
                                    color: '#cbd5e1',
                                    fontSize: '12px',
                                    cursor: 'pointer',
                                  }}
                                >
                                  ✏️ Edit Draft
                                </button>

                                <button
                                  type="button"
                                  onClick={() => setConfirmPublishAnnouncement(ann)}
                                  style={{
                                    padding: '5px 12px',
                                    borderRadius: '4px',
                                    border: 'none',
                                    background: '#16a34a',
                                    color: '#fff',
                                    fontSize: '12px',
                                    fontWeight: 'bold',
                                    cursor: 'pointer',
                                  }}
                                >
                                  🚀 Publish Now
                                </button>
                              </>
                            )}

                            {!isArchived && (
                              <button
                                type="button"
                                disabled={archivingAnnouncementId === ann.id}
                                onClick={() => handleArchiveAnnouncement(ann.id)}
                                style={{
                                  padding: '5px 12px',
                                  borderRadius: '4px',
                                  border: '1px solid #475569',
                                  background: '#1e293b',
                                  color: '#f87171',
                                  fontSize: '12px',
                                  cursor: archivingAnnouncementId === ann.id ? 'not-allowed' : 'pointer',
                                }}
                              >
                                {archivingAnnouncementId === ann.id ? 'Archiving...' : '📦 Archive'}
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
                            <span>Published: <strong style={{ color: '#a7f3d0' }}>{new Date(ann.publishedAtUtc).toLocaleString()}</strong> by {ann.publishedBy?.fullName || ann.publishedBy?.username || 'Official'}</span>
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
                No announcements match the selected filter for this room.
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 8: ACTIVITY MONITORING & INCIDENT REVIEW (PD-07)                      */}
      {/* ========================================================================= */}
      {activeTab === 'activity-review' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          {/* Header Card with Room and Round Selectors */}
          <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '16px', marginBottom: '20px' }}>
              <div>
                <h2 style={{ fontSize: '20px', fontWeight: 'bold', color: '#f8fafc', margin: '0 0 4px 0' }}>
                  🛡️ Browser Activity & Incident Review Desk
                </h2>
                <p style={{ fontSize: '13px', color: '#94a3b8', margin: 0 }}>
                  Transparent browser-visibility observations, incident triage, and determinations for room <strong>{roomName || 'selected room'}</strong>.
                </p>
              </div>

              <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                <button
                  onClick={() => selectedRoundId && loadMonitoringOverview(selectedRoundId)}
                  disabled={loadingMonitoring || !selectedRoundId}
                  style={{
                    padding: '8px 16px',
                    borderRadius: '6px',
                    border: '1px solid #475569',
                    background: '#0f172a',
                    color: '#cbd5e1',
                    fontSize: '13px',
                    fontWeight: 'bold',
                    cursor: loadingMonitoring || !selectedRoundId ? 'not-allowed' : 'pointer',
                  }}
                >
                  {loadingMonitoring ? 'Refreshing...' : '🔄 Refresh Overview'}
                </button>
                <button
                  onClick={() => setConfiguringMonitoring(!configuringMonitoring)}
                  style={{
                    padding: '8px 16px',
                    borderRadius: '6px',
                    border: 'none',
                    background: '#6366f1',
                    color: '#fff',
                    fontSize: '13px',
                    fontWeight: 'bold',
                    cursor: 'pointer',
                  }}
                >
                  ⚙️ Configure Monitoring
                </button>
              </div>
            </div>

            {/* Room and Round Selector Controls */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#94a3b8', marginBottom: '6px', fontWeight: 'bold' }}>
                  Select Event Room
                </label>
                <select
                  value={selectedRoomId}
                  onChange={(e) => {
                    setSelectedRoomId(e.target.value);
                  }}
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: '8px',
                    background: '#0f172a',
                    border: '1px solid #334155',
                    color: '#fff',
                    fontSize: '13px',
                  }}
                >
                  {rooms.map((rm) => (
                    <option key={rm.id} value={rm.id}>
                      {rm.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#94a3b8', marginBottom: '6px', fontWeight: 'bold' }}>
                  Select Round
                </label>
                <select
                  value={selectedRoundId}
                  onChange={(e) => {
                    setSelectedRoundId(e.target.value);
                    if (e.target.value) {
                      loadMonitoringOverview(e.target.value);
                    }
                  }}
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: '8px',
                    background: '#0f172a',
                    border: '1px solid #334155',
                    color: '#fff',
                    fontSize: '13px',
                  }}
                >
                  {rounds.map((rnd) => (
                    <option key={rnd.id} value={rnd.id}>
                      Round {rnd.roundNumber}: {rnd.title} ({rnd.status})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Monitoring Configuration Sub-Panel (Collapsible) */}
            {configuringMonitoring && (
              <div style={{ marginTop: '20px', padding: '16px 20px', borderRadius: '8px', background: '#0f172a', border: '1px solid #4338ca' }}>
                <h4 style={{ margin: '0 0 12px 0', fontSize: '14px', color: '#c7d2fe' }}>
                  Round Monitoring Settings
                </h4>
                <div style={{ display: 'flex', gap: '24px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', color: '#e2e8f0', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={cfgMonitoringEnabled}
                      onChange={(e) => setCfgMonitoringEnabled(e.target.checked)}
                      style={{ width: '16px', height: '16px' }}
                    />
                    Enable Browser Activity Monitoring
                  </label>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <label style={{ fontSize: '13px', color: '#cbd5e1' }}>
                      Incident Flag Threshold (Events):
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={cfgMonitoringThreshold}
                      onChange={(e) => setCfgMonitoringThreshold(Math.max(1, Math.min(100, parseInt(e.target.value, 10) || 1)))}
                      style={{ width: '80px', padding: '6px 10px', borderRadius: '6px', background: '#1e293b', border: '1px solid #334155', color: '#fff', fontSize: '13px' }}
                    />
                  </div>

                  <button
                    onClick={handleSaveMonitoringConfig}
                    disabled={savingMonitoringConfig}
                    style={{
                      padding: '8px 18px',
                      borderRadius: '6px',
                      border: 'none',
                      background: '#16a34a',
                      color: '#fff',
                      fontSize: '13px',
                      fontWeight: 'bold',
                      cursor: savingMonitoringConfig ? 'not-allowed' : 'pointer',
                    }}
                  >
                    {savingMonitoringConfig ? 'Saving...' : '💾 Save Settings'}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Advisory Invariant Notice */}
          <div
            style={{
              background: 'rgba(30, 58, 138, 0.25)',
              border: '1px solid #1e40af',
              borderRadius: '8px',
              padding: '14px 18px',
              fontSize: '13px',
              color: '#cbd5e1',
              display: 'flex',
              alignItems: 'flex-start',
              gap: '12px',
            }}
          >
            <span style={{ fontSize: '18px' }}>ℹ️</span>
            <div>
              <strong style={{ color: '#93c5fd' }}>Advisory Invariant:</strong> Browser activity events (window blur, window focus, tab visibility changes) are technical telemetry observations. They <em>never</em> automatically penalize teams, deduct marks, revoke access, or alter scores or qualifications. Any consequential administrative action requires manual review with recorded rationale.
            </div>
          </div>

          {/* KPI Summary Cards */}
          {monitoringOverview && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '16px' }}>
              <div style={{ background: '#1e293b', padding: '16px 20px', borderRadius: '10px', border: '1px solid #334155' }}>
                <div style={{ fontSize: '12px', color: '#94a3b8', marginBottom: '4px' }}>Round Status</div>
                <div style={{ fontSize: '15px', fontWeight: 'bold', color: monitoringOverview.round.monitoringEnabled ? '#4ade80' : '#fbbf24' }}>
                  {monitoringOverview.round.monitoringEnabled ? '● Monitoring Active' : '○ Monitoring Disabled'}
                </div>
                <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
                  Threshold: {monitoringOverview.round.monitoringThreshold} events
                </div>
              </div>

              <div style={{ background: '#1e293b', padding: '16px 20px', borderRadius: '10px', border: '1px solid #334155' }}>
                <div style={{ fontSize: '12px', color: '#94a3b8', marginBottom: '4px' }}>Total Teams</div>
                <div style={{ fontSize: '20px', fontWeight: 'bold', color: '#f8fafc' }}>
                  {monitoringOverview.summary.totalTeams}
                </div>
                <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
                  {monitoringOverview.summary.teamsWithFlags} with recorded events
                </div>
              </div>

              <div style={{ background: '#1e293b', padding: '16px 20px', borderRadius: '10px', border: '1px solid #334155' }}>
                <div style={{ fontSize: '12px', color: '#94a3b8', marginBottom: '4px' }}>Needs Review</div>
                <div style={{ fontSize: '20px', fontWeight: 'bold', color: monitoringOverview.summary.needsReviewCount > 0 ? '#f59e0b' : '#38bdf8' }}>
                  {monitoringOverview.summary.needsReviewCount}
                </div>
                <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
                  {monitoringOverview.summary.pendingCount} pending review
                </div>
              </div>

              <div style={{ background: '#1e293b', padding: '16px 20px', borderRadius: '10px', border: '1px solid #334155' }}>
                <div style={{ fontSize: '12px', color: '#94a3b8', marginBottom: '4px' }}>Resolved Reviews</div>
                <div style={{ fontSize: '20px', fontWeight: 'bold', color: '#a7f3d0' }}>
                  {monitoringOverview.summary.reviewedCount + monitoringOverview.summary.dismissedCount}
                </div>
                <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
                  {monitoringOverview.summary.reviewedCount} reviewed, {monitoringOverview.summary.dismissedCount} dismissed
                </div>
              </div>
            </div>
          )}

          {/* Incident Filter & Search Bar */}
          <div style={{ background: '#1e293b', padding: '16px 20px', borderRadius: '10px', border: '1px solid #334155', display: 'flex', gap: '16px', alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: '220px' }}>
              <input
                type="text"
                placeholder="Search team code or name..."
                value={monitoringSearchQuery}
                onChange={(e) => setMonitoringSearchQuery(e.target.value)}
                style={{
                  width: '100%',
                  padding: '8px 12px',
                  borderRadius: '6px',
                  background: '#0f172a',
                  border: '1px solid #334155',
                  color: '#fff',
                  fontSize: '13px',
                }}
              />
            </div>

            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              <span style={{ fontSize: '12px', color: '#94a3b8', fontWeight: 'bold' }}>Filter:</span>
              {(['ALL', 'NEEDS_REVIEW', 'PENDING', 'REVIEWED', 'DISMISSED'] as const).map((st) => (
                <button
                  key={st}
                  onClick={() => setMonitoringFilterStatus(st)}
                  style={{
                    padding: '6px 12px',
                    borderRadius: '6px',
                    border: 'none',
                    background: monitoringFilterStatus === st ? '#6366f1' : '#0f172a',
                    color: monitoringFilterStatus === st ? '#fff' : '#94a3b8',
                    fontSize: '12px',
                    fontWeight: 'bold',
                    cursor: 'pointer',
                  }}
                >
                  {st.replace(/_/g, ' ')}
                </button>
              ))}
            </div>
          </div>

          {/* Incident Overview Table */}
          <div style={{ background: '#1e293b', borderRadius: '12px', border: '1px solid #334155', overflow: 'hidden' }}>
            <div style={{ padding: '18px 24px', borderBottom: '1px solid #334155', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 'bold', color: '#f8fafc' }}>
                Team Activity & Incident Review Log
              </h3>
            </div>

            {loadingMonitoring ? (
              <div style={{ padding: '40px', textAlign: 'center', color: '#94a3b8', fontSize: '14px' }}>
                Loading activity monitoring telemetry...
              </div>
            ) : !monitoringOverview || monitoringOverview.incidents.length === 0 ? (
              <div style={{ padding: '40px', textAlign: 'center', color: '#94a3b8', fontSize: '14px' }}>
                No teams or activity records found for this round.
              </div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '13px' }}>
                  <thead>
                    <tr style={{ background: '#0f172a', color: '#94a3b8', borderBottom: '1px solid #334155' }}>
                      <th style={{ padding: '12px 18px' }}>Team</th>
                      <th style={{ padding: '12px 18px' }}>Total Events</th>
                      <th style={{ padding: '12px 18px' }}>Event Breakdown</th>
                      <th style={{ padding: '12px 18px' }}>Flag Status</th>
                      <th style={{ padding: '12px 18px' }}>Review Status</th>
                      <th style={{ padding: '12px 18px', textAlign: 'right' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {monitoringOverview.incidents
                      .filter((inc: any) => {
                        if (monitoringFilterStatus === 'NEEDS_REVIEW' && inc.flagStatus !== 'NEEDS_REVIEW') return false;
                        if (monitoringFilterStatus === 'PENDING' && inc.reviewStatus !== 'PENDING') return false;
                        if (monitoringFilterStatus === 'REVIEWED' && inc.reviewStatus !== 'REVIEWED') return false;
                        if (monitoringFilterStatus === 'DISMISSED' && inc.reviewStatus !== 'DISMISSED') return false;
                        if (monitoringSearchQuery.trim()) {
                          const q = monitoringSearchQuery.toLowerCase();
                          return inc.team.teamCode.toLowerCase().includes(q) || inc.team.teamName.toLowerCase().includes(q);
                        }
                        return true;
                      })
                      .map((inc: any) => (
                        <tr
                          key={inc.team.id}
                          style={{
                            borderBottom: '1px solid #334155',
                            background: inc.flagStatus === 'NEEDS_REVIEW' ? 'rgba(245, 158, 11, 0.05)' : 'transparent',
                          }}
                        >
                          <td style={{ padding: '14px 18px' }}>
                            <div style={{ fontWeight: 'bold', color: '#f8fafc' }}>{inc.team.teamName}</div>
                            <div style={{ fontSize: '11px', color: '#38bdf8' }}>{inc.team.teamCode} {inc.team.institution ? `• ${inc.team.institution}` : ''}</div>
                          </td>

                          <td style={{ padding: '14px 18px' }}>
                            <span style={{ fontSize: '14px', fontWeight: 'bold', color: inc.totalEvents > 0 ? '#f8fafc' : '#64748b' }}>
                              {inc.totalEvents}
                            </span>
                          </td>

                          <td style={{ padding: '14px 18px' }}>
                            <div style={{ display: 'flex', gap: '8px', fontSize: '11px' }}>
                              <span style={{ color: '#94a3b8' }}>Blur: <strong style={{ color: '#f8fafc' }}>{inc.eventTypeCounts.WINDOW_BLUR}</strong></span>
                              <span style={{ color: '#94a3b8' }}>Focus: <strong style={{ color: '#f8fafc' }}>{inc.eventTypeCounts.WINDOW_FOCUS}</strong></span>
                              <span style={{ color: '#94a3b8' }}>Hidden: <strong style={{ color: '#f8fafc' }}>{inc.eventTypeCounts.VISIBILITY_HIDDEN}</strong></span>
                            </div>
                            {inc.totalDurationHiddenMs > 0 && (
                              <div style={{ fontSize: '10px', color: '#64748b', marginTop: '2px' }}>
                                Hidden duration: {(inc.totalDurationHiddenMs / 1000).toFixed(1)}s
                              </div>
                            )}
                          </td>

                          <td style={{ padding: '14px 18px' }}>
                            {inc.flagStatus === 'NEEDS_REVIEW' ? (
                              <span style={{ background: '#78350f', color: '#fde68a', padding: '3px 8px', borderRadius: '4px', fontSize: '11px', fontWeight: 'bold' }}>
                                NEEDS REVIEW
                              </span>
                            ) : (
                              <span style={{ background: '#1e293b', color: '#94a3b8', padding: '3px 8px', borderRadius: '4px', fontSize: '11px' }}>
                                NORMAL
                              </span>
                            )}
                          </td>

                          <td style={{ padding: '14px 18px' }}>
                            {inc.reviewStatus === 'REVIEWED' ? (
                              <div>
                                <span style={{ background: '#064e3b', color: '#a7f3d0', padding: '3px 8px', borderRadius: '4px', fontSize: '11px', fontWeight: 'bold' }}>
                                  REVIEWED
                                </span>
                                {inc.review?.reviewedBy && (
                                  <div style={{ fontSize: '10px', color: '#64748b', marginTop: '2px' }}>
                                    By {inc.review.reviewedBy.fullName}
                                  </div>
                                )}
                              </div>
                            ) : inc.reviewStatus === 'DISMISSED' ? (
                              <div>
                                <span style={{ background: '#3b0764', color: '#e9d5ff', padding: '3px 8px', borderRadius: '4px', fontSize: '11px', fontWeight: 'bold' }}>
                                  DISMISSED
                                </span>
                                {inc.review?.reviewedBy && (
                                  <div style={{ fontSize: '10px', color: '#64748b', marginTop: '2px' }}>
                                    By {inc.review.reviewedBy.fullName}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span style={{ background: '#1e293b', color: '#f59e0b', padding: '3px 8px', borderRadius: '4px', fontSize: '11px', fontWeight: '600' }}>
                                PENDING
                              </span>
                            )}
                          </td>

                          <td style={{ padding: '14px 18px', textAlign: 'right' }}>
                            <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                              <button
                                onClick={() => setTimelineModalTeam({ id: inc.team.id, code: inc.team.teamCode, name: inc.team.teamName, events: inc.recentEvents })}
                                style={{
                                  padding: '5px 10px',
                                  borderRadius: '4px',
                                  border: '1px solid #475569',
                                  background: '#0f172a',
                                  color: '#38bdf8',
                                  fontSize: '11px',
                                  cursor: 'pointer',
                                }}
                              >
                                📜 Timeline ({inc.totalEvents})
                              </button>

                              <button
                                onClick={() => {
                                  setReviewModalTeam({
                                    id: inc.team.id,
                                    code: inc.team.teamCode,
                                    name: inc.team.teamName,
                                    totalEvents: inc.totalEvents,
                                    flagStatus: inc.flagStatus,
                                    currentReviewStatus: inc.reviewStatus,
                                  });
                                  setReviewStatusChoice(inc.reviewStatus === 'DISMISSED' ? 'DISMISSED' : 'REVIEWED');
                                  setReviewReasonInput(inc.review?.reason || '');
                                }}
                                style={{
                                  padding: '5px 12px',
                                  borderRadius: '4px',
                                  border: 'none',
                                  background: inc.flagStatus === 'NEEDS_REVIEW' ? '#d97706' : '#4f46e5',
                                  color: '#fff',
                                  fontSize: '11px',
                                  fontWeight: 'bold',
                                  cursor: 'pointer',
                                }}
                              >
                                ⚖️ Review
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Activity Incident Review Determination Modal */}
      {reviewModalTeam && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '20px' }}>
          <div style={{ background: '#1e293b', border: '1px solid #6366f1', borderRadius: '12px', padding: '28px', maxWidth: '520px', width: '100%' }}>
            <h3 style={{ margin: '0 0 6px 0', fontSize: '18px', color: '#f8fafc' }}>
              Record Incident Determination
            </h3>
            <p style={{ fontSize: '13px', color: '#94a3b8', margin: '0 0 16px 0' }}>
              Review telemetry observations for team <strong>{reviewModalTeam.name} ({reviewModalTeam.code})</strong>. Recorded determination is signed and stored under cryptographic audit logging.
            </p>

            <form onSubmit={handleSubmitIncidentReview} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                  Determination Status *
                </label>
                <div style={{ display: 'flex', gap: '12px' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', color: '#e2e8f0', cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="reviewStatusChoice"
                      value="REVIEWED"
                      checked={reviewStatusChoice === 'REVIEWED'}
                      onChange={() => setReviewStatusChoice('REVIEWED')}
                    />
                    Mark as Reviewed
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', color: '#e2e8f0', cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="reviewStatusChoice"
                      value="DISMISSED"
                      checked={reviewStatusChoice === 'DISMISSED'}
                      onChange={() => setReviewStatusChoice('DISMISSED')}
                    />
                    Dismiss Incident
                  </label>
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                  Review Reason / Rationale * (3–2000 characters)
                </label>
                <textarea
                  required
                  rows={4}
                  value={reviewReasonInput}
                  onChange={(e) => setReviewReasonInput(e.target.value)}
                  placeholder="Explain why this incident was reviewed or dismissed (e.g., participant informed coordinator of brief OS notification popups)..."
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: '8px',
                    background: '#0f172a',
                    border: '1px solid #334155',
                    color: '#fff',
                    fontSize: '13px',
                    resize: 'vertical',
                  }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button
                  type="button"
                  onClick={() => setReviewModalTeam(null)}
                  style={{
                    padding: '8px 16px',
                    borderRadius: '6px',
                    border: '1px solid #475569',
                    background: '#0f172a',
                    color: '#94a3b8',
                    cursor: 'pointer',
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingReview || reviewReasonInput.trim().length < 3}
                  style={{
                    padding: '8px 18px',
                    borderRadius: '6px',
                    border: 'none',
                    background: '#6366f1',
                    color: '#fff',
                    fontWeight: 'bold',
                    cursor: submittingReview || reviewReasonInput.trim().length < 3 ? 'not-allowed' : 'pointer',
                  }}
                >
                  {submittingReview ? 'Submitting...' : 'Record Determination'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Activity Incident Timeline Modal */}
      {timelineModalTeam && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '20px' }}>
          <div style={{ background: '#1e293b', border: '1px solid #38bdf8', borderRadius: '12px', padding: '24px', maxWidth: '640px', width: '100%', maxHeight: '80vh', display: 'flex', flexDirection: 'column' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '18px', color: '#f8fafc' }}>
                  Activity Event Timeline
                </h3>
                <div style={{ fontSize: '12px', color: '#38bdf8', marginTop: '2px' }}>
                  Team: {timelineModalTeam.name} ({timelineModalTeam.code})
                </div>
              </div>
              <button
                onClick={() => setTimelineModalTeam(null)}
                style={{
                  padding: '4px 10px',
                  borderRadius: '4px',
                  border: '1px solid #475569',
                  background: '#0f172a',
                  color: '#94a3b8',
                  cursor: 'pointer',
                }}
              >
                ✕ Close
              </button>
            </div>

            <div style={{ overflowY: 'auto', flex: 1, paddingRight: '8px' }}>
              {timelineModalTeam.events.length === 0 ? (
                <div style={{ padding: '24px', textAlign: 'center', color: '#94a3b8', fontSize: '13px' }}>
                  No activity events recorded for this team.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {timelineModalTeam.events.map((ev: any) => (
                    <div
                      key={ev.id}
                      style={{
                        padding: '10px 14px',
                        background: '#0f172a',
                        borderRadius: '6px',
                        border: '1px solid #334155',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                      }}
                    >
                      <div>
                        <span
                          style={{
                            fontSize: '11px',
                            fontWeight: 'bold',
                            padding: '2px 6px',
                            borderRadius: '4px',
                            background:
                              ev.eventType === 'VISIBILITY_HIDDEN'
                                ? '#78350f'
                                : ev.eventType === 'WINDOW_BLUR'
                                ? '#831843'
                                : '#1e3a8a',
                            color: '#fff',
                            marginRight: '8px',
                          }}
                        >
                          {ev.eventType}
                        </span>
                        {ev.durationMs ? (
                          <span style={{ fontSize: '12px', color: '#cbd5e1' }}>
                            Duration: {(ev.durationMs / 1000).toFixed(2)}s
                          </span>
                        ) : null}
                      </div>
                      <div style={{ fontSize: '11px', color: '#64748b' }}>
                        {new Date(ev.createdAtUtc).toLocaleTimeString()}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Confirm Publish Announcement Modal */}
      {confirmPublishAnnouncement && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '20px' }}>
          <div style={{ background: '#1e293b', border: '1px solid #16a34a', borderRadius: '12px', padding: '28px', maxWidth: '520px', width: '100%' }}>
            <h3 style={{ margin: '0 0 8px 0', fontSize: '18px', color: '#f8fafc' }}>
              Confirm Official Publication
            </h3>
            <p style={{ fontSize: '13px', color: '#cbd5e1', margin: '0 0 16px 0', lineHeight: '1.5' }}>
              You are about to publish <strong>"{confirmPublishAnnouncement.title}"</strong> to{' '}
              {confirmPublishAnnouncement.roomId ? (
                confirmPublishAnnouncement.roundId ? (
                  <span>Round {confirmPublishAnnouncement.round?.roundNumber || '?'}: {confirmPublishAnnouncement.round?.title || 'Round'}</span>
                ) : (
                  <span>Entire Room ({roomName})</span>
                )
              ) : (
                <span>Global Platform</span>
              )}.
              <br /><br />
              Published communications cannot be deleted and will be cryptographically recorded in the platform audit trail.
            </p>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button
                type="button"
                onClick={() => setConfirmPublishAnnouncement(null)}
                style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #475569', background: '#0f172a', color: '#94a3b8', cursor: 'pointer' }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={publishingAnnouncement}
                onClick={() => handlePublishAnnouncement(confirmPublishAnnouncement.id)}
                style={{ padding: '8px 20px', borderRadius: '6px', border: 'none', background: '#16a34a', color: '#fff', fontWeight: 'bold', cursor: publishingAnnouncement ? 'not-allowed' : 'pointer' }}
              >
                {publishingAnnouncement ? 'Publishing...' : 'Confirm & Publish'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Announcement Modal */}
      {editAnnouncementModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '20px' }}>
          <div style={{ background: '#1e293b', border: '1px solid #6366f1', borderRadius: '12px', padding: '28px', maxWidth: '580px', width: '100%' }}>
            <h3 style={{ margin: '0 0 16px 0', fontSize: '18px', color: '#f8fafc' }}>
              Edit Announcement Draft
            </h3>

            <form onSubmit={handleUpdateDraft} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                  Title * (3–200 characters)
                </label>
                <input
                  type="text"
                  required
                  minLength={3}
                  maxLength={200}
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '14px' }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                  Target Scope *
                </label>
                <select
                  value={editTargetScope}
                  onChange={(e) => setEditTargetScope(e.target.value as any)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '14px' }}
                >
                  <option value="ROOM">Room-Wide ({roomName})</option>
                  <option value="ROUND">Round-Scoped</option>
                </select>
              </div>

              {editTargetScope === 'ROUND' && (
                <div>
                  <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                    Select Target Round *
                  </label>
                  <select
                    value={editRoundId}
                    onChange={(e) => setEditRoundId(e.target.value)}
                    required
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '14px' }}
                  >
                    <option value="">Choose a round...</option>
                    {rounds.map((r) => (
                      <option key={r.id} value={r.id}>Round {r.roundNumber}: {r.title}</option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                  Body * (10–10,000 characters)
                </label>
                <textarea
                  required
                  rows={4}
                  minLength={10}
                  maxLength={10000}
                  value={editBody}
                  onChange={(e) => setEditBody(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '14px', fontFamily: 'inherit' }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                  Scheduled Release (Optional)
                </label>
                <input
                  type="datetime-local"
                  value={editScheduledFor}
                  onChange={(e) => setEditScheduledFor(e.target.value)}
                  style={{ padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '13px' }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '8px' }}>
                <button
                  type="button"
                  onClick={() => setEditAnnouncementModal(null)}
                  style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #475569', background: '#0f172a', color: '#94a3b8', cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={updatingAnnouncement || editTitle.trim().length < 3 || editBody.trim().length < 10}
                  style={{ padding: '8px 18px', borderRadius: '6px', border: 'none', background: '#6366f1', color: '#fff', fontWeight: 'bold', cursor: updatingAnnouncement ? 'not-allowed' : 'pointer' }}
                >
                  {updatingAnnouncement ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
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

      {/* Reschedule Case Modal */}
      {rescheduleModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '20px' }}>
          <div style={{ background: '#1e293b', border: '1px solid #d97706', borderRadius: '12px', padding: '28px', maxWidth: '480px', width: '100%' }}>
            <h3 style={{ margin: '0 0 8px 0', fontSize: '18px', color: '#f8fafc' }}>
              Reschedule Case Release: {rescheduleModal.title}
            </h3>
            <p style={{ fontSize: '13px', color: '#94a3b8', margin: '0 0 20px 0' }}>
              Updating release time will automatically adjust the background delivery schedule and audit log.
            </p>

            <form onSubmit={handleRescheduleCase} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                  New Scheduled Release Time (Local Time) *
                </label>
                <input
                  type="datetime-local"
                  required
                  value={rescheduleNewUtc}
                  onChange={(e) => setRescheduleNewUtc(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '14px' }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button
                  type="button"
                  onClick={() => setRescheduleModal(null)}
                  style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #475569', background: '#0f172a', color: '#94a3b8', cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={reschedulingCase || !rescheduleNewUtc}
                  style={{ padding: '8px 16px', borderRadius: '6px', border: 'none', background: '#d97706', color: '#fff', fontWeight: 'bold', cursor: reschedulingCase || !rescheduleNewUtc ? 'not-allowed' : 'pointer' }}
                >
                  {reschedulingCase ? 'Updating Schedule...' : 'Confirm Reschedule'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Replace Case Modal */}
      {replaceModalCase && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '20px' }}>
          <div style={{ background: '#1e293b', border: '1px solid #6366f1', borderRadius: '12px', padding: '28px', maxWidth: '520px', width: '100%' }}>
            <h3 style={{ margin: '0 0 8px 0', fontSize: '18px', color: '#f8fafc' }}>
              Replace Case Document: {replaceModalCase.title}
            </h3>
            <p style={{ fontSize: '13px', color: '#94a3b8', margin: '0 0 20px 0' }}>
              Replacing revokes the current document and registers the replacement file with its own cryptographic fingerprint without silently overwriting history.
            </p>

            <form onSubmit={handleReplaceCase} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                  Updated Document Title *
                </label>
                <input
                  type="text"
                  required
                  value={replaceTitle}
                  onChange={(e) => setReplaceTitle(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '14px' }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                  Replacement File *
                </label>
                <input
                  type="file"
                  required
                  onChange={(e) => e.target.files && setReplaceFile(e.target.files[0])}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#cbd5e1', fontSize: '13px' }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                  Scheduled Release (Local Time) *
                </label>
                <input
                  type="datetime-local"
                  required
                  value={replaceReleaseUtc}
                  onChange={(e) => setReplaceReleaseUtc(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '14px' }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                  Replacement Reason (Audit Log)
                </label>
                <input
                  type="text"
                  placeholder="e.g. Corrected typo in dataset appendix"
                  value={replaceReason}
                  onChange={(e) => setReplaceReason(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '13px' }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '6px' }}>
                <button
                  type="button"
                  onClick={() => setReplaceModalCase(null)}
                  style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #475569', background: '#0f172a', color: '#94a3b8', cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={replacingCase || !replaceFile || !replaceTitle.trim() || !replaceReleaseUtc}
                  style={{ padding: '8px 18px', borderRadius: '6px', border: 'none', background: '#6366f1', color: '#fff', fontWeight: 'bold', cursor: replacingCase || !replaceFile ? 'not-allowed' : 'pointer' }}
                >
                  {replacingCase ? 'Replacing...' : 'Commit Replacement'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Revoke Case Modal */}
      {revokeModalCase && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '20px' }}>
          <div style={{ background: '#1e293b', border: '1px solid #dc2626', borderRadius: '12px', padding: '28px', maxWidth: '480px', width: '100%' }}>
            <h3 style={{ margin: '0 0 8px 0', fontSize: '18px', color: '#f8fafc' }}>
              Revoke Document: {revokeModalCase.title}
            </h3>
            <p style={{ fontSize: '13px', color: '#94a3b8', margin: '0 0 20px 0' }}>
              Revoked case documents are immediately blocked from participant downloads and flagged in the audit trail.
            </p>

            <form onSubmit={handleRevokeCase} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                  Revocation Reason *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Deprecated problem statement"
                  value={revokeReason}
                  onChange={(e) => setRevokeReason(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '14px' }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button
                  type="button"
                  onClick={() => setRevokeModalCase(null)}
                  style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #475569', background: '#0f172a', color: '#94a3b8', cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={revokingCase || !revokeReason.trim()}
                  style={{ padding: '8px 16px', borderRadius: '6px', border: 'none', background: '#dc2626', color: '#fff', fontWeight: 'bold', cursor: revokingCase || !revokeReason.trim() ? 'not-allowed' : 'pointer' }}
                >
                  {revokingCase ? 'Revoking...' : 'Confirm Revocation'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Create Round Modal */}
      {showCreateRoundModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '20px' }}>
          <div style={{ background: '#1e293b', border: '1px solid #6366f1', borderRadius: '12px', padding: '28px', maxWidth: '520px', width: '100%' }}>
            <h3 style={{ margin: '0 0 8px 0', fontSize: '18px', color: '#f8fafc' }}>
              Create New Competition Round
            </h3>
            <p style={{ fontSize: '13px', color: '#94a3b8', margin: '0 0 20px 0' }}>
              Add a new round to room {roomName}. Rounds are created in DRAFT status.
            </p>

            <form onSubmit={handleCreateRound} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: '12px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                    Round Number *
                  </label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={newRoundNumber}
                    onChange={(e) => setNewRoundNumber(Number(e.target.value))}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '14px' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                    Round Title *
                  </label>
                  <input
                    type="text"
                    required
                    value={newRoundTitle}
                    onChange={(e) => setNewRoundTitle(e.target.value)}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '14px' }}
                  />
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                  Description
                </label>
                <textarea
                  rows={2}
                  value={newRoundDescription}
                  onChange={(e) => setNewRoundDescription(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '13px' }}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                    Scheduled Release *
                  </label>
                  <input
                    type="datetime-local"
                    required
                    value={newRoundRelease}
                    onChange={(e) => setNewRoundRelease(e.target.value)}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '13px' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '12px', color: '#cbd5e1', marginBottom: '6px', fontWeight: 'bold' }}>
                    Submission Deadline *
                  </label>
                  <input
                    type="datetime-local"
                    required
                    value={newRoundDeadline}
                    onChange={(e) => setNewRoundDeadline(e.target.value)}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', background: '#0f172a', border: '1px solid #334155', color: '#fff', fontSize: '13px' }}
                  />
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '8px' }}>
                <button
                  type="button"
                  onClick={() => setShowCreateRoundModal(false)}
                  style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #475569', background: '#0f172a', color: '#94a3b8', cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingRound || !newRoundTitle.trim() || !newRoundRelease || !newRoundDeadline}
                  style={{ padding: '8px 18px', borderRadius: '6px', border: 'none', background: '#6366f1', color: '#fff', fontWeight: 'bold', cursor: creatingRound ? 'not-allowed' : 'pointer' }}
                >
                  {creatingRound ? 'Creating...' : 'Create Round'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
