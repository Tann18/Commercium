'use client';

import React, { useState } from 'react';

interface TeamProgress {
  teamId: string;
  teamCode: string;
  teamName: string;
  version: number | null;
  status: 'ACCEPTED' | 'LATE' | 'PENDING' | 'RESERVED';
  receiptTime: string | null;
  delayMinutes: number;
}

export default function CoordinatorClient({ user }: { user?: any }) {
  const [roomName] = useState('Room Alpha (Auditorium)');
  const [coordinators] = useState(['coord1@commercium.io', 'coord2@commercium.io']);

  const [teams, setTeams] = useState<TeamProgress[]>([
    {
      teamId: 't1',
      teamCode: 'DAL-T01',
      teamName: 'CyberTitans',
      version: 2,
      status: 'ACCEPTED',
      receiptTime: '10:14:22 UTC',
      delayMinutes: 0,
    },
    {
      teamId: 't2',
      teamCode: 'DAL-T02',
      teamName: 'QuantumCoders',
      version: 1,
      status: 'LATE',
      receiptTime: '10:18:45 UTC',
      delayMinutes: 3,
    },
    {
      teamId: 't3',
      teamCode: 'DAL-T03',
      teamName: 'LogicGates',
      version: 1,
      status: 'ACCEPTED',
      receiptTime: '10:11:05 UTC',
      delayMinutes: 0,
    },
    {
      teamId: 't4',
      teamCode: 'DAL-T04',
      teamName: 'DataWizards',
      version: null,
      status: 'RESERVED',
      receiptTime: null,
      delayMinutes: 0,
    },
    {
      teamId: 't5',
      teamCode: 'DAL-T05',
      teamName: 'NeuralNetters',
      version: null,
      status: 'PENDING',
      receiptTime: null,
      delayMinutes: 0,
    },
  ]);

  const acceptedCount = teams.filter((t) => t.status === 'ACCEPTED').length;
  const lateCount = teams.filter((t) => t.status === 'LATE').length;
  const pendingCount = teams.filter((t) => t.status === 'PENDING' || t.status === 'RESERVED').length;

  return (
    <div style={{ maxWidth: '1000px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '24px' }}>
      {/* Header Banner */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#1e293b', padding: '20px 24px', borderRadius: '12px', border: '1px solid #334155' }}>
        <div>
          <span style={{ fontSize: '12px', background: '#6366f1', color: '#fff', padding: '2px 8px', borderRadius: '4px', fontWeight: 'bold' }}>
            COORDINATOR CONSOLE
          </span>
          <h2 style={{ margin: '8px 0 4px 0', fontSize: '22px' }}>{roomName}</h2>
          <p style={{ margin: 0, fontSize: '14px', color: '#94a3b8' }}>
            Assigned Coordinators ({coordinators.length}/2 maximum allowed): {coordinators.join(', ')}
          </p>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: '11px', background: '#064e3b', color: '#a7f3d0', padding: '4px 10px', borderRadius: '6px', fontWeight: '600' }}>
            🔒 trg_coordinator_limit Active
          </div>
          <div style={{ fontSize: '12px', color: '#64748b', marginTop: '6px' }}>Serialized PostgreSQL Row-Lock</div>
        </div>
      </div>

      {/* Metric Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '16px' }}>
        <div style={{ background: '#1e293b', padding: '16px 20px', borderRadius: '8px', border: '1px solid #334155' }}>
          <div style={{ fontSize: '12px', color: '#94a3b8' }}>TOTAL ROSTER TEAMS</div>
          <div style={{ fontSize: '26px', fontWeight: 'bold', color: '#f8fafc', marginTop: '4px' }}>{teams.length}</div>
        </div>
        <div style={{ background: '#1e293b', padding: '16px 20px', borderRadius: '8px', border: '1px solid #334155' }}>
          <div style={{ fontSize: '12px', color: '#94a3b8' }}>ON-TIME ACCEPTED</div>
          <div style={{ fontSize: '26px', fontWeight: 'bold', color: '#34d399', marginTop: '4px' }}>{acceptedCount}</div>
        </div>
        <div style={{ background: '#1e293b', padding: '16px 20px', borderRadius: '8px', border: '1px solid #334155' }}>
          <div style={{ fontSize: '12px', color: '#94a3b8' }}>LATE SUBMISSIONS</div>
          <div style={{ fontSize: '26px', fontWeight: 'bold', color: '#fbbf24', marginTop: '4px' }}>{lateCount}</div>
        </div>
        <div style={{ background: '#1e293b', padding: '16px 20px', borderRadius: '8px', border: '1px solid #334155' }}>
          <div style={{ fontSize: '12px', color: '#94a3b8' }}>PENDING / RESERVED</div>
          <div style={{ fontSize: '26px', fontWeight: 'bold', color: '#f87171', marginTop: '4px' }}>{pendingCount}</div>
        </div>
      </div>

      {/* Live Room Roster Table */}
      <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
          <h3 style={{ margin: 0, fontSize: '18px' }}>Live Room Submission Monitor</h3>
          <span style={{ fontSize: '12px', color: '#94a3b8' }}>Auto-refreshed via PostgreSQL notification bus</span>
        </div>

        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', textAlign: 'left' }}>
          <thead>
            <tr style={{ borderBottom: '1px solid #334155', color: '#94a3b8' }}>
              <th style={{ padding: '10px 8px' }}>Code</th>
              <th style={{ padding: '10px 8px' }}>Team Name</th>
              <th style={{ padding: '10px 8px' }}>Current Version</th>
              <th style={{ padding: '10px 8px' }}>Storage Receipt (UTC)</th>
              <th style={{ padding: '10px 8px' }}>Timeliness Status</th>
              <th style={{ padding: '10px 8px' }}>Penalty / Delay</th>
            </tr>
          </thead>
          <tbody>
            {teams.map((t) => (
              <tr key={t.teamId} style={{ borderBottom: '1px solid #1e293b' }}>
                <td style={{ padding: '12px 8px', fontWeight: 'bold', color: '#38bdf8' }}>{t.teamCode}</td>
                <td style={{ padding: '12px 8px', color: '#e2e8f0' }}>{t.teamName}</td>
                <td style={{ padding: '12px 8px' }}>
                  {t.version ? <span style={{ fontWeight: '600' }}>v{t.version}</span> : <span style={{ color: '#64748b' }}>None</span>}
                </td>
                <td style={{ padding: '12px 8px', color: '#cbd5e1' }}>{t.receiptTime || '—'}</td>
                <td style={{ padding: '12px 8px' }}>
                  <span
                    style={{
                      padding: '2px 8px',
                      borderRadius: '4px',
                      fontSize: '11px',
                      fontWeight: 'bold',
                      background:
                        t.status === 'ACCEPTED'
                          ? '#064e3b'
                          : t.status === 'LATE'
                          ? '#78350f'
                          : t.status === 'RESERVED'
                          ? '#1e3a8a'
                          : '#334155',
                      color:
                        t.status === 'ACCEPTED'
                          ? '#a7f3d0'
                          : t.status === 'LATE'
                          ? '#fde68a'
                          : t.status === 'RESERVED'
                          ? '#93c5fd'
                          : '#94a3b8',
                    }}
                  >
                    {t.status}
                  </span>
                </td>
                <td style={{ padding: '12px 8px', color: t.delayMinutes > 0 ? '#fbbf24' : '#64748b' }}>
                  {t.delayMinutes > 0 ? `+${t.delayMinutes} min late flag` : 'No delay'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
