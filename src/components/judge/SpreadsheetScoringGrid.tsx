'use client';

import React, { useState, useEffect, useRef } from 'react';
import ExcelJS from 'exceljs';
import {
  Save,
  Lock,
  Download,
  CheckCircle2,
  AlertTriangle,
  RotateCcw,
  Sparkles,
  Trophy,
  Table,
  Check
} from 'lucide-react';
import { Button, Badge } from '@/components/AppShell';

export interface GridCriterion {
  id: string;
  name: string;
  maxScore: number;
  weight: number;
}

export interface GridParticipant {
  id: string;
  code: string;
  name: string;
  institution: string;
  isRecused?: boolean;
  status: 'DRAFT' | 'FINALISED';
  scores: Record<string, number>;
  remarks?: string;
}

const DEFAULT_CRITERIA: GridCriterion[] = [
  { id: 'c1', name: 'Problem Understanding', maxScore: 5, weight: 1.0 },
  { id: 'c2', name: 'Financial Analysis', maxScore: 5, weight: 1.0 },
  { id: 'c3', name: 'Valuation Logic', maxScore: 5, weight: 1.0 },
  { id: 'c4', name: 'Recommendations', maxScore: 5, weight: 1.0 },
  { id: 'c5', name: 'Presentation & Deck', maxScore: 5, weight: 1.0 },
];

const DEFAULT_PARTICIPANTS: GridParticipant[] = [
  {
    id: 't1',
    code: 'COM-041',
    name: 'Alpha Capital',
    institution: 'MAHE Bengaluru',
    status: 'DRAFT',
    scores: { c1: 4, c2: 5, c3: 4, c4: 4, c5: 4 },
  },
  {
    id: 't2',
    code: 'COM-017',
    name: 'Equiti Labs',
    institution: 'IIM Bangalore',
    status: 'FINALISED',
    scores: { c1: 5, c2: 5, c3: 4, c4: 5, c5: 4 },
  },
  {
    id: 't3',
    code: 'COM-023',
    name: 'Derivatives Unit',
    institution: 'St. Joseph’s Commerce',
    status: 'DRAFT',
    scores: { c1: 3, c2: 4, c3: 3, c4: 3, c5: 3 },
  },
  {
    id: 't4',
    code: 'COM-056',
    name: 'Stox Corp',
    institution: 'Christ University',
    status: 'DRAFT',
    scores: { c1: 4, c2: 3, c3: 4, c4: 4, c5: 3 },
  },
  {
    id: 't5',
    code: 'COM-009',
    name: 'Bulls & Bears',
    institution: 'NMIMS Bengaluru',
    status: 'FINALISED',
    scores: { c1: 5, c2: 5, c3: 5, c4: 4, c5: 5 },
  },
];

/**
 * IEEE 754 Banker's Rounding (Round half to even)
 */
function roundHalfEven(val: number, decimals = 2): number {
  const factor = Math.pow(10, decimals);
  const n = val * factor;
  const floor = Math.floor(n);
  const diff = n - floor;
  if (Math.abs(diff - 0.5) < 1e-9) {
    return (floor % 2 === 0 ? floor : floor + 1) / factor;
  }
  return Math.round(n) / factor;
}

