import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api } from '../lib/api';
import { shortId } from '../lib/format';
import type { ContainerInfo, TerminalSessionInfo } from '../types';

export interface TerminalTarget {
  key: string;
  sessionId: string;
  mode: 'host' | 'container' | 'user';
  runtimeId?: string;
  containerId?: string;
  user?: string;
  label: string;
  sublabel: string;
}

function makeSessionId(): string {
  try {
    return crypto.randomUUID().slice(0, 8);
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  }
}

export function makeHostTarget(hostname?: string, sessionId = 'host-default'): TerminalTarget {
  return {
    key: sessionId === 'host-default' ? 'host' : `host:${sessionId}`,
    sessionId,
    mode: 'host',
    label: 'dsd',
    sublabel: hostname ? `dsd@${hostname}` : 'dsd host',
  };
}

export function makeUserTarget(username: string, hostname?: string): TerminalTarget {
  const clean = username.trim();
  const safe = clean.replace(/[^a-zA-Z0-9_-]/g, '-');
  return {
    key: `user:${clean}`,
    sessionId: `user-${safe}`,
    mode: 'user',
    user: clean,
    label: clean,
    sublabel: hostname ? `${clean}@${hostname}` : clean,
  };
}

export function makeContainerTarget(runtimeId: string, containerId: string, name?: string | null): TerminalTarget {
  const short = shortId(containerId, 10);
  return {
    key: `container:${runtimeId}:${containerId}`,
    sessionId: `container-${runtimeId}-${shortId(containerId, 12)}`.replace(/[^a-zA-Z0-9:_-]/g, '-'),
    mode: 'container',
    runtimeId,
    containerId,
    label: name?.trim() || `container ${shortId(containerId, 8)}`,
    sublabel: `${runtimeId} · ${short}`,
  };
}

interface TerminalContextValue {
  targets: TerminalTarget[];
  activeKey: string;
  idleTimeoutMinutes: number;
  hydrated: boolean;
  setActiveKey: (key: string) => void;
  openHost: (hostname?: string) => void;
  openUser: (username: string, hostname?: string) => void;
  openContainer: (c: ContainerInfo) => void;
  openContainerParams: (runtimeId: string, containerId: string, name?: string | null) => void;
  restartTab: (key: string, hostname?: string) => Promise<void>;
  closeTab: (key: string) => Promise<void>;
  refreshSessions: () => Promise<void>;
  setIdleTimeoutMinutes: (mins: number) => void;
}

const TerminalContext = createContext<TerminalContextValue | null>(null);

