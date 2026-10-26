import http from 'http';

const UPSTREAMS = (process.env.UPSTREAMS || 'http://127.0.0.1:3006,http://127.0.0.1:3007')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const PORT = parseInt(process.env.PROXY_PORT || '3005', 10);

const httpAgents = UPSTREAMS.map(
  () =>
    new http.Agent({
      keepAlive: true,
      maxSockets: 500,
      keepAliveMsecs: 10000,
    })
);

let counter = 0;

const server = http.createServer((req, res) => {
  const index = counter++ % UPSTREAMS.length;
  const upstreamUrl = new URL(UPSTREAMS[index]);
  const agent = httpAgents[index];

  const headers = { ...req.headers };
  headers.host = upstreamUrl.host;
  headers['x-forwarded-for'] = req.socket.remoteAddress;
  headers['x-forwarded-proto'] = 'http';
  headers['x-forwarded-host'] = req.headers.host || `localhost:${PORT}`;

  const proxyReq = http.request(
    {
      hostname: upstreamUrl.hostname,
      port: upstreamUrl.port,
      path: req.url,
      method: req.method,
      headers,
      agent,
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode || 500, proxyRes.headers);
      proxyRes.pipe(res);
    }
  );

  proxyReq.on('error', (err) => {
    console.error(`[Proxy] Error forwarding to ${UPSTREAMS[index]}:`, err.message);
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Bad Gateway', message: err.message }));
    }
  });

  req.pipe(proxyReq);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[Proxy] Multi-instance load balancer listening on http://127.0.0.1:${PORT}`);
  console.log(`[Proxy] Upstream workers: ${UPSTREAMS.join(', ')}`);
});

process.on('SIGINT', () => {
  server.close(() => process.exit(0));
});
process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
});
