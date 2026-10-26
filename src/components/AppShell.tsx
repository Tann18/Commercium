'use client';

import React from 'react';
import Link from 'next/link';
import {
  Bell,
  Search,
  LogOut,
  LucideIcon
} from 'lucide-react';

export interface NavItem {
  label: string;
  icon: LucideIcon;
  active?: boolean;
  onClick?: () => void;
  href?: string;
}

export interface AppShellProps {
  role: string;
  user?: string;
  nav: NavItem[];
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}

export function AppShell({
  role,
  user = 'User',
  nav,
  title,
  subtitle,
  actions,
  children,
}: AppShellProps) {
  const userInitials = (user || 'US').slice(0, 2).toUpperCase();

  return (
    <div className="flex min-h-screen bg-background text-foreground">
      {/* Sidebar */}
      <aside className="hidden w-64 shrink-0 flex-col bg-sidebar text-sidebar-foreground md:flex">
        <div className="h-1 bg-brand-gradient" />
        <div className="px-6 py-6">
          <Link href="/" className="font-display text-2xl text-sidebar-accent-foreground hover:opacity-90 transition-opacity">
            Commercium 3.0
          </Link>
          <div className="mt-1 text-xs uppercase tracking-[0.2em] text-sidebar-primary">
            {role}
          </div>
        </div>

        <nav className="flex-1 space-y-1 px-3">
          {nav.map((item) => {
            const Icon = item.icon;
            const content = (
              <>
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </>
            );

            const className = `flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
              item.active
                ? 'bg-sidebar-primary text-sidebar-primary-foreground shadow-sm'
                : 'text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground'
            }`;

            if (item.href) {
              return (
                <Link key={item.label} href={item.href} className={className}>
                  {content}
                </Link>
              );
            }

            return (
              <button
                key={item.label}
                type="button"
                onClick={item.onClick}
                className={className}
              >
                {content}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-sidebar-border p-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-sidebar-primary text-sm font-bold text-sidebar-primary-foreground">
              {userInitials}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold text-sidebar-accent-foreground">
                {user}
              </div>
              <div className="text-xs opacity-70 capitalize">{role}</div>
            </div>
            <Link
              href="/login"
              className="rounded-md p-2 hover:bg-sidebar-accent text-sidebar-foreground transition-colors"
              aria-label="Sign out"
              title="Sign out"
            >
              <LogOut className="h-4 w-4" />
            </Link>
          </div>
        </div>
      </aside>

      {/* Main Container */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Header */}
        <header className="flex h-16 items-center justify-between border-b bg-card px-6">
          <div className="flex items-center gap-4">
            <Link href="/">
              <img
                src="/mice-logo-transparent.png"
                alt="MICFE Bengaluru"
                className="h-10 object-contain object-left"
              />
            </Link>
          </div>

          <div className="flex items-center gap-3">
            <div className="hidden items-center gap-2 rounded-lg border bg-background px-3 py-2 text-sm text-muted-foreground lg:flex">
              <Search className="h-4 w-4" />
              <input
                type="text"
                placeholder="Search…"
                className="w-48 bg-transparent outline-none text-foreground placeholder:text-muted-foreground text-sm"
              />
            </div>
            <button
              type="button"
              className="relative rounded-lg border p-2 text-muted-foreground hover:bg-accent transition-colors"
              aria-label="Notifications"
            >
              <Bell className="h-4 w-4" />
              <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-coral" />
            </button>
          </div>
        </header>

        {/* Content Area */}
        <main className="flex-1 p-6 lg:p-8">
          <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="font-display text-3xl text-foreground tracking-tight">
                {title}
              </h1>
              {subtitle && (
                <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>
              )}
            </div>
            {actions && <div className="flex items-center gap-2">{actions}</div>}
          </div>
          {children}
        </main>
      </div>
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
    <section className={`rounded-xl border bg-card p-5 ${className}`}>
      {title && (
        <div className="mb-4 flex items-center justify-between">
          <h2 className="font-semibold text-card-foreground">{title}</h2>
          {action}
        </div>
      )}
      {children}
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
    <div className="rounded-xl border bg-card p-5 shadow-sm">
      <div className="flex items-center justify-between">
        <span className="text-sm text-muted-foreground font-medium">{label}</span>
        <span className="rounded-lg bg-secondary p-2 text-secondary-foreground">
          <Icon className="h-4 w-4" />
        </span>
      </div>
      <div className="mt-3 font-display text-3xl text-foreground font-semibold">
        {value}
      </div>
      {hint && <div className="mt-1 text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}

export type BadgeTone = 'success' | 'warn' | 'danger' | 'muted' | 'info';

const BADGE_STYLES: Record<BadgeTone, string> = {
  success: 'text-success font-semibold',
  warn: 'text-primary font-semibold',
  danger: 'text-coral font-semibold',
  muted: 'text-muted-foreground font-medium',
  info: 'text-sky-500 font-semibold',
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
    <span
      className={`inline-flex items-center text-xs ${BADGE_STYLES[tone]} ${className}`}
    >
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
      'bg-brand-gradient text-primary-foreground shadow-sm hover:opacity-95 font-semibold',
    outline:
      'border border-border bg-card text-foreground hover:bg-accent hover:text-accent-foreground font-medium',
    ghost:
      'text-muted-foreground hover:bg-accent hover:text-foreground font-medium',
    danger:
      'bg-coral text-white shadow-sm hover:opacity-90 font-semibold',
  };

  return (
    <button
      {...props}
      className={`inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm transition-all outline-none focus:ring-2 focus:ring-ring/30 disabled:opacity-50 disabled:pointer-events-none ${variantStyles[variant]} ${className}`}
    >
      {children}
    </button>
  );
}
