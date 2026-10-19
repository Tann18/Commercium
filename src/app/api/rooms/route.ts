import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { RoomDAL } from '@/server/dal/room';
import { AuthenticationError, AuthorizationError, NotFoundError, ValidationError, ConflictError } from '@/server/dal/types';

export async function GET(req: NextRequest) {
  try {
    const ctx = await resolveRouteSession(req);
    const eventId = req.nextUrl.searchParams.get('eventId') || undefined;
    const rooms = await RoomDAL.listRooms(ctx, eventId);
    return NextResponse.json({ success: true, data: rooms });
  } catch (err: any) {
    if (err instanceof AuthenticationError) {
      return NextResponse.json({ success: false, error: err.message }, { status: 401 });
    }
    if (err instanceof AuthorizationError) {
      return NextResponse.json({ success: false, error: err.message }, { status: 403 });
    }
    return NextResponse.json(
      { success: false, error: err.message || 'Internal server error' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const ctx = await resolveRouteSession(req);
    const body = await req.json();
    const room = await RoomDAL.createRoom(ctx, body);
    return NextResponse.json({ success: true, data: room }, { status: 201 });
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
    if (err instanceof NotFoundError) {
      return NextResponse.json({ success: false, error: err.message }, { status: 404 });
    }
    return NextResponse.json(
      { success: false, error: err.message || 'Internal server error' },
      { status: 500 }
    );
  }
}
