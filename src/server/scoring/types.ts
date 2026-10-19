import { CriterionAggregationType, JudgeAggregationType, ResultPublicationStatus } from '@prisma/client';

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
  judgeScores: Array<{
    judgeId: string;
    judgeName: string;
    score: number;
    isTrimmed?: boolean;
  }>;
  finalScore: number;
  rank: number;
}

export interface ResultsSnapshot {
  roundId: string;
  roundTitle: string;
  calculatedAtUtc: string;
  criterionAggregation: CriterionAggregationType;
  judgeAggregation: JudgeAggregationType;
  roundingDecimals: number;
  rankings: TeamScoreCalculation[];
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
