import { ScoringEngine } from './engine';
import { CriterionAggregationType, JudgeAggregationType } from '@prisma/client';

export type DiscrepancySeverity = 'NONE' | 'LOW' | 'MEDIUM' | 'HIGH' | 'INSUFFICIENT_EVALUATIONS';

export interface JudgeCriterionScoreInfo {
  criterionId: string;
  criterionName: string;
  scoreAwarded: number;
  maxMarks: number;
  weight: number;
  normalizedPercentage: number;
}

export interface JudgeEvaluationSummary {
  judgeId: string;
  judgeName: string;
  rawScore: number;
  normalizedPercentage: number;
  status: 'SUBMITTED' | 'FINALIZED';
  weight: number;
  criterionScores: JudgeCriterionScoreInfo[];
}

export interface ReviewSnapshotInfo {
  id: string;
  status: 'PENDING' | 'REVIEWED' | 'DISMISSED';
  reason: string;
  reviewedByUserId: string;
  reviewedByUserName?: string;
  reviewedAtUtc: Date;
  isStale: boolean;
}

export interface CriterionDiscrepancyAnalysis {
  criterionId: string;
  criterionName: string;
  maxMarks: number;
  weight: number;
  orderIndex: number;
  eligibleCount: number;
  minScore: number;
  maxScore: number;
  spread: number; // percentage points
  mean: number;
  median: number;
  sampleStdDev: number;
  maxDeviationFromMedian: number;
  maxDeviationFromMean: number;
  severity: DiscrepancySeverity;
  isFlagged: boolean;
  flagReason: string | null;
  judgeScores: Array<{
    judgeId: string;
    judgeName: string;
    scoreAwarded: number;
    normalizedPercentage: number;
    status: 'SUBMITTED' | 'FINALIZED';
  }>;
  review?: ReviewSnapshotInfo | null;
}

export interface TeamDiscrepancyAnalysis {
  teamId: string;
  teamCode: string;
  teamName: string;
  institution?: string | null;
  submissionId: string;
  submissionVersionNumber: number;
  ruleVersionId: string;
  ruleVersionNumber: number;
  rubricName: string;
  eligibleJudgeCount: number;
  requiredJudgeCount: number;
  isProvisional: boolean;
  overall: {
    minPercentage: number;
    maxPercentage: number;
    spread: number; // percentage-point difference (max - min)
    mean: number;
    median: number;
    sampleStdDev: number;
    maxDeviationFromMedian: number;
    maxDeviationFromMean: number;
    severity: DiscrepancySeverity;
    isFlagged: boolean;
    flagReason: string | null;
  };
  judges: JudgeEvaluationSummary[];
  criteria: CriterionDiscrepancyAnalysis[];
  review?: ReviewSnapshotInfo | null;
}

export interface RoundDiscrepancyReport {
  roundId: string;
  roundTitle: string;
  roundNumber: number;
  roomId: string;
  roomName: string;
  rubricVersionId: string;
  rubricVersionNumber: number;
  thresholdPercentage: number;
  totalTeams: number;
  flaggedTeamsCount: number;
  pendingReviewsCount: number;
  analyzedAtUtc: string;
  teams: TeamDiscrepancyAnalysis[];
}

export class DiscrepancyAnalyticsService {
  /**
   * Safe clamp for threshold percentage
   */
  static normalizeThreshold(threshold?: number): number {
    if (typeof threshold !== 'number' || isNaN(threshold)) return 15.0;
    return Math.min(100.0, Math.max(1.0, threshold));
  }

