import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { Role, CriterionAggregationType, JudgeAggregationType, EvaluationStatus, SubmissionVersionStatus } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';

describe('INV-10: Criterion Score Range, Rule Ownership, and State Protection', () => {
  let judgeId: string;
  let ruleVersionId: string;
  let otherRuleVersionId: string;
  let criterionId: string;
  let otherCriterionId: string;
  let submissionVersionId: string;
  let evaluationId: string;

  beforeAll(async () => {
    await truncateDatabase();
    // 1. User & Event setup
    const judge = await prisma.user.create({
      data: {
        username: 'judge_scores@test.com',
        passwordHash: 'dummy',
        role: Role.JUDGE,
        fullName: 'Judge Scores',
      },
    });
    judgeId = judge.id;

    const event = await prisma.event.create({
      data: {
        name: 'Scoring Event',
        startDateUtc: new Date(),
        endDateUtc: new Date(Date.now() + 86400000),
      },
    });

    const room = await prisma.eventRoom.create({
      data: { eventId: event.id, name: 'Room Scoring' },
    });

    const round = await prisma.round.create({
      data: {
        roomId: room.id,
        roundNumber: 1,
        title: 'Round Scoring',
        scheduledReleaseUtc: new Date(),
        deadlineUtc: new Date(Date.now() + 3600000),
      },
    });

    const team = await prisma.team.create({
      data: { roomId: room.id, teamCode: 'TEAM-S01', teamName: 'Score Team 1' },
    });

    const judgeAssignment = await prisma.judgeAssignment.create({
      data: {
        roomId: room.id,
        roundId: round.id,
        judgeId,
      },
    });

    await prisma.judgeTeamAssignment.create({
      data: {
        roomId: room.id,
        judgeAssignmentId: judgeAssignment.id,
        teamId: team.id,
      },
    });

    const sub = await prisma.teamSubmission.create({
      data: { roomId: room.id, roundId: round.id, teamId: team.id },
    });

    const attempt = await prisma.uploadAttempt.create({
      data: {
        submissionId: sub.id,
        quarantineKey: 'quarantine/round1/team1/att_score.bin',
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(50000000),
        clientIp: '127.0.0.1',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });

    const sv = await prisma.submissionVersion.create({
      data: {
        submissionId: sub.id,
        uploadAttemptId: attempt.id,
        versionNumber: 1,
        acceptedObjectKey: 'accepted/round1/sub1/v1_score.pdf',
        acceptedVersionId: 's3_v1_id',
        fileName: 'report.pdf',
        fileSizeBytes: BigInt(1024),
        mimeType: 'application/pdf',
        checksumSha256: 'sha256_dummy_v1',
        status: SubmissionVersionStatus.ACCEPTED,
        submittedAtUtc: new Date(),
      },
    });
    submissionVersionId = sv.id;

    // 2. Scoring Rule Version 1 & Criterion (maxMarks: 25.0)
    const rule1 = await prisma.scoringRuleVersion.create({
      data: {
        roundId: round.id,
        versionNumber: 1,
        criterionAggregation: CriterionAggregationType.SUM,
        judgeAggregation: JudgeAggregationType.AVERAGE,
        isActive: true,
      },
    });
    ruleVersionId = rule1.id;

    const crit1 = await prisma.evaluationCriterion.create({
      data: {
        scoringRuleVersionId: rule1.id,
        name: 'Technical Depth',
        maxMarks: new Decimal('25.00'),
        weight: new Decimal('1.00'),
        orderIndex: 1,
      },
    });
    criterionId = crit1.id;

    // 3. Scoring Rule Version 2 & Other Criterion
    const rule2 = await prisma.scoringRuleVersion.create({
      data: {
        roundId: round.id,
        versionNumber: 2,
        criterionAggregation: CriterionAggregationType.SUM,
        judgeAggregation: JudgeAggregationType.AVERAGE,
        isActive: false,
      },
    });
    otherRuleVersionId = rule2.id;

    const crit2 = await prisma.evaluationCriterion.create({
      data: {
        scoringRuleVersionId: rule2.id,
        name: 'Creativity',
        maxMarks: new Decimal('30.00'),
        weight: new Decimal('1.00'),
        orderIndex: 1,
      },
    });
    otherCriterionId = crit2.id;

    // 4. Create Evaluation in DRAFT status pinned to ruleVersionId
    const evalDraft = await prisma.evaluation.create({
      data: {
        submissionVersionId,
        judgeId,
        scoringRuleVersionId: ruleVersionId,
        status: EvaluationStatus.DRAFT,
      },
    });
    evaluationId = evalDraft.id;
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('allows valid score entry within range [0.0, maxMarks] for matching rule version in DRAFT state', async () => {
    const score = await prisma.evaluationCriterionScore.create({
      data: {
        evaluationId,
        criterionId,
        scoreAwarded: new Decimal('22.50'),
        notes: 'Strong methodology',
      },
    });
    expect(score.id).toBeDefined();
  });

  it('rejects negative scores via trigger check', async () => {
    await expect(
      prisma.evaluationCriterionScore.create({
        data: {
          evaluationId,
          criterionId,
          scoreAwarded: new Decimal('-5.00'),
        },
      })
    ).rejects.toThrow(/out of valid range/i);
  });

  it('rejects scores exceeding criterion maxMarks via trigger check', async () => {
    await expect(
      prisma.evaluationCriterionScore.update({
        where: {
          evaluationId_criterionId: {
            evaluationId,
            criterionId,
          },
        },
        data: {
          scoreAwarded: new Decimal('25.50'), // Max is 25.00!
        },
      })
    ).rejects.toThrow(/out of valid range/i);
  });

  it('rejects scoring against a criterion from a different scoring rule version', async () => {
    await expect(
      prisma.evaluationCriterionScore.create({
        data: {
          evaluationId,
          criterionId: otherCriterionId, // Belongs to rule version 2!
          scoreAwarded: new Decimal('15.00'),
        },
      })
    ).rejects.toThrow(/belongs to rule version/i);
  });

  it('rejects score updates when evaluation is transitioned to FINALIZED status', async () => {
    // Transition evaluation to FINALIZED
    await prisma.evaluation.update({
      where: { id: evaluationId },
      data: { status: EvaluationStatus.FINALIZED },
    });

    // Attempt modifying score
    await expect(
      prisma.evaluationCriterionScore.update({
        where: {
          evaluationId_criterionId: {
            evaluationId,
            criterionId,
          },
        },
        data: {
          scoreAwarded: new Decimal('20.00'),
        },
      })
    ).rejects.toThrow(/scores cannot be modified unless draft or reopened/i);
  });

  it('rejects score deletion when evaluation is in FINALIZED status via trigger', async () => {
    await expect(
      prisma.evaluationCriterionScore.delete({
        where: {
          evaluationId_criterionId: {
            evaluationId,
            criterionId,
          },
        },
      })
    ).rejects.toThrow(/Cannot delete score for evaluation/i);
  });

  it('allows score modification and deletion when evaluation is transitioned to REOPENED status', async () => {
    // Reopen evaluation
    await prisma.evaluation.update({
      where: { id: evaluationId },
      data: { status: EvaluationStatus.REOPENED },
    });

    // Update score
    const updated = await prisma.evaluationCriterionScore.update({
      where: {
        evaluationId_criterionId: {
          evaluationId,
          criterionId,
        },
      },
      data: {
        scoreAwarded: new Decimal('24.00'),
      },
    });
    expect(Number(updated.scoreAwarded)).toBe(24);

    // Delete score
    const deleted = await prisma.evaluationCriterionScore.delete({
      where: {
        evaluationId_criterionId: {
          evaluationId,
          criterionId,
        },
      },
    });
    expect(deleted.id).toBeDefined();
  });

  it('enforces table engine level CHECK constraint check_score_non_negative on EvaluationCriterionScore', async () => {
    const constraints = await prisma.$queryRaw<Array<{ conname: string }>>`
      SELECT conname FROM pg_constraint 
      WHERE conrelid = '"EvaluationCriterionScore"'::regclass 
        AND conname = 'check_score_non_negative';
    `;
    expect(constraints.length).toBe(1);
    expect(constraints[0].conname).toBe('check_score_non_negative');
  });
});
