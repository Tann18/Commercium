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

    const page = searchParams.get('page') ? parseInt(searchParams.get('page')!, 10) : undefined;
    const limit = searchParams.get('limit') ? parseInt(searchParams.get('limit')!, 10) : undefined;
    const roomId = searchParams.get('roomId') || undefined;
    const search = searchParams.get('search') || undefined;

    const result = await AdminDAL.listTeams(ctx, {
      page,
      limit,
      roomId,
      search,
    });

    return NextResponse.json({
      success: true,
      data: result,
    });
  } catch (err: any) {
    return getErrorResponse(err, 'Failed to list teams');
  }
}

export async function POST(req: NextRequest) {
  try {
    const ctx = await resolveRouteSession(req);
    const body = await req.json();

    const team = await AdminDAL.createTeam(ctx, body);

    return NextResponse.json({
      success: true,
      data: team,
    });
  } catch (err: any) {
    return getErrorResponse(err, 'Failed to create team');
  }
}
