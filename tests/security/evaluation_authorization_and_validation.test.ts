import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { POST as evaluationPostHandler } from '../../src/app/api/evaluations/[teamId]/route';
import { NextRequest } from 'next/server';
import { Role, CriterionAggregationType, JudgeAggregationType, SubmissionVersionStatus, JudgeAssignmentStatus } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';
import { SessionResolver } from '../../src/server/dal/session-resolver';

describe('DEF-02 & DEF-04 Regression: Evaluation API Route Authorization & Criteria Completeness', () => {
  let judge1Id: string;
  let judge2Id: string;
  let tokenJudge1: string;
  let tokenJudge2: string;
  let team1Id: string;
  let team2Id: string;
  let roundId: string;
  let evalTeam1Id: string;
  let evalTeam2Id: string;
  let crit1Id: string;
  let crit2Id: string;

  beforeAll(async () => {
    await truncateDatabase();

    // 1. Setup Event, Room, Round
    const event = await prisma.event.create({
      data: { name: 'Eval Auth Event', startDateUtc: new Date(), endDateUtc: new Date(Date.now() + 86400000) },
    });
    const room = await prisma.eventRoom.create({ data: { eventId: event.id, name: 'Room Eval Auth' } });
    const round = await prisma.round.create({
      data: {
        roomId: room.id,
        roundNumber: 1,
        title: 'Eval Round',
        scheduledReleaseUtc: new Date(),
        deadlineUtc: new Date(Date.now() + 3600000),
      },
    });
    roundId = round.id;

    // 2. Setup 2 Teams
    const team1 = await prisma.team.create({ data: { roomId: room.id, teamCode: 'TEAM-AUTH-1', teamName: 'Team Auth 1' } });
    const team2 = await prisma.team.create({ data: { roomId: room.id, teamCode: 'TEAM-AUTH-2', teamName: 'Team Auth 2' } });
    team1Id = team1.id;
    team2Id = team2.id;

    // 3. Submissions for both teams
    const sub1 = await prisma.teamSubmission.create({ data: { roomId: room.id, roundId, teamId: team1Id } });
    const att1 = await prisma.uploadAttempt.create({
      data: {
        submissionId: sub1.id,
        quarantineKey: 'q/1.bin',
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
        acceptedObjectKey: 'acc/1.pdf',
        acceptedVersionId: 'v1',
        fileName: 'report.pdf',
        fileSizeBytes: BigInt(1024),
        mimeType: 'application/pdf',
        checksumSha256: 'sha1',
        status: SubmissionVersionStatus.ACCEPTED,
        submittedAtUtc: new Date(),
      },
    });
    await prisma.teamSubmission.update({ where: { id: sub1.id }, data: { currentVersionId: sv1.id } });

    const sub2 = await prisma.teamSubmission.create({ data: { roomId: room.id, roundId, teamId: team2Id } });
    const att2 = await prisma.uploadAttempt.create({
      data: {
        submissionId: sub2.id,
        quarantineKey: 'q/2.bin',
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
        acceptedObjectKey: 'acc/2.pdf',
        acceptedVersionId: 'v2',
        fileName: 'report2.pdf',
        fileSizeBytes: BigInt(1024),
        mimeType: 'application/pdf',
        checksumSha256: 'sha2',
        status: SubmissionVersionStatus.ACCEPTED,
        submittedAtUtc: new Date(),
      },
    });
    await prisma.teamSubmission.update({ where: { id: sub2.id }, data: { currentVersionId: sv2.id } });

    // 4. Scoring Rule Version with 2 criteria
    const rule = await prisma.scoringRuleVersion.create({
      data: {
        roundId,
        versionNumber: 1,
        criterionAggregation: CriterionAggregationType.SUM,
        judgeAggregation: JudgeAggregationType.AVERAGE,
        isActive: true,
      },
    });
    const c1 = await prisma.evaluationCriterion.create({
      data: { scoringRuleVersionId: rule.id, name: 'Architecture', maxMarks: new Decimal('20.00'), weight: new Decimal('1.00'), orderIndex: 1 },
    });
    const c2 = await prisma.evaluationCriterion.create({
      data: { scoringRuleVersionId: rule.id, name: 'Execution', maxMarks: new Decimal('30.00'), weight: new Decimal('1.00'), orderIndex: 2 },
    });
    crit1Id = c1.id;
    crit2Id = c2.id;

    // 5. Setup Judges & Sessions
    const j1 = await prisma.user.create({
      data: { username: 'judge1@auth.test', passwordHash: 'hash', role: Role.JUDGE, fullName: 'Judge One', isActive: true },
    });
    judge1Id = j1.id;
    tokenJudge1 = 'token_judge_1_auth';
    await prisma.session.create({
      data: {
        userId: judge1Id,
        tokenHash: SessionResolver.hashToken(tokenJudge1),
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });

    const j2 = await prisma.user.create({
      data: { username: 'judge2@auth.test', passwordHash: 'hash', role: Role.JUDGE, fullName: 'Judge Two', isActive: true },
    });
    judge2Id = j2.id;
    tokenJudge2 = 'token_judge_2_auth';
    await prisma.session.create({
      data: {
        userId: judge2Id,
        tokenHash: SessionResolver.hashToken(tokenJudge2),
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });

    // Assign Judge 1 to Team 1 ONLY
    const ja1 = await prisma.judgeAssignment.create({ data: { roomId: room.id, roundId, judgeId: judge1Id } });
    await prisma.judgeTeamAssignment.create({ data: { roomId: room.id, judgeAssignmentId: ja1.id, teamId: team1Id, status: JudgeAssignmentStatus.ACTIVE } });

    // Assign Judge 2 to Team 2 as ACTIVE initially
    const ja2 = await prisma.judgeAssignment.create({ data: { roomId: room.id, roundId, judgeId: judge2Id } });
    const jta2 = await prisma.judgeTeamAssignment.create({ data: { roomId: room.id, judgeAssignmentId: ja2.id, teamId: team2Id, status: JudgeAssignmentStatus.ACTIVE } });

    // 6. Evaluations in DRAFT status
    const ev1 = await prisma.evaluation.create({
      data: {
        submissionVersionId: sv1.id,
        judgeId: judge1Id,
        scoringRuleVersionId: rule.id,
        status: 'DRAFT',
      },
    });
    evalTeam1Id = ev1.id;

    const ev2 = await prisma.evaluation.create({
      data: {
        submissionVersionId: sv2.id,
        judgeId: judge2Id,
        scoringRuleVersionId: rule.id,
        status: 'DRAFT',
      },
    });
    evalTeam2Id = ev2.id;

    // Now recuse Judge 2 from Team 2
    await prisma.judgeTeamAssignment.update({
      where: { id: jta2.id },
      data: { status: JudgeAssignmentStatus.RECUSED, recusedAtUtc: new Date(), recusalReason: 'Conflict of interest' },
    });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('DEF-02: rejects submission when evaluationId belongs to a different team than the route parameter (IDOR)', async () => {
    // Judge 1 sends request to /api/evaluations/[team1Id] but passes evalTeam2Id (Team 2's evaluation)
    const req = new NextRequest(`http://localhost:3000/api/evaluations/${team1Id}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenJudge1}`,
      },
      body: JSON.stringify({
        evaluationId: evalTeam2Id,
        scores: [{ criterionId: crit1Id, scoreAwarded: 15 }, { criterionId: crit2Id, scoreAwarded: 25 }],
      }),
    });

    const res = await evaluationPostHandler(req, { params: Promise.resolve({ teamId: team1Id }) });
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.error).toMatch(/does not belong to the specified team/i);
  });

  it('DEF-02: rejects submission if judge is recused from the team', async () => {
    // Judge 2 is recused from Team 2
    const req = new NextRequest(`http://localhost:3000/api/evaluations/${team2Id}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenJudge2}`,
      },
      body: JSON.stringify({
        evaluationId: evalTeam2Id,
        scores: [{ criterionId: crit1Id, scoreAwarded: 15 }, { criterionId: crit2Id, scoreAwarded: 25 }],
      }),
    });

    const res = await evaluationPostHandler(req, { params: Promise.resolve({ teamId: team2Id }) });
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.error).toMatch(/active assignment.*recused/i);
  });

  it('DEF-04: rejects incomplete evaluation submission when a criterion is missing and does NOT mutate data', async () => {
    // Rule has 2 criteria (crit1Id, crit2Id). Judge 1 only submits crit1Id.
    const req = new NextRequest(`http://localhost:3000/api/evaluations/${team1Id}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenJudge1}`,
      },
      body: JSON.stringify({
        evaluationId: evalTeam1Id,
        scores: [{ criterionId: crit1Id, scoreAwarded: 18 }], // Missing crit2Id!
      }),
    });

    const res = await evaluationPostHandler(req, { params: Promise.resolve({ teamId: team1Id }) });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/incomplete evaluation.*missing/i);

    // Verify database was NOT mutated
    const evalDb = await prisma.evaluation.findUniqueOrThrow({ where: { id: evalTeam1Id } });
    expect(evalDb.status).toBe('DRAFT');
    const scoresCount = await prisma.evaluationCriterionScore.count({ where: { evaluationId: evalTeam1Id } });
    expect(scoresCount).toBe(0);
  });

  it('DEF-04: rejects duplicate criteria submissions', async () => {
    const req = new NextRequest(`http://localhost:3000/api/evaluations/${team1Id}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenJudge1}`,
      },
      body: JSON.stringify({
        evaluationId: evalTeam1Id,
        scores: [
          { criterionId: crit1Id, scoreAwarded: 10 },
          { criterionId: crit1Id, scoreAwarded: 15 }, // Duplicate!
          { criterionId: crit2Id, scoreAwarded: 20 },
        ],
      }),
    });

    const res = await evaluationPostHandler(req, { params: Promise.resolve({ teamId: team1Id }) });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/duplicate/i);
  });

  it('accepts complete, valid evaluation submission and updates status to SUBMITTED', async () => {
    const req = new NextRequest(`http://localhost:3000/api/evaluations/${team1Id}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenJudge1}`,
      },
      body: JSON.stringify({
        evaluationId: evalTeam1Id,
        scores: [
          { criterionId: crit1Id, scoreAwarded: 18 },
          { criterionId: crit2Id, scoreAwarded: 27 },
        ],
        feedback: 'Exemplary execution.',
      }),
    });

    const res = await evaluationPostHandler(req, { params: Promise.resolve({ teamId: team1Id }) });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.status).toBe('SUBMITTED');

    const evalDb = await prisma.evaluation.findUniqueOrThrow({ where: { id: evalTeam1Id } });
    expect(evalDb.status).toBe('SUBMITTED');
  });

  it('rejects subsequent modifications to an already SUBMITTED evaluation without reopening', async () => {
    const req = new NextRequest(`http://localhost:3000/api/evaluations/${team1Id}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenJudge1}`,
      },
      body: JSON.stringify({
        evaluationId: evalTeam1Id,
        scores: [
          { criterionId: crit1Id, scoreAwarded: 20 },
          { criterionId: crit2Id, scoreAwarded: 30 },
        ],
      }),
    });

    const res = await evaluationPostHandler(req, { params: Promise.resolve({ teamId: team1Id }) });
    expect(res.status).toBe(409); // Conflict
  });
});
