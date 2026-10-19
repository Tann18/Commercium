import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { SessionResolver } from '../../src/server/dal/session-resolver';
import { EvaluationDAL } from '../../src/server/dal/evaluation';
import { Role, CriterionAggregationType, JudgeAggregationType, SubmissionVersionStatus } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';

describe('Server-Only DAL & Route Authorization Security Boundary', () => {
  let judge1Id: string;
  let judge2Id: string;
  let participantId: string;
  let inactiveUserId: string;
  let tokenJudge1: string;
  let tokenJudge2: string;
  let tokenParticipant: string;
  let tokenInactive: string;
  let tokenRevoked: string;
  let roundId: string;
  let team1Id: string;
  let team2Id: string;

  beforeAll(async () => {
    await truncateDatabase();

    // 1. Setup Event, Room, Round
    const event = await prisma.event.create({
      data: { name: 'DAL Security Event', startDateUtc: new Date(), endDateUtc: new Date(Date.now() + 86400000) },
    });
    const room = await prisma.eventRoom.create({ data: { eventId: event.id, name: 'Room DAL' } });
    const round = await prisma.round.create({
      data: {
        roomId: room.id,
        roundNumber: 1,
        title: 'DAL Round',
        scheduledReleaseUtc: new Date(),
        deadlineUtc: new Date(Date.now() + 3600000),
      },
    });
    roundId = round.id;

    // 2. Setup Teams & Submissions
    const team1 = await prisma.team.create({ data: { roomId: room.id, teamCode: 'DAL-T01', teamName: 'DAL Team 1' } });
    const team2 = await prisma.team.create({ data: { roomId: room.id, teamCode: 'DAL-T02', teamName: 'DAL Team 2' } });
    team1Id = team1.id;
    team2Id = team2.id;

    const sub1 = await prisma.teamSubmission.create({ data: { roomId: room.id, roundId, teamId: team1Id } });
    const att1 = await prisma.uploadAttempt.create({
      data: {
        submissionId: sub1.id,
        quarantineKey: 'quarantine/dal/att1.bin',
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
        acceptedObjectKey: 'accepted/dal/v1.pdf',
        acceptedVersionId: 's3_v1_dal',
        fileName: 'report.pdf',
        fileSizeBytes: BigInt(1024),
        mimeType: 'application/pdf',
        checksumSha256: 'sha256_dal_v1',
        status: SubmissionVersionStatus.ACCEPTED,
        submittedAtUtc: new Date(),
      },
    });
    await prisma.teamSubmission.update({ where: { id: sub1.id }, data: { currentVersionId: sv1.id } });

    // 3. Setup Scoring Rule & Criteria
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
      data: { scoringRuleVersionId: rule.id, name: 'Clarity', maxMarks: new Decimal('20.00'), weight: new Decimal('1.00'), orderIndex: 1 },
    });

    // 4. Users & Sessions
    const j1 = await prisma.user.create({
      data: { username: 'judge1@dal.com', passwordHash: 'hash', role: Role.JUDGE, fullName: 'Judge One', isActive: true },
    });
    judge1Id = j1.id;

    const j2 = await prisma.user.create({
      data: { username: 'judge2@dal.com', passwordHash: 'hash', role: Role.JUDGE, fullName: 'Judge Two', isActive: true },
    });
    judge2Id = j2.id;

    const p = await prisma.user.create({
      data: { username: 'part@dal.com', passwordHash: 'hash', role: Role.PARTICIPANT, fullName: 'Participant', isActive: true },
    });
    participantId = p.id;

    const inact = await prisma.user.create({
      data: { username: 'inact@dal.com', passwordHash: 'hash', role: Role.JUDGE, fullName: 'Deactivated User', isActive: false },
    });
    inactiveUserId = inact.id;

    // Tokens & Sessions
    tokenJudge1 = 'raw_token_judge_1';
    await prisma.session.create({
      data: {
        userId: judge1Id,
        tokenHash: SessionResolver.hashToken(tokenJudge1),
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });

    tokenJudge2 = 'raw_token_judge_2';
    await prisma.session.create({
      data: {
        userId: judge2Id,
        tokenHash: SessionResolver.hashToken(tokenJudge2),
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });

    tokenParticipant = 'raw_token_participant';
    await prisma.session.create({
      data: {
        userId: participantId,
        tokenHash: SessionResolver.hashToken(tokenParticipant),
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });

    tokenInactive = 'raw_token_inactive';
    await prisma.session.create({
      data: {
        userId: inactiveUserId,
        tokenHash: SessionResolver.hashToken(tokenInactive),
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });

    tokenRevoked = 'raw_token_revoked';
    await prisma.session.create({
      data: {
        userId: judge1Id,
        tokenHash: SessionResolver.hashToken(tokenRevoked),
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
        expiresAtUtc: new Date(Date.now() + 3600000),
        revokedAtUtc: new Date(),
      },
    });

    // 5. Assign Judge 1 ONLY to Team 1
    const ja1 = await prisma.judgeAssignment.create({ data: { roomId: room.id, roundId, judgeId: judge1Id } });
    await prisma.judgeTeamAssignment.create({ data: { roomId: room.id, judgeAssignmentId: ja1.id, teamId: team1Id } });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('authenticates valid active sessions and resolves session context', async () => {
    const ctx = await SessionResolver.resolveSession(tokenJudge1);
    expect(ctx.user.id).toBe(judge1Id);
    expect(ctx.user.role).toBe(Role.JUDGE);
    expect(ctx.user.isActive).toBe(true);
  });

  it('rejects deactivated user sessions with AuthenticationError', async () => {
    await expect(SessionResolver.resolveSession(tokenInactive)).rejects.toThrow(/User account is deactivated/i);
  });

  it('rejects revoked sessions with AuthenticationError', async () => {
    await expect(SessionResolver.resolveSession(tokenRevoked)).rejects.toThrow(/Session has been revoked/i);
  });

  it('allows assigned judge to retrieve evaluation sheet for their assigned team', async () => {
    const ctx = await SessionResolver.resolveSession(tokenJudge1);
    const sheet = await EvaluationDAL.getAuthorizedEvaluationSheet(ctx, team1Id, roundId);
    expect(sheet.evaluationId).toBeDefined();
    expect(sheet.status).toBe('DRAFT');
    expect(sheet.scoringRule.criteria.length).toBe(1);
  });

  it('rejects participant attempting to access judge evaluation sheet with AuthorizationError', async () => {
    const ctx = await SessionResolver.resolveSession(tokenParticipant);
    await expect(
      EvaluationDAL.getAuthorizedEvaluationSheet(ctx, team1Id, roundId)
    ).rejects.toThrow(/Only judges and administrators can access evaluation sheets/i);
  });

  it('rejects unassigned judge accessing a team evaluation sheet (cross-team blind isolation)', async () => {
    const ctx = await SessionResolver.resolveSession(tokenJudge2);
    // Judge 2 is not assigned to Team 1
    await expect(
      EvaluationDAL.getAuthorizedEvaluationSheet(ctx, team1Id, roundId)
    ).rejects.toThrow(/Judge is not.*assigned to evaluate this team/i);
  });
});
