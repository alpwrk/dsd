import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  CirclePause,
  CirclePlay,
  RefreshCw,
  ScrollText,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { api, getErrorMessage } from '../lib/api';
import { useWebSocket } from '../lib/ws';
import { classNames } from '../lib/format';
import type { ContainerInfo } from '../types';
import { Badge, Button, CopyButton, Drawer, IconButton, Notice, Spinner, Toggle } from './ui';

export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

function splitLogText(text: string): string[] {
  const cleaned = stripAnsi(text).replace(/\r/g, '');
  const parts = cleaned.split('\n');
  if (parts.length > 0 && parts[parts.length - 1] === '') parts.pop();
  return parts;
}

function lineTone(line: string): string {
  if (/\b(error|fatal|panic|exception|failed|failure)\b/i.test(line)) return 'text-rose-300/90';
  if (/\b(warn|warning)\b/i.test(line)) return 'text-amber-200/90';
  return 'text-zinc-300';
}

function Highlight({ text, query }: { text: string; query: string }) {
  const q = query.trim();
  if (!q) return <>{text}</>;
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

export function LogsDrawer({ container, onClose }: { container: ContainerInfo; onClose: () => void }) {
  const [lines, setLines] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const [paused, setPaused] = useState(false);
  const [bufferedCount, setBufferedCount] = useState(0);
  const [reloadKey, setReloadKey] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const bufferRef = useRef<string[]>([]);

  const base = `/api/containers/${encodeURIComponent(container.runtime_id)}/${encodeURIComponent(container.id)}`;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api<{ lines: string[] }>(`${base}/logs?tail=200`)
      .then((res) => {
        if (cancelled) return;
        const initial = (res.lines ?? []).flatMap((l) => splitLogText(String(l)));
        setLines(initial.slice(-2000));
      })
      .catch((err) => {
        if (!cancelled) setError(getErrorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [base, reloadKey]);

  const appendIncoming = useCallback((text: string) => {
    const parts = splitLogText(text);
    if (parts.length === 0) return;
    setLines((prev) => [...prev, ...parts].slice(-2000));
  }, []);

  const { status: wsStatus, reconnect } = useWebSocket(
    `/api/ws/containers/${encodeURIComponent(container.runtime_id)}/${encodeURIComponent(container.id)}/logs`,
    {
      onMessage: (ev) => {
        if (typeof ev.data !== 'string') return;
        if (paused) {
          const parts = splitLogText(ev.data);
          if (parts.length > 0) {
            bufferRef.current.push(...parts);
            setBufferedCount(bufferRef.current.length);
          }
          return;
        }
        appendIncoming(ev.data);
      },
    },
  );

  const resume = () => {
    setPaused(false);
    if (bufferRef.current.length > 0) {
      const flush = bufferRef.current;
      bufferRef.current = [];
      setBufferedCount(0);
      setLines((prev) => [...prev, ...flush].slice(-2000));
    }
  };

  const togglePause = () => {
    if (paused) resume();
    else setPaused(true);
  };

  const clearLines = () => {
    setLines([]);
    bufferRef.current = [];
    setBufferedCount(0);
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const indexed = lines.map((text, idx) => ({ text, idx }));
    if (!q) return indexed;
    return indexed.filter((l) => l.text.toLowerCase().includes(q));
  }, [lines, search]);

  useEffect(() => {
    if (!autoScroll || paused) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [filtered, autoScroll, paused]);

  return (
    <Drawer
      open
      onClose={onClose}
      title={`Logs · ${container.name}`}
      subtitle={`${container.engine} · ${container.runtime_id} · ${container.image}`}
      icon={ScrollText}
      width="max-w-3xl"
      headerExtra={
        wsStatus === 'open' ? (
          <Badge tone="emerald" dot pulse>
            Live
          </Badge>
        ) : wsStatus === 'connecting' ? (
          <Badge tone="amber" dot pulse>
            Connecting
          </Badge>
        ) : (
          <Badge tone="rose" dot>
            Stream closed
          </Badge>
        )
      }
    >
      <div className="flex h-full min-h-0 flex-col">
        {/* Toolbar */}
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-white/[0.07] bg-white/[0.015] px-4 py-2.5">
          <div className="relative min-w-[180px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              className="input h-8 py-1 pl-8 pr-8 text-xs"
              placeholder="Filter log lines…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-zinc-500 hover:text-zinc-200"
                aria-label="Clear filter"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
          <Button
            size="sm"
            variant={paused ? 'cyan' : 'secondary'}
            icon={paused ? CirclePlay : CirclePause}
            onClick={togglePause}
          >
            {paused ? `Resume${bufferedCount > 0 ? ` (${bufferedCount})` : ''}` : 'Pause'}
          </Button>
          <IconButton label="Reload initial logs" icon={RefreshCw} onClick={() => setReloadKey((k) => k + 1)} />
          <CopyButton text={lines.join('\n')} label="Copy" size="sm" variant="secondary" />
          <IconButton label="Clear local log view" icon={Trash2} tone="danger" onClick={clearLines} />
        </div>

        {error && (
          <div className="shrink-0 px-4 pt-3">
            <Notice tone="rose">Could not fetch initial logs: {error}</Notice>
          </div>
        )}

        {/* Log viewport */}
        <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto bg-[#05070a] px-4 py-3 font-mono text-[11.5px] leading-[1.55]">
          {loading && lines.length === 0 ? (
            <div className="flex h-full items-center justify-center gap-2 text-xs text-zinc-500">
              <Spinner /> Loading recent logs…
            </div>
          ) : filtered.length === 0 ? (
            <div className="flex h-full items-center justify-center text-xs text-zinc-600">
              {lines.length === 0
                ? 'No log output yet — lines will stream in as the container logs.'
                : 'No lines match your filter.'}
            </div>
          ) : (
            <div className="space-y-px">
              {filtered.map(({ text, idx }) => (
                <div key={idx} className="flex gap-3 rounded px-1 hover:bg-white/[0.03]">
                  <span className="w-9 shrink-0 select-none text-right text-zinc-700 tnum">{idx + 1}</span>
                  <span className={classNames('min-w-0 flex-1 whitespace-pre-wrap break-all', lineTone(text))}>
                    <Highlight text={text} query={search} />
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] bg-white/[0.015] px-4 py-2 text-[11px] text-zinc-500">
          <div className="flex items-center gap-3">
            <span className="font-mono tnum">
              {search.trim() ? `${filtered.length} of ${lines.length} lines` : `${lines.length} lines`}
            </span>
            {paused && (
              <span className="text-cyan-300">
                Paused{bufferedCount > 0 ? ` · ${bufferedCount} lines buffered` : ''}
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
                Reconnect stream
              </Button>
            )}
          </div>
        </div>
      </div>
    </Drawer>
  );
}
