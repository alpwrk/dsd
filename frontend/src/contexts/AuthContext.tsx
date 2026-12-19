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
import type { AuthMe, AuthMode, UserInfo } from '../types';

const UNLOCKED_KEY = 'dsd.unlocked';

function isTabUnlocked(): boolean {
  try {
    return window.sessionStorage.getItem(UNLOCKED_KEY) === '1';
  } catch {
    return false;
  }
}

function setTabUnlocked(unlocked: boolean) {
  try {
    if (unlocked) window.sessionStorage.setItem(UNLOCKED_KEY, '1');
    else window.sessionStorage.removeItem(UNLOCKED_KEY);
  } catch {
    // ignore storage errors
  }
}

interface AuthContextValue {
  loading: boolean;
  error: string | null;
  user: UserInfo | null;
  authMode: AuthMode;
  tailscaleAuth: boolean;
  refresh: () => Promise<void>;
  login: (password: string) => Promise<void>;
  logout: () => Promise<void>;
  setAuthMode: (mode: AuthMode) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [user, setUser] = useState<UserInfo | null>(null);
  const [authMode, setAuthModeState] = useState<AuthMode>('always');
  const [tailscaleAuth, setTailscaleAuth] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const me = await api<AuthMe>('/api/auth/me');
      const mode: AuthMode = me.auth_mode ?? 'always';
      setAuthModeState(mode);
      setTailscaleAuth(Boolean(me.tailscale_auth));
      if (mode === 'disabled') {
        setUser(me.user);
      } else if (mode === 'always' && !isTabUnlocked()) {
        // Require the password each time the website is opened in a new tab/window.
        setUser(null);
      } else {
        setUser(me.user);
      }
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
      setTabUnlocked(false);
      setUser(null);
    };
    window.addEventListener('dsd:unauthorized', onUnauthorized);
    return () => window.removeEventListener('dsd:unauthorized', onUnauthorized);
  }, []);

  const login = useCallback(async (password: string) => {
    const res = await api<{ user: UserInfo; auth_mode?: AuthMode }>('/api/auth/login', {
      method: 'POST',
      body: { password },
    });
    setTabUnlocked(true);
    if (res.auth_mode) setAuthModeState(res.auth_mode);
    setUser(res.user);
    setError(null);
  }, []);

  const logout = useCallback(async () => {
    setTabUnlocked(false);
    try {
      await api<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
    } catch {
      // Even if the request fails, drop local session UI
    }
    setUser(null);
  }, []);

  const setAuthMode = useCallback((mode: AuthMode) => {
    setAuthModeState(mode);
    if (mode === 'always' || mode === 'once_per_device') {
      setTabUnlocked(true);
    }
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      loading,
      error,
      user,
      authMode,
      tailscaleAuth,
      refresh,
      login,
      logout,
      setAuthMode,
    }),
    [loading, error, user, authMode, tailscaleAuth, refresh, login, logout, setAuthMode],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
