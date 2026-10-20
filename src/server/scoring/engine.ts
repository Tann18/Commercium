import { prisma } from '../db/client';
import { CriterionAggregationType, JudgeAggregationType, TieBreakerPolicy } from '@prisma/client';
import { ResultsSnapshot, TeamScoreCalculation, CumulativeResultsSnapshot, CumulativeTeamStanding } from './types';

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
   * Supports SUM, AVERAGE, WEIGHTED_AVERAGE, and TRIMMED_MEAN.
   * Deduplicates judges and deterministically trims outliers when applicable.
   */
  static aggregateJudgeScores(
    judgeScores: Array<{ judgeId: string; score: number; weight?: number }>,
    aggregationType: JudgeAggregationType,
    roundingDecimals: number = 2
  ): { finalScore: number; trimmedJudgeIds: Set<string> } {
    const trimmedJudgeIds = new Set<string>();
    if (judgeScores.length === 0) {
      return { finalScore: 0, trimmedJudgeIds };
    }

    // Deduplicate judge scores by judgeId (prevent duplicate submissions from inflating/corrupting result)
    const uniqueScoresMap = new Map<string, { score: number; weight: number }>();
    for (const js of judgeScores) {
      if (!uniqueScoresMap.has(js.judgeId)) {
        uniqueScoresMap.set(js.judgeId, {
          score: js.score,
          weight: js.weight !== undefined && js.weight > 0 ? js.weight : 1.0,
        });
      }
    }
    const deduplicatedScores = Array.from(uniqueScoresMap.entries()).map(([judgeId, data]) => ({
      judgeId,
      score: data.score,
      weight: data.weight,
    }));

    if (aggregationType === JudgeAggregationType.SUM) {
      const sum = deduplicatedScores.reduce((acc, j) => acc + j.score, 0);
      return { finalScore: this.roundHalfEven(sum, roundingDecimals), trimmedJudgeIds };
    }

    if (aggregationType === JudgeAggregationType.WEIGHTED_AVERAGE) {
      let weightedSum = 0;
      let totalWeight = 0;
      for (const j of deduplicatedScores) {
        weightedSum += j.score * j.weight;
        totalWeight += j.weight;
      }
      if (totalWeight === 0) return { finalScore: 0, trimmedJudgeIds };
      const weightedAvg = weightedSum / totalWeight;
      return { finalScore: this.roundHalfEven(weightedAvg, roundingDecimals), trimmedJudgeIds };
    }

    if (aggregationType === JudgeAggregationType.AVERAGE || (aggregationType === JudgeAggregationType.TRIMMED_MEAN && deduplicatedScores.length < 5)) {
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
   * Applies the configured event/round tie-breaking policy to team rankings.
   * Policies:
   * - STANDARD_COMPETITION: Equal scores receive identical rank with skip (1, 2, 2, 4)
   * - DENSE: Equal scores receive identical rank without skip (1, 2, 2, 3)
   * - CRITERION_PRIORITY: Broken by highest score on designated priority criterion
   * - ALPHABETICAL_STRICT: Broken deterministically by teamCode (1, 2, 3, 4)
   */
  static applyTieBreakerAndRanks(
    rankings: TeamScoreCalculation[],
    policy: TieBreakerPolicy = TieBreakerPolicy.ALPHABETICAL_STRICT,
    priorityCriterionId?: string | null
  ): TeamScoreCalculation[] {
    if (rankings.length === 0) return [];

    if (policy === TieBreakerPolicy.ALPHABETICAL_STRICT) {
      rankings.sort((a, b) => {
        if (b.finalScore !== a.finalScore) return b.finalScore - a.finalScore;
        return a.teamCode.localeCompare(b.teamCode);
      });
      rankings.forEach((r, idx) => {
        r.rank = idx + 1;
        r.isTied = false;
      });
      return rankings;
    }

    if (policy === TieBreakerPolicy.CRITERION_PRIORITY && priorityCriterionId) {
      rankings.sort((a, b) => {
        if (b.finalScore !== a.finalScore) return b.finalScore - a.finalScore;
        const scoreA = a.criterionAverageScores?.[priorityCriterionId] ?? 0;
        const scoreB = b.criterionAverageScores?.[priorityCriterionId] ?? 0;
        if (scoreB !== scoreA) return scoreB - scoreA;
        return a.teamCode.localeCompare(b.teamCode);
      });

      for (let i = 0; i < rankings.length; i++) {
        if (i > 0) {
          const prev = rankings[i - 1];
          const curr = rankings[i];
          const prevCrit = prev.criterionAverageScores?.[priorityCriterionId] ?? 0;
          const currCrit = curr.criterionAverageScores?.[priorityCriterionId] ?? 0;

          if (curr.finalScore === prev.finalScore && currCrit === prevCrit) {
            curr.rank = prev.rank;
            curr.isTied = true;
            prev.isTied = true;
            curr.tieBreakReason = 'Tied on final score and priority criterion';
            prev.tieBreakReason = 'Tied on final score and priority criterion';
          } else {
            curr.rank = i + 1;
            if (curr.finalScore === prev.finalScore && currCrit !== prevCrit) {
              prev.tieBreakReason = 'Resolved by priority criterion score';
              curr.tieBreakReason = 'Resolved by priority criterion score';
            }
          }
        } else {
          rankings[0].rank = 1;
        }
      }
      return rankings;
    }

    if (policy === TieBreakerPolicy.DENSE) {
      rankings.sort((a, b) => {
        if (b.finalScore !== a.finalScore) return b.finalScore - a.finalScore;
        return a.teamCode.localeCompare(b.teamCode);
      });

      let denseRank = 1;
      for (let i = 0; i < rankings.length; i++) {
        if (i > 0) {
          if (rankings[i].finalScore === rankings[i - 1].finalScore) {
            rankings[i].rank = rankings[i - 1].rank;
            rankings[i].isTied = true;
            rankings[i - 1].isTied = true;
          } else {
            denseRank++;
            rankings[i].rank = denseRank;
          }
        } else {
          rankings[0].rank = 1;
        }
      }
      return rankings;
    }

    // Default: STANDARD_COMPETITION ("1224" ranking)
    rankings.sort((a, b) => {
      if (b.finalScore !== a.finalScore) return b.finalScore - a.finalScore;
      return a.teamCode.localeCompare(b.teamCode);
    });

    for (let i = 0; i < rankings.length; i++) {
      if (i > 0 && rankings[i].finalScore === rankings[i - 1].finalScore) {
        rankings[i].rank = rankings[i - 1].rank;
        rankings[i].isTied = true;
        rankings[i - 1].isTied = true;
      } else {
        rankings[i].rank = i + 1;
      }
    }
    return rankings;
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

    // Query active judge assignments for this round to strictly exclude recused judges and resolve judge weights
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

    // Quorum: enforce maximum of activeRule and round requiredJudgeCount to guarantee no divergence can lower requirements
    const requiredJudgeCount = Math.max(
      Number(activeRule.requiredJudgeCount ?? 1),
      Number(round.requiredJudgeCount ?? 1)
    );
    const rankings: TeamScoreCalculation[] = [];

    for (const sub of round.submissions) {
      if (!sub.currentVersion) continue;

      const activeJudges = activeJudgesByTeam.get(sub.team.id) || new Set<string>();
      const teamWeights = judgeWeightsByTeam.get(sub.team.id) || new Map<string, number>();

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

      // Compute Stage 1 score for each judge and accumulate criterion averages
      const evaluatedJudges: Array<{ judgeId: string; judgeName: string; score: number; weight: number }> = [];
      const seenJudgeIds = new Set<string>();
      const criterionSumMap: Record<string, number> = {};
      const criterionCountMap: Record<string, number> = {};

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

          for (const s of scoresFormatted) {
            criterionSumMap[s.criterionId] = (criterionSumMap[s.criterionId] || 0) + s.scoreAwarded;
            criterionCountMap[s.criterionId] = (criterionCountMap[s.criterionId] || 0) + 1;
          }

          const jWeight = teamWeights.get(ev.judgeId) ?? 1.0;
          evaluatedJudges.push({
            judgeId: ev.judgeId,
            judgeName: ev.judge.fullName,
            score: totalScore,
            weight: jWeight,
          });
          seenJudgeIds.add(ev.judgeId);
        } catch {
          // Incomplete or out-of-range evaluations cannot be treated as complete
          continue;
        }
      }

      // Compute criterion average scores across evaluating judges
      const criterionAverageScores: Record<string, number> = {};
      for (const crit of activeRule.criteria) {
        const sum = criterionSumMap[crit.id] || 0;
        const count = criterionCountMap[crit.id] || 0;
        criterionAverageScores[crit.id] = count > 0
          ? this.roundHalfEven(sum / count, activeRule.roundingDecimals)
          : 0;
      }

      // Compute Stage 2 multi-judge score
      const { finalScore, trimmedJudgeIds } = this.aggregateJudgeScores(
        evaluatedJudges.map((j) => ({ judgeId: j.judgeId, score: j.score, weight: j.weight })),
        activeRule.judgeAggregation,
        activeRule.roundingDecimals
      );

      const hasRequiredEvaluations = evaluatedJudges.length >= requiredJudgeCount;

      rankings.push({
        teamId: sub.team.id,
        teamCode: sub.team.teamCode,
        teamName: sub.team.teamName,
        submissionVersionId: sub.currentVersion.id,
        evaluationsCount: evaluatedJudges.length,
        hasRequiredEvaluations,
        judgeScores: evaluatedJudges.map((j) => ({
          judgeId: j.judgeId,
          judgeName: j.judgeName,
          score: j.score,
          weight: j.weight,
          isTrimmed: trimmedJudgeIds.has(j.judgeId),
        })),
        criterionAverageScores,
        finalScore,
        rank: 0,
      });
    }

    // Apply the configured tie-breaking policy and assign ranks
    this.applyTieBreakerAndRanks(
      rankings,
      activeRule.tieBreakerPolicy,
      activeRule.priorityCriterionId
    );

    return {
      roundId: round.id,
      roundTitle: round.title,
      calculatedAtUtc: new Date().toISOString(),
      rubricName: activeRule.rubricName,
      criterionAggregation: activeRule.criterionAggregation,
      judgeAggregation: activeRule.judgeAggregation,
      tieBreakerPolicy: activeRule.tieBreakerPolicy,
      priorityCriterionId: activeRule.priorityCriterionId,
      requiredJudgeCount,
      roundWeight: Number(round.weight ?? 1.0),
      roundingDecimals: activeRule.roundingDecimals,
      rankings,
    };
  }

  /**
   * Computes cumulative multi-round standings for an entire room/event
   * Aggregates team scores across rounds weighted by Round.weight.
   */
  static async calculateCumulativeRoomSnapshot(roomId: string, client?: any): Promise<CumulativeResultsSnapshot> {
    const db = client || prisma;
    const room = await db.eventRoom.findUniqueOrThrow({
      where: { id: roomId },
      include: {
        rounds: {
          orderBy: { roundNumber: 'asc' },
        },
      },
    });

    const roundSnapshots = await Promise.all(
      room.rounds.map(async (r: any) => {
        try {
          const snap = await this.calculateRoundSnapshot(r.id, db);
          return { round: r, snapshot: snap };
        } catch {
          return null;
        }
      })
    );

    const validRoundSnaps = roundSnapshots.filter(
      (rs): rs is { round: any; snapshot: ResultsSnapshot } => rs !== null
    );

    // Map: teamId -> array of round scores
    const teamRoundScores = new Map<
      string,
      {
        teamCode: string;
        teamName: string;
        scores: Array<{ roundId: string; roundNumber: number; roundTitle: string; roundWeight: number; finalScore: number }>;
      }
    >();

    for (const rs of validRoundSnaps) {
      const weight = rs.snapshot.roundWeight;
      for (const rank of rs.snapshot.rankings) {
        let entry = teamRoundScores.get(rank.teamId);
        if (!entry) {
          entry = { teamCode: rank.teamCode, teamName: rank.teamName, scores: [] };
          teamRoundScores.set(rank.teamId, entry);
        }
        entry.scores.push({
          roundId: rs.round.id,
          roundNumber: rs.round.roundNumber,
          roundTitle: rs.round.title,
          roundWeight: weight,
          finalScore: rank.finalScore,
        });
      }
    }

    const teamStandings: CumulativeTeamStanding[] = [];
    for (const [teamId, data] of teamRoundScores.entries()) {
      let weightedSum = 0;
      let totalWeight = 0;
      for (const s of data.scores) {
        weightedSum += s.finalScore * s.roundWeight;
        totalWeight += s.roundWeight;
      }
      const cumulativeScore = totalWeight > 0 ? this.roundHalfEven(weightedSum / totalWeight, 2) : 0;

      teamStandings.push({
        teamId,
        teamCode: data.teamCode,
        teamName: data.teamName,
        roundScores: data.scores,
        cumulativeScore,
        rank: 0,
      });
    }

    // Sort cumulative: descending score, then teamCode
    teamStandings.sort((a, b) => {
      if (b.cumulativeScore !== a.cumulativeScore) return b.cumulativeScore - a.cumulativeScore;
      return a.teamCode.localeCompare(b.teamCode);
    });

    // Assign standard competition ranks
    for (let i = 0; i < teamStandings.length; i++) {
      if (i > 0 && teamStandings[i].cumulativeScore === teamStandings[i - 1].cumulativeScore) {
        teamStandings[i].rank = teamStandings[i - 1].rank;
        teamStandings[i].isTied = true;
        teamStandings[i - 1].isTied = true;
      } else {
        teamStandings[i].rank = i + 1;
      }
    }

    return {
      roomId: room.id,
      roomName: room.name,
      calculatedAtUtc: new Date().toISOString(),
      rounds: validRoundSnaps.map((rs) => ({
        roundId: rs.round.id,
        roundNumber: rs.round.roundNumber,
        title: rs.round.title,
        weight: rs.snapshot.roundWeight,
      })),
      rankings: teamStandings,
    };
  }
}
