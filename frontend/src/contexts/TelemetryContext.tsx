import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { api } from '../lib/api';
import { useWebSocket } from '../lib/ws';
import { eventMessage } from '../lib/alerts';
import type { AlertEvent, SystemSnapshot, TelemetryEnvelope } from '../types';
import { useToast } from '../components/Toast';

interface TelemetryContextValue {
  snapshot: SystemSnapshot | null;
  connected: boolean;
  connecting: boolean;
  alertEvents: AlertEvent[];
  lastAlert: AlertEvent | null;
  clearLastAlert: () => void;
  refresh: () => Promise<void>;
}

const TelemetryContext = createContext<TelemetryContextValue | null>(null);

export function TelemetryProvider({ children }: { children: ReactNode }) {
  const [snapshot, setSnapshot] = useState<SystemSnapshot | null>(null);
  const [alertEvents, setAlertEvents] = useState<AlertEvent[]>([]);
  const [lastAlert, setLastAlert] = useState<AlertEvent | null>(null);
  const toast = useToast();

  const refresh = useCallback(async () => {
    try {
      const snap = await api<SystemSnapshot>('/api/metrics/current');
      setSnapshot(snap);
    } catch {
      // WS will populate when available
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const { status } = useWebSocket('/api/ws/telemetry', {
    onMessage: (ev) => {
      if (typeof ev.data !== 'string') return;
      let envelope: TelemetryEnvelope;
      try {
        envelope = JSON.parse(ev.data) as TelemetryEnvelope;
      } catch {
        return;
      }
      if (envelope.type === 'metrics') {
        setSnapshot(envelope.data as SystemSnapshot);
      } else if (envelope.type === 'alert') {
        const alert = envelope.data as AlertEvent;
        setLastAlert(alert);
        setAlertEvents((prev) => {
          if (alert.id !== undefined) {
            const existing = prev.findIndex((e) => e.id === alert.id);
            if (existing >= 0) {
              const next = [...prev];
              next[existing] = alert;
              return next;
            }
          }
          return [alert, ...prev].slice(0, 40);
        });
        toast.warning('Alert triggered', eventMessage(alert));
      }
    },
  });

  const connected = status === 'open';

  // Fallback polling while the realtime socket is unavailable
  useEffect(() => {
    if (connected) return;
    const id = window.setInterval(() => {
      void refresh();
    }, 8000);
    return () => window.clearInterval(id);
  }, [connected, refresh]);

  const value = useMemo<TelemetryContextValue>(
    () => ({
      snapshot,
      connected,
      connecting: status === 'connecting',
      alertEvents,
      lastAlert,
      clearLastAlert: () => setLastAlert(null),
      refresh,
    }),
    [snapshot, connected, status, alertEvents, lastAlert, refresh],
  );

  return <TelemetryContext.Provider value={value}>{children}</TelemetryContext.Provider>;
}

export function useTelemetry(): TelemetryContextValue {
  const ctx = useContext(TelemetryContext);
  if (!ctx) throw new Error('useTelemetry must be used inside TelemetryProvider');
  return ctx;
}
