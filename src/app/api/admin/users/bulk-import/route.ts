import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { BulkImportDAL, BulkImportRow } from '@/server/dal/bulk-import';
import { Role } from '@prisma/client';

const MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_IMPORT_ROWS = 2000;

export async function POST(request: NextRequest) {
  try {
    const ctx = await resolveRouteSession(request);
    if (ctx.user.role !== Role.ADMIN) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const contentType = request.headers.get('content-type') || '';
    let rows: BulkImportRow[] = [];
    let dryRun = false;

    if (contentType.includes('multipart/form-data')) {
      const formData = await request.formData();
      const file = formData.get('file') as File | null;
      dryRun = formData.get('dryRun') === 'true';

      if (!file) {
        return NextResponse.json({ error: 'No file uploaded' }, { status: 400 });
      }
      if (file.size > MAX_IMPORT_FILE_BYTES) {
        return NextResponse.json(
          { error: 'Uploaded file exceeds the 5 MB limit' },
          { status: 413 }
        );
      }

      const arrayBuffer = await file.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      rows = await BulkImportDAL.parseSpreadsheetBuffer(buffer);
    } else {
      const body = await request.json().catch(() => null);
      rows = Array.isArray(body?.rows) ? body.rows : [];
      dryRun = !!body?.dryRun;
    }

    if (rows.length > MAX_IMPORT_ROWS) {
      return NextResponse.json(
        { error: `Bulk import exceeds maximum of ${MAX_IMPORT_ROWS} rows per request` },
        { status: 400 }
      );
    }

    const result = await BulkImportDAL.importParticipants(ctx, rows, dryRun);
    return NextResponse.json(result);
  } catch (err: any) {
    const status =
      err?.name === 'AuthenticationError'
        ? 401
        : err?.name === 'AuthorizationError'
        ? 403
        : err?.name === 'ValidationError'
        ? 400
        : 500;
    return NextResponse.json(
      { error: status === 500 ? 'Internal server error' : err?.message || 'Bulk import failed' },
      { status }
    );
  }
}
