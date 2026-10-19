import { NextRequest, NextResponse } from 'next/server';
import { resolveRouteSession } from '@/server/dal/route-auth';
import { PublicationDAL } from '@/server/scoring/publication';

export async function POST(request: NextRequest) {
  try {
    const ctx = await resolveRouteSession(request);
    const body = await request.json();
    const { action, roundId, publicationId } = body;

    if (!action) {
      return NextResponse.json({ error: 'Action parameter is required (draft, verify, publish)' }, { status: 400 });
    }

    if (action === 'draft') {
      if (!roundId) {
        return NextResponse.json({ error: 'roundId is required for draft creation' }, { status: 400 });
      }
      const draft = await PublicationDAL.createDraftPublication(ctx, roundId);
      return NextResponse.json(draft);
    }

    if (action === 'verify') {
      if (!publicationId) {
        return NextResponse.json({ error: 'publicationId is required for verification' }, { status: 400 });
      }
      const verified = await PublicationDAL.verifyPublication(ctx, publicationId);
      return NextResponse.json(verified);
    }

    if (action === 'publish') {
      if (!publicationId) {
        return NextResponse.json({ error: 'publicationId is required for publication' }, { status: 400 });
      }
      const published = await PublicationDAL.publishResults(ctx, publicationId);
      return NextResponse.json(published);
    }

    return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
  } catch (err: any) {
    const status =
      err.name === 'AuthenticationError'
        ? 401
        : err.name === 'AuthorizationError' || err.message?.includes('Separation of Duties')
        ? 403
        : err.name === 'NotFoundError'
        ? 404
        : err.name === 'ConflictError'
        ? 409
        : 500;
    return NextResponse.json(
      { error: err.message || 'Publication operation failed' },
      { status }
    );
  }
}
