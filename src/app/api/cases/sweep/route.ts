import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { CaseScheduler } from '@/server/queue/case-worker';
import { Role } from '@prisma/client';

async function authorizeSweepRequest(req: NextRequest): Promise<boolean> {
  // 1. Cron secret header check (for headless background jobs/schedulers)
  const cronSecret = process.env.CRON_SECRET?.trim();
  const incomingSecret = req.headers.get('x-cron-secret') || req.nextUrl.searchParams.get('secret');
  if (cronSecret && cronSecret.length > 0 && incomingSecret && incomingSecret === cronSecret) {
    return true;
  }

  // 2. Admin session check
  try {
    const ctx = await resolveRouteSession(req);
    return ctx.user.role === Role.ADMIN;
  } catch {
    return false;
  }
}

export async function POST(req: NextRequest) {
  const isAuthorized = await authorizeSweepRequest(req);
  if (!isAuthorized) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const results = await CaseScheduler.runFullReleaseCycle();
    return NextResponse.json({ success: true, data: results });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err.message || 'Sweep execution failed' },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  return POST(req);
}
