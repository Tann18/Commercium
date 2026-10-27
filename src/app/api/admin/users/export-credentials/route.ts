import { NextRequest, NextResponse } from 'next/server';
import { SessionResolver } from '@/server/dal/session-resolver';
import { BulkImportDAL } from '@/server/dal/bulk-import';
import { prisma } from '@/server/db/client';
import { Role } from '@prisma/client';

export async function POST(request: NextRequest) {
  try {
    const sessionToken = request.cookies.get('session_token')?.value;
    if (!sessionToken) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const ctx = await SessionResolver.resolveSession(sessionToken);
    if (ctx.user.role !== Role.ADMIN) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const body = await request.json().catch(() => ({}));
    const credentials = body.credentials || [];

    const buffer = await BulkImportDAL.generateCredentialWorkbookBuffer(credentials);

    return new NextResponse(buffer as any, {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="commercium_participant_credentials_${Date.now()}.xlsx"`,
      },
    });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Failed to generate credential workbook' }, { status: 500 });
  }
}
