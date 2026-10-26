import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { AdminDAL } from '@/server/dal/admin';
import {
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  ValidationError,
  ConflictError,
} from '@/server/dal/types';
import { EvaluationStatus } from '@prisma/client';

function getErrorResponse(err: any, fallbackMessage: string) {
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
      error: err.message || fallbackMessage,
    },
    { status }
  );
}

export async function GET(req: NextRequest) {
  try {
    const ctx = await resolveRouteSession(req);
    const { searchParams } = new URL(req.url);

    const roundId = searchParams.get('roundId') || undefined;
    const teamId = searchParams.get('teamId') || undefined;
    const judgeId = searchParams.get('judgeId') || undefined;
    const statusParam = searchParams.get('status') as EvaluationStatus | undefined;

    const result = await AdminDAL.listEvaluations(ctx, {
      roundId,
      teamId,
      judgeId,
      status: statusParam,
    });

    return NextResponse.json({
      success: true,
      data: result,
    });
  } catch (err: any) {
    return getErrorResponse(err, 'Failed to list evaluations');
  }
}
