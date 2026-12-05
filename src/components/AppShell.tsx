'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { logoutAction } from '@/app/actions/auth';
import {
  LogOut,
  LucideIcon,
  X,
  Menu,
  AlertCircle,
  CheckCircle2,
  ArrowRight,
  Settings,
} from 'lucide-react';

export interface NavItem {
  label: string;
  icon: LucideIcon;
  active?: boolean;
  onClick?: () => void;
  href?: string;
}

export interface SidebarCard {
  label: string;
  value: string;
  tone?: 'sage' | 'sand' | 'warm';
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

export interface AppShellProps {
  role: string;
  user?: string;
  nav: NavItem[];
  navGroups?: NavGroup[];
  title: React.ReactNode;
  subtitle?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
  portalVariant?: 'participant' | 'judge' | 'coordinator' | 'admin';
  portalBadge?: string;
  sidebarCards?: SidebarCard[];
  headerVariant?: 'room-head' | 'page-head' | 'topline' | 'admin';
  eyebrow?: string;
  headerMeta?: React.ReactNode;
  onGrievanceClick?: () => void;
  bottomAction?: {
    label: string;
    onClick: () => void;
    icon?: LucideIcon;
  };
}

export function AppShell({
  role,
  user = 'User',
  nav,
  navGroups,
  title,
  subtitle,
  actions,
  children,
  portalVariant = 'participant',
  portalBadge,
  sidebarCards,
  headerVariant = 'page-head',
  eyebrow = 'COMMERCIUM 3.0',
  headerMeta,
  onGrievanceClick,
  bottomAction,
}: AppShellProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [grievanceOpen, setGrievanceOpen] = useState(false);
  const [grievanceSubject, setGrievanceSubject] = useState('');
  const [grievanceMessage, setGrievanceMessage] = useState('');
  const [grievanceSent, setGrievanceSent] = useState(false);
  const [grievanceSubmitting, setGrievanceSubmitting] = useState(false);
  const [grievanceError, setGrievanceError] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    if (!mobileMenuOpen && !grievanceOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (grievanceOpen) setGrievanceOpen(false);
        else if (mobileMenuOpen) setMobileMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileMenuOpen, grievanceOpen]);

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await logoutAction();
    } catch {
      window.location.href = '/login';
    }
  };

  const badgeText =
    portalBadge ||
    (portalVariant === 'judge'
      ? 'JUDGING PORTAL'
      : portalVariant === 'coordinator'
      ? 'COORDINATOR PORTAL'
      : portalVariant === 'admin'
      ? 'ADMIN PORTAL'
      : 'PARTICIPANT PORTAL');

  const resolvedGroups: NavGroup[] =
    navGroups && navGroups.length > 0
      ? navGroups
      : [{ label: 'MENU', items: nav }];

  const allNavItems = resolvedGroups.flatMap((g) => g.items);

  const handleGrievance = () => {
    if (onGrievanceClick) {
      onGrievanceClick();
      return;
    }
    setGrievanceSent(false);
    setGrievanceOpen(true);
  };

  const handleGrievanceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (grievanceSubmitting) return;
    setGrievanceSubmitting(true);
    setGrievanceError(null);
    try {
      const res = await fetch('/api/grievance', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subject: grievanceSubject,
          message: grievanceMessage,
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok || !payload?.success) {
        setGrievanceError(payload?.error || `Failed to submit grievance (HTTP ${res.status}).`);
        return;
      }
      setGrievanceSent(true);
      setTimeout(() => {
        setGrievanceOpen(false);
        setGrievanceSubject('');
        setGrievanceMessage('');
        setGrievanceSent(false);
        setGrievanceError(null);
      }, 1400);
    } catch {
      setGrievanceError('Unable to reach server to submit grievance.');
    } finally {
      setGrievanceSubmitting(false);
    }
  };

  const renderNavButton = (item: NavItem, closeMobile = false) => {
    const Icon = item.icon;
    const className = `cm-nav-btn ${item.active ? 'active' : ''}`;
    const inner = (
      <>
        <span className="cm-nav-ico">
          <Icon className="h-4 w-4" />
        </span>
        <span className="truncate">{item.label}</span>
      </>
    );

    if (item.href) {
      return (
        <Link
          key={item.label}
          href={item.href}
          onClick={() => closeMobile && setMobileMenuOpen(false)}
          className={className}
        >
          {inner}
        </Link>
      );
    }

    return (
      <button
        key={item.label}
        type="button"
        onClick={() => {
          item.onClick?.();
          if (closeMobile) setMobileMenuOpen(false);
        }}
        className={className}
      >
        {inner}
      </button>
    );
  };

  const BottomIcon = bottomAction?.icon || Settings;

  return (
    <div className="cm-portal-shell" data-variant={portalVariant}>
      {/* Desktop Sidebar */}
      <aside className="cm-sidebar">
        <div className="cm-brand">
          <Link href="/" className="block hover:opacity-90 transition-opacity">
            <img
              src="/mahe-micfe-logo-color.png"
              alt="Manipal Institute of Commerce, Finance & Economics Bengaluru"
              className="cm-brand-logo"
            />
          </Link>
          <div className="cm-portal-pill">{badgeText}</div>
        </div>

        {sidebarCards && sidebarCards.length > 0 && (
          <div className="cm-side-cards">
            {sidebarCards.map((card) => (
              <div
                key={card.label}
                className="cm-side-card"
                data-tone={card.tone || 'sage'}
              >
                <span className="cm-side-card-label">{card.label}</span>
                <strong className="cm-side-card-value">{card.value}</strong>
              </div>
            ))}
          </div>
        )}

        <div className="flex-1 overflow-y-auto">
          {resolvedGroups.map((group) => (
            <div key={group.label}>
              <div className="cm-nav-group-label">{group.label}</div>
              <nav className="cm-nav-list">
                {group.items.map((item) => renderNavButton(item))}
              </nav>
            </div>
          ))}
        </div>

        <div className="cm-portal-bottom">
          {bottomAction ? (
            <button
              type="button"
              onClick={bottomAction.onClick}
              className="cm-bottom-link"
            >
              <BottomIcon className="h-4 w-4 shrink-0" />
              <span>{bottomAction.label}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleGrievance}
              className="cm-bottom-link"
            >
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>Grievance</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleLogout}
            disabled={loggingOut}
            className="cm-bottom-link logout"
          >
            <LogOut className="h-4 w-4 shrink-0" />
            <span>{loggingOut ? 'Logging out…' : 'Log out →'}</span>
          </button>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex min-w-0 flex-col">
        {/* Mobile Top Bar */}
        <header className="cm-mobile-bar">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-[#e3d9ce] bg-white text-[#554f48] cursor-pointer focus-visible:outline-2 focus-visible:outline-[#F79548]"
              aria-label="Open menu"
              aria-expanded={mobileMenuOpen}
            >
              <Menu className="h-5 w-5" />
            </button>
            <img
              src="/mahe-micfe-logo-color.png"
              alt="MICFE Bengaluru"
              className="h-8 w-auto object-contain"
            />
          </div>
          <span
            className="rounded-md px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider text-white"
            style={{
              background:
                portalVariant === 'participant'
                  ? 'linear-gradient(100deg, #F79548, #e95a2a)'
                  : portalVariant === 'admin'
                  ? '#bd633d'
                  : '#C94727',
            }}
          >
            {role}
          </span>
        </header>

        {/* Mobile Slide-Over Drawer */}
        {mobileMenuOpen && (
          <div className="fixed inset-0 z-50 flex">
            <div
              className="fixed inset-0 bg-black/50"
              onClick={() => setMobileMenuOpen(false)}
            />
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Portal navigation"
              className="relative z-50 flex w-72 max-w-[85vw] flex-col overflow-y-auto bg-[#fffdf9] p-5 shadow-2xl border-r border-[#e8e1d8]"
            >
              <div className="flex items-center justify-between pb-4 border-b border-[#e8e1d8]">
                <img
                  src="/mahe-micfe-logo-color.png"
                  alt="MICFE Bengaluru"
                  className="h-9 w-auto object-contain"
                />
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[#655b54] hover:bg-[#f5efe6] cursor-pointer"
                  aria-label="Close menu"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <div className="cm-portal-pill mb-4">{badgeText}</div>

              {sidebarCards && sidebarCards.length > 0 && (
                <div className="cm-side-cards !my-2">
                  {sidebarCards.map((card) => (
                    <div
                      key={card.label}
                      className="cm-side-card"
                      data-tone={card.tone || 'sage'}
                    >
                      <span className="cm-side-card-label">{card.label}</span>
                      <strong className="cm-side-card-value">{card.value}</strong>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex-1 overflow-y-auto py-2">
                {resolvedGroups.map((group) => (
                  <div key={group.label}>
                    <div className="cm-nav-group-label">{group.label}</div>
                    <nav className="cm-nav-list">
                      {group.items.map((item) => renderNavButton(item, true))}
                    </nav>
                  </div>
                ))}
              </div>

              <div className="cm-portal-bottom">
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    handleGrievance();
                  }}
                  className="cm-bottom-link"
                >
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>Grievance</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    handleLogout();
                  }}
                  disabled={loggingOut}
                  className="cm-bottom-link logout"
                >
                  <LogOut className="h-4 w-4 shrink-0" />
                  <span>{loggingOut ? 'Logging out…' : 'Log out →'}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Main Content */}
        <main className="cm-main">
          {headerVariant === 'room-head' ? (
            <header className="cm-room-head">
              <div className="flex flex-wrap items-start justify-between gap-4 relative z-10">
                <div>
                  <div className="cm-eyebrow">{eyebrow}</div>
                  <h1>{title}</h1>
                  {subtitle && <p>{subtitle}</p>}
                  {headerMeta}
                </div>
                {actions && <div className="flex items-center gap-2">{actions}</div>}
              </div>
            </header>
          ) : (
            <header className="cm-page-head">
              <div>
                <div className="cm-eyebrow">{eyebrow}</div>
                <h1 className="cm-page-title">{title}</h1>
                {subtitle && <p className="cm-page-subtitle">{subtitle}</p>}
                {headerMeta}
              </div>
              {actions && <div className="flex flex-wrap items-center gap-2.5">{actions}</div>}
            </header>
          )}

          {children}
        </main>
      </div>

      {/* Built-in Grievance Modal */}
      {grievanceOpen && (
        <div className="cm-modal-backdrop" onClick={() => setGrievanceOpen(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Submit Grievance"
            className="cm-modal-card"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="cm-modal-header">
              <div>
                <div className="cm-eyebrow">COMMERCIUM 3.0</div>
                <h2 className="text-lg font-extrabold text-[#292521] mt-1 m-0">
                  Submit Grievance
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setGrievanceOpen(false)}
                className="cm-modal-close"
                aria-label="Close modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {grievanceSent ? (
              <div className="flex items-center gap-2.5 rounded-xl bg-[#eaf5ee] border border-[#cde5d5] p-4 text-sm font-semibold text-[#26784f]">
                <CheckCircle2 className="h-5 w-5 shrink-0" />
                <span>Grievance logged and routed to your room coordinator.</span>
              </div>
            ) : (
              <form onSubmit={handleGrievanceSubmit} className="space-y-3">
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-[#786f66] mb-1">
                    Subject ({user})
                  </label>
                  <input
                    type="text"
                    required
                    value={grievanceSubject}
                    onChange={(e) => setGrievanceSubject(e.target.value)}
                    placeholder="e.g. Timer discrepancy or upload issue"
                    className="w-full rounded-lg border border-[#e3d9d1] px-3 py-2 text-sm text-[#292521] outline-none focus:border-[#F79548]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-[#786f66] mb-1">
                    Details
                  </label>
                  <textarea
                    required
                    rows={4}
                    value={grievanceMessage}
                    onChange={(e) => setGrievanceMessage(e.target.value)}
                    placeholder={
                      portalVariant === 'coordinator' || portalVariant === 'admin'
                        ? 'Describe the issue or escalation for the audit log...'
                        : 'Describe the issue clearly for the room coordinator...'
                    }
                    className="w-full rounded-lg border border-[#e3d9d1] px-3 py-2 text-sm text-[#292521] outline-none focus:border-[#F79548]"
                  />
                </div>
                {grievanceError && (
                  <div className="rounded-lg border border-[#f5c2b8] bg-[#fbe9e3] px-3 py-2 text-xs font-medium text-[#c94727]">
                    {grievanceError}
                  </div>
                )}
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setGrievanceOpen(false)}
                    className="cm-top-action"
                  >
                    Cancel
                  </button>
                  <button type="submit" disabled={grievanceSubmitting} className="cm-btn-orange">
                    <span>{grievanceSubmitting ? 'Submitting…' : 'Submit Grievance'}</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function Section({
  title,
  action,
  children,
  className = '',
}: {
  title?: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`cm-panel ${className}`}>
      {title && (
        <div className="cm-panel-head">
          <h2>{title}</h2>
          {action}
        </div>
      )}
      <div className="p-5">{children}</div>
    </section>
  );
}

export function StatCard({
  label,
  value,
  hint,
  icon: Icon,
}: {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  icon: LucideIcon;
}) {
  return (
    <div className="cm-admin-stat">
      <div className="flex items-center justify-between">
        <span className="cm-admin-stat-name">{label}</span>
        <span className="rounded-lg bg-[#f6f2ec] p-2 text-[#A66A3A]">
          <Icon className="h-4 w-4" />
        </span>
      </div>
      <div className="cm-admin-stat-num mt-2">{value}</div>
      {hint && <div className="cm-admin-stat-hint mt-1">{hint}</div>}
    </div>
  );
}

export type BadgeTone = 'success' | 'warn' | 'danger' | 'muted' | 'info';

const BADGE_STYLES: Record<BadgeTone, string> = {
  success: 'bg-[#eaf5ee] text-[#26784f] px-2.5 py-0.5 rounded-full font-bold',
  warn: 'bg-[#fff3e6] text-[#9b5b25] px-2.5 py-0.5 rounded-full font-bold',
  danger: 'bg-[#fff0ed] text-[#bd5145] px-2.5 py-0.5 rounded-full font-bold',
  muted: 'bg-[#f6f2ec] text-[#786f66] px-2.5 py-0.5 rounded-full font-semibold',
  info: 'bg-[#EEF4ED] text-[#2d6a4f] px-2.5 py-0.5 rounded-full font-bold',
};

export function Badge({
  tone = 'muted',
  children,
  className = '',
}: {
  tone?: BadgeTone;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span className={`inline-flex items-center text-xs ${BADGE_STYLES[tone]} ${className}`}>
      {children}
    </span>
  );
}

export function Button({
  variant = 'primary',
  children,
  className = '',
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'outline' | 'ghost' | 'danger';
}) {
  const variantStyles = {
    primary:
      'bg-[#F79548] hover:bg-[#e98231] text-white font-bold shadow-xs',
    outline:
      'border border-[#e3d9d1] bg-white text-[#292521] hover:bg-[#fbf9f5] font-semibold',
    ghost:
      'text-[#655b54] hover:bg-[#f5efe6] hover:text-[#292521] font-semibold',
    danger:
      'bg-[#C94727] text-white hover:bg-[#b53d20] font-bold shadow-xs',
  };

  return (
    <button
      {...props}
      className={`inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-xs sm:text-sm transition-colors outline-none disabled:opacity-50 disabled:pointer-events-none cursor-pointer ${variantStyles[variant]} ${className}`}
    >
      {children}
    </button>
  );
}
