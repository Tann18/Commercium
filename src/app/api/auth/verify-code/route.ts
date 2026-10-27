import { NextRequest, NextResponse } from 'next/server';
import { ParticipantVerificationDAL } from '@/server/dal/participant-verification';
import { SessionResolver } from '@/server/dal/session-resolver';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { userId, code } = body;

    if (!userId || !code) {
      return NextResponse.json(
        { status: 'INVALID_REQUEST', message: 'User ID and verification code are required' },
        { status: 400 }
      );
    }

    const forwarded = request.headers.get('x-forwarded-for');
    const trustProxy = process.env.TRUST_PROXY === 'true' || process.env.NODE_ENV === 'production';
    let ipAddress = '127.0.0.1';
    if (trustProxy && forwarded) {
      const parts = forwarded.split(',').map((p) => p.trim()).filter(Boolean);
      if (parts.length > 0) ipAddress = parts[0];
    } else if (forwarded) {
      ipAddress = forwarded.split(',')[0].trim();
    }
    const userAgent = request.headers.get('user-agent') || 'HTTP Client';

    const result = await ParticipantVerificationDAL.verifyCodeAndLogin(userId, code, ipAddress, userAgent);

    const ctx = await SessionResolver.resolveSession(result.sessionToken);

    const response = NextResponse.json({
      status: 'AUTHENTICATED',
      userId,
      role: ctx.user.role,
    });

    response.cookies.set('session_token', result.sessionToken, {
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
  } catch (err: any) {
    const msg = err?.message || 'Verification failed';
    return NextResponse.json(
      { status: 'ERROR', message: msg },
      { status: 401 }
    );
  }
}
