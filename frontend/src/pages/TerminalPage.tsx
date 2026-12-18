import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import {
  Container,
  Plus,
  RefreshCw,
  Search,
  SquareTerminal,
  Trash2,
  X,
} from 'lucide-react';
import { api, getErrorMessage } from '../lib/api';
import { wsUrl } from '../lib/ws';
import { classNames, shortId } from '../lib/format';
import { isContainerRunning } from '../lib/container';
import type { ContainerInfo } from '../types';
import { useTelemetry } from '../contexts/TelemetryContext';
import {
  Badge,
  Button,
  EmptyState,
  EngineBadge,
  Modal,
  Notice,
  Skeleton,
  Spinner,
  StatusDot,
} from '../components/ui';

interface TerminalTarget {
  key: string;
  mode: 'host' | 'container';
  runtimeId?: string;
  containerId?: string;
  label: string;
  sublabel: string;
}

const HOST_TARGET: TerminalTarget = {
  key: 'host',
  mode: 'host',
  label: 'Host Shell',
  sublabel: 'root@host',
};

function makeContainerTarget(runtimeId: string, containerId: string, name?: string | null): TerminalTarget {
  return {
    key: `container:${runtimeId}:${containerId}`,
    mode: 'container',
    runtimeId,
    containerId,
    label: name?.trim() || `container ${shortId(containerId, 8)}`,
    sublabel: `${runtimeId} · ${shortId(containerId, 10)}`,
  };
}

type ConnStatus = 'connecting' | 'open' | 'closed';

