'use client';

import React, { useState, useRef, useEffect } from 'react';
import Link from 'next/link';
import {
  Bell,
  Search,
  LogOut,
  LucideIcon,
  X,
  ArrowRight,
  Inbox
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

  const [showNotifications, setShowNotifications] = useState(false);
  const [notifications, setNotifications] = useState([
    {
      id: '1',
      title: 'Round 2 Case Release',
      description: 'Case documents published and released for active rooms.',
      time: '12m ago',
      unread: true,
      category: 'Announcements',
    },
    {
      id: '2',
      title: 'Scoring Criteria Locked',
      description: 'Round 1 scoring criteria frozen. Banker\'s Rounding verification complete.',
      time: '35m ago',
      unread: true,
      category: 'System',
    },
    {
      id: '3',
      title: 'Audit Chain Head Verified',
      description: 'Append-only cryptographic hash validation passed for block #147.',
      time: '2h ago',
      unread: true,
      category: 'Security',
    },
    {
      id: '4',
      title: 'Platform Concurrency Normal',
      description: 'S3 presigned upload leases performing at <40ms latency.',
      time: '5h ago',
      unread: false,
      category: 'Telemetry',
    },
  ]);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchContainerRef = useRef<HTMLDivElement>(null);
  const notifContainerRef = useRef<HTMLDivElement>(null);

  const unreadCount = notifications.filter((n) => n.unread).length;

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(true);
        setTimeout(() => searchInputRef.current?.focus(), 50);
      }
      if (e.key === 'Escape') {
        setSearchOpen(false);
        setShowNotifications(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Click outside listener
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(e.target as Node)
      ) {
        setSearchOpen(false);
      }
      if (
        notifContainerRef.current &&
        !notifContainerRef.current.contains(e.target as Node)
      ) {
        setShowNotifications(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const quickLinks = [
    { label: 'Admin Console', category: 'Portal', href: '/admin' },
    { label: 'Coordinator Hub', category: 'Portal', href: '/coordinator' },
    { label: 'Judge Panel', category: 'Portal', href: '/judge' },
    { label: 'Participant Dashboard', category: 'Portal', href: '/participant' },
    { label: 'Home Page', category: 'Navigation', href: '/' },
    { label: 'Switch Portal / Role', category: 'Navigation', href: '/login' },
  ];

  const filteredNav = nav.filter((item) =>
    item.label.toLowerCase().includes(searchQuery.toLowerCase().trim())
  );

  const filteredQuickLinks = quickLinks.filter((link) =>
    link.label.toLowerCase().includes(searchQuery.toLowerCase().trim())
  );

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
            {/* Search Bar & Dropdown Container */}
            <div ref={searchContainerRef} className="relative">
              {/* Desktop Search input */}
              <div
                onClick={() => {
                  setSearchOpen(true);
                  searchInputRef.current?.focus();
                }}
                className={`hidden items-center gap-2 rounded-lg border bg-background px-3 py-2 text-sm transition-all lg:flex cursor-text ${
                  searchOpen ? 'border-primary ring-2 ring-primary/20 w-72' : 'w-56 text-muted-foreground hover:border-border/80'
                }`}
              >
                <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    if (!searchOpen) setSearchOpen(true);
                  }}
                  onFocus={() => setSearchOpen(true)}
                  placeholder="Search… (Ctrl+K)"
                  className="w-full bg-transparent outline-none text-foreground placeholder:text-muted-foreground text-sm"
                />
                {searchQuery ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSearchQuery('');
                      searchInputRef.current?.focus();
                    }}
                    className="p-0.5 hover:text-foreground text-muted-foreground cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                ) : (
                  <kbd className="hidden sm:inline-flex select-none items-center gap-1 rounded border border-border bg-muted px-1.5 py-0.5 text-[10px] font-mono font-medium text-muted-foreground">
                    Ctrl K
                  </kbd>
                )}
              </div>

              {/* Mobile Search Toggle Button */}
              <button
                type="button"
                onClick={() => {
                  setSearchOpen(!searchOpen);
                  if (!searchOpen) setTimeout(() => searchInputRef.current?.focus(), 50);
                }}
                className="lg:hidden relative rounded-lg border p-2 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer"
                aria-label="Search"
              >
                <Search className="h-4 w-4" />
              </button>

              {/* Live Search Results Dropdown */}
              {searchOpen && (
                <div className="absolute right-0 lg:left-0 top-full mt-2 w-80 sm:w-96 rounded-xl border border-border bg-card shadow-2xl p-2 z-50 animate-in fade-in-0 zoom-in-95">
                  <div className="lg:hidden mb-2 px-1">
                    <div className="flex items-center gap-2 rounded-lg border bg-background px-3 py-2 text-sm">
                      <Search className="h-4 w-4 text-muted-foreground" />
                      <input
                        type="text"
                        autoFocus
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search tabs, portals…"
                        className="w-full bg-transparent outline-none text-foreground text-sm"
                      />
                      {searchQuery && (
                        <button type="button" onClick={() => setSearchQuery('')}>
                          <X className="h-3.5 w-3.5 text-muted-foreground" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="max-h-80 overflow-y-auto space-y-3 p-1">
                    {/* Navigation Tabs */}
                    {filteredNav.length > 0 && (
                      <div>
                        <div className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                          Tabs in {title}
                        </div>
                        <div className="space-y-0.5 mt-1">
                          {filteredNav.map((item) => {
                            const Icon = item.icon;
                            return (
                              <button
                                key={item.label}
                                type="button"
                                onClick={() => {
                                  if (item.onClick) item.onClick();
                                  setSearchOpen(false);
                                  setSearchQuery('');
                                }}
                                className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-sm text-foreground hover:bg-accent/60 transition-colors text-left cursor-pointer"
                              >
                                <div className="flex items-center gap-2.5 min-w-0">
                                  <div className="flex h-7 w-7 items-center justify-center rounded-md bg-secondary text-secondary-foreground shrink-0">
                                    <Icon className="h-3.5 w-3.5" />
                                  </div>
                                  <span className="truncate font-medium">{item.label}</span>
                                </div>
                                <span className="text-[11px] text-muted-foreground font-mono">Current Page</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Quick Portals & Links */}
                    {filteredQuickLinks.length > 0 && (
                      <div>
                        <div className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                          Quick Navigation
                        </div>
                        <div className="space-y-0.5 mt-1">
                          {filteredQuickLinks.map((link) => (
                            <Link
                              key={link.label}
                              href={link.href}
                              onClick={() => {
                                setSearchOpen(false);
                                setSearchQuery('');
                              }}
                              className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-sm text-foreground hover:bg-accent/60 transition-colors"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <ArrowRight className="h-3.5 w-3.5 text-primary shrink-0" />
                                <span className="truncate font-medium">{link.label}</span>
                              </div>
                              <span className="text-[11px] text-muted-foreground">{link.category}</span>
                            </Link>
                          ))}
                        </div>
                      </div>
                    )}

                    {filteredNav.length === 0 && filteredQuickLinks.length === 0 && (
                      <div className="py-8 text-center text-sm text-muted-foreground">
                        No matches found for &ldquo;{searchQuery}&rdquo;
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Notification Bell & Dropdown */}
            <div ref={notifContainerRef} className="relative">
              <button
                type="button"
                onClick={() => setShowNotifications(!showNotifications)}
                className={`relative rounded-lg border p-2 transition-colors cursor-pointer ${
                  showNotifications ? 'bg-accent text-foreground border-primary' : 'text-muted-foreground hover:bg-accent hover:text-foreground'
                }`}
                aria-label="Notifications"
                title="Notifications"
              >
                <Bell className="h-4 w-4" />
                {unreadCount > 0 && (
                  <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-coral animate-pulse" />
                )}
              </button>

              {/* Notification Popover */}
              {showNotifications && (
                <div className="absolute right-0 top-full mt-2 w-80 sm:w-96 rounded-xl border border-border bg-card shadow-2xl p-0 z-50 animate-in fade-in-0 zoom-in-95">
                  <div className="flex items-center justify-between border-b border-border px-4 py-3 bg-muted/30">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-sm text-foreground">Notifications</span>
                      {unreadCount > 0 && (
                        <span className="rounded-full bg-primary/20 text-primary text-[11px] font-semibold px-2 py-0.5">
                          {unreadCount} new
                        </span>
                      )}
                    </div>
                    {unreadCount > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setNotifications((prev) => prev.map((n) => ({ ...n, unread: false })));
                        }}
                        className="text-xs text-primary hover:underline font-medium cursor-pointer"
                      >
                        Mark all as read
                      </button>
                    )}
                  </div>

                  <div className="max-h-80 overflow-y-auto divide-y divide-border/60">
                    {notifications.length > 0 ? (
                      notifications.map((n) => (
                        <div
                          key={n.id}
                          onClick={() => {
                            setNotifications((prev) =>
                              prev.map((item) => (item.id === n.id ? { ...item, unread: false } : item))
                            );
                          }}
                          className={`p-3.5 transition-colors cursor-pointer hover:bg-accent/40 ${
                            n.unread ? 'bg-primary/5' : ''
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                              {n.unread && <span className="h-1.5 w-1.5 rounded-full bg-coral shrink-0" />}
                              {n.title}
                            </span>
                            <span className="text-[10px] text-muted-foreground whitespace-nowrap">{n.time}</span>
                          </div>
                          <p className="mt-1 text-xs text-muted-foreground leading-relaxed">{n.description}</p>
                          <div className="mt-2 flex items-center justify-between">
                            <span className="text-[10px] font-medium text-primary uppercase tracking-wider">
                              {n.category}
                            </span>
                          </div>
                        </div>
                      ))
                    ) : (
                      <div className="py-10 text-center text-sm text-muted-foreground flex flex-col items-center justify-center gap-2">
                        <Inbox className="h-8 w-8 opacity-40" />
                        <span>No notifications right now</span>
                      </div>
                    )}
                  </div>

                  <div className="border-t border-border p-2 bg-muted/20 flex justify-between items-center text-xs text-muted-foreground px-3">
                    <span>MICFE Commercium 3.0</span>
                    <button
                      type="button"
                      onClick={() => setNotifications([])}
                      className="hover:text-foreground text-[11px] transition-colors cursor-pointer"
                    >
                      Clear all
                    </button>
                  </div>
                </div>
              )}
            </div>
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
