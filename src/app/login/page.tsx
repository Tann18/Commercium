'use client';

import React, { useState } from 'react';

export default function LoginPage() {
  const [username, setUsername] = useState('admin@commercium.io');
  const [password, setPassword] = useState('Password123!');
  const [mfaCode, setMfaCode] = useState('');
  const [requiresMfa, setRequiresMfa] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleQuickSelect = (roleUser: string) => {
    setUsername(roleUser);
    setPassword('Password123!');
    setRequiresMfa(false);
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, mfaCode: requiresMfa ? mfaCode : undefined }),
      });

      const data = await res.json();
      if (!res.ok || data.status === 'INVALID_CREDENTIALS' || data.status === 'LOCKED') {
        setError(data.message || 'Authentication failed');
        setLoading(false);
        return;
      }

      if (data.status === 'MFA_REQUIRED') {
        setRequiresMfa(true);
        setLoading(false);
        return;
      }

      // Redirect based on role or fallback
      const target = username.includes('admin')
        ? '/admin'
        : username.includes('coord')
        ? '/coordinator'
        : username.includes('judge')
        ? '/judge'
        : '/participant';

      window.location.href = target;
    } catch (err: any) {
      setError(err.message || 'Network error occurred');
      setLoading(false);
    }
  };

  return (
    <div style={{ maxWidth: '440px', margin: '60px auto', background: '#1e293b', padding: '32px', borderRadius: '12px', border: '1px solid #334155' }}>
      <h2 style={{ margin: '0 0 8px 0', fontSize: '24px', fontWeight: 'bold' }}>Sign In to Commercium</h2>
      <p style={{ margin: '0 0 24px 0', fontSize: '14px', color: '#94a3b8' }}>
        Enter institutional credentials or select a pre-seeded testing profile.
      </p>

      {error && (
        <div style={{ background: '#7f1d1d', border: '1px solid #991b1b', color: '#fecaca', padding: '12px', borderRadius: '6px', fontSize: '13px', marginBottom: '20px' }}>
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit}>
        <div style={{ marginBottom: '16px' }}>
          <label style={{ display: 'block', fontSize: '13px', marginBottom: '6px', color: '#cbd5e1' }}>Institutional Username / Email</label>
          <input
            type="text"
            required
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            style={{ width: '100%', boxSizing: 'border-box', padding: '10px 12px', borderRadius: '6px', border: '1px solid #475569', backgroundColor: '#0f172a', color: '#f8fafc', fontSize: '14px' }}
          />
        </div>

        <div style={{ marginBottom: '20px' }}>
          <label style={{ display: 'block', fontSize: '13px', marginBottom: '6px', color: '#cbd5e1' }}>Password</label>
          <input
            type="password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            style={{ width: '100%', boxSizing: 'border-box', padding: '10px 12px', borderRadius: '6px', border: '1px solid #475569', backgroundColor: '#0f172a', color: '#f8fafc', fontSize: '14px' }}
          />
        </div>

        {requiresMfa && (
          <div style={{ marginBottom: '20px', background: '#020617', padding: '16px', borderRadius: '8px', border: '1px solid #38bdf8' }}>
            <label style={{ display: 'block', fontSize: '13px', marginBottom: '6px', color: '#38bdf8', fontWeight: 'bold' }}>
              6-Digit Authenticator Code (TOTP)
            </label>
            <input
              type="text"
              maxLength={6}
              autoFocus
              placeholder="123456"
              value={mfaCode}
              onChange={(e) => setMfaCode(e.target.value)}
              style={{ width: '100%', boxSizing: 'border-box', padding: '10px 12px', borderRadius: '6px', border: '1px solid #38bdf8', backgroundColor: '#0f172a', color: '#f8fafc', fontSize: '18px', letterSpacing: '4px', textAlign: 'center' }}
            />
          </div>
        )}

        <button
          type="submit"
          disabled={loading}
          style={{ width: '100%', padding: '12px', borderRadius: '6px', border: 'none', background: '#38bdf8', color: '#0f172a', fontWeight: 'bold', fontSize: '15px', cursor: 'pointer' }}
        >
          {loading ? 'Authenticating...' : requiresMfa ? 'Verify MFA Code' : 'Sign In'}
        </button>
      </form>

      <div style={{ marginTop: '28px', paddingTop: '20px', borderTop: '1px solid #334155' }}>
        <p style={{ fontSize: '12px', color: '#94a3b8', margin: '0 0 10px 0', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
          Quick Demo Credentials
        </p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
          <button
            type="button"
            onClick={() => handleQuickSelect('admin@commercium.io')}
            style={{ fontSize: '12px', padding: '6px 10px', borderRadius: '4px', background: '#334155', color: '#f8fafc', border: 'none', cursor: 'pointer' }}
          >
            Admin
          </button>
          <button
            type="button"
            onClick={() => handleQuickSelect('coord1@commercium.io')}
            style={{ fontSize: '12px', padding: '6px 10px', borderRadius: '4px', background: '#334155', color: '#f8fafc', border: 'none', cursor: 'pointer' }}
          >
            Coordinator
          </button>
          <button
            type="button"
            onClick={() => handleQuickSelect('judge1@commercium.io')}
            style={{ fontSize: '12px', padding: '6px 10px', borderRadius: '4px', background: '#334155', color: '#f8fafc', border: 'none', cursor: 'pointer' }}
          >
            Judge
          </button>
          <button
            type="button"
            onClick={() => handleQuickSelect('lead_team-a01@commercium.io')}
            style={{ fontSize: '12px', padding: '6px 10px', borderRadius: '4px', background: '#334155', color: '#f8fafc', border: 'none', cursor: 'pointer' }}
          >
            Participant
          </button>
        </div>
      </div>
    </div>
  );
}
