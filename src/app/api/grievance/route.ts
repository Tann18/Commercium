import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { prisma } from '@/server/db/client';
import { extractClientIp } from '@/server/auth/proxy-ip';

export async function POST(req: NextRequest) {
  try {
    const ctx = await resolveRouteSession(req);
    const body = await req.json().catch(() => null);
    const subject = typeof body?.subject === 'string' ? body.subject.trim() : '';
    const message = typeof body?.message === 'string' ? body.message.trim() : '';

    if (!subject || !message) {
      return NextResponse.json(
        { success: false, error: 'Subject and message are required.' },
        { status: 400 }
      );
    }

    const ip = extractClientIp(req.headers);

    await prisma.$queryRaw`
      SELECT * FROM append_audit_log_entry(
        ${ctx.user.id},
        ${ctx.user.username},
        ${ctx.user.role}::"Role",
        'SUBMIT_GRIEVANCE',
        'Grievance',
        ${ctx.user.id},
        NULL,
        ${JSON.stringify({ subject, message })}::JSONB,
        ${`Grievance: ${subject}`},
        ${ip}
      );
    `;

    return NextResponse.json({ success: true });
  } catch (err: any) {
    const status =
      err?.name === 'AuthenticationError'
        ? 401
        : err?.name === 'AuthorizationError'
        ? 403
        : 500;
    return NextResponse.json(
      { success: false, error: err?.message || 'Failed to submit grievance.' },
      { status }
    );
  }
}
