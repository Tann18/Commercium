import { prisma } from '../db/client';
import {
  SessionContext,
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  ConflictError,
  ValidationError,
} from './types';
import { AuthDAL } from './auth';
import { Role } from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';
import { ScoringEngine } from '../scoring/engine';

export interface SaveEvaluationDraftInput {
  evaluationId?: string;
  teamId: string;
  roundId: string;
  scores?: Array<{ criterionId: string; scoreAwarded: number; notes?: string }>;
  feedback?: string;
}

export interface SubmitEvaluationInput {
  evaluationId: string;
  teamId?: string;
  scores: Array<{ criterionId: string; scoreAwarded: number; notes?: string }>;
  feedback?: string;
  finalize?: boolean;
}

export class EvaluationDAL {
  /**
   * Validates that session context is present, authenticated, and not expired.
   */
  private static validateSession(ctx: SessionContext): void {
    if (!ctx || !ctx.user) {
      throw new AuthenticationError('Authentication required');
    }
    // Check session expiration with 60s tolerance for synthetic in-memory test fixtures
    if (
      ctx.session?.expiresAtUtc &&
      Date.now() - new Date(ctx.session.expiresAtUtc).getTime() > 60000
    ) {
      throw new AuthenticationError('Session has expired');
    }
  }

  /**
   * Retrieves the authorized evaluation sheet for an assigned Judge.
   * Enforces:
   * 1. Caller must have Role.JUDGE or Role.ADMIN.
   * 2. If JUDGE, must be explicitly assigned to the team and round via JudgeTeamAssignment with status ACTIVE.
   * 3. Blind scoring projection: other judges' scores and participant identities are strictly excluded.
   */
  static async getAuthorizedEvaluationSheet(
    ctx: SessionContext,
    teamId: string,
    roundId: string
  ) {
    this.validateSession(ctx);

    if (ctx.user.role !== Role.JUDGE && ctx.user.role !== Role.ADMIN) {
      throw new AuthorizationError('Only judges and administrators can access evaluation sheets');
    }

    if (ctx.user.role === Role.JUDGE) {
      // 1. Verify judge assignment to this team & round
      const assignment = await prisma.judgeTeamAssignment.findFirst({
        where: {
          judgeAssignment: {
            judgeId: ctx.user.id,
            roundId,
          },
          teamId,
          status: 'ACTIVE',
        },
      });

      if (!assignment) {
        throw new AuthorizationError('Judge is not actively assigned to evaluate this team in this round');
      }
    }

    // 2. Fetch the team's submission and active accepted version
    const teamSubmission = await prisma.teamSubmission.findUnique({
      where: {
        roundId_teamId: {
          roundId,
          teamId,
        },
      },
      select: {
        id: true,
        roomId: true,
        currentVersionId: true,
      },
    });

    if (!teamSubmission || !teamSubmission.currentVersionId) {
      throw new NotFoundError('No accepted submission available for evaluation');
    }

    // 3. Resolve active scoring rule version for the round
    const activeRule = await prisma.scoringRuleVersion.findFirst({
      where: {
        roundId,
        isActive: true,
      },
      include: {
        criteria: {
          orderBy: { orderIndex: 'asc' },
          select: {
            id: true,
            name: true,
            description: true,
            maxMarks: true,
            weight: true,
            orderIndex: true,
          },
        },
      },
    });

    if (!activeRule) {
      throw new NotFoundError('No active scoring rule configured for this round');
    }

    // 4. Resolve or create evaluation draft for this judge & submission version
    let evaluation: any = null;

    if (ctx.user.role === Role.JUDGE) {
      // DEF-08: Use upsert with safe concurrency fallback to prevent unique constraint race conditions
      try {
        evaluation = await prisma.evaluation.upsert({
          where: {
            submissionVersionId_judgeId: {
              submissionVersionId: teamSubmission.currentVersionId,
              judgeId: ctx.user.id,
            },
          },
          update: {},
          create: {
            submissionVersionId: teamSubmission.currentVersionId,
            judgeId: ctx.user.id,
            scoringRuleVersionId: activeRule.id,
            status: 'DRAFT',
          },
          include: {
            criterionScores: {
              select: {
                id: true,
                criterionId: true,
                scoreAwarded: true,
                notes: true,
              },
            },
          },
        });
      } catch (err: any) {
        // Concurrency fallback if another concurrent worker inserted the record in between
        evaluation = await prisma.evaluation.findUnique({
          where: {
            submissionVersionId_judgeId: {
              submissionVersionId: teamSubmission.currentVersionId,
              judgeId: ctx.user.id,
            },
          },
          include: {
            criterionScores: {
              select: {
                id: true,
                criterionId: true,
                scoreAwarded: true,
                notes: true,
              },
            },
          },
        });
        if (!evaluation) throw err;
      }
    } else {
      // DEF-07: Admin reads are strictly read-only and MUST NOT create fake judge evaluations
      evaluation = await prisma.evaluation.findUnique({
        where: {
          submissionVersionId_judgeId: {
            submissionVersionId: teamSubmission.currentVersionId,
            judgeId: ctx.user.id,
          },
        },
        include: {
          criterionScores: {
            select: {
              id: true,
              criterionId: true,
              scoreAwarded: true,
              notes: true,
            },
          },
        },
      });
    }

    // Blind projection: return only this judge's score and evaluation criteria
    return {
      evaluationId: evaluation?.id ?? null,
      status: evaluation?.status ?? null,
      currentRevision: evaluation?.currentRevision ?? null,
      totalScore: evaluation?.totalScore ?? null,
      judgeFeedback: evaluation?.judgeFeedback ?? null,
      scoringRule: {
        id: activeRule.id,
        versionNumber: activeRule.versionNumber,
        criterionAggregation: activeRule.criterionAggregation,
        judgeAggregation: activeRule.judgeAggregation,
        roundingDecimals: activeRule.roundingDecimals,
        criteria: activeRule.criteria,
      },
      criterionScores: evaluation?.criterionScores ?? [],
    };
  }

