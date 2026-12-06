import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { AuthDAL } from '@/server/dal/auth';
import { prisma } from '@/server/db/client';
import { extractClientIp } from '@/server/auth/proxy-ip';
import { Role } from '@prisma/client';

const MAX_TEAM_CODE_LEN = 64;
const MAX_REASON_LEN = 500;

export async function POST(req: NextRequest) {
  try {
    const ctx = await resolveRouteSession(req);
    if (ctx.user.role !== Role.COORDINATOR && ctx.user.role !== Role.ADMIN) {
      return NextResponse.json({ success: false, error: 'Forbidden' }, { status: 403 });
    }

    const body = await req.json().catch(() => null);
    const action = body?.action;
    const teamCode = typeof body?.teamCode === 'string' ? body.teamCode.trim() : '';
    const rawTargetId = typeof body?.targetId === 'string' ? body.targetId.trim() : '';

    if (!teamCode || teamCode.length > MAX_TEAM_CODE_LEN) {
      return NextResponse.json(
        { success: false, error: `teamCode is required (max ${MAX_TEAM_CODE_LEN} chars)` },
        { status: 400 }
      );
    }

    // Resolve target team from DB and enforce room-scoped authorization
    const team = await prisma.team.findFirst({
      where: rawTargetId
        ? { OR: [{ id: rawTargetId }, { teamCode }] }
        : { teamCode },
      select: { id: true, teamCode: true, roomId: true },
    });

    if (!team) {
      return NextResponse.json(
        { success: false, error: 'Target team not found' },
        { status: 404 }
      );
    }

    if (ctx.user.role === Role.COORDINATOR) {
      await AuthDAL.requireCoordinatorRoom(ctx, team.roomId);
    }

    const ip = extractClientIp(req.headers);

    if (action === 'ISSUE_WARNING') {
      const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
      if (!reason || reason.length > MAX_REASON_LEN) {
        return NextResponse.json(
          { success: false, error: `Warning reason is required (max ${MAX_REASON_LEN} chars)` },
          { status: 400 }
        );
      }

      await prisma.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'ISSUE_WARNING',
          'Team',
          ${team.id},
          NULL,
          ${JSON.stringify({ teamCode: team.teamCode, roomId: team.roomId, reason })}::JSONB,
          ${`Issued warning to ${team.teamCode}: ${reason}`},
          ${ip}
        );
      `;

      return NextResponse.json({ success: true });
    }

    if (action === 'TOGGLE_CHECKIN') {
      const checkedIn = Boolean(body?.checkedIn);
      await prisma.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'TOGGLE_CHECKIN',
          'Team',
          ${team.id},
          NULL,
          ${JSON.stringify({ teamCode: team.teamCode, roomId: team.roomId, checkedIn })}::JSONB,
          ${`${checkedIn ? 'Checked in' : 'Reverted check-in for'} ${team.teamCode}`},
          ${ip}
        );
      `;

      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ success: false, error: 'Unsupported action' }, { status: 400 });
  } catch (err: any) {
    const status =
      err?.name === 'AuthenticationError'
        ? 401
        : err?.name === 'AuthorizationError'
        ? 403
        : 500;
    return NextResponse.json(
      {
        success: false,
        error: status === 500 ? 'Internal server error' : err?.message || 'Request denied',
      },
      { status }
    );
  }
}
