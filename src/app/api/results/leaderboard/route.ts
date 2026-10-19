import { NextRequest, NextResponse } from 'next/server';
import { PublicationDAL } from '@/server/scoring/publication';

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const roundId = searchParams.get('roundId');

    if (!roundId) {
      return NextResponse.json({ error: 'roundId query parameter is required' }, { status: 400 });
    }

    const leaderboard = await PublicationDAL.getPublishedLeaderboard(roundId);

    if (!leaderboard) {
      return NextResponse.json(
        { error: 'No published results available for this round yet' },
        { status: 404 }
      );
    }

    return NextResponse.json({
      roundId,
      status: 'PUBLISHED',
      leaderboard,
    });
  } catch (err: any) {
    return NextResponse.json(
      { error: err.message || 'Failed to retrieve published leaderboard' },
      { status: 500 }
    );
  }
}
