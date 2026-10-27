import { prisma } from '../db/client';
import {
  SessionContext,
  AuthorizationError,
  NotFoundError,
  ValidationError,
  ConflictError,
} from './types';
import { AuthDAL } from './auth';
import { QualificationEngine, ConfigureQualificationPolicyInput, ApproveAdvancementInput } from '../scoring/qualification';
import { Role, RoundStatus, AdvancementPolicyType, CutoffTiePolicy, QualificationDecisionStatus, TeamQualificationStatus } from '@prisma/client';

export class QualificationDAL {
  /**
   * Retrieves the configured qualification policy for a round.
   */
  static async getRoundQualificationPolicy(ctx: SessionContext, roundId: string) {
    const round = await prisma.round.findUnique({
      where: { id: roundId },
      include: {
        qualificationPolicy: {
          include: {
            destinationRound: {
              select: { id: true, title: true, roundNumber: true, status: true },
            },
          },
        },
      },
    });

    if (!round) {
      throw new NotFoundError('Round not found');
    }

    if (ctx.user.role === Role.COORDINATOR) {
      await AuthDAL.requireCoordinatorRoom(ctx, round.roomId);
    }

    const policy = round.qualificationPolicy;
    if (!policy) {
      return {
        roundId,
        policyType: AdvancementPolicyType.NO_AUTOMATIC_ADVANCEMENT,
        topN: null,
        scoreThreshold: null,
        percentageThreshold: null,
        cutoffTiePolicy: CutoffTiePolicy.TIE_BREAKER_STRICT,
        destinationRoundId: null,
        destinationRound: null,
        isConfigured: false,
      };
    }

    return {
      id: policy.id,
      roundId: policy.roundId,
      policyType: policy.policyType,
      topN: policy.topN,
      scoreThreshold: policy.scoreThreshold ? Number(policy.scoreThreshold) : null,
      percentageThreshold: policy.percentageThreshold ? Number(policy.percentageThreshold) : null,
      cutoffTiePolicy: policy.cutoffTiePolicy,
      destinationRoundId: policy.destinationRoundId,
      destinationRound: policy.destinationRound,
      isConfigured: true,
      updatedAtUtc: policy.updatedAtUtc,
    };
  }

