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

export function healthTone(health: string | undefined | null): BadgeTone {
  const h = String(health ?? '').toLowerCase();
  if (h === 'healthy') return 'emerald';
  if (h === 'unhealthy') return 'rose';
  if (h === 'starting') return 'amber';
  return 'zinc';
}

export function exitCodeLabel(code: number | undefined | null): string | null {
  if (code === null || code === undefined) return null;
  if (code === 137) return '137 (SIGKILL/OOM)';
  if (code === 143) return '143 (SIGTERM)';
  if (code === 127) return '127 (not found)';
  if (code === 126) return '126 (perm denied)';
  return String(code);
}

export function formatCpuPct(pct: number | undefined | null): string {
  if (pct === null || pct === undefined || Number.isNaN(pct)) return '—';
  if (pct < 0.05) return '0.0%';
  if (pct < 10) return `${pct.toFixed(1)}%`;
  return `${Math.round(pct)}%`;
}

export function usageTextTone(pct: number | undefined | null): string {
  if (pct === null || pct === undefined || Number.isNaN(pct)) return 'text-[#b3b3b3]';
  const rounded = Math.round(pct);
  if (rounded >= 81) return 'text-[#e57376]';
  if (rounded >= 70) return 'text-orange-400';
  return 'text-[#b3b3b3]';
}

export function formatUptimePct(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  const pct = v <= 1 ? v * 100 : v;
  if (pct >= 99.995) return '100%';
  return `${pct.toFixed(pct >= 99.5 ? 1 : 2)}%`;
}
