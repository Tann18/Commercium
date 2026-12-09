'use server';

import { Role } from '@prisma/client';
import { SessionResolver } from '@/server/dal/session-resolver';
import { getActionSessionToken } from '@/server/auth/action-session';
import { JudgeDAL } from '@/server/dal/judge';
import { loadJudgeWorkspace } from '@/server/dal/judge-workspace';
import { AuthenticationError } from '@/server/dal/types';

async function resolveSessionFromCookies() {
  const token = await getActionSessionToken([Role.JUDGE, Role.ADMIN]);
  if (!token) {
    throw new AuthenticationError('Unauthorized: Authentication required');
  }
  return await SessionResolver.resolveSession(token);
}

/**
 * Server Action: Fetches authorized judge overview (assigned rooms, rounds, blinded teams, evaluations)
 */
export async function getJudgeOverviewAction() {
  try {
    const ctx = await resolveSessionFromCookies();
    const data = await JudgeDAL.getJudgeOverview(ctx);
    return {
      success: true,
      data,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to fetch judge overview',
    };
  }
}

/**
 * Server Action: Fetches assigned teams for a specific round with blind codes and evaluation status
 */
export async function getJudgeAssignedTeamsAction(roundId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const data = await JudgeDAL.getAssignedTeamsForRound(ctx, roundId);
    return {
      success: true,
      data,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to fetch assigned teams',
    };
  }
}

/**
 * Server Action: Generates authorized presigned download URL for a submission version
 */
export async function getJudgeSubmissionDownloadUrlAction(submissionVersionId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const data = await JudgeDAL.getSubmissionDownloadUrl(ctx, submissionVersionId);
    return {
      success: true,
      data,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to get submission download URL',
    };
  }
}

/**
 * Server Action: Generates authorized presigned download URL for a released case document
 */
export async function getJudgeCaseDownloadUrlAction(caseDocumentId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const data = await JudgeDAL.getCaseDownloadUrl(ctx, caseDocumentId);
    return {
      success: true,
      data,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to get case download URL',
    };
  }
}

/**
 * Server Action: Fetches the AI content integrity report (overall % + flagged segments) for an assigned submission version
 */
export async function getJudgeIntegrityReportAction(submissionVersionId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const data = await JudgeDAL.getSubmissionIntegrityReport(ctx, submissionVersionId);
    return {
      success: true,
      data,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to fetch AI integrity report',
    };
  }
}

/**
 * Server Action: Triggers or retries an AI content integrity scan for an assigned submission version
 */
export async function triggerJudgeIntegrityScanAction(submissionVersionId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const data = await JudgeDAL.triggerSubmissionIntegrityScan(ctx, submissionVersionId);
    return {
      success: true,
      data,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to run AI integrity scan',
    };
  }
}

export async function getJudgeScoringWorkspaceAction() {
  try {
    const ctx = await resolveSessionFromCookies();
    const data = await loadJudgeWorkspace(ctx);
    return {
      success: true,
      data,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to load judge scoring workspace',
    };
  }
}
