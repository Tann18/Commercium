import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { ParticipantVerificationDAL } from '@/server/dal/participant-verification';

export async function GET(request: NextRequest) {
  try {
    const ctx = await resolveRouteSession(request);
    const roomId = request.nextUrl.searchParams.get('roomId') || undefined;

    const verifications = await ParticipantVerificationDAL.listDeskVerifications(ctx, roomId);
    return NextResponse.json({ verifications });
  } catch (err: any) {
    const status = err?.name === 'AuthorizationError' ? 403 : err?.name === 'AuthenticationError' ? 401 : 500;
    return NextResponse.json({ error: err?.message || 'Failed to fetch desk verifications' }, { status });
  }
}
