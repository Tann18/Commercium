import React from 'react';

export default function HomePage() {
  return (
    <div style={{ maxWidth: '1000px', margin: '0 auto', padding: '40px 0' }}>
      <div style={{ textAlign: 'center', marginBottom: '48px' }}>
        <h1 style={{ fontSize: '36px', fontWeight: '800', marginBottom: '16px', letterSpacing: '-0.02em' }}>
          Enterprise Competition & Event Orchestration
        </h1>
        <p style={{ fontSize: '18px', color: '#94a3b8', maxWidth: '680px', margin: '0 auto', lineHeight: '1.6' }}>
          High-concurrency collegiate event management platform with strict multi-tier RBAC, blind judge evaluation, atomic quarantine-to-accepted upload pipelines, and tamper-evident audit trails.
        </p>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '20px', marginBottom: '48px' }}>
        <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
          <h3 style={{ margin: '0 0 8px 0', color: '#38bdf8' }}>Participant Portal</h3>
          <p style={{ fontSize: '14px', color: '#94a3b8', lineHeight: '1.5' }}>
            Direct-to-S3 multi-part uploads, live authoritative deadline countdown, and historical version tracking.
          </p>
          <a href="/participant" style={{ display: 'inline-block', marginTop: '12px', color: '#38bdf8', fontSize: '14px', fontWeight: '600' }}>
            Open Portal &rarr;
          </a>
        </div>

        <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
          <h3 style={{ margin: '0 0 8px 0', color: '#818cf8' }}>Room Coordinator</h3>
          <p style={{ fontSize: '14px', color: '#94a3b8', lineHeight: '1.5' }}>
            Real-time room monitoring, submission receipt tracking, late flags, and max-2 coordinator assignment safety.
          </p>
          <a href="/coordinator" style={{ display: 'inline-block', marginTop: '12px', color: '#818cf8', fontSize: '14px', fontWeight: '600' }}>
            Manage Room &rarr;
          </a>
        </div>

        <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
          <h3 style={{ margin: '0 0 8px 0', color: '#a78bfa' }}>Blind Judge Desk</h3>
          <p style={{ fontSize: '14px', color: '#94a3b8', lineHeight: '1.5' }}>
            Double-blind evaluation sheets, criteria grading sliders, conflict-of-interest recusal, and revision history.
          </p>
          <a href="/judge" style={{ display: 'inline-block', marginTop: '12px', color: '#a78bfa', fontSize: '14px', fontWeight: '600' }}>
            Evaluate Teams &rarr;
          </a>
        </div>

        <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
          <h3 style={{ margin: '0 0 8px 0', color: '#f43f5e' }}>Admin Console</h3>
          <p style={{ fontSize: '14px', color: '#94a3b8', lineHeight: '1.5' }}>
            Round lifecycle controls, dual-control result publishing (separation of duties), and cryptographic audit chain inspection.
          </p>
          <a href="/admin" style={{ display: 'inline-block', marginTop: '12px', color: '#f43f5e', fontSize: '14px', fontWeight: '600' }}>
            Admin Console &rarr;
          </a>
        </div>
      </div>

      <div style={{ background: '#020617', padding: '28px', borderRadius: '12px', border: '1px solid #1e293b' }}>
        <h4 style={{ margin: '0 0 16px 0', fontSize: '16px', color: '#e2e8f0' }}>Verified System Invariants (PostgreSQL 16 Engine)</h4>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '12px', fontSize: '13px', color: '#94a3b8' }}>
          <div>&#10003; <strong>Two-Coordinator Limit:</strong> Serialized row-lock trigger</div>
          <div>&#10003; <strong>Cross-Room Isolation:</strong> Composite foreign keys on team & round</div>
          <div>&#10003; <strong>Version Anti-Hijack:</strong> Composite key (attemptId, submissionId)</div>
          <div>&#10003; <strong>3-Phase Upload Fence:</strong> clock_timestamp() lease verification</div>
          <div>&#10003; <strong>Two-Stage Scoring:</strong> Weighted Criteria + Trimmed Mean</div>
          <div>&#10003; <strong>Banker&apos;s Rounding:</strong> round_half_even PL/pgSQL function</div>
          <div>&#10003; <strong>Separation of Duties:</strong> verifier &ne; publisher check constraint</div>
          <div>&#10003; <strong>Tamper-Evident Chain:</strong> SHA-256 singleton head lock</div>
        </div>
      </div>
    </div>
  );
}
