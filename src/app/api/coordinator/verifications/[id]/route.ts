import { NextRequest, NextResponse } from 'next/server';
import { SessionResolver } from '@/server/dal/session-resolver';
import { ParticipantVerificationDAL } from '@/server/dal/participant-verification';

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const sessionToken = request.cookies.get('session_token')?.value;
    if (!sessionToken) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const ctx = await SessionResolver.resolveSession(sessionToken);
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
