'use server';

import { cookies } from 'next/headers';
import { SessionResolver } from '@/server/dal/session-resolver';
import { QualificationDAL } from '@/server/dal/qualification';
import { ConfigureQualificationPolicyInput, ApproveAdvancementInput } from '@/server/scoring/qualification';

async function resolveSessionFromCookies() {
  const cookieStore = await cookies();
  const token = cookieStore.get('session_token')?.value;
  if (!token) {
    throw new Error('Unauthorized: Authentication required');
  }
  return await SessionResolver.resolveSession(token);
}

/**
 * Server Action: Fetches the configured qualification policy for a round
 */
export async function getRoundQualificationPolicyAction(roundId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const policy = await QualificationDAL.getRoundQualificationPolicy(ctx, roundId);
    return {
      success: true,
      data: policy,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to fetch qualification policy',
    };
  }
}

/**
 * Server Action: Configures or updates the qualification policy for a round
 */
export async function configureRoundQualificationPolicyAction(
  roundId: string,
  input: ConfigureQualificationPolicyInput
) {
  try {
    const ctx = await resolveSessionFromCookies();
    const policy = await QualificationDAL.configureRoundQualificationPolicy(ctx, roundId, input);
    return {
      success: true,
      data: policy,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to configure qualification policy',
    };
  }
}

/**
 * Server Action: Previews qualification standings, cutoff ties, and eligibility for a round
 */
export async function previewRoundQualificationAction(roundId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const preview = await QualificationDAL.previewRoundQualification(ctx, roundId);
    return {
      success: true,
      data: preview,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to preview round qualification',
    };
  }
}

/**
 * Server Action: Approves official advancement and advances qualified teams to destination round
 */
export async function approveRoundAdvancementAction(
  roundId: string,
  input?: ApproveAdvancementInput
) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await QualificationDAL.approveRoundAdvancement(ctx, roundId, input);
    return {
      success: true,
      data: result,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to approve round advancement',
    };
  }
}

/**
 * Server Action: Lists historical qualification decisions for a round
 */
export async function listQualificationDecisionsAction(roundId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const history = await QualificationDAL.listQualificationDecisions(ctx, roundId);
    return {
      success: true,
      data: history,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to list qualification decisions',
    };
  }
}
