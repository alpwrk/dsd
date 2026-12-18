import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { api } from '../lib/api';
import { useInterval } from '../lib/ws';
import { isAlertActive } from '../lib/alerts';
import type { AlertsResponse, TailscaleStatus } from '../types';
import { useTelemetry } from './TelemetryContext';

interface StatusContextValue {
  tailscale: TailscaleStatus | null;
  tailscaleLoading: boolean;
  tailscaleError: string | null;
  refreshTailscale: (silent?: boolean) => Promise<TailscaleStatus | null>;
  alerts: AlertsResponse | null;
  activeAlerts: number;
  refreshAlerts: () => Promise<void>;
}

const StatusContext = createContext<StatusContextValue | null>(null);

export function StatusProvider({ children }: { children: ReactNode }) {
  const [tailscale, setTailscale] = useState<TailscaleStatus | null>(null);
  const [tailscaleLoading, setTailscaleLoading] = useState(true);
  const [tailscaleError, setTailscaleError] = useState<string | null>(null);
  const [alerts, setAlerts] = useState<AlertsResponse | null>(null);
  const lastAlertRef = useRef<unknown>(null);
  const { lastAlert } = useTelemetry();

  const refreshTailscale = useCallback(async (silent = false) => {
    if (!silent) setTailscaleLoading(true);
    try {
      const res = await api<TailscaleStatus>('/api/tailscale/status');
      setTailscale(res);
      setTailscaleError(null);
      return res;
    } catch (err) {
      setTailscaleError(err instanceof Error ? err.message : 'Unable to read Tailscale status');
      return null;
    } finally {
      if (!silent) setTailscaleLoading(false);
    }
  }, []);

  const refreshAlerts = useCallback(async () => {
    try {
      const res = await api<AlertsResponse>('/api/alerts');
      setAlerts(res);
    } catch {
      // keep previous snapshot
    }
  }, []);

  useEffect(() => {
    void refreshTailscale();
    void refreshAlerts();
  }, [refreshTailscale, refreshAlerts]);

  useInterval(() => {
    void refreshTailscale(true);
  }, 15000);

  useInterval(() => {
    void refreshAlerts();
  }, 25000);

  // When a live alert arrives on the telemetry socket, pull the fresh list
  useEffect(() => {
    if (lastAlert && lastAlert !== lastAlertRef.current) {
      lastAlertRef.current = lastAlert;
      void refreshAlerts();
    }
  }, [lastAlert, refreshAlerts]);

  const activeAlerts = useMemo(() => {
    if (!alerts) return 0;
    return alerts.events.filter(isAlertActive).length;
  }, [alerts]);

  const value = useMemo<StatusContextValue>(
    () => ({
      tailscale,
      tailscaleLoading,
      tailscaleError,
      refreshTailscale,
      alerts,
      activeAlerts,
      refreshAlerts,
    }),
    [tailscale, tailscaleLoading, tailscaleError, refreshTailscale, alerts, activeAlerts, refreshAlerts],
  );

  return <StatusContext.Provider value={value}>{children}</StatusContext.Provider>;
}

export function useStatus(): StatusContextValue {
  const ctx = useContext(StatusContext);
  if (!ctx) throw new Error('useStatus must be used inside StatusProvider');
  return ctx;
}
