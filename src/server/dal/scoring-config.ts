import { prisma } from '../db/client';
import {
  SessionContext,
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  ValidationError,
  ConflictError,
} from './types';
import { AuthDAL } from './auth';
import { ScoringEngine } from '../scoring/engine';
import {
  Role,
  RoundStatus,
  CriterionAggregationType,
  JudgeAggregationType,
  TieBreakerPolicy,
} from '@prisma/client';
import { Decimal } from '@prisma/client/runtime/library';

export interface CreateCriterionInput {
  name: string;
  description?: string;
  maxMarks: number;
  weight?: number;
  orderIndex?: number;
}

export interface CreateScoringRuleInput {
  roundId: string;
  rubricName?: string;
  criterionAggregation?: CriterionAggregationType;
  judgeAggregation?: JudgeAggregationType;
  tieBreakerPolicy?: TieBreakerPolicy;
  priorityCriterionName?: string;
  priorityCriterionId?: string;
  requiredJudgeCount?: number;
  roundingDecimals?: number;
  criteria: CreateCriterionInput[];
}

export interface ConfigureRoundScoringInput {
  requiredJudgeCount?: number;
  weight?: number;
}

export class ScoringConfigDAL {
  /**
   * Validates that session context is present, authenticated, and not expired.
   */
  private static validateSession(ctx: SessionContext): void {
    if (!ctx || !ctx.user) {
      throw new AuthenticationError('Authentication required');
    }
    if (
      ctx.session?.expiresAtUtc &&
      Date.now() - new Date(ctx.session.expiresAtUtc).getTime() > 60000
    ) {
      throw new AuthenticationError('Session has expired');
    }
  }

