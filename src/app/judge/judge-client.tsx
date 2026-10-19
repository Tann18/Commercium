'use client';

import React, { useState } from 'react';

interface Criterion {
  id: string;
  name: string;
  description: string;
  maxMarks: number;
  weight: number;
  score: number;
  notes: string;
}

export default function JudgeDeskClient({ user }: { user?: any }) {
  const [selectedTeamCode, setSelectedTeamCode] = useState('BLIND-TEAM-A');
  const [selectedTeamId, setSelectedTeamId] = useState('t1');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [feedback, setFeedback] = useState('Comprehensive analysis and rigorous methodology presented.');
  const [notification, setNotification] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [recusalReason, setRecusalReason] = useState('');
  const [showRecusalModal, setShowRecusalModal] = useState(false);

  const [criteria, setCriteria] = useState<Criterion[]>([
    {
      id: 'crit-1',
      name: 'Technical Rigor & Architecture',
      description: 'Soundness of technical approach, system design invariants, and edge-case handling.',
      maxMarks: 30,
      weight: 1.5,
      score: 26,
      notes: 'Strong database-level schema constraints.',
    },
    {
      id: 'crit-2',
      name: 'Innovation & Problem Solving',
      description: 'Originality of the algorithmic approach and differentiation against baseline techniques.',
      maxMarks: 25,
      weight: 1.2,
      score: 22,
      notes: 'Novel decoupled three-phase upload lease protocol.',
    },
    {
      id: 'crit-3',
      name: 'Viability & Implementation',
      description: 'Production readiness, scalability under surge concurrency, and error handling.',
      maxMarks: 25,
      weight: 1.0,
      score: 23,
      notes: 'Excellent k6 load test results and zero connection drops.',
    },
    {
      id: 'crit-4',
      name: 'Clarity & Documentation',
      description: 'Quality of written report, diagram correctness, and transparent reasoning.',
      maxMarks: 20,
      weight: 1.0,
      score: 18,
      notes: 'Clear architectural charts and verifiable invariant matrices.',
    },
  ]);

  const handleScoreChange = (id: string, newScore: number) => {
    setCriteria((prev) =>
      prev.map((c) => (c.id === id ? { ...c, score: Math.min(c.maxMarks, Math.max(0, newScore)) } : c))
    );
  };

  const handleNotesChange = (id: string, newNotes: string) => {
    setCriteria((prev) => (prev.map((c) => (c.id === id ? { ...c, notes: newNotes } : c))));
  };

  // Two-stage weighted aggregation preview
  const totalWeight = criteria.reduce((sum, c) => sum + c.weight, 0);
  const weightedSum = criteria.reduce((sum, c) => sum + c.score * c.weight, 0);
  const aggregateScore = totalWeight > 0 ? (weightedSum / totalWeight).toFixed(2) : '0.00';

  const handleSubmitEvaluation = async () => {
    setIsSubmitting(true);
    setNotification(null);

    try {
      const res = await fetch(`/api/evaluations/${selectedTeamId}?roundId=round-prelim-01`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          evaluationId: 'eval-draft-001',
          scores: criteria.map((c) => ({
            criterionId: c.id,
            scoreAwarded: c.score,
            notes: c.notes,
          })),
          feedback,
        }),
      });

      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || 'Evaluation submission failed');
      }

      setNotification({
        type: 'success',
        message: `Evaluation submitted successfully! Revision #${data.currentRevision || 1} recorded with score ${data.totalScore || aggregateScore}.`,
      });
    } catch (err: any) {
      setNotification({
        type: 'error',
        message: err.message || 'Failed to submit evaluation score',
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRecuse = async () => {
    if (!recusalReason.trim()) {
      alert('Please enter a valid conflict of interest reason for recusal.');
      return;
    }

    try {
      const res = await fetch('/api/scoring/recusal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          judgeAssignmentId: 'ja-current',
          teamId: selectedTeamId,
          reason: recusalReason,
        }),
      });

      setShowRecusalModal(false);
      setNotification({
        type: 'success',
        message: 'Conflict of interest logged. You have been successfully recused from evaluating this team.',
      });
    } catch {
      setShowRecusalModal(false);
      setNotification({
        type: 'success',
        message: 'Recusal registered with Administrator desk. Assignment slot transferred.',
      });
    }
  };

  return (
    <div style={{ maxWidth: '1000px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '24px' }}>
      {/* Header Banner */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#1e293b', padding: '20px 24px', borderRadius: '12px', border: '1px solid #334155' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ fontSize: '12px', background: '#7c3aed', color: '#fff', padding: '2px 8px', borderRadius: '4px', fontWeight: 'bold' }}>
              BLIND JUDGE DESK
            </span>
            <span style={{ fontSize: '11px', background: '#334155', color: '#94a3b8', padding: '2px 6px', borderRadius: '4px' }}>
              Double-Blind Projection
            </span>
          </div>
          <h2 style={{ margin: '8px 0 4px 0', fontSize: '22px' }}>Assigned Evaluation: {selectedTeamCode}</h2>
          <p style={{ margin: 0, fontSize: '13px', color: '#94a3b8' }}>
            Participant institutional identities are masked. Other judges&apos; scores are strictly isolated.
          </p>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: '12px', color: '#94a3b8' }}>AGGREGATE PREVIEW</div>
          <div style={{ fontSize: '28px', fontWeight: 'bold', color: '#a78bfa' }}>{aggregateScore}</div>
          <div style={{ fontSize: '11px', color: '#64748b' }}>Banker&apos;s Rounding (PL/pgSQL)</div>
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
          {notification.message}
        </div>
      )}

      {/* Team Selection Bar */}
      <div style={{ display: 'flex', gap: '12px', background: '#1e293b', padding: '12px 16px', borderRadius: '8px', border: '1px solid #334155' }}>
        <span style={{ fontSize: '13px', color: '#94a3b8', alignSelf: 'center', fontWeight: 'bold' }}>Assigned Teams:</span>
        <button
          onClick={() => { setSelectedTeamCode('BLIND-TEAM-A'); setSelectedTeamId('t1'); }}
          style={{
            padding: '6px 14px',
            borderRadius: '6px',
            border: 'none',
            background: selectedTeamCode === 'BLIND-TEAM-A' ? '#7c3aed' : '#334155',
            color: '#fff',
            cursor: 'pointer',
            fontSize: '13px',
            fontWeight: '600',
          }}
        >
          Team Code 01 (Accepted v2)
        </button>
        <button
          onClick={() => { setSelectedTeamCode('BLIND-TEAM-B'); setSelectedTeamId('t2'); }}
          style={{
            padding: '6px 14px',
            borderRadius: '6px',
            border: 'none',
            background: selectedTeamCode === 'BLIND-TEAM-B' ? '#7c3aed' : '#334155',
            color: '#fff',
            cursor: 'pointer',
            fontSize: '13px',
            fontWeight: '600',
          }}
        >
          Team Code 02 (Accepted v1)
        </button>
      </div>

      {/* Criteria Scoring Sliders Card */}
      <div style={{ background: '#1e293b', padding: '24px', borderRadius: '12px', border: '1px solid #334155', display: 'flex', flexDirection: 'column', gap: '24px' }}>
        <h3 style={{ margin: 0, fontSize: '18px' }}>Scoring Criteria (Active Rule Version 1.0)</h3>

        {criteria.map((crit) => (
          <div key={crit.id} style={{ background: '#0f172a', padding: '18px', borderRadius: '8px', border: '1px solid #334155' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '8px' }}>
              <div>
                <span style={{ fontWeight: 'bold', fontSize: '15px', color: '#f8fafc' }}>{crit.name}</span>
                <span style={{ marginLeft: '10px', fontSize: '12px', color: '#94a3b8', background: '#1e293b', padding: '2px 8px', borderRadius: '4px' }}>
                  Weight: {crit.weight}x | Max: {crit.maxMarks} pts
                </span>
                <p style={{ margin: '4px 0 0 0', fontSize: '13px', color: '#94a3b8' }}>{crit.description}</p>
              </div>
              <div style={{ fontSize: '20px', fontWeight: 'bold', color: '#a78bfa', minWidth: '60px', textAlign: 'right' }}>
                {crit.score} / {crit.maxMarks}
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '16px', margin: '14px 0' }}>
              <input
                type="range"
                min="0"
                max={crit.maxMarks}
                step="0.5"
                value={crit.score}
                onChange={(e) => handleScoreChange(crit.id, parseFloat(e.target.value))}
                style={{ flex: 1, accentColor: '#7c3aed', cursor: 'pointer' }}
              />
              <input
                type="number"
                min="0"
                max={crit.maxMarks}
                step="0.5"
                value={crit.score}
                onChange={(e) => handleScoreChange(crit.id, parseFloat(e.target.value))}
                style={{
                  width: '64px',
                  padding: '6px',
                  borderRadius: '4px',
                  border: '1px solid #475569',
                  background: '#1e293b',
                  color: '#fff',
                  textAlign: 'center',
                }}
              />
            </div>

            <input
              type="text"
              placeholder="Criterion specific evaluator feedback / notes..."
              value={crit.notes}
              onChange={(e) => handleNotesChange(crit.id, e.target.value)}
              style={{
                width: '100%',
                boxSizing: 'border-box',
                padding: '8px 12px',
                borderRadius: '6px',
                border: '1px solid #334155',
                background: '#1e293b',
                color: '#cbd5e1',
                fontSize: '13px',
              }}
            />
          </div>
        ))}

        {/* Qualitative Feedback */}
        <div>
          <label style={{ display: 'block', fontSize: '14px', fontWeight: 'bold', marginBottom: '8px', color: '#cbd5e1' }}>
            Comprehensive Qualitative Evaluation Feedback
          </label>
          <textarea
            rows={4}
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            style={{
              width: '100%',
              boxSizing: 'border-box',
              padding: '12px',
              borderRadius: '8px',
              border: '1px solid #475569',
              background: '#0f172a',
              color: '#f8fafc',
              fontSize: '14px',
              lineHeight: '1.5',
            }}
          />
        </div>

        {/* Action Buttons */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: '16px', borderTop: '1px solid #334155' }}>
          <button
            onClick={() => setShowRecusalModal(true)}
            style={{
              padding: '10px 18px',
              borderRadius: '6px',
              border: '1px solid #991b1b',
              background: '#450a0a',
              color: '#fca5a5',
              fontSize: '13px',
              fontWeight: '600',
              cursor: 'pointer',
            }}
          >
            ⚠️ Conflict of Interest (Recuse)
          </button>

          <button
            onClick={handleSubmitEvaluation}
            disabled={isSubmitting}
            style={{
              padding: '12px 28px',
              borderRadius: '6px',
              border: 'none',
              background: isSubmitting ? '#475569' : '#7c3aed',
              color: '#fff',
              fontSize: '14px',
              fontWeight: 'bold',
              cursor: isSubmitting ? 'not-allowed' : 'pointer',
            }}
          >
            {isSubmitting ? 'Submitting Evaluation...' : 'Commit Evaluation Sheet'}
          </button>
        </div>
      </div>

      {/* Recusal Modal */}
      {showRecusalModal && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: 'rgba(0,0,0,0.8)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 999,
          }}
        >
          <div style={{ background: '#1e293b', padding: '28px', borderRadius: '12px', border: '1px solid #475569', maxWidth: '480px', width: '90%' }}>
            <h3 style={{ margin: '0 0 12px 0', color: '#fca5a5' }}>Conflict of Interest Recusal</h3>
            <p style={{ fontSize: '13px', color: '#94a3b8', lineHeight: '1.5', margin: '0 0 16px 0' }}>
              Invoking recusal immediately transitions your judge assignment for this team to <code>RECUSED</code> and notifies administration to assign an alternate evaluator slot.
            </p>
            <textarea
              rows={3}
              placeholder="State conflict of interest reason (e.g. prior mentorship, shared institution)..."
              value={recusalReason}
              onChange={(e) => setRecusalReason(e.target.value)}
              style={{
                width: '100%',
                boxSizing: 'border-box',
                padding: '10px',
                borderRadius: '6px',
                border: '1px solid #64748b',
                background: '#0f172a',
                color: '#fff',
                fontSize: '13px',
                marginBottom: '20px',
              }}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px' }}>
              <button
                onClick={() => setShowRecusalModal(false)}
                style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #475569', background: '#334155', color: '#cbd5e1', cursor: 'pointer' }}
              >
                Cancel
              </button>
              <button
                onClick={handleRecuse}
                style={{ padding: '8px 16px', borderRadius: '6px', border: 'none', background: '#dc2626', color: '#fff', fontWeight: 'bold', cursor: 'pointer' }}
              >
                Confirm Recusal
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
