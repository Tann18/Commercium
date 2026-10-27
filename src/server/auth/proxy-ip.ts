/**
 * Extracts and normalizes the authoritative client IP address from HTTP request headers,
 * handling standard reverse proxies (Nginx, AWS ALB, Cloudflare).
 */
export function extractClientIp(
  headers: Headers | { get(name: string): string | null }
): string {
  // 1. Check cf-connecting-ip (Cloudflare edge-verified client IP)
  const cfIp = headers.get('cf-connecting-ip');
  if (cfIp && cfIp.trim()) {
    return normalizeIp(cfIp.trim());
  }

  // 2. Check x-real-ip (authoritative single client IP header from trusted Nginx / Envoy)
  const realIp = headers.get('x-real-ip');
  if (realIp && realIp.trim()) {
    return normalizeIp(realIp.trim());
  }

  // 3. Check x-forwarded-for (multi-hop proxy chain fallback)
  const forwarded = headers.get('x-forwarded-for');
  if (forwarded) {
    const parts = forwarded.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length > 0) {
      return normalizeIp(parts[0]);
    }
  }

  return '127.0.0.1';
}

/**
 * Normalizes IPv4-mapped IPv6 addresses (e.g. ::ffff:192.168.1.1 -> 192.168.1.1)
 */
function normalizeIp(ip: string): string {
  if (ip.startsWith('::ffff:')) {
    return ip.slice(7);
  }
  return ip;
}
