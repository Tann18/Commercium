import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { ActivityMonitoringDAL } from '@/server/dal/activity-monitoring';

export async function POST(req: NextRequest) {
  try {
    const ctx = await resolveRouteSession(req);

    let body: any;
    const contentType = req.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      body = await req.json();
    } else {
      const text = await req.text();
      try {
        body = JSON.parse(text);
      } catch {
        return NextResponse.json(
          { success: false, error: 'Invalid JSON payload' },
          { status: 400 }
        );
      }
    }

    const result = await ActivityMonitoringDAL.recordTelemetry(ctx, body);
    return NextResponse.json({
      success: true,
      data: result,
    });
  } catch (err: any) {
    const status =
      err.name === 'AuthenticationError'
        ? 401
        : err.name === 'AuthorizationError'
        ? 403
        : err.name === 'NotFoundError'
        ? 404
        : err.name === 'ValidationError'
        ? 400
        : 500;
    return NextResponse.json(
      {
        success: false,
        error: err.message || 'Failed to record telemetry',
      },
      { status }
    );
  }
}
