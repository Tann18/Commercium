import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { JudgeDAL } from '@/server/dal/judge';
import {
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  ValidationError,
  ConflictError,
} from '@/server/dal/types';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ roundId: string }> }
) {
  try {
    const ctx = await resolveRouteSession(req);
    const { roundId } = await params;
    const teams = await JudgeDAL.getAssignedTeamsForRound(ctx, roundId);
    return NextResponse.json({
      success: true,
      data: teams,
    });
  } catch (err: any) {
    const status =
      err instanceof AuthenticationError || err.name === 'AuthenticationError'
        ? 401
        : err instanceof AuthorizationError || err.name === 'AuthorizationError'
        ? 403
        : err instanceof NotFoundError || err.name === 'NotFoundError'
        ? 404
        : err instanceof ValidationError || err.name === 'ValidationError'
        ? 400
        : err instanceof ConflictError || err.name === 'ConflictError'
        ? 409
        : 500;
    return NextResponse.json(
      {
        success: false,
        error: err.message || 'Failed to fetch assigned teams for round',
      },
      { status }
    );
  }
}
