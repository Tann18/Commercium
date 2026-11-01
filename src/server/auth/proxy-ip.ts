/**
 * Supported trusted-proxy deployment topologies
 */
export type TrustedProxyType = 'cloudflare' | 'nginx' | 'reverse_proxy' | 'alb' | 'direct' | 'none' | 'auto';

export interface ProxyIpOptions {
  trustedProxyType?: TrustedProxyType;
  trustedProxySecret?: string;
}

/**
 * Validates whether a candidate string is a syntactically valid IPv4 or IPv6 address.
 * Prevents header injection, SQL tokens, command characters, or whitespace corruption.
 */
export function isValidIp(candidate: string): boolean {
  if (!candidate || typeof candidate !== 'string') return false;
  const trimmed = candidate.trim();
  if (trimmed.length === 0 || trimmed.length > 45) return false;

  // IPv4 format check: 4 octets, 0-255 each
  const ipv4Regex = /^(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$/;
  if (ipv4Regex.test(trimmed)) return true;

  // IPv6 check: 16-bit blocks separated by colons with optional compression
  const ipv6Regex = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:))$/;
  return ipv6Regex.test(trimmed);
}

/**
 * Extracts and normalizes the authoritative client IP address from HTTP request headers.
 *
 * Verifiable Origin-Access & Trusted Proxy Model:
 * 1. If TRUSTED_PROXY_SECRET is configured, requests must supply a matching 'x-origin-verify'
 *    or 'x-origin-secret' header. Direct origin connections failing this check are treated as
 *    untrusted and return '127.0.0.1'.
 * 2. If topology is 'direct' or 'none', all proxy headers are untrusted (direct origin access).
 * 3. If topology is 'cloudflare', only 'cf-connecting-ip' is trusted.
 * 4. If topology is 'nginx' / 'reverse_proxy' / 'alb', 'x-real-ip' and 'x-forwarded-for' are trusted.
 * 5. If topology is 'auto' (default), precedence is 'cf-connecting-ip' -> 'x-real-ip' -> 'x-forwarded-for'.
 * 6. Extracted IP is strictly validated against IPv4/IPv6 syntax to eliminate header injection.
 */
export function extractClientIp(
  headers: Headers | { get(name: string): string | null },
  options?: ProxyIpOptions
): string {
  const envProxyType = (process.env.TRUSTED_PROXY_TYPE || process.env.TRUST_PROXY || 'auto').toLowerCase() as TrustedProxyType;
  const proxyType = options?.trustedProxyType || envProxyType;
  const trustedSecret = options?.trustedProxySecret || process.env.TRUSTED_PROXY_SECRET?.trim();

  // 1. Direct-origin validation: if an origin secret is enforced, reject proxy headers on mismatch
  if (trustedSecret && trustedSecret.length > 0) {
    const originVerify = headers.get('x-origin-verify') || headers.get('x-origin-secret');
    if (!originVerify || originVerify !== trustedSecret) {
      return '127.0.0.1';
    }
  }

  // 2. Direct origin access topology: client connects directly without trusted reverse proxy
  if (proxyType === 'direct' || proxyType === 'none') {
    return '127.0.0.1';
  }

  // 3. Cloudflare-only topology
  if (proxyType === 'cloudflare') {
    const cfIp = headers.get('cf-connecting-ip');
    if (cfIp) {
      const normalized = normalizeIp(cfIp.trim());
      if (isValidIp(normalized)) return normalized;
    }
    return '127.0.0.1';
  }

  // 4. Nginx / Reverse Proxy / ALB topology
  if (proxyType === 'nginx' || proxyType === 'reverse_proxy' || proxyType === 'alb') {
    const realIp = headers.get('x-real-ip');
    if (realIp) {
      const normalized = normalizeIp(realIp.trim());
      if (isValidIp(normalized)) return normalized;
    }
    const forwarded = headers.get('x-forwarded-for');
    if (forwarded) {
      const parts = forwarded.split(',').map((p) => normalizeIp(p.trim())).filter(Boolean);
      for (const part of parts) {
        if (isValidIp(part)) return part;
      }
    }
    return '127.0.0.1';
  }

  // 5. Default / Auto topology with strict header precedence & validation
  // Precedence A: Cloudflare edge-verified client IP
  const cfIp = headers.get('cf-connecting-ip');
  if (cfIp) {
    const normalized = normalizeIp(cfIp.trim());
    if (isValidIp(normalized)) return normalized;
  }

  // Precedence B: Authoritative single client IP header from trusted Nginx / Envoy
  const realIp = headers.get('x-real-ip');
  if (realIp) {
    const normalized = normalizeIp(realIp.trim());
    if (isValidIp(normalized)) return normalized;
  }

  // Precedence C: Multi-hop proxy chain fallback
  const forwarded = headers.get('x-forwarded-for');
  if (forwarded) {
    const parts = forwarded.split(',').map((p) => normalizeIp(p.trim())).filter(Boolean);
    for (const part of parts) {
      if (isValidIp(part)) return part;
    }
  }

  return '127.0.0.1';
}

/**
 * Normalizes IPv4-mapped IPv6 addresses (e.g. ::ffff:192.168.1.1 -> 192.168.1.1)
 */
export function normalizeIp(ip: string): string {
  const trimmed = ip.trim();
  if (trimmed.startsWith('::ffff:')) {
    return trimmed.slice(7);
  }
  return trimmed;
}