  /**
   * Computes descriptive statistics for a series of numbers (percentages)
   */
  static calculateDescriptiveStats(
    numbers: number[],
    threshold: number
  ): {
    min: number;
    max: number;
    spread: number;
    mean: number;
    median: number;
    sampleStdDev: number;
    maxDeviationFromMedian: number;
    maxDeviationFromMean: number;
    severity: DiscrepancySeverity;
    isFlagged: boolean;
    flagReason: string | null;
  } {
    if (!numbers || numbers.length === 0) {
      return {
        min: 0,
        max: 0,
        spread: 0,
        mean: 0,
        median: 0,
        sampleStdDev: 0,
        maxDeviationFromMedian: 0,
        maxDeviationFromMean: 0,
        severity: 'INSUFFICIENT_EVALUATIONS',
        isFlagged: false,
        flagReason: 'No eligible evaluations available.',
      };
    }

    if (numbers.length === 1) {
      const val = ScoringEngine.roundHalfEven(numbers[0], 2);
      return {
        min: val,
        max: val,
        spread: 0,
        mean: val,
        median: val,
        sampleStdDev: 0,
        maxDeviationFromMedian: 0,
        maxDeviationFromMean: 0,
        severity: 'INSUFFICIENT_EVALUATIONS',
        isFlagged: false,
        flagReason: 'Insufficient eligible evaluations to compute cross-judge discrepancy (requires at least 2 judges).',
      };
    }

    const min = ScoringEngine.roundHalfEven(Math.min(...numbers), 2);
    const max = ScoringEngine.roundHalfEven(Math.max(...numbers), 2);
    const spread = ScoringEngine.roundHalfEven(max - min, 2);

    const sum = numbers.reduce((acc, val) => acc + val, 0);
    const mean = ScoringEngine.roundHalfEven(sum / numbers.length, 2);

    const sorted = [...numbers].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const medianVal = sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    const median = ScoringEngine.roundHalfEven(medianVal, 2);

    const variance = numbers.reduce((acc, val) => acc + Math.pow(val - mean, 2), 0) / (numbers.length - 1);
    const sampleStdDev = ScoringEngine.roundHalfEven(Math.sqrt(Math.max(0, variance)), 2);

    const maxDevMedian = Math.max(...numbers.map((v) => Math.abs(v - median)));
    const maxDeviationFromMedian = ScoringEngine.roundHalfEven(maxDevMedian, 2);

    const maxDevMean = Math.max(...numbers.map((v) => Math.abs(v - mean)));
    const maxDeviationFromMean = ScoringEngine.roundHalfEven(maxDevMean, 2);

    const isFlagged = spread >= threshold;
    let severity: DiscrepancySeverity = 'NONE';
    if (spread >= 2 * threshold) {
      severity = 'HIGH';
    } else if (spread >= threshold) {
      severity = 'MEDIUM';
    } else if (spread >= 0.5 * threshold) {
      severity = 'LOW';
    }

    const flagReason = isFlagged
      ? `Score spread of ${spread.toFixed(2)} percentage points exceeds the threshold of ${threshold.toFixed(
          2
        )} percentage points across ${numbers.length} eligible judges (mean: ${mean.toFixed(2)}%, median: ${median.toFixed(
          2
        )}%, stdDev: ${sampleStdDev.toFixed(2)}).`
      : null;

    return {
      min,
      max,
      spread,
      mean,
      median,
      sampleStdDev,
      maxDeviationFromMedian,
      maxDeviationFromMean,
      severity,
      isFlagged,
      flagReason,
    };
  }

  /**
   * Computes the theoretical maximum possible score for a rubric
   */
  static calculateMaxPossibleScore(
    criteria: Array<{ maxMarks: number; weight: number }>,
    aggregationType: CriterionAggregationType
  ): number {
    if (!criteria || criteria.length === 0) return 0;

    if (aggregationType === 'SUM') {
      return criteria.reduce((sum, c) => sum + Number(c.maxMarks), 0);
    }

    if (aggregationType === 'AVERAGE') {
      const sum = criteria.reduce((acc, c) => acc + Number(c.maxMarks), 0);
      return sum / criteria.length;
    }

    if (aggregationType === 'WEIGHTED_AVERAGE') {
      let weightedSum = 0;
      let totalWeight = 0;
      for (const c of criteria) {
        weightedSum += Number(c.maxMarks) * Number(c.weight);
        totalWeight += Number(c.weight);
      }
      return totalWeight > 0 ? weightedSum / totalWeight : 0;
    }

    return 0;
  }
}
