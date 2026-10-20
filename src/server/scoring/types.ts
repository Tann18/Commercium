import { CriterionAggregationType, JudgeAggregationType, ResultPublicationStatus, TieBreakerPolicy } from '@prisma/client';

export interface CriterionScoreInput {
  criterionId: string;
  scoreAwarded: number;
  notes?: string;
}

export interface SubmitEvaluationInput {
  submissionVersionId: string;
  criterionScores: CriterionScoreInput[];
  judgeFeedback?: string;
  isDraft?: boolean;
}

export interface TeamScoreCalculation {
  teamId: string;
  teamCode: string;
  teamName: string;
  submissionVersionId: string;
  evaluationsCount: number;
  hasRequiredEvaluations?: boolean;
  judgeScores: Array<{
    judgeId: string;
    judgeName: string;
    score: number;
    weight?: number;
    isTrimmed?: boolean;
  }>;
  criterionAverageScores?: Record<string, number>; // criterionId -> average score awarded across judges
  finalScore: number;
  rank: number;
  isTied?: boolean;
  tieBreakReason?: string;
}

export interface ResultsSnapshot {
  roundId: string;
  roundTitle: string;
  calculatedAtUtc: string;
  rubricName?: string;
  criterionAggregation: CriterionAggregationType;
  judgeAggregation: JudgeAggregationType;
  tieBreakerPolicy: TieBreakerPolicy;
  priorityCriterionId?: string | null;
  requiredJudgeCount: number;
  roundWeight: number;
  roundingDecimals: number;
  rankings: TeamScoreCalculation[];
}

export interface CumulativeRoundScore {
  roundId: string;
  roundNumber: number;
  roundTitle: string;
  roundWeight: number;
  finalScore: number;
}

export interface CumulativeTeamStanding {
  teamId: string;
  teamCode: string;
  teamName: string;
  roundScores: CumulativeRoundScore[];
  cumulativeScore: number;
  rank: number;
  isTied?: boolean;
}

export interface CumulativeResultsSnapshot {
  roomId: string;
  roomName: string;
  calculatedAtUtc: string;
  rounds: Array<{
    roundId: string;
    roundNumber: number;
    title: string;
    weight: number;
  }>;
  rankings: CumulativeTeamStanding[];
}

export interface PublicationResultSummary {
  publicationId: string;
  roundId: string;
  revisionNumber: number;
  status: ResultPublicationStatus;
  verifiedBy?: string;
  verifiedAtUtc?: Date | null;
  publishedBy?: string;
  publishedAtUtc?: Date | null;
  rankingsCount: number;
}
