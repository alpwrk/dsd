import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { api, getErrorMessage } from '../lib/api';
import type { AuthMe, UserInfo } from '../types';

interface AuthContextValue {
  loading: boolean;
  error: string | null;
  user: UserInfo | null;
  needsSetup: boolean;
  tailscaleAuth: boolean;
  refresh: () => Promise<void>;
  login: (username: string, password: string) => Promise<void>;
  setup: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [user, setUser] = useState<UserInfo | null>(null);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [tailscaleAuth, setTailscaleAuth] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const me = await api<AuthMe>('/api/auth/me');
      setUser(me.user);
      setNeedsSetup(Boolean(me.needs_setup));
      setTailscaleAuth(Boolean(me.tailscale_auth));
      setError(null);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const onUnauthorized = () => {
      setUser(null);
    };
    window.addEventListener('dsd:unauthorized', onUnauthorized);
    return () => window.removeEventListener('dsd:unauthorized', onUnauthorized);
  }, []);

  const login = useCallback(async (username: string, password: string) => {
    const res = await api<{ user: UserInfo }>('/api/auth/login', {
      method: 'POST',
      body: { username, password },
    });
    setUser(res.user);
    setNeedsSetup(false);
    setError(null);
  }, []);

  const setup = useCallback(async (username: string, password: string) => {
    const res = await api<{ user: UserInfo }>('/api/auth/setup', {
      method: 'POST',
      body: { username, password },
    });
    setUser(res.user);
    setNeedsSetup(false);
    setError(null);
  }, []);

  const logout = useCallback(async () => {
    try {
      await api<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
    } catch {
      // Even if the request fails, drop local session UI
    }
    setUser(null);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      loading,
      error,
      user,
      needsSetup,
      tailscaleAuth,
      refresh,
      login,
      setup,
      logout,
    }),
    [loading, error, user, needsSetup, tailscaleAuth, refresh, login, setup, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
