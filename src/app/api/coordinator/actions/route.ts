import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { prisma } from '@/server/db/client';
import { extractClientIp } from '@/server/auth/proxy-ip';
import { Role } from '@prisma/client';

export async function POST(req: NextRequest) {
  try {
    const ctx = await resolveRouteSession(req);
    if (ctx.user.role !== Role.COORDINATOR && ctx.user.role !== Role.ADMIN) {
      return NextResponse.json({ success: false, error: 'Forbidden' }, { status: 403 });
    }

    const body = await req.json().catch(() => null);
    const action = body?.action;
    const teamCode = typeof body?.teamCode === 'string' ? body.teamCode.trim() : '';
    const targetId = typeof body?.targetId === 'string' && body.targetId ? body.targetId : teamCode;

    if (!teamCode) {
      return NextResponse.json(
        { success: false, error: 'teamCode is required' },
        { status: 400 }
      );
    }

    const ip = extractClientIp(req.headers);

    if (action === 'ISSUE_WARNING') {
      const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
      if (!reason) {
        return NextResponse.json(
          { success: false, error: 'Warning reason is required' },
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
          ${targetId},
          NULL,
          ${JSON.stringify({ teamCode, reason })}::JSONB,
          ${`Issued warning to ${teamCode}: ${reason}`},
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
          ${targetId},
          NULL,
          ${JSON.stringify({ teamCode, checkedIn })}::JSONB,
          ${`${checkedIn ? 'Checked in' : 'Reverted check-in for'} ${teamCode}`},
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
      { success: false, error: err?.message || 'Failed to record coordinator action.' },
      { status }
    );
  }
}
