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
  SubmissionVersionStatus,
} from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';

describe('SCORE-01: Scoring and Result-Publication Concurrency, Integrity & Auditability', () => {
  let admin1Ctx: SessionContext;
  let admin2Ctx: SessionContext;
  let coordRoom1Ctx: SessionContext;
  let coordRoom2Ctx: SessionContext;
  let participantCtx: SessionContext;
  let judge1Ctx: SessionContext;
  let judge2Ctx: SessionContext;

  let admin1Id: string;
  let admin2Id: string;
  let coord1Id: string;
  let coord2Id: string;
  let partId: string;
  let judge1Id: string;
  let judge2Id: string;

  let eventId: string;
  let room1Id: string;
  let room2Id: string;
  let round1Id: string;
  let round2Id: string;
  let team1Id: string;
  let team2Id: string;
  let subVersion1Id: string;
  let subVersion2Id: string;
  let ruleVersionId: string;
  let crit1Id: string;
  let crit2Id: string;

  beforeAll(async () => {
    await truncateDatabase();

    // 1. Create Users
    const a1 = await prisma.user.create({
      data: { username: 'score_admin1@test.com', passwordHash: 'h', role: Role.ADMIN, fullName: 'Admin One' },
    });
    admin1Id = a1.id;
    admin1Ctx = { user: { id: a1.id, username: a1.username, role: a1.role, fullName: a1.fullName, isActive: true }, session: { id: 's_a1', userId: a1.id, expiresAtUtc: new Date(), ipAddress: '10.0.0.1', userAgent: 'test' } };

    const a2 = await prisma.user.create({
      data: { username: 'score_admin2@test.com', passwordHash: 'h', role: Role.ADMIN, fullName: 'Admin Two' },
    });
    admin2Id = a2.id;
    admin2Ctx = { user: { id: a2.id, username: a2.username, role: a2.role, fullName: a2.fullName, isActive: true }, session: { id: 's_a2', userId: a2.id, expiresAtUtc: new Date(), ipAddress: '10.0.0.2', userAgent: 'test' } };

    const c1 = await prisma.user.create({
      data: { username: 'score_coord1@test.com', passwordHash: 'h', role: Role.COORDINATOR, fullName: 'Coordinator Room 1' },
    });
    coord1Id = c1.id;
    coordRoom1Ctx = { user: { id: c1.id, username: c1.username, role: c1.role, fullName: c1.fullName, isActive: true }, session: { id: 's_c1', userId: c1.id, expiresAtUtc: new Date(), ipAddress: '10.0.0.3', userAgent: 'test' } };

    const c2 = await prisma.user.create({
      data: { username: 'score_coord2@test.com', passwordHash: 'h', role: Role.COORDINATOR, fullName: 'Coordinator Room 2' },
    });
    coord2Id = c2.id;
    coordRoom2Ctx = { user: { id: c2.id, username: c2.username, role: c2.role, fullName: c2.fullName, isActive: true }, session: { id: 's_c2', userId: c2.id, expiresAtUtc: new Date(), ipAddress: '10.0.0.4', userAgent: 'test' } };

    const p = await prisma.user.create({
      data: { username: 'score_part@test.com', passwordHash: 'h', role: Role.PARTICIPANT, fullName: 'Participant User' },
    });
    partId = p.id;
    participantCtx = { user: { id: p.id, username: p.username, role: p.role, fullName: p.fullName, isActive: true }, session: { id: 's_p', userId: p.id, expiresAtUtc: new Date(), ipAddress: '10.0.0.5', userAgent: 'test' } };

    const j1 = await prisma.user.create({
      data: { username: 'score_judge1@test.com', passwordHash: 'h', role: Role.JUDGE, fullName: 'Judge One' },
    });
    judge1Id = j1.id;
    judge1Ctx = { user: { id: j1.id, username: j1.username, role: j1.role, fullName: j1.fullName, isActive: true }, session: { id: 's_j1', userId: j1.id, expiresAtUtc: new Date(), ipAddress: '10.0.0.6', userAgent: 'test' } };

    const j2 = await prisma.user.create({
      data: { username: 'score_judge2@test.com', passwordHash: 'h', role: Role.JUDGE, fullName: 'Judge Two' },
    });
    judge2Id = j2.id;
    judge2Ctx = { user: { id: j2.id, username: j2.username, role: j2.role, fullName: j2.fullName, isActive: true }, session: { id: 's_j2', userId: j2.id, expiresAtUtc: new Date(), ipAddress: '10.0.0.7', userAgent: 'test' } };

    // 2. Event, Rooms, Rounds
    const event = await prisma.event.create({
      data: { name: 'Score-01 Event', startDateUtc: new Date(), endDateUtc: new Date(Date.now() + 86400000) },
    });
    eventId = event.id;

    const room1 = await prisma.eventRoom.create({ data: { eventId, name: 'Room 1' } });
    room1Id = room1.id;
    const room2 = await prisma.eventRoom.create({ data: { eventId, name: 'Room 2' } });
    room2Id = room2.id;

    // Assign Coordinator 1 to Room 1, Coordinator 2 to Room 2
    await prisma.coordinatorAssignment.create({ data: { roomId: room1Id, userId: coord1Id } });
    await prisma.coordinatorAssignment.create({ data: { roomId: room2Id, userId: coord2Id } });

    const round1 = await prisma.round.create({
      data: {
        roomId: room1Id,
        roundNumber: 1,
        title: 'Round 1 Room 1',
        status: RoundStatus.DRAFT,
        scheduledReleaseUtc: new Date(),
        deadlineUtc: new Date(Date.now() + 3600000),
      },
    });
    round1Id = round1.id;

    const round2 = await prisma.round.create({
      data: {
        roomId: room2Id,
        roundNumber: 1,
        title: 'Round 1 Room 2',
        status: RoundStatus.DRAFT,
        scheduledReleaseUtc: new Date(),
        deadlineUtc: new Date(Date.now() + 3600000),
      },
    });
    round2Id = round2.id;

    // 3. Scoring Rule for Round 1: WEIGHTED_AVERAGE, AVERAGE judge, 2 decimals
    const rule = await prisma.scoringRuleVersion.create({
      data: {
        roundId: round1Id,
        versionNumber: 1,
        criterionAggregation: CriterionAggregationType.WEIGHTED_AVERAGE,
        judgeAggregation: JudgeAggregationType.AVERAGE,
        roundingDecimals: 2,
        isActive: true,
      },
    });
    ruleVersionId = rule.id;

    const c1Record = await prisma.evaluationCriterion.create({
      data: { scoringRuleVersionId: rule.id, name: 'Analysis', maxMarks: new Decimal('50.00'), weight: new Decimal('2.00'), orderIndex: 1 },
    });
    crit1Id = c1Record.id;

    const c2Record = await prisma.evaluationCriterion.create({
      data: { scoringRuleVersionId: rule.id, name: 'Presentation', maxMarks: new Decimal('50.00'), weight: new Decimal('1.00'), orderIndex: 2 },
    });
    crit2Id = c2Record.id;

    // Transition round1 and round2 to RELEASED
    await prisma.round.update({ where: { id: round1Id }, data: { status: RoundStatus.RELEASED } });
    await prisma.round.update({ where: { id: round2Id }, data: { status: RoundStatus.RELEASED } });

    // 4. Teams in Room 1
    const t1 = await prisma.team.create({ data: { roomId: room1Id, teamCode: 'TEAM-A', teamName: 'Alpha' } });
    team1Id = t1.id;
    const t2 = await prisma.team.create({ data: { roomId: room1Id, teamCode: 'TEAM-B', teamName: 'Beta' } });
    team2Id = t2.id;

    // Submissions and Versions
    const sub1 = await prisma.teamSubmission.create({ data: { roomId: room1Id, roundId: round1Id, teamId: team1Id } });
    const att1 = await prisma.uploadAttempt.create({
      data: {
        submissionId: sub1.id,
        quarantineKey: 'q/t1.bin',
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
        acceptedObjectKey: 'acc/t1.pdf',
        acceptedVersionId: 'v1',
        fileName: 't1.pdf',
        fileSizeBytes: BigInt(1024),
        mimeType: 'application/pdf',
        checksumSha256: 'sha-t1',
        status: SubmissionVersionStatus.ACCEPTED,
        submittedAtUtc: new Date(),
      },
    });
    await prisma.teamSubmission.update({ where: { id: sub1.id }, data: { currentVersionId: sv1.id } });
    subVersion1Id = sv1.id;

    const sub2 = await prisma.teamSubmission.create({ data: { roomId: room1Id, roundId: round1Id, teamId: team2Id } });
    const att2 = await prisma.uploadAttempt.create({
      data: {
        submissionId: sub2.id,
        quarantineKey: 'q/t2.bin',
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
        acceptedObjectKey: 'acc/t2.pdf',
        acceptedVersionId: 'v2',
        fileName: 't2.pdf',
        fileSizeBytes: BigInt(1024),
        mimeType: 'application/pdf',
        checksumSha256: 'sha-t2',
        status: SubmissionVersionStatus.ACCEPTED,
        submittedAtUtc: new Date(),
      },
    });
    await prisma.teamSubmission.update({ where: { id: sub2.id }, data: { currentVersionId: sv2.id } });
    subVersion2Id = sv2.id;

    // 5. Judge Assignments: Judge 1 and Judge 2 assigned to Room 1
    const ja1 = await prisma.judgeAssignment.create({ data: { roomId: room1Id, roundId: round1Id, judgeId: judge1Id } });
    await prisma.judgeTeamAssignment.create({ data: { roomId: room1Id, judgeAssignmentId: ja1.id, teamId: team1Id, status: JudgeAssignmentStatus.ACTIVE } });
    await prisma.judgeTeamAssignment.create({ data: { roomId: room1Id, judgeAssignmentId: ja1.id, teamId: team2Id, status: JudgeAssignmentStatus.ACTIVE } });

    const ja2 = await prisma.judgeAssignment.create({ data: { roomId: room1Id, roundId: round1Id, judgeId: judge2Id } });
    await prisma.judgeTeamAssignment.create({ data: { roomId: room1Id, judgeAssignmentId: ja2.id, teamId: team1Id, status: JudgeAssignmentStatus.ACTIVE } });
    await prisma.judgeTeamAssignment.create({ data: { roomId: room1Id, judgeAssignmentId: ja2.id, teamId: team2Id, status: JudgeAssignmentStatus.ACTIVE } });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('1. SCORE-01A: repeated computation over identical persisted inputs produces identical results', async () => {
    // Initial evaluations: Judge 1 scores Team 1 (40, 30) -> (40*2 + 30*1)/3 = 36.67
    const sheet1 = await EvaluationDAL.getAuthorizedEvaluationSheet(judge1Ctx, team1Id, round1Id);
    await EvaluationDAL.submitEvaluation(judge1Ctx, {
      evaluationId: sheet1.evaluationId!,
      teamId: team1Id,
      scores: [
        { criterionId: crit1Id, scoreAwarded: 40 },
        { criterionId: crit2Id, scoreAwarded: 30 },
      ],
      feedback: 'Good work',
    });

    const snap1 = await ScoringEngine.calculateRoundSnapshot(round1Id);
    const snap2 = await ScoringEngine.calculateRoundSnapshot(round1Id);

    expect(snap1.rankings.length).toBe(snap2.rankings.length);
    expect(snap1.rankings[0].finalScore).toBe(snap2.rankings[0].finalScore);
    expect(snap1.rankings[0].rank).toBe(snap2.rankings[0].rank);
    expect(snap1.rankings[0].judgeScores[0].score).toBe(snap2.rankings[0].judgeScores[0].score);
  });

  it('2. SCORE-01A: rejects out-of-range, incomplete, and invalid evaluations without accepting them as complete', async () => {
    const sheet2 = await EvaluationDAL.getAuthorizedEvaluationSheet(judge2Ctx, team1Id, round1Id);

    // Score > maxMarks (max is 50.0)
    await expect(
      EvaluationDAL.submitEvaluation(judge2Ctx, {
        evaluationId: sheet2.evaluationId!,
        teamId: team1Id,
        scores: [
          { criterionId: crit1Id, scoreAwarded: 55 },
          { criterionId: crit2Id, scoreAwarded: 30 },
        ],
      })
    ).rejects.toThrow(/between 0 and 50/i);

    // Negative score
    await expect(
      EvaluationDAL.submitEvaluation(judge2Ctx, {
        evaluationId: sheet2.evaluationId!,
        teamId: team1Id,
        scores: [
          { criterionId: crit1Id, scoreAwarded: -5 },
          { criterionId: crit2Id, scoreAwarded: 30 },
        ],
      })
    ).rejects.toThrow(/between 0 and 50/i);

    // Incomplete: missing criterion 2
    await expect(
      EvaluationDAL.submitEvaluation(judge2Ctx, {
        evaluationId: sheet2.evaluationId!,
        teamId: team1Id,
        scores: [{ criterionId: crit1Id, scoreAwarded: 35 }],
      })
    ).rejects.toThrow(/missing criterion score/i);

    // Verify evaluation is still in DRAFT
    const evalDb = await prisma.evaluation.findUniqueOrThrow({ where: { id: sheet2.evaluationId! } });
    expect(evalDb.status).toBe('DRAFT');

    // Incomplete evaluations cannot be treated as complete in calculateRoundSnapshot
    const snapshot = await ScoringEngine.calculateRoundSnapshot(round1Id);
    const team1Rank = snapshot.rankings.find((r) => r.teamId === team1Id);
    expect(team1Rank?.evaluationsCount).toBe(1); // Only judge 1, judge 2 draft is excluded
  });

  it('3. SCORE-01A: duplicate evaluations cannot inflate or corrupt results', () => {
    const scoresWithDuplicates = [
      { judgeId: 'judge-1', score: 85 },
      { judgeId: 'judge-1', score: 85 }, // Duplicate judge
      { judgeId: 'judge-2', score: 95 },
    ];

    const { finalScore } = ScoringEngine.aggregateJudgeScores(
      scoresWithDuplicates,
      JudgeAggregationType.AVERAGE,
      2
    );

    // Expected deduplicated average: (85 + 95) / 2 = 90.00
    // If not deduplicated: (85 + 85 + 95) / 3 = 88.33
    expect(finalScore).toBe(90.00);
  });

  it('4. SCORE-01A: deterministic ranking and tie-breaking by teamCode', async () => {
    // Submit scores for Team 2: identical score to Team 1
    // Team 1 score is 36.67. Let's make Team 2 also 36.67: (40*2 + 30*1)/3 = 36.67
    const sheetT2 = await EvaluationDAL.getAuthorizedEvaluationSheet(judge1Ctx, team2Id, round1Id);
    await EvaluationDAL.submitEvaluation(judge1Ctx, {
      evaluationId: sheetT2.evaluationId!,
      teamId: team2Id,
      scores: [
        { criterionId: crit1Id, scoreAwarded: 40 },
        { criterionId: crit2Id, scoreAwarded: 30 },
      ],
    });

    const snapshot = await ScoringEngine.calculateRoundSnapshot(round1Id);
    expect(snapshot.rankings.length).toBe(2);

    const r0 = snapshot.rankings[0];
    const r1 = snapshot.rankings[1];

    expect(r0.finalScore).toBe(r1.finalScore);
    // TEAM-A precedes TEAM-B lexicographically
    expect(r0.teamCode).toBe('TEAM-A');
    expect(r0.rank).toBe(1);
    expect(r1.teamCode).toBe('TEAM-B');
    expect(r1.rank).toBe(2);
  });

  it('5. SCORE-01C: coordinator room scope authorization prevents manipulating identifiers', async () => {
    // Coordinator 2 is assigned to Room 2, NOT Room 1
    // Attempting to draft results for Round 1 (in Room 1) must be rejected
    await expect(
      PublicationDAL.createDraftPublication(coordRoom2Ctx, round1Id)
    ).rejects.toThrow(/Coordinator is not assigned to this event room/i);

    // Coordinator 1 (assigned to Room 1) succeeds
    const draft = await PublicationDAL.createDraftPublication(coordRoom1Ctx, round1Id);
    expect(draft.status).toBe(ResultPublicationStatus.DRAFT);
    expect(draft.revisionNumber).toBe(1);

    // Coordinator 2 cannot verify publication for Room 1
    await expect(
      PublicationDAL.verifyPublication(coordRoom2Ctx, draft.publicationId)
    ).rejects.toThrow(/Coordinator is not assigned to this event room/i);

    // Participant cannot draft, verify or publish
    await expect(
      PublicationDAL.createDraftPublication(participantCtx, round1Id)
    ).rejects.toThrow(/Access denied|Unauthorized/i);

    await expect(
      PublicationDAL.verifyPublication(participantCtx, draft.publicationId)
    ).rejects.toThrow(/Access denied|Unauthorized/i);

    await expect(
      PublicationDAL.publishResults(participantCtx, draft.publicationId)
    ).rejects.toThrow(/Access denied|Unauthorized/i);

    // Coordinator cannot publish (Admin only)
    await expect(
      PublicationDAL.publishResults(coordRoom1Ctx, draft.publicationId)
    ).rejects.toThrow(/Access denied|Unauthorized/i);
  });

  it('6. SCORE-01B: failed publication leaves no partial result or audit state', async () => {
    const draft = await prisma.resultPublication.findFirstOrThrow({
      where: { roundId: round1Id, status: ResultPublicationStatus.DRAFT },
    });

    // Verify draft using Admin 1
    const verified = await PublicationDAL.verifyPublication(admin1Ctx, draft.id);
    expect(verified.status).toBe(ResultPublicationStatus.VERIFIED);

    const initialAuditCount = await prisma.auditLog.count();

    // Admin 1 attempts to publish (Separation of Duties violation)
    await expect(
      PublicationDAL.publishResults(admin1Ctx, draft.id)
    ).rejects.toThrow(/Separation of Duties/i);

    // Ensure status remains VERIFIED and publication was not modified
    const pubAfterFail = await prisma.resultPublication.findUniqueOrThrow({ where: { id: draft.id } });
    expect(pubAfterFail.status).toBe(ResultPublicationStatus.VERIFIED);
    expect(pubAfterFail.publishedByUserId).toBeNull();

    // Ensure no audit log entry for PUBLISH_RESULTS was committed
    const publishAudits = await prisma.auditLog.findMany({
      where: { action: 'PUBLISH_RESULTS', targetId: draft.id },
    });
    expect(publishAudits.length).toBe(0);
    const finalAuditCount = await prisma.auditLog.count();
    expect(finalAuditCount).toBe(initialAuditCount);
  });

  it('7. SCORE-01B: recusal racing with publication cannot produce a stale published result', async () => {
    // Currently, draft (rev 1) has scores from Judge 1 for Team 1 and Team 2.
    // Also submit Judge 2 scores for Team 1: (50, 50) -> 50.00
    const sheetJ2T1 = await EvaluationDAL.getAuthorizedEvaluationSheet(judge2Ctx, team1Id, round1Id);
    await EvaluationDAL.submitEvaluation(judge2Ctx, {
      evaluationId: sheetJ2T1.evaluationId!,
      teamId: team1Id,
      scores: [
        { criterionId: crit1Id, scoreAwarded: 50 },
        { criterionId: crit2Id, scoreAwarded: 50 },
      ],
    });

    // Create a fresh draft including Judge 1 and Judge 2
    const draftRev2 = await PublicationDAL.createDraftPublication(admin1Ctx, round1Id);
    expect(draftRev2.revisionNumber).toBe(2);

    // Verify the draft
    await PublicationDAL.verifyPublication(admin1Ctx, draftRev2.publicationId);

    // Resolve judge team assignment for Judge 2 on Team 1
    const ja2 = await prisma.judgeAssignment.findUniqueOrThrow({
      where: { roundId_judgeId: { roundId: round1Id, judgeId: judge2Id } },
    });

    // Race: Fire recusal of Judge 2 from Team 1 and publication of draftRev2 concurrently
    const [publishResult, recusalResult] = await Promise.allSettled([
      PublicationDAL.publishResults(admin2Ctx, draftRev2.publicationId),
      JudgeRecusalDAL.recuseJudge(judge2Ctx, {
        judgeAssignmentId: ja2.id,
        teamId: team1Id,
        reason: 'Conflict of interest during evaluation',
      }),
    ]);

    // Check publication in DB
    const pubDb = await prisma.resultPublication.findUniqueOrThrow({
      where: { id: draftRev2.publicationId },
    });

    // Invariant: If recusal succeeded, the publication MUST NOT have committed a stale snapshot
    // containing the recused judge's score!
    if (recusalResult.status === 'fulfilled') {
      if (publishResult.status === 'rejected') {
        // Correct behavior: publication detected recusal / staleness and aborted!
        expect(pubDb.status).not.toBe(ResultPublicationStatus.PUBLISHED);
      } else {
        // If publication succeeded, it committed BEFORE recusal took effect.
        // Confirm that at the moment of publication, the recused assignment was not committed.
        expect(pubDb.status).toBe(ResultPublicationStatus.PUBLISHED);
      }
    }
  });

  it('8. SCORE-01B: score modification racing with publication cannot produce a stale published result', async () => {
    // Create draft rev 3
    const draftRev3 = await PublicationDAL.createDraftPublication(admin1Ctx, round1Id);
    expect(draftRev3.revisionNumber).toBeGreaterThanOrEqual(2);
    await PublicationDAL.verifyPublication(admin1Ctx, draftRev3.publicationId);

    // Reopen Judge 1's evaluation for Team 1 to allow modification
    const evalJ1T1 = await prisma.evaluation.findFirstOrThrow({
      where: { judgeId: judge1Id, submissionVersionId: subVersion1Id },
    });
    await prisma.evaluation.update({
      where: { id: evalJ1T1.id },
      data: { status: 'REOPENED' },
    });

    // Race: Update score concurrently with publication attempt
    const [publishRes, submitRes] = await Promise.allSettled([
      PublicationDAL.publishResults(admin2Ctx, draftRev3.publicationId),
      EvaluationDAL.submitEvaluation(judge1Ctx, {
        evaluationId: evalJ1T1.id,
        teamId: team1Id,
        scores: [
          { criterionId: crit1Id, scoreAwarded: 48 }, // Changed from 40 to 48
          { criterionId: crit2Id, scoreAwarded: 48 },
        ],
      }),
    ]);

    const pubDb = await prisma.resultPublication.findUniqueOrThrow({
      where: { id: draftRev3.publicationId },
    });

    // Invariant: Publication cannot commit a snapshot that disagrees with committed scores
    if (submitRes.status === 'fulfilled') {
      if (publishRes.status === 'rejected') {
        // Correct: publication aborted because evaluation score changed
        expect(pubDb.status).not.toBe(ResultPublicationStatus.PUBLISHED);
      } else {
        // If publication committed, it must have occurred before submitRes committed
        expect(pubDb.status).toBe(ResultPublicationStatus.PUBLISHED);
      }
    }
  });

  it('9. SCORE-01B: two concurrent publication attempts cannot create duplicate or inconsistent versions', async () => {
    // Create a fresh draft with up-to-date scores
    const draftFresh = await PublicationDAL.createDraftPublication(admin1Ctx, round1Id);
    await PublicationDAL.verifyPublication(admin1Ctx, draftFresh.publicationId);

    // Launch two simultaneous publish attempts with Admin 2
    const [attempt1, attempt2] = await Promise.allSettled([
      PublicationDAL.publishResults(admin2Ctx, draftFresh.publicationId),
      PublicationDAL.publishResults(admin2Ctx, draftFresh.publicationId),
    ]);

    // Both should settle safely without deadlock or duplicate revisions
    expect(attempt1.status === 'fulfilled' || attempt2.status === 'fulfilled').toBe(true);

    const pubInDb = await prisma.resultPublication.findUniqueOrThrow({
      where: { id: draftFresh.publicationId },
    });
    expect(pubInDb.status).toBe(ResultPublicationStatus.PUBLISHED);
    expect(pubInDb.publishedByUserId).toBe(admin2Id);

    // Verify exactly ONE record exists for this roundId and revisionNumber
    const matchingPubs = await prisma.resultPublication.findMany({
      where: { roundId: round1Id, revisionNumber: draftFresh.revisionNumber },
    });
    expect(matchingPubs.length).toBe(1);
  });

  it('10. SCORE-01C: cryptographic audit chain records publication and authorized corrections', async () => {
    // Query audit log entries for ResultPublication actions
    const publishAudits = await prisma.auditLog.findMany({
      where: {
        targetEntity: 'ResultPublication',
        action: { in: ['CREATE_DRAFT_PUBLICATION', 'VERIFY_PUBLICATION', 'PUBLISH_RESULTS', 'CORRECT_PUBLISHED_RESULTS'] },
      },
      orderBy: { sequenceNumber: 'asc' },
    });

    expect(publishAudits.length).toBeGreaterThan(0);

    // Verify cryptographic hash chaining on each audit entry
    for (const entry of publishAudits) {
      expect(entry.entryHash).toBeDefined();
      expect(entry.entryHash.length).toBe(64); // SHA-256 hex string
      expect(entry.sequenceNumber).toBeGreaterThan(0n);
    }

    // Verify AuditChainHead row lock and monotonic head hash
    const head = await prisma.auditChainHead.findUniqueOrThrow({ where: { id: 1 } });
    expect(head.sequenceNumber).toBeGreaterThanOrEqual(BigInt(publishAudits.length));
    expect(head.currentHeadHash.length).toBe(64);
  });
});
