import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { CaseDAL } from '@/server/dal/case';
import { AuthenticationError, AuthorizationError, NotFoundError } from '@/server/dal/types';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ caseId: string }> }
) {
  try {
    const ctx = await resolveRouteSession(req);
    const result = await CaseDAL.getCaseDownloadUrl(ctx, (await params).caseId);
    return NextResponse.json({
      success: true,
      data: {
        ...result,
        fileSizeBytes: result.fileSizeBytes.toString(),
      },
    });
  } catch (err: any) {
    if (err instanceof AuthenticationError) {
      return NextResponse.json({ success: false, error: err.message }, { status: 401 });
    }
    if (err instanceof AuthorizationError) {
      return NextResponse.json({ success: false, error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ success: false, error: err.message }, { status: 404 });
    }
    return NextResponse.json(
      { success: false, error: err.message || 'Internal server error' },
      { status: 500 }
    );
  }
}
