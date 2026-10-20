import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { ScoringEngine } from '../../src/server/scoring/engine';
import { PublicationDAL } from '../../src/server/scoring/publication';
import { EvaluationDAL } from '../../src/server/dal/evaluation';
import { ScoringConfigDAL } from '../../src/server/dal/scoring-config';
import { AdminDAL } from '../../src/server/dal/admin';
import { CredentialService } from '../../src/server/auth/credentials';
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
} from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';

describe('RR-03: Event Scoring Configuration & Judge Staffing (PD-03 & PD-04)', () => {
  let adminCtx: SessionContext;
  let admin2Ctx: SessionContext;
  let coordRoom1Ctx: SessionContext;
  let coordRoom2Ctx: SessionContext;
  let participantCtx: SessionContext;

  let adminId: string;
  let admin2Id: string;
  let coord1Id: string;
  let coord2Id: string;
  let eventId: string;
  let room1Id: string;
  let room2Id: string;
  let round1Id: string;
  let round2Id: string;
  let team1Id: string;
  let team2Id: string;
  let team3Id: string;

  beforeAll(async () => {
    await truncateDatabase();

    // 1. Create Admins & Coordinators
    const a1 = await prisma.user.create({
      data: { username: 'rr03_admin1@test.com', passwordHash: 'h', role: Role.ADMIN, fullName: 'Admin RR03' },
    });
    adminId = a1.id;
    adminCtx = {
      user: { id: a1.id, username: a1.username, role: a1.role, fullName: a1.fullName, isActive: true },
      session: { id: 's_rr03_a1', userId: a1.id, expiresAtUtc: new Date(Date.now() + 3600000), ipAddress: '10.0.0.1', userAgent: 'test-agent' },
    };

    const a2 = await prisma.user.create({
      data: { username: 'rr03_admin2@test.com', passwordHash: 'h', role: Role.ADMIN, fullName: 'Admin Two RR03' },
    });
    admin2Id = a2.id;
    admin2Ctx = {
      user: { id: a2.id, username: a2.username, role: a2.role, fullName: a2.fullName, isActive: true },
      session: { id: 's_rr03_a2', userId: a2.id, expiresAtUtc: new Date(Date.now() + 3600000), ipAddress: '10.0.0.2', userAgent: 'test-agent' },
    };

    const c1 = await prisma.user.create({
      data: { username: 'rr03_coord1@test.com', passwordHash: 'h', role: Role.COORDINATOR, fullName: 'Coord Room 1' },
    });
    coord1Id = c1.id;
    coordRoom1Ctx = {
      user: { id: c1.id, username: c1.username, role: c1.role, fullName: c1.fullName, isActive: true },
      session: { id: 's_rr03_c1', userId: c1.id, expiresAtUtc: new Date(Date.now() + 3600000), ipAddress: '10.0.0.3', userAgent: 'test-agent' },
    };

    const c2 = await prisma.user.create({
      data: { username: 'rr03_coord2@test.com', passwordHash: 'h', role: Role.COORDINATOR, fullName: 'Coord Room 2' },
    });
    coord2Id = c2.id;
    coordRoom2Ctx = {
      user: { id: c2.id, username: c2.username, role: c2.role, fullName: c2.fullName, isActive: true },
      session: { id: 's_rr03_c2', userId: c2.id, expiresAtUtc: new Date(Date.now() + 3600000), ipAddress: '10.0.0.4', userAgent: 'test-agent' },
    };

    const p = await prisma.user.create({
      data: { username: 'rr03_part@test.com', passwordHash: 'h', role: Role.PARTICIPANT, fullName: 'Participant User' },
    });
    participantCtx = {
      user: { id: p.id, username: p.username, role: p.role, fullName: p.fullName, isActive: true },
      session: { id: 's_rr03_p', userId: p.id, expiresAtUtc: new Date(Date.now() + 3600000), ipAddress: '10.0.0.5', userAgent: 'test-agent' },
    };

    // 2. Event, Rooms, Rounds
    const event = await prisma.event.create({
      data: { name: 'Commercium Scoring Championship', startDateUtc: new Date(), endDateUtc: new Date(Date.now() + 86400000) },
    });
    eventId = event.id;

    const r1 = await prisma.eventRoom.create({ data: { eventId, name: 'Analytics Room A' } });
    room1Id = r1.id;
    const r2 = await prisma.eventRoom.create({ data: { eventId, name: 'Strategy Room B' } });
    room2Id = r2.id;

    await prisma.coordinatorAssignment.create({ data: { roomId: room1Id, userId: coord1Id } });
    await prisma.coordinatorAssignment.create({ data: { roomId: room2Id, userId: coord2Id } });

    const round1 = await prisma.round.create({
      data: {
        roomId: room1Id,
        roundNumber: 1,
        title: 'Preliminary Round',
        status: RoundStatus.DRAFT,
        scheduledReleaseUtc: new Date(),
        deadlineUtc: new Date(Date.now() + 3600000),
        weight: new Decimal('1.00'),
        requiredJudgeCount: 2,
      },
    });
    round1Id = round1.id;

    const round2 = await prisma.round.create({
      data: {
        roomId: room1Id,
        roundNumber: 2,
        title: 'Championship Round',
        status: RoundStatus.DRAFT,
        scheduledReleaseUtc: new Date(Date.now() + 7200000),
        deadlineUtc: new Date(Date.now() + 10800000),
        weight: new Decimal('2.00'), // 2x weight for championship round
        requiredJudgeCount: 1,
      },
    });
    round2Id = round2.id;

    // 3. Teams in Room 1
    const t1 = await prisma.team.create({ data: { roomId: room1Id, teamCode: 'TEAM-01', teamName: 'Alpha Analytics' } });
    team1Id = t1.id;
    const t2 = await prisma.team.create({ data: { roomId: room1Id, teamCode: 'TEAM-02', teamName: 'Beta Beta' } });
    team2Id = t2.id;
    const t3 = await prisma.team.create({ data: { roomId: room1Id, teamCode: 'TEAM-03', teamName: 'Gamma Group' } });
    team3Id = t3.id;
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  describe('Part 1: PD-04 Individual Judge Credentials & Staffing', () => {
    let judge1Id: string;
    let judge2Id: string;
    let judge3Id: string;
    let judge1TempPass: string;

    it('1. Admin creates individual judge accounts with unique secure temporary credentials', async () => {
      // Coordinator or Participant cannot create judge accounts
      await expect(
        AdminDAL.createJudgeAccount(coordRoom1Ctx, {
          username: 'judge1@test.com',
          fullName: 'Dr. Jane Smith',
        })
      ).rejects.toThrow(/Forbidden|Access denied|Unauthorized/i);

      // Admin creates Judge 1
      const res1 = await AdminDAL.createJudgeAccount(adminCtx, {
        username: 'judge1@test.com',
        fullName: 'Dr. Jane Smith',
      });
      judge1Id = res1.id;
      judge1TempPass = res1.temporaryPassword;

      expect(res1.role).toBe(Role.JUDGE);
      expect(res1.username).toBe('judge1@test.com');
      expect(judge1TempPass).toBeDefined();
      expect(judge1TempPass.length).toBeGreaterThanOrEqual(8);

      // Zero plaintext is stored in the database
      const dbUser1 = await prisma.user.findUniqueOrThrow({ where: { id: judge1Id } });
      expect(dbUser1.passwordHash).not.toBe(judge1TempPass);
      expect(dbUser1.passwordHash.startsWith('$scrypt$')).toBe(true);

      // Verify that the generated temporary password passes cryptographic scrypt authentication
      const verified = await CredentialService.verifyPassword(judge1TempPass, dbUser1.passwordHash);
      expect(verified).toBe(true);

      // Admin creates Judge 2 & Judge 3
      const res2 = await AdminDAL.createJudgeAccount(adminCtx, {
        username: 'judge2@test.com',
        fullName: 'Prof. Alan Turing',
      });
      judge2Id = res2.id;

      const res3 = await AdminDAL.createJudgeAccount(adminCtx, {
        username: 'judge3@test.com',
        fullName: 'Dr. Grace Hopper',
      });
      judge3Id = res3.id;

      // Duplicate username is rejected
      await expect(
        AdminDAL.createJudgeAccount(adminCtx, {
          username: 'judge1@test.com',
          fullName: 'Duplicate Judge',
        })
      ).rejects.toThrow(/already exists/i);
    });

    it('2. Admin resets judge password, returning a new temporary credential and revoking active sessions', async () => {
      // Create an active session for Judge 1
      await prisma.session.create({
        data: {
          id: 'session-j1-active',
          userId: judge1Id,
          tokenHash: 'tokenhash123',
          ipAddress: '127.0.0.1',
          userAgent: 'vitest',
          expiresAtUtc: new Date(Date.now() + 3600000),
        },
      });

      // Reset password
      const resetRes = await AdminDAL.resetJudgePassword(adminCtx, {
        userId: judge1Id,
      });

      expect(resetRes.temporaryPassword).toBeDefined();
      expect(resetRes.temporaryPassword).not.toBe(judge1TempPass);

      // Active sessions were revoked
      const remainingSessions = await prisma.session.count({ where: { userId: judge1Id } });
      expect(remainingSessions).toBe(0);

      // Stored hash is updated and matches new temporary password
      const updatedUser = await prisma.user.findUniqueOrThrow({ where: { id: judge1Id } });
      const verifyNew = await CredentialService.verifyPassword(resetRes.temporaryPassword, updatedUser.passwordHash);
      expect(verifyNew).toBe(true);
      const verifyOld = await CredentialService.verifyPassword(judge1TempPass, updatedUser.passwordHash);
      expect(verifyOld).toBe(false);
    });

    it('3. Judge staffing: Admin and Room Coordinators assign judges to rounds and teams with room scoping', async () => {
      // Coordinator 2 (Room 2) cannot assign judges to Round 1 (Room 1)
      await expect(
        AdminDAL.assignJudgeToRound(coordRoom2Ctx, {
          roundId: round1Id,
          judgeId: judge1Id,
        })
      ).rejects.toThrow(/Coordinator is not assigned to this event room/i);

      // Non-judge cannot be assigned as judge
      await expect(
        AdminDAL.assignJudgeToRound(adminCtx, {
          roundId: round1Id,
          judgeId: coord1Id,
        })
      ).rejects.toThrow(/JUDGE role/i);

      // Coordinator 1 assigns Judge 1 and Judge 2 to Round 1 with weights
      const assign1 = await AdminDAL.assignJudgeToRound(coordRoom1Ctx, {
        roundId: round1Id,
        judgeId: judge1Id,
        weight: 1.0,
      });
      expect(assign1.teamsAssignedCount).toBe(3); // All 3 teams in room 1
      expect(assign1.weight).toBe(1.0);

      const assign2 = await AdminDAL.assignJudgeToRound(coordRoom1Ctx, {
        roundId: round1Id,
        judgeId: judge2Id,
        weight: 2.0, // Judge 2 has 2x weight
      });
      expect(assign2.weight).toBe(2.0);

      // Coordinator 1 replaces Judge 2 with Judge 3 before judging begins
      const replaceRes = await AdminDAL.replaceJudgeAssignment(coordRoom1Ctx, {
        assignmentId: assign2.assignmentId,
        newJudgeId: judge3Id,
      });
      expect(replaceRes.newJudgeName).toBe('Dr. Grace Hopper');
      expect(replaceRes.recusedOldJudge).toBe(false); // Clean delete because no evaluations submitted yet

      // Old assignment removed
      const oldCheck = await prisma.judgeAssignment.findUnique({ where: { id: assign2.assignmentId } });
      expect(oldCheck).toBeNull();

      // Re-assign Judge 2 as well so we have Judge 1 and Judge 2 for the round
      await AdminDAL.assignJudgeToRound(coordRoom1Ctx, {
        roundId: round1Id,
        judgeId: judge2Id,
        weight: 1.0,
      });
    });
  });

  describe('Part 2: PD-03 Configurable Rubrics, Criteria & Tie-Breaking Policies', () => {
    it('4. Coordinators and Admins configure named rubrics with criteria validation and room scoping', async () => {
      // Coordinator 2 cannot configure scoring for Round 1
      await expect(
        ScoringConfigDAL.createScoringRule(coordRoom2Ctx, {
          roundId: round1Id,
          rubricName: 'Executive Presentation Rubric',
          criterionAggregation: CriterionAggregationType.WEIGHTED_AVERAGE,
          judgeAggregation: JudgeAggregationType.AVERAGE,
          criteria: [{ name: 'Content', maxMarks: 50, weight: 1.0 }],
        })
      ).rejects.toThrow(/Coordinator is not assigned to this event room/i);

      // Rejects empty criteria
      await expect(
        ScoringConfigDAL.createScoringRule(coordRoom1Ctx, {
          roundId: round1Id,
          criteria: [],
        })
      ).rejects.toThrow(/At least one evaluation criterion is required/i);

      // Rejects negative criterion weight
      await expect(
        ScoringConfigDAL.createScoringRule(coordRoom1Ctx, {
          roundId: round1Id,
          criteria: [{ name: 'Content', maxMarks: 50, weight: -1.0 }],
        })
      ).rejects.toThrow(/weight cannot be negative/i);

      // Rejects zero or negative maxMarks
      await expect(
        ScoringConfigDAL.createScoringRule(coordRoom1Ctx, {
          roundId: round1Id,
          criteria: [{ name: 'Content', maxMarks: 0, weight: 1.0 }],
        })
      ).rejects.toThrow(/maxMarks > 0/i);

      // Successful creation of custom rubric by Coordinator 1
      const rule = await ScoringConfigDAL.createScoringRule(coordRoom1Ctx, {
        roundId: round1Id,
        rubricName: 'Case Competition Technical Rubric',
        criterionAggregation: CriterionAggregationType.WEIGHTED_AVERAGE,
        judgeAggregation: JudgeAggregationType.AVERAGE,
        tieBreakerPolicy: TieBreakerPolicy.STANDARD_COMPETITION,
        requiredJudgeCount: 2,
        criteria: [
          { name: 'Financial Modeling', description: 'Accuracy and depth of financial models', maxMarks: 50, weight: 2.0, orderIndex: 1 },
          { name: 'Strategic Vision', description: 'Viability and risk assessment', maxMarks: 50, weight: 1.0, orderIndex: 2 },
        ],
      });

      expect(rule.rubricName).toBe('Case Competition Technical Rubric');
      expect(rule.criterionAggregation).toBe(CriterionAggregationType.WEIGHTED_AVERAGE);
      expect(rule.criteria.length).toBe(2);
      expect(rule.requiredJudgeCount).toBe(2);
      expect(rule.isActive).toBe(true);

      // Verify Round.requiredJudgeCount is synchronized
      const updatedRound = await prisma.round.findUniqueOrThrow({ where: { id: round1Id } });
      expect(updatedRound.requiredJudgeCount).toBe(2);
    });

    it('5. Engine verifies all criterion aggregation formulas (SUM, AVERAGE, WEIGHTED_AVERAGE)', () => {
      const criteriaDefinitions = [
        { id: 'c1', name: 'Crit 1', maxMarks: 50, weight: 2.0 },
        { id: 'c2', name: 'Crit 2', maxMarks: 50, weight: 1.0 },
      ];
      const criteriaScores = [
        { criterionId: 'c1', scoreAwarded: 40 },
        { criterionId: 'c2', scoreAwarded: 30 },
      ];

      // 1. SUM: 40 + 30 = 70.00
      const sumResult = ScoringEngine.aggregateCriterionScores(
        criteriaScores,
        criteriaDefinitions,
        CriterionAggregationType.SUM,
        2
      );
      expect(sumResult).toBe(70.00);

      // 2. AVERAGE: (40 + 30) / 2 = 35.00
      const avgResult = ScoringEngine.aggregateCriterionScores(
        criteriaScores,
        criteriaDefinitions,
        CriterionAggregationType.AVERAGE,
        2
      );
      expect(avgResult).toBe(35.00);

      // 3. WEIGHTED_AVERAGE: (40*2 + 30*1) / (2 + 1) = 110 / 3 = 36.666... -> 36.67
      const weightedAvgResult = ScoringEngine.aggregateCriterionScores(
        criteriaScores,
        criteriaDefinitions,
        CriterionAggregationType.WEIGHTED_AVERAGE,
        2
      );
      expect(weightedAvgResult).toBe(36.67);
    });

    it('6. Engine verifies all judge aggregation formulas (SUM, AVERAGE, WEIGHTED_AVERAGE, TRIMMED_MEAN)', () => {
      const judgeScores = [
        { judgeId: 'j1', score: 80, weight: 1.0 },
        { judgeId: 'j2', score: 90, weight: 2.0 },
      ];

      // 1. SUM: 80 + 90 = 170.00
      const sum = ScoringEngine.aggregateJudgeScores(judgeScores, JudgeAggregationType.SUM, 2);
      expect(sum.finalScore).toBe(170.00);

      // 2. AVERAGE: (80 + 90) / 2 = 85.00
      const avg = ScoringEngine.aggregateJudgeScores(judgeScores, JudgeAggregationType.AVERAGE, 2);
      expect(avg.finalScore).toBe(85.00);

      // 3. WEIGHTED_AVERAGE: (80*1 + 90*2) / 3 = 260 / 3 = 86.67
      const weighted = ScoringEngine.aggregateJudgeScores(judgeScores, JudgeAggregationType.WEIGHTED_AVERAGE, 2);
      expect(weighted.finalScore).toBe(86.67);

      // 4. TRIMMED_MEAN with 10 judges: trims bottom 10% (1) and top 10% (1)
      const tenJudges = [
        { judgeId: 'j01', score: 10 }, // Outlier low -> trimmed
        { judgeId: 'j02', score: 80 },
        { judgeId: 'j03', score: 82 },
        { judgeId: 'j04', score: 84 },
        { judgeId: 'j05', score: 85 },
        { judgeId: 'j06', score: 85 },
        { judgeId: 'j07', score: 86 },
        { judgeId: 'j08', score: 88 },
        { judgeId: 'j09', score: 90 },
        { judgeId: 'j10', score: 100 }, // Outlier high -> trimmed
      ];
      const trimmed = ScoringEngine.aggregateJudgeScores(tenJudges, JudgeAggregationType.TRIMMED_MEAN, 2);
      // Remaining 8 judges: 80 + 82 + 84 + 85 + 85 + 86 + 88 + 90 = 680. Mean = 680 / 8 = 85.00
      expect(trimmed.finalScore).toBe(85.00);
      expect(trimmed.trimmedJudgeIds.has('j01')).toBe(true);
      expect(trimmed.trimmedJudgeIds.has('j10')).toBe(true);
    });

    it('7. Tie-breaking policies: STANDARD_COMPETITION (1224) vs DENSE (1223) vs CRITERION_PRIORITY vs ALPHABETICAL_STRICT', () => {
      const mockRankings = [
        { teamId: 't1', teamCode: 'TEAM-B', teamName: 'B', submissionVersionId: 's1', evaluationsCount: 2, judgeScores: [], finalScore: 90.00, rank: 0, criterionAverageScores: { crit_priority: 45 } },
        { teamId: 't2', teamCode: 'TEAM-A', teamName: 'A', submissionVersionId: 's2', evaluationsCount: 2, judgeScores: [], finalScore: 90.00, rank: 0, criterionAverageScores: { crit_priority: 48 } },
        { teamId: 't3', teamCode: 'TEAM-C', teamName: 'C', submissionVersionId: 's3', evaluationsCount: 2, judgeScores: [], finalScore: 80.00, rank: 0, criterionAverageScores: { crit_priority: 40 } },
      ];

      // Policy 1: STANDARD_COMPETITION (1, 1, 3)
      const standard = ScoringEngine.applyTieBreakerAndRanks(
        JSON.parse(JSON.stringify(mockRankings)),
        TieBreakerPolicy.STANDARD_COMPETITION
      );
      expect(standard[0].rank).toBe(1);
      expect(standard[1].rank).toBe(1);
      expect(standard[1].isTied).toBe(true);
      expect(standard[2].rank).toBe(3); // Skips rank 2

      // Policy 2: DENSE (1, 1, 2)
      const dense = ScoringEngine.applyTieBreakerAndRanks(
        JSON.parse(JSON.stringify(mockRankings)),
        TieBreakerPolicy.DENSE
      );
      expect(dense[0].rank).toBe(1);
      expect(dense[1].rank).toBe(1);
      expect(dense[2].rank).toBe(2); // No skip

      // Policy 3: CRITERION_PRIORITY (TEAM-A has 48 > TEAM-B 45 -> TEAM-A rank 1, TEAM-B rank 2)
      const priority = ScoringEngine.applyTieBreakerAndRanks(
        JSON.parse(JSON.stringify(mockRankings)),
        TieBreakerPolicy.CRITERION_PRIORITY,
        'crit_priority'
      );
      expect(priority[0].teamCode).toBe('TEAM-A');
      expect(priority[0].rank).toBe(1);
      expect(priority[1].teamCode).toBe('TEAM-B');
      expect(priority[1].rank).toBe(2);
      expect(priority[0].tieBreakReason).toMatch(/Resolved by priority criterion/i);

      // Policy 4: ALPHABETICAL_STRICT (TEAM-A precedes TEAM-B -> rank 1, rank 2, rank 3)
      const alpha = ScoringEngine.applyTieBreakerAndRanks(
        JSON.parse(JSON.stringify(mockRankings)),
        TieBreakerPolicy.ALPHABETICAL_STRICT
      );
      expect(alpha[0].teamCode).toBe('TEAM-A');
      expect(alpha[0].rank).toBe(1);
      expect(alpha[1].teamCode).toBe('TEAM-B');
      expect(alpha[1].rank).toBe(2);
      expect(alpha[2].rank).toBe(3);
    });

    it('8. Immutability: Scoring rules are frozen once round transitions out of DRAFT or evaluations exist', async () => {
      // Transition round 2 to RELEASED
      await prisma.round.update({
        where: { id: round2Id },
        data: { status: RoundStatus.RELEASED },
      });

      // Attempting to create a scoring rule in RELEASED round must fail
      await expect(
        ScoringConfigDAL.createScoringRule(coordRoom1Ctx, {
          roundId: round2Id,
          rubricName: 'Too Late Rubric',
          criteria: [{ name: 'Criterion 1', maxMarks: 50 }],
        })
      ).rejects.toThrow(/Scoring configuration is frozen/i);
    });
  });

  describe('Part 3: Publication Quorum & Multi-Round Cumulative Standings', () => {
    let sub1Id: string;
    let sub2Id: string;
    let judge1User: any;
    let judge2User: any;
    let activeRule: any;

    beforeAll(async () => {
      // Look up judges and active scoring rule
      judge1User = await prisma.user.findUniqueOrThrow({ where: { username: 'judge1@test.com' } });
      judge2User = await prisma.user.findUniqueOrThrow({ where: { username: 'judge2@test.com' } });

      const config = await ScoringConfigDAL.getScoringConfiguration(adminCtx, round1Id);
      activeRule = config.activeRule;

      // Create submissions for Team 1 and Team 2 in Round 1
      const s1 = await prisma.teamSubmission.create({ data: { roomId: room1Id, roundId: round1Id, teamId: team1Id } });
      const att1 = await prisma.uploadAttempt.create({
        data: {
          submissionId: s1.id,
          quarantineKey: 'q/r1-t1.bin',
          expectedMimeType: 'application/pdf',
          maxBytes: BigInt(50000000),
          clientIp: '127.0.0.1',
          expiresAtUtc: new Date(Date.now() + 3600000),
        },
      });
      const sv1 = await prisma.submissionVersion.create({
        data: {
          submissionId: s1.id,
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
      await prisma.teamSubmission.update({ where: { id: s1.id }, data: { currentVersionId: sv1.id } });
      sub1Id = sv1.id;

      const s2 = await prisma.teamSubmission.create({ data: { roomId: room1Id, roundId: round1Id, teamId: team2Id } });
      const att2 = await prisma.uploadAttempt.create({
        data: {
          submissionId: s2.id,
          quarantineKey: 'q/r1-t2.bin',
          expectedMimeType: 'application/pdf',
          maxBytes: BigInt(50000000),
          clientIp: '127.0.0.1',
          expiresAtUtc: new Date(Date.now() + 3600000),
        },
      });
      const sv2 = await prisma.submissionVersion.create({
        data: {
          submissionId: s2.id,
          uploadAttemptId: att2.id,
          versionNumber: 1,
          acceptedObjectKey: 'acc/r1-t2.pdf',
          acceptedVersionId: 'v2',
          fileName: 'r1-t2.pdf',
          fileSizeBytes: BigInt(1024),
          mimeType: 'application/pdf',
          checksumSha256: 'sha-r1-t2',
          status: SubmissionVersionStatus.ACCEPTED,
          submittedAtUtc: new Date(),
        },
      });
      await prisma.teamSubmission.update({ where: { id: s2.id }, data: { currentVersionId: sv2.id } });
      sub2Id = sv2.id;
    });

    it('9. Publication Quorum Enforcement: Official publication is blocked if evaluations < requiredJudgeCount', async () => {
      // Judge 1 context
      const j1Ctx: SessionContext = {
        user: { id: judge1User.id, username: judge1User.username, role: judge1User.role, fullName: judge1User.fullName, isActive: true },
        session: { id: 's_j1_eval', userId: judge1User.id, expiresAtUtc: new Date(Date.now() + 3600000), ipAddress: '10.0.0.6', userAgent: 'test-agent' },
      };

      // Judge 1 evaluates Team 1 only (evaluationsCount = 1, requiredJudgeCount = 2)
      const sheet1 = await EvaluationDAL.getAuthorizedEvaluationSheet(j1Ctx, team1Id, round1Id);
      await EvaluationDAL.submitEvaluation(j1Ctx, {
        evaluationId: sheet1.evaluationId!,
        teamId: team1Id,
        scores: [
          { criterionId: activeRule.criteria[0].id, scoreAwarded: 45 },
          { criterionId: activeRule.criteria[1].id, scoreAwarded: 40 },
        ],
        feedback: 'Solid analysis',
      });

      // Create draft publication
      const draft = await PublicationDAL.createDraftPublication(coordRoom1Ctx, round1Id);
      expect(draft.status).toBe('DRAFT');

      // Attempting to verify or publish MUST throw Insufficient judge evaluations error
      await expect(
        PublicationDAL.verifyPublication(coordRoom1Ctx, draft.publicationId)
      ).rejects.toThrow(/Insufficient judge evaluations for publication/i);

      // Now Judge 2 also evaluates Team 1, and both Judge 1 and Judge 2 evaluate Team 2
      const j2Ctx: SessionContext = {
        user: { id: judge2User.id, username: judge2User.username, role: judge2User.role, fullName: judge2User.fullName, isActive: true },
        session: { id: 's_j2_eval', userId: judge2User.id, expiresAtUtc: new Date(Date.now() + 3600000), ipAddress: '10.0.0.7', userAgent: 'test-agent' },
      };

      // Judge 2 evaluates Team 1
      const sheet1J2 = await EvaluationDAL.getAuthorizedEvaluationSheet(j2Ctx, team1Id, round1Id);
      await EvaluationDAL.submitEvaluation(j2Ctx, {
        evaluationId: sheet1J2.evaluationId!,
        teamId: team1Id,
        scores: [
          { criterionId: activeRule.criteria[0].id, scoreAwarded: 48 },
          { criterionId: activeRule.criteria[1].id, scoreAwarded: 42 },
        ],
      });

      // Judge 1 evaluates Team 2
      const sheet2J1 = await EvaluationDAL.getAuthorizedEvaluationSheet(j1Ctx, team2Id, round1Id);
      await EvaluationDAL.submitEvaluation(j1Ctx, {
        evaluationId: sheet2J1.evaluationId!,
        teamId: team2Id,
        scores: [
          { criterionId: activeRule.criteria[0].id, scoreAwarded: 40 },
          { criterionId: activeRule.criteria[1].id, scoreAwarded: 35 },
        ],
      });

      // Judge 2 evaluates Team 2
      const sheet2J2 = await EvaluationDAL.getAuthorizedEvaluationSheet(j2Ctx, team2Id, round1Id);
      await EvaluationDAL.submitEvaluation(j2Ctx, {
        evaluationId: sheet2J2.evaluationId!,
        teamId: team2Id,
        scores: [
          { criterionId: activeRule.criteria[0].id, scoreAwarded: 42 },
          { criterionId: activeRule.criteria[1].id, scoreAwarded: 38 },
        ],
      });

      // Create fresh draft publication with all quorum requirements satisfied (2 evaluations per team)
      const draft2 = await PublicationDAL.createDraftPublication(coordRoom1Ctx, round1Id);
      expect(draft2.revisionNumber).toBe(2);

      // Verification succeeds
      const verified = await PublicationDAL.verifyPublication(coordRoom1Ctx, draft2.publicationId);
      expect(verified.status).toBe('VERIFIED');

      // Final publication by Admin 2 (dual control) succeeds
      const published = await PublicationDAL.publishResults(admin2Ctx, draft2.publicationId);
      expect(published.status).toBe('PUBLISHED');
      expect(published.publishedBy).toBe('Admin Two RR03');
    });

    it('10. Multi-Round Cumulative Scoring: Aggregates team scores across rounds with round-wise weightages', async () => {
      // Calculate cumulative room snapshot across Round 1 (weight 1.0) and Round 2 (weight 2.0)
      const cumulative = await ScoringEngine.calculateCumulativeRoomSnapshot(room1Id);

      expect(cumulative.roomId).toBe(room1Id);
      expect(cumulative.rankings.length).toBeGreaterThan(0);

      const t1Standing = cumulative.rankings.find((r) => r.teamId === team1Id);
      expect(t1Standing).toBeDefined();
      expect(t1Standing?.roundScores.length).toBeGreaterThanOrEqual(1);
      expect(t1Standing?.rank).toBe(1); // Team 1 has highest score
    });

    it('11. Cryptographic Audit Chain records scoring rule configuration, judge creation, and staffing events', async () => {
      const allAudits = await prisma.auditLog.findMany({
        orderBy: { sequenceNumber: 'asc' },
      });

      expect(allAudits.length).toBeGreaterThanOrEqual(5);

      const actions = new Set(allAudits.map((a) => a.action));
      expect(actions.has('CREATE_JUDGE_ACCOUNT')).toBe(true);
      expect(actions.has('RESET_JUDGE_PASSWORD')).toBe(true);
      expect(actions.has('ASSIGN_JUDGE_TO_ROUND')).toBe(true);
      expect(actions.has('CREATE_SCORING_RULE')).toBe(true);
      expect(actions.has('PUBLISH_RESULTS') || actions.has('CORRECT_PUBLISHED_RESULTS')).toBe(true);

      // Verify cryptographic link across entire sequence
      for (let i = 1; i < allAudits.length; i++) {
        expect(allAudits[i].sequenceNumber).toBe(allAudits[i - 1].sequenceNumber + 1n);
        expect(allAudits[i].previousLogHash).toBe(allAudits[i - 1].entryHash);
      }
    });

    it('12. Quorum divergence prevention: Modifying requiredJudgeCount is strictly blocked once round leaves DRAFT or evaluations exist', async () => {
      // Round 1 has evaluations and was released. Attempting to change requiredJudgeCount must fail with ConflictError.
      await expect(
        ScoringConfigDAL.configureRoundScoring(coordRoom1Ctx, round1Id, {
          requiredJudgeCount: 5,
        })
      ).rejects.toThrow(/Cannot alter required judge quorum/i);

      // Verify that getScoringConfiguration returns the activeRule requiredJudgeCount
      const config = await ScoringConfigDAL.getScoringConfiguration(adminCtx, round1Id);
      expect(config.requiredJudgeCount).toBe(2);
      expect(config.activeRule?.requiredJudgeCount).toBe(2);
    });

    it('13. Judge staffing listings: Admin and Room Coordinators can list judges and round judge assignments', async () => {
      const judges = await AdminDAL.listJudges(coordRoom1Ctx);
      expect(judges.length).toBeGreaterThanOrEqual(2);
      expect(judges.some((j) => j.id === judge1User.id)).toBe(true);

      const assignments = await AdminDAL.listRoundJudgeAssignments(coordRoom1Ctx, round1Id);
      expect(assignments.length).toBeGreaterThanOrEqual(1);
      const j1Assignment = assignments.find((a) => a.judgeId === judge1User.id);
      expect(j1Assignment).toBeDefined();
      expect(j1Assignment?.teamAssignments.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe('Part 4: Quorum Correctness, Authorization & Release Gate Regressions (RR-03 Audit)', () => {
    let auditRoundId: string;
    let auditTeamId: string;
    let auditJudge1: any;
    let auditJudge2: any;
    let auditJudge3: any;
    let auditJ1Ctx: SessionContext;
    let auditJ2Ctx: SessionContext;
    let auditJ3Ctx: SessionContext;
    let auditRuleId: string;
    let crit1Id: string;
    let crit2Id: string;

    beforeAll(async () => {
      // 1. Create a dedicated round for quorum regression tests
      const r3 = await prisma.round.create({
        data: {
          roomId: room1Id,
          roundNumber: 3,
          title: 'Audit Quorum Round',
          status: RoundStatus.DRAFT,
          scheduledReleaseUtc: new Date(),
          deadlineUtc: new Date(Date.now() + 3600000),
          weight: new Decimal('1.00'),
          requiredJudgeCount: 2,
        },
      });
      auditRoundId = r3.id;

      // 2. Create team
      const tAudit = await prisma.team.create({
        data: { roomId: room1Id, teamCode: 'AUDIT-01', teamName: 'Audit Team Quorum' },
      });
      auditTeamId = tAudit.id;

      // 3. Create 3 distinct judges
      const j1 = await AdminDAL.createJudgeAccount(adminCtx, {
        username: 'audit_judge1@test.com',
        fullName: 'Judge Distinct One',
      });
      auditJudge1 = j1;
      auditJ1Ctx = {
        user: { id: j1.id, username: j1.username, role: j1.role, fullName: j1.fullName, isActive: true },
        session: { id: 's_aj1', userId: j1.id, expiresAtUtc: new Date(Date.now() + 3600000), ipAddress: '10.0.0.8', userAgent: 'test-agent' },
      };

      const j2 = await AdminDAL.createJudgeAccount(adminCtx, {
        username: 'audit_judge2@test.com',
        fullName: 'Judge Distinct Two',
      });
      auditJudge2 = j2;
      auditJ2Ctx = {
        user: { id: j2.id, username: j2.username, role: j2.role, fullName: j2.fullName, isActive: true },
        session: { id: 's_aj2', userId: j2.id, expiresAtUtc: new Date(Date.now() + 3600000), ipAddress: '10.0.0.9', userAgent: 'test-agent' },
      };

      const j3 = await AdminDAL.createJudgeAccount(adminCtx, {
        username: 'audit_judge3@test.com',
        fullName: 'Judge Distinct Three',
      });
      auditJudge3 = j3;
      auditJ3Ctx = {
        user: { id: j3.id, username: j3.username, role: j3.role, fullName: j3.fullName, isActive: true },
        session: { id: 's_aj3', userId: j3.id, expiresAtUtc: new Date(Date.now() + 3600000), ipAddress: '10.0.0.10', userAgent: 'test-agent' },
      };

      // 4. Configure Scoring Rule with requiredJudgeCount: 2
      const rule = await ScoringConfigDAL.createScoringRule(coordRoom1Ctx, {
        roundId: auditRoundId,
        rubricName: 'Audit Rubric',
        requiredJudgeCount: 2,
        criteria: [
          { name: 'Technical Depth', maxMarks: 50, orderIndex: 1 },
          { name: 'Execution Clarity', maxMarks: 50, orderIndex: 2 },
        ],
      });
      auditRuleId = rule.id;
      crit1Id = rule.criteria[0].id;
      crit2Id = rule.criteria[1].id;

      // 5. Create TeamSubmission and accepted SubmissionVersion
      const sub = await prisma.teamSubmission.create({
        data: { roomId: room1Id, roundId: auditRoundId, teamId: auditTeamId },
      });
      const att = await prisma.uploadAttempt.create({
        data: {
          submissionId: sub.id,
          quarantineKey: 'q/audit-t1.bin',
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
          acceptedObjectKey: 'acc/audit-t1.pdf',
          acceptedVersionId: 'v1',
          fileName: 'audit-t1.pdf',
          fileSizeBytes: BigInt(2048),
          mimeType: 'application/pdf',
          checksumSha256: 'sha-audit-t1',
          status: SubmissionVersionStatus.ACCEPTED,
          submittedAtUtc: new Date(),
        },
      });
      await prisma.teamSubmission.update({
        where: { id: sub.id },
        data: { currentVersionId: sv.id },
      });

      // 6. Assign Judge 1 and Judge 2 to Round and Team
      await AdminDAL.assignJudgeToRound(coordRoom1Ctx, {
        roundId: auditRoundId,
        judgeId: auditJudge1.id,
        teamIds: [auditTeamId],
      });
      await AdminDAL.assignJudgeToRound(coordRoom1Ctx, {
        roundId: auditRoundId,
        judgeId: auditJudge2.id,
        teamIds: [auditTeamId],
      });
    });

    it('14. Quorum Enforcement: Single judge with multiple criterion scores counts as exactly 1 judge and blocks publication', async () => {
      // Judge 1 submits evaluation with both criteria scores
      const sheet = await EvaluationDAL.getAuthorizedEvaluationSheet(auditJ1Ctx, auditTeamId, auditRoundId);
      await EvaluationDAL.submitEvaluation(auditJ1Ctx, {
        evaluationId: sheet.evaluationId!,
        teamId: auditTeamId,
        scores: [
          { criterionId: crit1Id, scoreAwarded: 40 },
          { criterionId: crit2Id, scoreAwarded: 45 },
        ],
        feedback: 'Good work',
      });

      // Calculate snapshot
      const snap = await ScoringEngine.calculateRoundSnapshot(auditRoundId);
      expect(snap.rankings.length).toBe(1);
      const teamRank = snap.rankings[0];
      // Evaluations count MUST be 1 (distinct judges), NOT 2 (criterion score count)
      expect(teamRank.evaluationsCount).toBe(1);
      expect(teamRank.hasRequiredEvaluations).toBe(false);

      // Draft publication created
      const draft = await PublicationDAL.createDraftPublication(coordRoom1Ctx, auditRoundId);

      // Verification MUST fail because 1 < 2 required judges
      await expect(
        PublicationDAL.verifyPublication(coordRoom1Ctx, draft.publicationId)
      ).rejects.toThrow(/Insufficient judge evaluations for publication/i);
    });

    it('15. Quorum Satisfaction: Publication succeeds when distinct qualifying judges reach quorum', async () => {
      // Judge 2 submits evaluation
      const sheet2 = await EvaluationDAL.getAuthorizedEvaluationSheet(auditJ2Ctx, auditTeamId, auditRoundId);
      await EvaluationDAL.submitEvaluation(auditJ2Ctx, {
        evaluationId: sheet2.evaluationId!,
        teamId: auditTeamId,
        scores: [
          { criterionId: crit1Id, scoreAwarded: 42 },
          { criterionId: crit2Id, scoreAwarded: 48 },
        ],
        feedback: 'Excellent work',
      });

      const snap = await ScoringEngine.calculateRoundSnapshot(auditRoundId);
      expect(snap.rankings[0].evaluationsCount).toBe(2);
      expect(snap.rankings[0].hasRequiredEvaluations).toBe(true);

      const draft2 = await PublicationDAL.createDraftPublication(coordRoom1Ctx, auditRoundId);
      const verified = await PublicationDAL.verifyPublication(coordRoom1Ctx, draft2.publicationId);
      expect(verified.status).toBe('VERIFIED');

      // Final publication by Admin 2 succeeds
      const published = await PublicationDAL.publishResults(admin2Ctx, draft2.publicationId);
      expect(published.status).toBe('PUBLISHED');
    });

    it('16. Ineligible evaluations: Recused judge evaluation is excluded and blocks verification of new draft', async () => {
      // Find Judge 2 assignment
      const jta2 = await prisma.judgeTeamAssignment.findFirstOrThrow({
        where: { teamId: auditTeamId, judgeAssignment: { judgeId: auditJudge2.id } },
      });

      // Recuse Judge 2
      await prisma.judgeTeamAssignment.update({
        where: { id: jta2.id },
        data: { status: JudgeAssignmentStatus.RECUSED },
      });

      // Fresh snapshot should drop back to 1 active evaluation
      const freshSnap = await ScoringEngine.calculateRoundSnapshot(auditRoundId);
      expect(freshSnap.rankings[0].evaluationsCount).toBe(1);
      expect(freshSnap.rankings[0].hasRequiredEvaluations).toBe(false);

      // Create draft 3 with only 1 active evaluation
      const draft3 = await PublicationDAL.createDraftPublication(coordRoom1Ctx, auditRoundId);
      await expect(
        PublicationDAL.verifyPublication(coordRoom1Ctx, draft3.publicationId)
      ).rejects.toThrow(/Insufficient judge evaluations for publication/i);

      // Restore Judge 2 active status for subsequent tests
      await prisma.judgeTeamAssignment.update({
        where: { id: jta2.id },
        data: { status: JudgeAssignmentStatus.ACTIVE },
      });
    });

    it('17. Judge Replacement: Outgoing judge evaluations do not improperly credit replacement judge', async () => {
      const ja1 = await prisma.judgeAssignment.findFirstOrThrow({
        where: { roundId: auditRoundId, judgeId: auditJudge1.id },
      });

      // Replace Judge 1 with Judge 3
      const replaceResult = await AdminDAL.replaceJudgeAssignment(coordRoom1Ctx, {
        assignmentId: ja1.id,
        newJudgeId: auditJudge3.id,
        reason: 'Emergency replacement',
      });
      expect(replaceResult.recusedOldJudge).toBe(true);

      // Check Judge 1 is RECUSED and Judge 3 is ACTIVE with 0 evaluations
      const snap = await ScoringEngine.calculateRoundSnapshot(auditRoundId);
      // Judge 1 evaluations are excluded (recused), Judge 2 evaluation is present (1 total)
      expect(snap.rankings[0].evaluationsCount).toBe(1);
      expect(snap.rankings[0].judgeScores.some((j: any) => j.judgeId === auditJudge3.id)).toBe(false);

      // Publication is blocked because Judge 3 has not evaluated
      const draft = await PublicationDAL.createDraftPublication(coordRoom1Ctx, auditRoundId);
      await expect(
        PublicationDAL.verifyPublication(coordRoom1Ctx, draft.publicationId)
      ).rejects.toThrow(/Insufficient judge evaluations for publication/i);
    });

    it('18. Quorum Staleness: Changing required quorum in DB invalidates previously drafted publication', async () => {
      // Create a draft with current quorum = 2
      const draft = await PublicationDAL.createDraftPublication(coordRoom1Ctx, auditRoundId);

      // Directly update ScoringRuleVersion.requiredJudgeCount in DB to simulate quorum change
      await prisma.scoringRuleVersion.update({
        where: { id: auditRuleId },
        data: { requiredJudgeCount: 3 },
      });
      await prisma.round.update({
        where: { id: auditRoundId },
        data: { requiredJudgeCount: 3 },
      });

      // Attempting to verify the stale draft MUST throw quorum changed error
      await expect(
        PublicationDAL.verifyPublication(coordRoom1Ctx, draft.publicationId)
      ).rejects.toThrow(/Publication contains stale results: required judge quorum has changed/i);

      // Restore to 2
      await prisma.scoringRuleVersion.update({
        where: { id: auditRuleId },
        data: { requiredJudgeCount: 2 },
      });
      await prisma.round.update({
        where: { id: auditRoundId },
        data: { requiredJudgeCount: 2 },
      });
    });

    it('19. Quorum Divergence Immunity: Math.max ensures higher requirement strictly prevails if DB fields diverge', async () => {
      // Diverge: Round.requiredJudgeCount = 3, ScoringRuleVersion.requiredJudgeCount = 2
      await prisma.round.update({
        where: { id: auditRoundId },
        data: { requiredJudgeCount: 3 },
      });
      await prisma.scoringRuleVersion.update({
        where: { id: auditRuleId },
        data: { requiredJudgeCount: 2 },
      });

      const snap = await ScoringEngine.calculateRoundSnapshot(auditRoundId);
      // Must resolve to 3 (the stricter maximum)
      expect(snap.requiredJudgeCount).toBe(3);

      // Re-synchronize back to 2
      await prisma.round.update({
        where: { id: auditRoundId },
        data: { requiredJudgeCount: 2 },
      });
    });

    it('20. Authorization & Scope: Cross-room operations and unauthorized roles fail safely', async () => {
      // Coordinator 2 (Room 2) cannot configure scoring in Room 1
      await expect(
        ScoringConfigDAL.configureRoundScoring(coordRoom2Ctx, auditRoundId, {
          requiredJudgeCount: 2,
        })
      ).rejects.toThrow(AuthorizationError);

      // Participant cannot configure scoring or create judge accounts
      await expect(
        ScoringConfigDAL.createScoringRule(participantCtx, {
          roundId: auditRoundId,
          criteria: [{ name: 'Test', maxMarks: 10 }],
        })
      ).rejects.toThrow(AuthorizationError);

      await expect(
        AdminDAL.createJudgeAccount(participantCtx, {
          username: 'hacker@test.com',
          fullName: 'Hacker',
        })
      ).rejects.toThrow(AuthorizationError);
    });

    it('21. Runtime Input Validation: Rejects invalid formulas, unknown tie-break policies, and invalid bounds', async () => {
      // Create dedicated draft round for input validation testing
      const valRound = await prisma.round.create({
        data: {
          roomId: room1Id,
          roundNumber: 99,
          title: 'Validation Round',
          status: RoundStatus.DRAFT,
          scheduledReleaseUtc: new Date(),
          deadlineUtc: new Date(Date.now() + 3600000),
          weight: new Decimal('1.00'),
          requiredJudgeCount: 1,
        },
      });

      // Invalid criterionAggregation string
      await expect(
        ScoringConfigDAL.createScoringRule(coordRoom1Ctx, {
          roundId: valRound.id,
          criterionAggregation: 'NON_EXISTENT_FORMULA' as any,
          criteria: [{ name: 'Test', maxMarks: 10 }],
        })
      ).rejects.toThrow(/Invalid criterion aggregation type/i);

      // Invalid tieBreakerPolicy string
      await expect(
        ScoringConfigDAL.createScoringRule(coordRoom1Ctx, {
          roundId: valRound.id,
          tieBreakerPolicy: 'UNKNOWN_POLICY' as any,
          criteria: [{ name: 'Test', maxMarks: 10 }],
        })
      ).rejects.toThrow(/Invalid tie-breaker policy/i);

      // Negative or fractional requiredJudgeCount
      await expect(
        ScoringConfigDAL.createScoringRule(coordRoom1Ctx, {
          roundId: valRound.id,
          requiredJudgeCount: 1.5 as any,
          criteria: [{ name: 'Test', maxMarks: 10 }],
        })
      ).rejects.toThrow(/requiredJudgeCount must be an integer between 1 and 100/i);

      // Negative weight in configureRoundScoring
      await expect(
        ScoringConfigDAL.configureRoundScoring(coordRoom1Ctx, valRound.id, {
          weight: -5,
        })
      ).rejects.toThrow(/Round weight must be a finite number between 0 and 100/i);
    });
  });
});
