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
    const includeHistory = searchParams.get('includeHistory') === 'true';

    const filenameBase = roundId ? `submissions-round-${roundId}` : 'submissions-all';

    if (format === 'xlsx') {
      const buffer = await AdminDAL.exportSubmissionsWorkbook(ctx, {
        roundId,
        format: 'xlsx',
        includeHistory,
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
      const buffer = await AdminDAL.exportSubmissionsPdf(ctx, {
        roundId,
        format: 'pdf',
        includeHistory,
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
    const { submissionsList } = await (AdminDAL as any).getExportSubmissionsData(ctx, { roundId });
    const headers = ['Team Code', 'Team Name', 'Room', 'Round #', 'Round Title', 'Version', 'Status', 'Submitted At', 'SHA-256'];
    const rows = [headers.join(',')];
    for (const s of submissionsList) {
      rows.push([
        `"${s.teamCode}"`,
        `"${s.teamName.replace(/"/g, '""')}"`,
        `"${s.roomName.replace(/"/g, '""')}"`,
        s.roundNumber,
        `"${s.roundTitle.replace(/"/g, '""')}"`,
        s.currentVersionNumber !== null ? `v${s.currentVersionNumber}` : 'None',
        s.status,
        `"${s.submittedAtUtc ? s.submittedAtUtc.toISOString() : ''}"`,
        `"${s.checksumSha256 || ''}"`,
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
    return getErrorResponse(err, 'Failed to export submissions');
  }
}
