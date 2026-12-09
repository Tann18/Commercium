import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { SubmissionDAL } from '@/server/dal/submission';
import { UploadStateMachine } from '@/server/upload/state-machine';
import { getDefaultStorageDriver } from '@/server/storage/default-driver';

export async function POST(request: NextRequest) {
  try {
    const ctx = await resolveRouteSession(request);
    const body = await request.json();
    const { attemptId, fileName, mimeType, expectedChecksumSha256 } = body;

    if (!attemptId || !fileName || !mimeType) {
      return NextResponse.json(
        { error: 'Missing required parameters: attemptId, fileName, mimeType' },
        { status: 400 }
      );
    }

    // SEC-01B: Enforce server-side attempt ownership and room boundaries BEFORE lease or storage
    const auth = await SubmissionDAL.requireAttemptAccess(ctx, attemptId);

    const quarantineBucket = process.env.S3_QUARANTINE_BUCKET || 'commercium-quarantine';
    const acceptedBucket = process.env.S3_ACCEPTED_BUCKET || 'commercium-accepted';

    const stateMachine = new UploadStateMachine(getDefaultStorageDriver());

    // Call state machine with isRecovery = true
    const result = await stateMachine.finalizeAttempt({
      attemptId,
      quarantineBucket,
      acceptedBucket,
      fileName,
      mimeType,
      isRecovery: true,
      expectedChecksumSha256,
      prefetchedSubmission: auth.submission,
    });

    return NextResponse.json(result);
  } catch (err: any) {
    const status =
      err.name === 'QuiescenceActiveError'
        ? 503
        : err.name === 'AuthenticationError'
        ? 401
        : err.name === 'AuthorizationError'
        ? 403
        : err.name === 'NotFoundError'
        ? 404
        : err.message?.includes('ineligible')
        ? 409
        : 500;
    return NextResponse.json(
      { error: err.message || 'Failed to reconcile disconnected upload' },
      { status }
    );
  }
}
