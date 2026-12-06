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

    const roundId = searchParams.get('roundId');
    if (!roundId) {
      throw new ValidationError('roundId query parameter is required');
    }

    const format = (searchParams.get('format') || 'csv').toLowerCase();

    const safeRoundId = roundId.replace(/[^a-zA-Z0-9_-]/g, '');

    if (format === 'xlsx') {
      const buffer = await AdminDAL.exportResultsWorkbook(ctx, roundId);
      return new NextResponse(new Uint8Array(buffer), {
        status: 200,
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="results-${safeRoundId}.xlsx"`,
        },
      });
    }

    if (format === 'pdf') {
      const buffer = await AdminDAL.exportResultsPdf(ctx, roundId);
      return new NextResponse(new Uint8Array(buffer), {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="results-${safeRoundId}.pdf"`,
        },
      });
    }

    // Default to CSV
    const csvContent = await AdminDAL.exportResultsCsv(ctx, roundId);
    return new NextResponse(csvContent, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="results-${safeRoundId}.csv"`,
      },
    });
  } catch (err: any) {
    return getErrorResponse(err, 'Failed to export results');
  }
}