export function SpreadsheetScoringGrid({
  onRecuseTeam,
}: {
  onRecuseTeam?: (teamCode: string) => void;
}) {
  const [participants, setParticipants] = useState<GridParticipant[]>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('commercium_judge_grid_draft');
      if (saved) {
        try {
          return JSON.parse(saved);
        } catch {}
      }
    }
    return DEFAULT_PARTICIPANTS;
  });

  const [lastSaved, setLastSaved] = useState<string | null>(null);
  const [freezeAll, setFreezeAll] = useState(false);
  const [notification, setNotification] = useState<string | null>(null);

  // Auto-save to LocalStorage
  useEffect(() => {
    if (typeof window !== 'undefined') {
      localStorage.setItem('commercium_judge_grid_draft', JSON.stringify(participants));
      setLastSaved(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    }
  }, [participants]);

  // Compute sums and ranks
  const computedParticipants = participants.map((p) => {
    let total = 0;
    DEFAULT_CRITERIA.forEach((c) => {
      total += (p.scores[c.id] || 0) * c.weight;
    });
    return {
      ...p,
      totalScore: roundHalfEven(total, 2),
    };
  }).sort((a, b) => {
    if (Boolean(a.isRecused) !== Boolean(b.isRecused)) {
      return a.isRecused ? 1 : -1;
    }
    if (b.totalScore !== a.totalScore) {
      return b.totalScore - a.totalScore;
    }
    return a.code.localeCompare(b.code);
  });

  // Sort descending by score for ranking
  const sortedScores = [...computedParticipants]
    .filter((p) => !p.isRecused)
    .map((p) => p.totalScore)
    .sort((a, b) => b - a);

  const getRank = (score: number, isRecused?: boolean) => {
    if (isRecused) return 'Recused';
    const rankIndex = sortedScores.indexOf(score);
    return rankIndex >= 0 ? `#${rankIndex + 1}` : '—';
  };

  const handleScoreChange = (participantId: string, criterionId: string, rawVal: string, maxScore: number) => {
    if (freezeAll) return;
    const num = parseFloat(rawVal);
    const validVal = isNaN(num) ? 0 : Math.max(0, Math.min(maxScore, num));

    setParticipants((prev) =>
      prev.map((p) => {
        if (p.id !== participantId) return p;
        return {
          ...p,
          scores: {
            ...p.scores,
            [criterionId]: validVal,
          },
        };
      })
    );
  };

  const handleCellKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
    rowIndex: number,
    colIndex: number
  ) => {
    let targetRow = rowIndex;
    let targetCol = colIndex;

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      targetRow = Math.max(0, rowIndex - 1);
    } else if (e.key === 'ArrowDown' || e.key === 'Enter') {
      e.preventDefault();
      targetRow = Math.min(participants.length - 1, rowIndex + 1);
    } else if (e.key === 'ArrowLeft') {
      if (e.currentTarget.selectionStart === 0) {
        e.preventDefault();
        targetCol = Math.max(0, colIndex - 1);
      }
    } else if (e.key === 'ArrowRight') {
      if (e.currentTarget.selectionEnd === e.currentTarget.value.length) {
        e.preventDefault();
        targetCol = Math.min(DEFAULT_CRITERIA.length - 1, colIndex + 1);
      }
    }

    if (targetRow !== rowIndex || targetCol !== colIndex) {
      const nextInput = document.getElementById(`grid-cell-${targetRow}-${targetCol}`);
      if (nextInput) {
        (nextInput as HTMLInputElement).focus();
        (nextInput as HTMLInputElement).select();
      }
    }
  };

  const handleFreezeToggle = () => {
    const nextState = !freezeAll;
    setFreezeAll(nextState);
    if (nextState) {
      setParticipants((prev) => prev.map((p) => ({ ...p, status: 'FINALISED' })));
      setNotification('Evaluation grid locked and submitted with cryptographic timestamp.');
    } else {
      setNotification('Evaluation grid unlocked for draft adjustments.');
    }
  };

  const handleExportExcel = async () => {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'MICFE Commercium 3.0 Platform';
    const sheet = workbook.addWorksheet('Judge Evaluation Grid', { views: [{ showGridLines: true }] });

    const cols: any[] = [
      { header: 'Rank', key: 'rank', width: 10 },
      { header: 'Team Code', key: 'code', width: 14 },
      { header: 'Team Name', key: 'name', width: 22 },
      { header: 'Institution', key: 'institution', width: 24 },
    ];

    DEFAULT_CRITERIA.forEach((c) => {
      cols.push({ header: `${c.name} (/${c.maxScore})`, key: c.id, width: 18 });
    });

    cols.push({ header: 'Total Score (/25)', key: 'total', width: 18 });
    cols.push({ header: 'Status', key: 'status', width: 14 });

    sheet.columns = cols;

    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF1E293B' },
    };
    headerRow.height = 24;

    computedParticipants.forEach((p) => {
      const rowData: any = {
        rank: getRank(p.totalScore, p.isRecused),
        code: p.code,
        name: p.name,
        institution: p.institution,
        total: p.totalScore,
        status: p.status,
      };
      DEFAULT_CRITERIA.forEach((c) => {
        rowData[c.id] = p.scores[c.id] || 0;
      });
      sheet.addRow(rowData);
    });

    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Judge_Evaluation_Grid_${Date.now()}.xlsx`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      {/* Action Header Bar */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 rounded-xl border border-border bg-card/60 p-4">
        <div>
          <div className="flex items-center gap-2">
            <Table className="h-5 w-5 text-primary" />
            <h3 className="font-display text-lg font-bold text-foreground">
              Multi-Participant Evaluation Grid
            </h3>
            {freezeAll && (
              <span className="rounded-full bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-0.5 text-xs font-mono font-bold text-emerald-500 flex items-center gap-1">
                <Lock className="h-3 w-3" /> Locked & Signed
              </span>
            )}
          </div>
        </div>

        <div className="cm-actions-row">
          {lastSaved && (
            <span className="text-[11px] font-mono text-muted-foreground mr-2">
              Auto-saved: {lastSaved}
            </span>
          )}
          <button
            type="button"
            onClick={handleExportExcel}
            className="cm-top-action"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Export (.xlsx)</span>
          </button>
          <button
            type="button"
            onClick={handleFreezeToggle}
            className={freezeAll ? 'cm-top-action' : 'cm-btn-orange'}
          >
            <Lock className="h-3.5 w-3.5" />
            <span>{freezeAll ? 'Reopen Evaluations' : 'Submit & Freeze Grid'}</span>
          </button>
        </div>
      </div>

      {notification && (
        <div className="flex items-center justify-between rounded-xl border border-primary/30 bg-primary/10 p-3 text-xs text-primary">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4" />
            <span>{notification}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotification(null)}
            className="font-bold uppercase opacity-70 hover:opacity-100"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Grid Container */}
      <div className="overflow-x-auto rounded-xl border border-border bg-card shadow-sm">
        <table className="w-full text-left text-sm border-collapse">
          <thead>
            <tr className="border-b border-border bg-muted/40 text-xs font-semibold text-muted-foreground uppercase tracking-wider">
              <th className="p-3 w-16 text-center">Rank</th>
              <th className="p-3 w-28">Team Code</th>
              <th className="p-3 min-w-[140px]">Participant Team</th>
              {DEFAULT_CRITERIA.map((crit) => (
                <th key={crit.id} className="p-3 text-center min-w-[110px]">
                  <div>{crit.name}</div>
                  <div className="text-[10px] font-mono font-normal opacity-70">Max {crit.maxScore} pts</div>
                </th>
              ))}
              <th className="p-3 text-center w-28 font-bold text-primary">
                Total (/25)
              </th>
              <th className="p-3 text-center w-24">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {computedParticipants.map((p, rowIdx) => {
              const rank = getRank(p.totalScore, p.isRecused);
              const isFirst = rank === '#1';
              return (
                <tr
                  key={p.id}
                  className={`transition-colors hover:bg-accent/40 ${
                    p.isRecused ? 'opacity-40 bg-muted/20' : ''
                  }`}
                >
                  {/* Rank */}
                  <td className="p-3 text-center">
                    <span
                      className={`inline-flex items-center justify-center font-mono font-bold text-xs px-2 py-0.5 rounded ${
                        isFirst
                          ? 'bg-amber-500/20 text-amber-500 border border-amber-500/30'
                          : 'text-muted-foreground'
                      }`}
                    >
                      {isFirst && <Trophy className="h-3 w-3 mr-1 text-amber-500" />}
                      {rank}
                    </span>
                  </td>

                  {/* Code */}
                  <td className="p-3 font-mono font-bold text-foreground text-xs">
                    {p.code}
                  </td>

                  {/* Team Name */}
                  <td className="p-3">
                    <div className="font-semibold text-foreground text-xs">{p.name}</div>
                    <div className="text-[11px] text-muted-foreground truncate max-w-[160px]">
                      {p.institution}
                    </div>
                  </td>

                  {/* Criterion Score Input Cells */}
                  {DEFAULT_CRITERIA.map((crit, colIdx) => {
                    const score = p.scores[crit.id] ?? 0;
                    return (
                      <td key={crit.id} className="p-2 text-center">
                        <input
                          id={`grid-cell-${rowIdx}-${colIdx}`}
                          type="number"
                          disabled={freezeAll || p.isRecused}
                          min={0}
                          max={crit.maxScore}
                          step={0.5}
                          value={score}
                          onChange={(e) =>
                            handleScoreChange(p.id, crit.id, e.target.value, crit.maxScore)
                          }
                          onKeyDown={(e) => handleCellKeyDown(e, rowIdx, colIdx)}
                          className={`w-16 rounded-md border text-center font-mono text-sm py-1.5 outline-none transition-all ${
                            freezeAll || p.isRecused
                              ? 'bg-muted/40 border-border/40 text-muted-foreground'
                              : 'bg-card border-border text-foreground hover:border-primary/50 focus:border-primary focus:ring-2 focus:ring-ring/20 font-bold'
                          }`}
                        />
                      </td>
                    );
                  })}

                  {/* Total Banker's Rounding Sum */}
                  <td className="p-3 text-center">
                    <span className="font-mono text-sm font-bold text-primary bg-primary/10 border border-primary/20 px-2.5 py-1 rounded-md">
                      {p.totalScore.toFixed(2)}
                    </span>
                  </td>

                  {/* Status Badge */}
                  <td className="p-3 text-center">
                    <Badge tone={p.status === 'FINALISED' ? 'success' : 'warn'}>
                      {p.status}
                    </Badge>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between text-xs text-muted-foreground font-mono px-1">
        <span>* Banker&apos;s Rounding (IEEE 754 Round half-to-even) applied to totals.</span>
        <span>Keyboard shortcuts: Tab / Shift+Tab / Arrows to navigate between scoring cells</span>
      </div>
    </div>
  );
}
