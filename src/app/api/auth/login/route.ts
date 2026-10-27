import { NextRequest, NextResponse } from 'next/server';
import { AuthDAL } from '@/server/dal/auth';
import { SessionResolver } from '@/server/dal/session-resolver';
import { extractClientIp } from '@/server/auth/proxy-ip';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { username, password, mfaCode } = body;

    if (!username || !password) {
      return NextResponse.json(
        { status: 'INVALID_REQUEST', message: 'Username and password are required' },
        { status: 400 }
      );
    }

    const ipAddress = extractClientIp(request.headers);
    const userAgent = request.headers.get('user-agent') || 'HTTP Client';

    const loginResult = await AuthDAL.loginWithCredentials(username, password, ipAddress, userAgent);

    if (loginResult.status === 'INVALID_CREDENTIALS') {
      return NextResponse.json(
        { status: 'INVALID_CREDENTIALS', message: loginResult.message },
        { status: 401 }
      );
    }

    if (loginResult.status === 'LOCKED') {
      const isRateLimited = loginResult.message?.includes('Too many failed');
      return NextResponse.json(
        {
          status: isRateLimited ? 'RATE_LIMITED' : 'LOCKED',
          lockoutExpiresAt: loginResult.lockoutExpiresAt,
          message: loginResult.message,
        },
        { status: isRateLimited ? 429 : 423 }
      );
    }

    if (loginResult.status === 'SERVICE_UNAVAILABLE') {
      return NextResponse.json(
        { status: 'SERVICE_UNAVAILABLE', message: loginResult.message || 'Authentication service temporarily unavailable' },
        { status: 503 }
      );
    }

    if (loginResult.status === 'MFA_REQUIRED') {
      if (mfaCode && mfaCode.trim().length === 6 && loginResult.userId) {
        try {
          const mfaRes = await AuthDAL.verifyMfaAndEstablishSession(
            loginResult.userId,
            mfaCode,
            ipAddress,
            userAgent
          );

          const ctx = await SessionResolver.resolveSession(mfaRes.sessionToken);

          // SEC-02A: Session token is kept strictly in the secure HttpOnly cookie and NOT exposed in JSON response
          const response = NextResponse.json({
            status: 'AUTHENTICATED',
            userId: loginResult.userId,
            role: ctx.user.role,
          });

          response.cookies.set('session_token', mfaRes.sessionToken, {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'lax',
            path: '/',
            maxAge: 24 * 60 * 60,
          });

          response.cookies.set('user_role', ctx.user.role, {
            path: '/',
            maxAge: 24 * 60 * 60,
          });

          return response;
        } catch (mfaErr: any) {
          const msg = mfaErr?.message || 'Invalid MFA code';
          if (msg.includes('temporarily locked') || msg.includes('locked due to')) {
            return NextResponse.json(
              { status: 'LOCKED', message: msg },
              { status: 423 }
            );
          }
          if (msg.includes('Too many failed') || msg.includes('rate limit')) {
            return NextResponse.json(
              { status: 'RATE_LIMITED', message: msg },
              { status: 429 }
            );
          }
          return NextResponse.json(
            { status: 'MFA_REQUIRED', message: msg },
            { status: 401 }
          );
        }
      }

      return NextResponse.json({
        status: 'MFA_REQUIRED',
        userId: loginResult.userId,
        requiresMfa: true,
      });
    }

    if (loginResult.status === 'AUTHENTICATED' && loginResult.sessionToken) {
      const ctx = await SessionResolver.resolveSession(loginResult.sessionToken);

      // SEC-02A: Session token is kept strictly in the secure HttpOnly cookie and NOT exposed in JSON response
      const response = NextResponse.json({
        status: 'AUTHENTICATED',
        userId: loginResult.userId,
        role: ctx.user.role,
      });

      response.cookies.set('session_token', loginResult.sessionToken, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/',
        maxAge: 24 * 60 * 60,
      });

      response.cookies.set('user_role', ctx.user.role, {
        path: '/',
        maxAge: 24 * 60 * 60,
      });

      return response;
    }

    return NextResponse.json({ status: 'ERROR', message: 'Authentication failed' }, { status: 500 });
  } catch (err: any) {
    return NextResponse.json(
      { status: 'ERROR', message: 'Authentication failed' },
      { status: 500 }
    );
  }
}