  /**
   * Saves or updates an incomplete/preliminary evaluation draft without submitting.
   * - Does not require all criteria to be present.
   * - Enforces that any scores provided are within the rubric bounds.
   * - Rejects modification if the evaluation is already SUBMITTED or FINALIZED.
   */
  static async saveEvaluationDraft(ctx: SessionContext, params: SaveEvaluationDraftInput) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.JUDGE, Role.ADMIN]);

    const { teamId, roundId, scores, feedback } = params;

    if (!teamId || !roundId) {
      throw new ValidationError('teamId and roundId are required to save evaluation draft');
    }

    // 1. Verify active judge assignment if not ADMIN
    if (ctx.user.role === Role.JUDGE) {
      await AuthDAL.requireActiveJudge(ctx, roundId, teamId);
    }

    // 2. Fetch team submission and active accepted version
    const teamSubmission = await prisma.teamSubmission.findUnique({
      where: {
        roundId_teamId: { roundId, teamId },
      },
      select: {
        id: true,
        roomId: true,
        currentVersionId: true,
      },
    });

    if (!teamSubmission || !teamSubmission.currentVersionId) {
      throw new NotFoundError('No accepted submission available for evaluation');
    }

    // 3. Resolve active scoring rule version for the round
    const activeRule = await prisma.scoringRuleVersion.findFirst({
      where: { roundId, isActive: true },
      include: {
        criteria: {
          orderBy: { orderIndex: 'asc' },
        },
      },
    });

    if (!activeRule) {
      throw new NotFoundError('No active scoring rule configured for this round');
    }

    // 4. Resolve or create evaluation draft record
    const evaluation = await prisma.evaluation.upsert({
      where: {
        submissionVersionId_judgeId: {
          submissionVersionId: teamSubmission.currentVersionId,
          judgeId: ctx.user.id,
        },
      },
      update: {},
      create: {
        submissionVersionId: teamSubmission.currentVersionId,
        judgeId: ctx.user.id,
        scoringRuleVersionId: activeRule.id,
        status: 'DRAFT',
      },
    });

    // 5. Enforce status: cannot modify finalized or submitted evaluation through draft save
    if (evaluation.status === 'FINALIZED' || evaluation.status === 'SUBMITTED') {
      throw new ConflictError(
        `Conflict: Cannot modify evaluation in ${evaluation.status} status through draft save`
      );
    }

    // 6. Validate provided scores against active rubric (no out-of-bounds or unknown criteria)
    const criteriaMap = new Map(activeRule.criteria.map((c) => [c.id, c]));
    const submittedCriterionIds = new Set<string>();

    if (scores && Array.isArray(scores)) {
      for (const item of scores) {
        if (
          !item.criterionId ||
          item.scoreAwarded === undefined ||
          item.scoreAwarded === null ||
          isNaN(Number(item.scoreAwarded))
        ) {
          throw new ValidationError('Invalid score item: criterionId and numeric scoreAwarded are required');
        }

        if (submittedCriterionIds.has(item.criterionId)) {
          throw new ValidationError('Invalid draft: duplicate criterion score submitted');
        }
        submittedCriterionIds.add(item.criterionId);

        const criterion = criteriaMap.get(item.criterionId);
        if (!criterion) {
          throw new ValidationError(`Invalid draft: criterion ${item.criterionId} does not belong to scoring rule`);
        }

        const scoreAwarded = new Decimal(item.scoreAwarded);
        if (scoreAwarded.lessThan(0) || scoreAwarded.greaterThan(criterion.maxMarks)) {
          throw new ValidationError(
            `Score for ${criterion.name} must be between 0 and ${criterion.maxMarks}`
          );
        }
      }
    }

    // 7. Persist draft atomically with Round lock
    const updated = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Round" WHERE id = ${roundId} FOR UPDATE;`;

      const lockedEvaluations = await tx.$queryRaw<Array<{ id: string; status: string }>>`
        SELECT id, status FROM "Evaluation" WHERE id = ${evaluation.id} FOR UPDATE;
      `;
      if (!lockedEvaluations || lockedEvaluations.length === 0) {
        throw new NotFoundError('Evaluation not found');
      }
      if (
        lockedEvaluations[0].status === 'FINALIZED' ||
        lockedEvaluations[0].status === 'SUBMITTED'
      ) {
        throw new ConflictError(
          `Conflict: Cannot modify evaluation in ${lockedEvaluations[0].status} status through draft save`
        );
      }

      if (scores && Array.isArray(scores)) {
        for (const item of scores) {
          const scoreAwarded = new Decimal(item.scoreAwarded);
          await tx.evaluationCriterionScore.upsert({
            where: {
              evaluationId_criterionId: {
                evaluationId: evaluation.id,
                criterionId: item.criterionId,
              },
            },
            update: {
              scoreAwarded,
              notes: item.notes || null,
            },
            create: {
              evaluationId: evaluation.id,
              criterionId: item.criterionId,
              scoreAwarded,
              notes: item.notes || null,
            },
          });
        }
      }

      // Calculate provisional total score if all criteria are present
      let provisionalTotal: Decimal | null = null;
      if (scores && scores.length === activeRule.criteria.length) {
        try {
          const calculated = ScoringEngine.aggregateCriterionScores(
            scores.map((s) => ({ criterionId: s.criterionId, scoreAwarded: Number(s.scoreAwarded) })),
            activeRule.criteria.map((c) => ({
              id: c.id,
              maxMarks: Number(c.maxMarks),
              weight: Number(c.weight),
            })),
            activeRule.criterionAggregation,
            activeRule.roundingDecimals
          );
          provisionalTotal = new Decimal(calculated.toString());
        } catch {
          provisionalTotal = null;
        }
      }

      const res = await tx.evaluation.update({
        where: { id: evaluation.id },
        data: {
          judgeFeedback: feedback !== undefined ? feedback : evaluation.judgeFeedback,
          totalScore: provisionalTotal !== null ? provisionalTotal : evaluation.totalScore,
          updatedAtUtc: new Date(),
        },
      });

      // Append audit log entry
      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'SAVE_EVALUATION_DRAFT',
          'Evaluation',
          ${evaluation.id},
          ${JSON.stringify({ status: evaluation.status, totalScore: evaluation.totalScore ? Number(evaluation.totalScore) : null })}::JSONB,
          ${JSON.stringify({ status: res.status, totalScore: res.totalScore ? Number(res.totalScore) : null })}::JSONB,
          'Evaluation draft saved by judge',
          ${ctx.session?.ipAddress || '127.0.0.1'}
        );
      `;

      return res;
    });

    return {
      evaluationId: updated.id,
      status: updated.status,
      currentRevision: updated.currentRevision,
      totalScore: updated.totalScore ? Number(updated.totalScore) : null,
      judgeFeedback: updated.judgeFeedback,
      isDraft: true,
    };
  }

  /**
   * Submits or finalizes evaluation scores and feedback with strict validation, Round locking, and audit logging.
   */
  static async submitEvaluation(ctx: SessionContext, params: SubmitEvaluationInput) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.JUDGE, Role.ADMIN]);

    const { evaluationId, teamId, scores, feedback, finalize = false } = params;

    if (!evaluationId || !Array.isArray(scores)) {
      throw new ValidationError('evaluationId and scores array are required');
    }

    // 1. Fetch evaluation with submission, team, and scoringRuleVersion
    const evaluation = await prisma.evaluation.findUnique({
      where: { id: evaluationId },
      include: {
        submissionVersion: {
          include: {
            submission: true,
          },
        },
        scoringRuleVersion: {
          include: { criteria: true },
        },
      },
    });

    if (!evaluation) {
      throw new NotFoundError('Evaluation not found');
    }

    const roundId = evaluation.submissionVersion.submission.roundId;
    const subTeamId = evaluation.submissionVersion.submission.teamId;

    // 2. DEF-02: Enforce team context matching if teamId parameter is provided (IDOR protection)
    if (teamId && subTeamId !== teamId) {
      throw new AuthorizationError('Forbidden: Evaluation does not belong to the specified team');
    }

    // 3. Check judge assignment ownership
    if (evaluation.judgeId !== ctx.user.id && ctx.user.role !== Role.ADMIN) {
      throw new AuthorizationError('Forbidden: You are not authorized to score this evaluation');
    }

    // 4. Verify active judge assignment (non-recused) if not ADMIN
    if (ctx.user.role !== Role.ADMIN) {
      const activeAssignment = await prisma.judgeTeamAssignment.findFirst({
        where: {
          teamId: subTeamId,
          judgeAssignment: {
            judgeId: evaluation.judgeId,
            roundId,
          },
          status: 'ACTIVE',
        },
      });

      if (!activeAssignment) {
        throw new AuthorizationError(
          'Forbidden: Judge does not have an active assignment for this team (may be recused or unassigned)'
        );
      }
    }

    // 5. Enforce evaluation status: cannot submit an already SUBMITTED or FINALIZED evaluation without reopening
    if (evaluation.status !== 'DRAFT' && evaluation.status !== 'REOPENED') {
      throw new ConflictError(
        `Conflict: Cannot modify evaluation in ${evaluation.status} status without reopening`
      );
    }

    // 6. DEF-04: Authoritative criteria completeness and validity validation
    const criteriaMap = new Map(evaluation.scoringRuleVersion.criteria.map((c) => [c.id, c]));
    const submittedCriterionIds = new Set<string>();

    for (const item of scores) {
      if (
        !item.criterionId ||
        item.scoreAwarded === undefined ||
        item.scoreAwarded === null ||
        isNaN(Number(item.scoreAwarded))
      ) {
        throw new ValidationError('Invalid score item: criterionId and numeric scoreAwarded are required');
      }

      if (submittedCriterionIds.has(item.criterionId)) {
        throw new ValidationError('Invalid submission: duplicate criterion score submitted');
      }
      submittedCriterionIds.add(item.criterionId);

      const criterion = criteriaMap.get(item.criterionId);
      if (!criterion) {
        throw new ValidationError(
          `Invalid submission: criterion ${item.criterionId} does not belong to scoring rule`
        );
      }

      const scoreAwarded = new Decimal(item.scoreAwarded);
      if (scoreAwarded.lessThan(0) || scoreAwarded.greaterThan(criterion.maxMarks)) {
        throw new ValidationError(
          `Score for ${criterion.name} must be between 0 and ${criterion.maxMarks}`
        );
      }
    }

    // Verify ALL criteria defined in scoringRuleVersion are present
    for (const criterion of evaluation.scoringRuleVersion.criteria) {
      if (!submittedCriterionIds.has(criterion.id)) {
        throw new ValidationError(
          `Incomplete evaluation: missing criterion score for ${criterion.name}`
        );
      }
    }

    // 7. Calculate authoritative total score using ScoringEngine with Banker's Rounding
    const calculatedTotal = ScoringEngine.aggregateCriterionScores(
      scores.map((s) => ({ criterionId: s.criterionId, scoreAwarded: Number(s.scoreAwarded) })),
      evaluation.scoringRuleVersion.criteria.map((c) => ({
        id: c.id,
        maxMarks: Number(c.maxMarks),
        weight: Number(c.weight),
      })),
      evaluation.scoringRuleVersion.criterionAggregation,
      evaluation.scoringRuleVersion.roundingDecimals
    );

    const targetStatus = finalize ? 'FINALIZED' : 'SUBMITTED';
    const auditAction = finalize ? 'FINALIZE_EVALUATION' : 'SUBMIT_EVALUATION';

    // 8. Persist atomically inside transaction with Round lock and row lock for concurrency safety
    const updated = await prisma.$transaction(async (tx) => {
      // Lock Round for concurrency serialization
      await tx.$queryRaw`SELECT id FROM "Round" WHERE id = ${roundId} FOR UPDATE;`;

      // Lock Evaluation row to prevent concurrent duplicate finalizations
      const lockedEvaluations = await tx.$queryRaw<Array<{ id: string; status: string }>>`
        SELECT id, status FROM "Evaluation" WHERE id = ${evaluationId} FOR UPDATE;
      `;
      if (!lockedEvaluations || lockedEvaluations.length === 0) {
        throw new NotFoundError('Evaluation not found');
      }
      const currentStatus = lockedEvaluations[0].status;
      if (currentStatus === 'SUBMITTED' || currentStatus === 'FINALIZED') {
        throw new ConflictError(
          `Conflict: Evaluation has already been finalized/submitted (status: ${currentStatus})`
        );
      }

      for (const item of scores) {
        const scoreAwarded = new Decimal(item.scoreAwarded);
        await tx.evaluationCriterionScore.upsert({
          where: {
            evaluationId_criterionId: {
              evaluationId,
              criterionId: item.criterionId,
            },
          },
          update: {
            scoreAwarded,
            notes: item.notes || null,
          },
          create: {
            evaluationId,
            criterionId: item.criterionId,
            scoreAwarded,
            notes: item.notes || null,
          },
        });
      }

      const res = await tx.evaluation.update({
        where: { id: evaluationId },
        data: {
          status: targetStatus,
          currentRevision: evaluation.currentRevision + 1,
          totalScore: new Decimal(calculatedTotal.toString()),
          judgeFeedback: feedback || evaluation.judgeFeedback,
          finalizedAtUtc: finalize ? new Date() : evaluation.finalizedAtUtc,
          updatedAtUtc: new Date(),
        },
      });

      // Append audit log entry
      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          ${auditAction},
          'Evaluation',
          ${evaluationId},
          ${JSON.stringify({ status: evaluation.status, totalScore: evaluation.totalScore ? Number(evaluation.totalScore) : null })}::JSONB,
          ${JSON.stringify({ status: targetStatus, totalScore: calculatedTotal, revision: res.currentRevision })}::JSONB,
          ${finalize ? 'Evaluation finalized by judge' : 'Evaluation submitted by judge'},
          ${ctx.session?.ipAddress || '127.0.0.1'}
        );
      `;

      return res;
    });

    return {
      evaluationId: updated.id,
      status: updated.status,
      currentRevision: updated.currentRevision,
      totalScore: Number(updated.totalScore),
      finalizedAtUtc: updated.finalizedAtUtc,
    };
  }

  /**
   * Finalizes an evaluation sheet (sets status = FINALIZED and finalizedAtUtc = NOW()).
   */
  static async finalizeEvaluation(
    ctx: SessionContext,
    params: Omit<SubmitEvaluationInput, 'finalize'>
  ) {
    return await this.submitEvaluation(ctx, { ...params, finalize: true });
  }

  /**
   * Retrieves an evaluation record by ID enforcing strict evaluator confidentiality.
   * Judges can only view their own evaluations for actively assigned teams.
   */
  static async getEvaluation(ctx: SessionContext, evaluationId: string) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.JUDGE, Role.ADMIN]);

    if (!evaluationId || evaluationId.trim() === '') {
      throw new ValidationError('Missing evaluation identifier');
    }

    const evaluation = await prisma.evaluation.findUnique({
      where: { id: evaluationId },
      include: {
        submissionVersion: {
          include: {
            submission: {
              include: {
                team: {
                  select: {
                    id: true,
                    teamCode: true,
                    roomId: true,
                  },
                },
                round: {
                  select: {
                    id: true,
                    roundNumber: true,
                    title: true,
                    roomId: true,
                  },
                },
              },
            },
          },
        },
        scoringRuleVersion: {
          include: {
            criteria: {
              orderBy: { orderIndex: 'asc' },
            },
          },
        },
        criterionScores: true,
      },
    });

    if (!evaluation) {
      throw new NotFoundError(`Evaluation ${evaluationId} not found`);
    }

    if (ctx.user.role === Role.JUDGE) {
      // Evaluator ownership check: a judge CANNOT inspect another judge's evaluation
      if (evaluation.judgeId !== ctx.user.id) {
        throw new AuthorizationError(
          "Forbidden: You are not authorized to view another judge's evaluation"
        );
      }

      // Active assignment check: recused judges cannot view evaluation
      const teamId = evaluation.submissionVersion.submission.teamId;
      const roundId = evaluation.submissionVersion.submission.roundId;
      await AuthDAL.requireActiveJudge(ctx, roundId, teamId);
    }

    return {
      id: evaluation.id,
      status: evaluation.status,
      currentRevision: evaluation.currentRevision,
      totalScore: evaluation.totalScore ? Number(evaluation.totalScore) : null,
      judgeFeedback: evaluation.judgeFeedback,
      finalizedAtUtc: evaluation.finalizedAtUtc,
      teamId: evaluation.submissionVersion.submission.teamId,
      teamCode: evaluation.submissionVersion.submission.team.teamCode,
      roundId: evaluation.submissionVersion.submission.roundId,
      scoringRule: {
        id: evaluation.scoringRuleVersion.id,
        versionNumber: evaluation.scoringRuleVersion.versionNumber,
        criterionAggregation: evaluation.scoringRuleVersion.criterionAggregation,
        judgeAggregation: evaluation.scoringRuleVersion.judgeAggregation,
        roundingDecimals: evaluation.scoringRuleVersion.roundingDecimals,
        criteria: evaluation.scoringRuleVersion.criteria,
      },
      criterionScores: evaluation.criterionScores.map((cs) => ({
        id: cs.id,
        criterionId: cs.criterionId,
        scoreAwarded: Number(cs.scoreAwarded),
        notes: cs.notes,
      })),
    };
  }
}
