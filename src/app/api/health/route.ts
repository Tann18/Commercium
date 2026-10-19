import { NextRequest, NextResponse } from 'next/server';
import { checkReadiness } from '@/server/health/readiness';

export const dynamic = 'force-dynamic';

/**
 * General Health Check Endpoint
 * By default returns readiness status (200 OK / 503 Service Unavailable).
 * If '?type=live' query parameter is specified, returns process liveness (200 OK).
 */
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const type = searchParams.get('type');

  if (type === 'live' || type === 'liveness') {
    return NextResponse.json(
      {
        status: 'ok',
        timestamp: new Date().toISOString(),
      },
      {
        status: 200,
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate',
        },
      }
    );
  }

  const { isReady, payload } = await checkReadiness();

  return NextResponse.json(payload, {
    status: isReady ? 200 : 503,
    headers: {
      'Cache-Control': 'no-store, no-cache, must-revalidate',
    },
  });
}
