import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { CaseDAL } from '@/server/dal/case';
import { AuthenticationError, AuthorizationError, NotFoundError, ValidationError } from '@/server/dal/types';

export async function GET(req: NextRequest) {
  try {
    const ctx = await resolveRouteSession(req);
    const roundId = req.nextUrl.searchParams.get('roundId');
    if (!roundId) {
      return NextResponse.json(
        { success: false, error: 'roundId query parameter is required' },
        { status: 400 }
      );
    }

    const docs = await CaseDAL.listCaseDocumentsForRound(ctx, roundId);
    return NextResponse.json({
      success: true,
      data: docs.map((d) => ({
        ...d,
        fileSizeBytes: d.fileSizeBytes.toString(),
      })),
    });
  } catch (err: any) {
    if (err instanceof AuthenticationError) {
      return NextResponse.json({ success: false, error: err.message }, { status: 401 });
    }
    if (err instanceof AuthorizationError) {
      return NextResponse.json({ success: false, error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ success: false, error: err.message }, { status: 404 });
    }
    return NextResponse.json(
      { success: false, error: err.message || 'Internal server error' },
      { status: 500 }
    );
  }
}
