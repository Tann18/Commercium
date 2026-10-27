'use client';

import React, { useState, useEffect, useRef } from 'react';
import {
  ShieldAlert,
  X,
  FileText,
  AlertTriangle,
  Lock,
  Layers,
  Clock,
  Printer,
  Copy
} from 'lucide-react';

interface ControlledCaseViewerModalProps {
  isOpen: boolean;
  onClose: () => void;
  participantId?: string;
  hasCrisisScenario?: boolean;
  initialDocument?: 'primary' | 'crisis';
}

export function ControlledCaseViewerModal({
  isOpen,
  onClose,
  participantId = 'COM-041 (Alpha Capital)',
  hasCrisisScenario = true,
  initialDocument = 'primary',
}: ControlledCaseViewerModalProps) {
  const [activeDocument, setActiveDocument] = useState<'primary' | 'crisis'>(initialDocument);
  const [copyWarning, setCopyWarning] = useState<string | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isOpen) {
      setActiveDocument(initialDocument);
    }
  }, [isOpen, initialDocument]);

  useEffect(() => {
    if (contentRef.current) {
      contentRef.current.scrollTop = 0;
    }
  }, [activeDocument]);

  useEffect(() => {
    if (!isOpen) return;

    // Prevent copy, print, and context menu shortcuts, and allow Esc to close
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && ['c', 'p', 's', 'u', 'a'].includes(e.key.toLowerCase())) {
        e.preventDefault();
        setCopyWarning(`Action Ctrl+${e.key.toUpperCase()} is restricted by the anti-copy inspection perimeter.`);
        setTimeout(() => setCopyWarning(null), 3000);
      }
    };

    const handleContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      setCopyWarning('Right-click context menu is disabled for protected competition materials.');
      setTimeout(() => setCopyWarning(null), 3000);
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('contextmenu', handleContextMenu);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('contextmenu', handleContextMenu);
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const cleanParticipant = !participantId || participantId.includes('mock_session')
    ? 'COM-041 (Alpha Capital)'
    : participantId;
  const timestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const watermarkText = `${cleanParticipant} • MICFE COMMERCIUM 3.0 • IP: 127.0.0.1 • ${timestamp}`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-background/80 backdrop-blur-md select-none"
      onContextMenu={(e) => e.preventDefault()}
      onClick={onClose}
    >
      <div
        className="relative flex flex-col h-[90vh] w-full max-w-5xl rounded-2xl border border-border bg-card shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3.5 bg-muted/40 shrink-0">
          <div>
            <h3 className="font-display text-lg text-foreground font-semibold">
              Controlled Case Viewer
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              Document watermarked for: <span className="font-semibold text-primary font-mono">{cleanParticipant}</span>
            </p>
          </div>

          <div className="flex items-center gap-4 sm:gap-5">
            {/* Document Switcher */}
            <div className="flex items-center gap-1 rounded-xl bg-secondary/60 p-1 border border-border/80 shadow-xs">
              <button
                type="button"
                onClick={() => {
                  if (activeDocument === 'primary') {
                    onClose();
                  } else {
                    setActiveDocument('primary');
                  }
                }}
                className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
                  activeDocument === 'primary'
                    ? 'bg-card text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
                title={activeDocument === 'primary' ? 'Click to close case brief' : 'Switch to Primary Case Brief'}
              >
                Primary Case Brief
              </button>
              {hasCrisisScenario && (
                <button
                  type="button"
                  onClick={() => {
                    if (activeDocument === 'crisis') {
                      onClose();
                    } else {
                      setActiveDocument('crisis');
                    }
                  }}
                  style={{
                    backgroundColor: activeDocument === 'crisis' ? '#e0533c' : 'transparent',
                    color: activeDocument === 'crisis' ? '#ffffff' : '#e0533c',
                  }}
                  className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
                    activeDocument === 'crisis'
                      ? 'shadow-xs'
                      : 'hover:bg-[#e0533c]/10'
                  }`}
                  title={activeDocument === 'crisis' ? 'Click to close crisis scenario' : 'Switch to Crisis Scenario'}
                >
                  Crisis Scenario 2.0
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onClose();
              }}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl border border-border bg-background hover:bg-destructive/10 hover:text-destructive hover:border-destructive/30 text-xs font-semibold text-foreground transition-all cursor-pointer shadow-xs shrink-0"
              title="Close case brief (Esc)"
              aria-label="Close case brief"
            >
              <X className="h-3.5 w-3.5" />
              <span>Close</span>
            </button>
          </div>
        </div>

        {/* Copy/Print Warning Toast */}
        {copyWarning && (
          <div className="absolute top-16 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 rounded-xl border border-coral/30 bg-card px-4 py-2.5 text-xs font-medium text-coral shadow-lg animate-in fade-in slide-in-from-top-2">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>{copyWarning}</span>
          </div>
        )}

        {/* Document Content Canvas Area with Dynamic Diagonal Watermark */}
        <div ref={contentRef} className="relative flex-1 overflow-y-auto p-6 sm:p-12 font-sans bg-background">
          {/* Subtle Secure Watermark (SVG background pattern behind text) */}
          <div
            className="pointer-events-none absolute inset-0 select-none overflow-hidden"
            style={{
              zIndex: 1,
              backgroundImage: `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='440' height='240'><text x='20' y='140' fill='%23a1a1aa' font-size='11' font-family='monospace' font-weight='600' opacity='0.12' transform='rotate(-25 220 120)'>${encodeURIComponent(watermarkText)}</text></svg>")`,
              backgroundRepeat: 'repeat',
            }}
            aria-hidden="true"
          />

          {/* Document Content */}
          {activeDocument === 'primary' ? (
            <div className="relative max-w-3xl mx-auto space-y-6 text-foreground leading-relaxed" style={{ zIndex: 2 }}>
              <div className="border-b border-border pb-4">
                <span className="text-xs uppercase tracking-widest text-primary font-mono font-bold">
                  Commercium 3.0 · Flagship Case 01
                </span>
                <h1 className="font-display text-2xl sm:text-3xl font-bold mt-2">
                  Acquisition Valuation & Synergy Model for NeoLogix Technologies
                </h1>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground mt-2 font-mono">
                  <span>Author: MICFE Case Development Cell</span>
                  <span>•</span>
                  <span>Released: Round 2</span>
                  <span>•</span>
                  <span>Target Due: 11:00 AM</span>
                </div>
              </div>

              <section className="space-y-3">
                <h2 className="font-display text-xl font-bold text-foreground">1. Executive Overview</h2>
                <p className="text-sm text-muted-foreground leading-relaxed">
                  NeoLogix Technologies is a high-growth autonomous supply-chain logistics company operating across
                  Southeast Asia. In Q3 2025, Apex Holdings proposed a strategic buyout offering an enterprise valuation
                  of $420M. Your team acts as the buy-side investment banking advisory committee appointed to evaluate
                  the cash-flow forecast, cost of capital, and potential restructuring synergies.
                </p>
              </section>

              <section className="space-y-3">
                <h2 className="font-display text-xl font-bold text-foreground">2. Financial Model Specifications</h2>
                <div className="rounded-xl border border-border bg-card/60 p-4 font-mono text-xs space-y-2">
                  <div className="flex justify-between py-1 border-b border-border/40">
                    <span className="text-muted-foreground">Historical Revenue (FY25):</span>
                    <span className="font-bold text-foreground">$118.4 Million</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-border/40">
                    <span className="text-muted-foreground">Projected CAGR (5 Years):</span>
                    <span className="font-bold text-foreground">14.2%</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-border/40">
                    <span className="text-muted-foreground">Operating Margin (EBITDA):</span>
                    <span className="font-bold text-foreground">22.5%</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-border/40">
                    <span className="text-muted-foreground">Terminal Growth Rate (g):</span>
                    <span className="font-bold text-foreground">2.5%</span>
                  </div>
                  <div className="flex justify-between py-1">
                    <span className="text-muted-foreground">Risk-Free Rate (Rf) & ERP:</span>
                    <span className="font-bold text-foreground">Rf = 4.25%, ERP = 5.75%</span>
                  </div>
                </div>
              </section>

              <section className="space-y-3">
                <h2 className="font-display text-xl font-bold text-foreground">3. Core Deliverables</h2>
                <ul className="list-disc list-inside text-sm text-muted-foreground space-y-2 pl-2">
                  <li>Detailed DCF valuation model with sensitivity tables on WACC vs. Terminal Growth.</li>
                  <li>Comparable company analysis (EV/EBITDA, P/E multiples across 4 global peers).</li>
                  <li>Synergy analysis deck outlining $24M in projected cost rationalizations over 36 months.</li>
                  <li>Single PDF deliverable (Max 50MB) uploaded before the deadline window closes.</li>
                </ul>
              </section>
            </div>
          ) : (
            <div className="relative max-w-3xl mx-auto space-y-6 text-foreground leading-relaxed" style={{ zIndex: 2 }}>
              <div className="rounded-xl border border-[#e0533c]/40 bg-[#e0533c]/10 p-5">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#e0533c] text-white font-bold shrink-0">
                    <AlertTriangle className="h-5 w-5" />
                  </div>
                  <div>
                    <span className="text-xs uppercase tracking-widest text-[#e0533c] font-mono font-bold">
                      Emergency Case Amendment · Crisis Scenario 2.0
                    </span>
                    <h2 className="font-display text-2xl font-bold text-foreground mt-0.5">
                      Supply Chain Tariff Shock & Currency Devaluation
                    </h2>
                  </div>
                </div>
                <p className="mt-3 text-xs text-muted-foreground leading-relaxed">
                  Official amendment broadcast by the organizing committee. All valuation assumptions must incorporate
                  the following macro shock into your final pitch and sensitivity analysis.
                </p>
              </div>

              <section className="space-y-3">
                <h3 className="font-display text-lg font-bold text-foreground">Crisis Event Parameters</h3>
                <div className="rounded-xl border border-border bg-card/60 p-4 font-mono text-xs space-y-2">
                  <div className="flex justify-between py-1 border-b border-border/40">
                    <span className="text-[#e0533c]">Tariff Imposition:</span>
                    <span className="font-bold text-foreground">+18% on regional cross-border logistics</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-border/40">
                    <span className="text-[#e0533c]">Currency Depreciation:</span>
                    <span className="font-bold text-foreground">Local currency depreciates 7.5% against USD</span>
                  </div>
                  <div className="flex justify-between py-1">
                    <span className="text-[#e0533c]">Required Action:</span>
                    <span className="font-bold text-foreground">Incorporate stress-test downside scenario in deck</span>
                  </div>
                </div>
              </section>

              <section className="space-y-2">
                <h3 className="font-display text-lg font-bold text-foreground">Judging Criterion Revision</h3>
                <p className="text-sm text-muted-foreground leading-relaxed">
                  Judges will allocate 20% of the financial analysis weighting to resilience planning and your
                  team&apos;s mitigation strategy regarding this crisis amendment.
                </p>
              </section>
            </div>
          )}
        </div>

        {/* Footer Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-6 py-3 bg-muted/30 text-xs text-muted-foreground shrink-0 font-mono">
          <div className="flex items-center gap-2">
            <Lock className="h-3.5 w-3.5 text-primary" />
            <span>Digital Rights Management: Copy, Cut, and Print Disabled</span>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
            className="px-4 py-1.5 rounded-lg bg-secondary hover:bg-accent text-foreground font-semibold text-xs border border-border transition-colors cursor-pointer shadow-xs font-sans"
          >
            Close Brief
          </button>
        </div>
      </div>
    </div>
  );
}
