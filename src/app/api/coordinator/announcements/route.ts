import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { AnnouncementDAL } from '@/server/dal/announcement';
import { prisma } from '@/server/db/client';
import { AnnouncementStatus, Role } from '@prisma/client';

export async function GET(req: NextRequest) {
  try {
    const ctx = await resolveRouteSession(req);
    const { searchParams } = new URL(req.url);

    const roomId = searchParams.get('roomId') || undefined;
    const roundId = searchParams.get('roundId') || undefined;
    const statusParam = searchParams.get('status') as AnnouncementStatus | null;
    const includeArchived = searchParams.get('includeArchived') === 'true';

    const announcements = await AnnouncementDAL.listCoordinatorAnnouncements(ctx, {
      roomId,
      roundId,
      status: statusParam || undefined,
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

export async function POST(req: NextRequest) {
  try {
    const ctx = await resolveRouteSession(req);
    const body = await req.json();

    let targetRoomId = typeof body.roomId === 'string' && body.roomId ? body.roomId : undefined;
    if (!targetRoomId && ctx.user.role === Role.COORDINATOR) {
      const assignment = await prisma.coordinatorAssignment.findFirst({
        where: { userId: ctx.user.id },
        select: { roomId: true },
      });
      targetRoomId = assignment?.roomId;
    }

    const draft = await AnnouncementDAL.createDraft(ctx, {
      title: body.title,
      body: body.body ?? body.content,
      roomId: targetRoomId,
      roundId: body.roundId,
      scheduledForUtc: body.scheduledForUtc,
    });

    const announcement = body.publish
      ? await AnnouncementDAL.publishAnnouncement(ctx, draft.id)
      : draft;

    return NextResponse.json({
      success: true,
      data: announcement,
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
