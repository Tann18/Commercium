import { NextRequest } from 'next/server';
import { SessionResolver } from './session-resolver';
import { SessionContext, AuthenticationError } from './types';
import { extractClientIp } from '../auth/proxy-ip';
import {
  inferPortalRolesFromPath,
  resolveTokenFromCookieGetter,
} from '../auth/portal-cookies';

function parseCookieHeader(cookieHeader: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) result[key] = val;
  }
  return result;
}

export async function resolveRouteSession(request: Request | NextRequest): Promise<SessionContext> {
  let token: string | undefined;

  // 1. Check Authorization Bearer header
  const authHeader = request.headers.get('authorization');
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.substring(7).trim();
  }

  // 2. Check Cookie header / NextRequest cookies (prefer role-scoped portal cookie)
  if (!token) {
    const urlRoles = inferPortalRolesFromPath(request.url);
    const refererRoles =
      urlRoles.length > 0 ? urlRoles : inferPortalRolesFromPath(request.headers.get('referer'));

    if ('cookies' in request && typeof (request as any).cookies?.get === 'function') {
      token = resolveTokenFromCookieGetter(
        (name) => (request as any).cookies.get(name)?.value,
        refererRoles
      );
    } else {
      const cookieHeader = request.headers.get('cookie');
      if (cookieHeader) {
        const parsed = parseCookieHeader(cookieHeader);
        token = resolveTokenFromCookieGetter((name) => parsed[name], refererRoles);
      }
    }
  }

  if (!token) {
    throw new AuthenticationError('Unauthorized: Missing session token');
  }

  const clientIp = extractClientIp(request.headers);
  return await SessionResolver.resolveSession(token, clientIp);
}
