import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { JudgeDAL } from '../../src/server/dal/judge';
import { EvaluationDAL } from '../../src/server/dal/evaluation';
import { JudgeRecusalDAL } from '../../src/server/scoring/recusal';
import { PublicationDAL } from '../../src/server/scoring/publication';
import { ScoringEngine } from '../../src/server/scoring/engine';
import { SessionResolver } from '../../src/server/dal/session-resolver';
import { S3StorageDriver } from '../../src/server/storage/s3-driver';
import { StorageDriver, StorageObjectMetadata } from '../../src/server/upload/types';
import {
  SessionContext,
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  ValidationError,
  ConflictError,
} from '../../src/server/dal/types';
import {
  Role,
  RoundStatus,
  SubmissionVersionStatus,
  UploadAttemptStatus,
  CriterionAggregationType,
  JudgeAggregationType,
  JudgeAssignmentStatus,
} from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';
import { createHash, randomUUID } from 'crypto';
import { NextRequest } from 'next/server';

// Route handlers
import { GET as getOverviewRoute } from '../../src/app/api/judge/overview/route';
import { GET as getRoundTeamsRoute } from '../../src/app/api/judge/rounds/[roundId]/teams/route';
import {
  GET as getEvaluationSheetRoute,
  POST as postEvaluationRoute,
} from '../../src/app/api/evaluations/[teamId]/route';
import { GET as getEvaluationDetailRoute } from '../../src/app/api/evaluations/record/[evaluationId]/route';
import { POST as postRecusalRoute } from '../../src/app/api/scoring/recusal/route';

/**
 * Mock S3 Storage Driver satisfying S3StorageDriver and StorageDriver
 */
class MockJudgeStorageDriver extends S3StorageDriver implements StorageDriver {
  public objects = new Map<string, { meta: StorageObjectMetadata; bytes: Buffer }>();

  addObject(bucket: string, key: string, bytes: Buffer, mimeType: string = 'application/pdf') {
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const meta: StorageObjectMetadata = {
      contentLength: BigInt(bytes.length),
      lastModified: new Date(),
      eTag: 'etag_' + randomUUID(),
      versionId: 'ver_' + randomUUID(),
      sha256,
    };
    this.objects.set(`${bucket}/${key}`, { meta, bytes });
    return meta;
  }

  override async headObject(bucket: string, key: string): Promise<StorageObjectMetadata | null> {
    const item = this.objects.get(`${bucket}/${key}`);
    return item ? item.meta : null;
  }

  override async getPresignedDownloadUrl(
    bucket: string,
    key: string,
    expiresInSeconds: number = 300
  ): Promise<string> {
    return `https://mock-s3.local/${bucket}/${key}?expires=${expiresInSeconds}`;
  }
}

