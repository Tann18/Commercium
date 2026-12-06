import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { CaseScheduler } from '@/server/queue/case-worker';
import { UploadQueueWorker } from '@/server/queue/upload-worker';
import { Role } from '@prisma/client';

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function authorizeSweepRequest(req: NextRequest): Promise<boolean> {
  // 1. Header-only cron secret check with constant-time comparison
  const cronSecret = process.env.CRON_SECRET?.trim();
  const incomingSecret = req.headers.get('x-cron-secret')?.trim();
  if (cronSecret && cronSecret.length > 0 && incomingSecret && constantTimeEquals(incomingSecret, cronSecret)) {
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
  } catch {
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    );
  }
}
