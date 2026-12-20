import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import {
  Clock,
  Container,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  SquareTerminal,
  User,
  X,
} from 'lucide-react';
import { api, getErrorMessage } from '../lib/api';
import { wsUrl } from '../lib/ws';
import { classNames } from '../lib/format';
import { isContainerRunning } from '../lib/container';
import type { ContainerInfo, HostUser } from '../types';
import { useTelemetry } from '../contexts/TelemetryContext';
import { useTerminals, type TerminalTarget } from '../contexts/TerminalContext';
import {
  Badge,
  Button,
  EmptyState,
  EngineBadge,
  Modal,
  Notice,
  Skeleton,
  StatusDot,
  Tabs,
} from '../components/ui';

type ConnStatus = 'connecting' | 'open' | 'closed';

function formatIdleLimit(mins: number): string {
  if (mins >= 60 && mins % 60 === 0) return `${mins / 60}h`;
  return `${mins}m`;
}

const TERMINAL_FONT_SIZE_KEY = 'dsd.terminal.fontSize';
const DEFAULT_TERMINAL_FONT_SIZE = 12;
const MIN_TERMINAL_FONT_SIZE = 8;
const MAX_TERMINAL_FONT_SIZE = 28;

function loadTerminalFontSize(): number {
  try {
    const raw = Number(window.localStorage.getItem(TERMINAL_FONT_SIZE_KEY));
    if (Number.isFinite(raw) && raw >= MIN_TERMINAL_FONT_SIZE && raw <= MAX_TERMINAL_FONT_SIZE) {
      return Math.round(raw);
    }
  } catch {
    // ignore
  }
  return DEFAULT_TERMINAL_FONT_SIZE;
}