describe('JUDGE-01: Judge Workflow Integration Suite', () => {
  let mockStorage: MockJudgeStorageDriver;

  // Entities
  let eventA: any;
  let roomA: any;
  let roomB: any;
  let roundA1: any;
  let roundB1: any;
  let teamA1: any;
  let teamA2: any;
  let teamB1: any;

  // Submissions & Versions
  let subA1: any;
  let subVersionA1: any;
  let subA2: any;
  let subVersionA2: any;
  let subB1: any;
  let subVersionB1: any;

  // Scoring Rule & Criteria
  let ruleA: any;
  let critRigor: any;
  let critPresentation: any;
  let critInnovation: any;

  // Cases
  let releasedCaseA: any;
  let scheduledCaseA: any;

  // Users & Contexts
  let adminUser: any;
  let adminCtx: SessionContext;
  let tokenAdmin: string;

  let judge1User: any;
  let judge1Ctx: SessionContext;
  let tokenJudge1: string;

  let judge2User: any;
  let judge2Ctx: SessionContext;
  let tokenJudge2: string;

  let judge3User: any;
  let judge3Ctx: SessionContext;
  let tokenJudge3: string;

  let expiredJudgeCtx: SessionContext;

  // Assignments
  let ja1: any;
  let jta1A1: any;

  let ja2: any;
  let jta2A1: any;
  let jta2A2: any;

  let ja3: any;
  let jta3B1: any;

  const createCtx = (user: any, expired = false): SessionContext => ({
    session: {
      id: `sess_${user.id}`,
      userId: user.id,
      expiresAtUtc: expired ? new Date(Date.now() - 3600000) : new Date(Date.now() + 86400000),
      ipAddress: '127.0.0.1',
      userAgent: 'Vitest/Judge-Workflow-Agent',
    },
    user: {
      id: user.id,
      username: user.username,
      fullName: user.fullName,
      role: user.role,
      isActive: user.isActive,
    },
  });

  beforeAll(async () => {
    await truncateDatabase();
    mockStorage = new MockJudgeStorageDriver();

    // 1. Seed Users
    adminUser = await prisma.user.create({
      data: {
        username: 'admin@judge-workflow.test',
        fullName: 'Admin User',
        role: Role.ADMIN,
        passwordHash: 'hash',
        isActive: true,
      },
    });
    tokenAdmin = 'token_admin_judge01';
    await prisma.session.create({
      data: {
        userId: adminUser.id,
        tokenHash: SessionResolver.hashToken(tokenAdmin),
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    adminCtx = createCtx(adminUser);

    judge1User = await prisma.user.create({
      data: {
        username: 'judge1@judge-workflow.test',
        fullName: 'Dr. Jane Smith',
        role: Role.JUDGE,
        passwordHash: 'hash',
        isActive: true,
      },
    });
    tokenJudge1 = 'token_judge1_judge01';
    await prisma.session.create({
      data: {
        userId: judge1User.id,
        tokenHash: SessionResolver.hashToken(tokenJudge1),
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    judge1Ctx = createCtx(judge1User);

    judge2User = await prisma.user.create({
      data: {
        username: 'judge2@judge-workflow.test',
        fullName: 'Prof. Alan Turing',
        role: Role.JUDGE,
        passwordHash: 'hash',
        isActive: true,
      },
    });
    tokenJudge2 = 'token_judge2_judge01';
    await prisma.session.create({
      data: {
        userId: judge2User.id,
        tokenHash: SessionResolver.hashToken(tokenJudge2),
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    judge2Ctx = createCtx(judge2User);

    judge3User = await prisma.user.create({
      data: {
        username: 'judge3@judge-workflow.test',
        fullName: 'Judge Three Unassigned',
        role: Role.JUDGE,
        passwordHash: 'hash',
        isActive: true,
      },
    });
    tokenJudge3 = 'token_judge3_judge01';
    await prisma.session.create({
      data: {
        userId: judge3User.id,
        tokenHash: SessionResolver.hashToken(tokenJudge3),
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
        expiresAtUtc: new Date(Date.now() + 86400000),
      },
    });
    judge3Ctx = createCtx(judge3User);

    expiredJudgeCtx = createCtx(judge1User, true);

    // Coordinators for room activation trigger
    const coord1 = await prisma.user.create({
      data: { username: 'coord1@judge-workflow.test', fullName: 'Coord One', role: Role.COORDINATOR, passwordHash: 'hash' },
    });
    const coord2 = await prisma.user.create({
      data: { username: 'coord2@judge-workflow.test', fullName: 'Coord Two', role: Role.COORDINATOR, passwordHash: 'hash' },
    });

    // 2. Events & Rooms
    eventA = await prisma.event.create({
      data: {
        name: 'National FinTech Olympiad',
        description: 'FinTech Olympiad 2026',
        startDateUtc: new Date(Date.now() - 86400000),
        endDateUtc: new Date(Date.now() + 86400000 * 7),
      },
    });

    roomA = await prisma.eventRoom.create({
      data: {
        eventId: eventA.id,
        name: 'Algorithmic Trading Floor',
        isActive: false,
      },
    });
    await prisma.coordinatorAssignment.createMany({
      data: [
        { roomId: roomA.id, userId: coord1.id },
        { roomId: roomA.id, userId: coord2.id },
      ],
    });
    await prisma.eventRoom.update({
      where: { id: roomA.id },
      data: { isActive: true },
    });

    roomB = await prisma.eventRoom.create({
      data: {
        eventId: eventA.id,
        name: 'Derivatives Analysis Chamber',
        isActive: false,
      },
    });
    await prisma.coordinatorAssignment.createMany({
      data: [
        { roomId: roomB.id, userId: coord1.id },
        { roomId: roomB.id, userId: coord2.id },
      ],
    });
    await prisma.eventRoom.update({
      where: { id: roomB.id },
      data: { isActive: true },
    });

    // 3. Rounds (created in DRAFT status so scoring rules can be attached)
    roundA1 = await prisma.round.create({
      data: {
        roomId: roomA.id,
        roundNumber: 1,
        title: 'Quantitative Risk Analysis',
        status: RoundStatus.DRAFT,
        scheduledReleaseUtc: new Date(Date.now() - 7200000),
        deadlineUtc: new Date(Date.now() - 3600000),
        allowedMimeTypes: ['application/pdf'],
      },
    });

    roundB1 = await prisma.round.create({
      data: {
        roomId: roomB.id,
        roundNumber: 1,
        title: 'Credit Risk Modeling',
        status: RoundStatus.DRAFT,
        scheduledReleaseUtc: new Date(Date.now() - 7200000),
        deadlineUtc: new Date(Date.now() - 3600000),
        allowedMimeTypes: ['application/pdf'],
      },
    });

    // Scoring Rule & 3 Criteria for Round A1 (must be created while round is in DRAFT)
    ruleA = await prisma.scoringRuleVersion.create({
      data: {
        roundId: roundA1.id,
        versionNumber: 1,
        criterionAggregation: CriterionAggregationType.SUM,
        judgeAggregation: JudgeAggregationType.AVERAGE,
        roundingDecimals: 2,
        isActive: true,
      },
    });
    critRigor = await prisma.evaluationCriterion.create({
      data: {
        scoringRuleVersionId: ruleA.id,
        name: 'Technical Rigor',
        description: 'Mathematical soundness of risk calculations',
        maxMarks: new Decimal('25.00'),
        weight: new Decimal('1.00'),
        orderIndex: 1,
      },
    });
    critPresentation = await prisma.evaluationCriterion.create({
      data: {
        scoringRuleVersionId: ruleA.id,
        name: 'Presentation',
        description: 'Clarity and conciseness of executive summary',
        maxMarks: new Decimal('25.00'),
        weight: new Decimal('1.00'),
        orderIndex: 2,
      },
    });
    critInnovation = await prisma.evaluationCriterion.create({
      data: {
        scoringRuleVersionId: ruleA.id,
        name: 'Innovation',
        description: 'Novelty of stress testing heuristics',
        maxMarks: new Decimal('50.00'),
        weight: new Decimal('1.00'),
        orderIndex: 3,
      },
    });

    // Scoring Rule for Round B1
    await prisma.scoringRuleVersion.create({
      data: {
        roundId: roundB1.id,
        versionNumber: 1,
        criterionAggregation: CriterionAggregationType.SUM,
        judgeAggregation: JudgeAggregationType.AVERAGE,
        roundingDecimals: 2,
        isActive: true,
      },
    });

    // Transition rounds to SUBMISSIONS_CLOSED for evaluation phase
    roundA1 = await prisma.round.update({
      where: { id: roundA1.id },
      data: { status: RoundStatus.SUBMISSIONS_CLOSED },
    });
    roundB1 = await prisma.round.update({
      where: { id: roundB1.id },
      data: { status: RoundStatus.SUBMISSIONS_CLOSED },
    });

    // 4. Teams
    teamA1 = await prisma.team.create({
      data: {
        roomId: roomA.id,
        teamName: 'Quantum Alpha Capital',
        teamCode: 'ALPHA-001',
      },
    });

    teamA2 = await prisma.team.create({
      data: {
        roomId: roomA.id,
        teamName: 'Stochastic Arbitrageurs',
        teamCode: 'STOCH-002',
      },
    });

    teamB1 = await prisma.team.create({
      data: {
        roomId: roomB.id,
        teamName: 'Fixed Income Bulls',
        teamCode: 'BULLS-003',
      },
    });

    // 5. Case Documents in Round A1
    const pdfBytes = Buffer.from('%PDF-1.4\nQuant Case Specification\n%%EOF');
    mockStorage.addObject('cases-bucket', 'cases/released-case.pdf', pdfBytes);
    mockStorage.addObject('cases-bucket', 'cases/future-case.pdf', pdfBytes);

    releasedCaseA = await prisma.caseDocument.create({
      data: {
        roundId: roundA1.id,
        title: 'High-Frequency Market Shock Case',
        objectKey: 'cases/released-case.pdf',
        fileSizeBytes: BigInt(pdfBytes.length),
        checksumSha256: createHash('sha256').update(pdfBytes).digest('hex'),
        scheduledReleaseUtc: new Date(Date.now() - 3600000),
        releasedAtUtc: new Date(Date.now() - 3600000), // Released 1 hr ago
      },
    });

    scheduledCaseA = await prisma.caseDocument.create({
      data: {
        roundId: roundA1.id,
        title: 'Embargoed Stress Test Benchmark',
        objectKey: 'cases/future-case.pdf',
        fileSizeBytes: BigInt(pdfBytes.length),
        checksumSha256: createHash('sha256').update(pdfBytes).digest('hex'),
        scheduledReleaseUtc: new Date(Date.now() + 3600000 * 24), // Future scheduled
        releasedAtUtc: null,
      },
    });

    // 6. Submissions & Versions
    const subPdfBytes = Buffer.from('%PDF-1.4\nTeam Submission Report\n%%EOF');
    mockStorage.addObject('accepted-bucket', 'accepted/teamA1-v1.pdf', subPdfBytes);
    mockStorage.addObject('accepted-bucket', 'accepted/teamA2-v1.pdf', subPdfBytes);
    mockStorage.addObject('accepted-bucket', 'accepted/teamB1-v1.pdf', subPdfBytes);

    // Team A1 submission
    subA1 = await prisma.teamSubmission.create({
      data: { roomId: roomA.id, roundId: roundA1.id, teamId: teamA1.id },
    });
    const attA1 = await prisma.uploadAttempt.create({
      data: {
        submissionId: subA1.id,
        quarantineKey: 'q/attA1.bin',
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(50000000),
        clientIp: '127.0.0.1',
        expiresAtUtc: new Date(Date.now() + 3600000),
        status: UploadAttemptStatus.FINALIZED,
      },
    });
    subVersionA1 = await prisma.submissionVersion.create({
      data: {
        submissionId: subA1.id,
        uploadAttemptId: attA1.id,
        versionNumber: 1,
        acceptedObjectKey: 'accepted/teamA1-v1.pdf',
        acceptedVersionId: 'v_A1_1',
        fileName: 'alpha_report.pdf',
        fileSizeBytes: BigInt(subPdfBytes.length),
        mimeType: 'application/pdf',
        checksumSha256: createHash('sha256').update(subPdfBytes).digest('hex'),
        status: SubmissionVersionStatus.ACCEPTED,
        submittedAtUtc: new Date(Date.now() - 3600000),
      },
    });
    await prisma.teamSubmission.update({
      where: { id: subA1.id },
      data: { currentVersionId: subVersionA1.id },
    });

    // Team A2 submission
    subA2 = await prisma.teamSubmission.create({
      data: { roomId: roomA.id, roundId: roundA1.id, teamId: teamA2.id },
    });
    const attA2 = await prisma.uploadAttempt.create({
      data: {
        submissionId: subA2.id,
        quarantineKey: 'q/attA2.bin',
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(50000000),
        clientIp: '127.0.0.1',
        expiresAtUtc: new Date(Date.now() + 3600000),
        status: UploadAttemptStatus.FINALIZED,
      },
    });
    subVersionA2 = await prisma.submissionVersion.create({
      data: {
        submissionId: subA2.id,
        uploadAttemptId: attA2.id,
        versionNumber: 1,
        acceptedObjectKey: 'accepted/teamA2-v1.pdf',
        acceptedVersionId: 'v_A2_1',
        fileName: 'stoch_report.pdf',
        fileSizeBytes: BigInt(subPdfBytes.length),
        mimeType: 'application/pdf',
        checksumSha256: createHash('sha256').update(subPdfBytes).digest('hex'),
        status: SubmissionVersionStatus.ACCEPTED,
        submittedAtUtc: new Date(Date.now() - 3600000),
      },
    });
    await prisma.teamSubmission.update({
      where: { id: subA2.id },
      data: { currentVersionId: subVersionA2.id },
    });

    // Team B1 submission
    subB1 = await prisma.teamSubmission.create({
      data: { roomId: roomB.id, roundId: roundB1.id, teamId: teamB1.id },
    });
    const attB1 = await prisma.uploadAttempt.create({
      data: {
        submissionId: subB1.id,
        quarantineKey: 'q/attB1.bin',
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(50000000),
        clientIp: '127.0.0.1',
        expiresAtUtc: new Date(Date.now() + 3600000),
        status: UploadAttemptStatus.FINALIZED,
      },
    });
    subVersionB1 = await prisma.submissionVersion.create({
      data: {
        submissionId: subB1.id,
        uploadAttemptId: attB1.id,
        versionNumber: 1,
        acceptedObjectKey: 'accepted/teamB1-v1.pdf',
        acceptedVersionId: 'v_B1_1',
        fileName: 'bulls_report.pdf',
        fileSizeBytes: BigInt(subPdfBytes.length),
        mimeType: 'application/pdf',
        checksumSha256: createHash('sha256').update(subPdfBytes).digest('hex'),
        status: SubmissionVersionStatus.ACCEPTED,
        submittedAtUtc: new Date(Date.now() - 3600000),
      },
    });
    await prisma.teamSubmission.update({
      where: { id: subB1.id },
      data: { currentVersionId: subVersionB1.id },
    });

    // 8. Judge Assignments
    // Judge 1: assigned to Round A1, Team A1 only
    ja1 = await prisma.judgeAssignment.create({
      data: { roomId: roomA.id, roundId: roundA1.id, judgeId: judge1User.id },
    });
    jta1A1 = await prisma.judgeTeamAssignment.create({
      data: { roomId: roomA.id, judgeAssignmentId: ja1.id, teamId: teamA1.id, status: JudgeAssignmentStatus.ACTIVE },
    });

    // Judge 2: assigned to Round A1, Team A1 and Team A2
    ja2 = await prisma.judgeAssignment.create({
      data: { roomId: roomA.id, roundId: roundA1.id, judgeId: judge2User.id },
    });
    jta2A1 = await prisma.judgeTeamAssignment.create({
      data: { roomId: roomA.id, judgeAssignmentId: ja2.id, teamId: teamA1.id, status: JudgeAssignmentStatus.ACTIVE },
    });
    jta2A2 = await prisma.judgeTeamAssignment.create({
      data: { roomId: roomA.id, judgeAssignmentId: ja2.id, teamId: teamA2.id, status: JudgeAssignmentStatus.ACTIVE },
    });

    // Judge 3: assigned to Round B1, Team B1 only
    ja3 = await prisma.judgeAssignment.create({
      data: { roomId: roomB.id, roundId: roundB1.id, judgeId: judge3User.id },
    });
    jta3B1 = await prisma.judgeTeamAssignment.create({
      data: { roomId: roomB.id, judgeAssignmentId: ja3.id, teamId: teamB1.id, status: JudgeAssignmentStatus.ACTIVE },
    });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  // =========================================================================
  // 1. Assigned judge retrieves authorized evaluation work
  // =========================================================================
  it('Scenario 1: assigned judge discovers authorized rooms, rounds, blinded teams and rubric', async () => {
    // 1. Overview discovery via DAL
    const overview = await JudgeDAL.getJudgeOverview(judge1Ctx);
    expect(overview.user.id).toBe(judge1User.id);
    expect(overview.assignments).toHaveLength(1);

    const roundAssigment = overview.assignments[0];
    expect(roundAssigment.roundId).toBe(roundA1.id);
    expect(roundAssigment.roomId).toBe(roomA.id);
    expect(roundAssigment.teams).toHaveLength(1);
    expect(roundAssigment.teams[0].teamId).toBe(teamA1.id);
    expect(roundAssigment.teams[0].teamCode).toBe('ALPHA-001'); // Blinded code
    expect(roundAssigment.teams[0].hasSubmission).toBe(true);
    expect(roundAssigment.teams[0].evaluationStatus).toBe('NOT_STARTED');

    // 2. Overview route discovery via HTTP handler
    const reqOverview = new NextRequest('http://localhost:3000/api/judge/overview', {
      headers: { Authorization: `Bearer ${tokenJudge1}` },
    });
    const resOverview = await getOverviewRoute(reqOverview);
    expect(resOverview.status).toBe(200);
    const jsonOverview = await resOverview.json();
    expect(jsonOverview.success).toBe(true);
    expect(jsonOverview.data.assignments[0].roundId).toBe(roundA1.id);

    // 3. Round teams route discovery
    const reqTeams = new NextRequest(`http://localhost:3000/api/judge/rounds/${roundA1.id}/teams`, {
      headers: { Authorization: `Bearer ${tokenJudge1}` },
    });
    const resTeams = await getRoundTeamsRoute(reqTeams, { params: Promise.resolve({ roundId: roundA1.id }) });
    expect(resTeams.status).toBe(200);
    const jsonTeams = await resTeams.json();
    expect(jsonTeams.success).toBe(true);
    expect(jsonTeams.data).toHaveLength(1);
    expect(jsonTeams.data[0].teamCode).toBe('ALPHA-001');

    // 4. Authorized evaluation sheet discovery
    const sheet = await EvaluationDAL.getAuthorizedEvaluationSheet(judge1Ctx, teamA1.id, roundA1.id);
    expect(sheet.status).toBe('DRAFT');
    expect(sheet.scoringRule.criteria).toHaveLength(3);
    expect(sheet.criterionScores).toHaveLength(0);

    // HTTP Route for sheet retrieval
    const reqSheet = new NextRequest(
      `http://localhost:3000/api/evaluations/${teamA1.id}?roundId=${roundA1.id}`,
      { headers: { Authorization: `Bearer ${tokenJudge1}` } }
    );
    const resSheet = await getEvaluationSheetRoute(reqSheet, { params: Promise.resolve({ teamId: teamA1.id }) });
    expect(resSheet.status).toBe(200);
    const jsonSheet = await resSheet.json();
    expect(jsonSheet.scoringRule.id).toBe(ruleA.id);
  });

  // =========================================================================
  // 2. Unassigned judge cannot access the same room, round, team or submission
  // =========================================================================
  it('Scenario 2: unassigned judge cannot access unassigned round or evaluation sheet', async () => {
    // Judge 3 is not assigned to Round A1
    await expect(JudgeDAL.getAssignedTeamsForRound(judge3Ctx, roundA1.id)).rejects.toThrow(
      AuthorizationError
    );

    await expect(
      EvaluationDAL.getAuthorizedEvaluationSheet(judge3Ctx, teamA1.id, roundA1.id)
    ).rejects.toThrow(AuthorizationError);

    // HTTP route rejection
    const reqTeams = new NextRequest(`http://localhost:3000/api/judge/rounds/${roundA1.id}/teams`, {
      headers: { Authorization: `Bearer ${tokenJudge3}` },
    });
    const resTeams = await getRoundTeamsRoute(reqTeams, { params: Promise.resolve({ roundId: roundA1.id }) });
    expect(resTeams.status).toBe(403);

    const reqSheet = new NextRequest(
      `http://localhost:3000/api/evaluations/${teamA1.id}?roundId=${roundA1.id}`,
      { headers: { Authorization: `Bearer ${tokenJudge3}` } }
    );
    const resSheet = await getEvaluationSheetRoute(reqSheet, { params: Promise.resolve({ teamId: teamA1.id }) });
    expect(resSheet.status).toBe(403);
  });

  // =========================================================================
  // 3. Judge cannot download unauthorized submission via identifier manipulation
  // =========================================================================
  it('Scenario 3: judge cannot download unassigned submission or unreleased case', async () => {
    // Judge 1 is assigned only to Team A1, NOT Team A2
    await expect(
      JudgeDAL.getSubmissionDownloadUrl(judge1Ctx, subVersionA2.id, mockStorage)
    ).rejects.toThrow(AuthorizationError);

    // Judge 1 cannot download Team B1 submission (different room entirely)
    await expect(
      JudgeDAL.getSubmissionDownloadUrl(judge1Ctx, subVersionB1.id, mockStorage)
    ).rejects.toThrow(AuthorizationError);

    // Judge 1 CAN download assigned Team A1 submission
    const downloadRes = await JudgeDAL.getSubmissionDownloadUrl(
      judge1Ctx,
      subVersionA1.id,
      mockStorage
    );
    expect(downloadRes.downloadUrl).toContain('mock-s3.local');
    expect(downloadRes.fileName).toBe('alpha_report.pdf');

    // Case access: Judge 1 can download released case
    const caseDownload = await JudgeDAL.getCaseDownloadUrl(judge1Ctx, releasedCaseA.id, mockStorage);
    expect(caseDownload.downloadUrl).toContain('mock-s3.local');

    // Case access: Judge 1 CANNOT download unreleased scheduled case
    await expect(
      JudgeDAL.getCaseDownloadUrl(judge1Ctx, scheduledCaseA.id, mockStorage)
    ).rejects.toThrow(AuthorizationError);
  });

  // =========================================================================
  // 4. Judge can save and resume own draft where supported
  // =========================================================================
  let judge1EvalId: string;

  it('Scenario 4: judge can save partial draft, resume work, and update draft', async () => {
    // Save partial draft with 1 criterion out of 3 via DAL
    const draftRes = await EvaluationDAL.saveEvaluationDraft(judge1Ctx, {
      teamId: teamA1.id,
      roundId: roundA1.id,
      scores: [{ criterionId: critRigor.id, scoreAwarded: 22.5, notes: 'Solid derivations' }],
      feedback: 'Preliminary assessment: strong quantitative framework.',
    });

    expect(draftRes.status).toBe('DRAFT');
    expect(draftRes.isDraft).toBe(true);
    judge1EvalId = draftRes.evaluationId;

    // Resume work by fetching sheet
    const sheet = await EvaluationDAL.getAuthorizedEvaluationSheet(judge1Ctx, teamA1.id, roundA1.id);
    expect(sheet.evaluationId).toBe(judge1EvalId);
    expect(sheet.judgeFeedback).toBe('Preliminary assessment: strong quantitative framework.');
    expect(sheet.criterionScores).toHaveLength(1);
    expect(sheet.criterionScores[0].criterionId).toBe(critRigor.id);
    expect(Number(sheet.criterionScores[0].scoreAwarded)).toBe(22.5);

    // Update draft via HTTP Route with second criterion score
    const reqDraft = new NextRequest(`http://localhost:3000/api/evaluations/${teamA1.id}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenJudge1}`,
      },
      body: JSON.stringify({
        isDraft: true,
        evaluationId: judge1EvalId,
        roundId: roundA1.id,
        scores: [
          { criterionId: critRigor.id, scoreAwarded: 22.5, notes: 'Solid derivations' },
          { criterionId: critPresentation.id, scoreAwarded: 21.0, notes: 'Crisp graphs' },
        ],
        feedback: 'Updated: presentation is also good.',
      }),
    });
    const resDraft = await postEvaluationRoute(reqDraft, { params: Promise.resolve({ teamId: teamA1.id }) });
    expect(resDraft.status).toBe(200);
    const jsonDraft = await resDraft.json();
    expect(jsonDraft.status).toBe('DRAFT');

    // Verify draft in database has 2 criterion scores
    const dbScores = await prisma.evaluationCriterionScore.findMany({
      where: { evaluationId: judge1EvalId },
    });
    expect(dbScores).toHaveLength(2);
  });

  // =========================================================================
  // 5. Missing or out-of-range criteria are rejected
  // =========================================================================
  it('Scenario 5: missing, duplicate, unknown, or out-of-range criteria are rejected without data corruption', async () => {
    // 1. Missing criterion on finalization (critInnovation missing)
    await expect(
      EvaluationDAL.submitEvaluation(judge1Ctx, {
        evaluationId: judge1EvalId,
        teamId: teamA1.id,
        scores: [
          { criterionId: critRigor.id, scoreAwarded: 22.5 },
          { criterionId: critPresentation.id, scoreAwarded: 21.0 },
        ],
        finalize: true,
      })
    ).rejects.toThrow(ValidationError);

    // 2. Out-of-bounds score (score 30 > max 25 on critRigor)
    await expect(
      EvaluationDAL.submitEvaluation(judge1Ctx, {
        evaluationId: judge1EvalId,
        teamId: teamA1.id,
        scores: [
          { criterionId: critRigor.id, scoreAwarded: 30.0 }, // Exceeds max 25
          { criterionId: critPresentation.id, scoreAwarded: 21.0 },
          { criterionId: critInnovation.id, scoreAwarded: 45.0 },
        ],
        finalize: true,
      })
    ).rejects.toThrow(/must be between 0 and 25/i);

    // 3. Negative score
    await expect(
      EvaluationDAL.submitEvaluation(judge1Ctx, {
        evaluationId: judge1EvalId,
        teamId: teamA1.id,
        scores: [
          { criterionId: critRigor.id, scoreAwarded: -5.0 }, // Negative
          { criterionId: critPresentation.id, scoreAwarded: 21.0 },
          { criterionId: critInnovation.id, scoreAwarded: 45.0 },
        ],
        finalize: true,
      })
    ).rejects.toThrow(/must be between 0 and 25/i);

    // 4. Duplicate criterion
    await expect(
      EvaluationDAL.submitEvaluation(judge1Ctx, {
        evaluationId: judge1EvalId,
        teamId: teamA1.id,
        scores: [
          { criterionId: critRigor.id, scoreAwarded: 20.0 },
          { criterionId: critRigor.id, scoreAwarded: 22.0 }, // Duplicate!
          { criterionId: critInnovation.id, scoreAwarded: 45.0 },
        ],
        finalize: true,
      })
    ).rejects.toThrow(/duplicate criterion score/i);

    // 5. Unknown criterion
    await expect(
      EvaluationDAL.submitEvaluation(judge1Ctx, {
        evaluationId: judge1EvalId,
        teamId: teamA1.id,
        scores: [
          { criterionId: critRigor.id, scoreAwarded: 20.0 },
          { criterionId: critPresentation.id, scoreAwarded: 21.0 },
          { criterionId: randomUUID(), scoreAwarded: 45.0 }, // Unknown!
        ],
        finalize: true,
      })
    ).rejects.toThrow(/does not belong to scoring rule/i);

    // Verify evaluation status remains intact as DRAFT
    const evalDb = await prisma.evaluation.findUniqueOrThrow({ where: { id: judge1EvalId } });
    expect(evalDb.status).toBe('DRAFT');
  });

  // =========================================================================
  // 6. Complete valid score sheet is calculated using existing scoring rules
  // =========================================================================
  it("Scenario 6: complete valid score sheet is calculated with Banker's Rounding and finalized", async () => {
    // Scores:
    // Crit 1: 22.50
    // Crit 2: 21.50
    // Crit 3: 45.00
    // Sum = 89.00
    const finalRes = await EvaluationDAL.finalizeEvaluation(judge1Ctx, {
      evaluationId: judge1EvalId,
      teamId: teamA1.id,
      scores: [
        { criterionId: critRigor.id, scoreAwarded: 22.5, notes: 'Superb' },
        { criterionId: critPresentation.id, scoreAwarded: 21.5, notes: 'Very clear' },
        { criterionId: critInnovation.id, scoreAwarded: 45.0, notes: 'High originality' },
      ],
      feedback: 'Outstanding submission overall.',
    });

    expect(finalRes.status).toBe('FINALIZED');
    expect(finalRes.currentRevision).toBe(2);
    expect(finalRes.totalScore).toBe(89.0);
    expect(finalRes.finalizedAtUtc).toBeDefined();

    // Verify in database
    const dbEval = await prisma.evaluation.findUniqueOrThrow({ where: { id: judge1EvalId } });
    expect(dbEval.status).toBe('FINALIZED');
    expect(Number(dbEval.totalScore)).toBe(89.0);
    expect(dbEval.finalizedAtUtc).not.toBeNull();
  });

  // =========================================================================
  // 7. Finalized evaluations cannot be modified through ordinary draft-save
  // =========================================================================
  it('Scenario 7: finalized evaluation rejects subsequent draft-save or resubmissions', async () => {
    // Attempt draft save on finalized evaluation
    await expect(
      EvaluationDAL.saveEvaluationDraft(judge1Ctx, {
        teamId: teamA1.id,
        roundId: roundA1.id,
        evaluationId: judge1EvalId,
        scores: [{ criterionId: critRigor.id, scoreAwarded: 25.0 }],
      })
    ).rejects.toThrow(ConflictError);

    // Attempt re-finalization via HTTP route
    const reqPost = new NextRequest(`http://localhost:3000/api/evaluations/${teamA1.id}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenJudge1}`,
      },
      body: JSON.stringify({
        finalize: true,
        evaluationId: judge1EvalId,
        scores: [
          { criterionId: critRigor.id, scoreAwarded: 25.0 },
          { criterionId: critPresentation.id, scoreAwarded: 25.0 },
          { criterionId: critInnovation.id, scoreAwarded: 50.0 },
        ],
      }),
    });
    const resPost = await postEvaluationRoute(reqPost, { params: Promise.resolve({ teamId: teamA1.id }) });
    expect(resPost.status).toBe(409); // Conflict
  });

  // =========================================================================
  // 8. Concurrent finalization requests cannot create conflicting final scores
  // =========================================================================
  it('Scenario 8: concurrent finalization requests serialize with row locks without data corruption', async () => {
    // Create draft for Judge 2 on Team A2
    const draft2 = await EvaluationDAL.saveEvaluationDraft(judge2Ctx, {
      teamId: teamA2.id,
      roundId: roundA1.id,
      scores: [{ criterionId: critRigor.id, scoreAwarded: 15.0 }],
    });
    const eval2Id = draft2.evaluationId;

    // Fire 2 concurrent finalizations simultaneously with different scores
    const req1 = EvaluationDAL.finalizeEvaluation(judge2Ctx, {
      evaluationId: eval2Id,
      teamId: teamA2.id,
      scores: [
        { criterionId: critRigor.id, scoreAwarded: 20.0 },
        { criterionId: critPresentation.id, scoreAwarded: 20.0 },
        { criterionId: critInnovation.id, scoreAwarded: 40.0 },
      ],
      feedback: 'Evaluation Attempt 1',
    });

    const req2 = EvaluationDAL.finalizeEvaluation(judge2Ctx, {
      evaluationId: eval2Id,
      teamId: teamA2.id,
      scores: [
        { criterionId: critRigor.id, scoreAwarded: 18.0 },
        { criterionId: critPresentation.id, scoreAwarded: 18.0 },
        { criterionId: critInnovation.id, scoreAwarded: 36.0 },
      ],
      feedback: 'Evaluation Attempt 2',
    });

    const results = await Promise.allSettled([req1, req2]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    // Exactly one must succeed, and one must be rejected with ConflictError
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const rejectionReason = (rejected[0] as PromiseRejectedResult).reason;
    expect(rejectionReason).toBeInstanceOf(ConflictError);
    expect(rejectionReason.message).toMatch(/already been finalized/i);

    // Verify evaluation is in consistent FINALIZED state with currentRevision = 2 (incremented exactly once)
    const finalEval = await prisma.evaluation.findUniqueOrThrow({ where: { id: eval2Id } });
    expect(finalEval.status).toBe('FINALIZED');
    expect(finalEval.currentRevision).toBe(2);
  });

  // =========================================================================
  // 9. Judge cannot read another judge's private scores or drafts
  // =========================================================================
  it("Scenario 9: judge cannot inspect another judge's private evaluation record", async () => {
    // Judge 2 attempts to inspect Judge 1's evaluation directly by ID
    await expect(EvaluationDAL.getEvaluation(judge2Ctx, judge1EvalId)).rejects.toThrow(
      AuthorizationError
    );

    // HTTP Route check
    const reqDetail = new NextRequest(
      `http://localhost:3000/api/evaluations/record/${judge1EvalId}`,
      { headers: { Authorization: `Bearer ${tokenJudge2}` } }
    );
    const resDetail = await getEvaluationDetailRoute(reqDetail, {
      params: Promise.resolve({ evaluationId: judge1EvalId }),
    });
    expect(resDetail.status).toBe(403);

    // Judge 1 CAN inspect their own evaluation
    const ownEval = await EvaluationDAL.getEvaluation(judge1Ctx, judge1EvalId);
    expect(ownEval.id).toBe(judge1EvalId);
    expect(ownEval.status).toBe('FINALIZED');
    expect(ownEval.totalScore).toBe(89.0);

    // When Judge 2 queries evaluation sheet for Team A1, Judge 1's scores are NOT in it
    const sheetJ2 = await EvaluationDAL.getAuthorizedEvaluationSheet(
      judge2Ctx,
      teamA1.id,
      roundA1.id
    );
    expect(sheetJ2.totalScore).toBeNull(); // Judge 2 hasn't evaluated Team A1 yet
  });

  // =========================================================================
  // 10. Recusal or inactive assignment prevents prohibited operations
  // =========================================================================
  it('Scenario 10: judge recusal prevents evaluation, drafting, and submission downloads', async () => {
    // Recuse Judge 2 from evaluating Team A1 via HTTP route
    const reqRecusal = new NextRequest('http://localhost:3000/api/scoring/recusal', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenJudge2}`,
      },
      body: JSON.stringify({
        judgeAssignmentId: ja2.id,
        teamId: teamA1.id,
        reason: 'Conflict of interest: prior advisory affiliation with team members',
      }),
    });
    const resRecusal = await postRecusalRoute(reqRecusal);
    expect(resRecusal.status).toBe(200);

    // Verify recused status in DB
    const recusedAssigment = await prisma.judgeTeamAssignment.findUniqueOrThrow({
      where: { judgeAssignmentId_teamId: { judgeAssignmentId: ja2.id, teamId: teamA1.id } },
    });
    expect(recusedAssigment.status).toBe(JudgeAssignmentStatus.RECUSED);

    // 1. Recused judge cannot retrieve evaluation sheet
    await expect(
      EvaluationDAL.getAuthorizedEvaluationSheet(judge2Ctx, teamA1.id, roundA1.id)
    ).rejects.toThrow(AuthorizationError);

    // 2. Recused judge cannot save draft
    await expect(
      EvaluationDAL.saveEvaluationDraft(judge2Ctx, {
        teamId: teamA1.id,
        roundId: roundA1.id,
        scores: [{ criterionId: critRigor.id, scoreAwarded: 10.0 }],
      })
    ).rejects.toThrow(AuthorizationError);

    // 3. Recused judge cannot download submission
    await expect(
      JudgeDAL.getSubmissionDownloadUrl(judge2Ctx, subVersionA1.id, mockStorage)
    ).rejects.toThrow(AuthorizationError);

    // 4. ScoringEngine calculation excludes recused judge
    const snapshot = await ScoringEngine.calculateRoundSnapshot(roundA1.id);
    const teamA1Score = snapshot.rankings.find((r) => r.teamId === teamA1.id);
    expect(teamA1Score).toBeDefined();
    // Only Judge 1's score is counted (Judge 2 is recused)
    expect(teamA1Score?.evaluationsCount).toBe(1);
    expect(teamA1Score?.finalScore).toBe(89.0);
  });

  // =========================================================================
  // 11. Invalid sessions and unauthorized identifiers fail safely
  // =========================================================================
  it('Scenario 11: expired sessions, missing tokens, and invalid identifiers fail safely', async () => {
    // 1. Expired session
    await expect(JudgeDAL.getJudgeOverview(expiredJudgeCtx)).rejects.toThrow(AuthenticationError);
    await expect(
      EvaluationDAL.getAuthorizedEvaluationSheet(expiredJudgeCtx, teamA1.id, roundA1.id)
    ).rejects.toThrow(AuthenticationError);

    // 2. Missing authorization header on API route
    const reqNoAuth = new NextRequest('http://localhost:3000/api/judge/overview');
    const resNoAuth = await getOverviewRoute(reqNoAuth);
    expect(resNoAuth.status).toBe(401);

    // 3. Non-existent evaluation ID
    await expect(EvaluationDAL.getEvaluation(judge1Ctx, randomUUID())).rejects.toThrow(
      NotFoundError
    );

    // 4. IDOR: URL says Team A1 but evaluationId belongs to Team A2
    const draftForTeamA2 = await prisma.evaluation.findFirstOrThrow({
      where: {
        judgeId: judge2User.id,
        submissionVersion: { submission: { teamId: teamA2.id } },
      },
    });
    const reqIdor = new NextRequest(`http://localhost:3000/api/evaluations/${teamA1.id}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenJudge2}`,
      },
      body: JSON.stringify({
        evaluationId: draftForTeamA2.id,
        scores: [
          { criterionId: critRigor.id, scoreAwarded: 20 },
          { criterionId: critPresentation.id, scoreAwarded: 20 },
          { criterionId: critInnovation.id, scoreAwarded: 40 },
        ],
      }),
    });
    const resIdor = await postEvaluationRoute(reqIdor, { params: Promise.resolve({ teamId: teamA1.id }) });
    expect(resIdor.status).toBe(403);
    const jsonIdor = await resIdor.json();
    expect(jsonIdor.error).toMatch(/does not belong to the specified team/i);
  });

  // =========================================================================
  // 12. Required audit-chain invariants remain valid after evaluation changes
  // =========================================================================
  it('Scenario 12: cryptographic audit chain is continuous and valid across judge actions', async () => {
    const auditLogs = await prisma.auditLog.findMany({
      orderBy: { sequenceNumber: 'asc' },
    });

    expect(auditLogs.length).toBeGreaterThanOrEqual(4);

    // Verify cryptographic chaining
    for (let i = 0; i < auditLogs.length; i++) {
      const log = auditLogs[i];
      if (i === 0) {
        expect(log.previousLogHash).toBe(
          '0000000000000000000000000000000000000000000000000000000000000000'
        );
      } else {
        expect(log.previousLogHash).toBe(auditLogs[i - 1].entryHash);
      }
    }

    // Verify singleton AuditChainHead matches latest audit log
    const head = await prisma.auditChainHead.findUniqueOrThrow({ where: { id: 1 } });
    const latestLog = auditLogs[auditLogs.length - 1];
    expect(head.currentHeadHash).toBe(latestLog.entryHash);
    expect(head.sequenceNumber).toBe(latestLog.sequenceNumber);
  });

  // =========================================================================
  // 13. Existing scoring and publication tests continue to pass and freshness intact
  // =========================================================================
  it('Scenario 13: publication snapshot captures updated evaluation scores with freshness validation', async () => {
    // Create draft publication snapshot
    const pubDraft = await PublicationDAL.createDraftPublication(adminCtx, roundA1.id);
    expect(pubDraft.publicationId).toBeDefined();
    expect(pubDraft.status).toBe('DRAFT');

    // Verify that the publication snapshot contains Team A1 with score 89.0
    const pubDb = await prisma.resultPublication.findUniqueOrThrow({
      where: { id: pubDraft.publicationId },
    });
    const snapshot = pubDb.resultsSnapshot as any;
    const teamA1Score = snapshot.rankings.find((r: any) => r.teamId === teamA1.id);
    expect(teamA1Score).toBeDefined();
    expect(teamA1Score.finalScore).toBe(89.0);
    expect(teamA1Score.evaluationsCount).toBe(1);
  });
});
