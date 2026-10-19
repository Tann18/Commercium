'use server';

import { cookies } from 'next/headers';
import { SessionResolver } from '@/server/dal/session-resolver';
import { ParticipantDAL } from '@/server/dal/participant';
import { AuthenticationError } from '@/server/dal/types';

async function resolveSessionFromCookies() {
  const cookieStore = await cookies();
  const token = cookieStore.get('session_token')?.value;
  if (!token) {
    throw new AuthenticationError('Unauthorized: Authentication required');
  }
  return await SessionResolver.resolveSession(token);
}

/**
 * Server Action: Fetches authorized participant overview (room, rounds, cases, submission)
 */
export async function getParticipantOverviewAction() {
  try {
    const ctx = await resolveSessionFromCookies();
    const data = await ParticipantDAL.getParticipantOverview(ctx);
    return {
      success: true,
      data,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to fetch participant overview',
    };
  }
}

/**
 * Server Action: Fetches non-DRAFT rounds with released case documents for the participant's room
 */
export async function getParticipantRoundsAction() {
  try {
    const ctx = await resolveSessionFromCookies();
    const data = await ParticipantDAL.getParticipantRounds(ctx);
    return {
      success: true,
      data,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to fetch participant rounds',
    };
  }
}

/**
 * Server Action: Fetches submission history for the participant's authorized team
 */
export async function getParticipantSubmissionHistoryAction(roundId: string, teamId?: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const data = await ParticipantDAL.getParticipantSubmissionHistory(ctx, roundId, teamId);
    return {
      success: true,
      data,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to fetch submission history',
    };
  }
}
