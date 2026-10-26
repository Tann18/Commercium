'use server';

import { cookies } from 'next/headers';
import { SessionResolver } from '@/server/dal/session-resolver';
import {
  ActivityMonitoringDAL,
  RecordTelemetryInput,
  ReviewIncidentInput,
  ConfigureMonitoringInput,
} from '@/server/dal/activity-monitoring';
import { IncidentReviewStatus } from '@prisma/client';

async function resolveSessionFromCookies() {
  const cookieStore = await cookies();
  const token = cookieStore.get('session_token')?.value;
  if (!token) {
    throw new Error('Unauthorized: Authentication required');
  }
  return await SessionResolver.resolveSession(token);
}

/**
 * Server Action: Records a participant browser activity telemetry event
 */
export async function recordTelemetryAction(input: RecordTelemetryInput) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await ActivityMonitoringDAL.recordTelemetry(ctx, input);
    return {
      success: true,
      data: result,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to record telemetry',
    };
  }
}

/**
 * Server Action: Fetches incident overview and team stats for a round
 */
export async function getRoundIncidentOverviewAction(
  roundId: string,
  filter?: { status?: IncidentReviewStatus; teamId?: string }
) {
  try {
    const ctx = await resolveSessionFromCookies();
    const overview = await ActivityMonitoringDAL.getRoundIncidentOverview(ctx, roundId, filter);
    return {
      success: true,
      data: overview,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to fetch round incident overview',
    };
  }
}

/**
 * Server Action: Fetches full activity timeline for a team in a round
 */
export async function getTeamIncidentDetailsAction(roundId: string, teamId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const details = await ActivityMonitoringDAL.getTeamIncidentDetails(ctx, roundId, teamId);
    return {
      success: true,
      data: details,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to fetch team incident details',
    };
  }
}

/**
 * Server Action: Records coordinator review determination (REVIEWED or DISMISSED)
 */
export async function reviewIncidentAction(input: ReviewIncidentInput) {
  try {
    const ctx = await resolveSessionFromCookies();
    const review = await ActivityMonitoringDAL.reviewIncident(ctx, input);
    return {
      success: true,
      data: review,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to submit incident review',
    };
  }
}

/**
 * Server Action: Configures monitoring settings for a round
 */
export async function configureRoundMonitoringAction(
  roundId: string,
  input: ConfigureMonitoringInput
) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await ActivityMonitoringDAL.configureRoundMonitoring(ctx, roundId, input);
    return {
      success: true,
      data: result,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to configure round monitoring',
    };
  }
}
