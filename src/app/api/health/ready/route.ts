import { NextResponse } from 'next/server';
import { checkReadiness } from '@/server/health/readiness';

export const dynamic = 'force-dynamic';

export async function GET() {
  const { isReady, payload } = await checkReadiness();

  return NextResponse.json(payload, {
    status: isReady ? 200 : 503,
    headers: {
      'Cache-Control': 'no-store, no-cache, must-revalidate',
    },
  });
}
