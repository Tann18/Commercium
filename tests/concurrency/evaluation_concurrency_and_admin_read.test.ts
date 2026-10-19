import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { EvaluationDAL } from '../../src/server/dal/evaluation';
import { Role, CriterionAggregationType, JudgeAggregationType, SubmissionVersionStatus, JudgeAssignmentStatus } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';
import { SessionContext } from '../../src/server/dal/types';

describe('DEF-07 & DEF-08: Admin Evaluation Read and Concurrent Creation Safety', () => {
  let adminCtx: SessionContext;
  let judgeCtx: SessionContext;
  let adminId: string;
  let judgeId: string;
  let teamId: string;
  let roundId: string;
  let subVersionId: string;

  beforeAll(async () => {
    await truncateDatabase();

    // 1. Setup Event, Room, Round
    const event = await prisma.event.create({
      data: { name: 'DAL Concurrency Event', startDateUtc: new Date(), endDateUtc: new Date(Date.now() + 86400000) },
    });
    const room = await prisma.eventRoom.create({ data: { eventId: event.id, name: 'Room DAL' } });
    const round = await prisma.round.create({
      data: {
        roomId: room.id,
        roundNumber: 1,
        title: 'Round 1',
        scheduledReleaseUtc: new Date(),
        deadlineUtc: new Date(Date.now() + 3600000),
      },
    });
    roundId = round.id;

    // 2. Setup Team and Submission
    const team = await prisma.team.create({ data: { roomId: room.id, teamCode: 'TEAM-DAL', teamName: 'Team DAL' } });
    teamId = team.id;

    const sub = await prisma.teamSubmission.create({ data: { roomId: room.id, roundId, teamId } });
    const att = await prisma.uploadAttempt.create({
      data: {
        submissionId: sub.id,
        quarantineKey: 'q/dal.bin',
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
        acceptedObjectKey: 'acc/dal.pdf',
        acceptedVersionId: 'v1',
        fileName: 'dal.pdf',
        fileSizeBytes: BigInt(1024),
        mimeType: 'application/pdf',
        checksumSha256: 'sha-dal',
        status: SubmissionVersionStatus.ACCEPTED,
        submittedAtUtc: new Date(),
      },
    });
    await prisma.teamSubmission.update({ where: { id: sub.id }, data: { currentVersionId: sv.id } });
    subVersionId = sv.id;

    // 3. Scoring Rule
    const rule = await prisma.scoringRuleVersion.create({
      data: {
        roundId,
        versionNumber: 1,
        criterionAggregation: CriterionAggregationType.SUM,
        judgeAggregation: JudgeAggregationType.AVERAGE,
        isActive: true,
      },
    });
    await prisma.evaluationCriterion.create({
      data: { scoringRuleVersionId: rule.id, name: 'Quality', maxMarks: new Decimal('100.00'), weight: new Decimal('1.00'), orderIndex: 1 },
    });

    // 4. Admin User
    const adminUser = await prisma.user.create({
      data: { username: 'admin@dal.test', passwordHash: 'hash', role: Role.ADMIN, fullName: 'Admin User', isActive: true },
    });
    adminId = adminUser.id;
    adminCtx = {
      user: {
        id: adminUser.id,
        username: adminUser.username,
        role: adminUser.role,
        fullName: adminUser.fullName,
        isActive: true,
      },
      session: {
        id: 'session_admin',
        userId: adminUser.id,
        expiresAtUtc: new Date(Date.now() + 3600000),
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
      },
    };

    // 5. Judge User with active assignment
    const judgeUser = await prisma.user.create({
      data: { username: 'judge@dal.test', passwordHash: 'hash', role: Role.JUDGE, fullName: 'Assigned Judge', isActive: true },
    });
    judgeId = judgeUser.id;
    judgeCtx = {
      user: {
        id: judgeUser.id,
        username: judgeUser.username,
        role: judgeUser.role,
        fullName: judgeUser.fullName,
        isActive: true,
      },
      session: {
        id: 'session_judge',
        userId: judgeUser.id,
        expiresAtUtc: new Date(Date.now() + 3600000),
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
      },
    };

    const ja = await prisma.judgeAssignment.create({ data: { roomId: room.id, roundId, judgeId } });
    await prisma.judgeTeamAssignment.create({ data: { roomId: room.id, judgeAssignmentId: ja.id, teamId, status: JudgeAssignmentStatus.ACTIVE } });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('DEF-07: Admin reading evaluation sheet does NOT create a fake judge evaluation record', async () => {
    const initialEvalsCount = await prisma.evaluation.count();

    const sheet = await EvaluationDAL.getAuthorizedEvaluationSheet(adminCtx, teamId, roundId);
    expect(sheet).toBeDefined();
    expect(sheet.scoringRule).toBeDefined();
    expect(sheet.scoringRule.criteria.length).toBe(1);

    // Assert that NO evaluation record was created for the admin
    const adminEvals = await prisma.evaluation.findMany({ where: { judgeId: adminId } });
    expect(adminEvals.length).toBe(0);

    // Total evaluation count in database must remain unchanged
    const finalEvalsCount = await prisma.evaluation.count();
    expect(finalEvalsCount).toBe(initialEvalsCount);
  });

  it('DEF-08: 10 concurrent requests from a judge create exactly ONE draft evaluation without P2002 errors', async () => {
    // Fire 10 concurrent requests simultaneously
    const promises = Array.from({ length: 10 }, () =>
      EvaluationDAL.getAuthorizedEvaluationSheet(judgeCtx, teamId, roundId)
    );

    const results = await Promise.all(promises);

    expect(results.length).toBe(10);
    const firstEvalId = results[0].evaluationId;
    expect(firstEvalId).toBeTruthy();

    // All 10 concurrent requests must resolve to the EXACT SAME evaluationId
    for (const res of results) {
      expect(res.evaluationId).toBe(firstEvalId);
      expect(res.status).toBe('DRAFT');
    }

    // Exactly 1 evaluation must exist in the database for this judge and submission
    const judgeEvals = await prisma.evaluation.findMany({
      where: { submissionVersionId: subVersionId, judgeId },
    });
    expect(judgeEvals.length).toBe(1);
    expect(judgeEvals[0].id).toBe(firstEvalId);
  });
});
