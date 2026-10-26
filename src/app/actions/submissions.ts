'use server';

import { cookies } from 'next/headers';
import { SessionResolver } from '@/server/dal/session-resolver';
import { UploadReservationDAL, ReserveUploadInput } from '@/server/upload/reservation';
import {
  SubmissionDAL,
  ListRoundSubmissionsQuery,
  ListRoundSubmissionsResult,
} from '@/server/dal/submission';
import { UploadStateMachine } from '@/server/upload/state-machine';
import { S3StorageDriver } from '@/server/storage/s3-driver';
import { FinalizeUploadResult } from '@/server/upload/types';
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
 * Server Action: Reserves a new upload attempt and returns a presigned quarantine URL
 */
export async function reserveUploadAction(input: ReserveUploadInput) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await UploadReservationDAL.reserveAttempt(ctx, input);
    return {
      success: true,
      data: {
        ...result,
        maxBytes: result.maxBytes.toString(),
      },
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to reserve upload attempt',
    };
  }
}

/**
 * Server Action: Triggers decoupled 3-phase lease finalization for an uploaded payload.
 * Enforces attempt ownership on the server side before invoking the state machine.
 */
export async function finalizeUploadAction(input: {
  attemptId: string;
  fileName: string;
  mimeType: string;
  isRecovery?: boolean;
  expectedChecksumSha256?: string;
}): Promise<{ success: boolean; data?: FinalizeUploadResult; error?: string }> {
  try {
    const ctx = await resolveSessionFromCookies();

    // SEC-01B: Server-side authorization check BEFORE state machine or storage
    await SubmissionDAL.requireAttemptAccess(ctx, input.attemptId);

    const quarantineBucket = process.env.S3_QUARANTINE_BUCKET || 'commercium-quarantine';
    const acceptedBucket = process.env.S3_ACCEPTED_BUCKET || 'commercium-accepted';

    const driver = new S3StorageDriver();
    const stateMachine = new UploadStateMachine(driver);

    const result = await stateMachine.finalizeAttempt({
      attemptId: input.attemptId,
      quarantineBucket,
      acceptedBucket,
      fileName: input.fileName,
      mimeType: input.mimeType,
      isRecovery: input.isRecovery || false,
      expectedChecksumSha256: input.expectedChecksumSha256,
    });

    return {
      success: true,
      data: result,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to finalize submission upload',
    };
  }
}

/**
 * Server Action: Fetches active submission, current version, and historical versions for a team.
 * Enforces team ownership, assigned room, or assigned judge authorization on the server side.
 */
export async function getTeamSubmissionHistoryAction(teamId: string, roundId: string) {
  try {
    const ctx = await resolveSessionFromCookies();

    // SEC-01B: Enforce submission history access for this team & round
    const data = await SubmissionDAL.getTeamSubmissionHistory(ctx, teamId, roundId);

    return {
      success: true,
      data,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to load submission history',
    };
  }
}

/**
 * Server Action: Generates a presigned download URL for a submission version.
 * Enforces team ownership, assigned room, assigned judge, or admin authorization.
 */
export async function getSubmissionVersionDownloadUrlAction(versionId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const data = await SubmissionDAL.getSubmissionVersionDownloadUrl(ctx, versionId);
    return {
      success: true,
      data,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to generate download URL for submission version',
    };
  }
}

/**
 * Server Action: Lists submissions for an event room round with room-scoped coordinator
 * or platform-scoped admin authorization.
 */
export async function listRoundSubmissionsAction(
  query: ListRoundSubmissionsQuery
): Promise<{ success: boolean; data?: ListRoundSubmissionsResult; error?: string }> {
  try {
    const ctx = await resolveSessionFromCookies();
    const data = await SubmissionDAL.listRoundSubmissions(ctx, query);
    return {
      success: true,
      data,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to list round submissions',
    };
  }
}

