import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  CirclePause,
  CirclePlay,
  Download,
  RefreshCw,
  ScrollText,
  Search,
  Trash2,
  WrapText,
  X,
} from 'lucide-react';
import { parseAnsi, stripAnsi } from '../lib/ansi';
export { stripAnsi };
import { useWebSocket } from '../lib/ws';
import { classNames } from '../lib/format';
import type { ContainerInfo } from '../types';
import { Badge, Button, CopyButton, Drawer, IconButton, Notice, Spinner, Toggle } from './ui';

interface LogEntry {
  id: number;
  s: 1 | 2; // 1 = stdout, 2 = stderr
  t?: string;
  l: string;
}

const MAX_LINES = 5000;
const TAIL_OPTIONS = [100, 200, 500, 1000, 2000];

function lineTone(line: string, stream: 1 | 2): string {
  if (/\b(error|fatal|panic|exception|failed|failure)\b/i.test(line)) return 'text-rose-300/95';
  if (/\b(warn|warning)\b/i.test(line)) return 'text-amber-200/95';
  if (stream === 2) return 'text-rose-200/80';
  return 'text-[#d4d4d4]';
}

function formatTs(ts: string): string {
  // 2026-12-21T22:55:00.123456Z -> 22:55:00.123
  const tIdx = ts.indexOf('T');
  if (tIdx === -1) return ts;
  return ts.slice(tIdx + 1).replace(/Z$/, '').slice(0, 12);
}

function Highlight({ text, query, useRegex }: { text: string; query: string; useRegex: boolean }) {
  const q = query.trim();
  if (!q) return <>{text}</>;
  if (useRegex) {
    try {
      const re = new RegExp(`(${q})`, 'gi');
      const parts = text.split(re);
      return (
        <>
          {parts.map((part, i) =>
            i % 2 === 1 ? (
              <mark key={i} className="rounded-sm bg-amber-400/25 px-0.5 text-amber-100">
                {part}
              </mark>
            ) : (
              part
            ),
          )}
        </>
      );
    } catch {
      return <>{text}</>;
    }
  }
  const lower = text.toLowerCase();
  const ql = q.toLowerCase();
  const parts: ReactNode[] = [];
  let idx = 0;
  let key = 0;
  while (idx < text.length) {
    const found = lower.indexOf(ql, idx);
    if (found === -1) {
      parts.push(text.slice(idx));
      break;
    }
    if (found > idx) parts.push(text.slice(idx, found));
    parts.push(
      <mark key={key++} className="rounded-sm bg-amber-400/25 px-0.5 text-amber-100">
        {text.slice(found, found + q.length)}
      </mark>,
    );
    idx = found + q.length;
  }
  return <>{parts}</>;
}

function AnsiLine({
  text,
  query,
  useRegex,
  showAnsi,
}: {
  text: string;
  query: string;
  useRegex: boolean;
  showAnsi: boolean;
}) {
  if (query.trim()) {
    // When highlighting search matches, strip ANSI so match offsets stay exact.
    return <Highlight text={stripAnsi(text)} query={query} useRegex={useRegex} />;
  }
  if (!showAnsi || !text.includes('\u001b[')) {
    return <>{stripAnsi(text)}</>;
  }
  const spans = parseAnsi(text);
  return (
    <>
      {spans.map((sp, i) => (
        <span key={i} className={sp.className}>
          {sp.text}
        </span>
      ))}
    </>
  );
}

