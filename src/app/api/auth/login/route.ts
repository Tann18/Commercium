import { NextRequest, NextResponse } from 'next/server';
import { AuthDAL } from '@/server/dal/auth';
import { SessionResolver } from '@/server/dal/session-resolver';
import { extractClientIp } from '@/server/auth/proxy-ip';
import { getRoleSessionCookieName } from '@/server/auth/portal-cookies';

export async function POST(request: NextRequest) {
  try {
    const { username, password, mfaCode, verificationCode, replaceExistingSession } = await request.json();
    if (typeof username !== 'string' || !username || typeof password !== 'string' || !password) {
      return NextResponse.json(
        { status: 'INVALID_REQUEST', message: 'Username and password are required' },
        { status: 400 }
      );
    }

    const ipAddress = extractClientIp(request.headers);
    const userAgent = request.headers.get('user-agent') || 'HTTP Client';
    const { sessionToken, ...result } = await AuthDAL.loginWithCredentials(
      username,
      password,
      ipAddress,
      userAgent,
      mfaCode,
      verificationCode,
      replaceExistingSession === true
    );

    if (result.status !== 'AUTHENTICATED' || !sessionToken) {
      switch (result.status) {
        case 'MFA_REQUIRED':
        case 'VERIFICATION_REQUIRED':
          return NextResponse.json(result);
        case 'ACTIVE_SESSION_EXISTS':
          return NextResponse.json(result, { status: 409 });
        case 'LOCKED':
          if (result.message?.includes('Too many failed')) {
            return NextResponse.json({ ...result, status: 'RATE_LIMITED' }, { status: 429 });
          }
          return NextResponse.json(result, { status: 423 });
        case 'RATE_LIMITED':
          return NextResponse.json(result, { status: 429 });
        case 'SERVICE_UNAVAILABLE':
          return NextResponse.json({
            ...result,
            message: result.message || 'Authentication service temporarily unavailable',
          }, { status: 503 });
        case 'MFA_FAILED':
          return NextResponse.json({ ...result, status: 'MFA_REQUIRED' }, { status: 401 });
        default:
          return NextResponse.json(result, { status: 401 });
      }
    }

    const { user } = await SessionResolver.resolveSession(sessionToken);
    const response = NextResponse.json({ ...result, role: user.role });
    const cookieOpts = {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax' as const,
      path: '/',
      maxAge: 24 * 60 * 60,
    };
    response.cookies.set(getRoleSessionCookieName(user.role), sessionToken, cookieOpts);
    response.cookies.set('session_token', sessionToken, cookieOpts);
    response.cookies.set('user_role', user.role, { path: '/', maxAge: 24 * 60 * 60 });
    return response;
  } catch {
    return NextResponse.json({ status: 'ERROR', message: 'Authentication failed' }, { status: 500 });
  }
}
