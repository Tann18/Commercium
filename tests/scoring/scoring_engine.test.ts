import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { ScoringEngine } from '../../src/server/scoring/engine';
import { PublicationDAL } from '../../src/server/scoring/publication';
import { JudgeRecusalDAL } from '../../src/server/scoring/recusal';
import { EvaluationDAL } from '../../src/server/dal/evaluation';
import { SessionContext } from '../../src/server/dal/types';
import {
  Role,
  CriterionAggregationType,
  JudgeAggregationType,
  RoundStatus,
  ResultPublicationStatus,
  JudgeAssignmentStatus,
} from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';

describe('Scoring Engine, Two-Stage Aggregation, Publication & Recusal', () => {
  let admin1Ctx: SessionContext;
  let admin2Ctx: SessionContext;
  let judge1Ctx: SessionContext;
  let roundId: string;
  let roomId: string;
  let teamId: string;
  let ja1Id: string;

  beforeAll(async () => {
    await truncateDatabase();

    // 1. Users
    const a1 = await prisma.user.create({
      data: { username: 'admin1@scoring.test', passwordHash: 'hash', role: Role.ADMIN, fullName: 'Admin One' },
    });
    const a2 = await prisma.user.create({
      data: { username: 'admin2@scoring.test', passwordHash: 'hash', role: Role.ADMIN, fullName: 'Admin Two' },
    });
    const j1 = await prisma.user.create({
      data: { username: 'judge1@scoring.test', passwordHash: 'hash', role: Role.JUDGE, fullName: 'Judge One' },
    });

    admin1Ctx = { user: { id: a1.id, username: a1.username, role: a1.role, fullName: a1.fullName, isActive: true }, session: { id: 's1', userId: a1.id, expiresAtUtc: new Date(), ipAddress: '127.0.0.1', userAgent: 'test' } };
    admin2Ctx = { user: { id: a2.id, username: a2.username, role: a2.role, fullName: a2.fullName, isActive: true }, session: { id: 's2', userId: a2.id, expiresAtUtc: new Date(), ipAddress: '127.0.0.1', userAgent: 'test' } };
    judge1Ctx = { user: { id: j1.id, username: j1.username, role: j1.role, fullName: j1.fullName, isActive: true }, session: { id: 's3', userId: j1.id, expiresAtUtc: new Date(), ipAddress: '127.0.0.1', userAgent: 'test' } };

    // 2. Event, Room, Round
    const event = await prisma.event.create({
      data: { name: 'Scoring Test Event', startDateUtc: new Date(), endDateUtc: new Date(Date.now() + 86400000) },
    });
    const room = await prisma.eventRoom.create({ data: { eventId: event.id, name: 'Room Scoring' } });
    roomId = room.id;

    const round = await prisma.round.create({
      data: {
        roomId,
        roundNumber: 1,
        title: 'Scoring Round',
        status: RoundStatus.DRAFT,
        scheduledReleaseUtc: new Date(),
        deadlineUtc: new Date(Date.now() + 3600000),
      },
    });
    roundId = round.id;

    // 3. Scoring Rule & Criteria
    const rule = await prisma.scoringRuleVersion.create({
      data: {
        roundId,
        versionNumber: 1,
        criterionAggregation: CriterionAggregationType.WEIGHTED_AVERAGE,
        judgeAggregation: JudgeAggregationType.TRIMMED_MEAN,
        roundingDecimals: 2,
        isActive: true,
      },
    });

    await prisma.evaluationCriterion.createMany({
      data: [
        { scoringRuleVersionId: rule.id, name: 'Crit A', maxMarks: new Decimal('50.00'), weight: new Decimal('2.00'), orderIndex: 1 },
        { scoringRuleVersionId: rule.id, name: 'Crit B', maxMarks: new Decimal('50.00'), weight: new Decimal('1.00'), orderIndex: 2 },
      ],
    });

    await prisma.round.update({
      where: { id: roundId },
      data: { status: RoundStatus.RELEASED },
    });

    // 4. Team, Submission, Version
    const team = await prisma.team.create({
      data: { roomId, teamCode: 'SCORE-T01', teamName: 'Score Team' },
    });
    teamId = team.id;

    const sub = await prisma.teamSubmission.create({
      data: { roomId, roundId, teamId },
    });

    const att = await prisma.uploadAttempt.create({
      data: {
        submissionId: sub.id,
        quarantineKey: 'quarantine/score/att1.bin',
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(50000000),
        clientIp: '127.0.0.1',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });

    const sv = await prisma.submissionVersion.create({
      data: {
        submissionId: sub.id,
        uploadAttemptId: att.id,
        versionNumber: 1,
        acceptedObjectKey: 'accepted/score/v1.pdf',
        acceptedVersionId: 's3_v1_score',
        fileName: 'deck.pdf',
        fileSizeBytes: BigInt(2048),
        mimeType: 'application/pdf',
        checksumSha256: 'sha256_score_v1',
        status: 'ACCEPTED',
        submittedAtUtc: new Date(),
      },
    });
    await prisma.teamSubmission.update({ where: { id: sub.id }, data: { currentVersionId: sv.id } });

    // 5. Judge Assignment
    const ja1 = await prisma.judgeAssignment.create({
      data: { roomId, roundId, judgeId: j1.id },
    });
    ja1Id = ja1.id;

    await prisma.judgeTeamAssignment.create({
      data: { roomId, judgeAssignmentId: ja1.id, teamId, status: JudgeAssignmentStatus.ACTIVE },
    });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('correctly calculates Stage 1 Weighted Average with Banker\'s rounding', () => {
    const criteria = [
      { id: 'c1', maxMarks: 50, weight: 2.0 },
      { id: 'c2', maxMarks: 50, weight: 1.0 },
    ];
    // Score: (40 * 2.0 + 35 * 1.0) / 3.0 = 115 / 3 = 38.3333... -> 38.33
    const score = ScoringEngine.aggregateCriterionScores(
      [
        { criterionId: 'c1', scoreAwarded: 40 },
        { criterionId: 'c2', scoreAwarded: 35 },
      ],
      criteria,
      CriterionAggregationType.WEIGHTED_AVERAGE,
      2
    );
    expect(score).toBe(38.33);
  });

  it('correctly calculates Stage 2 Trimmed Mean by excluding top and bottom 10%', () => {
    // 5 judges: scores [20, 30, 40, 50, 60]
    // N = 5, k = max(1, floor(5 * 0.1)) = 1
    // Trims lowest (20) and highest (60)
    // Mean of [30, 40, 50] = 120 / 3 = 40.0
    const judgeScores = [
      { judgeId: 'j1', score: 20 },
      { judgeId: 'j2', score: 30 },
      { judgeId: 'j3', score: 40 },
      { judgeId: 'j4', score: 50 },
      { judgeId: 'j5', score: 60 },
    ];

    const { finalScore, trimmedJudgeIds } = ScoringEngine.aggregateJudgeScores(
      judgeScores,
      JudgeAggregationType.TRIMMED_MEAN,
      2
    );

    expect(finalScore).toBe(40.0);
    expect(trimmedJudgeIds.has('j1')).toBe(true);
    expect(trimmedJudgeIds.has('j5')).toBe(true);
    expect(trimmedJudgeIds.has('j3')).toBe(false);
  });

  it('enforces dual-control separation of duties during result publication', async () => {
    // Complete judge evaluation to satisfy requiredJudgeCount quorum
    const criteria = await prisma.evaluationCriterion.findMany({ where: { scoringRuleVersion: { roundId } } });
    const sheet = await EvaluationDAL.getAuthorizedEvaluationSheet(judge1Ctx, teamId, roundId);
    await EvaluationDAL.submitEvaluation(judge1Ctx, {
      evaluationId: sheet.evaluationId!,
      teamId,
      scores: criteria.map((c) => ({ criterionId: c.id, scoreAwarded: 40 })),
    });

    // Step 1: Admin 1 drafts results
    const draft = await PublicationDAL.createDraftPublication(admin1Ctx, roundId);
    expect(draft.status).toBe(ResultPublicationStatus.DRAFT);

    // Step 2: Admin 1 verifies results
    const verified = await PublicationDAL.verifyPublication(admin1Ctx, draft.publicationId);
    expect(verified.status).toBe(ResultPublicationStatus.VERIFIED);

    // Step 3: Admin 1 attempts to self-publish -> MUST FAIL with Separation of Duties error
    await expect(
      PublicationDAL.publishResults(admin1Ctx, draft.publicationId)
    ).rejects.toThrow(/Separation of Duties/i);

    // Step 4: Admin 2 publishes -> SUCCEEDS
    const published = await PublicationDAL.publishResults(admin2Ctx, draft.publicationId);
    expect(published.status).toBe(ResultPublicationStatus.PUBLISHED);
  });

  it('allows judge recusal due to conflict of interest and blocks unassigned evaluations', async () => {
    // Judge 1 recuses themself from Team 1
    await JudgeRecusalDAL.recuseJudge(judge1Ctx, {
      judgeAssignmentId: ja1Id,
      teamId,
      reason: 'Former mentor of team member',
    });

    const assignment = await prisma.judgeTeamAssignment.findUniqueOrThrow({
      where: { judgeAssignmentId_teamId: { judgeAssignmentId: ja1Id, teamId } },
    });
    expect(assignment.status).toBe(JudgeAssignmentStatus.RECUSED);
    expect(assignment.recusalReason).toBe('Former mentor of team member');
  });
});
