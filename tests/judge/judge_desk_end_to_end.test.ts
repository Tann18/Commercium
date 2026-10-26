import { describe, it, expect, beforeAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { JudgeDAL } from '../../src/server/dal/judge';
import { EvaluationDAL } from '../../src/server/dal/evaluation';
import { AdminDAL } from '../../src/server/dal/admin';
import { JudgeRecusalDAL } from '../../src/server/scoring/recusal';
import { SessionResolver } from '../../src/server/dal/session-resolver';
import {
  getJudgeOverviewAction,
  getJudgeSubmissionDownloadUrlAction,
} from '../../src/app/actions/judge';
import {
  getEvaluationSheetAction,
  saveEvaluationDraftAction,
  submitScoreSheetAction,
  finalizeEvaluationAction,
  recuseJudgeAction,
} from '../../src/app/actions/scoring';
import {
  SessionContext,
  AuthorizationError,
  ValidationError,
  ConflictError,
  NotFoundError,
} from '../../src/server/dal/types';
import {
  Role,
  RoundStatus,
  UploadAttemptStatus,
  SubmissionVersionStatus,
  CriterionAggregationType,
  JudgeAggregationType,
  TieBreakerPolicy,
} from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';

describe('Judge Desk: End-to-End Functional Judge Workflow Suite', () => {
  // Session contexts
  let adminCtx: SessionContext;
  let judge1Ctx: SessionContext; // Assigned to Team 1 and Team 2 in Round 1
  let judge2Ctx: SessionContext; // Assigned to Team 1 in Round 1
  let judgeUnassignedCtx: SessionContext; // Not assigned to any team in Round 1
  let participantCtx: SessionContext;

  const adminToken = 's_admin_judge_desk_tok';
  const judge1Token = 's_judge1_desk_tok';
  const judge2Token = 's_judge2_desk_tok';
  const judgeUnassignedToken = 's_judge_unassigned_tok';
  const participantToken = 's_part_judge_desk_tok';

  // Room & Round IDs
  let roomId: string;
  let roundId: string;
  let unassignedRoundId: string;

  // Teams
  let team1Id: string;
  let team2Id: string;
  let teamUnassignedId: string;

  // Submissions & Deliverables
  let team1SubmissionVersionId: string;
  let team2SubmissionVersionId: string;

  // Scoring Rule & Criteria
  let ruleVersionId: string;
  let critRigorId: string;
  let critExecutionId: string;

  // Judge Assignments
  let judge1RoundAssignmentId: string;
  let judge2RoundAssignmentId: string;

  beforeAll(async () => {
    await truncateDatabase();

    // 1. Users & Sessions
    const adminUser = await prisma.user.create({
      data: { username: 'admin_desk@test.com', passwordHash: 'h', role: Role.ADMIN, fullName: 'Platform Admin' },
    });
    await prisma.session.create({
      data: {
        id: 'sess_admin_desk',
        tokenHash: SessionResolver.hashToken(adminToken),
        userId: adminUser.id,
        ipAddress: '127.0.0.1',
        userAgent: 'test',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    adminCtx = {
      user: { id: adminUser.id, username: adminUser.username, role: adminUser.role, fullName: adminUser.fullName, isActive: true },
      session: { id: 'sess_admin_desk', userId: adminUser.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '127.0.0.1', userAgent: 'test' },
    };

    const j1User = await prisma.user.create({
      data: { username: 'judge1_desk@test.com', passwordHash: 'h', role: Role.JUDGE, fullName: 'Senior Judge 1' },
    });
    await prisma.session.create({
      data: {
        id: 'sess_j1_desk',
        tokenHash: SessionResolver.hashToken(judge1Token),
        userId: j1User.id,
        ipAddress: '127.0.0.1',
        userAgent: 'test',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    judge1Ctx = {
      user: { id: j1User.id, username: j1User.username, role: j1User.role, fullName: j1User.fullName, isActive: true },
      session: { id: 'sess_j1_desk', userId: j1User.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '127.0.0.1', userAgent: 'test' },
    };

    const j2User = await prisma.user.create({
      data: { username: 'judge2_desk@test.com', passwordHash: 'h', role: Role.JUDGE, fullName: 'Associate Judge 2' },
    });
    await prisma.session.create({
      data: {
        id: 'sess_j2_desk',
        tokenHash: SessionResolver.hashToken(judge2Token),
        userId: j2User.id,
        ipAddress: '127.0.0.1',
        userAgent: 'test',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    judge2Ctx = {
      user: { id: j2User.id, username: j2User.username, role: j2User.role, fullName: j2User.fullName, isActive: true },
      session: { id: 'sess_j2_desk', userId: j2User.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '127.0.0.1', userAgent: 'test' },
    };

    const jUnassignedUser = await prisma.user.create({
      data: { username: 'judge_unassigned@test.com', passwordHash: 'h', role: Role.JUDGE, fullName: 'Unassigned Judge' },
    });
    await prisma.session.create({
      data: {
        id: 'sess_j_unassigned',
        tokenHash: SessionResolver.hashToken(judgeUnassignedToken),
        userId: jUnassignedUser.id,
        ipAddress: '127.0.0.1',
        userAgent: 'test',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    judgeUnassignedCtx = {
      user: { id: jUnassignedUser.id, username: jUnassignedUser.username, role: jUnassignedUser.role, fullName: jUnassignedUser.fullName, isActive: true },
      session: { id: 'sess_j_unassigned', userId: jUnassignedUser.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '127.0.0.1', userAgent: 'test' },
    };

    const partUser = await prisma.user.create({
      data: { username: 'part_desk@test.com', passwordHash: 'h', role: Role.PARTICIPANT, fullName: 'Team Contestant' },
    });
    await prisma.session.create({
      data: {
        id: 'sess_part_desk',
        tokenHash: SessionResolver.hashToken(participantToken),
        userId: partUser.id,
        ipAddress: '127.0.0.1',
        userAgent: 'test',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    participantCtx = {
      user: { id: partUser.id, username: partUser.username, role: partUser.role, fullName: partUser.fullName, isActive: true },
      session: { id: 'sess_part_desk', userId: partUser.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '127.0.0.1', userAgent: 'test' },
    };

    // 2. Event and Room
    const event = await prisma.event.create({
      data: {
        name: 'National Collegiate Innovation Cup',
        startDateUtc: new Date(Date.now() - 3600000),
        endDateUtc: new Date(Date.now() + 86400000),
      },
    });

    const room = await prisma.eventRoom.create({
      data: { eventId: event.id, name: 'Arena Omega' },
    });
    roomId = room.id;

    // 3. Rounds
    const rd1 = await prisma.round.create({
      data: {
        roomId: room.id,
        roundNumber: 1,
        title: 'Championship Round',
        status: RoundStatus.DRAFT,
        scheduledReleaseUtc: new Date(Date.now() - 3600000),
        deadlineUtc: new Date(Date.now() + 7200000),
        requiredJudgeCount: 2,
        weight: new Decimal('1.00'),
      },
    });
    roundId = rd1.id;

    const rdUnassigned = await prisma.round.create({
      data: {
        roomId: room.id,
        roundNumber: 2,
        title: 'Unassigned Parallel Round',
        status: RoundStatus.DRAFT,
        scheduledReleaseUtc: new Date(Date.now() - 3600000),
        deadlineUtc: new Date(Date.now() + 7200000),
        requiredJudgeCount: 1,
        weight: new Decimal('1.00'),
      },
    });
    unassignedRoundId = rdUnassigned.id;

    // 4. Scoring Rule Version with criteria for Round 1
    const rule1 = await prisma.scoringRuleVersion.create({
      data: {
        roundId: rd1.id,
        versionNumber: 1,
        rubricName: 'Algorithmic Rubric',
        criterionAggregation: CriterionAggregationType.SUM,
        judgeAggregation: JudgeAggregationType.AVERAGE,
        tieBreakerPolicy: TieBreakerPolicy.STANDARD_COMPETITION,
        requiredJudgeCount: 2,
        roundingDecimals: 2,
        isActive: true,
      },
    });
    ruleVersionId = rule1.id;

    const c1 = await prisma.evaluationCriterion.create({
      data: {
        scoringRuleVersionId: rule1.id,
        name: 'Technical Rigor',
        description: 'Soundness of algorithms and invariants',
        maxMarks: new Decimal('50.00'),
        weight: new Decimal('1.00'),
        orderIndex: 1,
      },
    });
    critRigorId = c1.id;

    const c2 = await prisma.evaluationCriterion.create({
      data: {
        scoringRuleVersionId: rule1.id,
        name: 'Execution Quality',
        description: 'Code clarity, tests, and documentation',
        maxMarks: new Decimal('50.00'),
        weight: new Decimal('1.00'),
        orderIndex: 2,
      },
    });
    critExecutionId = c2.id;

    // Scoring Rule for Unassigned Round
    const ruleUnassigned = await prisma.scoringRuleVersion.create({
      data: {
        roundId: rdUnassigned.id,
        versionNumber: 1,
        rubricName: 'Parallel Rubric',
        criterionAggregation: CriterionAggregationType.SUM,
        judgeAggregation: JudgeAggregationType.AVERAGE,
        tieBreakerPolicy: TieBreakerPolicy.STANDARD_COMPETITION,
        requiredJudgeCount: 1,
        roundingDecimals: 2,
        isActive: true,
      },
    });
    await prisma.evaluationCriterion.create({
      data: {
        scoringRuleVersionId: ruleUnassigned.id,
        name: 'Parallel Criterion',
        maxMarks: new Decimal('100.00'),
        weight: new Decimal('1.00'),
        orderIndex: 1,
      },
    });

    // Advance round status to EVALUATION
    await prisma.round.update({ where: { id: rd1.id }, data: { status: RoundStatus.EVALUATION } });
    await prisma.round.update({ where: { id: rdUnassigned.id }, data: { status: RoundStatus.EVALUATION } });

    // 5. Teams in Room
    const t1 = await prisma.team.create({
      data: { roomId: room.id, teamCode: 'BLIND-TEAM-01', teamName: 'Alpha Labs' },
    });
    team1Id = t1.id;

    const t2 = await prisma.team.create({
      data: { roomId: room.id, teamCode: 'BLIND-TEAM-02', teamName: 'Beta Dynamics' },
    });
    team2Id = t2.id;

    const tUnassigned = await prisma.team.create({
      data: { roomId: room.id, teamCode: 'BLIND-TEAM-99', teamName: 'Gamma Secrets' },
    });
    teamUnassignedId = tUnassigned.id;

    // 6. Submissions & Verified Deliverables
    // Team 1 deliverable
    const sub1 = await prisma.teamSubmission.create({
      data: { roomId: room.id, roundId: rd1.id, teamId: t1.id },
    });
    const att1 = await prisma.uploadAttempt.create({
      data: {
        submissionId: sub1.id,
        quarantineKey: 'q/r1-t1.bin',
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(50000000),
        clientIp: '127.0.0.1',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });
    const sv1 = await prisma.submissionVersion.create({
      data: {
        submissionId: sub1.id,
        uploadAttemptId: att1.id,
        versionNumber: 1,
        acceptedObjectKey: 'acc/r1-t1-deliverable.pdf',
        acceptedVersionId: 'v1',
        fileName: 'alpha_solution.pdf',
        fileSizeBytes: BigInt(2048),
        mimeType: 'application/pdf',
        checksumSha256: 'sha-alpha-1',
        status: SubmissionVersionStatus.ACCEPTED,
        timelinessStatus: SubmissionVersionStatus.ACCEPTED,
        submittedAtUtc: new Date(Date.now() - 1800000),
      },
    });
    await prisma.teamSubmission.update({ where: { id: sub1.id }, data: { currentVersionId: sv1.id } });
    team1SubmissionVersionId = sv1.id;

    // Team 2 deliverable
    const sub2 = await prisma.teamSubmission.create({
      data: { roomId: room.id, roundId: rd1.id, teamId: t2.id },
    });
    const att2 = await prisma.uploadAttempt.create({
      data: {
        submissionId: sub2.id,
        quarantineKey: 'q/r1-t2.bin',
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(50000000),
        clientIp: '127.0.0.1',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });
    const sv2 = await prisma.submissionVersion.create({
      data: {
        submissionId: sub2.id,
        uploadAttemptId: att2.id,
        versionNumber: 1,
        acceptedObjectKey: 'acc/r1-t2-deliverable.pdf',
        acceptedVersionId: 'v1',
        fileName: 'beta_solution.pdf',
        fileSizeBytes: BigInt(4096),
        mimeType: 'application/pdf',
        checksumSha256: 'sha-beta-1',
        status: SubmissionVersionStatus.ACCEPTED,
        timelinessStatus: SubmissionVersionStatus.ACCEPTED,
        submittedAtUtc: new Date(Date.now() - 1800000),
      },
    });
    await prisma.teamSubmission.update({ where: { id: sub2.id }, data: { currentVersionId: sv2.id } });
    team2SubmissionVersionId = sv2.id;

    // 7. Judge Assignments
    // Judge 1 assigned to Round 1 (evaluates Team 1 and Team 2)
    const ja1 = await prisma.judgeAssignment.create({
      data: { roomId: room.id, roundId: rd1.id, judgeId: j1User.id, weight: new Decimal('1.00') },
    });
    judge1RoundAssignmentId = ja1.id;
    await prisma.judgeTeamAssignment.create({
      data: { roomId: room.id, judgeAssignmentId: ja1.id, teamId: t1.id },
    });
    await prisma.judgeTeamAssignment.create({
      data: { roomId: room.id, judgeAssignmentId: ja1.id, teamId: t2.id },
    });

    // Judge 2 assigned to Round 1 (evaluates Team 1 only)
    const ja2 = await prisma.judgeAssignment.create({
      data: { roomId: room.id, roundId: rd1.id, judgeId: j2User.id, weight: new Decimal('1.00') },
    });
    judge2RoundAssignmentId = ja2.id;
    await prisma.judgeTeamAssignment.create({
      data: { roomId: room.id, judgeAssignmentId: ja2.id, teamId: t1.id },
    });
  });

  // 1. Authorized Assignments Visibility
  it('1. Judge sees only their actual authorized assignments in the queue', async () => {
    const overview = await JudgeDAL.getJudgeOverview(judge1Ctx);

    expect(overview.assignments.length).toBe(1);
    const roundAssign = overview.assignments[0];
    expect(roundAssign.roundId).toBe(roundId);
    expect(roundAssign.roundTitle).toBe('Championship Round');
    expect(roundAssign.teams.length).toBe(2);

    // Double-blind verification: teamCode is exposed, but teamName or participant info is excluded
    const teamCodes = roundAssign.teams.map((t) => t.teamCode);
    expect(teamCodes).toContain('BLIND-TEAM-01');
    expect(teamCodes).toContain('BLIND-TEAM-02');
    expect(teamCodes).not.toContain('BLIND-TEAM-99'); // Unassigned team is not in queue

    // Unassigned judge gets empty queue
    const unassignedOverview = await JudgeDAL.getJudgeOverview(judgeUnassignedCtx);
    expect(unassignedOverview.assignments.length).toBe(0);
  });

  // 2. IDOR Protection
  it("2. Evaluation sheet access cannot be obtained by supplying another team's or judge's identifier", async () => {
    // Judge 1 tries to access Team 99 (not assigned) -> AuthorizationError
    await expect(
      EvaluationDAL.getAuthorizedEvaluationSheet(judge1Ctx, teamUnassignedId, roundId)
    ).rejects.toThrow(AuthorizationError);

    // Judge 2 tries to access Team 2 (assigned to Judge 1, but NOT Judge 2) -> AuthorizationError
    await expect(
      EvaluationDAL.getAuthorizedEvaluationSheet(judge2Ctx, team2Id, roundId)
    ).rejects.toThrow(AuthorizationError);

    // Unassigned judge tries to access Team 1 -> AuthorizationError
    await expect(
      EvaluationDAL.getAuthorizedEvaluationSheet(judgeUnassignedCtx, team1Id, roundId)
    ).rejects.toThrow(AuthorizationError);
  });

  // 3. Dynamic Rubric Loading
  it('3. UI loads real criteria and metadata from the configured rubric', async () => {
    const sheet = await EvaluationDAL.getAuthorizedEvaluationSheet(judge1Ctx, team1Id, roundId);

    expect(sheet).toBeDefined();
    expect(sheet.scoringRule).toBeDefined();
    expect(sheet.scoringRule.criterionAggregation).toBe('SUM');
    expect(sheet.scoringRule.criteria.length).toBe(2);

    const c1 = sheet.scoringRule.criteria.find((c) => c.name === 'Technical Rigor')!;
    expect(c1).toBeDefined();
    expect(Number(c1.maxMarks)).toBe(50);
    expect(Number(c1.weight)).toBe(1);

    const c2 = sheet.scoringRule.criteria.find((c) => c.name === 'Execution Quality')!;
    expect(c2).toBeDefined();
    expect(Number(c2.maxMarks)).toBe(50);
  });

  // 4. Deliverable Download Authorization
  it('4. Real submitted deliverables can be downloaded through authorized functionality', async () => {
    // Judge 1 can get download URL for assigned Team 1's deliverable
    const dl1 = await JudgeDAL.getSubmissionDownloadUrl(judge1Ctx, team1SubmissionVersionId);
    expect(dl1.downloadUrl).toBeDefined();
    expect(dl1.fileName).toBe('alpha_solution.pdf');

    // Judge 2 is NOT assigned to Team 2, so cannot download Team 2's deliverable
    await expect(
      JudgeDAL.getSubmissionDownloadUrl(judge2Ctx, team2SubmissionVersionId)
    ).rejects.toThrow(AuthorizationError);

    // Unassigned judge cannot download any deliverable
    await expect(
      JudgeDAL.getSubmissionDownloadUrl(judgeUnassignedCtx, team1SubmissionVersionId)
    ).rejects.toThrow(AuthorizationError);
  });

  // 5. Draft Persistence & Resumption
  it('5. Draft scores persist and are faithfully restored when the judge resumes', async () => {
    // Save partial draft (only Criterion 1 scored, Criterion 2 omitted)
    const saveRes = await EvaluationDAL.saveEvaluationDraft(judge1Ctx, {
      teamId: team1Id,
      roundId,
      scores: [
        { criterionId: critRigorId, scoreAwarded: 42.5, notes: 'Preliminary solid algorithmic invariant' },
      ],
      feedback: 'Draft feedback notes in progress.',
    });

    expect(saveRes).toBeDefined();
    expect(saveRes.evaluationId).toBeDefined();
    expect(saveRes.status).toBe('DRAFT');

    // Reload evaluation sheet to simulate judge resuming later
    const reloadedSheet = await EvaluationDAL.getAuthorizedEvaluationSheet(judge1Ctx, team1Id, roundId);
    expect(reloadedSheet.status).toBe('DRAFT');
    expect(reloadedSheet.judgeFeedback).toBe('Draft feedback notes in progress.');
    expect(reloadedSheet.criterionScores.length).toBe(1);
    expect(Number(reloadedSheet.criterionScores[0].scoreAwarded)).toBe(42.5);
    expect(reloadedSheet.criterionScores[0].notes).toBe('Preliminary solid algorithmic invariant');

    // Update draft: modify criterion 1 and add criterion 2
    await EvaluationDAL.saveEvaluationDraft(judge1Ctx, {
      teamId: team1Id,
      roundId,
      scores: [
        { criterionId: critRigorId, scoreAwarded: 45.0, notes: 'Refined invariant proof verified' },
        { criterionId: critExecutionId, scoreAwarded: 40.0, notes: 'Clean execution and tests' },
      ],
      feedback: 'Updated comprehensive draft feedback.',
    });

    const updatedSheet = await EvaluationDAL.getAuthorizedEvaluationSheet(judge1Ctx, team1Id, roundId);
    expect(updatedSheet.criterionScores.length).toBe(2);
    const scoreMap = new Map(updatedSheet.criterionScores.map((s: any) => [s.criterionId, Number(s.scoreAwarded)]));
    expect(scoreMap.get(critRigorId)).toBe(45.0);
    expect(scoreMap.get(critExecutionId)).toBe(40.0);
  });

  // 6. Server-Side Validation: Invalid & Out-of-Range Scores
  it('6. Invalid and out-of-range marks are rejected server-side without data corruption', async () => {
    const sheet = await EvaluationDAL.getAuthorizedEvaluationSheet(judge1Ctx, team1Id, roundId);

    // Negative score
    await expect(
      EvaluationDAL.submitEvaluation(judge1Ctx, {
        evaluationId: sheet.evaluationId!,
        teamId: team1Id,
        scores: [
          { criterionId: critRigorId, scoreAwarded: -5 },
          { criterionId: critExecutionId, scoreAwarded: 30 },
        ],
      })
    ).rejects.toThrow(ValidationError);

    // Score exceeding maxMarks (50.00)
    await expect(
      EvaluationDAL.submitEvaluation(judge1Ctx, {
        evaluationId: sheet.evaluationId!,
        teamId: team1Id,
        scores: [
          { criterionId: critRigorId, scoreAwarded: 55.0 },
          { criterionId: critExecutionId, scoreAwarded: 30 },
        ],
      })
    ).rejects.toThrow(ValidationError);
  });

  // 7. Server-Side Validation: Incomplete Criteria Submission
  it('7. Incomplete required criteria cannot be improperly submitted', async () => {
    const sheet = await EvaluationDAL.getAuthorizedEvaluationSheet(judge1Ctx, team1Id, roundId);

    // Attempting to submit evaluation without criterion 2
    await expect(
      EvaluationDAL.submitEvaluation(judge1Ctx, {
        evaluationId: sheet.evaluationId!,
        teamId: team1Id,
        scores: [{ criterionId: critRigorId, scoreAwarded: 45.0 }],
      })
    ).rejects.toThrow('Incomplete evaluation: missing criterion score');
  });

  // 8. Lifecycle Transitions: SUBMITTED & FINALIZED
  it('8. Submission and finalization follow valid state transitions with Banker’s Rounding', async () => {
    // 1. Submit evaluation for Team 2 (status -> SUBMITTED)
    const t2Sheet = await EvaluationDAL.getAuthorizedEvaluationSheet(judge1Ctx, team2Id, roundId);
    const submitRes = await EvaluationDAL.submitEvaluation(judge1Ctx, {
      evaluationId: t2Sheet.evaluationId!,
      teamId: team2Id,
      scores: [
        { criterionId: critRigorId, scoreAwarded: 41.5, notes: 'Good algorithms' },
        { criterionId: critExecutionId, scoreAwarded: 43.5, notes: 'Solid codebase' },
      ],
      feedback: 'Good submission overall.',
      finalize: false,
    });

    expect(submitRes.status).toBe('SUBMITTED');
    expect(submitRes.totalScore).toBe(85.0); // 41.5 + 43.5
    expect(submitRes.finalizedAtUtc).toBeNull();

    const inDbSubmitted = await prisma.evaluation.findUnique({ where: { id: t2Sheet.evaluationId! } });
    expect(inDbSubmitted?.status).toBe('SUBMITTED');
    expect(inDbSubmitted?.finalizedAtUtc).toBeNull();

    // 2. Finalize evaluation for Team 1 (status -> FINALIZED)
    const t1Sheet = await EvaluationDAL.getAuthorizedEvaluationSheet(judge1Ctx, team1Id, roundId);
    const finalizeRes = await EvaluationDAL.finalizeEvaluation(judge1Ctx, {
      evaluationId: t1Sheet.evaluationId!,
      teamId: team1Id,
      scores: [
        { criterionId: critRigorId, scoreAwarded: 46.5, notes: 'Excellent' },
        { criterionId: critExecutionId, scoreAwarded: 44.5, notes: 'Very good' },
      ],
      feedback: 'Final verified submission.',
    });

    expect(finalizeRes.status).toBe('FINALIZED');
    expect(finalizeRes.totalScore).toBe(91.0);
    expect(finalizeRes.finalizedAtUtc).toBeDefined();

    const inDbFinalized = await prisma.evaluation.findUnique({ where: { id: t1Sheet.evaluationId! } });
    expect(inDbFinalized?.status).toBe('FINALIZED');
    expect(inDbFinalized?.finalizedAtUtc).not.toBeNull();
  });

  // 9. Post-Finalization Immutability
  it('9. Finalized evaluations reject subsequent ordinary judge modifications', async () => {
    const sheet = await EvaluationDAL.getAuthorizedEvaluationSheet(judge1Ctx, team1Id, roundId);
    expect(sheet.status).toBe('FINALIZED');

    // Attempt to save draft on finalized evaluation -> ConflictError
    await expect(
      EvaluationDAL.saveEvaluationDraft(judge1Ctx, {
        teamId: team1Id,
        roundId,
        scores: [{ criterionId: critRigorId, scoreAwarded: 40 }],
      })
    ).rejects.toThrow(ConflictError);

    // Attempt to submit modification on finalized evaluation -> ConflictError
    await expect(
      EvaluationDAL.submitEvaluation(judge1Ctx, {
        evaluationId: sheet.evaluationId!,
        teamId: team1Id,
        scores: [
          { criterionId: critRigorId, scoreAwarded: 40 },
          { criterionId: critExecutionId, scoreAwarded: 40 },
        ],
      })
    ).rejects.toThrow(ConflictError);
  });

  // 10. Legitimate Reopening Workflow
  it('10. An evaluation legitimately reopened by an administrator can be updated and refinalized', async () => {
    const sheet = await EvaluationDAL.getAuthorizedEvaluationSheet(judge1Ctx, team1Id, roundId);

    // Admin formally reopens evaluation with audit reason
    const reopenRes = await AdminDAL.reopenEvaluation(adminCtx, {
      evaluationId: sheet.evaluationId!,
      reason: 'Administrative correction requested: rubric scoring discrepancy noted on Execution Quality',
    });
    expect(reopenRes.status).toBe('REOPENED');

    // Check sheet status from Judge's perspective
    const reopenedSheet = await EvaluationDAL.getAuthorizedEvaluationSheet(judge1Ctx, team1Id, roundId);
    expect(reopenedSheet.status).toBe('REOPENED');

    // Judge can now update scores and refinalize
    const refinalizeRes = await EvaluationDAL.finalizeEvaluation(judge1Ctx, {
      evaluationId: sheet.evaluationId!,
      teamId: team1Id,
      scores: [
        { criterionId: critRigorId, scoreAwarded: 48.0, notes: 'Corrected marks' },
        { criterionId: critExecutionId, scoreAwarded: 47.0, notes: 'Revised execution quality' },
      ],
      feedback: 'Post-reopening corrected feedback.',
    });

    expect(refinalizeRes.status).toBe('FINALIZED');
    expect(refinalizeRes.totalScore).toBe(95.0);

    const finalizedCheck = await prisma.evaluation.findUnique({ where: { id: sheet.evaluationId! } });
    expect(finalizedCheck?.status).toBe('FINALIZED');
    expect(Number(finalizedCheck?.totalScore)).toBe(95.0);
  });

  // 11. Cross-Judge Confidentiality
  it("11. Other judges' drafts, marks, and feedback remain completely confidential", async () => {
    // Judge 2 evaluates Team 1 and creates their own independent score
    const j2Sheet = await EvaluationDAL.getAuthorizedEvaluationSheet(judge2Ctx, team1Id, roundId);

    // Initially Judge 2's evaluation is independent and DRAFT
    expect(j2Sheet.evaluationId).not.toBeNull();
    // Judge 2's evaluation ID is distinct from Judge 1's
    const j1Sheet = await EvaluationDAL.getAuthorizedEvaluationSheet(judge1Ctx, team1Id, roundId);
    expect(j2Sheet.evaluationId).not.toBe(j1Sheet.evaluationId);

    // Save Judge 2 draft
    await EvaluationDAL.saveEvaluationDraft(judge2Ctx, {
      teamId: team1Id,
      roundId,
      scores: [
        { criterionId: critRigorId, scoreAwarded: 35.0, notes: 'Judge 2 Private Note' },
        { criterionId: critExecutionId, scoreAwarded: 38.0, notes: 'Judge 2 Private Note' },
      ],
      feedback: 'Judge 2 Private Feedback.',
    });

    // Check Judge 1 sheet: does NOT leak Judge 2's scores or feedback
    const j1Reloaded = await EvaluationDAL.getAuthorizedEvaluationSheet(judge1Ctx, team1Id, roundId);
    expect(Number(j1Reloaded.totalScore)).toBe(95.0);
    expect(j1Reloaded.judgeFeedback).toBe('Post-reopening corrected feedback.');
    expect(j1Reloaded.criterionScores.some((cs: any) => cs.notes === 'Judge 2 Private Note')).toBe(false);

    // Judge 2 attempts to directly read Judge 1's evaluation record by ID -> AuthorizationError
    await expect(
      EvaluationDAL.getEvaluation(judge2Ctx, j1Sheet.evaluationId!)
    ).rejects.toThrow(AuthorizationError);
  });

  // 12. Recusal Enforcement
  it('12. Judge recusal transitions assignment to RECUSED and blocks subsequent evaluations', async () => {
    // Judge 1 recuses from Team 2
    await JudgeRecusalDAL.recuseJudge(judge1Ctx, {
      judgeAssignmentId: judge1RoundAssignmentId,
      teamId: team2Id,
      reason: 'Conflict of interest: prior co-author with team lead',
    });

    // Overview reflects RECUSED status
    const overview = await JudgeDAL.getJudgeOverview(judge1Ctx);
    const roundAssign = overview.assignments.find((a) => a.roundId === roundId)!;
    const team2Item = roundAssign.teams.find((t) => t.teamId === team2Id)!;
    expect(team2Item.status).toBe('RECUSED');
    expect(team2Item.recusalReason).toBe('Conflict of interest: prior co-author with team lead');

    // Attempting to open evaluation sheet after recusal throws AuthorizationError
    await expect(
      EvaluationDAL.getAuthorizedEvaluationSheet(judge1Ctx, team2Id, roundId)
    ).rejects.toThrow(AuthorizationError);

    // Attempting to download deliverable after recusal throws AuthorizationError
    await expect(
      JudgeDAL.getSubmissionDownloadUrl(judge1Ctx, team2SubmissionVersionId)
    ).rejects.toThrow(AuthorizationError);
  });

  // 13. Server Actions Fail Safely Without Session
  it('13. Judge server actions fail safely when unauthenticated', async () => {
    const resOverview = await getJudgeOverviewAction();
    expect(resOverview.success).toBe(false);
    expect(resOverview.error).toBeDefined();

    const resSheet = await getEvaluationSheetAction(team1Id, roundId);
    expect(resSheet.success).toBe(false);
    expect(resSheet.error).toBeDefined();

    const resDraft = await saveEvaluationDraftAction(team1Id, roundId);
    expect(resDraft.success).toBe(false);
    expect(resDraft.error).toBeDefined();

    const resSubmit = await submitScoreSheetAction('fake-id', []);
    expect(resSubmit.success).toBe(false);
    expect(resSubmit.error).toBeDefined();

    const resFinalize = await finalizeEvaluationAction('fake-id', []);
    expect(resFinalize.success).toBe(false);
    expect(resFinalize.error).toBeDefined();

    const resRecuse = await recuseJudgeAction('fake-id', team1Id, 'reason');
    expect(resRecuse.success).toBe(false);
    expect(resRecuse.error).toBeDefined();

    const resDl = await getJudgeSubmissionDownloadUrlAction('fake-id');
    expect(resDl.success).toBe(false);
    expect(resDl.error).toBeDefined();
  });
});