export function LogsDrawer({ container, onClose }: { container: ContainerInfo; onClose: () => void }) {
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [useRegex, setUseRegex] = useState(false);
  const [showTimestamps, setShowTimestamps] = useState(true);
  const [showAnsi, setShowAnsi] = useState(true);
  const [wrapLines, setWrapLines] = useState(true);
  const [showStdout, setShowStdout] = useState(true);
  const [showStderr, setShowStderr] = useState(true);
  const [tail, setTail] = useState(200);
  const [autoScroll, setAutoScroll] = useState(true);
  const [paused, setPaused] = useState(false);
  const [bufferedCount, setBufferedCount] = useState(0);
  const [reloadNonce, setReloadNonce] = useState(0);

  const nextId = useRef(1);
  const scrollRef = useRef<HTMLDivElement>(null);
  const bufferRef = useRef<LogEntry[]>([]);

  const wsUrl = useMemo(() => {
    const params = new URLSearchParams({
      tail: String(tail),
      timestamps: 'true',
      stdout: 'true',
      stderr: 'true',
      follow: 'true',
    });
    return `/api/ws/containers/${encodeURIComponent(container.runtime_id)}/${encodeURIComponent(container.id)}/logs?${params.toString()}&_r=${reloadNonce}`;
  }, [container.runtime_id, container.id, tail, reloadNonce]);

  const appendEntries = useCallback(
    (incoming: LogEntry[]) => {
      if (incoming.length === 0) return;
      if (paused) {
        bufferRef.current.push(...incoming);
        if (bufferRef.current.length > MAX_LINES) {
          bufferRef.current = bufferRef.current.slice(-MAX_LINES);
        }
        setBufferedCount(bufferRef.current.length);
        return;
      }
      setEntries((prev) => {
        const merged = prev.concat(incoming);
        return merged.length > MAX_LINES ? merged.slice(-MAX_LINES) : merged;
      });
    },
    [paused],
  );

  // Clear local view cleanly when changing tail or triggering manual reload.
  useEffect(() => {
    setEntries([]);
    setStreamError(null);
    bufferRef.current = [];
    setBufferedCount(0);
  }, [tail, reloadNonce]);

  const { status: wsStatus, reconnect } = useWebSocket(wsUrl, {
    onMessage: (ev) => {
      if (typeof ev.data !== 'string') return;
      const raw = ev.data;
      if (raw.startsWith('log error:')) {
        setStreamError(raw);
        return;
      }
      if (raw.startsWith('[')) {
        try {
          const batch = JSON.parse(raw) as Array<{ s: number; t?: string; l: string }>;
          if (Array.isArray(batch)) {
            const parsed: LogEntry[] = batch.map((item) => ({
              id: nextId.current++,
              s: item.s === 2 ? 2 : 1,
              t: item.t,
              l: item.l ?? '',
            }));
            appendEntries(parsed);
            return;
          }
        } catch {
          // fall through to plain line handling
        }
      }
      const lines = raw.replace(/\r/g, '').split('\n');
      const parsed: LogEntry[] = [];
      for (const l of lines) {
        if (l === '' && lines.length > 1) continue;
        parsed.push({ id: nextId.current++, s: 1, l });
      }
      appendEntries(parsed);
    },
  });

  const resume = () => {
    setPaused(false);
    if (bufferRef.current.length > 0) {
      const flush = bufferRef.current;
      bufferRef.current = [];
      setBufferedCount(0);
      setEntries((prev) => {
        const merged = prev.concat(flush);
        return merged.length > MAX_LINES ? merged.slice(-MAX_LINES) : merged;
      });
    }
  };

  const togglePause = () => {
    if (paused) resume();
    else setPaused(true);
  };

  const clearLines = () => {
    setEntries([]);
    bufferRef.current = [];
    setBufferedCount(0);
  };

  const regexError = useMemo(() => {
    if (!useRegex || !search.trim()) return null;
    try {
      new RegExp(search.trim(), 'i');
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : 'Invalid regex';
    }
  }, [useRegex, search]);

  const filtered = useMemo(() => {
    const q = search.trim();
    let re: RegExp | null = null;
    if (q && useRegex) {
      try {
        re = new RegExp(q, 'i');
      } catch {
        re = null;
      }
    }
    const ql = q.toLowerCase();
    return entries.filter((e) => {
      if (e.s === 1 && !showStdout) return false;
      if (e.s === 2 && !showStderr) return false;
      if (!q) return true;
      const plain = stripAnsi(e.l);
      if (re) return re.test(plain);
      return plain.toLowerCase().includes(ql);
    });
  }, [entries, search, useRegex, showStdout, showStderr]);

  useEffect(() => {
    if (!autoScroll || paused) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [filtered.length, autoScroll, paused]);

  const exportText = useMemo(
    () =>
      filtered
        .map((e) => `${showTimestamps && e.t ? `${e.t} ` : ''}${stripAnsi(e.l)}`)
        .join('\n'),
    [filtered, showTimestamps],
  );

  const downloadLogs = () => {
    const blob = new Blob([exportText + '\n'], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${container.name}.log`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Drawer
      open
      onClose={onClose}
      title={`Logs · ${container.name}`}
      subtitle={`${container.engine} · ${container.runtime_id} · ${container.image}`}
      icon={ScrollText}
      width="max-w-4xl"
      headerExtra={
        wsStatus === 'open' ? (
          <Badge tone="emerald" dot>
            Live
          </Badge>
        ) : wsStatus === 'connecting' ? (
          <Badge tone="amber" dot>
            Connecting
          </Badge>
        ) : (
          <Badge tone="zinc" dot>
            Closed
          </Badge>
        )
      }
    >
      <div className="flex h-full min-h-0 flex-col">
        {/* Toolbar row 1: search + stream actions */}
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-white/[0.07] bg-white/[0.015] px-4 py-2">
          <div className="relative min-w-[180px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-[#8c8c8c]" />
            <input
              className="input h-8 py-1 pl-8 pr-16 text-xs"
              placeholder={useRegex ? 'Regex filter…' : 'Filter logs…'}
              aria-label="Filter logs"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-0.5">
              <button
                type="button"
                aria-pressed={useRegex}
                onClick={() => setUseRegex((r) => !r)}
                className={classNames(
                  'px-1.5 py-0.5 font-mono text-[11px] font-semibold transition-colors',
                  useRegex ? 'bg-[#2563eb]/25 text-[#93c5fd]' : 'text-[#8c8c8c] hover:text-white',
                )}
                title="Toggle regular expression"
              >
                .*
              </button>
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="p-0.5 text-[#8c8c8c] hover:text-white"
                  aria-label="Clear filter"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>
          </div>

          <select
            className="input h-8 w-auto min-w-[92px] font-mono text-xs"
            value={tail}
            onChange={(e) => setTail(Number(e.target.value))}
            aria-label="Tail lines"
          >
            {TAIL_OPTIONS.map((n) => (
              <option key={n} value={n}>
                Last {n}
              </option>
            ))}
          </select>

          <Button
            size="sm"
            variant={paused ? 'cyan' : 'secondary'}
            icon={paused ? CirclePlay : CirclePause}
            onClick={togglePause}
          >
            {paused ? `Resume${bufferedCount > 0 ? ` (${bufferedCount})` : ''}` : 'Pause'}
          </Button>
          <IconButton label="Reload logs" icon={RefreshCw} onClick={() => setReloadNonce((n) => n + 1)} />
          <IconButton label="Download .log" icon={Download} onClick={downloadLogs} />
          <CopyButton text={exportText} label="Copy" size="sm" variant="secondary" />
          <span aria-hidden="true" className="h-4 w-px bg-white/[0.1]" />
          <IconButton label="Clear log view" icon={Trash2} tone="danger" className="text-[#e57376]/80" onClick={clearLines} />
        </div>
        {regexError && (
          <div className="shrink-0 border-b border-white/[0.08] bg-[#e5484d]/[0.08] px-4 py-1 text-[11px] text-[#f59ea0]">
            Invalid regex: {regexError}
          </div>
        )}

        {/* Toolbar row 2: unified toggle chip grammar */}
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-white/[0.06] bg-white/[0.01] px-4 py-1.5 text-[11px]">
          <button
            type="button"
            aria-pressed={showStdout}
            onClick={() => setShowStdout((v) => !v)}
            className={classNames(
              'border px-2 py-0.5 font-mono text-[11px] transition-colors',
              showStdout
                ? 'border-white/[0.16] bg-white/[0.06] text-[#7de0b0]'
                : 'border-white/[0.08] text-[#8c8c8c] hover:text-white',
            )}
          >
            stdout
          </button>
          <button
            type="button"
            aria-pressed={showStderr}
            onClick={() => setShowStderr((v) => !v)}
            className={classNames(
              'border px-2 py-0.5 font-mono text-[11px] transition-colors',
              showStderr
                ? 'border-white/[0.16] bg-white/[0.06] text-[#f59ea0]'
                : 'border-white/[0.08] text-[#8c8c8c] hover:text-white',
            )}
          >
            stderr
          </button>
          <span aria-hidden="true" className="mx-1 h-3.5 w-px bg-white/[0.09]" />
          <button
            type="button"
            aria-pressed={showTimestamps}
            onClick={() => setShowTimestamps((v) => !v)}
            className={classNames(
              'border px-2 py-0.5 text-[11px] transition-colors',
              showTimestamps
                ? 'border-white/[0.2] bg-white/[0.08] text-white'
                : 'border-white/[0.08] text-[#8c8c8c] hover:text-white',
            )}
          >
            Timestamps
          </button>
          <button
            type="button"
            aria-pressed={showAnsi}
            onClick={() => setShowAnsi((v) => !v)}
            className={classNames(
              'border px-2 py-0.5 text-[11px] transition-colors',
              showAnsi
                ? 'border-white/[0.2] bg-white/[0.08] text-white'
                : 'border-white/[0.08] text-[#8c8c8c] hover:text-white',
            )}
          >
            ANSI
          </button>
          <button
            type="button"
            aria-pressed={wrapLines}
            onClick={() => setWrapLines((v) => !v)}
            className={classNames(
              'inline-flex items-center gap-1 border px-2 py-0.5 text-[11px] transition-colors',
              wrapLines
                ? 'border-white/[0.2] bg-white/[0.08] text-white'
                : 'border-white/[0.08] text-[#8c8c8c] hover:text-white',
            )}
          >
            <WrapText className="size-3" /> Wrap
          </button>
        </div>

        {streamError && (
          <div className="shrink-0 px-4 pt-3">
            <Notice tone="rose">{streamError}</Notice>
          </div>
        )}

        {/* Log viewport */}
        <div
          ref={scrollRef}
          className="min-h-0 flex-1 overflow-auto bg-[#000000] px-3 py-2 font-mono text-xs leading-relaxed"
        >
          {wsStatus === 'connecting' && entries.length === 0 ? (
            <div className="flex h-full items-center justify-center text-xs text-[#8c8c8c]">
              <Spinner />
            </div>
          ) : filtered.length === 0 ? (
            <div className="flex h-full items-center justify-center text-xs text-[#8c8c8c]">
              {entries.length === 0
                ? 'No log output yet — lines stream in real time as the container logs.'
                : 'No lines match your current filters.'}
            </div>
          ) : (
            <div className="space-y-px">
              {filtered.map((entry) => (
                <div
                  key={entry.id}
                  className={classNames(
                    'flex gap-2.5 px-2 hover:bg-white/[0.035]',
                    entry.s === 2 && 'bg-[#e5484d]/[0.05]',
                  )}
                >
                  <span className="w-8 shrink-0 select-none text-right text-[#737373] tnum">{entry.id}</span>
                  {showTimestamps && entry.t && (
                    <span className="shrink-0 select-none text-[#8c8c8c] tnum">{formatTs(entry.t)}</span>
                  )}
                  <span
                    className={classNames(
                      'min-w-0 flex-1',
                      wrapLines ? 'whitespace-pre-wrap [overflow-wrap:anywhere] pl-2 -indent-2' : 'whitespace-pre',
                      lineTone(stripAnsi(entry.l), entry.s),
                    )}
                  >
                    <AnsiLine text={entry.l} query={search} useRegex={useRegex} showAnsi={showAnsi} />
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] bg-white/[0.015] px-4 py-2 text-[11px] text-[#8c8c8c]">
          <div className="flex items-center gap-3">
            <span className="font-mono tnum">
              {filtered.length !== entries.length
                ? `${filtered.length} of ${entries.length} lines`
                : `${entries.length} lines`}
            </span>
            {entries.length >= MAX_LINES && <span className="text-amber-300/80">Ring buffer capped at {MAX_LINES}</span>}
            {paused && (
              <span className="text-[#60a5fa]">
                Paused{bufferedCount > 0 ? ` · ${bufferedCount} buffered` : ''}
              </span>
            )}
          </div>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-2">
              <span>Auto-scroll</span>
              <Toggle size="sm" checked={autoScroll} onChange={setAutoScroll} label="Auto-scroll logs" />
            </label>
            {wsStatus === 'closed' && (
              <Button size="xs" variant="secondary" icon={RefreshCw} onClick={reconnect}>
                Reconnect
              </Button>
            )}
          </div>
        </div>
      </div>
    </Drawer>
  );
}
