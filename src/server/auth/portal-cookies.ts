import { Role } from '@prisma/client';

export const LEGACY_SESSION_COOKIE = 'session_token';

export function getRoleSessionCookieName(role: Role): string {
  return `session_token_${role}`;
}

export function inferPortalRolesFromPath(pathOrUrl: string | null | undefined): Role[] {
  if (!pathOrUrl) return [];

  let pathname = pathOrUrl;
  try {
    if (pathOrUrl.startsWith('http://') || pathOrUrl.startsWith('https://')) {
      pathname = new URL(pathOrUrl).pathname;
    }
  } catch {
    // Use raw string if URL parsing fails
  }

  if (pathname.startsWith('/participant') || pathname.startsWith('/api/participant')) {
    return [Role.PARTICIPANT, Role.ADMIN];
  }
  if (pathname.startsWith('/coordinator') || pathname.startsWith('/api/coordinator')) {
    return [Role.COORDINATOR, Role.ADMIN];
  }
  if (pathname.startsWith('/judge') || pathname.startsWith('/api/judge')) {
    return [Role.JUDGE, Role.ADMIN];
  }
  if (pathname.startsWith('/admin') || pathname.startsWith('/api/admin')) {
    return [Role.ADMIN];
  }

  return [];
}

export function resolveTokenFromCookieGetter(
  getCookie: (name: string) => string | undefined,
  preferredRoles: Role[] = []
): string | undefined {
  for (const role of preferredRoles) {
    const roleToken = getCookie(getRoleSessionCookieName(role));
    if (roleToken && roleToken.trim() !== '') {
      return roleToken;
    }
  }

  const legacyToken = getCookie(LEGACY_SESSION_COOKIE);
  if (legacyToken && legacyToken.trim() !== '') {
    return legacyToken;
  }

  return undefined;
}
