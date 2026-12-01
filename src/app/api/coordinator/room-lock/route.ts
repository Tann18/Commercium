import { NextRequest, NextResponse } from 'next/server';
import { SessionResolver } from '@/server/dal/session-resolver';
import { ParticipantVerificationDAL } from '@/server/dal/participant-verification';

export async function GET(request: NextRequest) {
  try {
    const sessionToken = request.cookies.get('session_token')?.value;
    if (!sessionToken) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const ctx = await SessionResolver.resolveSession(sessionToken);
    const roomId = request.nextUrl.searchParams.get('roomId') || undefined;
    const status = await ParticipantVerificationDAL.getRoomLoginLockStatus(ctx, roomId);
    return NextResponse.json(status);
  } catch (err: any) {
    const code =
      err?.name === 'AuthorizationError'
        ? 403
        : err?.name === 'AuthenticationError'
        ? 401
        : err?.name === 'NotFoundError'
        ? 404
        : 500;
    return NextResponse.json(
      { error: err?.message || 'Failed to read room lock status' },
      { status: code }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const sessionToken = request.cookies.get('session_token')?.value;
    if (!sessionToken) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const ctx = await SessionResolver.resolveSession(sessionToken);
    const body = await request.json().catch(() => null);
    if (!body || typeof body.isLoginLocked !== 'boolean') {
      return NextResponse.json(
        { error: 'isLoginLocked (boolean) is required' },
        { status: 400 }
      );
    }

    const roomId = typeof body.roomId === 'string' ? body.roomId : undefined;
    const updated = await ParticipantVerificationDAL.setRoomLoginLock(
      ctx,
      body.isLoginLocked,
      roomId
    );
    return NextResponse.json(updated);
  } catch (err: any) {
    const code =
      err?.name === 'AuthorizationError'
        ? 403
        : err?.name === 'AuthenticationError'
        ? 401
        : err?.name === 'NotFoundError'
        ? 404
        : 500;
    return NextResponse.json(
      { error: err?.message || 'Failed to update room lock status' },
      { status: code }
    );
  }
}
