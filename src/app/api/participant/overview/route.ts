import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { ParticipantDAL } from '@/server/dal/participant';

export async function GET(req: NextRequest) {
  try {
    const ctx = await resolveRouteSession(req);
    const overview = await ParticipantDAL.getParticipantOverview(ctx);
    return NextResponse.json({
      success: true,
      data: overview,
    });
  } catch (err: any) {
    const status =
      err.name === 'AuthenticationError'
        ? 401
        : err.name === 'AuthorizationError'
        ? 403
        : err.name === 'NotFoundError'
        ? 404
        : 500;
    return NextResponse.json(
      {
        success: false,
        error: err.message || 'Failed to fetch participant overview',
      },
      { status }
    );
  }
}
