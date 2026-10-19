import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { JudgeRecusalDAL } from '@/server/scoring/recusal';
import {
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  ValidationError,
  ConflictError,
} from '@/server/dal/types';

export async function POST(req: NextRequest) {
  try {
    const ctx = await resolveRouteSession(req);
    const body = await req.json();
    const { judgeAssignmentId, teamId, reason } = body;

    if (!judgeAssignmentId || !teamId || !reason) {
      return NextResponse.json(
        { success: false, error: 'judgeAssignmentId, teamId, and reason are required' },
        { status: 400 }
      );
    }

    await JudgeRecusalDAL.recuseJudge(ctx, { judgeAssignmentId, teamId, reason });

    return NextResponse.json({
      success: true,
      message: 'Judge successfully recused',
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
        error: err.message || 'Failed to process recusal',
      },
      { status }
    );
  }
}
