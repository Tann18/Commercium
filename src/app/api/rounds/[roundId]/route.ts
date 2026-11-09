import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { RoundDAL } from '@/server/dal/round';
import { AuthenticationError, AuthorizationError, NotFoundError, ValidationError } from '@/server/dal/types';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ roundId: string }> }
) {
  try {
    const ctx = await resolveRouteSession(req);
    const round = await RoundDAL.getRound(ctx, (await params).roundId);
    return NextResponse.json({
      success: true,
      data: {
        ...round,
        maxFileSizeBytes: round.maxFileSizeBytes.toString(),
        caseDocuments: round.caseDocuments?.map((c) => ({
          ...c,
          fileSizeBytes: c.fileSizeBytes.toString(),
        })),
      },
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

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ roundId: string }> }
) {
  try {
    const ctx = await resolveRouteSession(req);
    const body = await req.json();
    const updated = await RoundDAL.configureRound(ctx, (await params).roundId, body);
    return NextResponse.json({
      success: true,
      data: {
        ...updated,
        maxFileSizeBytes: updated.maxFileSizeBytes.toString(),
      },
    });
  } catch (err: any) {
    if (err instanceof AuthenticationError) {
      return NextResponse.json({ success: false, error: err.message }, { status: 401 });
    }
    if (err instanceof AuthorizationError) {
      return NextResponse.json({ success: false, error: err.message }, { status: 403 });
    }
    if (err instanceof ValidationError) {
      return NextResponse.json({ success: false, error: err.message }, { status: 400 });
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
