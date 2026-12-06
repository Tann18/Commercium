function uploadOrigin() {
  if (!process.env.S3_ENDPOINT) return '';
  const endpoint = new URL(process.env.S3_ENDPOINT);
  if (endpoint.protocol !== 'https:' && endpoint.protocol !== 'http:') {
    throw new Error('S3_ENDPOINT must use HTTP or HTTPS');
  }
  if (process.env.S3_FORCE_PATH_STYLE === 'false') {
    const bucket = process.env.S3_QUARANTINE_BUCKET || 'commercium-quarantine';
    if (!/^[a-z0-9][a-z0-9.-]*[a-z0-9]$/.test(bucket)) {
      throw new Error('S3_QUARANTINE_BUCKET must be a valid bucket name for virtual-hosted uploads');
    }
    endpoint.hostname = `${bucket}.${endpoint.hostname}`;
  }
  return ` ${endpoint.origin}`;
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  productionBrowserSourceMaps: false,
  serverExternalPackages: ['@prisma/client', '@node-rs/argon2'],
  experimental: {
    serverActions: {
      bodySizeLimit: '60mb',
    },
  },
  async headers() {
    const storageOrigin = uploadOrigin();
    const scriptSrc =
      process.env.NODE_ENV === 'production'
        ? "script-src 'self' 'unsafe-inline'"
        : "script-src 'self' 'unsafe-eval' 'unsafe-inline'";
    return [
      {
        source: '/(.*)',
        headers: [
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'X-Frame-Options',
            value: 'DENY',
          },
          {
            key: 'X-XSS-Protection',
            value: '1; mode=block',
          },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin',
          },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=()',
          },
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=63072000; includeSubDomains; preload',
          },
          {
            key: 'Content-Security-Policy',
            value: `default-src 'self'; ${scriptSrc}; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob:; font-src 'self' https://fonts.gstatic.com; connect-src 'self'${storageOrigin}; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none';`,
          },
        ],
      },
    ];
  },
};

export default nextConfig;
