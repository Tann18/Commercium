import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { EvaluationDAL } from '@/server/dal/evaluation';
import {
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  ValidationError,
  ConflictError,
} from '@/server/dal/types';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ evaluationId: string }> }
) {
  try {
    const ctx = await resolveRouteSession(req);
    const { evaluationId } = await params;
    const evaluation = await EvaluationDAL.getEvaluation(ctx, evaluationId);
    return NextResponse.json({
      success: true,
      data: evaluation,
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
        error: err.message || 'Failed to fetch evaluation',
      },
      { status }
    );
  }
}
