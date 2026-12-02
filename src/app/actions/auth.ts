'use server';

import { cookies, headers } from 'next/headers';
import { AuthDAL } from '@/server/dal/auth';
import { SessionResolver } from '@/server/dal/session-resolver';
import { LoginResult } from '@/server/auth/types';
import { extractClientIp } from '@/server/auth/proxy-ip';
import {
  getRoleSessionCookieName,
  inferPortalRolesFromPath,
  resolveTokenFromCookieGetter,
} from '@/server/auth/portal-cookies';
import { redirect } from 'next/navigation';

export type AuthState = Omit<LoginResult, 'status' | 'sessionToken'> & {
  status: Exclude<LoginResult['status'], 'MFA_FAILED' | 'SERVICE_UNAVAILABLE'> | 'ERROR';
  role?: string;
};

/**
 * Sets the session cookie after all required sign-in checks have passed.
 */
export async function loginAction(
  username: string,
  password: string,
  mfaCode?: string,
  verificationCode?: string
): Promise<AuthState> {
  try {
    let ipAddress = '127.0.0.1';
    let userAgent = 'Next.js Server Action';
    try {
      const headerList = await headers();
      ipAddress = extractClientIp(headerList);
      userAgent = headerList.get('user-agent') || userAgent;
    } catch {
      // Tests can call the action outside a request.
    }
    const { sessionToken, status, ...result } = await AuthDAL.loginWithCredentials(
      username, password, ipAddress, userAgent, mfaCode, verificationCode
    );

    if (status === 'SERVICE_UNAVAILABLE') {
      return { status: 'ERROR', message: result.message || 'Authentication service temporarily unavailable' };
    }
    if (status === 'MFA_FAILED') return { ...result, status: 'MFA_REQUIRED' };
    if (status !== 'AUTHENTICATED' || !sessionToken) return { ...result, status };

    const { user } = await SessionResolver.resolveSession(sessionToken);
    let cookieStore: Awaited<ReturnType<typeof cookies>> | undefined;
    try {
      cookieStore = await cookies();
    } catch {
      // Tests can call the action outside a request.
    }
    const cookieOpts = {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax' as const,
      path: '/',
      maxAge: 24 * 60 * 60,
    };
    cookieStore?.set(getRoleSessionCookieName(user.role), sessionToken, cookieOpts);
    cookieStore?.set('session_token', sessionToken, cookieOpts);
    cookieStore?.set('user_role', user.role, { path: '/', maxAge: 24 * 60 * 60 });
    return { ...result, status, role: user.role };
  } catch {
    return { status: 'ERROR', message: 'Authentication failed' };
  }
}

/**
 * Server Action: Revokes session and removes authentication cookies
 */
export async function logoutAction(): Promise<void> {
  const cookieStore = await cookies();
  let preferredRoles: ReturnType<typeof inferPortalRolesFromPath> = [];
  try {
    const headerList = await headers();
    preferredRoles = inferPortalRolesFromPath(headerList.get('referer'));
  } catch {
    // Ignore when headers() is unavailable
  }

  const token = resolveTokenFromCookieGetter(
    (name) => cookieStore.get(name)?.value,
    preferredRoles
  );

  if (token) {
    try {
      const ctx = await SessionResolver.resolveSession(token);
      await AuthDAL.revokeSession(ctx.session.id, ctx.user.id);
      cookieStore.delete(getRoleSessionCookieName(ctx.user.role));
    } catch {
      // Ignore invalid or already expired session during logout
    }
  }

  for (const role of preferredRoles) {
    cookieStore.delete(getRoleSessionCookieName(role));
  }

  if (!token || cookieStore.get('session_token')?.value === token) {
    cookieStore.delete('session_token');
    cookieStore.delete('user_role');
  }
  redirect('/login');
}

/**
 * Server Action: Resolves current session context from HTTP cookies
 */
export async function getSessionUserAction() {
  const cookieStore = await cookies();
  let preferredRoles: ReturnType<typeof inferPortalRolesFromPath> = [];
  try {
    const headerList = await headers();
    preferredRoles = inferPortalRolesFromPath(headerList.get('referer'));
  } catch {
    // Ignore when headers() is unavailable
  }
  const token = resolveTokenFromCookieGetter(
    (name) => cookieStore.get(name)?.value,
    preferredRoles
  );

  if (!token) return null;

  try {
    const ctx = await SessionResolver.resolveSession(token);
    return ctx.user;
  } catch {
    return null;
  }
}
