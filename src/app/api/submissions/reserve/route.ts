import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { UploadReservationDAL } from '@/server/upload/reservation';
import { getDefaultStorageDriver } from '@/server/storage/default-driver';

export async function POST(request: NextRequest) {
  try {
    const ctx = await resolveRouteSession(request);
    const body = await request.json();
    const { roundId, teamId, expectedMimeType, fileName, fileSizeBytes } = body;

    if (!roundId || !teamId || !expectedMimeType || !fileName) {
      return NextResponse.json(
        { error: 'Missing required parameters: roundId, teamId, expectedMimeType, fileName' },
        { status: 400 }
      );
    }

    const result = await UploadReservationDAL.reserveAttempt(
      ctx,
      {
        roundId,
        teamId,
        expectedMimeType,
        fileName,
        fileSizeBytes,
      },
      getDefaultStorageDriver()
    );

    return NextResponse.json({
      attemptId: result.attemptId,
      uploadUrl: result.uploadUrl,
      quarantineKey: result.quarantineKey,
      expiresAtUtc: result.expiresAtUtc.toISOString(),
      maxBytes: result.maxBytes.toString(),
    });
  } catch (err: any) {
    const status =
      err.name === 'QuiescenceActiveError'
        ? 503
        : err.name === 'AuthenticationError'
        ? 401
        : err.name === 'AuthorizationError'
        ? 403
        : err.name === 'NotFoundError'
        ? 404
        : 500;
    return NextResponse.json(
      { error: err.message || 'Failed to reserve upload attempt' },
      { status }
    );
  }
}
