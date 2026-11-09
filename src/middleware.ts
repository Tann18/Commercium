import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

/**
 * Next.js Edge Middleware for preliminary route pre-filtering and redirects.
 * Note: Per Commercium Architecture Section 1.1, Middleware is NOT the true security perimeter;
 * the true security boundary is the Server-Only Data Access Layer (DAL).
 */
export function middleware(request: NextRequest) {
  if (request.headers.get('x-vercel-id') || request.headers.get('host')?.includes('vercel.app')) {
    process.env.IS_VERCEL_RUNTIME = 'true';
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!api|_next/static|_next/image|favicon.ico).*)'],
};
