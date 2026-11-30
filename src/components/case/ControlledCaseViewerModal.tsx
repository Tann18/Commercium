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
      className="cm-case-backdrop"
      onContextMenu={(e) => e.preventDefault()}
      onClick={onClose}
    >
      <div
        className="cm-case-modal"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header Bar */}
        <div className="cm-case-header">
          <div>
            <h3 className="text-lg font-extrabold text-[#292521] m-0">
              Controlled Case Viewer
            </h3>
            <p className="text-xs text-[#786f66] mt-0.5 mb-0">
              Document watermarked for:{' '}
              <span className="font-semibold text-[#a85d2b] font-mono">{cleanParticipant}</span>
            </p>
          </div>

          <div className="cm-actions-row">
            {/* Document Switcher */}
            <div className="flex items-center gap-1 rounded-xl bg-[#f3eee6] p-1 border border-[#e5dfd5]">
              <button
                type="button"
                onClick={() => setActiveDocument('primary')}
                className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
                  activeDocument === 'primary'
                    ? 'bg-white text-[#292521] shadow-xs'
                    : 'text-[#786f66] hover:text-[#292521]'
                }`}
              >
                Primary Case Brief
              </button>
              {hasCrisisScenario && (
                <button
                  type="button"
                  onClick={() => setActiveDocument('crisis')}
                  style={{
                    backgroundColor: activeDocument === 'crisis' ? '#d85b49' : 'transparent',
                    color: activeDocument === 'crisis' ? '#ffffff' : '#d85b49',
                  }}
                  className="px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer"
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
              className="cm-top-action"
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
          <div className="mx-6 mt-3 flex items-center gap-2 rounded-xl border border-[#f3c6bf] bg-[#fff0ed] px-4 py-2.5 text-xs font-medium text-[#bd5145] shrink-0">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>{copyWarning}</span>
          </div>
        )}

        {/* Document Content Canvas Area with Dynamic Diagonal Watermark */}
        <div ref={contentRef} className="cm-case-body">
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
            <div className="cm-case-doc">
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
            <div className="cm-case-doc">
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
