import { NextRequest, NextResponse } from 'next/server';
import { AuthDAL } from '@/server/dal/auth';
import { SessionResolver } from '@/server/dal/session-resolver';
import { ParticipantVerificationDAL } from '@/server/dal/participant-verification';
import { extractClientIp } from '@/server/auth/proxy-ip';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { username, password, mfaCode, verificationCode } = body;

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

      // Check for participant desk verification
      if (ctx.user.role === 'PARTICIPANT') {
        if (verificationCode && verificationCode.trim().length === 6) {
          try {
            await ParticipantVerificationDAL.verifyCodeAndLogin(
              ctx.user.id,
              verificationCode,
              ipAddress,
              userAgent
            );
          } catch (codeErr: any) {
            return NextResponse.json(
              { status: 'VERIFICATION_FAILED', message: codeErr.message || 'Invalid desk verification code' },
              { status: 401 }
            );
          }
        } else {
          try {
            const deskInfo = await ParticipantVerificationDAL.requestDeskCode(ctx.user.id, ipAddress);
            return NextResponse.json({
              status: 'VERIFICATION_REQUIRED',
              userId: ctx.user.id,
              username: ctx.user.username,
              roomName: deskInfo.roomName,
              expiresAtUtc: deskInfo.expiresAtUtc,
              message: 'Coordinator desk verification required. Please check with your room coordinator to receive your 6-digit access code.',
            });
          } catch (deskErr: any) {
            // If participant is not yet assigned to a team/room, allow normal session or report gracefully
            console.warn('Participant desk check-in notice:', deskErr.message);
          }
        }
      }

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