export function TerminalPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { snapshot } = useTelemetry();

  const initialTarget = useMemo<TerminalTarget | null>(() => {
    const mode = searchParams.get('mode');
    const runtimeId = searchParams.get('runtime_id');
    const containerId = searchParams.get('container_id');
    if (mode === 'container' && runtimeId && containerId) {
      return makeContainerTarget(runtimeId, containerId, searchParams.get('name'));
    }
    return null;
    // Initial URL is consumed once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [targets, setTargets] = useState<TerminalTarget[]>(() =>
    initialTarget ? [HOST_TARGET, initialTarget] : [HOST_TARGET],
  );
  const [activeKey, setActiveKey] = useState<string>(() => initialTarget?.key ?? HOST_TARGET.key);
  const [pickerOpen, setPickerOpen] = useState(false);
  const paramsClearedRef = useRef(false);

  useEffect(() => {
    if (paramsClearedRef.current) return;
    paramsClearedRef.current = true;
    if (searchParams.toString()) {
      setSearchParams({}, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hostTarget = useMemo<TerminalTarget>(
    () => ({
      ...HOST_TARGET,
      sublabel: snapshot?.hostname ? `root@${snapshot.hostname}` : 'root@host',
    }),
    [snapshot?.hostname],
  );

  const openContainer = useCallback((c: ContainerInfo) => {
    const target = makeContainerTarget(c.runtime_id, c.id, c.name);
    setTargets((prev) => (prev.some((t) => t.key === target.key) ? prev : [...prev, target]));
    setActiveKey(target.key);
    setPickerOpen(false);
  }, []);

  const closeTab = useCallback((key: string) => {
    setTargets((prev) => {
      const next = prev.filter((t) => t.key !== key);
      if (next.length === 0) return [HOST_TARGET];
      setActiveKey((cur) => {
        if (cur !== key) return cur;
        const idx = prev.findIndex((t) => t.key === key);
        const fallback = next[Math.min(idx, next.length - 1)] ?? HOST_TARGET;
        return fallback.key;
      });
      return next;
    });
  }, []);

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#06080c]">
      {/* Top bar */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-white/[0.07] bg-[#0a0d12] px-3 py-2 sm:px-4">
        <div className="flex items-center gap-2 pr-1">
          <div className="flex size-8 items-center justify-center rounded-lg border border-emerald-500/25 bg-emerald-500/10 text-emerald-300">
            <SquareTerminal className="size-4" />
          </div>
          <div className="hidden sm:block">
            <p className="text-xs font-semibold leading-tight text-zinc-100">Terminal</p>
            <p className="text-[10px] leading-tight text-zinc-500">Host &amp; container shells</p>
          </div>
        </div>

        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {targets.map((target) => {
            const resolved = target.key === HOST_TARGET.key ? hostTarget : target;
            const isActive = activeKey === target.key;
            const isHost = target.key === HOST_TARGET.key;
            return (
              <div
                key={target.key}
                className={classNames(
                  'group inline-flex max-w-[220px] shrink-0 items-center gap-1 rounded-lg border pl-2.5 pr-1 text-xs font-medium transition-colors',
                  isActive
                    ? 'border-emerald-500/30 bg-emerald-500/[0.1] text-emerald-100'
                    : 'border-white/[0.07] bg-white/[0.025] text-zinc-400 hover:border-white/15 hover:bg-white/[0.05] hover:text-zinc-200',
                )}
              >
                <button
                  type="button"
                  onClick={() => setActiveKey(target.key)}
                  className="inline-flex min-w-0 items-center gap-1.5 py-1.5"
                  title={`${resolved.label} — ${resolved.sublabel}`}
                >
                  {isHost ? (
                    <SquareTerminal className={classNames('size-3.5 shrink-0', isActive ? 'text-emerald-300' : 'text-zinc-500')} />
                  ) : (
                    <Container className={classNames('size-3.5 shrink-0', isActive ? 'text-cyan-300' : 'text-zinc-500')} />
                  )}
                  <span className="truncate">{resolved.label}</span>
                </button>
                {!isHost && (
                  <button
                    type="button"
                    onClick={() => closeTab(target.key)}
                    className="rounded-md p-1 text-zinc-500 transition-colors hover:bg-rose-500/20 hover:text-rose-200"
                    aria-label={`Close ${resolved.label} tab`}
                    title="Close tab"
                  >
                    <X className="size-3" />
                  </button>
                )}
              </div>
            );
          })}
          <button
            type="button"
            onClick={() => setPickerOpen(true)}
            className="inline-flex h-[30px] shrink-0 items-center gap-1 rounded-lg border border-dashed border-white/15 px-2.5 text-[11px] font-medium text-zinc-400 transition-colors hover:border-emerald-500/35 hover:bg-emerald-500/[0.08] hover:text-emerald-200"
            title="Open a container shell in a new tab"
          >
            <Plus className="size-3.5" />
            Container shell
          </button>
        </div>

        <span className="hidden font-mono text-[10px] text-zinc-600 lg:block">
          {targets.length} session{targets.length === 1 ? '' : 's'}
        </span>
      </div>

      {/* Panes */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {targets.map((target) => {
          const resolved = target.key === HOST_TARGET.key ? hostTarget : target;
          return (
            <TerminalPane
              key={resolved.key}
              target={resolved}
              active={resolved.key === activeKey}
            />
          );
        })}
      </div>

      {pickerOpen && (
        <ContainerShellPicker onClose={() => setPickerOpen(false)} onPick={openContainer} />
      )}
    </div>
  );
}

/* ================================================================== */
/* Terminal pane                                                       */
/* ================================================================== */

function TerminalPane({ target, active }: { target: TerminalTarget; active: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;

  const [status, setStatus] = useState<ConnStatus>('connecting');
  const [reconnectTick, setReconnectTick] = useState(0);
  const [fontSize, setFontSize] = useState(13);
  const [sessionCount, setSessionCount] = useState(1);
  const hasConnectedRef = useRef(false);

  const fitTerminal = useCallback(() => {
    const el = hostRef.current;
    const fit = fitRef.current;
    const term = termRef.current;
    if (!el || !fit || !term) return;
    if (el.clientWidth < 20 || el.clientHeight < 20) return;
    try {
      fit.fit();
    } catch {
      // ignore transient fit errors while layout settles
    }
  }, []);

  /* Create the xterm instance once */
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;

    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: 'block',
      fontSize: 13,
      lineHeight: 1.25,
      fontFamily:
        '"JetBrains Mono", "Fira Code", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
      scrollback: 8000,
      allowTransparency: false,
      theme: {
        background: '#05070a',
        foreground: '#d4d4d8',
        cursor: '#34d399',
        cursorAccent: '#05070a',
        selectionBackground: 'rgba(52, 211, 153, 0.28)',
        black: '#18181b',
        red: '#fb7185',
        green: '#34d399',
        yellow: '#fbbf24',
        blue: '#60a5fa',
        magenta: '#c084fc',
        cyan: '#22d3ee',
        white: '#e4e4e7',
        brightBlack: '#52525b',
        brightRed: '#fda4af',
        brightGreen: '#6ee7b7',
        brightYellow: '#fde68a',
        brightBlue: '#93c5fd',
        brightMagenta: '#d8b4fe',
        brightCyan: '#67e8f9',
        brightWhite: '#fafafa',
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    termRef.current = term;
    fitRef.current = fit;

    term.writeln(
      `\x1b[38;5;244mDSD Terminal · ${target.mode === 'host' ? 'host shell' : `container ${target.label}`}\x1b[0m`,
    );
    term.writeln('\x1b[38;5;244mConnecting…\x1b[0m');

    const dataDisp = term.onData((data) => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(data);
      }
    });

    const resizeDisp = term.onResize(({ cols, rows }) => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'resize', cols, rows }));
      }
    });

    const ro = new ResizeObserver(() => {
      if (activeRef.current) fitTerminal();
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      dataDisp.dispose();
      resizeDisp.dispose();
      const ws = wsRef.current;
      if (ws) {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
      wsRef.current = null;
      try {
        term.dispose();
      } catch {
        // ignore
      }
      termRef.current = null;
      fitRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* Connect the PTY WebSocket (re-runs on reconnect request) */
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;

    if (reconnectTick > 0) {
      term.writeln('\r\n\x1b[38;5;244mReconnecting…\x1b[0m');
    }
    setStatus('connecting');

    const params = new URLSearchParams({ mode: target.mode });
    if (target.mode === 'container' && target.runtimeId && target.containerId) {
      params.set('runtime_id', target.runtimeId);
      params.set('container_id', target.containerId);
    }
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl(`/api/ws/terminal?${params.toString()}`));
    } catch {
      setStatus('closed');
      term.writeln('\x1b[31mCould not create WebSocket connection.\x1b[0m');
      return;
    }
    wsRef.current = ws;
    let disposed = false;

    ws.onopen = () => {
      if (disposed) {
        ws.close();
        return;
      }
      setStatus('open');
      if (hasConnectedRef.current) setSessionCount((n) => n + 1);
      hasConnectedRef.current = true;
      fitTerminal();
      try {
        ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
      } catch {
        // ignore
      }
      if (activeRef.current) term.focus();
    };

    ws.onmessage = (ev: MessageEvent) => {
      if (disposed) return;
      const t = termRef.current;
      if (!t) return;
      const data: unknown = ev.data;
      if (typeof data === 'string') {
        t.write(data);
      } else if (data instanceof ArrayBuffer) {
        t.write(new TextDecoder().decode(data));
      } else if (data instanceof Blob) {
        void data.text().then((text) => {
          if (!disposed) termRef.current?.write(text);
        });
      }
    };

    ws.onerror = () => {
      // onclose handles state + message
    };

    ws.onclose = () => {
      if (disposed) return;
      if (wsRef.current === ws) wsRef.current = null;
      setStatus('closed');
      const t = termRef.current;
      if (t) {
        t.writeln('\r\n\x1b[31m● Connection closed.\x1b[0m \x1b[38;5;244mPress Reconnect to start a new session.\x1b[0m');
      }
    };

    return () => {
      disposed = true;
      if (wsRef.current === ws) wsRef.current = null;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        ws.close();
      } catch {
        // ignore
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target.key, reconnectTick]);

  /* Fit + focus whenever this tab becomes active */
  useEffect(() => {
    if (!active) return;
    const raf = window.requestAnimationFrame(() => {
      fitTerminal();
      termRef.current?.focus();
      const ws = wsRef.current;
      const term = termRef.current;
      if (ws && term && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [active, fitTerminal]);

  /* Apply font size changes */
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.fontSize = fontSize;
    if (activeRef.current) {
      const raf = window.requestAnimationFrame(fitTerminal);
      return () => window.cancelAnimationFrame(raf);
    }
  }, [fontSize, fitTerminal]);

  const reconnect = () => {
    setReconnectTick((t) => t + 1);
  };

  const clear = () => {
    const term = termRef.current;
    if (!term) return;
    term.clear();
    term.focus();
  };

  return (
    <div className={classNames('min-h-0 flex-1 flex-col', active ? 'flex' : 'hidden')}>
      {/* Pane toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-white/[0.05] bg-[#080b10] px-3 py-1.5 sm:px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          {status === 'open' ? (
            <Badge tone="emerald" dot pulse>
              Connected
            </Badge>
          ) : status === 'connecting' ? (
            <Badge tone="amber" dot pulse>
              Connecting
            </Badge>
          ) : (
            <Badge tone="rose" dot>
              Disconnected
            </Badge>
          )}
          <Badge tone={target.mode === 'host' ? 'emerald' : 'cyan'}>
            {target.mode === 'host' ? 'Host PTY' : 'Container PTY'}
          </Badge>
          <span className="truncate font-mono text-[11px] text-zinc-500" title={target.sublabel}>
            {target.sublabel}
          </span>
          {sessionCount > 1 && (
            <span className="hidden font-mono text-[10px] text-zinc-600 sm:inline">session #{sessionCount}</span>
          )}
        </div>

        <div className="flex items-center gap-1">
          <div className="mr-1 hidden items-center gap-1 sm:flex">
            <button
              type="button"
              onClick={() => setFontSize((s) => Math.max(10, s - 1))}
              disabled={fontSize <= 10}
              className="rounded-md border border-white/10 bg-white/[0.03] px-1.5 py-0.5 font-mono text-[11px] text-zinc-400 transition-colors hover:bg-white/[0.08] hover:text-zinc-100 disabled:opacity-40"
              aria-label="Decrease terminal font size"
              title="Decrease font size"
            >
              A−
            </button>
            <span className="w-7 text-center font-mono text-[10px] text-zinc-500 tnum">{fontSize}px</span>
            <button
              type="button"
              onClick={() => setFontSize((s) => Math.min(22, s + 1))}
              disabled={fontSize >= 22}
              className="rounded-md border border-white/10 bg-white/[0.03] px-1.5 py-0.5 font-mono text-[11px] text-zinc-400 transition-colors hover:bg-white/[0.08] hover:text-zinc-100 disabled:opacity-40"
              aria-label="Increase terminal font size"
              title="Increase font size"
            >
              A+
            </button>
          </div>
          <Button size="xs" variant="ghost" icon={Trash2} onClick={clear} title="Clear terminal screen">
            Clear
          </Button>
          <Button
            size="xs"
            variant={status === 'closed' ? 'primary' : 'secondary'}
            icon={RefreshCw}
            loading={status === 'connecting'}
            onClick={reconnect}
            title="Close and reopen the PTY session"
          >
            Reconnect
          </Button>
        </div>
      </div>

      {/* xterm mount */}
      <div className="relative min-h-0 flex-1 bg-[#05070a]">
        <div ref={hostRef} className="terminal-host absolute inset-0 overflow-hidden pl-2 pr-1 pt-1.5" />
        {status === 'connecting' && (
          <div className="pointer-events-none absolute bottom-3 right-4 z-10 flex items-center gap-1.5 rounded-full border border-amber-500/25 bg-[#0d1016]/90 px-2.5 py-1 text-[11px] text-amber-200 shadow-lg backdrop-blur">
            <Spinner className="size-3" />
            Opening PTY…
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-white/[0.05] bg-[#080b10] px-4 py-1 text-[10px] text-zinc-600">
        <span>
          {target.mode === 'host'
            ? 'Interactive root shell on the DSD host'
            : 'Interactive shell inside the container'}
        </span>
        <span className="hidden sm:inline">
          Resize events are forwarded automatically · Scrollback 8,000 lines
        </span>
      </div>
    </div>
  );
}

/* ================================================================== */
/* Container shell picker                                              */
/* ================================================================== */

function ContainerShellPicker({
  onClose,
  onPick,
}: {
  onClose: () => void;
  onPick: (c: ContainerInfo) => void;
}) {
  const [containers, setContainers] = useState<ContainerInfo[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [showStopped, setShowStopped] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api<{ containers: ContainerInfo[] }>('/api/containers');
      setContainers(res.containers ?? []);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (containers ?? []).filter((c) => {
      if (!showStopped && !isContainerRunning(c.state)) return false;
      if (q) {
        const hay = [c.name, c.image, c.engine, c.owner, c.runtime_id, c.stack ?? ''].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [containers, query, showStopped]);

  const runningCount = (containers ?? []).filter((c) => isContainerRunning(c.state)).length;

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      icon={Container}
      title="Open container shell"
      description="Choose a running container. DSD opens an interactive PTY inside it via docker exec / podman exec."
      footer={
        <>
          <Button variant="secondary" icon={RefreshCw} loading={loading && !containers} onClick={() => void load()}>
            Refresh
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[180px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              className="input h-9 pl-8 text-xs"
              placeholder="Search containers…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search containers for shell"
              autoFocus
            />
          </div>
          <label className="inline-flex cursor-pointer select-none items-center gap-2 rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-2 text-[11px] text-zinc-400">
            <input
              type="checkbox"
              checked={showStopped}
              onChange={(e) => setShowStopped(e.target.checked)}
              className="size-3.5 accent-emerald-500"
            />
            Show stopped
          </label>
          <Badge tone="zinc" className="font-mono">
            {runningCount} running
          </Badge>
        </div>

        {error && (
          <Notice
            tone="rose"
            action={
              <Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => void load()}>
                Retry
              </Button>
            }
          >
            Could not load containers: {error}
          </Notice>
        )}

        {loading && !containers ? (
          <div className="space-y-2">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-16 w-full rounded-xl" />
            ))}
          </div>
        ) : !containers || containers.length === 0 ? (
          <EmptyState
            icon={Container}
            title="No containers found"
            description="Deploy a container from the App Store or a Compose stack first, then open a shell here."
          />
        ) : filtered.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/10 px-4 py-8 text-center text-xs text-zinc-500">
            No containers match your filters. Try enabling “Show stopped” or clearing the search.
          </div>
        ) : (
          <div className="max-h-[380px] space-y-1.5 overflow-y-auto pr-0.5">
            {filtered.map((c) => {
              const running = isContainerRunning(c.state);
              return (
                <button
                  key={`${c.runtime_id}:${c.id}`}
                  type="button"
                  onClick={() => onPick(c)}
                  className={classNames(
                    'flex w-full items-center gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-all',
                    running
                      ? 'border-white/[0.07] bg-white/[0.025] hover:border-emerald-500/35 hover:bg-emerald-500/[0.07]'
                      : 'border-white/[0.05] bg-white/[0.015] opacity-65 hover:border-white/15 hover:opacity-100',
                  )}
                >
                  <StatusDot
                    status={running ? 'up' : 'unknown'}
                    pulse={running}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-sm font-medium text-zinc-100">{c.name}</span>
                      <EngineBadge engine={c.engine} />
                      {c.stack && <Badge tone="zinc">{c.stack}</Badge>}
                      {!running && <Badge tone="zinc">stopped</Badge>}
                    </div>
                    <p className="mt-0.5 truncate font-mono text-[11px] text-zinc-500" title={c.image}>
                      {c.image}
                    </p>
                  </div>
                  <div className="hidden shrink-0 text-right text-[11px] text-zinc-500 sm:block">
                    <p className="font-mono">{c.owner || 'root'}</p>
                    <p className="font-mono text-[10px] text-zinc-600">{c.runtime_id}</p>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}