export function TerminalPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { snapshot } = useTelemetry();
  const {
    targets,
    activeKey,
    idleTimeoutMinutes,
    setActiveKey,
    openHost,
    openUser,
    openContainer,
    openContainerParams,
    restartTab,
    closeTab,
    refreshSessions,
  } = useTerminals();

  const [pickerOpen, setPickerOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [fontSize, setFontSize] = useState<number>(loadTerminalFontSize);
  const paramsClearedRef = useRef(false);

  const changeFontSize = useCallback((next: number) => {
    const clamped = Math.min(MAX_TERMINAL_FONT_SIZE, Math.max(MIN_TERMINAL_FONT_SIZE, Math.round(next)));
    setFontSize(clamped);
    try {
      window.localStorage.setItem(TERMINAL_FONT_SIZE_KEY, String(clamped));
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void refreshSessions();
  }, [refreshSessions]);

  useEffect(() => {
    if (paramsClearedRef.current) return;
    paramsClearedRef.current = true;
    const mode = searchParams.get('mode');
    const runtimeId = searchParams.get('runtime_id');
    const containerId = searchParams.get('container_id');
    const userParam = searchParams.get('user');
    if (mode === 'container' && runtimeId && containerId) {
      openContainerParams(runtimeId, containerId, searchParams.get('name'));
    } else if (mode === 'user' && userParam) {
      openUser(userParam, snapshot?.hostname);
    }
    if (searchParams.toString()) {
      setSearchParams({}, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleOpenContainer = useCallback(
    (c: ContainerInfo) => {
      openContainer(c);
      setPickerOpen(false);
    },
    [openContainer],
  );

  const handleOpenUser = useCallback(
    (username: string) => {
      openUser(username, snapshot?.hostname);
      setPickerOpen(false);
    },
    [openUser, snapshot?.hostname],
  );

  const handleOpenHost = useCallback(() => {
    openHost(snapshot?.hostname);
    setPickerOpen(false);
  }, [openHost, snapshot?.hostname]);

  const handleClear = useCallback(async () => {
    if (clearing) return;
    setClearing(true);
    try {
      await restartTab(activeKey, snapshot?.hostname);
    } finally {
      setClearing(false);
    }
  }, [activeKey, clearing, restartTab, snapshot?.hostname]);

  const statusMapRef = useRef<Record<string, ConnStatus>>({});
  const [statuses, setStatuses] = useState<Record<string, ConnStatus>>({});
  const handleStatusChange = useCallback((sessionId: string, next: ConnStatus) => {
    if (statusMapRef.current[sessionId] === next) return;
    statusMapRef.current = { ...statusMapRef.current, [sessionId]: next };
    setStatuses(statusMapRef.current);
  }, []);

  const activeTarget = targets.find((t) => t.key === activeKey);
  const activeStatus = activeTarget ? statuses[activeTarget.sessionId] ?? 'connecting' : 'connecting';

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#000000]">
      {/* Minimal single tab bar */}
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-white/[0.12] bg-[#0a0a0a] px-3 sm:px-4">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {targets.map((target) => {
            const isActive = activeKey === target.key;
            const st = statuses[target.sessionId] ?? 'connecting';
            const Icon =
              target.mode === 'container' ? Container : target.mode === 'user' ? User : SquareTerminal;
            return (
              <div
                key={target.key}
                className={classNames(
                  'group inline-flex h-8 max-w-[220px] shrink-0 items-center border pl-2.5 pr-1 text-xs font-semibold transition-[background-color,border-color,color] duration-120 ease-out',
                  isActive
                    ? 'border-[#2563eb]/60 bg-[#1a1a1a] text-white'
                    : 'border-white/[0.1] bg-[#0a0a0a] text-[#b3b3b3] hover:border-white/[0.2] hover:text-white',
                )}
              >
                <button
                  type="button"
                  onClick={() => setActiveKey(target.key)}
                  className="inline-flex min-w-0 items-center gap-2 pr-1.5"
                  title={target.sublabel}
                >
                  <StatusDot
                    status={st === 'open' ? 'up' : st === 'connecting' ? 'warning' : 'down'}
                    label={st === 'open' ? 'Connected' : st === 'connecting' ? 'Connecting' : 'Closed'}
                    className="size-1.5"
                  />
                  <Icon
                    className={classNames(
                      'size-3.5 shrink-0',
                      isActive ? 'text-[#60a5fa]' : 'text-[#8c8c8c]',
                    )}
                  />
                  <span className="truncate">{target.label}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void closeTab(target.key)}
                  className="p-1 text-[#8c8c8c] transition-colors duration-120 ease-out hover:bg-white/[0.08] hover:text-white"
                  aria-label={`Close ${target.label}`}
                  title="Close session"
                >
                  <X className="size-3.5" />
                </button>
              </div>
            );
          })}

          <button
            type="button"
            onClick={() => setPickerOpen(true)}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 border border-dashed border-white/[0.18] px-2.5 text-xs font-semibold text-[#b3b3b3] transition-[background-color,border-color,color] duration-120 ease-out hover:border-[#2563eb] hover:bg-[#2563eb]/12 hover:text-white"
            title="Open container or account terminal"
          >
            <Plus className="size-3.5" />
            New
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <div
            className="inline-flex h-8 items-center border border-white/[0.1] bg-[#000000]"
            role="group"
            aria-label="Terminal font size"
          >
            <button
              type="button"
              onClick={() => changeFontSize(fontSize - 1)}
              disabled={fontSize <= MIN_TERMINAL_FONT_SIZE}
              aria-label="Decrease terminal font size"
              title="Smaller font"
              className="inline-flex size-7 items-center justify-center text-[#b3b3b3] transition-colors hover:bg-white/[0.06] hover:text-white disabled:opacity-35"
            >
              <Minus className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() => changeFontSize(DEFAULT_TERMINAL_FONT_SIZE)}
              aria-label="Reset terminal font size"
              title={`Reset font size to ${DEFAULT_TERMINAL_FONT_SIZE}px`}
              className="mono min-w-[38px] border-x border-white/[0.08] px-1.5 text-[11px] font-medium text-[#b3b3b3] transition-colors hover:text-white"
            >
              {fontSize}px
            </button>
            <button
              type="button"
              onClick={() => changeFontSize(fontSize + 1)}
              disabled={fontSize >= MAX_TERMINAL_FONT_SIZE}
              aria-label="Increase terminal font size"
              title="Bigger font"
              className="inline-flex size-7 items-center justify-center text-[#b3b3b3] transition-colors hover:bg-white/[0.06] hover:text-white disabled:opacity-35"
            >
              <Plus className="size-3.5" />
            </button>
          </div>

          <Link
            to="/settings"
            className="hidden h-8 items-center gap-1.5 border border-white/[0.1] px-2 font-mono text-[11px] font-medium text-[#8c8c8c] transition-colors duration-120 ease-out hover:border-white/[0.2] hover:text-white sm:inline-flex"
            title="Idle expiration timeout (configure in Settings)"
          >
            <Clock className="size-3.5" />
            {formatIdleLimit(idleTimeoutMinutes)}
          </Link>

          <Button
            size="sm"
            variant={activeStatus === 'closed' ? 'primary' : 'secondary'}
            icon={RotateCcw}
            loading={clearing}
            onClick={() => void handleClear()}
            title="Terminate and restart a fresh terminal session"
          >
            Clear
          </Button>
        </div>
      </div>

      {/* Full-bleed terminal canvas */}
      <div className="relative flex min-h-0 flex-1 flex-col bg-[#000000]">
        {targets.map((target) => (
          <TerminalPane
            key={target.sessionId}
            target={target}
            active={target.key === activeKey}
            fontSize={fontSize}
            onStatusChange={handleStatusChange}
          />
        ))}
      </div>

      {pickerOpen && (
        <NewTerminalModal
          onClose={() => setPickerOpen(false)}
          onPickHost={handleOpenHost}
          onPickContainer={handleOpenContainer}
          onPickUser={handleOpenUser}
        />
      )}
    </div>
  );
}

/* ================================================================== */
/* Terminal pane                                                       */
/* ================================================================== */

function TerminalPane({
  target,
  active,
  fontSize,
  onStatusChange,
}: {
  target: TerminalTarget;
  active: boolean;
  fontSize: number;
  onStatusChange: (sessionId: string, status: ConnStatus) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;

  const fitTerminal = useCallback(() => {
    const el = hostRef.current;
    const fit = fitRef.current;
    const term = termRef.current;
    if (!el || !fit || !term) return;
    if (el.clientWidth < 20 || el.clientHeight < 20) return;
    try {
      fit.fit();
    } catch {
      // ignore transient fit errors
    }
  }, []);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;

    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: 'block',
      fontSize,
      lineHeight: 1.3,
      fontFamily: '"SF Mono", SFMono-Regular, ui-monospace, "JetBrains Mono", Menlo, Consolas, monospace',
      fontWeight: '500',
      fontWeightBold: '700',
      scrollback: 8000,
      allowTransparency: false,
      theme: {
        background: '#000000',
        foreground: '#ffffff',
        cursor: '#3b82f6',
        cursorAccent: '#000000',
        selectionBackground: 'rgba(37, 99, 235, 0.38)',
        black: '#111111',
        red: '#ef4444',
        green: '#22c55e',
        yellow: '#eab308',
        blue: '#3b82f6',
        magenta: '#a855f7',
        cyan: '#06b6d4',
        white: '#e5e5e5',
        brightBlack: '#737373',
        brightRed: '#f87171',
        brightGreen: '#4ade80',
        brightYellow: '#facc15',
        brightBlue: '#60a5fa',
        brightMagenta: '#c084fc',
        brightCyan: '#22d3ee',
        brightWhite: '#ffffff',
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    termRef.current = term;
    fitRef.current = fit;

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

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;

    onStatusChange(target.sessionId, 'connecting');

    const params = new URLSearchParams({
      mode: target.mode,
      session_id: target.sessionId,
      label: target.label,
    });
    if (term.cols > 0 && term.rows > 0) {
      params.set('cols', String(term.cols));
      params.set('rows', String(term.rows));
    }
    if (target.mode === 'container' && target.runtimeId && target.containerId) {
      params.set('runtime_id', target.runtimeId);
      params.set('container_id', target.containerId);
    } else if (target.mode === 'user' && target.user) {
      params.set('user', target.user);
    }

    let ws: WebSocket;
    try {
      ws = new WebSocket(wsUrl(`/api/ws/terminal?${params.toString()}`));
    } catch {
      onStatusChange(target.sessionId, 'closed');
      return;
    }
    wsRef.current = ws;
    let disposed = false;

    ws.onopen = () => {
      if (disposed) {
        ws.close();
        return;
      }
      onStatusChange(target.sessionId, 'open');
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
        try {
          const parsed = JSON.parse(data) as { type?: string; reattached?: boolean };
          if (parsed && parsed.type === 'session') {
            if (parsed.reattached) t.clear();
            return;
          }
        } catch {
          // plain terminal output
        }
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
      // onclose updates status
    };

    ws.onclose = () => {
      if (disposed) return;
      if (wsRef.current === ws) wsRef.current = null;
      onStatusChange(target.sessionId, 'closed');
      termRef.current?.writeln('\r\n\x1b[90m[connection closed]\x1b[0m');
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
  }, [target.sessionId]);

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

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    if (term.options.fontSize === fontSize) return;
    term.options.fontSize = fontSize;
    const raf = window.requestAnimationFrame(() => {
      fitTerminal();
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN && term.cols > 0 && term.rows > 0) {
        ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [fontSize, fitTerminal]);

  return (
    <div className={classNames('relative min-h-0 flex-1 bg-[#000000]', active ? 'flex' : 'hidden')}>
      <div ref={hostRef} className="terminal-host absolute inset-0 overflow-hidden" />
    </div>
  );
}

/* ================================================================== */
/* New terminal modal (Container / Account)                            */
/* ================================================================== */

type PickerTab = 'container' | 'account';

function NewTerminalModal({
  onClose,
  onPickHost,
  onPickContainer,
  onPickUser,
}: {
  onClose: () => void;
  onPickHost: () => void;
  onPickContainer: (c: ContainerInfo) => void;
  onPickUser: (username: string) => void;
}) {
  const [tab, setTab] = useState<PickerTab>('container');

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      icon={SquareTerminal}
      title="Open terminal"
      footer={
        <>
          <Button variant="secondary" icon={SquareTerminal} onClick={onPickHost}>
            DSD account shell
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Tabs<PickerTab>
          tabs={[
            { id: 'container', label: 'Containers', icon: Container },
            { id: 'account', label: 'Accounts', icon: User },
          ]}
          active={tab}
          onChange={setTab}
        />

        <div key={tab} className="animate-panel-in">
          {tab === 'container' ? (
            <ContainerPickerList onPick={onPickContainer} />
          ) : (
            <AccountPickerList onPick={onPickUser} />
          )}
        </div>
      </div>
    </Modal>
  );
}

function ContainerPickerList({ onPick }: { onPick: (c: ContainerInfo) => void }) {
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

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[180px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-[#8c8c8c]" />
          <input
            className="input h-8 pl-8 text-xs"
            placeholder="Search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus
          />
        </div>
        <label className="inline-flex h-8 cursor-pointer select-none items-center gap-2 border border-white/[0.12] bg-[#0a0a0a] px-2.5 text-xs text-[#b3b3b3]">
          <input
            type="checkbox"
            checked={showStopped}
            onChange={(e) => setShowStopped(e.target.checked)}
            className="size-3.5"
          />
          Stopped
        </label>
        <Button size="sm" variant="ghost" icon={RefreshCw} onClick={() => void load()} />
      </div>

      {error && <Notice tone="rose">{error}</Notice>}

      {loading && !containers ? (
        <div className="space-y-2">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-14 w-full" />
          ))}
        </div>
      ) : !containers || containers.length === 0 ? (
        <EmptyState icon={Container} title="No containers found" />
      ) : filtered.length === 0 ? (
        <div className="border border-dashed border-white/[0.12] px-4 py-8 text-center text-xs text-[#8c8c8c]">
          No containers match
        </div>
      ) : (
        <div className="max-h-[340px] space-y-1 overflow-y-auto pr-0.5">
          {filtered.map((c) => {
            const running = isContainerRunning(c.state);
            return (
              <button
                key={`${c.runtime_id}:${c.id}`}
                type="button"
                onClick={() => onPick(c)}
                className={classNames(
                  'flex w-full items-center gap-3 border px-3 py-2.5 text-left transition-[background-color,border-color] duration-120 ease-out',
                  running
                    ? 'border-white/[0.1] bg-[#0a0a0a] hover:border-[#2563eb]/60 hover:bg-[#1a1a1a]'
                    : 'border-white/[0.08] bg-[#0a0a0a] opacity-65 hover:border-white/[0.2] hover:opacity-100',
                )}
              >
                <StatusDot status={running ? 'up' : 'unknown'} label={running ? 'Running' : 'Stopped'} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-sm font-semibold text-white">{c.name}</span>
                    <EngineBadge engine={c.engine} />
                    {c.stack && <Badge tone="zinc">{c.stack}</Badge>}
                  </div>
                  <p className="mt-0.5 truncate font-mono text-[11px] text-[#8c8c8c]">{c.image}</p>
                </div>
                <span className="hidden shrink-0 font-mono text-[11px] text-[#8c8c8c] sm:inline">
                  {c.owner || 'root'}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function AccountPickerList({ onPick }: { onPick: (username: string) => void }) {
  const [users, setUsers] = useState<HostUser[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api<{ users: HostUser[] }>('/api/users/host');
      setUsers(res.users ?? []);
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
    return (users ?? []).filter((u) => {
      if (!q) return true;
      return [u.username, String(u.uid), u.home, u.shell].join(' ').toLowerCase().includes(q);
    });
  }, [users, query]);

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <div className="relative min-w-[180px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-[#8c8c8c]" />
          <input
            className="input h-8 pl-8 text-xs"
            placeholder="Search account"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus
          />
        </div>
        <Button size="sm" variant="ghost" icon={RefreshCw} onClick={() => void load()} />
      </div>

      {error && <Notice tone="rose">{error}</Notice>}

      {loading && !users ? (
        <div className="space-y-2">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-14 w-full" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="border border-dashed border-white/[0.12] px-4 py-8 text-center text-xs text-[#8c8c8c]">
          No accounts match
        </div>
      ) : (
        <div className="max-h-[340px] space-y-1 overflow-y-auto pr-0.5">
          {filtered.map((u) => (
            <button
              key={u.username}
              type="button"
              onClick={() => onPick(u.username)}
              className="flex w-full items-center gap-3 border border-white/[0.1] bg-[#0a0a0a] px-3 py-2.5 text-left transition-[background-color,border-color] duration-120 ease-out hover:border-[#2563eb]/60 hover:bg-[#1a1a1a]"
            >
              <User className="size-4 shrink-0 text-[#60a5fa]" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-white">{u.username}</p>
                <p className="mt-0.5 truncate font-mono text-[11px] text-[#8c8c8c]">
                  uid {u.uid} · {u.home}
                </p>
              </div>
              <span className="hidden shrink-0 font-mono text-[11px] text-[#8c8c8c] sm:inline">
                {u.shell}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
