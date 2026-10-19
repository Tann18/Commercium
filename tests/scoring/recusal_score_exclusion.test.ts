import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { ScoringEngine } from '../../src/server/scoring/engine';
import { PublicationDAL } from '../../src/server/scoring/publication';
import { JudgeRecusalDAL } from '../../src/server/scoring/recusal';
import { SessionContext } from '../../src/server/dal/types';
import {
  Role,
  CriterionAggregationType,
  JudgeAggregationType,
  RoundStatus,
  ResultPublicationStatus,
  JudgeAssignmentStatus,
  SubmissionVersionStatus,
} from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';

describe('DEF-03: Recused Judge Score Exclusion from Scoring and Publication', () => {
  let admin1Ctx: SessionContext;
  let admin2Ctx: SessionContext;
  let judge1Ctx: SessionContext;
  let judge2Ctx: SessionContext;
  let roundId: string;
  let roomId: string;
  let teamId: string;
  let judge1Id: string;
  let judge2Id: string;
  let ja2Id: string;

  beforeAll(async () => {
    await truncateDatabase();

    // 1. Users
    const a1 = await prisma.user.create({
      data: { username: 'admin1@recusal.test', passwordHash: 'hash', role: Role.ADMIN, fullName: 'Admin One' },
    });
    const a2 = await prisma.user.create({
      data: { username: 'admin2@recusal.test', passwordHash: 'hash', role: Role.ADMIN, fullName: 'Admin Two' },
    });
    const j1 = await prisma.user.create({
      data: { username: 'judge1@recusal.test', passwordHash: 'hash', role: Role.JUDGE, fullName: 'Judge One' },
    });
    const j2 = await prisma.user.create({
      data: { username: 'judge2@recusal.test', passwordHash: 'hash', role: Role.JUDGE, fullName: 'Judge Two' },
    });

    judge1Id = j1.id;
    judge2Id = j2.id;
    admin1Ctx = { user: { id: a1.id, username: a1.username, role: a1.role, fullName: a1.fullName, isActive: true }, session: { id: 's1', userId: a1.id, expiresAtUtc: new Date(), ipAddress: '127.0.0.1', userAgent: 'test' } };
    admin2Ctx = { user: { id: a2.id, username: a2.username, role: a2.role, fullName: a2.fullName, isActive: true }, session: { id: 's2', userId: a2.id, expiresAtUtc: new Date(), ipAddress: '127.0.0.1', userAgent: 'test' } };
    judge1Ctx = { user: { id: j1.id, username: j1.username, role: j1.role, fullName: j1.fullName, isActive: true }, session: { id: 's3', userId: j1.id, expiresAtUtc: new Date(), ipAddress: '127.0.0.1', userAgent: 'test' } };
    judge2Ctx = { user: { id: j2.id, username: j2.username, role: j2.role, fullName: j2.fullName, isActive: true }, session: { id: 's4', userId: j2.id, expiresAtUtc: new Date(), ipAddress: '127.0.0.1', userAgent: 'test' } };

    // 2. Event, Room, Round
    const event = await prisma.event.create({
      data: { name: 'Recusal Event', startDateUtc: new Date(), endDateUtc: new Date(Date.now() + 86400000) },
    });
    const room = await prisma.eventRoom.create({ data: { eventId: event.id, name: 'Room Recusal' } });
    roomId = room.id;

    const round = await prisma.round.create({
      data: {
        roomId,
        roundNumber: 1,
        title: 'Recusal Round',
        status: RoundStatus.DRAFT,
        scheduledReleaseUtc: new Date(),
        deadlineUtc: new Date(Date.now() + 3600000),
      },
    });
    roundId = round.id;

    // 3. Scoring Rule with 1 criterion
    const rule = await prisma.scoringRuleVersion.create({
      data: {
        roundId,
        versionNumber: 1,
        criterionAggregation: CriterionAggregationType.SUM,
        judgeAggregation: JudgeAggregationType.AVERAGE,
        roundingDecimals: 2,
        isActive: true,
      },
    });

    const crit = await prisma.evaluationCriterion.create({
      data: { scoringRuleVersionId: rule.id, name: 'Main Criterion', maxMarks: new Decimal('100.00'), weight: new Decimal('1.00'), orderIndex: 1 },
    });

    await prisma.round.update({
      where: { id: roundId },
      data: { status: RoundStatus.RELEASED },
    });

    // 4. Team & Accepted Submission Version
    const team = await prisma.team.create({
      data: { roomId, teamCode: 'REC-T01', teamName: 'Recusal Team' },
    });
    teamId = team.id;

    const sub = await prisma.teamSubmission.create({
      data: { roomId, roundId, teamId },
    });

    const att = await prisma.uploadAttempt.create({
      data: {
        submissionId: sub.id,
        quarantineKey: 'q/rec.bin',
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
        acceptedObjectKey: 'acc/rec.pdf',
        acceptedVersionId: 'v1',
        fileName: 'rec.pdf',
        fileSizeBytes: BigInt(1024),
        mimeType: 'application/pdf',
        checksumSha256: 'sha-rec',
        status: SubmissionVersionStatus.ACCEPTED,
        submittedAtUtc: new Date(),
      },
    });
    await prisma.teamSubmission.update({ where: { id: sub.id }, data: { currentVersionId: sv.id } });

    // 5. Assign both judges to the team as ACTIVE
    const ja1 = await prisma.judgeAssignment.create({ data: { roomId, roundId, judgeId: judge1Id } });
    await prisma.judgeTeamAssignment.create({ data: { roomId, judgeAssignmentId: ja1.id, teamId, status: JudgeAssignmentStatus.ACTIVE } });

    const ja2 = await prisma.judgeAssignment.create({ data: { roomId, roundId, judgeId: judge2Id } });
    ja2Id = ja2.id;
    await prisma.judgeTeamAssignment.create({ data: { roomId, judgeAssignmentId: ja2.id, teamId, status: JudgeAssignmentStatus.ACTIVE } });

    // 6. Both judges submit evaluations: Judge 1 scores 80, Judge 2 scores 40
    const ev1 = await prisma.evaluation.create({
      data: {
        submissionVersionId: sv.id,
        judgeId: judge1Id,
        scoringRuleVersionId: rule.id,
        status: 'DRAFT',
      },
    });
    await prisma.evaluationCriterionScore.create({
      data: { evaluationId: ev1.id, criterionId: crit.id, scoreAwarded: new Decimal('80.00') },
    });
    await prisma.evaluation.update({
      where: { id: ev1.id },
      data: { status: 'SUBMITTED', totalScore: new Decimal('80.00') },
    });

    const ev2 = await prisma.evaluation.create({
      data: {
        submissionVersionId: sv.id,
        judgeId: judge2Id,
        scoringRuleVersionId: rule.id,
        status: 'DRAFT',
      },
    });
    await prisma.evaluationCriterionScore.create({
      data: { evaluationId: ev2.id, criterionId: crit.id, scoreAwarded: new Decimal('40.00') },
    });
    await prisma.evaluation.update({
      where: { id: ev2.id },
      data: { status: 'SUBMITTED', totalScore: new Decimal('40.00') },
    });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('calculates average score of 60.00 with both judges active before recusal', async () => {
    const snapshot = await ScoringEngine.calculateRoundSnapshot(roundId);
    expect(snapshot.rankings.length).toBe(1);
    const teamRank = snapshot.rankings[0];
    expect(teamRank.evaluationsCount).toBe(2);
    expect(teamRank.finalScore).toBe(60.00); // (80 + 40) / 2
  });

  it('DEF-03: recusing Judge 2 excludes their score from recalculation, resulting in 80.00', async () => {
    // Also create a draft publication BEFORE recusal to test stale publication rejection
    const staleDraft = await PublicationDAL.createDraftPublication(admin1Ctx, roundId);
    expect(staleDraft.status).toBe(ResultPublicationStatus.DRAFT);

    // Recuse Judge 2
    await JudgeRecusalDAL.recuseJudge(judge2Ctx, {
      judgeAssignmentId: ja2Id,
      teamId,
      reason: 'Conflict of interest discovered',
    });

    // Recalculate round snapshot
    const updatedSnapshot = await ScoringEngine.calculateRoundSnapshot(roundId);
    const teamRank = updatedSnapshot.rankings[0];

    // Must ONLY include Judge 1 (80.00), Judge 2's 40.00 must be excluded
    expect(teamRank.evaluationsCount).toBe(1);
    expect(teamRank.finalScore).toBe(80.00);
    expect(teamRank.judgeScores.some((j) => j.judgeId === judge2Id)).toBe(false);

    // Publication with stale scores cannot be verified or published
    await expect(
      PublicationDAL.verifyPublication(admin1Ctx, staleDraft.publicationId)
    ).rejects.toThrow(/stale|recused/i);

    // Creating a fresh draft after recusal produces an up-to-date snapshot and can be verified & published
    const freshDraft = await PublicationDAL.createDraftPublication(admin1Ctx, roundId);
    expect(freshDraft.status).toBe(ResultPublicationStatus.DRAFT);

    const verified = await PublicationDAL.verifyPublication(admin1Ctx, freshDraft.publicationId);
    expect(verified.status).toBe(ResultPublicationStatus.VERIFIED);

    const published = await PublicationDAL.publishResults(admin2Ctx, freshDraft.publicationId);
    expect(published.status).toBe(ResultPublicationStatus.PUBLISHED);

    const leaderboard: any = await PublicationDAL.getPublishedLeaderboard(roundId);
    expect(leaderboard.rankings[0].finalScore).toBe(80.00);
    expect(leaderboard.rankings[0].evaluationsCount).toBe(1);
  });
});
