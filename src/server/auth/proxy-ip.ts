import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

export type TrustedProxyType = 'cloudflare' | 'nginx' | 'reverse_proxy' | 'alb' | 'direct' | 'none' | 'auto';

export interface ProxyIpOptions {
  trustedProxyType?: TrustedProxyType;
  trustedProxySecret?: string;
}

export function isValidIp(candidate: string): boolean {
  return typeof candidate === 'string' && isIP(candidate.trim()) !== 0;
}

function verifiedOrigin(headers: Pick<Headers, 'get'>, secret?: string): boolean {
  const provided = headers.get('x-origin-verify') || headers.get('x-origin-secret');
  if (!secret || !provided) return false;
  const expected = Buffer.from(secret);
  const actual = Buffer.from(provided);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * A trusted ingress must overwrite the origin verification header and the client IP headers
 * used by its topology. Requests without a verified ingress use the local fallback.
 */
export function extractClientIp(headers: Pick<Headers, 'get'>, options?: ProxyIpOptions): string {
  const topology = options?.trustedProxyType || (process.env.TRUSTED_PROXY_TYPE || 'auto').toLowerCase();
  const secret = options?.trustedProxySecret ?? process.env.TRUSTED_PROXY_SECRET?.trim();
  if (!verifiedOrigin(headers, secret)) return '127.0.0.1';

  const cfIp = headers.get('cf-connecting-ip');
  const realIp = headers.get('x-real-ip');
  const forwardedIp = headers.get('x-forwarded-for')?.split(',', 1)[0];

  let candidates: Array<string | null | undefined>;
  switch (topology) {
    case 'cloudflare':
      candidates = [cfIp];
      break;
    case 'nginx':
    case 'reverse_proxy':
    case 'alb':
      candidates = [realIp, forwardedIp];
      break;
    case 'auto':
      candidates = [cfIp, realIp, forwardedIp];
      break;
    default:
      return '127.0.0.1';
  }

  for (const candidate of candidates) {
    const ip = normalizeIp(candidate?.trim() || '');
    if (isValidIp(ip)) return ip;
  }
  return '127.0.0.1';
}

export function normalizeIp(ip: string): string {
  const trimmed = ip.trim();
  if (trimmed.toLowerCase().startsWith('::ffff:') && isIP(trimmed.slice(7)) === 4) {
    return trimmed.slice(7);
  }
  return trimmed;
}
