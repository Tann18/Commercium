import { cookies, headers } from 'next/headers';
import { Role } from '@prisma/client';
import {
  inferPortalRolesFromPath,
  resolveTokenFromCookieGetter,
} from './portal-cookies';

export async function getActionSessionToken(
  preferredRoles?: Role[]
): Promise<string | undefined> {
  const cookieStore = await cookies();
  let roles = preferredRoles ?? [];

  if (roles.length === 0) {
    try {
      const headerList = await headers();
      roles = inferPortalRolesFromPath(headerList.get('referer'));
    } catch {
      // Ignore when headers() is unavailable
    }
  }

  return resolveTokenFromCookieGetter(
    (name) => cookieStore.get(name)?.value,
    roles
  );
}
