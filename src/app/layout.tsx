import React from 'react';

export const metadata = {
  title: 'Commercium Integrated Event Management Software',
  description: 'High-concurrency competition platform with blind judging, two-stage scoring, and resilient S3 uploads.',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
      </head>
      <body style={{ margin: 0, fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif', backgroundColor: '#0f172a', color: '#f8fafc' }}>
        <header style={{ borderBottom: '1px solid #1e293b', padding: '16px 24px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', backgroundColor: '#0f172a' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <span style={{ fontSize: '20px', fontWeight: 'bold', background: 'linear-gradient(to right, #38bdf8, #818cf8)', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent' }}>
              COMMERCIUM
            </span>
            <span style={{ fontSize: '12px', background: '#334155', padding: '2px 8px', borderRadius: '4px', color: '#cbd5e1' }}>
              v2.0 Hardened
            </span>
          </div>
          <nav style={{ display: 'flex', gap: '16px', fontSize: '14px' }}>
            <a href="/" style={{ color: '#94a3b8', textDecoration: 'none' }}>Overview</a>
            <a href="/participant" style={{ color: '#94a3b8', textDecoration: 'none' }}>Participant</a>
            <a href="/coordinator" style={{ color: '#94a3b8', textDecoration: 'none' }}>Coordinator</a>
            <a href="/judge" style={{ color: '#94a3b8', textDecoration: 'none' }}>Judge</a>
            <a href="/admin" style={{ color: '#94a3b8', textDecoration: 'none' }}>Admin</a>
            <a href="/login" style={{ color: '#38bdf8', textDecoration: 'none', fontWeight: '500' }}>Sign In</a>
          </nav>
        </header>
        <main style={{ minHeight: 'calc(100vh - 70px)', padding: '24px' }}>
          {children}
        </main>
      </body>
    </html>
  );
}
