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

export async function GET(req: NextRequest) {
  try {
    const ctx = await resolveRouteSession(req);
    const { searchParams } = new URL(req.url);

    const roundId = searchParams.get('roundId') || undefined;
    const format = (searchParams.get('format') || 'xlsx').toLowerCase();
    const includeCriteria = searchParams.get('includeCriteria') !== 'false';

    const filenameBase = roundId ? `evaluations-round-${roundId}` : 'evaluations-all';

    if (format === 'xlsx') {
      const buffer = await AdminDAL.exportEvaluationsWorkbook(ctx, {
        roundId,
        format: 'xlsx',
        includeCriteria,
      });
      return new NextResponse(new Uint8Array(buffer), {
        status: 200,
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="${filenameBase}.xlsx"`,
        },
      });
    }

    if (format === 'pdf') {
      const buffer = await AdminDAL.exportEvaluationsPdf(ctx, {
        roundId,
        format: 'pdf',
        includeCriteria,
      });
      return new NextResponse(new Uint8Array(buffer), {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="${filenameBase}.pdf"`,
        },
      });
    }

    // CSV fallback
    const evaluations = await AdminDAL.listEvaluations(ctx, { roundId });
    const headers = ['Evaluation ID', 'Round #', 'Round Title', 'Team Code', 'Team Name', 'Judge', 'Status', 'Total Score', 'Finalized At'];
    const rows = [headers.join(',')];
    for (const e of evaluations) {
      rows.push([
        `"${e.id}"`,
        e.roundNumber,
        `"${e.roundTitle.replace(/"/g, '""')}"`,
        `"${e.teamCode}"`,
        `"${e.teamName.replace(/"/g, '""')}"`,
        `"${e.judgeName.replace(/"/g, '""')}"`,
        e.status,
        e.totalScore !== null ? e.totalScore : '',
        `"${e.finalizedAtUtc ? e.finalizedAtUtc.toISOString() : ''}"`,
      ].join(','));
    }

    return new NextResponse(rows.join('\r\n'), {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filenameBase}.csv"`,
      },
    });
  } catch (err: any) {
    return getErrorResponse(err, 'Failed to export evaluations');
  }
}
