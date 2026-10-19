import { prisma } from '../db/client';
import { CriterionAggregationType, JudgeAggregationType } from '@prisma/client';
import { ResultsSnapshot, TeamScoreCalculation } from './types';

export class ScoringEngine {
  /**
   * Implements IEEE 754 Banker's Rounding (Round half to nearest even) in TypeScript
   */
  static roundHalfEven(num: number, decimals: number = 2): number {
    if (num === 0) return 0;
    const isNegative = num < 0;
    const absVal = Math.abs(num);
    const factor = Math.pow(10, decimals);
    const n = absVal * factor;
    const floor = Math.floor(n);
    const diff = n - floor;

    let res: number;
    if (Math.abs(diff - 0.5) < 1e-9) {
      res = (floor % 2 === 0 ? floor : floor + 1) / factor;
    } else {
      res = Math.round(n) / factor;
    }
    return isNegative ? -res : res;
  }

  /**
   * Stage 1: Computes a single judge's total score across all criteria
   * Enforces criterion-level bounds and completeness.
   */
  static aggregateCriterionScores(
    scores: Array<{ criterionId: string; scoreAwarded: number }>,
    criteria: Array<{ id: string; maxMarks: number; weight: number }>,
    aggregationType: CriterionAggregationType,
    roundingDecimals: number = 2
  ): number {
    if (scores.length === 0 || criteria.length === 0) return 0;

    const scoreMap = new Map<string, number>();
    for (const s of scores) {
      if (s.criterionId) {
        scoreMap.set(s.criterionId, s.scoreAwarded);
      }
    }

    // Validate criteria completeness and bounds
    for (const crit of criteria) {
      const score = scoreMap.get(crit.id);
      if (score === undefined || score === null || isNaN(score)) {
        throw new Error(`Incomplete evaluation: missing criterion score for ${crit.id}`);
      }
      if (score < 0 || score > crit.maxMarks) {
        throw new Error(`Score ${score} for criterion ${crit.id} is out of bounds [0, ${crit.maxMarks}]`);
      }
    }

    switch (aggregationType) {
      case CriterionAggregationType.SUM: {
        let sum = 0;
        for (const crit of criteria) {
          sum += scoreMap.get(crit.id)!;
        }
        return this.roundHalfEven(sum, roundingDecimals);
      }

      case CriterionAggregationType.AVERAGE: {
        let sum = 0;
        for (const crit of criteria) {
          sum += scoreMap.get(crit.id)!;
        }
        const avg = sum / criteria.length;
        return this.roundHalfEven(avg, roundingDecimals);
      }

      case CriterionAggregationType.WEIGHTED_AVERAGE: {
        let weightedSum = 0;
        let totalWeight = 0;
        for (const crit of criteria) {
          const score = scoreMap.get(crit.id)!;
          weightedSum += score * crit.weight;
          totalWeight += crit.weight;
        }
        if (totalWeight === 0) return 0;
        const weightedAvg = weightedSum / totalWeight;
        return this.roundHalfEven(weightedAvg, roundingDecimals);
      }

      default:
        throw new Error(`Unsupported criterion aggregation type: ${aggregationType}`);
    }
  }

  /**
   * Stage 2: Aggregates multiple judges' scores into a final team score
   * Deduplicates judges and deterministically trims outliers when applicable.
   */
  static aggregateJudgeScores(
    judgeScores: Array<{ judgeId: string; score: number }>,
    aggregationType: JudgeAggregationType,
    roundingDecimals: number = 2
  ): { finalScore: number; trimmedJudgeIds: Set<string> } {
    const trimmedJudgeIds = new Set<string>();
    if (judgeScores.length === 0) {
      return { finalScore: 0, trimmedJudgeIds };
    }

    // Deduplicate judge scores by judgeId (prevent duplicate submissions from inflating/corrupting result)
    const uniqueScoresMap = new Map<string, number>();
    for (const js of judgeScores) {
      if (!uniqueScoresMap.has(js.judgeId)) {
        uniqueScoresMap.set(js.judgeId, js.score);
      }
    }
    const deduplicatedScores = Array.from(uniqueScoresMap.entries()).map(([judgeId, score]) => ({
      judgeId,
      score,
    }));

    if (aggregationType === JudgeAggregationType.AVERAGE || deduplicatedScores.length < 5) {
      const sum = deduplicatedScores.reduce((acc, j) => acc + j.score, 0);
      const avg = sum / deduplicatedScores.length;
      return { finalScore: this.roundHalfEven(avg, roundingDecimals), trimmedJudgeIds };
    }

    if (aggregationType === JudgeAggregationType.TRIMMED_MEAN) {
      const N = deduplicatedScores.length;
      const k = Math.max(1, Math.floor(N * 0.10));

      // Sort ascending, breaking ties deterministically by judgeId UUID
      const sorted = [...deduplicatedScores].sort((a, b) => {
        if (a.score !== b.score) return a.score - b.score;
        return a.judgeId.localeCompare(b.judgeId);
      });

      // Bottom k trimmed
      for (let i = 0; i < k; i++) {
        trimmedJudgeIds.add(sorted[i].judgeId);
      }
      // Top k trimmed
      for (let i = N - k; i < N; i++) {
        trimmedJudgeIds.add(sorted[i].judgeId);
      }

      const remaining = sorted.slice(k, N - k);
      const sum = remaining.reduce((acc, j) => acc + j.score, 0);
      const trimmedMean = sum / remaining.length;

      return { finalScore: this.roundHalfEven(trimmedMean, roundingDecimals), trimmedJudgeIds };
    }

    throw new Error(`Unsupported judge aggregation type: ${aggregationType}`);
  }

