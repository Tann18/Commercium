import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

/**
 * Next.js Edge Middleware for preliminary route pre-filtering and redirects.
 * Note: Per Commercium Architecture Section 1.1, Middleware is NOT the true security perimeter;
 * the true security boundary is the Server-Only Data Access Layer (DAL).
 */
export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const sessionToken = request.cookies.get('session_token')?.value;

  // Protected application routes
  const isProtectedRoute =
    pathname.startsWith('/participant') ||
    pathname.startsWith('/coordinator') ||
    pathname.startsWith('/judge') ||
    pathname.startsWith('/admin');

  if (isProtectedRoute && !sessionToken) {
    const loginUrl = new URL('/login', request.url);
    loginUrl.searchParams.set('next', pathname);
    return NextResponse.redirect(loginUrl);
  }

  // Already logged in users visiting /login can be directed to their portal
  if (pathname === '/login' && sessionToken) {
    const roleCookie = request.cookies.get('user_role')?.value?.toLowerCase();
    if (roleCookie) {
      return NextResponse.redirect(new URL(`/${roleCookie}`, request.url));
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!api|_next/static|_next/image|favicon.ico).*)'],
};
