import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { AnnouncementDAL } from '@/server/dal/announcement';

export async function GET(req: NextRequest) {
  try {
    const ctx = await resolveRouteSession(req);
    const { searchParams } = new URL(req.url);

    const includeArchived = searchParams.get('includeArchived') === 'true';

    const announcements = await AnnouncementDAL.listParticipantAnnouncements(ctx, {
      includeArchived,
    });

    return NextResponse.json({
      success: true,
      data: announcements,
    });
  } catch (err: any) {
    const status =
      err.name === 'AuthenticationError'
        ? 401
        : err.name === 'AuthorizationError'
        ? 403
        : err.name === 'NotFoundError'
        ? 404
        : err.name === 'ValidationError'
        ? 400
        : err.name === 'ConflictError'
        ? 409
        : 500;

    return NextResponse.json(
      { success: false, error: err.message || 'Internal server error' },
      { status }
    );
  }
}
