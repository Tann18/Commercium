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
import { Role } from '@prisma/client';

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
    const role = searchParams.get('role') as Role | undefined;
    const isActiveParam = searchParams.get('isActive');
    const isActive = isActiveParam !== null ? isActiveParam === 'true' : undefined;
    const search = searchParams.get('search') || undefined;

    const result = await AdminDAL.listUsers(ctx, {
      page,
      limit,
      role,
      isActive,
      search,
    });

    return NextResponse.json({
      success: true,
      data: result,
    });
  } catch (err: any) {
    return getErrorResponse(err, 'Failed to list users');
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const ctx = await resolveRouteSession(req);
    const body = await req.json();
    const { userId, isActive, role } = body;

    if (!userId) {
      throw new ValidationError('userId is required');
    }

    let updatedUser: any;

    if (isActive !== undefined) {
      updatedUser = await AdminDAL.updateUserStatus(ctx, userId, Boolean(isActive));
    }

    if (role !== undefined) {
      updatedUser = await AdminDAL.updateUserRole(ctx, userId, role);
    }

    if (!updatedUser) {
      throw new ValidationError('Either isActive or role must be provided to update');
    }

    return NextResponse.json({
      success: true,
      data: updatedUser,
    });
  } catch (err: any) {
    return getErrorResponse(err, 'Failed to update user');
  }
}
