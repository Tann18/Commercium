import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { RoomDAL } from '@/server/dal/room';
import { AuthenticationError, AuthorizationError, NotFoundError, ValidationError, ConflictError } from '@/server/dal/types';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ roomId: string }> }
) {
  try {
    const ctx = await resolveRouteSession(req);
    const room = await RoomDAL.getRoom(ctx, (await params).roomId);
    return NextResponse.json({ success: true, data: room });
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

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ roomId: string }> }
) {
  try {
    const ctx = await resolveRouteSession(req);
    const { roomId } = await params;
    const body = await req.json();

    if (body.action === 'ACTIVATE') {
      const room = await RoomDAL.activateRoom(ctx, roomId);
      return NextResponse.json({ success: true, data: room });
    } else if (body.action === 'DEACTIVATE') {
      const room = await RoomDAL.deactivateRoom(ctx, roomId);
      return NextResponse.json({ success: true, data: room });
    } else if (body.action === 'ASSIGN_COORDINATOR') {
      const assignment = await RoomDAL.assignCoordinator(ctx, {
        roomId,
        userId: body.userId,
      });
      return NextResponse.json({ success: true, data: assignment });
    } else if (body.action === 'REMOVE_COORDINATOR') {
      const res = await RoomDAL.removeCoordinator(ctx, {
        roomId,
        userId: body.userId,
      });
      return NextResponse.json({ success: true, data: res });
    }

    return NextResponse.json(
      { success: false, error: `Invalid action '${body.action}'` },
      { status: 400 }
    );
  } catch (err: any) {
    if (err instanceof AuthenticationError) {
      return NextResponse.json({ success: false, error: err.message }, { status: 401 });
    }
    if (err instanceof AuthorizationError) {
      return NextResponse.json({ success: false, error: err.message }, { status: 403 });
    }
    if (err instanceof ValidationError) {
      return NextResponse.json({ success: false, error: err.message }, { status: 400 });
    }
    if (err instanceof ConflictError) {
      return NextResponse.json({ success: false, error: err.message }, { status: 409 });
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
