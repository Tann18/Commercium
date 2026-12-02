'use server';

import { SessionResolver } from '@/server/dal/session-resolver';
import { getActionSessionToken } from '@/server/auth/action-session';
import { DiscrepancyDAL, GetDiscrepancyOptions, ReviewDiscrepancyInput } from '@/server/dal/discrepancy';

async function resolveSessionFromCookies() {
  const token = await getActionSessionToken();
  if (!token) {
    throw new Error('Unauthorized: Authentication required');
  }
  return await SessionResolver.resolveSession(token);
}

/**
 * Server Action: Fetches cross-judge discrepancy analysis for a round
 */
export async function getRoundDiscrepancyAnalysisAction(
  roundId: string,
  options?: GetDiscrepancyOptions
) {
  try {
    const ctx = await resolveSessionFromCookies();
    const report = await DiscrepancyDAL.getRoundDiscrepancyAnalysis(ctx, roundId, options);
    return {
      success: true,
      data: report,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to fetch cross-judge discrepancy analysis',
    };
  }
}

/**
 * Server Action: Reviews or dismisses a score discrepancy flag with reason
 */
export async function reviewDiscrepancyFlagAction(input: ReviewDiscrepancyInput) {
  try {
    const ctx = await resolveSessionFromCookies();
    const review = await DiscrepancyDAL.reviewDiscrepancyFlag(ctx, input);
    return {
      success: true,
      data: review,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to review score discrepancy flag',
    };
  }
}
