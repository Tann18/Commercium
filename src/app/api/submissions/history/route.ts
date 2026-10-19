import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { ParticipantDAL } from '@/server/dal/participant';

export async function GET(req: NextRequest) {
  try {
    const ctx = await resolveRouteSession(req);
    const { searchParams } = new URL(req.url);
    const roundId = searchParams.get('roundId');
    const teamId = searchParams.get('teamId') || undefined;

    if (!roundId) {
      return NextResponse.json(
        { success: false, error: 'Missing required query parameter: roundId' },
        { status: 400 }
      );
    }

    const history = await ParticipantDAL.getParticipantSubmissionHistory(ctx, roundId, teamId);

    return NextResponse.json({
      success: true,
      data: history,
    });
  } catch (err: any) {
    const status =
      err.name === 'AuthenticationError'
        ? 401
        : err.name === 'AuthorizationError'
        ? 403
        : err.name === 'NotFoundError'
        ? 404
        : err.name === 'ValidationError'
        ? 400
        : 500;
    return NextResponse.json(
      {
        success: false,
        error: err.message || 'Failed to fetch submission history',
      },
      { status }
    );
  }
}