  /**
   * Configures or updates the advancement policy for a round.
   * Authorized for Admins and Room Coordinators.
   */
  static async configureRoundQualificationPolicy(
    ctx: SessionContext,
    roundId: string,
    input: ConfigureQualificationPolicyInput
  ) {
    AuthDAL.requireRole(ctx, [Role.ADMIN, Role.COORDINATOR]);

    const round = await prisma.round.findUnique({
      where: { id: roundId },
    });

    if (!round) {
      throw new NotFoundError('Round not found');
    }

    await AuthDAL.requireCoordinatorRoom(ctx, round.roomId);

    // Validation
    const { policyType, topN, scoreThreshold, percentageThreshold, cutoffTiePolicy, destinationRoundId } = input;

    if (!policyType || !Object.values(AdvancementPolicyType).includes(policyType)) {
      throw new ValidationError(`Invalid advancement policy type: ${policyType}`);
    }

    if (policyType === AdvancementPolicyType.TOP_N) {
      if (topN === undefined || topN === null || !Number.isInteger(topN) || topN <= 0) {
        throw new ValidationError('topN must be a positive integer for TOP_N policy');
      }
    }

    if (policyType === AdvancementPolicyType.SCORE_THRESHOLD) {
      if (scoreThreshold === undefined || scoreThreshold === null || isNaN(scoreThreshold) || scoreThreshold < 0) {
        throw new ValidationError('scoreThreshold must be a non-negative number for SCORE_THRESHOLD policy');
      }
    }

    if (policyType === AdvancementPolicyType.PERCENTAGE_THRESHOLD) {
      if (
        percentageThreshold === undefined ||
        percentageThreshold === null ||
        isNaN(percentageThreshold) ||
        percentageThreshold <= 0 ||
        percentageThreshold > 100
      ) {
        throw new ValidationError('percentageThreshold must be between 0 and 100 for PERCENTAGE_THRESHOLD policy');
      }
    }

    if (cutoffTiePolicy && !Object.values(CutoffTiePolicy).includes(cutoffTiePolicy)) {
      throw new ValidationError(`Invalid cutoff tie policy: ${cutoffTiePolicy}`);
    }

    // Validate destination round if provided
    if (destinationRoundId) {
      if (destinationRoundId === roundId) {
        throw new ValidationError('Destination round cannot be the same as the source round');
      }

      const destRound = await prisma.round.findUnique({
        where: { id: destinationRoundId },
      });

      if (!destRound) {
        throw new NotFoundError(`Destination round ${destinationRoundId} not found`);
      }

      if (destRound.roomId !== round.roomId) {
        throw new ValidationError('Destination round must belong to the same event room');
      }

      if (destRound.roundNumber <= round.roundNumber) {
        throw new ValidationError(
          `Destination round (#${destRound.roundNumber}) must be a subsequent round after source round (#${round.roundNumber})`
        );
      }
    }

    // Atomic upsert with audit log
    const updated = await prisma.$transaction(async (tx) => {
      const existing = await tx.roundQualificationPolicy.findUnique({
        where: { roundId },
      });

      const policy = await tx.roundQualificationPolicy.upsert({
        where: { roundId },
        create: {
          roundId,
          policyType,
          topN: policyType === AdvancementPolicyType.TOP_N ? topN : null,
          scoreThreshold: policyType === AdvancementPolicyType.SCORE_THRESHOLD ? scoreThreshold : null,
          percentageThreshold: policyType === AdvancementPolicyType.PERCENTAGE_THRESHOLD ? percentageThreshold : null,
          cutoffTiePolicy: cutoffTiePolicy || CutoffTiePolicy.TIE_BREAKER_STRICT,
          destinationRoundId: destinationRoundId || null,
        },
        update: {
          policyType,
          topN: policyType === AdvancementPolicyType.TOP_N ? topN : null,
          scoreThreshold: policyType === AdvancementPolicyType.SCORE_THRESHOLD ? scoreThreshold : null,
          percentageThreshold: policyType === AdvancementPolicyType.PERCENTAGE_THRESHOLD ? percentageThreshold : null,
          cutoffTiePolicy: cutoffTiePolicy || CutoffTiePolicy.TIE_BREAKER_STRICT,
          destinationRoundId: destinationRoundId || null,
        },
      });

      // Append audit log
      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'CONFIGURE_QUALIFICATION_POLICY',
          'RoundQualificationPolicy',
          ${policy.id},
          ${existing ? JSON.stringify(existing) : null}::JSONB,
          ${JSON.stringify(policy)}::JSONB,
          'Configured round qualification policy',
          ${ctx.session?.ipAddress || '127.0.0.1'}
        );
      `;

      return policy;
    });

    return {
      id: updated.id,
      roundId: updated.roundId,
      policyType: updated.policyType,
      topN: updated.topN,
      scoreThreshold: updated.scoreThreshold ? Number(updated.scoreThreshold) : null,
      percentageThreshold: updated.percentageThreshold ? Number(updated.percentageThreshold) : null,
      cutoffTiePolicy: updated.cutoffTiePolicy,
      destinationRoundId: updated.destinationRoundId,
    };
  }

  /**
   * Previews qualification standings for a round.
   */
  static async previewRoundQualification(ctx: SessionContext, roundId: string) {
    return await QualificationEngine.previewQualification(ctx, roundId);
  }

  /**
   * Approves advancement for a round.
   */
  static async approveRoundAdvancement(
    ctx: SessionContext,
    roundId: string,
    input?: ApproveAdvancementInput
  ) {
    return await QualificationEngine.approveAdvancement(ctx, roundId, input);
  }

  /**
   * Lists qualification decisions and history for a source round.
   */
  static async listQualificationDecisions(ctx: SessionContext, roundId: string) {
    AuthDAL.requireRole(ctx, [Role.ADMIN, Role.COORDINATOR]);

    const round = await prisma.round.findUnique({
      where: { id: roundId },
      select: { roomId: true },
    });

    if (!round) throw new NotFoundError('Round not found');
    await AuthDAL.requireCoordinatorRoom(ctx, round.roomId);

    const decisions = await prisma.roundQualificationDecision.findMany({
      where: { sourceRoundId: roundId },
      orderBy: { createdAtUtc: 'desc' },
      include: {
        destinationRound: {
          select: { id: true, title: true, roundNumber: true, status: true },
        },
        approvedBy: {
          select: { id: true, username: true, fullName: true },
        },
        records: {
          include: {
            team: {
              select: { id: true, teamCode: true, teamName: true },
            },
          },
          orderBy: { rank: 'asc' },
        },
      },
    });

    // Check freshness for each decision
    const enriched = await Promise.all(
      decisions.map(async (d) => {
        const freshness = await QualificationEngine.checkDecisionFreshness(d.id);
        const qualifiedCount = d.records.filter((r) => r.status === TeamQualificationStatus.QUALIFIED).length;
        const eliminatedCount = d.records.filter((r) => r.status === TeamQualificationStatus.ELIMINATED).length;

        // If freshness says outdated and status is APPROVED, display dynamic status as OUTDATED
        const effectiveStatus = d.status === QualificationDecisionStatus.APPROVED && freshness.isOutdated
          ? QualificationDecisionStatus.OUTDATED
          : d.status;

        return {
          id: d.id,
          sourceRoundId: d.sourceRoundId,
          destinationRoundId: d.destinationRoundId,
          destinationRound: d.destinationRound,
          publicationRevisionNumber: d.publicationRevisionNumber,
          status: effectiveStatus,
          policySnapshot: d.policySnapshot,
          approvedBy: d.approvedBy,
          approvedAtUtc: d.approvedAtUtc,
          createdAtUtc: d.createdAtUtc,
          isFresh: freshness.isFresh,
          outdatedReason: freshness.reason,
          qualifiedCount,
          eliminatedCount,
          records: d.records.map((r) => ({
            id: r.id,
            teamId: r.teamId,
            teamCode: r.team.teamCode,
            teamName: r.team.teamName,
            rank: r.rank,
            score: r.score ? Number(r.score) : null,
            status: r.status,
            isCutoffTied: r.isCutoffTied,
            advancedToRoundId: r.advancedToRoundId,
            advancedAtUtc: r.advancedAtUtc,
            notes: r.notes,
          })),
        };
      })
    );

    return enriched;
  }

  private static readonly decisionCache = new Map<
    string,
    { decision: { records: Array<{ teamId: string; status: TeamQualificationStatus }> } | null; cachedAt: number }
  >();
  private static readonly DECISION_CACHE_TTL_MS = 5000;

  static clearDecisionCache(): void {
    this.decisionCache.clear();
  }

  /**
   * Asserts that a team is authorized to submit for a given round.
   * If the round is the destination of an approved qualification decision,
   * the team must be explicitly marked QUALIFIED in that decision.
   * Upstream decisions are cached for 5s to eliminate redundant queries under rush concurrency.
   */
  static async assertTeamQualifiedForRound(roundId: string, teamId: string): Promise<void> {
    const now = Date.now();
    let upstreamDecision: { records: Array<{ teamId: string; status: TeamQualificationStatus }> } | null = null;

    const cached = this.decisionCache.get(roundId);
    if (cached && (now - cached.cachedAt < this.DECISION_CACHE_TTL_MS)) {
      upstreamDecision = cached.decision;
    } else {
      const decisionRecord = await prisma.roundQualificationDecision.findFirst({
        where: {
          destinationRoundId: roundId,
          status: QualificationDecisionStatus.APPROVED,
        },
        orderBy: { createdAtUtc: 'desc' },
        include: {
          records: {
            select: { teamId: true, status: true },
          },
        },
      });

      upstreamDecision = decisionRecord;
      this.decisionCache.set(roundId, {
        decision: upstreamDecision,
        cachedAt: now,
      });
    }

    if (!upstreamDecision) {
      // Round is not gated by an upstream qualification decision
      return;
    }

    const teamRecord = upstreamDecision.records.find((r) => r.teamId === teamId);
    if (!teamRecord || teamRecord.status !== TeamQualificationStatus.QUALIFIED) {
      throw new AuthorizationError(
        'Team is not qualified to participate in this round based on upstream round results'
      );
    }
  }
}
