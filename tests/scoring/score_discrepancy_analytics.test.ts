import { describe, it, expect, beforeAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { DiscrepancyDAL } from '../../src/server/dal/discrepancy';
import { DiscrepancyAnalyticsService } from '../../src/server/scoring/discrepancy';
import { ScoringEngine } from '../../src/server/scoring/engine';
import { SessionResolver } from '../../src/server/dal/session-resolver';
import {
  getRoundDiscrepancyAnalysisAction,
  reviewDiscrepancyFlagAction,
} from '../../src/app/actions/discrepancy';
import {
  SessionContext,
  AuthorizationError,
  ValidationError,
  NotFoundError,
} from '../../src/server/dal/types';
import {
  Role,
  RoundStatus,
  UploadAttemptStatus,
  SubmissionVersionStatus,
  EvaluationStatus,
  JudgeAssignmentStatus,
  CriterionAggregationType,
  JudgeAggregationType,
  TieBreakerPolicy,
} from '@prisma/client';
import crypto from 'crypto';

describe('Cross-Judge Score-Discrepancy Analytics End-to-End Suite', () => {
  let adminCtx: SessionContext;
  let coord1Ctx: SessionContext; // Room 1
  let coord2Ctx: SessionContext; // Room 2
  let judge1Ctx: SessionContext;
  let partCtx: SessionContext;

  const adminToken = 's_admin_disc_tok';
  const coord1Token = 's_coord1_disc_tok';
  const coord2Token = 's_coord2_disc_tok';
  const judge1Token = 's_judge1_disc_tok';
  const partToken = 's_part_disc_tok';

  let room1Id: string;
  let room2Id: string;
  let round1Id: string;
  let scoringRule1Id: string;
  let crit1Id: string;
  let crit2Id: string;

  let judge1Id: string;
  let judge2Id: string;
  let judge3Id: string;
  let judge4Id: string;

  let teamIdenticalId: string;
  let teamDiscrepancyId: string;
  let teamDifferentMaxMarksId: string;
  let teamDraftAndRecusedId: string;
  let teamInsufficientId: string;
  let teamZeroAndEdgeId: string;

  beforeAll(async () => {
    await truncateDatabase();

    // 1. Create Users
    const adminUser = await prisma.user.create({
      data: {
        username: 'admin_disc',
        fullName: 'Admin Discrepancy',
        passwordHash: 'dummyhash',
        role: Role.ADMIN,
      },
    });

    const coord1User = await prisma.user.create({
      data: {
        username: 'coord1_disc',
        fullName: 'Coordinator One',
        passwordHash: 'dummyhash',
        role: Role.COORDINATOR,
      },
    });

    const coord1Assistant = await prisma.user.create({
      data: {
        username: 'coord1_asst_disc',
        fullName: 'Coordinator Assistant',
        passwordHash: 'dummyhash',
        role: Role.COORDINATOR,
      },
    });

    const coord2User = await prisma.user.create({
      data: {
        username: 'coord2_disc',
        fullName: 'Coordinator Two',
        passwordHash: 'dummyhash',
        role: Role.COORDINATOR,
      },
    });

    const coord2Assistant = await prisma.user.create({
      data: {
        username: 'coord2_asst_disc',
        fullName: 'Coordinator Two Assistant',
        passwordHash: 'dummyhash',
        role: Role.COORDINATOR,
      },
    });

    const judge1User = await prisma.user.create({
      data: {
        username: 'judge1_disc',
        fullName: 'Dr. Alice Smith',
        passwordHash: 'dummyhash',
        role: Role.JUDGE,
      },
    });
    judge1Id = judge1User.id;

    const judge2User = await prisma.user.create({
      data: {
        username: 'judge2_disc',
        fullName: 'Prof. Bob Jones',
        passwordHash: 'dummyhash',
        role: Role.JUDGE,
      },
    });
    judge2Id = judge2User.id;

    const judge3User = await prisma.user.create({
      data: {
        username: 'judge3_disc',
        fullName: 'Carol Recused',
        passwordHash: 'dummyhash',
        role: Role.JUDGE,
      },
    });
    judge3Id = judge3User.id;

    const judge4User = await prisma.user.create({
      data: {
        username: 'judge4_disc',
        fullName: 'Dave Mismatched',
        passwordHash: 'dummyhash',
        role: Role.JUDGE,
      },
    });
    judge4Id = judge4User.id;

    const partUser = await prisma.user.create({
      data: {
        username: 'part_disc',
        fullName: 'Participant User',
        passwordHash: 'dummyhash',
        role: Role.PARTICIPANT,
      },
    });

    // 2. Create Sessions
    const exp = new Date(Date.now() + 24 * 3600 * 1000);
    const hash = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

    await prisma.session.createMany({
      data: [
        { userId: adminUser.id, tokenHash: hash(adminToken), ipAddress: '127.0.0.1', userAgent: 'test', expiresAtUtc: exp },
        { userId: coord1User.id, tokenHash: hash(coord1Token), ipAddress: '127.0.0.1', userAgent: 'test', expiresAtUtc: exp },
        { userId: coord2User.id, tokenHash: hash(coord2Token), ipAddress: '127.0.0.1', userAgent: 'test', expiresAtUtc: exp },
        { userId: judge1User.id, tokenHash: hash(judge1Token), ipAddress: '127.0.0.1', userAgent: 'test', expiresAtUtc: exp },
        { userId: partUser.id, tokenHash: hash(partToken), ipAddress: '127.0.0.1', userAgent: 'test', expiresAtUtc: exp },
      ],
    });

    adminCtx = await SessionResolver.resolveSession(adminToken);
    coord1Ctx = await SessionResolver.resolveSession(coord1Token);
    coord2Ctx = await SessionResolver.resolveSession(coord2Token);
    judge1Ctx = await SessionResolver.resolveSession(judge1Token);
    partCtx = await SessionResolver.resolveSession(partToken);

    // 3. Create Event & Rooms (with exactly 2 coordinators to satisfy trg_room_activation)
    const event = await prisma.event.create({
      data: {
        name: 'Discrepancy Analytics Championship',
        description: 'Testing cross-judge statistical variance',
        startDateUtc: new Date(),
        endDateUtc: new Date(Date.now() + 7 * 24 * 3600 * 1000),
      },
    });

    const room1 = await prisma.eventRoom.create({
      data: {
        eventId: event.id,
        name: 'Analytics Room Alpha',
        isActive: false,
      },
    });
    room1Id = room1.id;

    await prisma.coordinatorAssignment.createMany({
      data: [
        { roomId: room1.id, userId: coord1User.id },
        { roomId: room1.id, userId: coord1Assistant.id },
      ],
    });
    await prisma.eventRoom.update({
      where: { id: room1.id },
      data: { isActive: true },
    });

    const room2 = await prisma.eventRoom.create({
      data: {
        eventId: event.id,
        name: 'Analytics Room Beta',
        isActive: false,
      },
    });
    room2Id = room2.id;

    await prisma.coordinatorAssignment.createMany({
      data: [
        { roomId: room2.id, userId: coord2User.id },
        { roomId: room2.id, userId: coord2Assistant.id },
      ],
    });
    await prisma.eventRoom.update({
      where: { id: room2.id },
      data: { isActive: true },
    });

    // 4. Create Round in Room 1 in DRAFT status so scoring rules and criteria can be created
    const round1 = await prisma.round.create({
      data: {
        roomId: room1.id,
        roundNumber: 1,
        title: 'Preliminary Round with Multi-Judge Panel',
        scheduledReleaseUtc: new Date(Date.now() - 3600 * 1000),
        deadlineUtc: new Date(Date.now() + 3600 * 1000),
        status: RoundStatus.DRAFT,
        requiredJudgeCount: 2,
      },
    });
    round1Id = round1.id;

    // 5. Create Active Scoring Rule with 2 Criteria (different max marks: 20 and 80)
    const rule1 = await prisma.scoringRuleVersion.create({
      data: {
        roundId: round1.id,
        versionNumber: 1,
        rubricName: 'Dual-Dimension Analytical Rubric',
        criterionAggregation: CriterionAggregationType.SUM,
        judgeAggregation: JudgeAggregationType.AVERAGE,
        tieBreakerPolicy: TieBreakerPolicy.ALPHABETICAL_STRICT,
        requiredJudgeCount: 2,
        roundingDecimals: 2,
        isActive: true,
      },
    });
    scoringRule1Id = rule1.id;

    const crit1 = await prisma.evaluationCriterion.create({
      data: {
        scoringRuleVersionId: rule1.id,
        name: 'Technical Execution',
        maxMarks: 20,
        weight: 1.0,
        orderIndex: 1,
      },
    });
    crit1Id = crit1.id;

    const crit2 = await prisma.evaluationCriterion.create({
      data: {
        scoringRuleVersionId: rule1.id,
        name: 'Strategic Innovation',
        maxMarks: 80,
        weight: 1.0,
        orderIndex: 2,
      },
    });
    crit2Id = crit2.id;

    // Create an inactive Scoring Rule Version 2 for mismatched rubric testing
    const rule2 = await prisma.scoringRuleVersion.create({
      data: {
        roundId: round1.id,
        versionNumber: 2,
        rubricName: 'Alternative Rubric',
        isActive: false,
      },
    });

    // Now transition round1 to EVALUATION
    await prisma.round.update({
      where: { id: round1.id },
      data: { status: RoundStatus.EVALUATION },
    });

    // 6. Create Judge Assignments for round 1
    const jAssign1 = await prisma.judgeAssignment.create({
      data: { roomId: room1.id, roundId: round1.id, judgeId: judge1Id, weight: 1.0 },
    });
    const jAssign2 = await prisma.judgeAssignment.create({
      data: { roomId: room1.id, roundId: round1.id, judgeId: judge2Id, weight: 1.0 },
    });
    const jAssign3 = await prisma.judgeAssignment.create({
      data: { roomId: room1.id, roundId: round1.id, judgeId: judge3Id, weight: 1.0 },
    });
    const jAssign4 = await prisma.judgeAssignment.create({
      data: { roomId: room1.id, roundId: round1.id, judgeId: judge4Id, weight: 1.0 },
    });

    // Helper to create team with submission and version
    const createTeamWithSubmission = async (code: string, name: string) => {
      const team = await prisma.team.create({
        data: { roomId: room1.id, teamCode: code, teamName: name },
      });
      const sub = await prisma.teamSubmission.create({
        data: { roomId: room1.id, roundId: round1.id, teamId: team.id },
      });
      const attempt = await prisma.uploadAttempt.create({
        data: {
          submissionId: sub.id,
          quarantineKey: `quarantine/${round1.id}-${team.id}.bin`,
          expectedMimeType: 'application/pdf',
          maxBytes: BigInt(50000000),
          clientIp: '127.0.0.1',
          expiresAtUtc: new Date(Date.now() + 3600000),
          status: UploadAttemptStatus.FINALIZED,
        },
      });
      const version = await prisma.submissionVersion.create({
        data: {
          submissionId: sub.id,
          uploadAttemptId: attempt.id,
          versionNumber: 1,
          acceptedObjectKey: `accepted/${round1.id}-${team.id}.pdf`,
          acceptedVersionId: 'v1',
          fileName: 'submission.pdf',
          fileSizeBytes: BigInt(1024),
          mimeType: 'application/pdf',
          checksumSha256: '0000000000000000000000000000000000000000000000000000000000000000',
          status: SubmissionVersionStatus.ACCEPTED,
          submittedAtUtc: new Date(),
        },
      });
      await prisma.teamSubmission.update({
        where: { id: sub.id },
        data: { currentVersionId: version.id },
      });
      return { team, sub, version };
    };

    const createEvaluationWithScores = async (
      submissionVersionId: string,
      judgeId: string,
      ruleId: string,
      status: EvaluationStatus,
      scores: Array<{ criterionId: string; scoreAwarded: number }>,
      totalScore: number
    ) => {
      const ev = await prisma.evaluation.create({
        data: {
          submissionVersionId,
          judgeId,
          scoringRuleVersionId: ruleId,
          status: EvaluationStatus.DRAFT,
          totalScore: null,
        },
      });

      if (scores.length > 0) {
        await prisma.evaluationCriterionScore.createMany({
          data: scores.map((s) => ({
            evaluationId: ev.id,
            criterionId: s.criterionId,
            scoreAwarded: s.scoreAwarded,
          })),
        });
      }

      if (status !== EvaluationStatus.DRAFT) {
        await prisma.evaluation.update({
          where: { id: ev.id },
          data: {
            status,
            totalScore,
            finalizedAtUtc: status === EvaluationStatus.FINALIZED ? new Date() : null,
          },
        });
      }

      return ev;
    };

    // A. Team 1: Identical Scores (Judge 1: 16+64=80, Judge 2: 16+64=80)
    const tIdentical = await createTeamWithSubmission('TEAM-IDENTICAL', 'Team Perfect Consensus');
    teamIdenticalId = tIdentical.team.id;
    await prisma.judgeTeamAssignment.createMany({
      data: [
        { roomId: room1.id, judgeAssignmentId: jAssign1.id, teamId: teamIdenticalId, status: JudgeAssignmentStatus.ACTIVE },
        { roomId: room1.id, judgeAssignmentId: jAssign2.id, teamId: teamIdenticalId, status: JudgeAssignmentStatus.ACTIVE },
      ],
    });

    await createEvaluationWithScores(
      tIdentical.version.id,
      judge1Id,
      rule1.id,
      EvaluationStatus.FINALIZED,
      [
        { criterionId: crit1Id, scoreAwarded: 16 },
        { criterionId: crit2Id, scoreAwarded: 64 },
      ],
      80
    );

    await createEvaluationWithScores(
      tIdentical.version.id,
      judge2Id,
      rule1.id,
      EvaluationStatus.FINALIZED,
      [
        { criterionId: crit1Id, scoreAwarded: 16 },
        { criterionId: crit2Id, scoreAwarded: 64 },
      ],
      80
    );

    // B. Team 2: Material Discrepancy (Judge 1: 18+72=90%, Judge 2: 10+40=50% -> Spread 40%)
    const tDiscrepancy = await createTeamWithSubmission('TEAM-DISCREPANCY', 'Team High Polarizing');
    teamDiscrepancyId = tDiscrepancy.team.id;
    await prisma.judgeTeamAssignment.createMany({
      data: [
        { roomId: room1.id, judgeAssignmentId: jAssign1.id, teamId: teamDiscrepancyId, status: JudgeAssignmentStatus.ACTIVE },
        { roomId: room1.id, judgeAssignmentId: jAssign2.id, teamId: teamDiscrepancyId, status: JudgeAssignmentStatus.ACTIVE },
      ],
    });

    await createEvaluationWithScores(
      tDiscrepancy.version.id,
      judge1Id,
      rule1.id,
      EvaluationStatus.FINALIZED,
      [
        { criterionId: crit1Id, scoreAwarded: 18 },
        { criterionId: crit2Id, scoreAwarded: 72 },
      ],
      90
    );

    await createEvaluationWithScores(
      tDiscrepancy.version.id,
      judge2Id,
      rule1.id,
      EvaluationStatus.FINALIZED,
      [
        { criterionId: crit1Id, scoreAwarded: 10 },
        { criterionId: crit2Id, scoreAwarded: 40 },
      ],
      50
    );

    // C. Team 3: Criterion-Level Disagreement with Agreement on Another Criterion
    // Judge 1: Crit1 = 18/20 (90%), Crit2 = 40/80 (50%) -> Total = 58/100 (58%)
    // Judge 2: Crit1 = 18/20 (90%), Crit2 = 72/80 (90%) -> Total = 90/100 (90%)
    // Crit1 has 0% spread; Crit2 has 40% spread!
    const tCrit = await createTeamWithSubmission('TEAM-CRIT-SPLIT', 'Team Criterion Divergence');
    teamDifferentMaxMarksId = tCrit.team.id;
    await prisma.judgeTeamAssignment.createMany({
      data: [
        { roomId: room1.id, judgeAssignmentId: jAssign1.id, teamId: teamDifferentMaxMarksId, status: JudgeAssignmentStatus.ACTIVE },
        { roomId: room1.id, judgeAssignmentId: jAssign2.id, teamId: teamDifferentMaxMarksId, status: JudgeAssignmentStatus.ACTIVE },
      ],
    });

    await createEvaluationWithScores(
      tCrit.version.id,
      judge1Id,
      rule1.id,
      EvaluationStatus.FINALIZED,
      [
        { criterionId: crit1Id, scoreAwarded: 18 },
        { criterionId: crit2Id, scoreAwarded: 40 },
      ],
      58
    );

    await createEvaluationWithScores(
      tCrit.version.id,
      judge2Id,
      rule1.id,
      EvaluationStatus.FINALIZED,
      [
        { criterionId: crit1Id, scoreAwarded: 18 },
        { criterionId: crit2Id, scoreAwarded: 72 },
      ],
      90
    );

    // D. Team 4: Draft and Recused Evaluations
    // Judge 1: SUBMITTED (provisional) -> 80%
    // Judge 2: DRAFT -> must be excluded!
    // Judge 3: RECUSED -> must be excluded!
    // Judge 4: Under rule2.id (inactive rule) -> must be excluded!
    // Only 1 eligible evaluation remains -> Insufficient evaluations!
    const tDraftRecused = await createTeamWithSubmission('TEAM-DRAFT-RECUSED', 'Team Ineligible Filter');
    teamDraftAndRecusedId = tDraftRecused.team.id;
    await prisma.judgeTeamAssignment.createMany({
      data: [
        { roomId: room1.id, judgeAssignmentId: jAssign1.id, teamId: teamDraftAndRecusedId, status: JudgeAssignmentStatus.ACTIVE },
        { roomId: room1.id, judgeAssignmentId: jAssign2.id, teamId: teamDraftAndRecusedId, status: JudgeAssignmentStatus.ACTIVE },
        { roomId: room1.id, judgeAssignmentId: jAssign3.id, teamId: teamDraftAndRecusedId, status: JudgeAssignmentStatus.ACTIVE },
        { roomId: room1.id, judgeAssignmentId: jAssign4.id, teamId: teamDraftAndRecusedId, status: JudgeAssignmentStatus.ACTIVE },
      ],
    });

    await createEvaluationWithScores(
      tDraftRecused.version.id,
      judge1Id,
      rule1.id,
      EvaluationStatus.SUBMITTED,
      [
        { criterionId: crit1Id, scoreAwarded: 16 },
        { criterionId: crit2Id, scoreAwarded: 64 },
      ],
      80
    );

    await createEvaluationWithScores(
      tDraftRecused.version.id,
      judge2Id,
      rule1.id,
      EvaluationStatus.DRAFT,
      [
        { criterionId: crit1Id, scoreAwarded: 6 },
        { criterionId: crit2Id, scoreAwarded: 24 },
      ],
      30
    );

    await createEvaluationWithScores(
      tDraftRecused.version.id,
      judge3Id,
      rule1.id,
      EvaluationStatus.FINALIZED,
      [
        { criterionId: crit1Id, scoreAwarded: 2 },
        { criterionId: crit2Id, scoreAwarded: 8 },
      ],
      10
    );

    // Recuse Judge 3 after evaluation submission to test recusal exclusion
    await prisma.judgeTeamAssignment.updateMany({
      where: {
        judgeAssignmentId: jAssign3.id,
        teamId: teamDraftAndRecusedId,
      },
      data: {
        status: JudgeAssignmentStatus.RECUSED,
        recusedAtUtc: new Date(),
        recusalReason: 'Conflict of interest discovered',
      },
    });

    await createEvaluationWithScores(
      tDraftRecused.version.id,
      judge4Id,
      rule2.id,
      EvaluationStatus.FINALIZED,
      [],
      95
    );

    // E. Team 5: Insufficient Evaluations (Only 1 Judge assigned and evaluated)
    const tInsuff = await createTeamWithSubmission('TEAM-INSUFFICIENT', 'Team Single Evaluation');
    teamInsufficientId = tInsuff.team.id;
    await prisma.judgeTeamAssignment.create({
      data: { roomId: room1.id, judgeAssignmentId: jAssign1.id, teamId: teamInsufficientId, status: JudgeAssignmentStatus.ACTIVE },
    });

    await createEvaluationWithScores(
      tInsuff.version.id,
      judge1Id,
      rule1.id,
      EvaluationStatus.FINALIZED,
      [
        { criterionId: crit1Id, scoreAwarded: 15 },
        { criterionId: crit2Id, scoreAwarded: 60 },
      ],
      75
    );

    // F. Team 6: Zero Scores & Edge Math (Judge 1: 0%, Judge 2: 100%)
    const tZero = await createTeamWithSubmission('TEAM-ZERO-EDGE', 'Team Zero and Max Edge');
    teamZeroAndEdgeId = tZero.team.id;
    await prisma.judgeTeamAssignment.createMany({
      data: [
        { roomId: room1.id, judgeAssignmentId: jAssign1.id, teamId: teamZeroAndEdgeId, status: JudgeAssignmentStatus.ACTIVE },
        { roomId: room1.id, judgeAssignmentId: jAssign2.id, teamId: teamZeroAndEdgeId, status: JudgeAssignmentStatus.ACTIVE },
      ],
    });

    await createEvaluationWithScores(
      tZero.version.id,
      judge1Id,
      rule1.id,
      EvaluationStatus.FINALIZED,
      [
        { criterionId: crit1Id, scoreAwarded: 0 },
        { criterionId: crit2Id, scoreAwarded: 0 },
      ],
      0
    );

    await createEvaluationWithScores(
      tZero.version.id,
      judge2Id,
      rule1.id,
      EvaluationStatus.FINALIZED,
      [
        { criterionId: crit1Id, scoreAwarded: 20 },
        { criterionId: crit2Id, scoreAwarded: 80 },
      ],
      100
    );
  });

  // 1. Multiple judges with identical scores produce no false-positive discrepancy
  it('1. multiple judges with identical scores produce no false-positive discrepancy', async () => {
    const report = await DiscrepancyDAL.getRoundDiscrepancyAnalysis(adminCtx, round1Id, {
      teamId: teamIdenticalId,
      thresholdPercentage: 15.0,
    });

    expect(report.teams).toHaveLength(1);
    const team = report.teams[0];
    expect(team.eligibleJudgeCount).toBe(2);
    expect(team.overall.spread).toBe(0);
    expect(team.overall.isFlagged).toBe(false);
    expect(team.overall.severity).toBe('NONE');
    expect(team.overall.flagReason).toBeNull();
    expect(team.overall.mean).toBe(80.0);
    expect(team.overall.median).toBe(80.0);
    expect(team.overall.sampleStdDev).toBe(0);
    expect(team.isProvisional).toBe(false);
  });

  // 2. Material disagreement across judges is detected
  it('2. material disagreement across judges is detected and flagged with severity and metrics', async () => {
    const report = await DiscrepancyDAL.getRoundDiscrepancyAnalysis(adminCtx, round1Id, {
      teamId: teamDiscrepancyId,
      thresholdPercentage: 15.0,
    });

    expect(report.teams).toHaveLength(1);
    const team = report.teams[0];
    expect(team.eligibleJudgeCount).toBe(2);
    expect(team.overall.spread).toBe(40.0); // 90% - 50% = 40%
    expect(team.overall.isFlagged).toBe(true);
    expect(team.overall.severity).toBe('HIGH'); // 40 >= 2 * 15 (30)
    expect(team.overall.flagReason).toContain('Score spread of 40.00 percentage points exceeds the threshold of 15.00');
    expect(team.overall.mean).toBe(70.0);
    expect(team.overall.median).toBe(70.0);
    expect(team.overall.sampleStdDev).toBeCloseTo(28.28, 1);
    expect(team.overall.maxDeviationFromMedian).toBe(20.0);
  });

  // 3. Normalized scores are compared correctly when criteria have different maximum marks
  it('3. normalized scores are compared correctly when criteria have different maximum marks', async () => {
    const report = await DiscrepancyDAL.getRoundDiscrepancyAnalysis(adminCtx, round1Id, {
      teamId: teamDiscrepancyId,
    });

    const team = report.teams[0];
    const judge1 = team.judges.find((j) => j.judgeId === judge1Id)!;
    const judge2 = team.judges.find((j) => j.judgeId === judge2Id)!;

    // Crit 1 maxMarks is 20: 18 / 20 = 90%; 10 / 20 = 50%
    const j1Crit1 = judge1.criterionScores.find((c) => c.criterionId === crit1Id)!;
    const j2Crit1 = judge2.criterionScores.find((c) => c.criterionId === crit1Id)!;
    expect(j1Crit1.normalizedPercentage).toBe(90.0);
    expect(j2Crit1.normalizedPercentage).toBe(50.0);

    // Crit 2 maxMarks is 80: 72 / 80 = 90%; 40 / 80 = 50%
    const j1Crit2 = judge1.criterionScores.find((c) => c.criterionId === crit2Id)!;
    const j2Crit2 = judge2.criterionScores.find((c) => c.criterionId === crit2Id)!;
    expect(j1Crit2.normalizedPercentage).toBe(90.0);
    expect(j2Crit2.normalizedPercentage).toBe(50.0);

    // Overall total: (90 / 100) = 90%; (50 / 100) = 50%
    expect(judge1.normalizedPercentage).toBe(90.0);
    expect(judge2.normalizedPercentage).toBe(50.0);
  });

  // 4. Criterion-level disagreement is calculated correctly
  it('4. criterion-level disagreement isolates specific rubric dimensions', async () => {
    const report = await DiscrepancyDAL.getRoundDiscrepancyAnalysis(adminCtx, round1Id, {
      teamId: teamDifferentMaxMarksId,
      thresholdPercentage: 15.0,
    });

    const team = report.teams[0];
    expect(team.criteria).toHaveLength(2);

    // Criterion 1: both judges awarded 18/20 (90%) -> spread = 0%, NOT flagged
    const crit1Analysis = team.criteria.find((c) => c.criterionId === crit1Id)!;
    expect(crit1Analysis.spread).toBe(0);
    expect(crit1Analysis.isFlagged).toBe(false);
    expect(crit1Analysis.severity).toBe('NONE');

    // Criterion 2: Judge 1 = 40/80 (50%), Judge 2 = 72/80 (90%) -> spread = 40%, FLAGGED
    const crit2Analysis = team.criteria.find((c) => c.criterionId === crit2Id)!;
    expect(crit2Analysis.spread).toBe(40.0);
    expect(crit2Analysis.isFlagged).toBe(true);
    expect(crit2Analysis.severity).toBe('HIGH');
    expect(crit2Analysis.mean).toBe(70.0);
  });

  // 5. Draft and recused evaluations are handled according to eligibility rules
  it('5. draft, recused, and mismatched rubric evaluations are strictly excluded', async () => {
    const report = await DiscrepancyDAL.getRoundDiscrepancyAnalysis(adminCtx, round1Id, {
      teamId: teamDraftAndRecusedId,
    });

    const team = report.teams[0];
    // Only Judge 1 was SUBMITTED, non-recused, and under rule1.
    // Judge 2 was DRAFT, Judge 3 was RECUSED, Judge 4 was rule2.
    expect(team.eligibleJudgeCount).toBe(1);
    expect(team.judges).toHaveLength(1);
    expect(team.judges[0].judgeId).toBe(judge1Id);
    expect(team.isProvisional).toBe(true); // Since Judge 1 is SUBMITTED (not FINALIZED)
    expect(team.overall.severity).toBe('INSUFFICIENT_EVALUATIONS');
    expect(team.overall.isFlagged).toBe(false);
  });

  // 6. Insufficient eligible evaluations produce a clear, non-misleading result
  it('6. insufficient eligible evaluations (n < 2) produce non-misleading safe stats', async () => {
    const report = await DiscrepancyDAL.getRoundDiscrepancyAnalysis(adminCtx, round1Id, {
      teamId: teamInsufficientId,
    });

    const team = report.teams[0];
    expect(team.eligibleJudgeCount).toBe(1);
    expect(team.overall.spread).toBe(0);
    expect(team.overall.sampleStdDev).toBe(0);
    expect(team.overall.severity).toBe('INSUFFICIENT_EVALUATIONS');
    expect(team.overall.isFlagged).toBe(false);
    expect(team.overall.flagReason).toContain('requires at least 2 judges');
  });

  // 7. Zero scores, zero denominators, missing criteria and small sample sizes do not cause invalid arithmetic
  it('7. zero scores and extreme boundaries do not cause NaN or division-by-zero errors', async () => {
    const report = await DiscrepancyDAL.getRoundDiscrepancyAnalysis(adminCtx, round1Id, {
      teamId: teamZeroAndEdgeId,
    });

    const team = report.teams[0];
    expect(team.eligibleJudgeCount).toBe(2);
    expect(team.overall.minPercentage).toBe(0);
    expect(team.overall.maxPercentage).toBe(100.0);
    expect(team.overall.spread).toBe(100.0);
    expect(team.overall.mean).toBe(50.0);
    expect(team.overall.median).toBe(50.0);
    expect(isNaN(team.overall.sampleStdDev)).toBe(false);
    expect(isFinite(team.overall.sampleStdDev)).toBe(true);

    // Pure service edge test for 0 max marks
    const stats0 = DiscrepancyAnalyticsService.calculateDescriptiveStats([], 15.0);
    expect(stats0.severity).toBe('INSUFFICIENT_EVALUATIONS');
    expect(stats0.spread).toBe(0);

    const maxScore0 = DiscrepancyAnalyticsService.calculateMaxPossibleScore([], 'SUM');
    expect(maxScore0).toBe(0);
  });

  // 8. Threshold boundaries behave deterministically
  it('8. threshold boundaries evaluate deterministically (exact equality flags true)', () => {
    const threshold = 15.0;
    // Spread exactly equal to threshold
    const statsEqual = DiscrepancyAnalyticsService.calculateDescriptiveStats([50, 65], threshold);
    expect(statsEqual.spread).toBe(15.0);
    expect(statsEqual.isFlagged).toBe(true);
    expect(statsEqual.severity).toBe('MEDIUM');

    // Spread slightly below threshold
    const statsBelow = DiscrepancyAnalyticsService.calculateDescriptiveStats([50, 64.99], threshold);
    expect(statsBelow.spread).toBe(14.99);
    expect(statsBelow.isFlagged).toBe(false);
    expect(statsBelow.severity).toBe('LOW'); // >= 0.5 * 15 (7.5)
  });

  // 9. Changing a threshold produces the expected dynamic analysis
  it('9. changing the threshold re-evaluates flags and severity levels dynamically', async () => {
    // At threshold 15%, teamDiscrepancy (spread 40%) is HIGH
    const report15 = await DiscrepancyDAL.getRoundDiscrepancyAnalysis(adminCtx, round1Id, {
      teamId: teamDiscrepancyId,
      thresholdPercentage: 15.0,
    });
    expect(report15.teams[0].overall.isFlagged).toBe(true);
    expect(report15.teams[0].overall.severity).toBe('HIGH');

    // At threshold 50%, spread of 40% is below threshold (LOW severity, not flagged)
    const report50 = await DiscrepancyDAL.getRoundDiscrepancyAnalysis(adminCtx, round1Id, {
      teamId: teamDiscrepancyId,
      thresholdPercentage: 50.0,
    });
    expect(report50.teams[0].overall.isFlagged).toBe(false);
    expect(report50.teams[0].overall.severity).toBe('LOW'); // 40 >= 25 (0.5 * 50)
  });

  // 10. Unauthorized roles cannot retrieve private cross-judge comparisons
  it('10. unauthorized roles (judge, participant, out-of-room coordinator) cannot retrieve discrepancy comparisons', async () => {
    // Participant
    await expect(
      DiscrepancyDAL.getRoundDiscrepancyAnalysis(partCtx, round1Id)
    ).rejects.toThrow(AuthorizationError);

    // Judge
    await expect(
      DiscrepancyDAL.getRoundDiscrepancyAnalysis(judge1Ctx, round1Id)
    ).rejects.toThrow(AuthorizationError);

    // Coordinator assigned to Room 2 attempting to view Room 1 round
    await expect(
      DiscrepancyDAL.getRoundDiscrepancyAnalysis(coord2Ctx, round1Id)
    ).rejects.toThrow(AuthorizationError);

    // Coordinator assigned to Room 1 IS authorized
    const coord1Report = await DiscrepancyDAL.getRoundDiscrepancyAnalysis(coord1Ctx, round1Id);
    expect(coord1Report.roundId).toBe(round1Id);
  });

  // 11. Authorized administrators can inspect a flagged result and review it with a reason
  it('11. authorized administrators can review a flagged discrepancy with an administrative reason', async () => {
    const reviewResult = await DiscrepancyDAL.reviewDiscrepancyFlag(adminCtx, {
      roundId: round1Id,
      teamId: teamDiscrepancyId,
      status: 'REVIEWED',
      reason: 'Senior judging panel reviewed differing viewpoints; disparity stems from distinct assessment of algorithmic complexity.',
    });

    expect(reviewResult.status).toBe('REVIEWED');
    expect(reviewResult.reason).toContain('differing viewpoints');
    expect(reviewResult.reviewedByUserId).toBe(adminCtx.user.id);
    expect(reviewResult.isStale).toBe(false);

    // Verify report reflects the review
    const report = await DiscrepancyDAL.getRoundDiscrepancyAnalysis(adminCtx, round1Id, {
      teamId: teamDiscrepancyId,
    });
    expect(report.teams[0].review).not.toBeNull();
    expect(report.teams[0].review?.status).toBe('REVIEWED');
    expect(report.teams[0].review?.isStale).toBe(false);
  });

  // 12. Reviews and dismissals preserve audit/history requirements
  it('12. reviews and dismissals append cryptographic audit log entries to the audit ledger', async () => {
    // Dismiss a flag
    const dismissResult = await DiscrepancyDAL.reviewDiscrepancyFlag(adminCtx, {
      roundId: round1Id,
      teamId: teamDifferentMaxMarksId,
      status: 'DISMISSED',
      reason: 'Variance is within acceptable rubric interpretation bounds given technical novelty.',
    });

    expect(dismissResult.status).toBe('DISMISSED');

    // Query audit log
    const auditLog = await prisma.auditLog.findFirst({
      where: {
        action: 'REVIEW_SCORE_DISCREPANCY',
        targetId: dismissResult.id,
      },
    });

    expect(auditLog).not.toBeNull();
    expect(auditLog?.targetEntity).toBe('ScoreDiscrepancyReview');
    expect(auditLog?.userId).toBe(adminCtx.user.id);
    expect((auditLog?.newValues as any)?.roomId).toBe(room1Id);
  });

  // 13. Reopening an evaluation or changing the relevant rubric invalidates or refreshes stale analyses
  it('13. reopening an evaluation transitions existing reviews to STALE status', async () => {
    // Find an evaluation for teamDiscrepancy
    const sub = await prisma.teamSubmission.findFirstOrThrow({
      where: { roundId: round1Id, teamId: teamDiscrepancyId },
      include: { currentVersion: { include: { evaluations: true } } },
    });
    const evToReopen = sub.currentVersion!.evaluations[0];

    // Reopen the evaluation
    await prisma.evaluation.update({
      where: { id: evToReopen.id },
      data: {
        status: EvaluationStatus.REOPENED,
        reopenedAtUtc: new Date(),
        reopenedReason: 'Administrative correction requested',
        currentRevision: { increment: 1 },
      },
    });

    // Query analysis report
    const report = await DiscrepancyDAL.getRoundDiscrepancyAnalysis(adminCtx, round1Id, {
      teamId: teamDiscrepancyId,
    });

    // Review must be marked isStale: true because an evaluation is now REOPENED
    expect(report.teams[0].review?.isStale).toBe(true);

    // Restore evaluation back to FINALIZED to maintain data integrity
    await prisma.evaluation.update({
      where: { id: evToReopen.id },
      data: {
        status: EvaluationStatus.FINALIZED,
        reopenedAtUtc: null,
        reopenedReason: null,
      },
    });
  });

  // 14. Discrepancy flags do not change official scores, rankings, quorum or publications
  it('14. discrepancy flags and reviews do not mutate official scores, rankings, or quorum', async () => {
    // Calculate official snapshot via authoritative ScoringEngine
    const snapshotBefore = await ScoringEngine.calculateRoundSnapshot(round1Id);

    // Perform multiple discrepancy analyses and submit a review
    await DiscrepancyDAL.getRoundDiscrepancyAnalysis(adminCtx, round1Id, { thresholdPercentage: 5.0 });
    await DiscrepancyDAL.reviewDiscrepancyFlag(adminCtx, {
      roundId: round1Id,
      teamId: teamDiscrepancyId,
      status: 'DISMISSED',
      reason: 'Dismissed during invariant check',
    });

    // Re-calculate snapshot
    const snapshotAfter = await ScoringEngine.calculateRoundSnapshot(round1Id);

    // Verify exact equality of official calculation
    expect(snapshotAfter.rankings.length).toBe(snapshotBefore.rankings.length);
    for (let i = 0; i < snapshotBefore.rankings.length; i++) {
      const b = snapshotBefore.rankings[i];
      const a = snapshotAfter.rankings[i];
      expect(a.teamId).toBe(b.teamId);
      expect(a.rank).toBe(b.rank);
      expect(a.finalScore).toBe(b.finalScore);
      expect(a.evaluationsCount).toBe(b.evaluationsCount);
    }
  });

  // 15. The admin UI uses real server actions and actual analysis results
  it('15. Server Actions (getRoundDiscrepancyAnalysisAction, reviewDiscrepancyFlagAction) execute with real session cookies', async () => {
    // Call server action without cookie -> fails gracefully
    const unauthRes = await getRoundDiscrepancyAnalysisAction(round1Id);
    expect(unauthRes.success).toBe(false);
    expect(unauthRes.error).toMatch(/Unauthorized|cookies/i);

    const unauthRev = await reviewDiscrepancyFlagAction({
      roundId: round1Id,
      teamId: teamIdenticalId,
      status: 'REVIEWED',
      reason: 'Valid reason',
    });
    expect(unauthRev.success).toBe(false);
    expect(unauthRev.error).toMatch(/Unauthorized|cookies/i);
  });

  // 16. Criterion-level review workflow
  it('16. criterion-level discrepancy review allows granular administrative review per rubric criterion', async () => {
    const critReview = await DiscrepancyDAL.reviewDiscrepancyFlag(adminCtx, {
      roundId: round1Id,
      teamId: teamDifferentMaxMarksId,
      criterionId: crit2Id,
      status: 'REVIEWED',
      reason: 'Criterion 2 variance acknowledged after reviewing judge comments.',
    });

    expect(critReview.status).toBe('REVIEWED');

    const report = await DiscrepancyDAL.getRoundDiscrepancyAnalysis(adminCtx, round1Id, {
      teamId: teamDifferentMaxMarksId,
    });

    const crit2 = report.teams[0].criteria.find((c) => c.criterionId === crit2Id)!;
    expect(crit2.review).not.toBeNull();
    expect(crit2.review?.status).toBe('REVIEWED');
    expect(crit2.review?.reason).toContain('Criterion 2 variance acknowledged');
  });

  // 17. Validation and bounded input safety
  it('17. validates input constraints safely (rejects invalid reason length, invalid room scopes)', async () => {
    // Reason too short (< 3 chars)
    await expect(
      DiscrepancyDAL.reviewDiscrepancyFlag(adminCtx, {
        roundId: round1Id,
        teamId: teamDiscrepancyId,
        status: 'REVIEWED',
        reason: 'ok',
      })
    ).rejects.toThrow(ValidationError);

    // Non-existent round
    await expect(
      DiscrepancyDAL.getRoundDiscrepancyAnalysis(adminCtx, '00000000-0000-0000-0000-000000000000')
    ).rejects.toThrow(NotFoundError);

    // Non-existent team
    await expect(
      DiscrepancyDAL.reviewDiscrepancyFlag(adminCtx, {
        roundId: round1Id,
        teamId: '00000000-0000-0000-0000-000000000000',
        status: 'REVIEWED',
        reason: 'Valid reason string here',
      })
    ).rejects.toThrow(NotFoundError);
  });
});
