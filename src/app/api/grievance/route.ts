import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { RateLimiter } from '@/server/auth/rate-limiter';
import { prisma } from '@/server/db/client';
import { extractClientIp } from '@/server/auth/proxy-ip';

const MAX_SUBJECT_LEN = 150;
const MAX_MESSAGE_LEN = 2000;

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

    if (subject.length > MAX_SUBJECT_LEN || message.length > MAX_MESSAGE_LEN) {
      return NextResponse.json(
        {
          success: false,
          error: `Subject must be <= ${MAX_SUBJECT_LEN} chars and message <= ${MAX_MESSAGE_LEN} chars.`,
        },
        { status: 400 }
      );
    }

    const limit = await RateLimiter.recordFailure(`grievance:user:${ctx.user.id}`, 5, 300);
    if (limit.serviceUnavailable) {
      return NextResponse.json(
        { success: false, error: 'Service temporarily unavailable. Please try again shortly.' },
        { status: 503 }
      );
    }
    if (!limit.allowed) {
      return NextResponse.json(
        { success: false, error: 'Too many grievance submissions. Please wait a few minutes.' },
        { status: 429 }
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
      {
        success: false,
        error: status === 500 ? 'Internal server error' : err?.message || 'Request denied',
      },
      { status }
    );
  }
}
