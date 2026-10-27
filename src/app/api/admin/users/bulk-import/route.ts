import { NextRequest, NextResponse } from 'next/server';
import { SessionResolver } from '@/server/dal/session-resolver';
import { BulkImportDAL, BulkImportRow } from '@/server/dal/bulk-import';

export async function POST(request: NextRequest) {
  try {
    const sessionToken = request.cookies.get('session_token')?.value;
    if (!sessionToken) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const ctx = await SessionResolver.resolveSession(sessionToken);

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

      const arrayBuffer = await file.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      rows = await BulkImportDAL.parseSpreadsheetBuffer(buffer);
    } else {
      const body = await request.json();
      rows = body.rows || [];
      dryRun = !!body.dryRun;
    }

    const result = await BulkImportDAL.importParticipants(ctx, rows, dryRun);
    return NextResponse.json(result);
  } catch (err: any) {
    const status = err?.name === 'AuthorizationError' ? 403 : err?.name === 'ValidationError' ? 400 : 500;
    return NextResponse.json({ error: err?.message || 'Bulk import failed' }, { status });
  }
}