export function TerminalProvider({ children }: { children: ReactNode }) {
  const [targets, setTargets] = useState<TerminalTarget[]>([makeHostTarget()]);
  const [activeKey, setActiveKey] = useState<string>('host');
  const [idleTimeoutMinutes, setIdleTimeoutMinutes] = useState<number>(180);
  const [hydrated, setHydrated] = useState(false);

  const refreshSessions = useCallback(async () => {
    try {
      const res = await api<{ sessions: TerminalSessionInfo[]; idle_timeout_minutes: number }>('/api/terminals');
      if (typeof res.idle_timeout_minutes === 'number') {
        setIdleTimeoutMinutes(res.idle_timeout_minutes);
      }
      const serverSessions = res.sessions ?? [];
      if (serverSessions.length > 0) {
        setTargets((prev) => {
          const next = [...prev];
          for (const s of serverSessions) {
            const key =
              s.mode === 'container' && s.runtime_id && s.container_id
                ? `container:${s.runtime_id}:${s.container_id}`
                : s.mode === 'user' && s.user
                  ? `user:${s.user}`
                  : s.id === 'host-default'
                    ? 'host'
                    : `host:${s.id}`;
            if (!next.some((t) => t.sessionId === s.id || t.key === key)) {
              next.push({
                key,
                sessionId: s.id,
                mode: s.mode,
                runtimeId: s.runtime_id ?? undefined,
                containerId: s.container_id ?? undefined,
                user: s.user ?? undefined,
                label: s.label,
                sublabel: s.sublabel,
              });
            } else if (s.mode === 'host' && s.id === 'host-default') {
              const idx = next.findIndex((t) => t.key === 'host');
              if (idx >= 0 && s.label) {
                next[idx] = { ...next[idx], label: s.label, sublabel: s.sublabel };
              }
            }
          }
          return next;
        });
      }
    } catch {
      // Ignore if unauthenticated / unavailable
    } finally {
      setHydrated(true);
    }
  }, []);

  useEffect(() => {
    void refreshSessions();
  }, [refreshSessions]);

  const openHost = useCallback((hostname?: string) => {
    const id = `host-${makeSessionId()}`;
    const t = makeHostTarget(hostname, id);
    setTargets((prev) => [...prev, t]);
    setActiveKey(t.key);
  }, []);

  const openUser = useCallback((username: string, hostname?: string) => {
    const target = makeUserTarget(username, hostname);
    setTargets((prev) => (prev.some((t) => t.key === target.key) ? prev : [...prev, target]));
    setActiveKey(target.key);
  }, []);

  const openContainerParams = useCallback((runtimeId: string, containerId: string, name?: string | null) => {
    const target = makeContainerTarget(runtimeId, containerId, name);
    setTargets((prev) => (prev.some((t) => t.key === target.key) ? prev : [...prev, target]));
    setActiveKey(target.key);
  }, []);

  const openContainer = useCallback(
    (c: ContainerInfo) => {
      openContainerParams(c.runtime_id, c.id, c.name);
    },
    [openContainerParams],
  );

  const restartTab = useCallback(
    async (key: string, hostname?: string) => {
      const target = targets.find((t) => t.key === key);
      if (!target) return;
      try {
        await api(`/api/terminals/${encodeURIComponent(target.sessionId)}`, { method: 'DELETE' });
      } catch {
        // Session may already be closed
      }
      const nextSessionId =
        target.mode === 'container'
          ? `container-${target.runtimeId ?? 'rt'}-${shortId(target.containerId ?? '', 8)}-${makeSessionId()}`.replace(
              /[^a-zA-Z0-9:_-]/g,
              '-',
            )
          : target.mode === 'user'
            ? `user-${(target.user ?? 'u').replace(/[^a-zA-Z0-9_-]/g, '-')}-${makeSessionId()}`
            : `host-${makeSessionId()}`;
      setTargets((prev) =>
        prev.map((t) =>
          t.key === key
            ? {
                ...t,
                sessionId: nextSessionId,
                sublabel:
                  t.mode === 'host' && hostname ? `dsd@${hostname}` : t.sublabel,
              }
            : t,
        ),
      );
    },
    [targets],
  );

  const closeTab = useCallback(
    async (key: string) => {
      const target = targets.find((t) => t.key === key);
      if (target) {
        try {
          await api(`/api/terminals/${encodeURIComponent(target.sessionId)}`, { method: 'DELETE' });
        } catch {
          // Session may already be closed or never started
        }
      }
      setTargets((prev) => {
        const next = prev.filter((t) => t.key !== key);
        if (next.length === 0) {
          const fresh = makeHostTarget(undefined, `host-${makeSessionId()}`);
          setActiveKey(fresh.key);
          return [fresh];
        }
        setActiveKey((cur) => {
          if (cur !== key) return cur;
          const idx = prev.findIndex((t) => t.key === key);
          return (next[Math.min(idx, next.length - 1)] ?? next[0]).key;
        });
        return next;
      });
    },
    [targets],
  );

  return (
    <TerminalContext.Provider
      value={{
        targets,
        activeKey,
        idleTimeoutMinutes,
        hydrated,
        setActiveKey,
        openHost,
        openUser,
        openContainer,
        openContainerParams,
        restartTab,
        closeTab,
        refreshSessions,
        setIdleTimeoutMinutes,
      }}
    >
      {children}
    </TerminalContext.Provider>
  );
}

export function useTerminals(): TerminalContextValue {
  const ctx = useContext(TerminalContext);
  if (!ctx) throw new Error('useTerminals must be used inside TerminalProvider');
  return ctx;
}
