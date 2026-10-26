import { describe, it, expect, beforeAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { AdminDAL } from '../../src/server/dal/admin';
import { SessionResolver } from '../../src/server/dal/session-resolver';
import { ScoringConfigDAL } from '../../src/server/dal/scoring-config';
import { PublicationDAL } from '../../src/server/scoring/publication';
import { sanitizeCellValue } from '../../src/server/export/types';
import { GET as getOverviewApi } from '../../src/app/api/admin/overview/route';
import { GET as exportResultsApi } from '../../src/app/api/admin/export/results/route';
import { GET as exportEvaluationsApi } from '../../src/app/api/admin/export/evaluations/route';
import { GET as exportSubmissionsApi } from '../../src/app/api/admin/export/submissions/route';
import { GET as exportOverviewApi } from '../../src/app/api/admin/export/overview/route';
import { GET as exportAuditLogsApi } from '../../src/app/api/admin/export/audit-logs/route';
import { GET as exportTeamsApi } from '../../src/app/api/admin/export/teams/route';
import { NextRequest } from 'next/server';
import ExcelJS from 'exceljs';
import {
  SessionContext,
  AuthorizationError,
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

describe('Admin: Operations Dashboard & Excel/PDF Reporting (PD-05)', () => {
  let adminCtx: SessionContext;
  let admin2Ctx: SessionContext;
  let coordRoom1Ctx: SessionContext;
  let coordRoom2Ctx: SessionContext;
  let judgeCtx: SessionContext;
  let participantCtx: SessionContext;

  const adminToken = 's_admin_token_pd05';
  const admin2Token = 's_admin2_token_pd05';
  const coordRoom1Token = 's_coord1_token_pd05';
  const coordRoom2Token = 's_coord2_token_pd05';
  const judgeToken = 's_judge_token_pd05';
  const participantToken = 's_part_token_pd05';

  let room1Id: string;
  let room2Id: string;
  let round1Id: string;
  let round2Id: string;
  let team1Id: string;
  let team2Id: string;
  let judge1Id: string;
  let ruleVersionId: string;
  let eval1Id: string;

  beforeAll(async () => {
    await truncateDatabase();

    // 1. Users
    const adminUser = await prisma.user.create({
      data: { username: 'admin_pd05@test.com', passwordHash: 'hash', role: Role.ADMIN, fullName: 'Super Admin' },
    });
    await prisma.session.create({
      data: {
        id: 'sess_admin_pd05',
        tokenHash: SessionResolver.hashToken(adminToken),
        userId: adminUser.id,
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    adminCtx = {
      user: { id: adminUser.id, username: adminUser.username, role: adminUser.role, fullName: adminUser.fullName, isActive: true },
      session: { id: 'sess_admin_pd05', userId: adminUser.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '127.0.0.1', userAgent: 'test' },
    };

    const admin2User = await prisma.user.create({
      data: { username: 'admin2_pd05@test.com', passwordHash: 'hash', role: Role.ADMIN, fullName: 'Secondary Admin' },
    });
    await prisma.session.create({
      data: {
        id: 'sess_admin2_pd05',
        tokenHash: SessionResolver.hashToken(admin2Token),
        userId: admin2User.id,
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    admin2Ctx = {
      user: { id: admin2User.id, username: admin2User.username, role: admin2User.role, fullName: admin2User.fullName, isActive: true },
      session: { id: 'sess_admin2_pd05', userId: admin2User.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '127.0.0.1', userAgent: 'test' },
    };

    const coord1 = await prisma.user.create({
      data: { username: 'coord1_pd05@test.com', passwordHash: 'hash', role: Role.COORDINATOR, fullName: 'Room 1 Coordinator' },
    });
    await prisma.session.create({
      data: {
        id: 'sess_coord1_pd05',
        tokenHash: SessionResolver.hashToken(coordRoom1Token),
        userId: coord1.id,
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    coordRoom1Ctx = {
      user: { id: coord1.id, username: coord1.username, role: coord1.role, fullName: coord1.fullName, isActive: true },
      session: { id: 'sess_coord1_pd05', userId: coord1.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '127.0.0.1', userAgent: 'test' },
    };

    const coord2 = await prisma.user.create({
      data: { username: 'coord2_pd05@test.com', passwordHash: 'hash', role: Role.COORDINATOR, fullName: 'Room 2 Coordinator' },
    });
    await prisma.session.create({
      data: {
        id: 'sess_coord2_pd05',
        tokenHash: SessionResolver.hashToken(coordRoom2Token),
        userId: coord2.id,
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    coordRoom2Ctx = {
      user: { id: coord2.id, username: coord2.username, role: coord2.role, fullName: coord2.fullName, isActive: true },
      session: { id: 'sess_coord2_pd05', userId: coord2.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '127.0.0.1', userAgent: 'test' },
    };

    const judgeUser = await prisma.user.create({
      data: { username: 'judge_pd05@test.com', passwordHash: 'hash', role: Role.JUDGE, fullName: 'Dr. Jane Judge' },
    });
    judge1Id = judgeUser.id;
    await prisma.session.create({
      data: {
        id: 'sess_judge_pd05',
        tokenHash: SessionResolver.hashToken(judgeToken),
        userId: judgeUser.id,
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    judgeCtx = {
      user: { id: judgeUser.id, username: judgeUser.username, role: judgeUser.role, fullName: judgeUser.fullName, isActive: true },
      session: { id: 'sess_judge_pd05', userId: judgeUser.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '127.0.0.1', userAgent: 'test' },
    };

    const participantUser = await prisma.user.create({
      data: { username: 'part_pd05@test.com', passwordHash: 'hash', role: Role.PARTICIPANT, fullName: 'Alice Contender' },
    });
    await prisma.session.create({
      data: {
        id: 'sess_part_pd05',
        tokenHash: SessionResolver.hashToken(participantToken),
        userId: participantUser.id,
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    participantCtx = {
      user: { id: participantUser.id, username: participantUser.username, role: participantUser.role, fullName: participantUser.fullName, isActive: true },
      session: { id: 'sess_part_pd05', userId: participantUser.id, expiresAtUtc: new Date(Date.now() + 86400000), ipAddress: '127.0.0.1', userAgent: 'test' },
    };

    // 2. Event and Rooms
    const event = await prisma.event.create({
      data: {
        name: 'Operations & Reporting Championship',
        startDateUtc: new Date(),
        endDateUtc: new Date(Date.now() + 86400000),
      },
    });

    const r1 = await prisma.eventRoom.create({
      data: {
        eventId: event.id,
        name: 'Room 1 (Alpha)',
      },
    });
    room1Id = r1.id;

    // Room 1 gets 2 coordinators (fully compliant)
    await prisma.coordinatorAssignment.create({
      data: { roomId: room1Id, userId: coord1.id },
    });
    const coord1b = await prisma.user.create({
      data: { username: 'coord1b_pd05@test.com', passwordHash: 'h', role: Role.COORDINATOR, fullName: 'Room 1 Co-Coordinator' },
    });
    await prisma.coordinatorAssignment.create({
      data: { roomId: room1Id, userId: coord1b.id },
    });

    // Now activate Room 1 (satisfies trg_room_activation trigger of exactly 2 coordinators)
    await prisma.eventRoom.update({
      where: { id: room1Id },
      data: { isActive: true },
    });

    // Room 2 gets only 1 coordinator (understaffed, triggers alert)
    const r2 = await prisma.eventRoom.create({
      data: {
        eventId: event.id,
        name: 'Room 2 (Beta - Understaffed)',
      },
    });
    room2Id = r2.id;
    await prisma.coordinatorAssignment.create({
      data: { roomId: room2Id, userId: coord2.id },
    });

    // 3. Teams
    const t1 = await prisma.team.create({
      data: {
        roomId: room1Id,
        teamCode: 'ALPHA-01',
        teamName: 'Team Alpha Pioneers',
        institution: 'MIT',
      },
    });
    team1Id = t1.id;
    await prisma.teamMember.create({
      data: { teamId: t1.id, userId: participantUser.id },
    });

    const t2 = await prisma.team.create({
      data: {
        roomId: room1Id,
        teamCode: 'ALPHA-02',
        teamName: 'Team Alpha Challengers',
        institution: 'Stanford',
      },
    });
    team2Id = t2.id;

    // 4. Rounds
    const rnd1 = await prisma.round.create({
      data: {
        roomId: room1Id,
        roundNumber: 1,
        title: 'Preliminary Case Round',
        status: RoundStatus.DRAFT,
        weight: new Decimal('1.00'),
        requiredJudgeCount: 1,
        scheduledReleaseUtc: new Date(),
        deadlineUtc: new Date(Date.now() + 3600000), // in 1 hour
      },
    });
    round1Id = rnd1.id;

    const rnd2 = await prisma.round.create({
      data: {
        roomId: room2Id,
        roundNumber: 1,
        title: 'Beta Case Round',
        status: RoundStatus.DRAFT,
        weight: new Decimal('1.00'),
        requiredJudgeCount: 2, // Needs 2 judges, has 0 assigned -> triggers quorum alert
        scheduledReleaseUtc: new Date(),
        deadlineUtc: new Date(Date.now() + 7200000),
      },
    });
    round2Id = rnd2.id;

    await ScoringConfigDAL.createScoringRule(adminCtx, {
      roundId: round2Id,
      rubricName: 'Beta Rubric',
      criterionAggregation: CriterionAggregationType.SUM,
      judgeAggregation: JudgeAggregationType.AVERAGE,
      tieBreakerPolicy: TieBreakerPolicy.ALPHABETICAL_STRICT,
      requiredJudgeCount: 2,
      roundingDecimals: 2,
      criteria: [
        { name: 'Beta Quality', maxMarks: 100, weight: 1.0, orderIndex: 1 },
      ],
    });

    await prisma.round.update({
      where: { id: round2Id },
      data: { status: RoundStatus.RELEASED },
    });

    // 5. Scoring Configuration for Round 1 (while in DRAFT)
    const rule = await ScoringConfigDAL.createScoringRule(adminCtx, {
      roundId: round1Id,
      rubricName: 'Standard Rubric',
      criterionAggregation: CriterionAggregationType.SUM,
      judgeAggregation: JudgeAggregationType.AVERAGE,
      tieBreakerPolicy: TieBreakerPolicy.ALPHABETICAL_STRICT,
      requiredJudgeCount: 1,
      roundingDecimals: 2,
      criteria: [
        { name: 'Technical Quality', maxMarks: 50, weight: 1.0, orderIndex: 1 },
        { name: 'Execution Clarity', maxMarks: 50, weight: 1.0, orderIndex: 2 },
      ],
    });
    ruleVersionId = rule.id;

    // Advance Round 1 to EVALUATION status for submissions and judging
    await prisma.round.update({
      where: { id: round1Id },
      data: { status: RoundStatus.EVALUATION },
    });

    // 6. Submissions & Versions
    const sub1 = await prisma.teamSubmission.create({
      data: {
        roomId: room1Id,
        roundId: round1Id,
        teamId: team1Id,
      },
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
        fileSizeBytes: BigInt(2048576),
        mimeType: 'application/pdf',
        checksumSha256: 'a1b2c3d4e5f678901234567890abcdef1234567890abcdef1234567890abcdef',
        status: SubmissionVersionStatus.ACCEPTED,
        timelinessStatus: SubmissionVersionStatus.ACCEPTED,
        submittedAtUtc: new Date(),
      },
    });
    await prisma.teamSubmission.update({ where: { id: sub1.id }, data: { currentVersionId: sv1.id } });

    const sub2 = await prisma.teamSubmission.create({
      data: {
        roomId: room1Id,
        roundId: round1Id,
        teamId: team2Id,
      },
    });
    const att2 = await prisma.uploadAttempt.create({
      data: {
        submissionId: sub2.id,
        quarantineKey: 'q/r1-t2.bin',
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
        acceptedObjectKey: 'acc/r1-t2.pdf',
        acceptedVersionId: 'v1',
        fileName: 'r1-t2.pdf',
        fileSizeBytes: BigInt(1024000),
        mimeType: 'application/pdf',
        checksumSha256: 'f6e5d4c3b2a109876543210987fedcba0987654321fedcba0987654321fedcba',
        status: SubmissionVersionStatus.LATE,
        timelinessStatus: SubmissionVersionStatus.LATE,
        submittedAtUtc: new Date(),
      },
    });
    await prisma.teamSubmission.update({ where: { id: sub2.id }, data: { currentVersionId: sv2.id } });

    // 7. Judge Assignment & Evaluation
    const ja1 = await prisma.judgeAssignment.create({
      data: {
        roomId: room1Id,
        roundId: round1Id,
        judgeId: judge1Id,
        weight: new Decimal('1.00'),
      },
    });
    await prisma.judgeTeamAssignment.create({
      data: {
        roomId: room1Id,
        judgeAssignmentId: ja1.id,
        teamId: team1Id,
        status: JudgeAssignmentStatus.ACTIVE,
      },
    });
    await prisma.judgeTeamAssignment.create({
      data: {
        roomId: room1Id,
        judgeAssignmentId: ja1.id,
        teamId: team2Id,
        status: JudgeAssignmentStatus.ACTIVE,
      },
    });

    const ev1 = await prisma.evaluation.create({
      data: {
        submissionVersionId: sv1.id,
        judgeId: judge1Id,
        scoringRuleVersionId: ruleVersionId,
        status: EvaluationStatus.DRAFT,
        totalScore: new Decimal('88.50'),
        judgeFeedback: 'Exceptional technical depth and flawless execution.',
        currentRevision: 1,
      },
    });
    eval1Id = ev1.id;

    const criteria = await prisma.evaluationCriterion.findMany({ where: { scoringRuleVersionId: ruleVersionId } });
    for (const c of criteria) {
      await prisma.evaluationCriterionScore.create({
        data: {
          evaluationId: ev1.id,
          criterionId: c.id,
          scoreAwarded: new Decimal('44.25'),
          notes: 'Strong performance across all facets.',
        },
      });
    }

    await prisma.evaluation.update({
      where: { id: ev1.id },
      data: { status: EvaluationStatus.FINALIZED, finalizedAtUtc: new Date() },
    });

    // Evaluate Team 2 so quorum is satisfied for publication
    const ev2 = await prisma.evaluation.create({
      data: {
        submissionVersionId: sv2.id,
        judgeId: judge1Id,
        scoringRuleVersionId: ruleVersionId,
        status: EvaluationStatus.DRAFT,
        totalScore: new Decimal('75.00'),
        judgeFeedback: 'Solid presentation.',
        currentRevision: 1,
      },
    });

    for (const c of criteria) {
      await prisma.evaluationCriterionScore.create({
        data: {
          evaluationId: ev2.id,
          criterionId: c.id,
          scoreAwarded: new Decimal('37.50'),
          notes: 'Consistent delivery.',
        },
      });
    }

    await prisma.evaluation.update({
      where: { id: ev2.id },
      data: { status: EvaluationStatus.FINALIZED, finalizedAtUtc: new Date() },
    });

    // 8. Publish Round 1
    const draftPub = await PublicationDAL.createDraftPublication(adminCtx, round1Id);
    await PublicationDAL.verifyPublication(adminCtx, draftPub.publicationId);
    await PublicationDAL.publishResults(admin2Ctx, draftPub.publicationId);
  });

  // =========================================================================
  // 1. FORMULA INJECTION SANITIZATION
  // =========================================================================
  describe('Formula Injection Sanitization (RFC 4180 / Security Invariant)', () => {
    it('should prefix dangerous formula triggers (=, +, -, @, \\t, \\r) with a single quote', () => {
      expect(sanitizeCellValue('=SUM(A1:B10)')).toBe("'=SUM(A1:B10)");
      expect(sanitizeCellValue('+1+2+cmd|')).toBe("'+1+2+cmd|");
      expect(sanitizeCellValue('-100+20')).toBe("'-100+20");
      expect(sanitizeCellValue('@HYPERLINK("evil.com")')).toBe("'@HYPERLINK(\"evil.com\")");
      expect(sanitizeCellValue('\tMALICIOUS')).toBe("'\tMALICIOUS");
      expect(sanitizeCellValue('\rCOMMAND')).toBe("'\rCOMMAND");
    });

    it('should not alter benign strings or non-formula characters', () => {
      expect(sanitizeCellValue('Team Alpha Pioneers')).toBe('Team Alpha Pioneers');
      expect(sanitizeCellValue('ALPHA-01')).toBe('ALPHA-01');
      expect(sanitizeCellValue('88.50')).toBe('88.50');
      expect(sanitizeCellValue('')).toBe('');
      expect(sanitizeCellValue(null)).toBe('');
      expect(sanitizeCellValue(undefined)).toBe('');
    });
  });

  // =========================================================================
  // 2. OPERATIONS DASHBOARD & AGGREGATIONS
  // =========================================================================
  describe('Operations Dashboard (AdminDAL.getOperationsDashboard)', () => {
    it('should aggregate platform-wide health metrics correctly', async () => {
      const data = await AdminDAL.getOperationsDashboard(adminCtx);

      expect(data).toBeDefined();
      expect(data.metrics).toBeDefined();
      expect(data.metrics.totalRooms).toBeGreaterThanOrEqual(2);
      expect(data.metrics.activeRooms).toBeGreaterThanOrEqual(1);
      expect(data.metrics.totalTeams).toBeGreaterThanOrEqual(2);

      // Users breakdown
      expect(data.metrics.usersByRole.admin).toBeGreaterThanOrEqual(2);
      expect(data.metrics.usersByRole.coordinator).toBeGreaterThanOrEqual(3);
      expect(data.metrics.usersByRole.judge).toBeGreaterThanOrEqual(1);
      expect(data.metrics.usersByRole.participant).toBeGreaterThanOrEqual(1);

      // Deliverables breakdown
      expect(data.metrics.deliverables.submitted).toBeGreaterThanOrEqual(2);
      expect(data.metrics.deliverables.onTime).toBeGreaterThanOrEqual(1);
      expect(data.metrics.deliverables.late).toBeGreaterThanOrEqual(1);

      // Evaluations breakdown
      expect(data.metrics.evaluationsSummary.total).toBeGreaterThanOrEqual(1);
      expect(data.metrics.evaluationsSummary.finalized).toBeGreaterThanOrEqual(1);

      // Publications breakdown
      expect(data.metrics.publications.published).toBeGreaterThanOrEqual(1);
    });

    it('should detect understaffed rooms and trigger actionable operational alerts', async () => {
      const data = await AdminDAL.getOperationsDashboard(adminCtx);

      // Room 2 has only 1 coordinator (< 2), so it must be flagged
      expect(data.metrics.staffing.understaffedRooms).toBeGreaterThanOrEqual(1);

      // Alerts array should have an understaffed room alert
      const staffingAlert = data.alerts.find(
        (a: any) => a.id === `room-staffing-${room2Id}` || a.title.includes('Understaffed Room')
      );
      expect(staffingAlert).toBeDefined();
      expect(staffingAlert?.severity).toBe('warning');
    });

    it('should detect quorum deficits and trigger operational alerts', async () => {
      const data = await AdminDAL.getOperationsDashboard(adminCtx);

      // Round 2 requires 2 judges but has 0 assigned
      const quorumAlert = data.alerts.find(
        (a: any) => a.id === `quorum-deficit-${round2Id}` || a.title.includes('Quorum Deficit')
      );
      expect(quorumAlert).toBeDefined();
      expect(quorumAlert?.severity).toBe('error');
    });

    it('should track upcoming deadlines in upcomingMilestones', async () => {
      const data = await AdminDAL.getOperationsDashboard(adminCtx);

      expect(data.upcomingMilestones).toBeDefined();
      expect(data.upcomingMilestones.deadlines.length).toBeGreaterThanOrEqual(1);
      const deadline = data.upcomingMilestones.deadlines.find((m: any) => m.id === round2Id);
      expect(deadline).toBeDefined();
      expect(deadline?.roomName).toBe('Room 2 (Beta - Understaffed)');
    });
  });

  // =========================================================================
  // 3. GENUINE EXCEL (.xlsx) EXPORT WORKBOOKS
  // =========================================================================
  describe('Excel Workbooks (.xlsx) Verification', () => {
    it('should generate a valid Results workbook with correct zip magic bytes', async () => {
      const buffer = await AdminDAL.exportResultsWorkbook(adminCtx, round1Id);

      expect(buffer).toBeInstanceOf(Buffer);
      expect(buffer.length).toBeGreaterThan(1000);

      // Zip magic bytes: 0x50 0x4B 0x03 0x04 ('PK\x03\x04')
      expect(buffer[0]).toBe(0x50);
      expect(buffer[1]).toBe(0x4b);
      expect(buffer[2]).toBe(0x03);
      expect(buffer[3]).toBe(0x04);

      // Load with ExcelJS and verify sheets and contents
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buffer as any);
      expect(wb.worksheets.length).toBeGreaterThanOrEqual(2);

      const standingsSheet = wb.getWorksheet('Results & Standings');
      expect(standingsSheet).toBeDefined();
      expect(standingsSheet?.getCell('A1').value).toContain('COMMERCIUM v2.0');

      const rubricSheet = wb.getWorksheet('Scoring Rubric & Rules');
      expect(rubricSheet).toBeDefined();
    });

    it('should generate a valid Evaluations workbook with criteria details', async () => {
      const buffer = await AdminDAL.exportEvaluationsWorkbook(adminCtx, {
        roundId: round1Id,
        format: 'xlsx',
        includeCriteria: true,
      });

      expect(buffer[0]).toBe(0x50);
      expect(buffer[1]).toBe(0x4b);

      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buffer as any);
      const summarySheet = wb.getWorksheet('Evaluations Summary');
      expect(summarySheet).toBeDefined();

      const criteriaSheet = wb.getWorksheet('Criterion Breakdown');
      expect(criteriaSheet).toBeDefined();
    });

    it('should generate a valid Submissions roster workbook', async () => {
      const buffer = await AdminDAL.exportSubmissionsWorkbook(adminCtx, {
        roundId: round1Id,
        format: 'xlsx',
        includeHistory: true,
      });

      expect(buffer[0]).toBe(0x50);
      expect(buffer[1]).toBe(0x4b);

      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buffer as any);
      const rosterSheet = wb.getWorksheet('Current Deliverables');
      expect(rosterSheet).toBeDefined();

      const historySheet = wb.getWorksheet('Version Audit History');
      expect(historySheet).toBeDefined();
    });

    it('should generate a valid Platform Operations Overview workbook', async () => {
      const buffer = await AdminDAL.exportOverviewWorkbook(adminCtx, { format: 'xlsx' });

      expect(buffer[0]).toBe(0x50);
      expect(buffer[1]).toBe(0x4b);

      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buffer as any);
      const overviewSheet = wb.getWorksheet('Executive Overview');
      expect(overviewSheet).toBeDefined();

      const roomsSheet = wb.getWorksheet('Rooms & Staffing');
      expect(roomsSheet).toBeDefined();
    });

    it('should generate a valid Audit Logs workbook', async () => {
      const buffer = await AdminDAL.exportAuditLogsWorkbook(adminCtx, { limit: 100 });

      expect(buffer[0]).toBe(0x50);
      expect(buffer[1]).toBe(0x4b);

      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buffer as any);
      const auditSheet = wb.getWorksheet('Cryptographic Audit Trail');
      expect(auditSheet).toBeDefined();
    });

    it('should generate a valid Teams roster workbook', async () => {
      const buffer = await AdminDAL.exportTeamsWorkbook(adminCtx, room1Id);

      expect(buffer[0]).toBe(0x50);
      expect(buffer[1]).toBe(0x4b);

      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buffer as any);
      const teamsSheet = wb.getWorksheet('Participating Teams');
      expect(teamsSheet).toBeDefined();
    });
  });

  // =========================================================================
  // 4. GENUINE PDF (.pdf) EXPORT REPORTS
  // =========================================================================
  describe('PDF Reports (.pdf) Verification', () => {
    it('should generate a valid Results PDF starting with %PDF- header', async () => {
      const buffer = await AdminDAL.exportResultsPdf(adminCtx, round1Id);

      expect(buffer).toBeInstanceOf(Buffer);
      expect(buffer.length).toBeGreaterThan(500);

      const header = buffer.subarray(0, 5).toString('utf-8');
      expect(header).toBe('%PDF-');
    });

    it('should generate a valid Evaluations PDF report', async () => {
      const buffer = await AdminDAL.exportEvaluationsPdf(adminCtx, {
        roundId: round1Id,
        format: 'pdf',
        includeCriteria: true,
      });

      expect(buffer).toBeInstanceOf(Buffer);
      expect(buffer.length).toBeGreaterThan(500);

      const header = buffer.subarray(0, 5).toString('utf-8');
      expect(header).toBe('%PDF-');
    });

    it('should generate a valid Submissions PDF report', async () => {
      const buffer = await AdminDAL.exportSubmissionsPdf(adminCtx, {
        roundId: round1Id,
        format: 'pdf',
        includeHistory: false,
      });

      expect(buffer).toBeInstanceOf(Buffer);
      expect(buffer.length).toBeGreaterThan(500);

      const header = buffer.subarray(0, 5).toString('utf-8');
      expect(header).toBe('%PDF-');
    });

    it('should generate a valid Operations Overview PDF briefing', async () => {
      const buffer = await AdminDAL.exportOverviewPdf(adminCtx, { format: 'pdf' });

      expect(buffer).toBeInstanceOf(Buffer);
      expect(buffer.length).toBeGreaterThan(500);

      const header = buffer.subarray(0, 5).toString('utf-8');
      expect(header).toBe('%PDF-');
    });
  });

  // =========================================================================
  // 5. PUBLICATION FRESHNESS & INTEGRITY IN EXPORTS
  // =========================================================================
  describe('Publication Freshness & Provisional Status Banners in Exports', () => {
    it('should show OFFICIAL CERTIFIED STANDINGS when round publication is fresh', async () => {
      const buffer = await AdminDAL.exportResultsWorkbook(adminCtx, round1Id);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buffer as any);
      const sheet = wb.getWorksheet('Results & Standings');

      expect(sheet?.getCell('A1').value?.toString()).toContain('COMMERCIUM v2.0');
      const statusCell = sheet?.getCell('A3').value?.toString();
      expect(statusCell).toContain('OFFICIAL CERTIFIED RESULTS');
    });

    it('should clearly indicate PROVISIONAL DRAFT when exporting an unpublished round', async () => {
      // Round 2 is unpublished
      const buffer = await AdminDAL.exportResultsWorkbook(adminCtx, round2Id);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buffer as any);
      const sheet = wb.getWorksheet('Results & Standings');

      const statusCell = sheet?.getCell('A3').value?.toString();
      expect(statusCell).toContain('PROVISIONAL DRAFT (UNPUBLISHED)');
    });

    it('should clearly indicate PROVISIONAL (OUTDATED) when publication is invalidated by evaluation reopening', async () => {
      // Reopen eval1 to invalidate Round 1 publication
      await AdminDAL.reopenEvaluation(adminCtx, {
        evaluationId: eval1Id,
        reason: 'Administrative recalculation for export freshness test.',
      });

      const buffer = await AdminDAL.exportResultsWorkbook(adminCtx, round1Id);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buffer as any);
      const sheet = wb.getWorksheet('Results & Standings');

      const statusCell = sheet?.getCell('A3').value?.toString();
      expect(statusCell).toContain('PROVISIONAL (OUTDATED - REVISION REQUIRED');
    });
  });

  // =========================================================================
  // 6. AUTHORIZATION BOUNDARIES & IDOR DEFENSE
  // =========================================================================
  describe('Authorization Boundaries & IDOR Defense', () => {
    it('should allow coordinator to export data for their authorized room', async () => {
      const buffer = await AdminDAL.exportTeamsWorkbook(coordRoom1Ctx, room1Id);
      expect(buffer).toBeInstanceOf(Buffer);
      expect(buffer[0]).toBe(0x50);
    });

    it('should forbid coordinator from exporting data from an unauthorized room', async () => {
      // coordRoom1Ctx is assigned to Room 1 only, trying to access Room 2
      await expect(AdminDAL.exportTeamsWorkbook(coordRoom1Ctx, room2Id)).rejects.toThrow(
        AuthorizationError
      );
    });

    it('should forbid non-admin/non-coordinator (Participant/Judge) from accessing exports', async () => {
      await expect(AdminDAL.exportOverviewWorkbook(participantCtx, { format: 'xlsx' })).rejects.toThrow(
        AuthorizationError
      );
      await expect(AdminDAL.exportOverviewWorkbook(judgeCtx, { format: 'xlsx' })).rejects.toThrow(
        AuthorizationError
      );
    });

    it('should forbid non-admin/non-coordinator from accessing Operations Dashboard', async () => {
      await expect(AdminDAL.getOperationsDashboard(participantCtx)).rejects.toThrow(
        AuthorizationError
      );
      await expect(AdminDAL.getOperationsDashboard(judgeCtx)).rejects.toThrow(
        AuthorizationError
      );
    });
  });

  // =========================================================================
  // 7. HTTP API ROUTE HANDLERS
  // =========================================================================
  describe('HTTP API Route Handlers', () => {
    it('GET /api/admin/overview should return operations dashboard JSON', async () => {
      const req = new NextRequest('http://localhost:3000/api/admin/overview', {
        headers: { authorization: `Bearer ${adminToken}` },
      });
      const res = await getOverviewApi(req);
      expect(res.status).toBe(200);

      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.data.metrics).toBeDefined();
      expect(json.data.alerts).toBeDefined();
    });

    it('GET /api/admin/export/results?format=xlsx should return openxml spreadsheet', async () => {
      const req = new NextRequest(`http://localhost:3000/api/admin/export/results?roundId=${round1Id}&format=xlsx`, {
        headers: { authorization: `Bearer ${adminToken}` },
      });
      const res = await exportResultsApi(req);
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toContain('openxmlformats-officedocument.spreadsheetml.sheet');
      expect(res.headers.get('Content-Disposition')).toContain(`results-${round1Id}.xlsx`);

      const bytes = await res.arrayBuffer();
      expect(bytes.byteLength).toBeGreaterThan(1000);
    });

    it('GET /api/admin/export/results?format=pdf should return application/pdf', async () => {
      const req = new NextRequest(`http://localhost:3000/api/admin/export/results?roundId=${round1Id}&format=pdf`, {
        headers: { authorization: `Bearer ${adminToken}` },
      });
      const res = await exportResultsApi(req);
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toBe('application/pdf');
      expect(res.headers.get('Content-Disposition')).toContain(`results-${round1Id}.pdf`);

      const bytes = await res.arrayBuffer();
      expect(bytes.byteLength).toBeGreaterThan(500);
    });

    it('GET /api/admin/export/evaluations?format=xlsx should return openxml spreadsheet', async () => {
      const req = new NextRequest(`http://localhost:3000/api/admin/export/evaluations?roundId=${round1Id}&format=xlsx&includeCriteria=true`, {
        headers: { authorization: `Bearer ${adminToken}` },
      });
      const res = await exportEvaluationsApi(req);
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toContain('openxmlformats-officedocument.spreadsheetml.sheet');
    });

    it('GET /api/admin/export/submissions?format=pdf should return application/pdf', async () => {
      const req = new NextRequest(`http://localhost:3000/api/admin/export/submissions?roundId=${round1Id}&format=pdf`, {
        headers: { authorization: `Bearer ${adminToken}` },
      });
      const res = await exportSubmissionsApi(req);
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toBe('application/pdf');
    });

    it('GET /api/admin/export/overview?format=xlsx should return openxml spreadsheet', async () => {
      const req = new NextRequest('http://localhost:3000/api/admin/export/overview?format=xlsx', {
        headers: { authorization: `Bearer ${adminToken}` },
      });
      const res = await exportOverviewApi(req);
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toContain('openxmlformats-officedocument.spreadsheetml.sheet');
    });

    it('GET /api/admin/export/audit-logs?format=xlsx should return openxml spreadsheet', async () => {
      const req = new NextRequest('http://localhost:3000/api/admin/export/audit-logs?format=xlsx', {
        headers: { authorization: `Bearer ${adminToken}` },
      });
      const res = await exportAuditLogsApi(req);
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toContain('openxmlformats-officedocument.spreadsheetml.sheet');
    });

    it('GET /api/admin/export/teams?format=xlsx should return openxml spreadsheet', async () => {
      const req = new NextRequest(`http://localhost:3000/api/admin/export/teams?roomId=${room1Id}&format=xlsx`, {
        headers: { authorization: `Bearer ${adminToken}` },
      });
      const res = await exportTeamsApi(req);
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toContain('openxmlformats-officedocument.spreadsheetml.sheet');
    });

    it('should reject unauthenticated request with 401', async () => {
      const req = new NextRequest('http://localhost:3000/api/admin/overview');
      const res = await getOverviewApi(req);
      expect(res.status).toBe(401);
    });

    it('should reject unauthorized role (Participant) with 403 on export API', async () => {
      const req = new NextRequest(`http://localhost:3000/api/admin/export/results?roundId=${round1Id}&format=xlsx`, {
        headers: { authorization: `Bearer ${participantToken}` },
      });
      const res = await exportResultsApi(req);
      expect(res.status).toBe(403);
    });
  });
});
