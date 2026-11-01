'use server';

import { cookies, headers } from 'next/headers';
import { AuthDAL } from '@/server/dal/auth';
import { SessionResolver } from '@/server/dal/session-resolver';
import { LoginResult } from '@/server/auth/types';
import { extractClientIp } from '@/server/auth/proxy-ip';
import { redirect } from 'next/navigation';

export interface AuthState {
  status: 'AUTHENTICATED' | 'MFA_REQUIRED' | 'INVALID_CREDENTIALS' | 'LOCKED' | 'ERROR';
  message?: string;
  userId?: string;
  role?: string;
  requiresMfa?: boolean;
}

/**
 * Server Action: Authenticates username, password, and optional MFA token.
 * Sets secure HTTP-only session cookies upon successful verification.
 */
export async function loginAction(
  username: string,
  password: string,
  mfaCode?: string
): Promise<AuthState> {
  try {
    let cookieStore: any = null;
    try {
      cookieStore = await cookies();
    } catch {
      // Running outside request scope (e.g. test environment)
    }

    let ipAddress = '127.0.0.1';
    let userAgent = 'Next.js Server Action';
    try {
      const headerList = await headers();
      ipAddress = extractClientIp(headerList);
      const ua = headerList.get('user-agent');
      if (ua) userAgent = ua;
    } catch {
      // Running outside request scope (e.g. test environment)
    }

    const result: LoginResult = await AuthDAL.loginWithCredentials(
      username,
      password,
      ipAddress,
      userAgent
    );

    if (result.status === 'INVALID_CREDENTIALS') {
      return {
        status: 'INVALID_CREDENTIALS',
        message: result.message || 'Invalid username or password',
      };
    }

    if (result.status === 'LOCKED') {
      return {
        status: 'LOCKED',
        message: result.message || 'Account is temporarily locked due to excessive failed attempts',
      };
    }

    if (result.status === 'SERVICE_UNAVAILABLE') {
      return {
        status: 'ERROR',
        message: result.message || 'Authentication service temporarily unavailable. Please try again shortly.',
      };
    }

    if (result.status === 'MFA_REQUIRED') {
      // If client supplied the MFA code in this request, verify it immediately
      if (mfaCode && mfaCode.trim().length === 6 && result.userId) {
        try {
          const mfaRes = await AuthDAL.verifyMfaAndEstablishSession(
            result.userId,
            mfaCode,
            ipAddress,
            userAgent
          );

          cookieStore?.set('session_token', mfaRes.sessionToken, {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'lax',
            path: '/',
            maxAge: 24 * 60 * 60,
          });

          const ctx = await SessionResolver.resolveSession(mfaRes.sessionToken);
          cookieStore?.set('user_role', ctx.user.role, {
            path: '/',
            maxAge: 24 * 60 * 60,
          });

          return {
            status: 'AUTHENTICATED',
            userId: ctx.user.id,
            role: ctx.user.role,
          };
        } catch (mfaErr: any) {
          const msg = mfaErr?.message || 'Invalid MFA code';
          if (msg.includes('temporarily locked') || msg.includes('locked due to') || msg.includes('Too many failed')) {
            return {
              status: 'LOCKED',
              userId: result.userId,
              message: msg,
            };
          }
          return {
            status: 'MFA_REQUIRED',
            userId: result.userId,
            requiresMfa: true,
            message: msg,
          };
        }
      }

      return {
        status: 'MFA_REQUIRED',
        userId: result.userId,
        requiresMfa: true,
        message: 'MFA code required',
      };
    }

    if (result.status === 'AUTHENTICATED' && result.sessionToken) {
      cookieStore?.set('session_token', result.sessionToken, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/',
        maxAge: 24 * 60 * 60,
      });

      const ctx = await SessionResolver.resolveSession(result.sessionToken);
      cookieStore?.set('user_role', ctx.user.role, {
        path: '/',
        maxAge: 24 * 60 * 60,
      });

      return {
        status: 'AUTHENTICATED',
        userId: ctx.user.id,
        role: ctx.user.role,
      };
    }

    return {
      status: 'ERROR',
      message: 'Unexpected authentication state',
    };
  } catch (err: any) {
    return {
      status: 'ERROR',
      message: 'Authentication failed',
    };
  }
}

/**
 * Server Action: Revokes session and removes authentication cookies
 */
export async function logoutAction(): Promise<void> {
  const cookieStore = await cookies();
  const token = cookieStore.get('session_token')?.value;

  if (token) {
    try {
      const ctx = await SessionResolver.resolveSession(token);
      await AuthDAL.revokeSession(ctx.session.id, ctx.user.id);
    } catch {
      // Ignore invalid or already expired session during logout
    }
  }

  cookieStore.delete('session_token');
  cookieStore.delete('user_role');
  redirect('/login');
}

/**
 * Server Action: Resolves current session context from HTTP cookies
 */
export async function getSessionUserAction() {
  const cookieStore = await cookies();
  const token = cookieStore.get('session_token')?.value;

  if (!token) return null;

  try {
    const ctx = await SessionResolver.resolveSession(token);
    return ctx.user;
  } catch {
    return null;
  }
}
