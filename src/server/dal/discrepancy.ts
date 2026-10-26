import { prisma } from '../db/client';
import {
  SessionContext,
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  ValidationError,
} from './types';
import { AuthDAL } from './auth';
import { ScoringEngine } from '../scoring/engine';
import {
  DiscrepancyAnalyticsService,
  RoundDiscrepancyReport,
  TeamDiscrepancyAnalysis,
  JudgeEvaluationSummary,
  CriterionDiscrepancyAnalysis,
  ReviewSnapshotInfo,
} from '../scoring/discrepancy';
import { Role, DiscrepancyReviewStatus } from '@prisma/client';

export interface GetDiscrepancyOptions {
  thresholdPercentage?: number;
  severityFilter?: string;
  statusFilter?: string;
  teamId?: string;
}

export interface ReviewDiscrepancyInput {
  roundId: string;
  teamId: string;
  criterionId?: string | null;
  status: 'REVIEWED' | 'DISMISSED' | 'PENDING';
  reason: string;
}

export class DiscrepancyDAL {
  private static validateSession(ctx: SessionContext): void {
    if (!ctx || !ctx.user) {
      throw new AuthenticationError('Authentication required');
    }
  }

  /**
   * Retrieves full cross-judge discrepancy analysis for a round.
   * Authorized for ADMIN, or COORDINATOR assigned to the round's room.
   */
  static async getRoundDiscrepancyAnalysis(
    ctx: SessionContext,
    roundId: string,
    options?: GetDiscrepancyOptions
  ): Promise<RoundDiscrepancyReport> {
    this.validateSession(ctx);

    const threshold = DiscrepancyAnalyticsService.normalizeThreshold(options?.thresholdPercentage);

    const round = await prisma.round.findUnique({
      where: { id: roundId },
      include: {
        room: true,
        scoringRuleVersions: {
          where: { isActive: true },
          include: {
            criteria: { orderBy: { orderIndex: 'asc' } },
          },
        },
        submissions: {
          include: {
            team: true,
            currentVersion: {
              include: {
                evaluations: {
                  include: {
                    judge: true,
                    criterionScores: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!round) {
      throw new NotFoundError('Round not found');
    }

    // Authorization: Admin or room Coordinator
    if (ctx.user.role !== Role.ADMIN) {
      if (ctx.user.role === Role.COORDINATOR) {
        await AuthDAL.requireCoordinatorRoom(ctx, round.room.id);
      } else {
        throw new AuthorizationError('You do not have permission to view cross-judge discrepancy analytics');
      }
    }

    const activeRule = round.scoringRuleVersions[0];
    if (!activeRule) {
      throw new ValidationError(`No active scoring rule version configured for round ${roundId}`);
    }

    const criteriaFormatted = activeRule.criteria.map((c) => ({
      id: c.id,
      name: c.name,
      maxMarks: Number(c.maxMarks),
      weight: Number(c.weight),
      orderIndex: c.orderIndex,
    }));

    const maxPossibleTotal = DiscrepancyAnalyticsService.calculateMaxPossibleScore(
      criteriaFormatted,
      activeRule.criterionAggregation
    );

    // Query active judge assignments for this round to strictly exclude recused judges
    const activeAssignments = await prisma.judgeTeamAssignment.findMany({
      where: {
        judgeAssignment: { roundId },
        status: 'ACTIVE',
      },
      select: {
        teamId: true,
        judgeAssignment: {
          select: { judgeId: true, weight: true },
        },
      },
    });

    const activeJudgesByTeam = new Map<string, Set<string>>();
    const judgeWeightsByTeam = new Map<string, Map<string, number>>();
    for (const a of activeAssignments) {
      let judgeSet = activeJudgesByTeam.get(a.teamId);
      if (!judgeSet) {
        judgeSet = new Set<string>();
        activeJudgesByTeam.set(a.teamId, judgeSet);
      }
      judgeSet.add(a.judgeAssignment.judgeId);

      let weightMap = judgeWeightsByTeam.get(a.teamId);
      if (!weightMap) {
        weightMap = new Map<string, number>();
        judgeWeightsByTeam.set(a.teamId, weightMap);
      }
      weightMap.set(a.judgeAssignment.judgeId, Number(a.judgeAssignment.weight ?? 1.0));
    }

    // Query persisted discrepancy reviews for this round
    const reviews = await prisma.scoreDiscrepancyReview.findMany({
      where: { roundId },
      include: {
        reviewedBy: {
          select: { fullName: true },
        },
      },
    });

    const reviewsByTeamAndCrit = new Map<string, typeof reviews[0]>();
    for (const rev of reviews) {
      const key = `${rev.teamId}::${rev.criterionId || 'OVERALL'}`;
      reviewsByTeamAndCrit.set(key, rev);
    }

    const requiredJudgeCount = Math.max(
      Number(activeRule.requiredJudgeCount ?? 1),
      Number(round.requiredJudgeCount ?? 1)
    );

    const teamAnalyses: TeamDiscrepancyAnalysis[] = [];

    for (const sub of round.submissions) {
      if (!sub.currentVersion) continue;

      if (options?.teamId && sub.team.id !== options.teamId) {
        continue;
      }

      const activeJudges = activeJudgesByTeam.get(sub.team.id) || new Set<string>();
      const teamWeights = judgeWeightsByTeam.get(sub.team.id) || new Map<string, number>();

      // Filter eligible evaluations:
      // 1. Must be SUBMITTED or FINALIZED
      // 2. Judge must have active assignment (non-recused)
      // 3. Must match active scoringRuleVersionId
      const eligibleEvaluations = sub.currentVersion.evaluations.filter(
        (e) =>
          (e.status === 'SUBMITTED' || e.status === 'FINALIZED') &&
          activeJudges.has(e.judgeId) &&
          e.scoringRuleVersionId === activeRule.id
      );

      // Check if any evaluation is provisional (SUBMITTED but not yet FINALIZED)
      const isProvisional = eligibleEvaluations.some((e) => e.status === 'SUBMITTED');

      // Check for reopened evaluations on this team submission (causes staleness)
      const anyReopened = sub.currentVersion.evaluations.some((e) => e.status === 'REOPENED');

      // Build judge summaries and deduplicate
      const judgeSummaries: JudgeEvaluationSummary[] = [];
      const seenJudgeIds = new Set<string>();

      for (const ev of eligibleEvaluations) {
        if (seenJudgeIds.has(ev.judgeId)) continue;

        const scoresFormatted = ev.criterionScores.map((s) => ({
          criterionId: s.criterionId,
          scoreAwarded: Number(s.scoreAwarded),
        }));

        try {
          const rawScore = ScoringEngine.aggregateCriterionScores(
            scoresFormatted,
            criteriaFormatted.map((c) => ({ id: c.id, maxMarks: c.maxMarks, weight: c.weight })),
            activeRule.criterionAggregation,
            activeRule.roundingDecimals
          );

          const normalizedPercentage =
            maxPossibleTotal > 0
              ? ScoringEngine.roundHalfEven((rawScore / maxPossibleTotal) * 100, 2)
              : 0;

          const criterionScores = criteriaFormatted.map((c) => {
            const matchScore = ev.criterionScores.find((s) => s.criterionId === c.id);
            const scoreAwarded = matchScore ? Number(matchScore.scoreAwarded) : 0;
            const critPercentage =
              c.maxMarks > 0
                ? ScoringEngine.roundHalfEven((scoreAwarded / c.maxMarks) * 100, 2)
                : 0;

            return {
              criterionId: c.id,
              criterionName: c.name,
              scoreAwarded,
              maxMarks: c.maxMarks,
              weight: c.weight,
              normalizedPercentage: critPercentage,
            };
          });

          const jWeight = teamWeights.get(ev.judgeId) ?? 1.0;

          judgeSummaries.push({
            judgeId: ev.judgeId,
            judgeName: ev.judge.fullName,
            rawScore,
            normalizedPercentage,
            status: ev.status as 'SUBMITTED' | 'FINALIZED',
            weight: jWeight,
            criterionScores,
          });

          seenJudgeIds.add(ev.judgeId);
        } catch {
          // Out of range or incomplete evaluations are excluded
        }
      }

      // Compute Overall Statistics
      const overallPercentages = judgeSummaries.map((j) => j.normalizedPercentage);
      const overallStats = DiscrepancyAnalyticsService.calculateDescriptiveStats(
        overallPercentages,
        threshold
      );

      // Helper to evaluate review staleness
      const evaluateReview = (rev?: typeof reviews[0]): ReviewSnapshotInfo | null => {
        if (!rev) return null;
        let isStale = false;
        if (rev.ruleVersionId !== activeRule.id) {
          isStale = true;
        } else if (anyReopened) {
          isStale = true;
        } else {
          // Check if any evaluation has updatedAt newer than review
          const hasNewerEvaluation = sub.currentVersion!.evaluations.some(
            (e) => new Date(e.updatedAtUtc).getTime() > new Date(rev.reviewedAtUtc).getTime()
          );
          if (hasNewerEvaluation) {
            isStale = true;
          }
        }

        return {
          id: rev.id,
          status: rev.status,
          reason: rev.reason,
          reviewedByUserId: rev.reviewedByUserId,
          reviewedByUserName: rev.reviewedBy.fullName,
          reviewedAtUtc: rev.reviewedAtUtc,
          isStale,
        };
      };

      const overallReview = evaluateReview(reviewsByTeamAndCrit.get(`${sub.team.id}::OVERALL`));

      // Compute Criterion-Level Statistics
      const criteriaAnalyses: CriterionDiscrepancyAnalysis[] = criteriaFormatted.map((c) => {
        const critJudgeScores: Array<{
          judgeId: string;
          judgeName: string;
          scoreAwarded: number;
          normalizedPercentage: number;
          status: 'SUBMITTED' | 'FINALIZED';
        }> = [];

        for (const j of judgeSummaries) {
          const matchCrit = j.criterionScores.find((cs) => cs.criterionId === c.id);
          if (matchCrit) {
            critJudgeScores.push({
              judgeId: j.judgeId,
              judgeName: j.judgeName,
              scoreAwarded: matchCrit.scoreAwarded,
              normalizedPercentage: matchCrit.normalizedPercentage,
              status: j.status,
            });
          }
        }

        const critPercentages = critJudgeScores.map((js) => js.normalizedPercentage);
        const stats = DiscrepancyAnalyticsService.calculateDescriptiveStats(critPercentages, threshold);

        const critReview = evaluateReview(reviewsByTeamAndCrit.get(`${sub.team.id}::${c.id}`));

        return {
          criterionId: c.id,
          criterionName: c.name,
          maxMarks: c.maxMarks,
          weight: c.weight,
          orderIndex: c.orderIndex,
          eligibleCount: critJudgeScores.length,
          minScore: stats.min,
          maxScore: stats.max,
          spread: stats.spread,
          mean: stats.mean,
          median: stats.median,
          sampleStdDev: stats.sampleStdDev,
          maxDeviationFromMedian: stats.maxDeviationFromMedian,
          maxDeviationFromMean: stats.maxDeviationFromMean,
          severity: stats.severity,
          isFlagged: stats.isFlagged,
          flagReason: stats.flagReason,
          judgeScores: critJudgeScores,
          review: critReview,
        };
      });

      // Filter by severity if specified
      if (options?.severityFilter && options.severityFilter !== 'ALL') {
        if (overallStats.severity !== options.severityFilter) {
          continue;
        }
      }

      // Filter by status if specified
      if (options?.statusFilter && options.statusFilter !== 'ALL') {
        const reviewStatus = overallReview ? overallReview.status : 'PENDING';
        if (reviewStatus !== options.statusFilter) {
          continue;
        }
      }

      teamAnalyses.push({
        teamId: sub.team.id,
        teamCode: sub.team.teamCode,
        teamName: sub.team.teamName,
        institution: sub.team.institution,
        submissionId: sub.id,
        submissionVersionNumber: sub.currentVersion.versionNumber,
        ruleVersionId: activeRule.id,
        ruleVersionNumber: activeRule.versionNumber,
        rubricName: activeRule.rubricName,
        eligibleJudgeCount: judgeSummaries.length,
        requiredJudgeCount,
        isProvisional,
        overall: {
          minPercentage: overallStats.min,
          maxPercentage: overallStats.max,
          spread: overallStats.spread,
          mean: overallStats.mean,
          median: overallStats.median,
          sampleStdDev: overallStats.sampleStdDev,
          maxDeviationFromMedian: overallStats.maxDeviationFromMedian,
          maxDeviationFromMean: overallStats.maxDeviationFromMean,
          severity: overallStats.severity,
          isFlagged: overallStats.isFlagged,
          flagReason: overallStats.flagReason,
        },
        judges: judgeSummaries,
        criteria: criteriaAnalyses,
        review: overallReview,
      });
    }

    // Sort teams by overall spread descending
    teamAnalyses.sort((a, b) => b.overall.spread - a.overall.spread);

    const flaggedTeamsCount = teamAnalyses.filter((t) => t.overall.isFlagged).length;
    const pendingReviewsCount = teamAnalyses.filter(
      (t) => t.overall.isFlagged && (!t.review || t.review.status === 'PENDING' || t.review.isStale)
    ).length;

    return {
      roundId: round.id,
      roundTitle: round.title,
      roundNumber: round.roundNumber,
      roomId: round.room.id,
      roomName: round.room.name,
      rubricVersionId: activeRule.id,
      rubricVersionNumber: activeRule.versionNumber,
      thresholdPercentage: threshold,
      totalTeams: teamAnalyses.length,
      flaggedTeamsCount,
      pendingReviewsCount,
      analyzedAtUtc: new Date().toISOString(),
      teams: teamAnalyses,
    };
  }

  /**
   * Reviews or dismisses a score discrepancy flag with an administrative reason.
   * Authorized strictly for ADMIN.
   */
  static async reviewDiscrepancyFlag(
    ctx: SessionContext,
    input: ReviewDiscrepancyInput
  ): Promise<ReviewSnapshotInfo> {
    this.validateSession(ctx);

    if (ctx.user.role !== Role.ADMIN) {
      throw new AuthorizationError('Only Administrators may review or dismiss score discrepancy flags');
    }

    const cleanReason = (input.reason || '').trim();
    if (cleanReason.length < 3 || cleanReason.length > 2000) {
      throw new ValidationError('Review reason must be between 3 and 2000 characters');
    }

    const round = await prisma.round.findUnique({
      where: { id: input.roundId },
      include: {
        scoringRuleVersions: {
          where: { isActive: true },
        },
        room: true,
      },
    });

    if (!round) {
      throw new NotFoundError('Round not found');
    }

    const activeRule = round.scoringRuleVersions[0];
    if (!activeRule) {
      throw new ValidationError('No active scoring rule version configured for round');
    }

    const team = await prisma.team.findUnique({
      where: { id: input.teamId },
    });

    if (!team) {
      throw new NotFoundError('Team not found');
    }

    if (team.roomId !== round.roomId) {
      throw new ValidationError('Team does not belong to the round room');
    }

    if (input.criterionId) {
      const criterion = await prisma.evaluationCriterion.findUnique({
        where: { id: input.criterionId },
      });
      if (!criterion) {
        throw new NotFoundError('Evaluation criterion not found');
      }
    }

    // Build evaluation snapshot to track future staleness
    const submissions = await prisma.teamSubmission.findMany({
      where: { roundId: input.roundId, teamId: input.teamId },
      include: {
        currentVersion: {
          include: {
            evaluations: true,
          },
        },
      },
    });

    const snapshotMap: Record<string, { revision: number; status: string; updatedAt: string }> = {};
    for (const s of submissions) {
      if (s.currentVersion) {
        for (const ev of s.currentVersion.evaluations) {
          snapshotMap[ev.id] = {
            revision: ev.currentRevision,
            status: ev.status,
            updatedAt: ev.updatedAtUtc.toISOString(),
          };
        }
      }
    }

    const clientIp = ctx.session?.ipAddress || '127.0.0.1';

    return await prisma.$transaction(async (tx) => {
      // Find existing review
      const existing = await tx.scoreDiscrepancyReview.findFirst({
        where: {
          roundId: input.roundId,
          teamId: input.teamId,
          criterionId: input.criterionId ?? null,
        },
      });

      let review;
      const statusEnum = input.status as DiscrepancyReviewStatus;

      if (existing) {
        review = await tx.scoreDiscrepancyReview.update({
          where: { id: existing.id },
          data: {
            status: statusEnum,
            reason: cleanReason,
            reviewedByUserId: ctx.user.id,
            reviewedAtUtc: new Date(),
            ruleVersionId: activeRule.id,
            evaluationRevisionSnapshot: JSON.stringify(snapshotMap),
          },
          include: {
            reviewedBy: { select: { fullName: true } },
          },
        });
      } else {
        review = await tx.scoreDiscrepancyReview.create({
          data: {
            roundId: input.roundId,
            teamId: input.teamId,
            criterionId: input.criterionId ?? null,
            status: statusEnum,
            reason: cleanReason,
            reviewedByUserId: ctx.user.id,
            ruleVersionId: activeRule.id,
            evaluationRevisionSnapshot: JSON.stringify(snapshotMap),
          },
          include: {
            reviewedBy: { select: { fullName: true } },
          },
        });
      }

      // Append cryptographic audit log
      await tx.$executeRaw`
        SELECT append_audit_log_entry(
          ${ctx.user.id}::TEXT,
          ${ctx.user.username}::TEXT,
          ${ctx.user.role}::"Role",
          'REVIEW_SCORE_DISCREPANCY'::TEXT,
          'ScoreDiscrepancyReview'::TEXT,
          ${review.id}::TEXT,
          NULL::JSONB,
          ${JSON.stringify({
            roundId: input.roundId,
            teamId: input.teamId,
            criterionId: input.criterionId || null,
            status: input.status,
            reason: cleanReason,
            roomId: round.roomId,
            isCriterionLevel: !!input.criterionId,
          })}::JSONB,
          'Administrative review of score discrepancy flag'::TEXT,
          ${clientIp}::TEXT
        );
      `;

      return {
        id: review.id,
        status: review.status,
        reason: review.reason,
        reviewedByUserId: review.reviewedByUserId,
        reviewedByUserName: review.reviewedBy.fullName,
        reviewedAtUtc: review.reviewedAtUtc,
        isStale: false,
      };
    });
  }
}
