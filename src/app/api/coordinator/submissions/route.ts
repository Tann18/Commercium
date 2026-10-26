import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { SubmissionDAL } from '@/server/dal/submission';

export async function GET(req: NextRequest) {
  try {
    const ctx = await resolveRouteSession(req);
    const { searchParams } = new URL(req.url);

    const roundId = searchParams.get('roundId');
    if (!roundId) {
      return NextResponse.json(
        { success: false, error: 'Missing required query parameter: roundId' },
        { status: 400 }
      );
    }

    const search = searchParams.get('search') || undefined;
    const status = searchParams.get('status') || undefined;
    const sortBy = searchParams.get('sortBy') as any;
    const sortOrder = searchParams.get('sortOrder') as any;
    const pageParam = searchParams.get('page');
    const limitParam = searchParams.get('limit');

    const page = pageParam ? parseInt(pageParam, 10) : undefined;
    const limit = limitParam ? parseInt(limitParam, 10) : undefined;

    const data = await SubmissionDAL.listRoundSubmissions(ctx, {
      roundId,
      search,
      status,
      sortBy,
      sortOrder,
      page,
      limit,
    });

    return NextResponse.json({
      success: true,
      data,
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
        error: err.message || 'Failed to list round submissions',
      },
      { status }
    );
  }
}
