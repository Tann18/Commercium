'use client';

import { useState, useEffect } from 'react';

export interface PlatformStats {
  eventRooms: number;
  liveRooms: number;
  teams: number;
  judges: number;
  evaluationsDone: number;
  evaluationsTotal: number;
  resultsPublished: number;
  totalEvents: number;
}

export const DEFAULT_STATS: PlatformStats = {
  eventRooms: 12,
  liveRooms: 3,
  teams: 246,
  judges: 36,
  evaluationsDone: 318,
  evaluationsTotal: 420,
  resultsPublished: 4,
  totalEvents: 12,
};

const STORAGE_KEY = 'commercium_platform_stats';

export function getPlatformStats(): PlatformStats {
  if (typeof window === 'undefined') return DEFAULT_STATS;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_STATS;
    return { ...DEFAULT_STATS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_STATS;
  }
}

export function savePlatformStats(stats: PlatformStats): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stats));
    // Dispatch event for same-tab reactive updates
    window.dispatchEvent(new CustomEvent('commercium_stats_change', { detail: stats }));
  } catch (err) {
    console.error('Failed to save platform stats:', err);
  }
}

export function usePlatformStats() {
  const [stats, setStats] = useState<PlatformStats>(DEFAULT_STATS);

  useEffect(() => {
    // Initial read on client
    setStats(getPlatformStats());

    const handleUpdate = () => {
      setStats(getPlatformStats());
    };

    window.addEventListener('commercium_stats_change', handleUpdate);
    window.addEventListener('storage', handleUpdate);

    return () => {
      window.removeEventListener('commercium_stats_change', handleUpdate);
      window.removeEventListener('storage', handleUpdate);
    };
  }, []);

  const updateStats = (newStats: Partial<PlatformStats>) => {
    const merged = { ...stats, ...newStats };
    savePlatformStats(merged);
    setStats(merged);
  };

  return { stats, updateStats };
}
