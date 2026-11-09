import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { EvaluationDAL } from '@/server/dal/evaluation';
import {
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  ConflictError,
  ValidationError,
} from '@/server/dal/types';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ teamId: string }> }
) {
  try {
    const ctx = await resolveRouteSession(request);
    const { teamId } = await params;
    const { searchParams } = new URL(request.url);
    const roundId = searchParams.get('roundId');

    if (!roundId) {
      return NextResponse.json(
        { error: 'roundId query parameter is required' },
        { status: 400 }
      );
    }

    const sheet = await EvaluationDAL.getAuthorizedEvaluationSheet(ctx, teamId, roundId);
    return NextResponse.json(sheet);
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
      { error: err.message || 'Failed to fetch evaluation sheet' },
      { status }
    );
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ teamId: string }> }
) {
  try {
    const ctx = await resolveRouteSession(request);
    const { teamId } = await params;
    const body = await request.json();
    const { evaluationId, roundId, scores, feedback, isDraft, finalize } = body;

    let result;
    if (isDraft) {
      result = await EvaluationDAL.saveEvaluationDraft(ctx, {
        evaluationId,
        teamId,
        roundId,
        scores,
        feedback,
      });
    } else if (finalize) {
      result = await EvaluationDAL.finalizeEvaluation(ctx, {
        evaluationId,
        teamId,
        scores,
        feedback,
      });
    } else {
      result = await EvaluationDAL.submitEvaluation(ctx, {
        evaluationId,
        teamId,
        scores,
        feedback,
        finalize: false,
      });
    }

    return NextResponse.json({
      success: true,
      ...result,
    });
  } catch (err: any) {
    const status =
      err instanceof AuthenticationError
        ? 401
        : err instanceof AuthorizationError
        ? 403
        : err instanceof NotFoundError
        ? 404
        : err instanceof ConflictError
        ? 409
        : err instanceof ValidationError ||
          err.message?.includes('Invalid') ||
          err.message?.includes('missing') ||
          err.message?.includes('duplicate') ||
          err.message?.includes('between') ||
          err.message?.includes('out of bounds')
        ? 400
        : 500;
    return NextResponse.json(
      { error: err.message || 'Failed to process evaluation' },
      { status }
    );
  }
}
