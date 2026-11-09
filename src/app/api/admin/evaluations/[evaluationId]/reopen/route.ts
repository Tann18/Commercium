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

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ evaluationId: string }> }
) {
  try {
    const ctx = await resolveRouteSession(req);
    const body = await req.json();

    const result = await AdminDAL.reopenEvaluation(ctx, {
      evaluationId: (await params).evaluationId,
      reason: body.reason,
    });

    return NextResponse.json({
      success: true,
      data: result,
    });
  } catch (err: any) {
    return getErrorResponse(err, 'Failed to reopen evaluation');
  }
}
