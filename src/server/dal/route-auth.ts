import { NextRequest } from 'next/server';
import { SessionResolver } from './session-resolver';
import { SessionContext, AuthenticationError } from './types';
import { extractClientIp } from '../auth/proxy-ip';

export async function resolveRouteSession(request: Request | NextRequest): Promise<SessionContext> {
  let token: string | undefined;

  // 1. Check Authorization Bearer header
  const authHeader = request.headers.get('authorization');
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.substring(7).trim();
  }

  // 2. Check Cookie header / NextRequest cookies
  if (!token) {
    if ('cookies' in request && typeof (request as any).cookies?.get === 'function') {
      token = (request as any).cookies.get('session_token')?.value;
    } else {
      const cookieHeader = request.headers.get('cookie');
      if (cookieHeader) {
        const match = cookieHeader.match(/session_token=([^;]+)/);
        if (match) {
          token = match[1];
        }
      }
    }
  }

  if (!token) {
    throw new AuthenticationError('Unauthorized: Missing session token');
  }

  const clientIp = extractClientIp(request.headers);
  return await SessionResolver.resolveSession(token, clientIp);
}
