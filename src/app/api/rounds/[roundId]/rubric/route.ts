import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { ScoringConfigDAL } from '@/server/dal/scoring-config';
import {
  AuthenticationError,
  AuthorizationError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from '@/server/dal/types';

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ roundId: string }> }
) {
  try {
    const ctx = await resolveRouteSession(req);
    const { roundId } = await params;
    const body = await req.json();

    const rule = await ScoringConfigDAL.createScoringRule(ctx, {
      ...body,
      roundId,
    });

    return NextResponse.json({ success: true, data: rule }, { status: 201 });
  } catch (err: any) {
    const status =
      err instanceof AuthenticationError
        ? 401
        : err instanceof AuthorizationError
        ? 403
        : err instanceof NotFoundError
        ? 404
        : err instanceof ValidationError
        ? 400
        : err instanceof ConflictError
        ? 409
        : 500;
    return NextResponse.json(
      { success: false, error: err.message || 'Failed to create scoring rule' },
      { status }
    );
  }
}
