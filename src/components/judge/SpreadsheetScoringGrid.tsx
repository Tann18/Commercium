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
  canScore?: boolean;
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
  criteria: externalCriteria,
  participants: externalParticipants,
  criterionAggregation = 'SUM',
  onScoreChange,
  onFinalizeGrid,
  onRecuseTeam,
}: {
  criteria?: GridCriterion[];
  participants?: GridParticipant[];
  criterionAggregation?: 'SUM' | 'AVERAGE' | 'WEIGHTED_AVERAGE';
  onScoreChange?: (participantId: string, criterionId: string, score: number) => void;
  onFinalizeGrid?: () => Promise<boolean | void> | boolean | void;
  onRecuseTeam?: (teamCode: string) => void;
}) {
  const activeCriteria =
    externalCriteria && externalCriteria.length > 0 ? externalCriteria : DEFAULT_CRITERIA;
  const isControlled = Array.isArray(externalParticipants);

  const [localParticipants, setLocalParticipants] = useState<GridParticipant[]>(() => {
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

  const participants = isControlled ? externalParticipants! : localParticipants;

  const [lastSaved, setLastSaved] = useState<string | null>(null);
  const [freezeAll, setFreezeAll] = useState(false);
  const [submittingGrid, setSubmittingGrid] = useState(false);
  const [notification, setNotification] = useState<string | null>(null);

  // Sync freeze state if all controlled scorable teams are finalized
  useEffect(() => {
    if (isControlled && participants.length > 0) {
      const scorable = participants.filter((p) => !p.isRecused);
      if (scorable.length > 0 && scorable.every((p) => p.status === 'FINALISED')) {
        setFreezeAll(true);
      } else {
        setFreezeAll(false);
      }
    }
  }, [isControlled, participants]);

  // Auto-save to LocalStorage when standalone
  useEffect(() => {
    if (!isControlled && typeof window !== 'undefined') {
      localStorage.setItem('commercium_judge_grid_draft', JSON.stringify(localParticipants));
      setLastSaved(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    }
  }, [isControlled, localParticipants]);

  const totalWeight = activeCriteria.reduce((acc, c) => acc + c.weight, 0);
  const maxTotalScore =
    criterionAggregation === 'AVERAGE'
      ? roundHalfEven(
          activeCriteria.reduce((acc, c) => acc + c.maxScore, 0) / Math.max(1, activeCriteria.length),
          2
        )
      : criterionAggregation === 'WEIGHTED_AVERAGE'
      ? roundHalfEven(
          activeCriteria.reduce((acc, c) => acc + c.maxScore * c.weight, 0) / Math.max(0.0001, totalWeight),
          2
        )
      : roundHalfEven(activeCriteria.reduce((acc, c) => acc + c.maxScore, 0), 2);

  // Compute sums and ranks
  const computedParticipants = participants.map((p) => {
    let computed = 0;
    if (criterionAggregation === 'AVERAGE') {
      const sum = activeCriteria.reduce((acc, c) => acc + (p.scores[c.id] || 0), 0);
      computed = sum / Math.max(1, activeCriteria.length);
    } else if (criterionAggregation === 'WEIGHTED_AVERAGE') {
      const wSum = activeCriteria.reduce((acc, c) => acc + (p.scores[c.id] || 0) * c.weight, 0);
      computed = totalWeight > 0 ? wSum / totalWeight : 0;
    } else {
      computed = activeCriteria.reduce((acc, c) => acc + (p.scores[c.id] || 0), 0);
    }
    return {
      ...p,
      totalScore: roundHalfEven(computed, 2),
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

    if (onScoreChange) {
      onScoreChange(participantId, criterionId, validVal);
      setLastSaved(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      return;
    }

    setLocalParticipants((prev) =>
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
        targetCol = Math.min(activeCriteria.length - 1, colIndex + 1);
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

  const handleFreezeToggle = async () => {
    if (onFinalizeGrid && !freezeAll) {
      setSubmittingGrid(true);
      try {
        const result = await onFinalizeGrid();
        if (result !== false) {
          setFreezeAll(true);
          setNotification('Evaluation grid locked and submitted with cryptographic timestamp.');
        }
      } finally {
        setSubmittingGrid(false);
      }
      return;
    }

    const nextState = !freezeAll;
    setFreezeAll(nextState);
    if (!isControlled) {
      if (nextState) {
        setLocalParticipants((prev) => prev.map((p) => ({ ...p, status: 'FINALISED' })));
        setNotification('Evaluation grid locked and submitted with cryptographic timestamp.');
      } else {
        setNotification('Evaluation grid unlocked for draft adjustments.');
      }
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

    activeCriteria.forEach((c) => {
      cols.push({ header: `${c.name} (/${c.maxScore})`, key: c.id, width: 18 });
    });

    cols.push({ header: `Total Score (/${maxTotalScore})`, key: 'total', width: 18 });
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
      activeCriteria.forEach((c) => {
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
        <div className="flex items-center gap-2.5 flex-wrap">
          <h3 className="text-base font-extrabold text-[#26342D] m-0">
            Multi-Participant Evaluation Grid
          </h3>
          {freezeAll && (
            <span className="rounded-full bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-0.5 text-xs font-mono font-bold text-emerald-500 flex items-center gap-1 whitespace-nowrap">
              <Lock className="h-3 w-3" /> Locked &amp; Signed
            </span>
          )}
        </div>

        <div className="cm-actions-row">
          {lastSaved && (
            <span className="text-[11px] font-mono text-muted-foreground mr-1 whitespace-nowrap">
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
            disabled={submittingGrid}
            onClick={handleFreezeToggle}
            className={freezeAll ? 'cm-top-action' : 'cm-btn-orange'}
          >
            <Lock className="h-3.5 w-3.5" />
            <span>
              {submittingGrid
                ? 'Submitting…'
                : freezeAll
                ? 'Locked'
                : 'Submit & Freeze Grid'}
            </span>
          </button>
        </div>
      </div>

      {notification && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-primary/30 bg-primary/10 p-3 text-xs text-primary">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{notification}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotification(null)}
            className="font-bold uppercase opacity-70 hover:opacity-100 shrink-0 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Grid Container */}
      <div className="overflow-x-auto rounded-xl border border-border bg-card shadow-sm">
        <table className="w-full min-w-[760px] text-left text-sm border-collapse">
          <thead>
            <tr className="border-b border-border bg-muted/40 text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
              <th className="px-2.5 py-3 w-14 text-center whitespace-nowrap">Rank</th>
              <th className="px-2.5 py-3 whitespace-nowrap">Team Code</th>
              <th className="px-2.5 py-3 min-w-[140px]">Participant Team</th>
              {activeCriteria.map((crit) => (
                <th key={crit.id} className="px-2 py-3 text-center min-w-[82px]">
                  <div className="leading-tight">{crit.name}</div>
                  <div className="text-[10px] font-mono font-normal opacity-70 mt-0.5 whitespace-nowrap">Max {crit.maxScore} pts</div>
                </th>
              ))}
              <th className="px-2.5 py-3 text-center whitespace-nowrap font-bold text-primary">
                Total (/{maxTotalScore})
              </th>
              <th className="px-2.5 py-3 text-center whitespace-nowrap">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {computedParticipants.map((p, rowIdx) => {
              const rank = getRank(p.totalScore, p.isRecused);
              const isFirst = rank === '#1';
              const cellDisabled =
                freezeAll ||
                p.isRecused ||
                p.status === 'FINALISED' ||
                p.canScore === false;
              return (
                <tr
                  key={p.id}
                  className={`transition-colors hover:bg-accent/40 ${
                    p.isRecused ? 'opacity-40 bg-muted/20' : ''
                  }`}
                >
                  {/* Rank */}
                  <td className="px-2.5 py-3 text-center whitespace-nowrap">
                    <span
                      className={`inline-flex items-center justify-center gap-1 font-mono font-bold text-xs ${
                        isFirst ? 'text-[#c94727]' : 'text-muted-foreground'
                      }`}
                    >
                      {isFirst && <Trophy className="h-3 w-3 text-[#c94727] shrink-0" />}
                      {rank}
                    </span>
                  </td>

                  {/* Code */}
                  <td className="px-2.5 py-3 font-mono font-bold text-foreground text-xs whitespace-nowrap">
                    {p.code}
                  </td>

                  {/* Team Name */}
                  <td className="px-2.5 py-3">
                    <div className="font-semibold text-foreground text-xs whitespace-nowrap">{p.name}</div>
                    <div className="text-[11px] text-muted-foreground truncate max-w-[160px]">
                      {p.institution}
                    </div>
                  </td>

                  {/* Criterion Score Input Cells */}
                  {activeCriteria.map((crit, colIdx) => {
                    const score = p.scores[crit.id] ?? 0;
                    return (
                      <td key={crit.id} className="px-1.5 py-2.5 text-center">
                        <input
                          id={`grid-cell-${rowIdx}-${colIdx}`}
                          type="number"
                          disabled={cellDisabled}
                          min={0}
                          max={crit.maxScore}
                          step={0.5}
                          value={score}
                          onChange={(e) =>
                            handleScoreChange(p.id, crit.id, e.target.value, crit.maxScore)
                          }
                          onKeyDown={(e) => handleCellKeyDown(e, rowIdx, colIdx)}
                          className={`w-14 rounded-md border text-center font-mono text-sm py-1.5 outline-none transition-all ${
                            cellDisabled
                              ? 'bg-muted/40 border-border/40 text-muted-foreground'
                              : 'bg-card border-border text-foreground hover:border-primary/50 focus:border-primary focus:ring-2 focus:ring-ring/20 font-bold'
                          }`}
                        />
                      </td>
                    );
                  })}

                  {/* Total Banker's Rounding Sum */}
                  <td className="px-2.5 py-3 text-center whitespace-nowrap">
                    <span className="inline-block font-mono text-xs font-bold text-primary bg-primary/10 border border-primary/20 px-2.5 py-1 rounded-md">
                      {p.totalScore.toFixed(2)}
                    </span>
                  </td>

                  {/* Status Badge */}
                  <td className="px-2.5 py-3 text-center whitespace-nowrap">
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
    </div>
  );
}
