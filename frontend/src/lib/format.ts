export const APP_VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.1.40';

export function formatBytes(bytes: number | null | undefined, decimals = 1): string {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes)) return '—';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const sign = bytes < 0 ? '-' : '';
  const abs = Math.abs(bytes);
  const idx = Math.min(Math.floor(Math.log(abs) / Math.log(1024)), units.length - 1);
  const val = abs / 1024 ** idx;
  const digits = idx === 0 ? 0 : val >= 100 ? 0 : decimals;
  return `${sign}${val.toFixed(digits)} ${units[idx]}`;
}

export function formatRate(bytesPerSec: number | null | undefined): string {
  if (bytesPerSec === null || bytesPerSec === undefined || Number.isNaN(bytesPerSec)) return '—';
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatUptime(totalSeconds: number | null | undefined): string {
  if (!totalSeconds || totalSeconds < 0) return '—';
  const secs = Math.floor(totalSeconds);
  const days = Math.floor(secs / 86400);
  const hours = Math.floor((secs % 86400) / 3600);
  const minutes = Math.floor((secs % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${secs % 60}s`;
  return `${secs}s`;
}

export function formatPct(value: number | null | undefined, digits = 0): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  return `${value.toFixed(digits)}%`;
}

export function formatNumber(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  return n.toLocaleString();
}

export function formatCompact(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export function parseDate(value: string | number | null | undefined): Date | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') {
    // Heuristic: seconds vs milliseconds
    return new Date(value < 1e12 ? value * 1000 : value);
  }
  // SQLite "YYYY-MM-DD HH:MM:SS" (UTC) or ISO strings
  let s = value.trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(s)) {
    s = s.replace(' ', 'T') + 'Z';
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatRelative(value: string | number | null | undefined): string {
  const d = parseDate(value);
  if (!d) return '—';
  const diff = Date.now() - d.getTime();
  const future = diff < 0;
  const abs = Math.abs(diff);
  const mins = Math.floor(abs / 60000);
  let out: string;
  if (abs < 10_000) return 'just now';
  if (abs < 60_000) out = `${Math.floor(abs / 1000)}s`;
  else if (mins < 60) out = `${mins}m`;
  else if (mins < 1440) out = `${Math.floor(mins / 60)}h`;
  else if (mins < 43200) out = `${Math.floor(mins / 1440)}d`;
  else out = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return future ? `in ${out}` : `${out} ago`;
}

export function formatDateTime(value: string | number | null | undefined): string {
  const d = parseDate(value);
  if (!d) return '—';
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatTime(value: string | number | null | undefined): string {
  const d = parseDate(value);
  if (!d) return '—';
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function shortDigest(digest: string | null | undefined): string {
  if (!digest) return '—';
  const hex = digest.includes(':') ? digest.split(':')[1] : digest;
  if (hex.length <= 14) return hex;
  return `${hex.slice(0, 12)}…`;
}

export function shortId(id: string, len = 12): string {
  return id.length > len ? id.slice(0, len) : id;
}

export function slugify(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export function safeHostname(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

export function classNames(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

export function toPercent(used: number, total: number): number {
  if (!total || total <= 0) return 0;
  return Math.max(0, Math.min(100, (used / total) * 100));
}

export function pctTone(pct: number): 'emerald' | 'amber' | 'rose' {
  if (pct >= 90) return 'rose';
  if (pct >= 75) return 'amber';
  return 'emerald';
}

export function sanitizeName(input: string): string {
  const slug = slugify(input);
  return slug || 'app';
}
