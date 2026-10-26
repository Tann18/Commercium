'use server';

import { cookies } from 'next/headers';
import { prisma } from '@/server/db/client';
import { SessionResolver } from '@/server/dal/session-resolver';
import { EvaluationDAL } from '@/server/dal/evaluation';
import { JudgeRecusalDAL } from '@/server/scoring/recusal';
import { PublicationDAL } from '@/server/scoring/publication';
import { ScoringConfigDAL } from '@/server/dal/scoring-config';
import { Decimal } from '@prisma/client/runtime/library';

async function resolveSessionFromCookies() {
  const cookieStore = await cookies();
  const token = cookieStore.get('session_token')?.value;
  if (!token) {
    throw new Error('Unauthorized: Authentication required');
  }
  return await SessionResolver.resolveSession(token);
}

/**
 * Server Action: Fetches authorized blinded evaluation sheet for assigned judge
 */
export async function getEvaluationSheetAction(teamId: string, roundId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const sheet = await EvaluationDAL.getAuthorizedEvaluationSheet(ctx, teamId, roundId);
    return {
      success: true,
      data: {
        ...sheet,
        totalScore: sheet.totalScore ? Number(sheet.totalScore) : null,
        scoringRule: {
          ...sheet.scoringRule,
          criteria: sheet.scoringRule.criteria.map((c) => ({
            ...c,
            maxMarks: Number(c.maxMarks),
            weight: Number(c.weight),
          })),
        },
        criterionScores: sheet.criterionScores.map((cs: any) => ({
          ...cs,
          scoreAwarded: Number(cs.scoreAwarded),
        })),
      },
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to fetch evaluation sheet',
    };
  }
}

/**
 * Server Action: Saves or updates an evaluation draft
 */
export async function saveEvaluationDraftAction(
  teamId: string,
  roundId: string,
  scores?: Array<{ criterionId: string; scoreAwarded: number; notes?: string }>,
  feedback?: string
) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await EvaluationDAL.saveEvaluationDraft(ctx, {
      teamId,
      roundId,
      scores,
      feedback,
    });
    return {
      success: true,
      data: result,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to save evaluation draft',
    };
  }
}

/**
 * Server Action: Submits evaluation scores and feedback
 */
export async function submitScoreSheetAction(
  evaluationId: string,
  scores: Array<{ criterionId: string; scoreAwarded: number; notes?: string }>,
  feedback?: string,
  teamId?: string
) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await EvaluationDAL.submitEvaluation(ctx, {
      evaluationId,
      teamId,
      scores,
      feedback,
    });
    return {
      success: true,
      data: result,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to submit evaluation',
    };
  }
}

/**
 * Server Action: Finalizes evaluation scores and feedback (sets status = FINALIZED)
 */
export async function finalizeEvaluationAction(
  evaluationId: string,
  scores: Array<{ criterionId: string; scoreAwarded: number; notes?: string }>,
  feedback?: string,
  teamId?: string
) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await EvaluationDAL.finalizeEvaluation(ctx, {
      evaluationId,
      teamId,
      scores,
      feedback,
    });
    return {
      success: true,
      data: result,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to finalize evaluation',
    };
  }
}

/**
 * Server Action: Retrieves an evaluation by ID (evaluator confidentiality enforced)
 */
export async function getEvaluationAction(evaluationId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await EvaluationDAL.getEvaluation(ctx, evaluationId);
    return {
      success: true,
      data: result,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to fetch evaluation',
    };
  }
}

/**
 * Server Action: Recuses judge from evaluating a specific team
 */
export async function recuseJudgeAction(judgeAssignmentId: string, teamId: string, reason: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    await JudgeRecusalDAL.recuseJudge(ctx, { judgeAssignmentId, teamId, reason });
    return { success: true };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to process recusal',
    };
  }
}

/**
 * Server Action: Generates draft publication snapshot
 */
export async function createDraftPublicationAction(roundId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await PublicationDAL.createDraftPublication(ctx, roundId);
    return { success: true, data: result };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to create publication draft',
    };
  }
}

/**
 * Server Action: Verifies publication snapshot (Dual Control Stage 1)
 */
export async function verifyPublicationAction(publicationId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await PublicationDAL.verifyPublication(ctx, publicationId);
    return { success: true, data: result };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to verify publication',
    };
  }
}

/**
 * Server Action: Publishes results (Dual Control Stage 2 - enforces publisher != verifier)
 */
export async function publishResultsAction(publicationId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await PublicationDAL.publishResults(ctx, publicationId);
    return { success: true, data: result };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to publish results',
    };
  }
}

/**
 * Server Action: Creates a versioned scoring rule and rubric criteria for a round
 */
export async function createScoringRuleAction(input: any) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await ScoringConfigDAL.createScoringRule(ctx, input);
    return { success: true, data: result };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to create scoring rule',
    };
  }
}

/**
 * Server Action: Configures round-level scoring (requiredJudgeCount and weight)
 */
export async function configureRoundScoringAction(roundId: string, input: any) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await ScoringConfigDAL.configureRoundScoring(ctx, roundId, input);
    return { success: true, data: result };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to configure round scoring',
    };
  }
}

/**
 * Server Action: Retrieves active and past scoring configurations for a round
 */
export async function getScoringConfigurationAction(roundId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await ScoringConfigDAL.getScoringConfiguration(ctx, roundId);
    return { success: true, data: result };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to get scoring configuration',
    };
  }
}

/**
 * Server Action: Retrieves multi-round cumulative standings for a room
 */
export async function getCumulativeStandingsAction(roomId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await ScoringConfigDAL.getCumulativeStandings(ctx, roomId);
    return { success: true, data: result };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to get cumulative standings',
    };
  }
}

/**
 * Server Action: Retrieves publication status and freshness/outdated info for a round
 */
export async function getPublicationStatusAction(roundId: string) {
  try {
    const result = await PublicationDAL.getPublicationStatus(roundId);
    return { success: true, data: result };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to get publication status',
    };
  }
}
