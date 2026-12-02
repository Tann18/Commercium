import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { SessionResolver } from './session-resolver';
import { AuthDAL } from './auth';
import { Role } from '@prisma/client';
import { SessionContext, AuthenticationError, AuthorizationError } from './types';
import { resolveTokenFromCookieGetter } from '../auth/portal-cookies';

/**
 * Pure authorization check for pages and dashboard entry points.
 * Validates token, resolves active session, and asserts user has one of allowedRoles.
 * Throws AuthenticationError or AuthorizationError.
 */
export async function verifyPageAuthorization(
  token: string | undefined | null,
  allowedRoles: Role[]
): Promise<SessionContext> {
  if (!token || token.trim() === '') {
    throw new AuthenticationError('Unauthorized: Missing session token');
  }

  const ctx = await SessionResolver.resolveSession(token);
  AuthDAL.requireRole(ctx, allowedRoles);
  return ctx;
}

/**
 * Server Component page guard.
 * Reads session_token from Next.js cookies, verifies authorization,
 * and performs safe server-side redirection if unauthenticated or unauthorized.
 * 
 * - Unauthenticated -> Redirects to /login?next=<path>
 * - Invalid / Expired / Revoked -> Redirects to /login?error=invalid_session
 * - Unauthorized (Wrong Role) -> Redirects to /login?error=unauthorized
 */
export async function requirePageAuth(
  allowedRoles: Role[],
  currentPath?: string
): Promise<SessionContext> {
  let token: string | undefined;

  try {
    const cookieStore = await cookies();
    token = resolveTokenFromCookieGetter(
      (name) => cookieStore.get(name)?.value,
      allowedRoles
    );
  } catch {
    // In environments where cookies() is unavailable
  }

  if (!token) {
    const dest = currentPath ? `/login?next=${encodeURIComponent(currentPath)}` : '/login';
    redirect(dest);
  }

  let ctx: SessionContext;
  try {
    ctx = await SessionResolver.resolveSession(token);
  } catch {
    // Expired, revoked, deactivated, locked, or invalid session
    redirect('/login?error=invalid_session');
  }

  let isAuthorized = false;
  try {
    AuthDAL.requireRole(ctx, allowedRoles);
    isAuthorized = true;
  } catch {
    isAuthorized = false;
  }

  if (!isAuthorized) {
    redirect('/login?error=unauthorized');
  }

  return ctx;
}
