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

import { UploadQueueWorker } from '@/server/queue/upload-worker';

export async function POST(req: NextRequest) {
  const isAuthorized = await authorizeSweepRequest(req);
  if (!isAuthorized) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const caseResults = await CaseScheduler.runFullReleaseCycle();

    // Wire quarantine object cleanup and expired attempt reclamation
    const quarantineBucket = process.env.S3_QUARANTINE_BUCKET || 'commercium-quarantine';
    const uploadWorker = new UploadQueueWorker();
    const quarantineResults = await uploadWorker.sweepOrphanedQuarantineObjects(quarantineBucket);
    const expiredResults = await uploadWorker.sweepExpiredAttempts();

    return NextResponse.json({
      success: true,
      data: {
        ...caseResults,
        quarantineSweep: quarantineResults,
        expiredAttempts: expiredResults,
      },
    });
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
