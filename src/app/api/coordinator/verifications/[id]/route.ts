import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { ParticipantVerificationDAL } from '@/server/dal/participant-verification';

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await resolveRouteSession(request);
    const verificationId = (await params).id;

    const result = await ParticipantVerificationDAL.deleteDeskVerification(ctx, verificationId);
    return NextResponse.json(result);
  } catch (err: any) {
    const status =
      err?.name === 'AuthorizationError'
        ? 403
        : err?.name === 'AuthenticationError'
        ? 401
        : err?.name === 'NotFoundError'
        ? 404
        : 500;
    return NextResponse.json(
      { error: err?.message || 'Failed to delete desk verification' },
      { status }
    );
  }
}
