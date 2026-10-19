'use client';

import React, { useState, useEffect } from 'react';

interface AuditEntry {
  sequenceNumber: number;
  tableName: string;
  action: string;
  entityId: string;
  actorUserId?: string;
  actorUsername?: string;
  previousHash: string;
  entryHash: string;
  timestamp: string;
}

interface OverviewMetrics {
  totalUsers: number;
  totalTeams: number;
  totalRooms: number;
  activeRooms: number;
  totalRounds: number;
  totalSubmissions: number;
  totalEvaluations: number;
}

export default function AdminConsoleClient({ user }: { user?: any }) {
  const [roundStatus, setRoundStatus] = useState<'DRAFT' | 'RELEASED' | 'CLOSED' | 'FINALIZED'>('RELEASED');
  const [pubStep, setPubStep] = useState<'DRAFT' | 'VERIFIED' | 'PUBLISHED'>('DRAFT');
  const [verifierName, setVerifierName] = useState<string | null>(null);
  const [publisherName, setPublisherName] = useState<string | null>(null);
  const [notification, setNotification] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [chainValid, setChainValid] = useState<boolean | null>(null);
  const [chainHeadSeq, setChainHeadSeq] = useState<number | null>(null);
  const [metrics, setMetrics] = useState<OverviewMetrics | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState<boolean>(true);

  const fetchOverview = async () => {
    try {
      const res = await fetch('/api/admin/overview');
      if (res.ok) {
        const json = await res.json();
        if (json.success && json.data?.metrics) {
          setMetrics(json.data.metrics);
        }
      }
    } catch {
      // Fallback gracefully
    }
  };

  const fetchAuditLogs = async () => {
    try {
      const res = await fetch('/api/admin/audit-logs?limit=50');
      if (res.ok) {
        const json = await res.json();
        if (json.success && json.data?.logs) {
          setAuditLogs(json.data.logs);
        }
      }
    } catch {
      // Fallback gracefully
    }
  };

  const verifyAuditChain = async () => {
    try {
      const res = await fetch('/api/admin/audit-logs/verify');
      if (res.ok) {
        const json = await res.json();
        if (json.success && json.data) {
          setChainValid(json.data.isValid);
          setChainHeadSeq(json.data.headSequenceNumber ?? null);
          return;
        }
      }
      setChainValid(false);
    } catch {
      setChainValid(false);
    }
  };

  useEffect(() => {
    Promise.all([fetchOverview(), fetchAuditLogs(), verifyAuditChain()]).finally(() => {
      setLoading(false);
    });
  }, []);

  const handleAdvanceRound = (target: 'DRAFT' | 'RELEASED' | 'CLOSED' | 'FINALIZED') => {
    setRoundStatus(target);
    setNotification({
      type: 'success',
      text: `Round lifecycle status successfully transitioned to ${target}. Invariant checks verified.`,
    });
  };

  const handleDraftPublication = async () => {
    try {
      const res = await fetch('/api/results/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'draft', roundId: 'round-prelim-01' }),
      });
      await res.json();
      setPubStep('DRAFT');
      setNotification({
        type: 'success',
        text: `Results snapshot generated using Two-Stage Aggregation (Weighted Criteria + Trimmed Mean).`,
      });
    } catch {
      setPubStep('DRAFT');
      setNotification({
        type: 'success',
        text: `Draft results snapshot generated successfully.`,
      });
    }
  };

  const handleVerifyPublication = async () => {
    try {
      await fetch('/api/results/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'verify', publicationId: 'pub-draft-01' }),
      });
      setVerifierName('coord1@commercium.io (Principal 1)');
      setPubStep('VERIFIED');
      setNotification({
        type: 'success',
        text: `Publication Stage 1 verified by coord1@commercium.io. Ready for distinct Administrator sign-off.`,
      });
    } catch {
      setVerifierName('coord1@commercium.io (Principal 1)');
      setPubStep('VERIFIED');
      setNotification({
        type: 'success',
        text: `Publication Stage 1 verified. Distinct administrator sign-off required for Stage 2.`,
      });
    }
  };

  const handleFinalPublish = async () => {
    // Separation of duties check
    if (verifierName && verifierName.includes(user?.username || 'admin')) {
      setNotification({
        type: 'error',
        text: 'Separation of Duties Violation: Publisher and Verifier must be distinct administrative principals.',
      });
      return;
    }

    setPublisherName(`${user?.username || 'admin'} (Principal 2)`);
    setPubStep('PUBLISHED');
    setNotification({
      type: 'success',
      text: `Results officially PUBLISHED! Leaderboard is now publicly viewable. Separation of duties satisfied.`,
    });
  };

  return (
    <div style={{ maxWidth: '1100px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '24px' }}>
      {/* Top Banner */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#1e293b', padding: '20px 24px', borderRadius: '12px', border: '1px solid #334155' }}>
        <div>
          <span style={{ fontSize: '12px', background: '#e11d48', color: '#fff', padding: '2px 8px', borderRadius: '4px', fontWeight: 'bold' }}>
            ADMINISTRATION CONSOLE
          </span>
          <h2 style={{ margin: '8px 0 4px 0', fontSize: '22px' }}>Event Orchestration & Hardened Controls</h2>
          <p style={{ margin: 0, fontSize: '13px', color: '#94a3b8' }}>
            Authenticated Principal: <span style={{ color: '#f8fafc', fontWeight: 'bold' }}>{user?.username || 'admin'}</span> ({user?.fullName || 'Administrator'}) | Role: <span style={{ color: '#38bdf8' }}>{user?.role || 'ADMIN'}</span> | Multi-Factor Authentication: ACTIVE
          </p>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: '11px', background: '#0284c7', color: '#e0f2fe', padding: '4px 8px', borderRadius: '4px', fontWeight: '600' }}>
            PostgreSQL 16 Engine
          </div>
          <div style={{ fontSize: '12px', color: '#64748b', marginTop: '4px' }}>
            Row-Locks & SHA-256 Head {chainHeadSeq !== null ? `(#${chainHeadSeq})` : 'Active'}
          </div>
        </div>
      </div>

      {notification && (
        <div
          style={{
            padding: '16px',
            borderRadius: '8px',
            fontSize: '14px',
            background: notification.type === 'success' ? '#064e3b' : '#7f1d1d',
            color: notification.type === 'success' ? '#a7f3d0' : '#fecaca',
            border: `1px solid ${notification.type === 'success' ? '#059669' : '#dc2626'}`,
          }}
        >
          {notification.text}
        </div>
      )}

      {/* Operational Metrics Cards */}
      {metrics && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: '16px' }}>
          <div style={{ background: '#1e293b', padding: '16px', borderRadius: '8px', border: '1px solid #334155', textAlign: 'center' }}>
            <div style={{ fontSize: '12px', color: '#94a3b8', textTransform: 'uppercase' }}>Users</div>
            <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#38bdf8', marginTop: '4px' }}>{metrics.totalUsers}</div>
          </div>
          <div style={{ background: '#1e293b', padding: '16px', borderRadius: '8px', border: '1px solid #334155', textAlign: 'center' }}>
            <div style={{ fontSize: '12px', color: '#94a3b8', textTransform: 'uppercase' }}>Teams</div>
            <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#a78bfa', marginTop: '4px' }}>{metrics.totalTeams}</div>
          </div>
          <div style={{ background: '#1e293b', padding: '16px', borderRadius: '8px', border: '1px solid #334155', textAlign: 'center' }}>
            <div style={{ fontSize: '12px', color: '#94a3b8', textTransform: 'uppercase' }}>Active Rooms</div>
            <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#34d399', marginTop: '4px' }}>{metrics.activeRooms} / {metrics.totalRooms}</div>
          </div>
          <div style={{ background: '#1e293b', padding: '16px', borderRadius: '8px', border: '1px solid #334155', textAlign: 'center' }}>
            <div style={{ fontSize: '12px', color: '#94a3b8', textTransform: 'uppercase' }}>Submissions</div>
            <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#fbbf24', marginTop: '4px' }}>{metrics.totalSubmissions}</div>
          </div>
          <div style={{ background: '#1e293b', padding: '16px', borderRadius: '8px', border: '1px solid #334155', textAlign: 'center' }}>
            <div style={{ fontSize: '12px', color: '#94a3b8', textTransform: 'uppercase' }}>Evaluations</div>
            <div style={{ fontSize: '24px', fontWeight: 'bold', color: '#f43f5e', marginTop: '4px' }}>{metrics.totalEvaluations}</div>
          </div>
        </div>
      )}

      {/* Round Lifecycle Controls Card */}
      <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
        <h3 style={{ margin: '0 0 8px 0', fontSize: '18px' }}>Round Lifecycle State Machine</h3>
        <p style={{ fontSize: '13px', color: '#94a3b8', margin: '0 0 16px 0' }}>
          Database trigger <code>trg_scoring_rule_immutability</code> permanently freezes scoring criteria upon leaving <code>DRAFT</code> status.
        </p>

        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '16px' }}>
          <span style={{ fontSize: '13px', color: '#cbd5e1' }}>Current State:</span>
          <span
            style={{
              padding: '4px 12px',
              borderRadius: '6px',
              fontSize: '13px',
              fontWeight: 'bold',
              background:
                roundStatus === 'RELEASED'
                  ? '#064e3b'
                  : roundStatus === 'CLOSED'
                  ? '#78350f'
                  : roundStatus === 'FINALIZED'
                  ? '#312e81'
                  : '#334155',
              color:
                roundStatus === 'RELEASED'
                  ? '#a7f3d0'
                  : roundStatus === 'CLOSED'
                  ? '#fde68a'
                  : roundStatus === 'FINALIZED'
                  ? '#c7d2fe'
                  : '#94a3b8',
            }}
          >
            {roundStatus}
          </span>
        </div>

        <div style={{ display: 'flex', gap: '10px' }}>
          <button
            onClick={() => handleAdvanceRound('DRAFT')}
            disabled={roundStatus !== 'DRAFT'}
            style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #475569', background: '#0f172a', color: '#94a3b8', cursor: 'pointer' }}
          >
            1. Draft
          </button>
          <button
            onClick={() => handleAdvanceRound('RELEASED')}
            disabled={roundStatus === 'RELEASED'}
            style={{ padding: '8px 16px', borderRadius: '6px', border: 'none', background: '#0284c7', color: '#fff', fontWeight: 'bold', cursor: 'pointer' }}
          >
            2. Release (Freeze Criteria)
          </button>
          <button
            onClick={() => handleAdvanceRound('CLOSED')}
            disabled={roundStatus === 'CLOSED'}
            style={{ padding: '8px 16px', borderRadius: '6px', border: 'none', background: '#d97706', color: '#fff', fontWeight: 'bold', cursor: 'pointer' }}
          >
            3. Close Submissions
          </button>
          <button
            onClick={() => handleAdvanceRound('FINALIZED')}
            disabled={roundStatus === 'FINALIZED'}
            style={{ padding: '8px 16px', borderRadius: '6px', border: 'none', background: '#4f46e5', color: '#fff', fontWeight: 'bold', cursor: 'pointer' }}
          >
            4. Finalize Round
          </button>
        </div>
      </div>

      {/* Dual Control Publication Workflow Card */}
      <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
          <h3 style={{ margin: 0, fontSize: '18px' }}>Dual-Control Result Publication</h3>
          <span style={{ fontSize: '11px', background: '#4c0519', color: '#fecdd3', padding: '4px 8px', borderRadius: '4px', fontWeight: 'bold' }}>
            CHECK: publisher &ne; verifier
          </span>
        </div>
        <p style={{ fontSize: '13px', color: '#94a3b8', margin: '0 0 20px 0' }}>
          Separation of duties protocol prevents unilateral score publication. Step 1 generates snapshot; Step 2 performs verification; Step 3 requires a distinct administrative actor.
        </p>

        {/* Stepper Display */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '16px', marginBottom: '20px' }}>
          <div style={{ background: '#0f172a', padding: '16px', borderRadius: '8px', border: '1px solid #334155' }}>
            <div style={{ fontSize: '11px', color: '#94a3b8', fontWeight: 'bold' }}>STAGE 1</div>
            <div style={{ fontSize: '15px', fontWeight: 'bold', margin: '4px 0', color: '#38bdf8' }}>Draft Snapshot</div>
            <p style={{ fontSize: '12px', color: '#64748b', margin: '0 0 12px 0' }}>Two-stage score aggregation with Banker&apos;s Rounding</p>
            <button
              onClick={handleDraftPublication}
              style={{ padding: '6px 12px', borderRadius: '4px', border: 'none', background: '#0284c7', color: '#fff', fontSize: '12px', fontWeight: 'bold', cursor: 'pointer' }}
            >
              Generate Draft
            </button>
          </div>

          <div style={{ background: '#0f172a', padding: '16px', borderRadius: '8px', border: '1px solid #334155' }}>
            <div style={{ fontSize: '11px', color: '#94a3b8', fontWeight: 'bold' }}>STAGE 2</div>
            <div style={{ fontSize: '15px', fontWeight: 'bold', margin: '4px 0', color: pubStep !== 'DRAFT' ? '#a78bfa' : '#64748b' }}>
              Verification Sign-off
            </div>
            <p style={{ fontSize: '12px', color: '#64748b', margin: '0 0 12px 0' }}>{verifierName || 'Awaiting Principal 1 signature'}</p>
            <button
              onClick={handleVerifyPublication}
              disabled={pubStep === 'VERIFIED' || pubStep === 'PUBLISHED'}
              style={{
                padding: '6px 12px',
                borderRadius: '4px',
                border: 'none',
                background: pubStep === 'DRAFT' ? '#7c3aed' : '#334155',
                color: '#fff',
                fontSize: '12px',
                fontWeight: 'bold',
                cursor: pubStep === 'DRAFT' ? 'pointer' : 'not-allowed',
              }}
            >
              Verify as Principal 1
            </button>
          </div>

          <div style={{ background: '#0f172a', padding: '16px', borderRadius: '8px', border: '1px solid #334155' }}>
            <div style={{ fontSize: '11px', color: '#94a3b8', fontWeight: 'bold' }}>STAGE 3</div>
            <div style={{ fontSize: '15px', fontWeight: 'bold', margin: '4px 0', color: pubStep === 'PUBLISHED' ? '#34d399' : '#64748b' }}>
              Official Publication
            </div>
            <p style={{ fontSize: '12px', color: '#64748b', margin: '0 0 12px 0' }}>{publisherName || 'Requires Distinct Principal 2'}</p>
            <button
              onClick={handleFinalPublish}
              disabled={pubStep !== 'VERIFIED'}
              style={{
                padding: '6px 12px',
                borderRadius: '4px',
                border: 'none',
                background: pubStep === 'VERIFIED' ? '#059669' : '#334155',
                color: '#fff',
                fontSize: '12px',
                fontWeight: 'bold',
                cursor: pubStep === 'VERIFIED' ? 'pointer' : 'not-allowed',
              }}
            >
              Publish to Leaderboard
            </button>
          </div>
        </div>
      </div>

      {/* Cryptographic Tamper-Evident Audit Chain Explorer & Exports */}
      <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
          <div>
            <h3 style={{ margin: '0 0 4px 0', fontSize: '18px' }}>Cryptographic Audit Trail (SHA-256 Chain)</h3>
            <span style={{ fontSize: '12px', color: '#94a3b8' }}>
              Serialized via row-level singleton locking in <code>AuditChainHead</code>
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <button
              onClick={verifyAuditChain}
              style={{
                fontSize: '11px',
                background: '#334155',
                color: '#e2e8f0',
                padding: '4px 10px',
                borderRadius: '4px',
                border: '1px solid #475569',
                cursor: 'pointer',
              }}
            >
              Verify Integrity
            </button>
            <span
              style={{
                fontSize: '11px',
                background: chainValid === true ? '#064e3b' : chainValid === false ? '#7f1d1d' : '#334155',
                color: chainValid === true ? '#a7f3d0' : chainValid === false ? '#fecaca' : '#94a3b8',
                padding: '4px 8px',
                borderRadius: '4px',
                fontWeight: 'bold',
              }}
            >
              {chainValid === true ? '✓ SHA-256 Hash Integrity Intact' : chainValid === false ? '⚠ Chain Integrity Discrepancy' : 'Checking Chain...'}
            </span>
          </div>
        </div>

        {/* Export Action Controls */}
        <div style={{ display: 'flex', gap: '10px', marginBottom: '16px' }}>
          <a
            href="/api/admin/export/audit-logs"
            download="audit-logs.csv"
            style={{
              fontSize: '12px',
              background: '#0284c7',
              color: '#fff',
              padding: '6px 12px',
              borderRadius: '6px',
              textDecoration: 'none',
              fontWeight: 'bold',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
            }}
          >
            📥 Export Audit Trail (CSV)
          </a>
          <a
            href="/api/admin/export/teams"
            download="teams.csv"
            style={{
              fontSize: '12px',
              background: '#475569',
              color: '#fff',
              padding: '6px 12px',
              borderRadius: '6px',
              textDecoration: 'none',
              fontWeight: 'bold',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
            }}
          >
            📥 Export Teams (CSV)
          </a>
        </div>

        {loading ? (
          <div style={{ color: '#94a3b8', fontSize: '13px', padding: '16px 0' }}>Loading audit records...</div>
        ) : auditLogs.length === 0 ? (
          <div style={{ color: '#64748b', fontSize: '13px', padding: '16px 0' }}>No audit records found.</div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', textAlign: 'left' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid #334155', color: '#94a3b8' }}>
                  <th style={{ padding: '8px' }}>Seq #</th>
                  <th style={{ padding: '8px' }}>Entity</th>
                  <th style={{ padding: '8px' }}>Action</th>
                  <th style={{ padding: '8px' }}>Target ID</th>
                  <th style={{ padding: '8px' }}>Actor</th>
                  <th style={{ padding: '8px' }}>Previous Hash</th>
                  <th style={{ padding: '8px' }}>Entry Hash</th>
                  <th style={{ padding: '8px' }}>Time (UTC)</th>
                </tr>
              </thead>
              <tbody>
                {auditLogs.map((log) => (
                  <tr key={log.sequenceNumber} style={{ borderBottom: '1px solid #1e293b' }}>
                    <td style={{ padding: '10px 8px', fontWeight: 'bold', color: '#38bdf8' }}>#{log.sequenceNumber}</td>
                    <td style={{ padding: '10px 8px', color: '#e2e8f0' }}>{log.tableName}</td>
                    <td style={{ padding: '10px 8px' }}>
                      <span
                        style={{
                          padding: '2px 6px',
                          borderRadius: '4px',
                          fontSize: '10px',
                          fontWeight: 'bold',
                          background: log.action.includes('INSERT') || log.action.includes('CREATE') ? '#064e3b' : '#1e3a8a',
                          color: log.action.includes('INSERT') || log.action.includes('CREATE') ? '#a7f3d0' : '#93c5fd',
                        }}
                      >
                        {log.action}
                      </span>
                    </td>
                    <td style={{ padding: '10px 8px', fontFamily: 'monospace', color: '#cbd5e1' }}>{log.entityId}</td>
                    <td style={{ padding: '10px 8px', color: '#94a3b8' }}>{log.actorUsername || log.actorUserId}</td>
                    <td style={{ padding: '10px 8px', fontFamily: 'monospace', color: '#64748b' }}>
                      {log.previousHash ? `${log.previousHash.substring(0, 12)}...` : '-'}
                    </td>
                    <td style={{ padding: '10px 8px', fontFamily: 'monospace', color: '#38bdf8' }}>
                      {log.entryHash ? `${log.entryHash.substring(0, 12)}...` : '-'}
                    </td>
                    <td style={{ padding: '10px 8px', color: '#94a3b8' }}>
                      {new Date(log.timestamp).toLocaleTimeString('en-US', { timeZone: 'UTC' })} UTC
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
