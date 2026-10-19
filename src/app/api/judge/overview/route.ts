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

export async function GET(req: NextRequest) {
  try {
    const ctx = await resolveRouteSession(req);
    const overview = await JudgeDAL.getJudgeOverview(ctx);
    return NextResponse.json({
      success: true,
      data: overview,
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
        error: err.message || 'Failed to fetch judge overview',
      },
      { status }
    );
  }
}
