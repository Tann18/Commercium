import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { SubmissionDAL } from '@/server/dal/submission';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ versionId: string }> }
) {
  try {
    const ctx = await resolveRouteSession(req);
    const result = await SubmissionDAL.getSubmissionVersionDownloadUrl(ctx, (await params).versionId);
    return NextResponse.json({
      success: true,
      data: result,
    });
  } catch (err: any) {
    const status =
      err.name === 'AuthenticationError'
        ? 401
        : err.name === 'AuthorizationError'
        ? 403
        : err.name === 'NotFoundError'
        ? 404
        : 500;
    return NextResponse.json(
      {
        success: false,
        error: err.message || 'Failed to generate download URL for submission version',
      },
      { status }
    );
  }
}