  /**
   * Calculates complete rankings and leaderboard snapshot for a round
   * Guarantees deterministic rankings, tie-breaking, and recusal score exclusion.
   */
  static async calculateRoundSnapshot(roundId: string, client?: any): Promise<ResultsSnapshot> {
    const db = client || prisma;
    const round = await db.round.findUniqueOrThrow({
      where: { id: roundId },
      include: {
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

    const activeRule = round.scoringRuleVersions[0];
    if (!activeRule) {
      throw new Error(`No active scoring rule version configured for round ${roundId}`);
    }

    const criteriaFormatted = activeRule.criteria.map((c: any) => ({
      id: c.id,
      maxMarks: Number(c.maxMarks),
      weight: Number(c.weight),
    }));

    // Query active judge assignments for this round to strictly exclude recused judges
    const activeAssignments = await db.judgeTeamAssignment.findMany({
      where: {
        judgeAssignment: {
          roundId,
        },
        status: 'ACTIVE',
      },
      select: {
        teamId: true,
        judgeAssignment: {
          select: { judgeId: true },
        },
      },
    });

    const activeJudgesByTeam = new Map<string, Set<string>>();
    for (const a of activeAssignments) {
      let set = activeJudgesByTeam.get(a.teamId);
      if (!set) {
        set = new Set<string>();
        activeJudgesByTeam.set(a.teamId, set);
      }
      set.add(a.judgeAssignment.judgeId);
    }

    const rankings: TeamScoreCalculation[] = [];

    for (const sub of round.submissions) {
      if (!sub.currentVersion) continue;

      const activeJudges = activeJudgesByTeam.get(sub.team.id) || new Set<string>();

      // Filter evaluations:
      // 1. Must be SUBMITTED or FINALIZED
      // 2. Judge must have active assignment (non-recused)
      // 3. Must match active scoringRuleVersionId
      const evaluations = sub.currentVersion.evaluations.filter(
        (e: any) =>
          (e.status === 'SUBMITTED' || e.status === 'FINALIZED') &&
          activeJudges.has(e.judgeId) &&
          e.scoringRuleVersionId === activeRule.id
      );

      // Compute Stage 1 score for each judge
      const evaluatedJudges: Array<{ judgeId: string; judgeName: string; score: number }> = [];
      const seenJudgeIds = new Set<string>();

      for (const ev of evaluations) {
        // Prevent duplicate evaluations for same judge
        if (seenJudgeIds.has(ev.judgeId)) continue;

        const scoresFormatted = ev.criterionScores.map((s: any) => ({
          criterionId: s.criterionId,
          scoreAwarded: Number(s.scoreAwarded),
        }));

        try {
          const totalScore = this.aggregateCriterionScores(
            scoresFormatted,
            criteriaFormatted,
            activeRule.criterionAggregation,
            activeRule.roundingDecimals
          );

          evaluatedJudges.push({
            judgeId: ev.judgeId,
            judgeName: ev.judge.fullName,
            score: totalScore,
          });
          seenJudgeIds.add(ev.judgeId);
        } catch {
          // Incomplete or out-of-range evaluations cannot be treated as complete
          continue;
        }
      }

      // Compute Stage 2 multi-judge score
      const { finalScore, trimmedJudgeIds } = this.aggregateJudgeScores(
        evaluatedJudges.map((j) => ({ judgeId: j.judgeId, score: j.score })),
        activeRule.judgeAggregation,
        activeRule.roundingDecimals
      );

      rankings.push({
        teamId: sub.team.id,
        teamCode: sub.team.teamCode,
        teamName: sub.team.teamName,
        submissionVersionId: sub.currentVersion.id,
        evaluationsCount: evaluatedJudges.length,
        judgeScores: evaluatedJudges.map((j) => ({
          judgeId: j.judgeId,
          judgeName: j.judgeName,
          score: j.score,
          isTrimmed: trimmedJudgeIds.has(j.judgeId),
        })),
        finalScore,
        rank: 0,
      });
    }

    // Sort rankings: Highest score first, ties broken deterministically by teamCode
    rankings.sort((a, b) => {
      if (b.finalScore !== a.finalScore) return b.finalScore - a.finalScore;
      return a.teamCode.localeCompare(b.teamCode);
    });

    // Assign ranks
    rankings.forEach((r, idx) => {
      r.rank = idx + 1;
    });

    return {
      roundId: round.id,
      roundTitle: round.title,
      calculatedAtUtc: new Date().toISOString(),
      criterionAggregation: activeRule.criterionAggregation,
      judgeAggregation: activeRule.judgeAggregation,
      roundingDecimals: activeRule.roundingDecimals,
      rankings,
    };
  }
}
