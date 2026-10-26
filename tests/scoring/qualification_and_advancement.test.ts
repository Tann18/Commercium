import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { ScoringEngine } from '../../src/server/scoring/engine';
import { PublicationDAL } from '../../src/server/scoring/publication';
import { EvaluationDAL } from '../../src/server/dal/evaluation';
import { ScoringConfigDAL } from '../../src/server/dal/scoring-config';
import { AdminDAL } from '../../src/server/dal/admin';
import { QualificationEngine } from '../../src/server/scoring/qualification';
import { QualificationDAL } from '../../src/server/dal/qualification';
import { UploadReservationDAL } from '../../src/server/upload/reservation';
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
  SubmissionVersionStatus,
  CriterionAggregationType,
  JudgeAggregationType,
  TieBreakerPolicy,
  JudgeAssignmentStatus,
  AdvancementPolicyType,
  CutoffTiePolicy,
  QualificationDecisionStatus,
  TeamQualificationStatus,
  ResultPublicationStatus,
} from '@prisma/client';

describe('PD-06: Multi-Round Qualification, Elimination and Team Advancement', () => {
  let adminCtx: SessionContext;
  let admin2Ctx: SessionContext;
  let coordRoom1Ctx: SessionContext;
  let coordRoom2Ctx: SessionContext;
  let judge1Ctx: SessionContext;
  let partTeam1Ctx: SessionContext;
  let partTeam5Ctx: SessionContext;

  let eventId: string;
  let room1Id: string;
  let room2Id: string;
  let round1Id: string;
  let round2Id: string;
  let round3Id: string;

  let team1Id: string;
  let team2Id: string;
  let team3Id: string;
  let team4Id: string;
  let team5Id: string;

  let judge1Id: string;
  let judge2Id: string;
  let ruleVersionId: string;
  let crit1Id: string;
  let crit2Id: string;

  beforeAll(async () => {
    await truncateDatabase();

    // 1. Create Admins
    const a1 = await prisma.user.create({
      data: { username: 'adv_admin1@test.com', passwordHash: 'h', role: Role.ADMIN, fullName: 'Admin Principal' },
    });
    adminCtx = {
      user: { id: a1.id, username: a1.username, role: a1.role, fullName: a1.fullName, isActive: true },
      session: { id: 's_adv_a1', userId: a1.id, expiresAtUtc: new Date(Date.now() + 3600000), ipAddress: '10.0.0.1', userAgent: 'test-agent' },
    };

    const a2 = await prisma.user.create({
      data: { username: 'adv_admin2@test.com', passwordHash: 'h', role: Role.ADMIN, fullName: 'Admin Secondary' },
    });
    admin2Ctx = {
      user: { id: a2.id, username: a2.username, role: a2.role, fullName: a2.fullName, isActive: true },
      session: { id: 's_adv_a2', userId: a2.id, expiresAtUtc: new Date(Date.now() + 3600000), ipAddress: '10.0.0.2', userAgent: 'test-agent' },
    };

    // 2. Create Coordinators (2 per room for room activation invariant)
    const c1a = await prisma.user.create({
      data: { username: 'adv_c1a@test.com', passwordHash: 'h', role: Role.COORDINATOR, fullName: 'Coord 1A' },
    });
    const c1b = await prisma.user.create({
      data: { username: 'adv_c1b@test.com', passwordHash: 'h', role: Role.COORDINATOR, fullName: 'Coord 1B' },
    });
    const c2a = await prisma.user.create({
      data: { username: 'adv_c2a@test.com', passwordHash: 'h', role: Role.COORDINATOR, fullName: 'Coord 2A' },
    });
    const c2b = await prisma.user.create({
      data: { username: 'adv_c2b@test.com', passwordHash: 'h', role: Role.COORDINATOR, fullName: 'Coord 2B' },
    });

    coordRoom1Ctx = {
      user: { id: c1a.id, username: c1a.username, role: c1a.role, fullName: c1a.fullName, isActive: true },
      session: { id: 's_adv_c1a', userId: c1a.id, expiresAtUtc: new Date(Date.now() + 3600000), ipAddress: '10.0.0.3', userAgent: 'test-agent' },
    };
    coordRoom2Ctx = {
      user: { id: c2a.id, username: c2a.username, role: c2a.role, fullName: c2a.fullName, isActive: true },
      session: { id: 's_adv_c2a', userId: c2a.id, expiresAtUtc: new Date(Date.now() + 3600000), ipAddress: '10.0.0.4', userAgent: 'test-agent' },
    };

    // 3. Create Judges
    const j1 = await prisma.user.create({
      data: { username: 'adv_judge1@test.com', passwordHash: 'h', role: Role.JUDGE, fullName: 'Judge One' },
    });
    const j2 = await prisma.user.create({
      data: { username: 'adv_judge2@test.com', passwordHash: 'h', role: Role.JUDGE, fullName: 'Judge Two' },
    });
    judge1Id = j1.id;
    judge2Id = j2.id;
    judge1Ctx = {
      user: { id: j1.id, username: j1.username, role: j1.role, fullName: j1.fullName, isActive: true },
      session: { id: 's_adv_j1', userId: j1.id, expiresAtUtc: new Date(Date.now() + 3600000), ipAddress: '10.0.0.5', userAgent: 'test-agent' },
    };

    // 4. Create Participants
    const p1 = await prisma.user.create({
      data: { username: 'adv_p1@test.com', passwordHash: 'h', role: Role.PARTICIPANT, fullName: 'Participant 1' },
    });
    const p5 = await prisma.user.create({
      data: { username: 'adv_p5@test.com', passwordHash: 'h', role: Role.PARTICIPANT, fullName: 'Participant 5' },
    });
    partTeam1Ctx = {
      user: { id: p1.id, username: p1.username, role: p1.role, fullName: p1.fullName, isActive: true },
      session: { id: 's_adv_p1', userId: p1.id, expiresAtUtc: new Date(Date.now() + 3600000), ipAddress: '10.0.0.6', userAgent: 'test-agent' },
    };
    partTeam5Ctx = {
      user: { id: p5.id, username: p5.username, role: p5.role, fullName: p5.fullName, isActive: true },
      session: { id: 's_adv_p5', userId: p5.id, expiresAtUtc: new Date(Date.now() + 3600000), ipAddress: '10.0.0.7', userAgent: 'test-agent' },
    };

    // 5. Create Event & Rooms
    const event = await prisma.event.create({
      data: {
        name: 'Tournament Advancement Event',
        startDateUtc: new Date(),
        endDateUtc: new Date(Date.now() + 86400000),
      },
    });
    eventId = event.id;

    // Room 1 (Active with 2 coordinators)
    const room1 = await prisma.eventRoom.create({
      data: { eventId, name: 'Championship Room 1', isActive: false },
    });
    room1Id = room1.id;
    await prisma.coordinatorAssignment.createMany({
      data: [
        { roomId: room1Id, userId: c1a.id },
        { roomId: room1Id, userId: c1b.id },
      ],
    });
    await prisma.eventRoom.update({ where: { id: room1Id }, data: { isActive: true } });

    // Room 2 (Active with 2 coordinators)
    const room2 = await prisma.eventRoom.create({
      data: { eventId, name: 'Championship Room 2', isActive: false },
    });
    room2Id = room2.id;
    await prisma.coordinatorAssignment.createMany({
      data: [
        { roomId: room2Id, userId: c2a.id },
        { roomId: room2Id, userId: c2b.id },
      ],
    });
    await prisma.eventRoom.update({ where: { id: room2Id }, data: { isActive: true } });

    // 6. Create Teams in Room 1
    const t1 = await prisma.team.create({ data: { roomId: room1Id, teamCode: 'TEAM-A01', teamName: 'Alpha Vanguard' } });
    const t2 = await prisma.team.create({ data: { roomId: room1Id, teamCode: 'TEAM-A02', teamName: 'Beta Strykers' } });
    const t3 = await prisma.team.create({ data: { roomId: room1Id, teamCode: 'TEAM-A03', teamName: 'Gamma Titans' } });
    const t4 = await prisma.team.create({ data: { roomId: room1Id, teamCode: 'TEAM-A04', teamName: 'Delta Phalanx' } });
    const t5 = await prisma.team.create({ data: { roomId: room1Id, teamCode: 'TEAM-A05', teamName: 'Epsilon Squad' } });

    team1Id = t1.id;
    team2Id = t2.id;
    team3Id = t3.id;
    team4Id = t4.id;
    team5Id = t5.id;

    await prisma.teamMember.create({ data: { teamId: team1Id, userId: p1.id, roleInTeam: 'LEADER' } });
    await prisma.teamMember.create({ data: { teamId: team5Id, userId: p5.id, roleInTeam: 'LEADER' } });

    // 7. Create Rounds in Room 1
    // Round 1 (Source Round - Prelims)
    const r1 = await prisma.round.create({
      data: {
        roomId: room1Id,
        roundNumber: 1,
        title: 'Round 1: Preliminary Heats',
        status: RoundStatus.DRAFT,
        scheduledReleaseUtc: new Date(),
        deadlineUtc: new Date(Date.now() + 7200000),
        requiredJudgeCount: 1,
        weight: 1.0,
      },
    });
    round1Id = r1.id;

    // Round 2 (Destination Round - Semifinals)
    const r2 = await prisma.round.create({
      data: {
        roomId: room1Id,
        roundNumber: 2,
        title: 'Round 2: Semifinal Elimination',
        status: RoundStatus.DRAFT,
        scheduledReleaseUtc: new Date(Date.now() + 86400000),
        deadlineUtc: new Date(Date.now() + 90000000),
        requiredJudgeCount: 1,
        weight: 1.5,
      },
    });
    round2Id = r2.id;

    // Round 3 (Championship Finals)
    const r3 = await prisma.round.create({
      data: {
        roomId: room1Id,
        roundNumber: 3,
        title: 'Round 3: Grand Championship',
        status: RoundStatus.DRAFT,
        scheduledReleaseUtc: new Date(Date.now() + 172800000),
        deadlineUtc: new Date(Date.now() + 180000000),
        requiredJudgeCount: 1,
        weight: 2.0,
      },
    });
    round3Id = r3.id;

    // 8. Configure Scoring Rubric for Round 1
    const ruleRes = await ScoringConfigDAL.createScoringRule(adminCtx, {
      roundId: round1Id,
      rubricName: 'Prelims Dual Criterion',
      criterionAggregation: CriterionAggregationType.SUM,
      judgeAggregation: JudgeAggregationType.AVERAGE,
      tieBreakerPolicy: TieBreakerPolicy.ALPHABETICAL_STRICT,
      requiredJudgeCount: 1,
      criteria: [
        { name: 'Execution', maxMarks: 50, weight: 1.0, orderIndex: 1 },
        { name: 'Impact', maxMarks: 50, weight: 1.0, orderIndex: 2 },
      ],
    });
    ruleVersionId = ruleRes.id;
    crit1Id = ruleRes.criteria[0].id;
    crit2Id = ruleRes.criteria[1].id;

    // Assign Judge 1 to Round 1 and to all teams
    const ja = await prisma.judgeAssignment.create({
      data: { roomId: room1Id, roundId: round1Id, judgeId: judge1Id, weight: 1.0 },
    });
    for (const tId of [team1Id, team2Id, team3Id, team4Id, team5Id]) {
      await prisma.judgeTeamAssignment.create({
        data: { roomId: room1Id, judgeAssignmentId: ja.id, teamId: tId, status: JudgeAssignmentStatus.ACTIVE },
      });
    }

    // Advance Round 1 to EVALUATION
    await prisma.round.update({ where: { id: round1Id }, data: { status: RoundStatus.EVALUATION } });

    // Helper: seed submission and evaluations for all 5 teams with predetermined scores
    // Team 1: 95.00 (Crit1: 48, Crit2: 47) -> Rank 1
    // Team 2: 85.00 (Crit1: 43, Crit2: 42) -> Tied Rank 2
    // Team 3: 85.00 (Crit1: 43, Crit2: 42) -> Tied Rank 2 (ALPHABETICAL_STRICT: Team 2 'TEAM-A02' beats Team 3 'TEAM-A03')
    // Team 4: 70.00 (Crit1: 35, Crit2: 35) -> Rank 4
    // Team 5: 60.00 (Crit1: 30, Crit2: 30) -> Rank 5
    const teamScores = [
      { teamId: team1Id, c1: 48, c2: 47 },
      { teamId: team2Id, c1: 43, c2: 42 },
      { teamId: team3Id, c1: 43, c2: 42 },
      { teamId: team4Id, c1: 35, c2: 35 },
      { teamId: team5Id, c1: 30, c2: 30 },
    ];

    for (const ts of teamScores) {
      const sub = await prisma.teamSubmission.create({
        data: { roomId: room1Id, roundId: round1Id, teamId: ts.teamId },
      });
      const att = await prisma.uploadAttempt.create({
        data: {
          submissionId: sub.id,
          quarantineKey: `q/${round1Id}-${ts.teamId}.bin`,
          expectedMimeType: 'application/zip',
          maxBytes: BigInt(50000000),
          clientIp: '127.0.0.1',
          expiresAtUtc: new Date(Date.now() + 3600000),
        },
      });
      const ver = await prisma.submissionVersion.create({
        data: {
          submissionId: sub.id,
          uploadAttemptId: att.id,
          versionNumber: 1,
          acceptedObjectKey: `acc/${round1Id}-${ts.teamId}.zip`,
          acceptedVersionId: 'v1',
          fileName: 'solution.zip',
          fileSizeBytes: BigInt(1024),
          mimeType: 'application/zip',
          checksumSha256: '0000000000000000000000000000000000000000000000000000000000000000',
          status: SubmissionVersionStatus.ACCEPTED,
          submittedAtUtc: new Date(),
        },
      });
      await prisma.teamSubmission.update({ where: { id: sub.id }, data: { currentVersionId: ver.id } });

      const ev = await prisma.evaluation.create({
        data: {
          submissionVersionId: ver.id,
          judgeId: judge1Id,
          scoringRuleVersionId: ruleVersionId,
          status: 'DRAFT',
        },
      });

      await prisma.evaluationCriterionScore.createMany({
        data: [
          { evaluationId: ev.id, criterionId: crit1Id, scoreAwarded: ts.c1 },
          { evaluationId: ev.id, criterionId: crit2Id, scoreAwarded: ts.c2 },
        ],
      });

      await prisma.evaluation.update({
        where: { id: ev.id },
        data: { status: 'FINALIZED', totalScore: ts.c1 + ts.c2, finalizedAtUtc: new Date() },
      });
    }
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  // ===========================================================================
  // PART 1: Policy Configuration & Validation
  // ===========================================================================
  describe('Part 1: Advancement Policy Configuration & Validation', () => {
    it('1.1: defaults to NO_AUTOMATIC_ADVANCEMENT when unconfigured', async () => {
      const policy = await QualificationDAL.getRoundQualificationPolicy(adminCtx, round1Id);
      expect(policy.isConfigured).toBe(false);
      expect(policy.policyType).toBe(AdvancementPolicyType.NO_AUTOMATIC_ADVANCEMENT);
      expect(policy.topN).toBeNull();
    });

    it('1.2: rejects invalid topN (zero or negative) for TOP_N policy', async () => {
      await expect(
        QualificationDAL.configureRoundQualificationPolicy(adminCtx, round1Id, {
          policyType: AdvancementPolicyType.TOP_N,
          topN: 0,
        })
      ).rejects.toThrow(ValidationError);

      await expect(
        QualificationDAL.configureRoundQualificationPolicy(adminCtx, round1Id, {
          policyType: AdvancementPolicyType.TOP_N,
          topN: -3,
        })
      ).rejects.toThrow(ValidationError);
    });

    it('1.3: rejects invalid scoreThreshold (negative) for SCORE_THRESHOLD policy', async () => {
      await expect(
        QualificationDAL.configureRoundQualificationPolicy(adminCtx, round1Id, {
          policyType: AdvancementPolicyType.SCORE_THRESHOLD,
          scoreThreshold: -10,
        })
      ).rejects.toThrow(ValidationError);
    });

    it('1.4: rejects invalid percentageThreshold (<= 0 or > 100)', async () => {
      await expect(
        QualificationDAL.configureRoundQualificationPolicy(adminCtx, round1Id, {
          policyType: AdvancementPolicyType.PERCENTAGE_THRESHOLD,
          percentageThreshold: 0,
        })
      ).rejects.toThrow(ValidationError);

      await expect(
        QualificationDAL.configureRoundQualificationPolicy(adminCtx, round1Id, {
          policyType: AdvancementPolicyType.PERCENTAGE_THRESHOLD,
          percentageThreshold: 105,
        })
      ).rejects.toThrow(ValidationError);
    });

    it('1.5: rejects destination round in a different room', async () => {
      const roundInRoom2 = await prisma.round.create({
        data: {
          roomId: room2Id,
          roundNumber: 2,
          title: 'Room 2 Round',
          scheduledReleaseUtc: new Date(),
          deadlineUtc: new Date(Date.now() + 3600000),
        },
      });

      await expect(
        QualificationDAL.configureRoundQualificationPolicy(adminCtx, round1Id, {
          policyType: AdvancementPolicyType.TOP_N,
          topN: 2,
          destinationRoundId: roundInRoom2.id,
        })
      ).rejects.toThrow(ValidationError);
    });

    it('1.6: rejects destination round that is identical or earlier roundNumber', async () => {
      await expect(
        QualificationDAL.configureRoundQualificationPolicy(adminCtx, round1Id, {
          policyType: AdvancementPolicyType.TOP_N,
          topN: 2,
          destinationRoundId: round1Id,
        })
      ).rejects.toThrow(ValidationError);
    });

    it('1.7: coordinator can configure policy in their room, but forbidden in another room', async () => {
      // Coordinator 1 in Room 1 succeeds
      const configured = await QualificationDAL.configureRoundQualificationPolicy(coordRoom1Ctx, round1Id, {
        policyType: AdvancementPolicyType.TOP_N,
        topN: 2,
        cutoffTiePolicy: CutoffTiePolicy.TIE_BREAKER_STRICT,
        destinationRoundId: round2Id,
      });
      expect(configured.policyType).toBe(AdvancementPolicyType.TOP_N);
      expect(configured.topN).toBe(2);

      // Coordinator 2 (Room 2) attempting Room 1 fails
      await expect(
        QualificationDAL.configureRoundQualificationPolicy(coordRoom2Ctx, round1Id, {
          policyType: AdvancementPolicyType.TOP_N,
          topN: 3,
        })
      ).rejects.toThrow(AuthorizationError);
    });

    it('1.8: participant cannot configure qualification policy', async () => {
      await expect(
        QualificationDAL.configureRoundQualificationPolicy(partTeam1Ctx, round1Id, {
          policyType: AdvancementPolicyType.TOP_N,
          topN: 2,
        })
      ).rejects.toThrow(AuthorizationError);
    });
  });

  // ===========================================================================
  // PART 2: Standings & Cutoff Tie-Breaking Logic
  // ===========================================================================
  describe('Part 2: Pure Qualification Evaluation & Cutoff Tie-Breaking', () => {
    // Rankings setup from beforeAll:
    // T1: 95.00 (Rank 1)
    // T2: 85.00 (Rank 2) - TeamCode: TEAM-A02
    // T3: 85.00 (Rank 3) - TeamCode: TEAM-A03
    // T4: 70.00 (Rank 4)
    // T5: 60.00 (Rank 5)
    let snapshotRankings: any[];

    beforeAll(async () => {
      const snap = await ScoringEngine.calculateRoundSnapshot(round1Id);
      snapshotRankings = snap.rankings;
    });

    it('2.1: Top-N without cutoff tie qualifies exactly top N teams', () => {
      // Top 1: Only Team 1 (95.00) qualifies
      const items = QualificationEngine.evaluateAdvancement(snapshotRankings, {
        policyType: AdvancementPolicyType.TOP_N,
        topN: 1,
        cutoffTiePolicy: CutoffTiePolicy.TIE_BREAKER_STRICT,
      });

      expect(items.find((i) => i.teamId === team1Id)?.status).toBe(TeamQualificationStatus.QUALIFIED);
      expect(items.find((i) => i.teamId === team2Id)?.status).toBe(TeamQualificationStatus.ELIMINATED);
      expect(items.filter((i) => i.status === TeamQualificationStatus.QUALIFIED)).toHaveLength(1);
    });

    it('2.2: Cutoff Tie with TIE_BREAKER_STRICT advances higher tie-breaker and eliminates lower tie-breaker', () => {
      // Top 2: Team 2 and Team 3 both have score 85.00 at the cutoff (index 1).
      // Under ALPHABETICAL_STRICT, TEAM-A02 is Rank 2, TEAM-A03 is Rank 3.
      const items = QualificationEngine.evaluateAdvancement(snapshotRankings, {
        policyType: AdvancementPolicyType.TOP_N,
        topN: 2,
        cutoffTiePolicy: CutoffTiePolicy.TIE_BREAKER_STRICT,
      });

      const t1 = items.find((i) => i.teamId === team1Id)!;
      const t2 = items.find((i) => i.teamId === team2Id)!;
      const t3 = items.find((i) => i.teamId === team3Id)!;
      const t4 = items.find((i) => i.teamId === team4Id)!;

      expect(t1.status).toBe(TeamQualificationStatus.QUALIFIED);
      expect(t2.status).toBe(TeamQualificationStatus.QUALIFIED);
      expect(t2.isCutoffTied).toBe(true);

      expect(t3.status).toBe(TeamQualificationStatus.ELIMINATED);
      expect(t3.isCutoffTied).toBe(true);

      expect(t4.status).toBe(TeamQualificationStatus.ELIMINATED);
      expect(t4.isCutoffTied).toBe(false);

      expect(items.filter((i) => i.status === TeamQualificationStatus.QUALIFIED)).toHaveLength(2);
    });

    it('2.3: Cutoff Tie with ADVANCE_ALL_TIED advances all teams sharing cutoff score', () => {
      // Top 2 with ADVANCE_ALL_TIED: Both T2 and T3 qualify! (Total 3 teams qualify)
      const items = QualificationEngine.evaluateAdvancement(snapshotRankings, {
        policyType: AdvancementPolicyType.TOP_N,
        topN: 2,
        cutoffTiePolicy: CutoffTiePolicy.ADVANCE_ALL_TIED,
      });

      const t1 = items.find((i) => i.teamId === team1Id)!;
      const t2 = items.find((i) => i.teamId === team2Id)!;
      const t3 = items.find((i) => i.teamId === team3Id)!;
      const t4 = items.find((i) => i.teamId === team4Id)!;

      expect(t1.status).toBe(TeamQualificationStatus.QUALIFIED);
      expect(t2.status).toBe(TeamQualificationStatus.QUALIFIED);
      expect(t3.status).toBe(TeamQualificationStatus.QUALIFIED);
      expect(t4.status).toBe(TeamQualificationStatus.ELIMINATED);

      expect(items.filter((i) => i.status === TeamQualificationStatus.QUALIFIED)).toHaveLength(3);
    });

    it('2.4: Cutoff Tie with ELIMINATE_ALL_TIED eliminates all tied cutoff teams', () => {
      // Top 2 with ELIMINATE_ALL_TIED: T2 and T3 are both eliminated! (Only T1 qualifies)
      const items = QualificationEngine.evaluateAdvancement(snapshotRankings, {
        policyType: AdvancementPolicyType.TOP_N,
        topN: 2,
        cutoffTiePolicy: CutoffTiePolicy.ELIMINATE_ALL_TIED,
      });

      const t1 = items.find((i) => i.teamId === team1Id)!;
      const t2 = items.find((i) => i.teamId === team2Id)!;
      const t3 = items.find((i) => i.teamId === team3Id)!;

      expect(t1.status).toBe(TeamQualificationStatus.QUALIFIED);
      expect(t2.status).toBe(TeamQualificationStatus.ELIMINATED);
      expect(t3.status).toBe(TeamQualificationStatus.ELIMINATED);

      expect(items.filter((i) => i.status === TeamQualificationStatus.QUALIFIED)).toHaveLength(1);
    });

    it('2.5: SCORE_THRESHOLD advances all teams meeting minimum score', () => {
      // Threshold 80.00: T1 (95), T2 (85), T3 (85) qualify. T4 (70) and T5 (60) eliminated.
      const items = QualificationEngine.evaluateAdvancement(snapshotRankings, {
        policyType: AdvancementPolicyType.SCORE_THRESHOLD,
        scoreThreshold: 80.0,
        cutoffTiePolicy: CutoffTiePolicy.TIE_BREAKER_STRICT,
      });

      expect(items.find((i) => i.teamId === team1Id)?.status).toBe(TeamQualificationStatus.QUALIFIED);
      expect(items.find((i) => i.teamId === team2Id)?.status).toBe(TeamQualificationStatus.QUALIFIED);
      expect(items.find((i) => i.teamId === team3Id)?.status).toBe(TeamQualificationStatus.QUALIFIED);
      expect(items.find((i) => i.teamId === team4Id)?.status).toBe(TeamQualificationStatus.ELIMINATED);
      expect(items.find((i) => i.teamId === team5Id)?.status).toBe(TeamQualificationStatus.ELIMINATED);
      expect(items.filter((i) => i.status === TeamQualificationStatus.QUALIFIED)).toHaveLength(3);
    });

    it('2.6: PERCENTAGE_THRESHOLD calculates top % of participating teams', () => {
      // Top 40% of 5 teams = Math.round(5 * 0.4) = 2 teams.
      const items = QualificationEngine.evaluateAdvancement(snapshotRankings, {
        policyType: AdvancementPolicyType.PERCENTAGE_THRESHOLD,
        percentageThreshold: 40.0,
        cutoffTiePolicy: CutoffTiePolicy.TIE_BREAKER_STRICT,
      });

      expect(items.filter((i) => i.status === TeamQualificationStatus.QUALIFIED)).toHaveLength(2);
    });

    it('2.7: ineligibility due to lack of quorum marks team RECUSED_INELIGIBLE', () => {
      const mockRankings = [
        ...snapshotRankings.slice(0, 2),
        {
          ...snapshotRankings[2],
          hasRequiredEvaluations: false, // Team 3 lacked required evaluations
        },
      ];

      const items = QualificationEngine.evaluateAdvancement(mockRankings, {
        policyType: AdvancementPolicyType.TOP_N,
        topN: 3,
        cutoffTiePolicy: CutoffTiePolicy.TIE_BREAKER_STRICT,
      });

      const t3 = items.find((i) => i.teamId === snapshotRankings[2].teamId)!;
      expect(t3.status).toBe(TeamQualificationStatus.RECUSED_INELIGIBLE);
    });
  });

  // ===========================================================================
  // PART 3: Publication Prerequisite & Preview Gating
  // ===========================================================================
  describe('Part 3: Publication Prerequisites & Preview Gating', () => {
    it('3.1: preview identifies unpublished results as provisional', async () => {
      // Round 1 does not have a PUBLISHED ResultPublication yet
      const preview = await QualificationDAL.previewRoundQualification(coordRoom1Ctx, round1Id);
      expect(preview.publication.isProvisional).toBe(true);
      expect(preview.publication.hasPublishedResults).toBe(false);
      expect(preview.canApproveAdvancement).toBe(false);
      expect(preview.approvalBlockers).toContain('Round results must be officially verified and published before advancement');
    });

    it('3.2: approving advancement fails if results are not officially published', async () => {
      await expect(
        QualificationDAL.approveRoundAdvancement(adminCtx, round1Id)
      ).rejects.toThrow(ValidationError);
    });

    it('3.3: dual-control publication workflow satisfies publication prerequisite', async () => {
      // Step A: Create Draft Publication
      const draft = await PublicationDAL.createDraftPublication(adminCtx, round1Id);
      expect(draft.status).toBe(ResultPublicationStatus.DRAFT);

      // Step B: Verify Publication (Principal 1 - Admin 1)
      const verified = await PublicationDAL.verifyPublication(adminCtx, draft.publicationId);
      expect(verified.status).toBe(ResultPublicationStatus.VERIFIED);

      // Step C: Publish Publication (Principal 2 - Admin 2, dual-control enforced)
      const published = await PublicationDAL.publishResults(admin2Ctx, draft.publicationId);
      expect(published.status).toBe(ResultPublicationStatus.PUBLISHED);
      expect(published.revisionNumber).toBe(1);

      // Step D: Re-check preview
      const preview = await QualificationDAL.previewRoundQualification(adminCtx, round1Id);
      expect(preview.publication.hasPublishedResults).toBe(true);
      expect(preview.publication.isProvisional).toBe(false);
      expect(preview.publication.latestPublishedRevision).toBe(1);
      expect(preview.canApproveAdvancement).toBe(true);
    });
  });

  // ===========================================================================
  // PART 4: Official Advancement Approval & State Machine
  // ===========================================================================
  describe('Part 4: Advancement Approval & Destination State Machine', () => {
    it('4.1: non-admin coordinator cannot approve advancement', async () => {
      await expect(
        QualificationDAL.approveRoundAdvancement(coordRoom1Ctx, round1Id)
      ).rejects.toThrow(AuthorizationError);
    });

    it('4.2: approving advancement creates immutable decision and records', async () => {
      // Configure policy: Top 2 teams advance to Round 2 (Semifinals)
      await QualificationDAL.configureRoundQualificationPolicy(adminCtx, round1Id, {
        policyType: AdvancementPolicyType.TOP_N,
        topN: 2,
        cutoffTiePolicy: CutoffTiePolicy.TIE_BREAKER_STRICT,
        destinationRoundId: round2Id,
      });

      const result = await QualificationDAL.approveRoundAdvancement(adminCtx, round1Id);
      expect(result.decisionId).toBeDefined();
      expect(result.sourceRoundId).toBe(round1Id);
      expect(result.destinationRoundId).toBe(round2Id);
      expect(result.publicationRevisionNumber).toBe(1);
      expect(result.status).toBe(QualificationDecisionStatus.APPROVED);
      expect(result.qualifiedCount).toBe(2);
      expect(result.eliminatedCount).toBe(3);

      // Qualified teams should have advancedToRoundId set to round2Id
      const advancedRecords = result.records.filter((r) => r.status === TeamQualificationStatus.QUALIFIED);
      expect(advancedRecords).toHaveLength(2);
      expect(advancedRecords[0].advancedToRoundId).toBe(round2Id);
      expect(advancedRecords[1].advancedToRoundId).toBe(round2Id);

      // Verify destination round now has TeamSubmission initialized for qualified teams
      const destSub1 = await prisma.teamSubmission.findUnique({
        where: { roundId_teamId: { roundId: round2Id, teamId: team1Id } },
      });
      const destSub2 = await prisma.teamSubmission.findUnique({
        where: { roundId_teamId: { roundId: round2Id, teamId: team2Id } },
      });
      expect(destSub1).toBeDefined();
      expect(destSub2).toBeDefined();

      // Eliminated team should NOT have TeamSubmission in destination round
      const destSub3 = await prisma.teamSubmission.findUnique({
        where: { roundId_teamId: { roundId: round2Id, teamId: team3Id } },
      });
      expect(destSub3).toBeNull();
    });

    it('4.3: repeating advancement is idempotent and does not create duplicate assignments', async () => {
      // Re-run advancement
      const result2 = await QualificationDAL.approveRoundAdvancement(adminCtx, round1Id);
      expect(result2.qualifiedCount).toBe(2);

      // Total submissions in round2 should remain exactly 2
      const destSubs = await prisma.teamSubmission.findMany({
        where: { roundId: round2Id },
      });
      expect(destSubs).toHaveLength(2);
    });

    it('4.4: destination round blocks eliminated teams from uploading', async () => {
      // Put destination Round 2 in RELEASED status
      await prisma.round.update({
        where: { id: round2Id },
        data: { status: RoundStatus.RELEASED },
      });

      // Team 1 (QUALIFIED) can reserve upload attempt
      const attemptT1 = await UploadReservationDAL.reserveAttempt(partTeam1Ctx, {
        roundId: round2Id,
        teamId: team1Id,
        fileName: 'solution.zip',
        expectedMimeType: 'application/zip',
      });
      expect(attemptT1.attemptId).toBeDefined();

      // Team 5 (ELIMINATED) is rejected with AuthorizationError
      await expect(
        UploadReservationDAL.reserveAttempt(partTeam5Ctx, {
          roundId: round2Id,
          teamId: team5Id,
          fileName: 'solution.zip',
          expectedMimeType: 'application/zip',
        })
      ).rejects.toThrow(AuthorizationError);

      // Restore Round 2 back to DRAFT for subsequent tests
      await prisma.round.update({
        where: { id: round2Id },
        data: { status: RoundStatus.DRAFT },
      });
    });

    it('4.5: destination round protection: cannot advance into active or completed round', async () => {
      // If destination round is in RELEASED status, approval is blocked
      await prisma.round.update({
        where: { id: round2Id },
        data: { status: RoundStatus.RELEASED },
      });

      await expect(
        QualificationDAL.approveRoundAdvancement(adminCtx, round1Id)
      ).rejects.toThrow(ConflictError);

      await prisma.round.update({
        where: { id: round2Id },
        data: { status: RoundStatus.DRAFT },
      });
    });
  });

  // ===========================================================================
  // PART 5: Invalidation, Staleness & Supersession Handling
  // ===========================================================================
  describe('Part 5: Evaluation Reopening, Invalidation & Supersession', () => {
    it('5.1: reopening an evaluation in source round marks decision as OUTDATED', async () => {
      // Find Team 1's finalized evaluation in Round 1
      const evalT1 = await prisma.evaluation.findFirstOrThrow({
        where: {
          submissionVersion: { submission: { roundId: round1Id, teamId: team1Id } },
        },
      });

      // Administrator reopens evaluation
      await AdminDAL.reopenEvaluation(adminCtx, {
        evaluationId: evalT1.id,
        reason: 'Authorized rescoring of technical criterion 1',
      });

      // Check decision freshness
      const decisions = await QualificationDAL.listQualificationDecisions(adminCtx, round1Id);
      expect(decisions).toHaveLength(2); // Initial + idempotent re-run
      const activeDecision = decisions[0];

      expect(activeDecision.isFresh).toBe(false);
      expect(activeDecision.status).toBe(QualificationDecisionStatus.OUTDATED);
      expect(activeDecision.outdatedReason).toContain('reopened for score correction');

      // Approving advancement is now blocked until republication
      await expect(
        QualificationDAL.approveRoundAdvancement(adminCtx, round1Id)
      ).rejects.toThrow(/stale|reopened|invalidated/i);
    });

    it('5.2: republication and superseding advancement preserves history without data loss', async () => {
      // 1. Rescore and re-finalize evaluation with corrected score
      // Suppose Team 1 drops from 95 to 65 (Crit1: 32, Crit2: 33)
      const evalT1 = await prisma.evaluation.findFirstOrThrow({
        where: {
          submissionVersion: { submission: { roundId: round1Id, teamId: team1Id } },
        },
      });

      await prisma.evaluationCriterionScore.updateMany({
        where: { evaluationId: evalT1.id, criterionId: crit1Id },
        data: { scoreAwarded: 32 },
      });
      await prisma.evaluationCriterionScore.updateMany({
        where: { evaluationId: evalT1.id, criterionId: crit2Id },
        data: { scoreAwarded: 33 },
      });

      await prisma.evaluation.update({
        where: { id: evalT1.id },
        data: { status: 'FINALIZED', totalScore: 65, finalizedAtUtc: new Date() },
      });

      // 2. Dual-control publish Revision 2
      const draft2 = await PublicationDAL.createDraftPublication(adminCtx, round1Id);
      expect(draft2.revisionNumber).toBe(2);
      await PublicationDAL.verifyPublication(adminCtx, draft2.publicationId);
      const pub2 = await PublicationDAL.publishResults(admin2Ctx, draft2.publicationId);
      expect(pub2.status).toBe(ResultPublicationStatus.PUBLISHED);

      // Now new standings:
      // Team 2: 85 (Rank 1)
      // Team 3: 85 (Rank 2)
      // Team 4: 70 (Rank 3)
      // Team 1: 65 (Rank 4) - Dropped!
      // Team 5: 60 (Rank 5)

      // 3. Approve superseding advancement decision
      const result2 = await QualificationDAL.approveRoundAdvancement(adminCtx, round1Id);
      expect(result2.publicationRevisionNumber).toBe(2);

      const t2Record = result2.records.find((r) => r.teamId === team2Id)!;
      const t3Record = result2.records.find((r) => r.teamId === team3Id)!;
      const t1Record = result2.records.find((r) => r.teamId === team1Id)!;

      expect(t2Record.status).toBe(TeamQualificationStatus.QUALIFIED);
      expect(t3Record.status).toBe(TeamQualificationStatus.QUALIFIED);
      expect(t1Record.status).toBe(TeamQualificationStatus.ELIMINATED);

      // 4. Verify decisions list has previous runs marked SUPERSEDED
      const decisions = await QualificationDAL.listQualificationDecisions(adminCtx, round1Id);
      expect(decisions[0].status).toBe(QualificationDecisionStatus.APPROVED);
      expect(decisions[0].publicationRevisionNumber).toBe(2);
      expect(decisions[1].status).toBe(QualificationDecisionStatus.SUPERSEDED);
    });
  });

  // ===========================================================================
  // PART 6: Cryptographic Audit Trail
  // ===========================================================================
  describe('Part 6: Cryptographic Audit Trail & Invariant Preservation', () => {
    it('6.1: audit log records qualification policy configuration and advancement approvals', async () => {
      const auditEntries = await prisma.auditLog.findMany({
        where: {
          action: { in: ['CONFIGURE_QUALIFICATION_POLICY', 'APPROVE_ROUND_ADVANCEMENT'] },
        },
        orderBy: { sequenceNumber: 'asc' },
      });

      expect(auditEntries.length).toBeGreaterThanOrEqual(2);

      for (const entry of auditEntries) {
        expect(entry.sequenceNumber).toBeGreaterThan(0n);
        expect(entry.entryHash).toMatch(/^[0-9a-f]{64}$/);
        expect([Role.ADMIN, Role.COORDINATOR]).toContain(entry.actorRole);
      }
    });

    it('6.2: audit chain head hash and sequence are intact', async () => {
      const head = await prisma.auditChainHead.findUniqueOrThrow({ where: { id: 1 } });
      const maxAudit = await prisma.auditLog.aggregate({ _max: { sequenceNumber: true } });
      expect(head.sequenceNumber).toBe(maxAudit._max.sequenceNumber);
      expect(head.currentHeadHash).toMatch(/^[0-9a-f]{64}$/);
    });
  });
});
