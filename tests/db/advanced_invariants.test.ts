import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../../src/server/db/client';
import { truncateDatabase } from '../helpers/db';
import { Role, CriterionAggregationType, JudgeAggregationType, EvaluationStatus, ResultPublicationStatus, SubmissionVersionStatus, RoundStatus } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';

describe('Advanced Hardened Invariants & Concurrency Guards', () => {
  let roomId: string;
  let round1Id: string;
  let round2Id: string;
  let team1Id: string;
  let judgeActiveId: string;
  let judgeInactiveId: string;
  let admin1Id: string;
  let admin2Id: string;
  let rule1Id: string;
  let crit1Id: string;
  let subVersionId: string;
  let evalId: string;
  let submissionId: string;

  beforeAll(async () => {
    await truncateDatabase();

    // 1. Users
    const jActive = await prisma.user.create({
      data: { username: 'judge_act@test.com', passwordHash: 'hash', role: Role.JUDGE, fullName: 'Active Judge', isActive: true },
    });
    judgeActiveId = jActive.id;

    const jInactive = await prisma.user.create({
      data: { username: 'judge_inact@test.com', passwordHash: 'hash', role: Role.JUDGE, fullName: 'Inactive Judge', isActive: false },
    });
    judgeInactiveId = jInactive.id;

    const adm1 = await prisma.user.create({
      data: { username: 'admin1@test.com', passwordHash: 'hash', role: Role.ADMIN, fullName: 'Admin One', isActive: true },
    });
    admin1Id = adm1.id;

    const adm2 = await prisma.user.create({
      data: { username: 'admin2@test.com', passwordHash: 'hash', role: Role.ADMIN, fullName: 'Admin Two', isActive: true },
    });
    admin2Id = adm2.id;

    // 2. Event & Rooms
    const event = await prisma.event.create({
      data: { name: 'Adv Invariants Event', startDateUtc: new Date('2026-10-15T00:00:00Z'), endDateUtc: new Date('2026-10-16T00:00:00Z') },
    });
    const room = await prisma.eventRoom.create({
      data: { eventId: event.id, name: 'Adv Room' },
    });
    roomId = room.id;

    // 3. Rounds
    const r1 = await prisma.round.create({
      data: {
        roomId,
        roundNumber: 1,
        title: 'Round 1',
        scheduledReleaseUtc: new Date('2026-10-15T09:00:00Z'),
        deadlineUtc: new Date('2026-10-15T12:00:00Z'),
        gracePeriodSeconds: 60,
        maxFileSizeBytes: BigInt(50000000),
      },
    });
    round1Id = r1.id;

    const r2 = await prisma.round.create({
      data: {
        roomId,
        roundNumber: 2,
        title: 'Round 2',
        scheduledReleaseUtc: new Date('2026-10-15T13:00:00Z'),
        deadlineUtc: new Date('2026-10-15T16:00:00Z'),
        gracePeriodSeconds: 60,
        maxFileSizeBytes: BigInt(50000000),
      },
    });
    round2Id = r2.id;

    // 4. Team & Submission
    const team = await prisma.team.create({
      data: { roomId, teamCode: 'TEAM-ADV-01', teamName: 'Advanced Team' },
    });
    team1Id = team.id;

    const sub = await prisma.teamSubmission.create({
      data: { roomId, roundId: round1Id, teamId: team1Id },
    });
    submissionId = sub.id;

    const att = await prisma.uploadAttempt.create({
      data: {
        submissionId: sub.id,
        quarantineKey: 'quarantine/adv/att1.bin',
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
        acceptedObjectKey: 'accepted/adv/v1.pdf',
        acceptedVersionId: 's3_v1',
        fileName: 'adv.pdf',
        fileSizeBytes: BigInt(2048),
        mimeType: 'application/pdf',
        checksumSha256: 'sha256_adv',
        status: SubmissionVersionStatus.ACCEPTED,
        timelinessStatus: SubmissionVersionStatus.ACCEPTED,
        submittedAtUtc: new Date(),
      },
    });
    subVersionId = sv.id;

    // 5. Scoring Rule & Criterion
    const rule = await prisma.scoringRuleVersion.create({
      data: {
        roundId: round1Id,
        versionNumber: 1,
        criterionAggregation: CriterionAggregationType.SUM,
        judgeAggregation: JudgeAggregationType.AVERAGE,
        isActive: true,
      },
    });
    rule1Id = rule.id;

    const crit = await prisma.evaluationCriterion.create({
      data: { scoringRuleVersionId: rule1Id, name: 'Architecture', maxMarks: new Decimal('25.00'), weight: new Decimal('1.00'), orderIndex: 1 },
    });
    crit1Id = crit.id;

    // 6. Judge Assignment
    const ja = await prisma.judgeAssignment.create({
      data: { roomId, roundId: round1Id, judgeId: judgeActiveId },
    });
    await prisma.judgeTeamAssignment.create({
      data: { roomId, judgeAssignmentId: ja.id, teamId: team1Id },
    });

    // 7. Evaluation
    const ev = await prisma.evaluation.create({
      data: { submissionVersionId: subVersionId, judgeId: judgeActiveId, scoringRuleVersionId: rule1Id, status: EvaluationStatus.DRAFT },
    });
    evalId = ev.id;
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  // Issue 28: Role Assignment Eligibility on Inactive Users
  it('rejects assigning an inactive user as a judge', async () => {
    await expect(
      prisma.judgeAssignment.create({
        data: { roomId, roundId: round1Id, judgeId: judgeInactiveId },
      })
    ).rejects.toThrow(/not eligible for judge assignment/i);
  });

  // Issue 21: Append-Only SubmissionVersion: Rejects Deletion
  it('rejects deleting a committed SubmissionVersion row', async () => {
    await expect(
      prisma.submissionVersion.delete({
        where: { id: subVersionId },
      })
    ).rejects.toThrow(/SubmissionVersion records are append-only and cannot be deleted/i);
  });

  // Issue 23: EvaluationRevision Immutability
  it('rejects updating or deleting an EvaluationRevision snapshot', async () => {
    const rev = await prisma.evaluationRevision.create({
      data: {
        evaluationId: evalId,
        revisionNumber: 1,
        status: EvaluationStatus.DRAFT,
        scoresSnapshot: [{ criterionId: crit1Id, scoreAwarded: '20.00' }],
        recordedBy: judgeActiveId,
      },
    });

    await expect(
      prisma.evaluationRevision.update({
        where: { id: rev.id },
        data: { totalScore: new Decimal('25.00') },
      })
    ).rejects.toThrow(/EvaluationRevision snapshots are immutable and cannot be updated or deleted/i);

    await expect(
      prisma.evaluationRevision.delete({
        where: { id: rev.id },
      })
    ).rejects.toThrow(/EvaluationRevision snapshots are immutable and cannot be updated or deleted/i);
  });

  // Issue 6: EvaluationCriterionScore Immutability on evaluationId & criterionId
  it('rejects reassigning evaluationId or criterionId on EvaluationCriterionScore', async () => {
    const score = await prisma.evaluationCriterionScore.create({
      data: { evaluationId: evalId, criterionId: crit1Id, scoreAwarded: new Decimal('20.00') },
    });

    await expect(
      prisma.evaluationCriterionScore.update({
        where: { id: score.id },
        data: { evaluationId: 'some-other-uuid' },
      })
    ).rejects.toThrow(/EvaluationCriterionScore evaluationId and criterionId are immutable/i);
  });

  // Issue 5: Published Result Immutability with Proper DELETE Handling
  it('allows deleting DRAFT ResultPublication but rejects deleting or modifying PUBLISHED ResultPublication', async () => {
    const draftPub = await prisma.resultPublication.create({
      data: {
        roundId: round1Id,
        revisionNumber: 1,
        status: ResultPublicationStatus.DRAFT,
        resultsSnapshot: { rankings: [] },
      },
    });

    // Deleting DRAFT publication must succeed
    const deleted = await prisma.resultPublication.delete({
      where: { id: draftPub.id },
    });
    expect(deleted.id).toBe(draftPub.id);

    // Create PUBLISHED publication with distinct verifier and publisher
    const publishedPub = await prisma.resultPublication.create({
      data: {
        roundId: round1Id,
        revisionNumber: 2,
        status: ResultPublicationStatus.PUBLISHED,
        verifiedByUserId: admin1Id,
        verifiedAtUtc: new Date(),
        publishedByUserId: admin2Id,
        publishedAtUtc: new Date(),
        resultsSnapshot: { rankings: [] },
      },
    });

    // Attempting to delete PUBLISHED publication must throw
    await expect(
      prisma.resultPublication.delete({
        where: { id: publishedPub.id },
      })
    ).rejects.toThrow(/Published results are immutable and cannot be deleted/i);

    // Attempting to update PUBLISHED publication must throw
    await expect(
      prisma.resultPublication.update({
        where: { id: publishedPub.id },
        data: { resultsSnapshot: { rankings: [{ teamId: 'modified' }] } },
      })
    ).rejects.toThrow(/Published results are immutable and cannot be modified/i);
  });

  // Issue 30: Separation of Duties on ResultPublication
  it('enforces separation of duties: verifier and publisher must be distinct users', async () => {
    await expect(
      prisma.resultPublication.create({
        data: {
          roundId: round1Id,
          revisionNumber: 3,
          status: ResultPublicationStatus.DRAFT,
          verifiedByUserId: admin1Id,
          publishedByUserId: admin1Id, // Same user!
          resultsSnapshot: { rankings: [] },
        },
      })
    ).rejects.toThrow(/check_publication_separation_of_duties/i);
  });

  // Issue 3 & 17: Scoring Rule & Criterion Immutability Once Evaluations Exist
  it('rejects adding new criteria or altering scoring rule once evaluations exist', async () => {
    // Attempting to insert new criterion into rule1 (which has an evaluation) must fail
    await expect(
      prisma.evaluationCriterion.create({
        data: { scoringRuleVersionId: rule1Id, name: 'Late Criterion', maxMarks: new Decimal('10.00'), weight: new Decimal('1.00'), orderIndex: 2 },
      })
    ).rejects.toThrow(/Criteria for scoring rule.*cannot be modified once evaluations exist/i);

    // Attempting to delete existing criterion crit1 must fail
    await expect(
      prisma.evaluationCriterion.delete({
        where: { id: crit1Id },
      })
    ).rejects.toThrow(/Criteria for scoring rule.*cannot be modified once evaluations exist/i);
  });

  // Issue 24: Cross-Round Evaluation Integrity
  it('rejects creating an evaluation referencing a scoring rule from a different round', async () => {
    // Create rule in Round 2
    const ruleRound2 = await prisma.scoringRuleVersion.create({
      data: {
        roundId: round2Id,
        versionNumber: 1,
        criterionAggregation: CriterionAggregationType.SUM,
        judgeAggregation: JudgeAggregationType.AVERAGE,
        isActive: true,
      },
    });

    // Attempt attaching Round 2 rule to Round 1 submission version
    await expect(
      prisma.evaluation.create({
        data: {
          submissionVersionId: subVersionId, // belongs to Round 1
          judgeId: judgeActiveId,
          scoringRuleVersionId: ruleRound2.id, // belongs to Round 2!
          status: EvaluationStatus.DRAFT,
        },
      })
    ).rejects.toThrow(/Evaluation submission round.*does not match scoring rule round/i);
  });

  // Issue 26: Numerical & Chronological CHECK Constraints
  it('enforces numerical bounds on criteria and rounds', async () => {
    // maxMarks must be > 0 (tested on a rule without evaluations so CHECK constraint fires)
    const draftRule = await prisma.scoringRuleVersion.create({
      data: {
        roundId: round2Id,
        versionNumber: 2,
        criterionAggregation: CriterionAggregationType.SUM,
        judgeAggregation: JudgeAggregationType.AVERAGE,
        isActive: false,
      },
    });

    await expect(
      prisma.evaluationCriterion.create({
        data: { scoringRuleVersionId: draftRule.id, name: 'Zero Marks', maxMarks: new Decimal('0.00'), weight: new Decimal('1.00'), orderIndex: 9 },
      })
    ).rejects.toThrow(/check_criterion_max_marks_positive/i);

    // Round chronology: scheduledReleaseUtc < deadlineUtc
    await expect(
      prisma.round.create({
        data: {
          roomId,
          roundNumber: 99,
          title: 'Invalid Chronology',
          scheduledReleaseUtc: new Date('2026-10-15T15:00:00Z'),
          deadlineUtc: new Date('2026-10-15T14:00:00Z'), // deadline before release!
          gracePeriodSeconds: 60,
        },
      })
    ).rejects.toThrow(/check_round_chronology/i);
  });

  // Issue 4: AuditChainHead Singleton Row Locking & Sequential Hashes
  it('verifies AuditChainHead singleton row exists and serializes append operations', async () => {
    const head = await prisma.auditChainHead.findUniqueOrThrow({
      where: { id: 1 },
    });
    expect(head.id).toBe(1);
    expect(head.currentHeadHash).toBeDefined();

    // Verify row-lock acquisition inside transaction
    await prisma.$transaction(async (tx) => {
      const lockedHead = await tx.$queryRaw<Array<{ id: number; currentHeadHash: string; sequenceNumber: bigint }>>`
        SELECT id, "currentHeadHash", "sequenceNumber"
        FROM "AuditChainHead"
        WHERE id = 1
        FOR UPDATE;
      `;
      expect(lockedHead.length).toBe(1);
      expect(lockedHead[0].id).toBe(1);
    });
  });

  it('atomically appends entries and advances cryptographic hash chain via append_audit_log_entry', async () => {
    // Call stored procedure to append entry 1
    const res1 = await prisma.$queryRaw<
      Array<{ o_log_id: string; o_sequence_number: bigint; o_entry_hash: string }>
    >`
      SELECT * FROM append_audit_log_entry(
        ${admin1Id},
        'admin1',
        'ADMIN'::"Role",
        'CREATE_EVENT',
        'Event',
        ${roomId},
        NULL,
        '{"status":"ACTIVE"}'::JSONB,
        'Initial setup',
        '127.0.0.1'
      );
    `;
    expect(res1.length).toBe(1);
    expect(res1[0].o_sequence_number).toBeGreaterThan(0n);
    const hash1 = res1[0].o_entry_hash;

    // Call stored procedure to append entry 2
    const res2 = await prisma.$queryRaw<
      Array<{ o_log_id: string; o_sequence_number: bigint; o_entry_hash: string }>
    >`
      SELECT * FROM append_audit_log_entry(
        ${admin2Id},
        'admin2',
        'ADMIN'::"Role",
        'PUBLISH_RESULTS',
        'Round',
        ${round1Id},
        '{"status":"DRAFT"}'::JSONB,
        '{"status":"PUBLISHED"}'::JSONB,
        'Final scores approved',
        '127.0.0.1'
      );
    `;
    expect(res2.length).toBe(1);
    expect(res2[0].o_sequence_number).toBe(res1[0].o_sequence_number + 1n);
    const hash2 = res2[0].o_entry_hash;

    // Verify AuditChainHead has advanced to entry 2's hash
    const currentHead = await prisma.auditChainHead.findUniqueOrThrow({ where: { id: 1 } });
    expect(currentHead.currentHeadHash).toBe(hash2);
    expect(currentHead.sequenceNumber).toBe(res2[0].o_sequence_number);

    // Verify row in AuditLog has previousLogHash = hash1
    const log2 = await prisma.auditLog.findUniqueOrThrow({ where: { id: res2[0].o_log_id } });
    expect(log2.previousLogHash).toBe(hash1);
    expect(log2.entryHash).toBe(hash2);
    expect(log2.sequenceNumber).toBe(res2[0].o_sequence_number);
  });

  // Issue 2: Banker's Rounding (round_half_even)
  it('correctly implements Banker\'s rounding (round_half_even) for score aggregations', async () => {
    const res1 = await prisma.$queryRaw<Array<{ rounded: number }>>`SELECT round_half_even(2.5, 0) AS rounded;`;
    expect(Number(res1[0].rounded)).toBe(2);

    const res2 = await prisma.$queryRaw<Array<{ rounded: number }>>`SELECT round_half_even(3.5, 0) AS rounded;`;
    expect(Number(res2[0].rounded)).toBe(4);

    const res3 = await prisma.$queryRaw<Array<{ rounded: number }>>`SELECT round_half_even(2.545, 2) AS rounded;`;
    expect(Number(res3[0].rounded)).toBe(2.54);

    const res4 = await prisma.$queryRaw<Array<{ rounded: number }>>`SELECT round_half_even(2.555, 2) AS rounded;`;
    expect(Number(res4[0].rounded)).toBe(2.56);
  });

  // Issue 5: Round <> 'DRAFT' Scoring Rule Freeze
  it('rejects altering scoring rules or criteria once round transitions out of DRAFT', async () => {
    const freezeRound = await prisma.round.create({
      data: {
        roomId,
        roundNumber: 88,
        title: 'Freeze Round',
        status: RoundStatus.DRAFT,
        scheduledReleaseUtc: new Date(Date.now() + 100000),
        deadlineUtc: new Date(Date.now() + 200000),
      },
    });

    const freezeRule = await prisma.scoringRuleVersion.create({
      data: {
        roundId: freezeRound.id,
        versionNumber: 1,
        criterionAggregation: CriterionAggregationType.SUM,
        judgeAggregation: JudgeAggregationType.AVERAGE,
        isActive: true,
      },
    });

    // In DRAFT, adding criterion succeeds
    const draftCrit = await prisma.evaluationCriterion.create({
      data: {
        scoringRuleVersionId: freezeRule.id,
        name: 'Draft Crit',
        maxMarks: new Decimal('10.00'),
        weight: new Decimal('1.00'),
        orderIndex: 1,
      },
    });
    expect(draftCrit.id).toBeDefined();

    // Transition round to RELEASED
    await prisma.round.update({
      where: { id: freezeRound.id },
      data: { status: RoundStatus.RELEASED },
    });

    // Attempting to modify ScoringRuleVersion fails
    await expect(
      prisma.scoringRuleVersion.update({
        where: { id: freezeRule.id },
        data: { criterionAggregation: CriterionAggregationType.AVERAGE },
      })
    ).rejects.toThrow(/ScoringRuleVersion cannot be created, modified, or deleted once round is released/i);

    // Attempting to add new criterion fails
    await expect(
      prisma.evaluationCriterion.create({
        data: {
          scoringRuleVersionId: freezeRule.id,
          name: 'Post-Release Crit',
          maxMarks: new Decimal('15.00'),
          weight: new Decimal('1.00'),
          orderIndex: 2,
        },
      })
    ).rejects.toThrow(/Criteria for scoring rule.*cannot be modified once round is released/i);
  });

  // Issue 8: TeamSubmission currentVersionId must have status ACCEPTED or LATE
  it('rejects designating a SUPERSEDED version as currentVersionId on TeamSubmission', async () => {
    const supersededAtt = await prisma.uploadAttempt.create({
      data: {
        submissionId,
        quarantineKey: `quarantine/superseded_${Date.now()}.pdf`,
        expectedMimeType: 'application/pdf',
        maxBytes: BigInt(10000000),
        clientIp: '127.0.0.1',
        expiresAtUtc: new Date(Date.now() + 3600000),
      },
    });

    const supersededVersion = await prisma.submissionVersion.create({
      data: {
        submissionId,
        uploadAttemptId: supersededAtt.id,
        versionNumber: 99,
        acceptedObjectKey: `accepted/superseded_${Date.now()}.pdf`,
        acceptedVersionId: 's3_ver_old',
        fileName: 'old.pdf',
        fileSizeBytes: BigInt(1024),
        mimeType: 'application/pdf',
        checksumSha256: 'sha256_superseded',
        status: SubmissionVersionStatus.SUPERSEDED,
        timelinessStatus: SubmissionVersionStatus.ACCEPTED,
        submittedAtUtc: new Date(Date.now() - 100000),
      },
    });

    await expect(
      prisma.teamSubmission.update({
        where: { id: submissionId },
        data: { currentVersionId: supersededVersion.id },
      })
    ).rejects.toThrow(/does not belong to TeamSubmission.*or is superseded/i);
  });
});
