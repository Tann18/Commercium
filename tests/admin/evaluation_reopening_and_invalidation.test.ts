import { describe, it, expect, beforeAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { ScoringEngine } from '../../src/server/scoring/engine';
import { PublicationDAL } from '../../src/server/scoring/publication';
import { EvaluationDAL } from '../../src/server/dal/evaluation';
import { ScoringConfigDAL } from '../../src/server/dal/scoring-config';
import { AdminDAL } from '../../src/server/dal/admin';
import { SessionResolver } from '../../src/server/dal/session-resolver';
import {
  reopenEvaluationAction,
  listEvaluationsAction,
} from '../../src/app/actions/admin';
import { getPublicationStatusAction } from '../../src/app/actions/scoring';
import { POST as reopenEvaluationApi } from '../../src/app/api/admin/evaluations/[evaluationId]/reopen/route';
import { GET as listEvaluationsApi } from '../../src/app/api/admin/evaluations/route';
import { NextRequest } from 'next/server';
import {
  SessionContext,
  ValidationError,
  ConflictError,
  AuthorizationError,
  NotFoundError,
} from '../../src/server/dal/types';
import {
  Role,
  RoundStatus,
  CriterionAggregationType,
  JudgeAggregationType,
  TieBreakerPolicy,
  JudgeAssignmentStatus,
  SubmissionVersionStatus,
  EvaluationStatus,
} from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';

describe('Admin: Authorized Evaluation Reopening and Safe Result Invalidation', () => {
  let admin1Ctx: SessionContext;
  let admin2Ctx: SessionContext;
  let coordCtx: SessionContext;
  let judge1Ctx: SessionContext;
  let judge2Ctx: SessionContext;
  let participantCtx: SessionContext;

  const admin1Token = 's_admin1_token_reopen_test';
  const admin2Token = 's_admin2_token_reopen_test';
  const coordToken = 's_coord_token_reopen_test';
  const judge1Token = 's_judge1_token_reopen_test';
  const partToken = 's_part_token_reopen_test';

  let admin1Id: string;
  let admin2Id: string;
  let coordId: string;
  let judge1Id: string;
  let judge2Id: string;

  let roomId: string;
  let round1Id: string;
  let round2Id: string;
  let team1Id: string;
  let team2Id: string;
  let team3Id: string;

  let ruleVersion1Id: string;
  let crit1Id: string;
  let crit2Id: string;

  let sub1VersionId: string;
  let sub2VersionId: string;
  let subTeam2VersionId: string;
  let eval1Id: string;
  let concurrentEvalId: string;

  beforeAll(async () => {
    await truncateDatabase();

    // 1. Users
    const a1 = await prisma.user.create({
      data: { username: 'admin1_reopen@test.com', passwordHash: 'h', role: Role.ADMIN, fullName: 'Primary Admin' },
    });
    admin1Id = a1.id;
    await prisma.session.create({
      data: {
        id: 'sess_a1',
        tokenHash: SessionResolver.hashToken(admin1Token),
        userId: a1.id,
        ipAddress: '10.0.0.1',
        userAgent: 'test',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    admin1Ctx = {
      user: { id: a1.id, username: a1.username, role: a1.role, fullName: a1.fullName, isActive: true },
      session: { id: 'sess_a1', userId: a1.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '10.0.0.1', userAgent: 'test' },
    };

    const a2 = await prisma.user.create({
      data: { username: 'admin2_reopen@test.com', passwordHash: 'h', role: Role.ADMIN, fullName: 'Secondary Admin' },
    });
    admin2Id = a2.id;
    await prisma.session.create({
      data: {
        id: 'sess_a2',
        tokenHash: SessionResolver.hashToken(admin2Token),
        userId: a2.id,
        ipAddress: '10.0.0.2',
        userAgent: 'test',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    admin2Ctx = {
      user: { id: a2.id, username: a2.username, role: a2.role, fullName: a2.fullName, isActive: true },
      session: { id: 'sess_a2', userId: a2.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '10.0.0.2', userAgent: 'test' },
    };

    const coord = await prisma.user.create({
      data: { username: 'coord_reopen@test.com', passwordHash: 'h', role: Role.COORDINATOR, fullName: 'Room Coordinator' },
    });
    coordId = coord.id;
    await prisma.session.create({
      data: {
        id: 'sess_c1',
        tokenHash: SessionResolver.hashToken(coordToken),
        userId: coord.id,
        ipAddress: '10.0.0.3',
        userAgent: 'test',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    coordCtx = {
      user: { id: coord.id, username: coord.username, role: coord.role, fullName: coord.fullName, isActive: true },
      session: { id: 'sess_c1', userId: coord.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '10.0.0.3', userAgent: 'test' },
    };

    const j1 = await prisma.user.create({
      data: { username: 'judge1_reopen@test.com', passwordHash: 'h', role: Role.JUDGE, fullName: 'Chief Judge One' },
    });
    judge1Id = j1.id;
    await prisma.session.create({
      data: {
        id: 'sess_j1',
        tokenHash: SessionResolver.hashToken(judge1Token),
        userId: j1.id,
        ipAddress: '10.0.0.4',
        userAgent: 'test',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    judge1Ctx = {
      user: { id: j1.id, username: j1.username, role: j1.role, fullName: j1.fullName, isActive: true },
      session: { id: 'sess_j1', userId: j1.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '10.0.0.4', userAgent: 'test' },
    };

    const j2 = await prisma.user.create({
      data: { username: 'judge2_reopen@test.com', passwordHash: 'h', role: Role.JUDGE, fullName: 'Judge Two' },
    });
    judge2Id = j2.id;
    judge2Ctx = {
      user: { id: j2.id, username: j2.username, role: j2.role, fullName: j2.fullName, isActive: true },
      session: { id: 'sess_j2', userId: j2.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '10.0.0.5', userAgent: 'test' },
    };

    const part = await prisma.user.create({
      data: { username: 'part_reopen@test.com', passwordHash: 'h', role: Role.PARTICIPANT, fullName: 'Team Participant' },
    });
    await prisma.session.create({
      data: {
        id: 'sess_p1',
        tokenHash: SessionResolver.hashToken(partToken),
        userId: part.id,
        ipAddress: '10.0.0.6',
        userAgent: 'test',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    participantCtx = {
      user: { id: part.id, username: part.username, role: part.role, fullName: part.fullName, isActive: true },
      session: { id: 'sess_p1', userId: part.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '10.0.0.6', userAgent: 'test' },
    };

    // 2. Event, Room, Coordinator mapping
    const event = await prisma.event.create({
      data: { name: 'Reopening Verification Championship', startDateUtc: new Date(), endDateUtc: new Date(Date.now() + 86400000) },
    });

    const room = await prisma.eventRoom.create({
      data: { eventId: event.id, name: 'Audit Room 1' },
    });
    roomId = room.id;

    // Room Coordinator
    await prisma.coordinatorAssignment.create({
      data: { roomId: room.id, userId: coord.id },
    });

    // 3. Rounds (Round 1 target, Round 2 for isolation testing)
    const rd1 = await prisma.round.create({
      data: {
        roomId: room.id,
        roundNumber: 1,
        title: 'Preliminary Evaluation Round',
        status: RoundStatus.DRAFT,
        scheduledReleaseUtc: new Date(),
        deadlineUtc: new Date(Date.now() + 3600000),
        requiredJudgeCount: 1,
        weight: new Decimal('1.00'),
      },
    });
    round1Id = rd1.id;

    const rd2 = await prisma.round.create({
      data: {
        roomId: room.id,
        roundNumber: 2,
        title: 'Unrelated Final Round',
        status: RoundStatus.DRAFT,
        scheduledReleaseUtc: new Date(),
        deadlineUtc: new Date(Date.now() + 3600000),
        requiredJudgeCount: 1,
        weight: new Decimal('1.00'),
      },
    });
    round2Id = rd2.id;

    // 4. Scoring Rule Version with criteria for Round 1
    const rule1 = await prisma.scoringRuleVersion.create({
      data: {
        roundId: rd1.id,
        versionNumber: 1,
        rubricName: 'Precision Rubric',
        criterionAggregation: CriterionAggregationType.SUM,
        judgeAggregation: JudgeAggregationType.AVERAGE,
        tieBreakerPolicy: TieBreakerPolicy.ALPHABETICAL_STRICT,
        requiredJudgeCount: 1,
        isActive: true,
      },
    });
    ruleVersion1Id = rule1.id;

    const c1 = await prisma.evaluationCriterion.create({
      data: { scoringRuleVersionId: rule1.id, name: 'Technical Soundness', maxMarks: new Decimal('50.00'), weight: new Decimal('1.00'), orderIndex: 1 },
    });
    crit1Id = c1.id;

    const c2 = await prisma.evaluationCriterion.create({
      data: { scoringRuleVersionId: rule1.id, name: 'Clarity of Delivery', maxMarks: new Decimal('50.00'), weight: new Decimal('1.00'), orderIndex: 2 },
    });
    crit2Id = c2.id;

    // Scoring Rule for Round 2
    const rule2 = await prisma.scoringRuleVersion.create({
      data: {
        roundId: rd2.id,
        versionNumber: 1,
        rubricName: 'Final Round Rubric',
        criterionAggregation: CriterionAggregationType.SUM,
        judgeAggregation: JudgeAggregationType.AVERAGE,
        tieBreakerPolicy: TieBreakerPolicy.ALPHABETICAL_STRICT,
        requiredJudgeCount: 1,
        isActive: true,
      },
    });
    const c2_1 = await prisma.evaluationCriterion.create({
      data: { scoringRuleVersionId: rule2.id, name: 'Final Presentation', maxMarks: new Decimal('100.00'), weight: new Decimal('1.00'), orderIndex: 1 },
    });

    // Advance rounds to EVALUATION status
    await prisma.round.update({ where: { id: rd1.id }, data: { status: RoundStatus.EVALUATION } });
    await prisma.round.update({ where: { id: rd2.id }, data: { status: RoundStatus.EVALUATION } });

    // 5. Teams
    const t1 = await prisma.team.create({
      data: { roomId: room.id, teamCode: 'TEAM-ALPHA', teamName: 'Alpha Dynamics' },
    });
    team1Id = t1.id;

    const t2 = await prisma.team.create({
      data: { roomId: room.id, teamCode: 'TEAM-BETA', teamName: 'Beta Innovators' },
    });
    team2Id = t2.id;

    const t3 = await prisma.team.create({
      data: { roomId: room.id, teamCode: 'TEAM-GAMMA', teamName: 'Gamma Corp' },
    });
    team3Id = t3.id;

    // 6. Submissions & Versions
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
        acceptedObjectKey: 'acc/r1-t1.pdf',
        acceptedVersionId: 'v1',
        fileName: 'r1-t1.pdf',
        fileSizeBytes: BigInt(1024),
        mimeType: 'application/pdf',
        checksumSha256: 'sha-r1-t1',
        status: SubmissionVersionStatus.ACCEPTED,
        submittedAtUtc: new Date(),
      },
    });
    await prisma.teamSubmission.update({ where: { id: sub1.id }, data: { currentVersionId: sv1.id } });
    sub1VersionId = sv1.id;

    const sub2 = await prisma.teamSubmission.create({
      data: { roomId: room.id, roundId: rd2.id, teamId: t3.id },
    });
    const att2 = await prisma.uploadAttempt.create({
      data: {
        submissionId: sub2.id,
        quarantineKey: 'q/r2-t3.bin',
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
        acceptedObjectKey: 'acc/r2-t3.pdf',
        acceptedVersionId: 'v2',
        fileName: 'r2-t3.pdf',
        fileSizeBytes: BigInt(1024),
        mimeType: 'application/pdf',
        checksumSha256: 'sha-r2-t3',
        status: SubmissionVersionStatus.ACCEPTED,
        submittedAtUtc: new Date(),
      },
    });
    await prisma.teamSubmission.update({ where: { id: sub2.id }, data: { currentVersionId: sv2.id } });
    sub2VersionId = sv2.id;

    // Submission for Team 2 in Round 1
    const subTeam2 = await prisma.teamSubmission.create({
      data: { roomId: room.id, roundId: rd1.id, teamId: t2.id },
    });
    const attTeam2 = await prisma.uploadAttempt.create({
      data: {
        submissionId: subTeam2.id,
        quarantineKey: 'q/r1-t2.bin',
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(50000000),
        clientIp: '127.0.0.1',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });
    const svTeam2 = await prisma.submissionVersion.create({
      data: {
        submissionId: subTeam2.id,
        uploadAttemptId: attTeam2.id,
        versionNumber: 1,
        acceptedObjectKey: 'acc/r1-t2.pdf',
        acceptedVersionId: 'v1',
        fileName: 'r1-t2.pdf',
        fileSizeBytes: BigInt(1024),
        mimeType: 'application/pdf',
        checksumSha256: 'sha-r1-t2',
        status: SubmissionVersionStatus.ACCEPTED,
        submittedAtUtc: new Date(),
      },
    });
    await prisma.teamSubmission.update({ where: { id: subTeam2.id }, data: { currentVersionId: svTeam2.id } });
    subTeam2VersionId = svTeam2.id;

    // 7. Judge Assignments
    const ja1 = await prisma.judgeAssignment.create({
      data: { roomId: room.id, roundId: rd1.id, judgeId: j1.id, weight: new Decimal('1.00') },
    });
    await prisma.judgeTeamAssignment.create({
      data: { roomId: room.id, judgeAssignmentId: ja1.id, teamId: t1.id, status: JudgeAssignmentStatus.ACTIVE },
    });
    await prisma.judgeTeamAssignment.create({
      data: { roomId: room.id, judgeAssignmentId: ja1.id, teamId: t2.id, status: JudgeAssignmentStatus.ACTIVE },
    });

    const ja2_rd1 = await prisma.judgeAssignment.create({
      data: { roomId: room.id, roundId: rd1.id, judgeId: j2.id, weight: new Decimal('1.00') },
    });
    await prisma.judgeTeamAssignment.create({
      data: { roomId: room.id, judgeAssignmentId: ja2_rd1.id, teamId: t2.id, status: JudgeAssignmentStatus.ACTIVE },
    });

    const ja2_rd2 = await prisma.judgeAssignment.create({
      data: { roomId: room.id, roundId: rd2.id, judgeId: j2.id, weight: new Decimal('1.00') },
    });
    await prisma.judgeTeamAssignment.create({
      data: { roomId: room.id, judgeAssignmentId: ja2_rd2.id, teamId: t3.id, status: JudgeAssignmentStatus.ACTIVE },
    });

    // 8. Evaluation for Round 1: Judge 1 submits and finalizes 40 + 40 = 80 pts
    const ev1 = await prisma.evaluation.create({
      data: {
        submissionVersionId: sv1.id,
        judgeId: j1.id,
        scoringRuleVersionId: rule1.id,
        status: EvaluationStatus.DRAFT,
        totalScore: new Decimal('80.00'),
        judgeFeedback: 'Initial evaluation complete',
        currentRevision: 1,
      },
    });
    eval1Id = ev1.id;

    await prisma.evaluationCriterionScore.createMany({
      data: [
        { evaluationId: ev1.id, criterionId: crit1Id, scoreAwarded: new Decimal('40.00'), notes: 'Good technical base' },
        { evaluationId: ev1.id, criterionId: crit2Id, scoreAwarded: new Decimal('40.00'), notes: 'Good presentation' },
      ],
    });

    await prisma.evaluation.update({
      where: { id: ev1.id },
      data: { status: EvaluationStatus.FINALIZED, finalizedAtUtc: new Date() },
    });

    // Evaluation for Round 1 Team-Beta: Judge 2 submits and finalizes 35 + 35 = 70 pts
    const evBeta = await prisma.evaluation.create({
      data: {
        submissionVersionId: svTeam2.id,
        judgeId: j2.id,
        scoringRuleVersionId: rule1.id,
        status: EvaluationStatus.DRAFT,
        totalScore: new Decimal('70.00'),
        judgeFeedback: 'Beta evaluation complete',
        currentRevision: 1,
      },
    });
    await prisma.evaluationCriterionScore.createMany({
      data: [
        { evaluationId: evBeta.id, criterionId: crit1Id, scoreAwarded: new Decimal('35.00'), notes: 'Good base' },
        { evaluationId: evBeta.id, criterionId: crit2Id, scoreAwarded: new Decimal('35.00'), notes: 'Good delivery' },
      ],
    });
    await prisma.evaluation.update({
      where: { id: evBeta.id },
      data: { status: EvaluationStatus.FINALIZED, finalizedAtUtc: new Date() },
    });

    // 9. Evaluation for Round 2: Judge 2 submits and finalizes 90 pts
    const ev2 = await prisma.evaluation.create({
      data: {
        submissionVersionId: sv2.id,
        judgeId: j2.id,
        scoringRuleVersionId: rule2.id,
        status: EvaluationStatus.DRAFT,
        totalScore: new Decimal('90.00'),
        currentRevision: 1,
      },
    });
    await prisma.evaluationCriterionScore.create({
      data: { evaluationId: ev2.id, criterionId: c2_1.id, scoreAwarded: new Decimal('90.00') },
    });

    await prisma.evaluation.update({
      where: { id: ev2.id },
      data: { status: EvaluationStatus.FINALIZED, finalizedAtUtc: new Date() },
    });

    // Dedicated Round 3 for Concurrent Reopening Test
    const rd3 = await prisma.round.create({
      data: {
        roomId: room.id,
        roundNumber: 3,
        title: 'Concurrent Isolation Round',
        status: RoundStatus.DRAFT,
        scheduledReleaseUtc: new Date(),
        deadlineUtc: new Date(Date.now() + 3600000),
        requiredJudgeCount: 1,
        weight: new Decimal('1.00'),
      },
    });
    const rule3 = await prisma.scoringRuleVersion.create({
      data: {
        roundId: rd3.id,
        versionNumber: 1,
        rubricName: 'R3 Rubric',
        criterionAggregation: CriterionAggregationType.SUM,
        judgeAggregation: JudgeAggregationType.AVERAGE,
        tieBreakerPolicy: TieBreakerPolicy.ALPHABETICAL_STRICT,
        requiredJudgeCount: 1,
        isActive: true,
      },
    });
    const c3 = await prisma.evaluationCriterion.create({
      data: { scoringRuleVersionId: rule3.id, name: 'General Execution', maxMarks: new Decimal('100.00'), weight: new Decimal('1.00'), orderIndex: 1 },
    });
    await prisma.round.update({ where: { id: rd3.id }, data: { status: RoundStatus.EVALUATION } });

    const t4 = await prisma.team.create({ data: { roomId: room.id, teamCode: 'TEAM-DELTA', teamName: 'Delta Systems' } });
    const sub4 = await prisma.teamSubmission.create({ data: { roomId: room.id, roundId: rd3.id, teamId: t4.id } });
    const att4 = await prisma.uploadAttempt.create({
      data: {
        submissionId: sub4.id,
        quarantineKey: 'q/r3-t4.bin',
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(50000000),
        clientIp: '127.0.0.1',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });
    const sv4 = await prisma.submissionVersion.create({
      data: {
        submissionId: sub4.id,
        uploadAttemptId: att4.id,
        versionNumber: 1,
        acceptedObjectKey: 'acc/r3-t4.pdf',
        acceptedVersionId: 'v1',
        fileName: 'r3-t4.pdf',
        fileSizeBytes: BigInt(1024),
        mimeType: 'application/pdf',
        checksumSha256: 'sha-r3-t4',
        status: SubmissionVersionStatus.ACCEPTED,
        submittedAtUtc: new Date(),
      },
    });
    await prisma.teamSubmission.update({ where: { id: sub4.id }, data: { currentVersionId: sv4.id } });

    const ja_rd3 = await prisma.judgeAssignment.create({
      data: { roomId: room.id, roundId: rd3.id, judgeId: j1.id, weight: new Decimal('1.00') },
    });
    await prisma.judgeTeamAssignment.create({
      data: { roomId: room.id, judgeAssignmentId: ja_rd3.id, teamId: t4.id, status: JudgeAssignmentStatus.ACTIVE },
    });

    const evRd3 = await prisma.evaluation.create({
      data: {
        submissionVersionId: sv4.id,
        judgeId: j1.id,
        scoringRuleVersionId: rule3.id,
        status: EvaluationStatus.DRAFT,
        totalScore: new Decimal('85.00'),
        currentRevision: 1,
      },
    });
    await prisma.evaluationCriterionScore.create({
      data: { evaluationId: evRd3.id, criterionId: c3.id, scoreAwarded: new Decimal('85.00') },
    });
    await prisma.evaluation.update({
      where: { id: evRd3.id },
      data: { status: EvaluationStatus.FINALIZED, finalizedAtUtc: new Date() },
    });
    concurrentEvalId = evRd3.id;

    // 10. Publish initial results for Round 1 (Revision 1)
    const pubDraft1 = await PublicationDAL.createDraftPublication(admin1Ctx, round1Id);
    await PublicationDAL.verifyPublication(admin1Ctx, pubDraft1.publicationId);
    await PublicationDAL.publishResults(admin2Ctx, pubDraft1.publicationId);

    // 11. Publish results for Round 2 (Revision 1)
    const pubDraft2 = await PublicationDAL.createDraftPublication(admin1Ctx, round2Id);
    await PublicationDAL.verifyPublication(admin1Ctx, pubDraft2.publicationId);
    await PublicationDAL.publishResults(admin2Ctx, pubDraft2.publicationId);
  });

  // Scenario 1 & 5: Admin reopens finalized evaluation with valid reason & records DB fields
  it('1 & 5. Admin reopens finalized evaluation with valid reason and records correct DB fields', async () => {
    const reason = 'Judge reported transcription error on criterion 1; requested score correction';
    const result = await AdminDAL.reopenEvaluation(admin1Ctx, {
      evaluationId: eval1Id,
      reason,
    });

    expect(result.evaluationId).toBe(eval1Id);
    expect(result.status).toBe(EvaluationStatus.REOPENED);
    expect(result.previousStatus).toBe(EvaluationStatus.FINALIZED);
    expect(result.reopenedReason).toBe(reason);
    expect(result.reopenedByUserId).toBe(admin1Id);
    expect(result.reopenedAtUtc).toBeDefined();

    // Verify DB state
    const dbEval = await prisma.evaluation.findUnique({
      where: { id: eval1Id },
      include: { reopenedBy: true },
    });
    expect(dbEval?.status).toBe(EvaluationStatus.REOPENED);
    expect(dbEval?.reopenedReason).toBe(reason);
    expect(dbEval?.reopenedByUserId).toBe(admin1Id);
    expect(dbEval?.reopenedBy?.username).toBe('admin1_reopen@test.com');
  });

  // Scenario 2: Unauthorized roles (Coordinator, Judge, Participant) rejected
  it('2. Unauthorized roles (Coordinator, Judge, Participant) are rejected', async () => {
    // Attempt with coordinator
    await expect(
      AdminDAL.reopenEvaluation(coordCtx, { evaluationId: eval1Id, reason: 'Coord attempting reopen' })
    ).rejects.toThrow(AuthorizationError);

    // Attempt with judge
    await expect(
      AdminDAL.reopenEvaluation(judge1Ctx, { evaluationId: eval1Id, reason: 'Judge attempting self reopen' })
    ).rejects.toThrow(AuthorizationError);

    // Attempt with participant
    await expect(
      AdminDAL.reopenEvaluation(participantCtx, { evaluationId: eval1Id, reason: 'Participant attempting reopen' })
    ).rejects.toThrow(AuthorizationError);
  });

  // Scenario 3: DRAFT or already REOPENED evaluation rejected
  it('3. DRAFT or already REOPENED evaluation is rejected', async () => {
    // It is currently REOPENED from test 1
    await expect(
      AdminDAL.reopenEvaluation(admin1Ctx, { evaluationId: eval1Id, reason: 'Trying to reopen already reopened' })
    ).rejects.toThrow(ConflictError);

    // Create a DRAFT evaluation for Judge 1 on Team 2 to test DRAFT rejection
    const draftEval = await prisma.evaluation.create({
      data: {
        submissionVersionId: subTeam2VersionId,
        judgeId: judge1Id,
        scoringRuleVersionId: ruleVersion1Id,
        status: EvaluationStatus.DRAFT,
      },
    });

    await expect(
      AdminDAL.reopenEvaluation(admin1Ctx, { evaluationId: draftEval.id, reason: 'Trying to reopen draft' })
    ).rejects.toThrow(ValidationError);
  });

  // Scenario 4: Missing, empty, or too short/long reasons rejected (<5 or >500 chars)
  it('4. Missing, empty, or too short/long reasons are rejected', async () => {
    // Missing reason
    await expect(
      AdminDAL.reopenEvaluation(admin1Ctx, { evaluationId: eval1Id, reason: '' })
    ).rejects.toThrow(ValidationError);

    // Too short (<5 chars)
    await expect(
      AdminDAL.reopenEvaluation(admin1Ctx, { evaluationId: eval1Id, reason: 'fix' })
    ).rejects.toThrow(ValidationError);

    // Whitespace only
    await expect(
      AdminDAL.reopenEvaluation(admin1Ctx, { evaluationId: eval1Id, reason: '     ' })
    ).rejects.toThrow(ValidationError);

    // Too long (>500 chars)
    const longReason = 'x'.repeat(501);
    await expect(
      AdminDAL.reopenEvaluation(admin1Ctx, { evaluationId: eval1Id, reason: longReason })
    ).rejects.toThrow(ValidationError);
  });

  // Scenario 6: Audit chain contains REOPEN_EVALUATION and verifyAuditChain passes
  it('6. Audit chain contains REOPEN_EVALUATION and verifyAuditChain passes', async () => {
    const auditLogs = await prisma.auditLog.findMany({
      where: {
        action: 'REOPEN_EVALUATION',
        targetEntity: 'Evaluation',
        targetId: eval1Id,
      },
    });
    expect(auditLogs.length).toBeGreaterThan(0);
    const lastAudit = auditLogs[auditLogs.length - 1];
    expect(lastAudit.userId).toBe(admin1Id);

    // Cryptographic audit chain verification up to singleton head
    const chainVerification = await AdminDAL.verifyAuditChain(admin1Ctx);
    expect(chainVerification.isValid).toBe(true);
    expect(chainVerification.headSequenceNumber).toBeGreaterThan(0);
  });

  // Scenario 7: Concurrent reopening attempts handled safely
  it('7. Concurrent reopening attempts handled safely via row locks', async () => {
    // Run two simultaneous reopening attempts on concurrentEvalId
    const results = await Promise.allSettled([
      AdminDAL.reopenEvaluation(admin1Ctx, { evaluationId: concurrentEvalId, reason: 'Concurrent reopen attempt A' }),
      AdminDAL.reopenEvaluation(admin2Ctx, { evaluationId: concurrentEvalId, reason: 'Concurrent reopen attempt B' }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    // Exactly one must succeed, the other must be rejected (due to status check / conflict)
    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(1);
  });

  // Scenario 8: Affected published result is no longer returned by getPublishedLeaderboard
  it('8. Affected published result is invalidated and withheld from getPublishedLeaderboard', async () => {
    // Round 1 has an evaluation that is REOPENED (eval1Id).
    // getPublishedLeaderboard must return null to withhold stale results.
    const leaderboard = await PublicationDAL.getPublishedLeaderboard(round1Id);
    expect(leaderboard).toBeNull();

    // Publication status must reflect outdated state
    const status = await PublicationDAL.getPublicationStatus(round1Id);
    expect(status.hasPublishedResults).toBe(true);
    expect(status.isOutdated).toBe(true);
    expect(status.outdatedReason).toBeDefined();
  });

  // Scenario 9: Unrelated rounds remain unaffected
  it('9. Unrelated rounds remain unaffected and serve public leaderboard', async () => {
    // Round 2 has not had any evaluations reopened.
    const leaderboardRd2 = await PublicationDAL.getPublishedLeaderboard(round2Id) as any;
    expect(leaderboardRd2).not.toBeNull();
    expect(leaderboardRd2?.roundId).toBe(round2Id);
    expect(leaderboardRd2?.rankings.length).toBe(1);
    expect(leaderboardRd2?.rankings[0].finalScore).toBe(90.0);

    const statusRd2 = await PublicationDAL.getPublicationStatus(round2Id);
    expect(statusRd2.isOutdated).toBe(false);
  });

  // Scenario 10: Reopened evaluation can be saved as draft, resubmitted, and finalized by assigned judge
  it('10. Reopened evaluation can be saved, resubmitted, and finalized by assigned judge with updated scores', async () => {
    // Judge 1 updates scores: 45 + 45 = 90 pts
    const draftSaveResult = await EvaluationDAL.saveEvaluationDraft(judge1Ctx, {
      teamId: team1Id,
      roundId: round1Id,
      scores: [
        { criterionId: crit1Id, scoreAwarded: 45.0, notes: 'Corrected technical score' },
        { criterionId: crit2Id, scoreAwarded: 45.0, notes: 'Corrected delivery score' },
      ],
      feedback: 'Corrected scores per administrative reopening',
    });
    expect(draftSaveResult.status).toBe(EvaluationStatus.REOPENED);

    // Judge 1 finalizes corrected evaluation (using finalizeEvaluation)
    const finalizeResult = await EvaluationDAL.finalizeEvaluation(judge1Ctx, {
      evaluationId: eval1Id,
      teamId: team1Id,
      scores: [
        { criterionId: crit1Id, scoreAwarded: 45.0 },
        { criterionId: crit2Id, scoreAwarded: 45.0 },
      ],
      feedback: 'Finalized corrected submission',
    });
    expect(finalizeResult.status).toBe(EvaluationStatus.FINALIZED);
    expect(Number(finalizeResult.totalScore)).toBe(90.0);
    expect(finalizeResult.currentRevision).toBe(2);
  });

  // Scenario 11: Normal finalized evaluation remains immutable before reopening
  it('11. Normal finalized evaluation remains immutable and rejects judge modification', async () => {
    // eval1Id is now FINALIZED again (Revision 2). Attempting to edit without reopening must fail.
    await expect(
      EvaluationDAL.saveEvaluationDraft(judge1Ctx, {
        teamId: team1Id,
        roundId: round1Id,
        scores: [{ criterionId: crit1Id, scoreAwarded: 20.0 }],
      })
    ).rejects.toThrow(ConflictError);
  });

  // Scenario 12: Recalculation & republication: new draft publication (Revision 2) created, verified, published
  it('12. New revision 2 can be drafted, verified by Admin 1, published by Admin 2, serving updated scores', async () => {
    // 1. Create Revision 2 Draft
    const draftRev2 = await PublicationDAL.createDraftPublication(admin1Ctx, round1Id);
    expect(draftRev2.revisionNumber).toBe(2);

    // 2. Admin 1 verifies Stage 1
    const verifiedRev2 = await PublicationDAL.verifyPublication(admin1Ctx, draftRev2.publicationId);
    expect(verifiedRev2.revisionNumber).toBe(2);

    // 3. Admin 2 publishes Stage 2 (satisfying publisher != verifier)
    const publishedRev2 = await PublicationDAL.publishResults(admin2Ctx, draftRev2.publicationId);
    expect(publishedRev2.revisionNumber).toBe(2);

    // 4. Leaderboard now serves updated scores
    const newLeaderboard = await PublicationDAL.getPublishedLeaderboard(round1Id) as any;
    expect(newLeaderboard).not.toBeNull();
    expect(newLeaderboard?.rankings[0].finalScore).toBe(90.0);

    // 5. Freshness status shows clean published state
    const status = await PublicationDAL.getPublicationStatus(round1Id);
    expect(status.isOutdated).toBe(false);
    expect(status.latestPublishedRevision).toBe(2);
  });

  // Scenario 13: Server Actions invoke real DAL methods and return structured success/error
  it('13. Server Actions invoke real DAL methods and return structured success/error', async () => {
    // getPublicationStatusAction
    const statusRes = await getPublicationStatusAction(round1Id);
    expect(statusRes.success).toBe(true);
    expect(statusRes.data?.hasPublishedResults).toBe(true);
    expect(statusRes.data?.latestPublishedRevision).toBe(2);

    // reopenEvaluationAction with invalid inputs (empty reason)
    const failAction = await reopenEvaluationAction({ evaluationId: '', reason: 'too short' });
    expect(failAction.success).toBe(false);
    expect(failAction.error).toBeDefined();
  });

  // Scenario 14: API routes invoke DAL and return appropriate HTTP status codes
  it('14. API routes enforce auth and input validation with proper HTTP status codes', async () => {
    // 1. Unauthenticated request to reopen API -> 401
    const unauthReq = new NextRequest(`http://localhost:3000/api/admin/evaluations/${eval1Id}/reopen`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Valid administrative reason' }),
    });
    const unauthRes = await reopenEvaluationApi(unauthReq, { params: Promise.resolve({ evaluationId: eval1Id }) });
    expect(unauthRes.status).toBe(401);

    // 2. Non-admin request (Coordinator) -> 403
    const coordReq = new NextRequest(`http://localhost:3000/api/admin/evaluations/${eval1Id}/reopen`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${coordToken}`,
      },
      body: JSON.stringify({ reason: 'Valid administrative reason' }),
    });
    const coordRes = await reopenEvaluationApi(coordReq, { params: Promise.resolve({ evaluationId: eval1Id }) });
    expect(coordRes.status).toBe(403);

    // 3. Validation error (reason too short) -> 400
    const invalidReq = new NextRequest(`http://localhost:3000/api/admin/evaluations/${eval1Id}/reopen`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${admin1Token}`,
      },
      body: JSON.stringify({ reason: 'bad' }),
    });
    const invalidRes = await reopenEvaluationApi(invalidReq, { params: Promise.resolve({ evaluationId: eval1Id }) });
    expect(invalidRes.status).toBe(400);

    // 4. Non-existent evaluation -> 404
    const notFoundReq = new NextRequest(`http://localhost:3000/api/admin/evaluations/non-existent-id/reopen`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${admin1Token}`,
      },
      body: JSON.stringify({ reason: 'Valid administrative reason' }),
    });
    const notFoundRes = await reopenEvaluationApi(notFoundReq, { params: Promise.resolve({ evaluationId: 'non-existent-id' }) });
    expect(notFoundRes.status).toBe(404);

    // 5. Successful API reopen request -> 200
    const validReq = new NextRequest(`http://localhost:3000/api/admin/evaluations/${eval1Id}/reopen`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${admin1Token}`,
      },
      body: JSON.stringify({ reason: 'Valid administrative reopen via REST API endpoint' }),
    });
    const validRes = await reopenEvaluationApi(validReq, { params: Promise.resolve({ evaluationId: eval1Id }) });
    expect(validRes.status).toBe(200);
    const validJson = await validRes.json();
    expect(validJson.success).toBe(true);
    expect(validJson.data.status).toBe(EvaluationStatus.REOPENED);

    // 6. Conflict error (already reopened) -> 409
    const conflictReq = new NextRequest(`http://localhost:3000/api/admin/evaluations/${eval1Id}/reopen`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${admin1Token}`,
      },
      body: JSON.stringify({ reason: 'Another attempt while already reopened' }),
    });
    const conflictRes = await reopenEvaluationApi(conflictReq, { params: Promise.resolve({ evaluationId: eval1Id }) });
    expect(conflictRes.status).toBe(409);

    // 7. GET /api/admin/evaluations
    const listReq = new NextRequest(`http://localhost:3000/api/admin/evaluations?roundId=${round1Id}`, {
      headers: { Authorization: `Bearer ${admin1Token}` },
    });
    const listRes = await listEvaluationsApi(listReq);
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    expect(listJson.success).toBe(true);
    expect(Array.isArray(listJson.data)).toBe(true);
  });
});