  /**
   * Creates a new versioned scoring rule with rubric and criteria for a round.
   * Enforces:
   * 1. Only Admin or assigned Room Coordinator can configure scoring.
   * 2. Scoring rule is frozen once judging begins (round is not DRAFT or evaluations exist).
   * 3. Criteria validation (non-empty, positive maxMarks, non-negative weight, unique orderIndex).
   * 4. Tie-breaking policy and priority criterion configuration.
   * 5. Atomically deactivates older versions and activates the new rule.
   * 6. Appends cryptographic audit log entry.
   */
  static async createScoringRule(ctx: SessionContext, input: CreateScoringRuleInput) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN, Role.COORDINATOR]);

    const {
      roundId,
      rubricName = 'Default Rubric',
      criterionAggregation = CriterionAggregationType.SUM,
      judgeAggregation = JudgeAggregationType.AVERAGE,
      tieBreakerPolicy = TieBreakerPolicy.ALPHABETICAL_STRICT,
      priorityCriterionName,
      priorityCriterionId,
      requiredJudgeCount = 1,
      roundingDecimals = 2,
      criteria,
    } = input;

    // 1. Verify Round exists and check coordinator room authorization
    const round = await prisma.round.findUnique({
      where: { id: roundId },
      select: { id: true, roomId: true, status: true, title: true, roundNumber: true },
    });
    if (!round) {
      throw new NotFoundError('Round not found');
    }
    await AuthDAL.requireCoordinatorRoom(ctx, round.roomId);

    // 2. Immutability Check: frozen when round leaves DRAFT or evaluations exist
    if (round.status !== RoundStatus.DRAFT) {
      throw new ConflictError(
        `Scoring configuration is frozen: round "${round.title}" is in ${round.status} status. Only rounds in DRAFT can receive new scoring rules.`
      );
    }

    const evalCount = await prisma.evaluation.count({
      where: {
        scoringRuleVersion: { roundId },
      },
    });
    if (evalCount > 0) {
      throw new ConflictError(
        `Scoring configuration is frozen: evaluations already exist for round "${round.title}". Scoring rules cannot be modified once evaluations begin.`
      );
    }

    // 3. Validate Criteria
    if (!Array.isArray(criteria) || criteria.length === 0) {
      throw new ValidationError('At least one evaluation criterion is required');
    }

    const seenOrderIndices = new Set<number>();
    const seenNames = new Set<string>();

    for (let i = 0; i < criteria.length; i++) {
      const c = criteria[i];
      if (!c.name || c.name.trim().length === 0) {
        throw new ValidationError(`Criterion at index ${i} has an empty name`);
      }
      const trimmedName = c.name.trim();
      if (seenNames.has(trimmedName.toLowerCase())) {
        throw new ValidationError(`Duplicate criterion name: "${trimmedName}"`);
      }
      seenNames.add(trimmedName.toLowerCase());

      if (typeof c.maxMarks !== 'number' || !Number.isFinite(c.maxMarks) || c.maxMarks <= 0) {
        throw new ValidationError(`Criterion "${trimmedName}" must have maxMarks > 0`);
      }
      if (c.maxMarks > 999.99) {
        throw new ValidationError(`Criterion "${trimmedName}" maxMarks exceeds maximum 999.99`);
      }

      const weight = c.weight !== undefined ? c.weight : 1.0;
      if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0) {
        throw new ValidationError(`Criterion "${trimmedName}" weight cannot be negative`);
      }

      const orderIndex = c.orderIndex !== undefined ? c.orderIndex : i + 1;
      if (seenOrderIndices.has(orderIndex)) {
        throw new ValidationError(`Duplicate criterion orderIndex ${orderIndex} for "${trimmedName}"`);
      }
      seenOrderIndices.add(orderIndex);
    }

    // 4. Validate formulas and parameters
    if (!Object.values(CriterionAggregationType).includes(criterionAggregation)) {
      throw new ValidationError(`Invalid criterion aggregation type: ${criterionAggregation}`);
    }
    if (!Object.values(JudgeAggregationType).includes(judgeAggregation)) {
      throw new ValidationError(`Invalid judge aggregation type: ${judgeAggregation}`);
    }
    if (!Object.values(TieBreakerPolicy).includes(tieBreakerPolicy)) {
      throw new ValidationError(`Invalid tie-breaker policy: ${tieBreakerPolicy}`);
    }
    if (
      typeof requiredJudgeCount !== 'number' ||
      !Number.isInteger(requiredJudgeCount) ||
      requiredJudgeCount < 1 ||
      requiredJudgeCount > 100
    ) {
      throw new ValidationError('requiredJudgeCount must be an integer between 1 and 100');
    }
    if (
      typeof roundingDecimals !== 'number' ||
      !Number.isInteger(roundingDecimals) ||
      roundingDecimals < 0 ||
      roundingDecimals > 4
    ) {
      throw new ValidationError('roundingDecimals must be an integer between 0 and 4');
    }

    const ip = ctx.session?.ipAddress || '127.0.0.1';

    // 5. Execute within serialized transaction
    return await prisma.$transaction(async (tx) => {
      // Lock round row
      await tx.$queryRaw`SELECT id FROM "Round" WHERE id = ${roundId} FOR UPDATE;`;

      // Get next version number
      const maxVer = await tx.scoringRuleVersion.aggregate({
        where: { roundId },
        _max: { versionNumber: true },
      });
      const nextVersionNumber = (maxVer._max.versionNumber || 0) + 1;

      // Deactivate any existing active versions
      await tx.scoringRuleVersion.updateMany({
        where: { roundId, isActive: true },
        data: { isActive: false },
      });

      // Create new ScoringRuleVersion
      const createdRule = await tx.scoringRuleVersion.create({
        data: {
          roundId,
          versionNumber: nextVersionNumber,
          rubricName: rubricName.trim(),
          criterionAggregation,
          judgeAggregation,
          tieBreakerPolicy,
          requiredJudgeCount,
          roundingDecimals,
          isActive: true,
        },
      });

      // Create Criteria
      const createdCriteria: any[] = [];
      for (let i = 0; i < criteria.length; i++) {
        const c = criteria[i];
        const crit = await tx.evaluationCriterion.create({
          data: {
            scoringRuleVersionId: createdRule.id,
            name: c.name.trim(),
            description: c.description?.trim() || null,
            maxMarks: new Decimal(c.maxMarks.toFixed(2)),
            weight: new Decimal((c.weight !== undefined ? c.weight : 1.0).toFixed(2)),
            orderIndex: c.orderIndex !== undefined ? c.orderIndex : i + 1,
          },
        });
        createdCriteria.push(crit);
      }

      // Handle Priority Criterion if policy is CRITERION_PRIORITY
      let finalPriorityCriterionId: string | null = null;
      if (tieBreakerPolicy === TieBreakerPolicy.CRITERION_PRIORITY) {
        if (priorityCriterionId) {
          finalPriorityCriterionId = priorityCriterionId;
        } else if (priorityCriterionName) {
          const match = createdCriteria.find(
            (c) => c.name.toLowerCase() === priorityCriterionName.trim().toLowerCase()
          );
          if (match) {
            finalPriorityCriterionId = match.id;
          } else {
            throw new ValidationError(
              `Priority criterion "${priorityCriterionName}" not found among created criteria`
            );
          }
        } else {
          // Default to first criterion if not specified
          finalPriorityCriterionId = createdCriteria[0].id;
        }

        if (finalPriorityCriterionId) {
          await tx.scoringRuleVersion.update({
            where: { id: createdRule.id },
            data: { priorityCriterionId: finalPriorityCriterionId },
          });
        }
      }

      // Sync round's requiredJudgeCount
      await tx.round.update({
        where: { id: roundId },
        data: { requiredJudgeCount },
      });

      // Append audit log entry
      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'CREATE_SCORING_RULE',
          'ScoringRuleVersion',
          ${createdRule.id},
          NULL,
          ${JSON.stringify({
            versionNumber: nextVersionNumber,
            rubricName,
            criterionAggregation,
            judgeAggregation,
            tieBreakerPolicy,
            requiredJudgeCount,
            criteriaCount: createdCriteria.length,
          })}::JSONB,
          'Created versioned scoring rule and rubric criteria',
          ${ip}
        );
      `;

      return {
        id: createdRule.id,
        roundId,
        versionNumber: nextVersionNumber,
        rubricName: createdRule.rubricName,
        criterionAggregation: createdRule.criterionAggregation,
        judgeAggregation: createdRule.judgeAggregation,
        tieBreakerPolicy: createdRule.tieBreakerPolicy,
        priorityCriterionId: finalPriorityCriterionId,
        requiredJudgeCount: createdRule.requiredJudgeCount,
        roundingDecimals: createdRule.roundingDecimals,
        isActive: true,
        criteria: createdCriteria.map((c) => ({
          id: c.id,
          name: c.name,
          description: c.description,
          maxMarks: Number(c.maxMarks),
          weight: Number(c.weight),
          orderIndex: c.orderIndex,
        })),
      };
    });
  }

  /**
   * Configures Round-level scoring parameters: requiredJudgeCount and multi-round weight.
   */
  static async configureRoundScoring(
    ctx: SessionContext,
    roundId: string,
    input: ConfigureRoundScoringInput
  ) {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN, Role.COORDINATOR]);

    const round = await prisma.round.findUnique({
      where: { id: roundId },
      select: { id: true, roomId: true, title: true, status: true, requiredJudgeCount: true, weight: true },
    });
    if (!round) {
      throw new NotFoundError('Round not found');
    }
    await AuthDAL.requireCoordinatorRoom(ctx, round.roomId);

    // Immutability Check: Parameters are frozen once round leaves DRAFT or evaluations exist
    if (round.status !== RoundStatus.DRAFT) {
      throw new ConflictError(
        `Cannot alter required judge quorum: round "${round.title}" is in ${round.status} status. Quorum can only be configured while round is in DRAFT.`
      );
    }
    const evalCount = await prisma.evaluation.count({
      where: { scoringRuleVersion: { roundId } },
    });
    if (evalCount > 0) {
      throw new ConflictError(
        `Cannot alter required judge quorum: evaluations already exist for round "${round.title}". Scoring parameters are frozen once evaluations begin.`
      );
    }

    const updateData: any = {};
    if (input.requiredJudgeCount !== undefined) {
      if (
        typeof input.requiredJudgeCount !== 'number' ||
        !Number.isInteger(input.requiredJudgeCount) ||
        input.requiredJudgeCount < 1 ||
        input.requiredJudgeCount > 100
      ) {
        throw new ValidationError('requiredJudgeCount must be an integer between 1 and 100');
      }
      updateData.requiredJudgeCount = input.requiredJudgeCount;
    }

    if (input.weight !== undefined) {
      if (
        typeof input.weight !== 'number' ||
        !Number.isFinite(input.weight) ||
        input.weight < 0 ||
        input.weight > 100
      ) {
        throw new ValidationError('Round weight must be a finite number between 0 and 100');
      }
      updateData.weight = new Decimal(input.weight.toFixed(2));
    }

    if (Object.keys(updateData).length === 0) {
      throw new ValidationError('No configuration parameters provided');
    }

    const ip = ctx.session?.ipAddress || '127.0.0.1';

    return await prisma.$transaction(async (tx) => {
      const updated = await tx.round.update({
        where: { id: roundId },
        data: updateData,
      });

      // Synchronize active scoring rule version to guarantee zero divergence
      if (input.requiredJudgeCount !== undefined) {
        await tx.scoringRuleVersion.updateMany({
          where: { roundId, isActive: true },
          data: { requiredJudgeCount: input.requiredJudgeCount },
        });
      }

      // Append audit log
      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'CONFIGURE_ROUND_SCORING',
          'Round',
          ${roundId},
          ${JSON.stringify({
            requiredJudgeCount: round.requiredJudgeCount,
            weight: Number(round.weight),
          })}::JSONB,
          ${JSON.stringify(updateData)}::JSONB,
          'Updated round scoring configuration',
          ${ip}
        );
      `;

      return {
        id: updated.id,
        title: updated.title,
        requiredJudgeCount: updated.requiredJudgeCount,
        weight: Number(updated.weight),
      };
    });
  }

  /**
   * Retrieves active scoring configuration and past rule versions for a round.
   */
  static async getScoringConfiguration(ctx: SessionContext, roundId: string) {
    this.validateSession(ctx);

    const round = await prisma.round.findUnique({
      where: { id: roundId },
      include: {
        scoringRuleVersions: {
          orderBy: { versionNumber: 'desc' },
          include: {
            criteria: {
              orderBy: { orderIndex: 'asc' },
            },
          },
        },
      },
    });

    if (!round) {
      throw new NotFoundError('Round not found');
    }

    const activeRule = round.scoringRuleVersions.find((v) => v.isActive) || round.scoringRuleVersions[0] || null;

    return {
      roundId: round.id,
      roundNumber: round.roundNumber,
      roundTitle: round.title,
      roundStatus: round.status,
      roomId: round.roomId,
      requiredJudgeCount: activeRule?.requiredJudgeCount ?? round.requiredJudgeCount ?? 1,
      roundWeight: Number(round.weight),
      activeRule: activeRule
        ? {
            id: activeRule.id,
            versionNumber: activeRule.versionNumber,
            rubricName: activeRule.rubricName,
            criterionAggregation: activeRule.criterionAggregation,
            judgeAggregation: activeRule.judgeAggregation,
            tieBreakerPolicy: activeRule.tieBreakerPolicy,
            priorityCriterionId: activeRule.priorityCriterionId,
            requiredJudgeCount: activeRule.requiredJudgeCount,
            roundingDecimals: activeRule.roundingDecimals,
            isActive: activeRule.isActive,
            criteria: activeRule.criteria.map((c) => ({
              id: c.id,
              name: c.name,
              description: c.description,
              maxMarks: Number(c.maxMarks),
              weight: Number(c.weight),
              orderIndex: c.orderIndex,
            })),
          }
        : null,
      allVersions: round.scoringRuleVersions.map((v) => ({
        id: v.id,
        versionNumber: v.versionNumber,
        rubricName: v.rubricName,
        isActive: v.isActive,
        createdAtUtc: v.createdAtUtc,
      })),
    };
  }

  /**
   * Computes cumulative room-level multi-round standings.
   */
  static async getCumulativeStandings(ctx: SessionContext, roomId: string) {
    this.validateSession(ctx);
    return await ScoringEngine.calculateCumulativeRoomSnapshot(roomId);
  }
}
