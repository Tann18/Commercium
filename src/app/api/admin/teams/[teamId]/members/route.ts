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

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ teamId: string }> | { teamId: string } }
) {
  try {
    const ctx = await resolveRouteSession(req);
    const resolvedParams = await params;
    const teamId = resolvedParams.teamId;
    const body = await req.json();

    const member = await AdminDAL.addTeamMember(ctx, {
      teamId,
      userId: body.userId,
      roleInTeam: body.roleInTeam,
    });

    return NextResponse.json({
      success: true,
      data: member,
    });
  } catch (err: any) {
    return getErrorResponse(err, 'Failed to add team member');
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ teamId: string }> | { teamId: string } }
) {
  try {
    const ctx = await resolveRouteSession(req);
    const resolvedParams = await params;
    const teamId = resolvedParams.teamId;

    let userId: string | undefined;
    const { searchParams } = new URL(req.url);
    userId = searchParams.get('userId') || undefined;

    if (!userId) {
      try {
        const body = await req.json();
        userId = body.userId;
      } catch {
        // empty body
      }
    }

    if (!userId) {
      throw new ValidationError('userId is required to remove team member');
    }

    const result = await AdminDAL.removeTeamMember(ctx, {
      teamId,
      userId,
    });

    return NextResponse.json({
      success: true,
      data: result,
    });
  } catch (err: any) {
    return getErrorResponse(err, 'Failed to remove team member');
  }
}
