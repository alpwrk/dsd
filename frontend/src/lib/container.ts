import type { BadgeTone } from '../components/ui';

export function isContainerRunning(state: string | undefined | null): boolean {
  return String(state ?? '').toLowerCase() === 'running';
}

export function isContainerPaused(state: string | undefined | null): boolean {
  return String(state ?? '').toLowerCase() === 'paused';
}

export function containerStateTone(state: string | undefined | null): BadgeTone {
  const s = String(state ?? '').toLowerCase();
  if (s === 'running') return 'emerald';
  if (s === 'paused') return 'amber';
  if (s === 'restarting' || s === 'created') return 'cyan';
  if (s === 'dead' || s === 'removing') return 'rose';
  return 'zinc';
}

export function containerStateLabel(state: string | undefined | null): string {
  const s = String(state ?? '').toLowerCase();
  if (!s) return 'unknown';
  return s;
}

export function stackStatusTone(status: string): BadgeTone {
  if (status === 'running') return 'emerald';
  if (status === 'partial') return 'amber';
  return 'zinc';
}

export function formatUptimePct(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  const pct = v <= 1 ? v * 100 : v;
  if (pct >= 99.995) return '100%';
  return `${pct.toFixed(pct >= 99.5 ? 1 : 2)}%`;
}
