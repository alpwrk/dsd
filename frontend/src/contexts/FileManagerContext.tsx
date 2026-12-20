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
import type {
  FileAccount,
  FileAccountsResponse,
  FileAccountViewState,
  FileAccountWorkspace,
  FileManagerPersistedState,
  FileTabState,
} from '../types';

const STORAGE_KEY = 'dsd.fileManager.state.v2';
const LEGACY_STORAGE_KEY = 'dsd.fileManager.state.v1';

interface FileManagerContextValue {
  accounts: FileAccount[];
  defaultAccount: string;
  hydrated: boolean;
  openAccounts: string[];
  activeAccount: string;
  workspaces: Record<string, FileAccountWorkspace>;
  activeWorkspace: FileAccountWorkspace | null;
  /** Backwards-compatible map of each account's currently active tab. */
  tabs: Record<string, FileAccountViewState>;
  activeTab: FileTabState | null;
  // Account tabs
  openAccount: (username: string, initialPath?: string) => void;
  closeAccount: (username: string) => void;
  setActiveAccount: (username: string) => void;
  reorderAccounts: (fromIndex: number, toIndex: number) => void;
  // Per-account folder tabs
  openFolderTab: (account: string, initialPath?: string, activate?: boolean) => string;
  closeFolderTab: (account: string, tabId: string) => void;
  duplicateFolderTab: (account: string, tabId: string) => void;
  closeOtherFolderTabs: (account: string, tabId: string) => void;
  setActiveFolderTab: (account: string, tabId: string) => void;
  reorderFolderTabs: (account: string, fromIndex: number, toIndex: number) => void;
  // Navigation & view state (applies to tabId or active tab of account)
  navigate: (account: string, path: string, tabId?: string) => void;
  goBack: (account: string, tabId?: string) => void;
  goForward: (account: string, tabId?: string) => void;
  goUp: (account: string, tabId?: string) => void;
  updateView: (account: string, partial: Partial<FileAccountViewState>, tabId?: string) => void;
  refreshAccounts: () => Promise<void>;
}

const FileManagerContext = createContext<FileManagerContextValue | null>(null);

function makeTabId(): string {
  try {
    return crypto.randomUUID().slice(0, 8);
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  }
}

function normalizePath(path: string): string {
  const trimmed = path.trim();
  if (!trimmed) return '/';
  const withRoot = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  const cleaned = withRoot.replace(/\/{2,}/g, '/');
  return cleaned.length > 1 && cleaned.endsWith('/') ? cleaned.slice(0, -1) : cleaned;
}

function parentOf(path: string): string {
  const clean = normalizePath(path);
  if (clean === '/') return '/';
  const idx = clean.lastIndexOf('/');
  return idx <= 0 ? '/' : clean.slice(0, idx);
}

function makeTab(
  account: string,
  currentPath: string,
  seed?: Partial<FileAccountViewState>,
  id?: string,
): FileTabState {
  const start = normalizePath(currentPath || '/');
  return {
    id: id || makeTabId(),
    account,
    currentPath: start,
    history: [start],
    historyIndex: 0,
    viewMode: seed?.viewMode === 'grid' ? 'grid' : 'list',
    sortKey:
      seed?.sortKey === 'modified' ||
      seed?.sortKey === 'size' ||
      seed?.sortKey === 'type' ||
      seed?.sortKey === 'color'
        ? seed.sortKey
        : 'name',
    sortDir: seed?.sortDir === 'desc' ? 'desc' : 'asc',
    showHidden: seed?.showHidden === true,
  };
}

function makeWorkspace(account: string, initialPath: string): FileAccountWorkspace {
  const tab = makeTab(account, initialPath);
  return { account, tabs: [tab], activeTabId: tab.id };
}

function sanitizeTab(account: string, raw: unknown): FileTabState | null {
  if (!raw || typeof raw !== 'object') return null;
  const t = raw as Partial<FileTabState>;
  const history = Array.isArray(t.history)
    ? t.history.filter((p): p is string => typeof p === 'string' && p.length > 0).map(normalizePath)
    : [];
  const index =
    typeof t.historyIndex === 'number' && Number.isFinite(t.historyIndex)
      ? Math.min(Math.max(0, Math.floor(t.historyIndex)), Math.max(0, history.length - 1))
      : Math.max(0, history.length - 1);
  const currentPath = normalizePath(
    typeof t.currentPath === 'string' ? t.currentPath : history[index] ?? '/',
  );
  return {
    id: typeof t.id === 'string' && t.id.trim() ? t.id.trim() : makeTabId(),
    account,
    currentPath,
    history: history.length > 0 ? history : [currentPath],
    historyIndex: history.length > 0 ? index : 0,
    viewMode: t.viewMode === 'grid' ? 'grid' : 'list',
    sortKey:
      t.sortKey === 'modified' ||
      t.sortKey === 'size' ||
      t.sortKey === 'type' ||
      t.sortKey === 'color'
        ? t.sortKey
        : 'name',
    sortDir: t.sortDir === 'desc' ? 'desc' : 'asc',
    showHidden: t.showHidden === true,
  };
}

function sanitizeState(raw: unknown): FileManagerPersistedState | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<FileManagerPersistedState>;
  if (!Array.isArray(obj.openAccounts) || typeof obj.activeAccount !== 'string') return null;
  const openAccounts = Array.from(
    new Set(obj.openAccounts.filter((u): u is string => typeof u === 'string' && u.trim().length > 0)),
  );
  if (openAccounts.length === 0) return null;

  const workspaces: Record<string, FileAccountWorkspace> = {};
  for (const username of openAccounts) {
    const rawWs =
      obj.workspaces && typeof obj.workspaces === 'object' ? obj.workspaces[username] : undefined;
    if (rawWs && Array.isArray(rawWs.tabs) && rawWs.tabs.length > 0) {
      const cleanedTabs = rawWs.tabs
        .map((t) => sanitizeTab(username, t))
        .filter((t): t is FileTabState => t !== null);
      if (cleanedTabs.length > 0) {
        const activeTabId = cleanedTabs.some((t) => t.id === rawWs.activeTabId)
          ? rawWs.activeTabId
          : cleanedTabs[0].id;
        workspaces[username] = { account: username, tabs: cleanedTabs, activeTabId };
        continue;
      }
    }
    // Legacy v1 migration (`tabs: Record<string, FileAccountViewState>`)
    const legacyTab = obj.tabs && typeof obj.tabs === 'object' ? obj.tabs[username] : undefined;
    const cleanedLegacy = sanitizeTab(username, legacyTab);
    if (cleanedLegacy) {
      workspaces[username] = {
        account: username,
        tabs: [cleanedLegacy],
        activeTabId: cleanedLegacy.id,
      };
    } else {
      workspaces[username] = makeWorkspace(username, '/');
    }
  }

  const activeAccount = openAccounts.includes(obj.activeAccount)
    ? obj.activeAccount
    : openAccounts[0];
  return { activeAccount, openAccounts, workspaces };
}

function loadLocalState(): FileManagerPersistedState | null {
  try {
    const v2 = window.localStorage.getItem(STORAGE_KEY);
    if (v2) {
      const parsed = sanitizeState(JSON.parse(v2) as unknown);
      if (parsed) return parsed;
    }
    const v1 = window.localStorage.getItem(LEGACY_STORAGE_KEY);
    if (v1) return sanitizeState(JSON.parse(v1) as unknown);
    return null;
  } catch {
    return null;
  }
}

function reorder<T>(arr: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= arr.length || to >= arr.length) return arr;
  const next = [...arr];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

function mutateWorkspaceTab(
  workspaces: Record<string, FileAccountWorkspace>,
  account: string,
  tabId: string | undefined,
  updater: (tab: FileTabState) => FileTabState,
): Record<string, FileAccountWorkspace> {
  const ws = workspaces[account];
  if (!ws || ws.tabs.length === 0) return workspaces;
  const targetId = tabId && ws.tabs.some((t) => t.id === tabId) ? tabId : ws.activeTabId;
  const idx = ws.tabs.findIndex((t) => t.id === targetId);
  if (idx < 0) return workspaces;
  const prevTab = ws.tabs[idx];
  const nextTab = updater(prevTab);
  if (nextTab === prevTab) return workspaces;
  const nextTabs = [...ws.tabs];
  nextTabs[idx] = nextTab;
  return {
    ...workspaces,
    [account]: { ...ws, tabs: nextTabs },
  };
}

export function FileManagerProvider({ children }: { children: ReactNode }) {
  const initialRef = useRef<FileManagerPersistedState | null | undefined>(undefined);
  if (initialRef.current === undefined) {
    initialRef.current = loadLocalState();
  }

  const [accounts, setAccounts] = useState<FileAccount[]>([]);
  const [defaultAccount, setDefaultAccount] = useState<string>('');
  const [hydrated, setHydrated] = useState(false);
  const [openAccounts, setOpenAccounts] = useState<string[]>(
    initialRef.current?.openAccounts ?? [],
  );
  const [activeAccount, setActiveAccountState] = useState<string>(
    initialRef.current?.activeAccount ?? '',
  );
  const [workspaces, setWorkspaces] = useState<Record<string, FileAccountWorkspace>>(
    initialRef.current?.workspaces ?? {},
  );

  const accountsRef = useRef<FileAccount[]>([]);
  accountsRef.current = accounts;
  const hydratedRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const stateRef = useRef<{
    activeAccount: string;
    openAccounts: string[];
    workspaces: Record<string, FileAccountWorkspace>;
  }>({
    activeAccount: initialRef.current?.activeAccount ?? '',
    openAccounts: initialRef.current?.openAccounts ?? [],
    workspaces: initialRef.current?.workspaces ?? {},
  });
  stateRef.current = { activeAccount, openAccounts, workspaces };

  const homeFor = useCallback((username: string): string => {
    return accountsRef.current.find((a) => a.username === username)?.home || '/';
  }, []);

  const persistState = useCallback(
    (next: {
      activeAccount: string;
      openAccounts: string[];
      workspaces: Record<string, FileAccountWorkspace>;
    }) => {
      if (!next.openAccounts.length) return;
      const payload: FileManagerPersistedState = {
        activeAccount: next.activeAccount,
        openAccounts: next.openAccounts,
        workspaces: next.workspaces,
      };
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      } catch {
        // ignore storage quota errors
      }
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        void api('/api/files/state', { method: 'PUT', body: { state: payload } }).catch(() => {
          // keep local copy if backend temporarily unreachable
        });
      }, 400);
    },
    [],
  );

  useEffect(() => {
    if (!hydratedRef.current) return;
    persistState({ activeAccount, openAccounts, workspaces });
  }, [activeAccount, openAccounts, workspaces, persistState]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    };
  }, []);

  const refreshAccounts = useCallback(async () => {
    try {
      const res = await api<FileAccountsResponse>('/api/files/accounts');
      const list = res.accounts ?? [];
      accountsRef.current = list;
      setAccounts(list);
      if (res.default_account) setDefaultAccount(res.default_account);
      if (list.length > 0) {
        const allUsernames = list.map((a) => a.username);
        setWorkspaces((cur) => {
          let changed = false;
          const next = { ...cur };
          for (const a of list) {
            if (!next[a.username] || next[a.username].tabs.length === 0) {
              next[a.username] = makeWorkspace(a.username, a.home || '/');
              changed = true;
            }
          }
          return changed ? next : cur;
        });
        setOpenAccounts((prev) => {
          const merged = Array.from(new Set([...prev, ...allUsernames]));
          return merged.length === prev.length ? prev : merged;
        });
        setActiveAccountState((cur) =>
          cur && allUsernames.includes(cur) ? cur : res.default_account || allUsernames[0],
        );
      }
    } catch {
      // ignore transient failures
    }
  }, []);

  // Hydrate accounts + server-persisted state (falling back to localStorage).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      let accountsRes: FileAccountsResponse | null = null;
      let serverState: FileManagerPersistedState | null = null;
      try {
        accountsRes = await api<FileAccountsResponse>('/api/files/accounts');
      } catch {
        accountsRes = null;
      }
      try {
        const res = await api<{ state: unknown }>('/api/files/state');
        serverState = sanitizeState(res.state);
      } catch {
        serverState = null;
      }
      if (cancelled) return;

      const list = accountsRes?.accounts ?? [];
      if (accountsRes) {
        accountsRef.current = list;
        setAccounts(list);
        if (accountsRes.default_account) setDefaultAccount(accountsRes.default_account);
      }

      const chosen = serverState ?? loadLocalState();
      const allHostAccounts = list.map((a) => a.username);
      const defaultAcct = accountsRes?.default_account || allHostAccounts[0] || '';
      if (chosen && chosen.workspaces) {
        const nextWs: Record<string, FileAccountWorkspace> = { ...chosen.workspaces };
        // Keep every host account open by default (non-closeable)
        const mergedAccounts = Array.from(
          new Set([
            ...chosen.openAccounts,
            ...stateRef.current.openAccounts,
            ...allHostAccounts,
          ]),
        );
        // Put default account first when it wasn't explicitly ordered earlier
        if (defaultAcct && !chosen.openAccounts.includes(defaultAcct) && mergedAccounts.includes(defaultAcct)) {
          const withoutDefault = mergedAccounts.filter((u) => u !== defaultAcct);
          mergedAccounts.splice(0, mergedAccounts.length, defaultAcct, ...withoutDefault);
        }
        for (const u of mergedAccounts) {
          if (stateRef.current.workspaces[u] && !chosen.workspaces[u]) {
            nextWs[u] = stateRef.current.workspaces[u];
          }
          if (!nextWs[u] || nextWs[u].tabs.length === 0) {
            nextWs[u] = makeWorkspace(u, list.find((a) => a.username === u)?.home || '/');
          }
        }
        const deepLinkExtras = stateRef.current.openAccounts.filter(
          (u) => !chosen.openAccounts.includes(u),
        );
        setWorkspaces(nextWs);
        setOpenAccounts(mergedAccounts);
        setActiveAccountState(
          deepLinkExtras.length > 0 && mergedAccounts.includes(stateRef.current.activeAccount)
            ? stateRef.current.activeAccount
            : mergedAccounts.includes(chosen.activeAccount)
              ? chosen.activeAccount
              : defaultAcct || mergedAccounts[0],
        );
      } else if (accountsRes && list.length > 0) {
        const nextWs: Record<string, FileAccountWorkspace> = {};
        for (const a of list) {
          nextWs[a.username] = makeWorkspace(a.username, a.home || '/');
        }
        setWorkspaces(nextWs);
        setOpenAccounts(allHostAccounts);
        setActiveAccountState(defaultAcct);
      }

      hydratedRef.current = true;
      setHydrated(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const openAccount = useCallback(
    (username: string, initialPath?: string) => {
      const clean = username.trim();
      if (!clean) return;
      const start = initialPath ? normalizePath(initialPath) : homeFor(clean);
      setWorkspaces((prev) => {
        const existing = prev[clean];
        if (!existing || existing.tabs.length === 0) {
          return { ...prev, [clean]: makeWorkspace(clean, start) };
        }
        if (!initialPath) return prev;
        // If a tab already shows this path, activate it; otherwise open it in the active tab
        const match = existing.tabs.find((t) => t.currentPath === start);
        if (match) {
          return { ...prev, [clean]: { ...existing, activeTabId: match.id } };
        }
        return mutateWorkspaceTab(prev, clean, existing.activeTabId, (tab) => {
          const history = [...tab.history.slice(0, tab.historyIndex + 1), start];
          return { ...tab, currentPath: start, history, historyIndex: history.length - 1 };
        });
      });
      setOpenAccounts((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
      setActiveAccountState(clean);
    },
    [homeFor],
  );

  const closeAccount = useCallback((_username: string) => {
    // Account file explorers stay permanently open and cannot be closed.
  }, []);

  const setActiveAccount = useCallback(
    (username: string) => {
      if (!username) return;
      if (!stateRef.current.openAccounts.includes(username)) {
        openAccount(username);
        return;
      }
      setActiveAccountState(username);
    },
    [openAccount],
  );

  const reorderAccounts = useCallback((fromIndex: number, toIndex: number) => {
    setOpenAccounts((prev) => reorder(prev, fromIndex, toIndex));
  }, []);

  const openFolderTab = useCallback(
    (account: string, initialPath?: string, activate = true): string => {
      const ws = stateRef.current.workspaces[account];
      const active = ws?.tabs.find((t) => t.id === ws.activeTabId) ?? ws?.tabs[0];
      const path = initialPath ? normalizePath(initialPath) : active?.currentPath || homeFor(account);
      const tab = makeTab(account, path, active);
      setWorkspaces((prev) => {
        const curWs = prev[account] ?? makeWorkspace(account, path);
        const existingTabs = prev[account] ? curWs.tabs : [];
        return {
          ...prev,
          [account]: {
            account,
            tabs: [...existingTabs, tab],
            activeTabId: activate ? tab.id : curWs.activeTabId,
          },
        };
      });
      return tab.id;
    },
    [homeFor],
  );

  const closeFolderTab = useCallback((account: string, tabId: string) => {
    setWorkspaces((prev) => {
      const ws = prev[account];
      if (!ws || ws.tabs.length <= 1) return prev;
      const idx = ws.tabs.findIndex((t) => t.id === tabId);
      if (idx < 0) return prev;
      const nextTabs = ws.tabs.filter((t) => t.id !== tabId);
      const activeTabId =
        ws.activeTabId === tabId
          ? nextTabs[Math.min(idx, nextTabs.length - 1)]?.id ?? nextTabs[0].id
          : ws.activeTabId;
      return { ...prev, [account]: { ...ws, tabs: nextTabs, activeTabId } };
    });
  }, []);

  const duplicateFolderTab = useCallback((account: string, tabId: string) => {
    setWorkspaces((prev) => {
      const ws = prev[account];
      if (!ws) return prev;
      const idx = ws.tabs.findIndex((t) => t.id === tabId);
      if (idx < 0) return prev;
      const src = ws.tabs[idx];
      const clone = makeTab(account, src.currentPath, src);
      const nextTabs = [...ws.tabs];
      nextTabs.splice(idx + 1, 0, clone);
      return { ...prev, [account]: { ...ws, tabs: nextTabs, activeTabId: clone.id } };
    });
  }, []);

  const closeOtherFolderTabs = useCallback((account: string, tabId: string) => {
    setWorkspaces((prev) => {
      const ws = prev[account];
      if (!ws) return prev;
      const keep = ws.tabs.find((t) => t.id === tabId);
      if (!keep) return prev;
      return { ...prev, [account]: { ...ws, tabs: [keep], activeTabId: keep.id } };
    });
  }, []);

  const setActiveFolderTab = useCallback((account: string, tabId: string) => {
    setWorkspaces((prev) => {
      const ws = prev[account];
      if (!ws || ws.activeTabId === tabId || !ws.tabs.some((t) => t.id === tabId)) return prev;
      return { ...prev, [account]: { ...ws, activeTabId: tabId } };
    });
  }, []);

  const reorderFolderTabs = useCallback((account: string, fromIndex: number, toIndex: number) => {
    setWorkspaces((prev) => {
      const ws = prev[account];
      if (!ws) return prev;
      const nextTabs = reorder(ws.tabs, fromIndex, toIndex);
      if (nextTabs === ws.tabs) return prev;
      return { ...prev, [account]: { ...ws, tabs: nextTabs } };
    });
  }, []);

  const navigate = useCallback((account: string, path: string, tabId?: string) => {
    const target = normalizePath(path);
    setWorkspaces((prev) =>
      mutateWorkspaceTab(prev, account, tabId, (tab) => {
        if (tab.currentPath === target) return tab;
        const history = [...tab.history.slice(0, tab.historyIndex + 1), target];
        return { ...tab, currentPath: target, history, historyIndex: history.length - 1 };
      }),
    );
  }, []);

  const goBack = useCallback((account: string, tabId?: string) => {
    setWorkspaces((prev) =>
      mutateWorkspaceTab(prev, account, tabId, (tab) => {
        if (tab.historyIndex <= 0) return tab;
        const idx = tab.historyIndex - 1;
        return { ...tab, historyIndex: idx, currentPath: tab.history[idx] };
      }),
    );
  }, []);

  const goForward = useCallback((account: string, tabId?: string) => {
    setWorkspaces((prev) =>
      mutateWorkspaceTab(prev, account, tabId, (tab) => {
        if (tab.historyIndex >= tab.history.length - 1) return tab;
        const idx = tab.historyIndex + 1;
        return { ...tab, historyIndex: idx, currentPath: tab.history[idx] };
      }),
    );
  }, []);

  const goUp = useCallback((account: string, tabId?: string) => {
    setWorkspaces((prev) =>
      mutateWorkspaceTab(prev, account, tabId, (tab) => {
        const up = parentOf(tab.currentPath);
        if (up === tab.currentPath) return tab;
        const history = [...tab.history.slice(0, tab.historyIndex + 1), up];
        return { ...tab, currentPath: up, history, historyIndex: history.length - 1 };
      }),
    );
  }, []);

  const updateView = useCallback(
    (account: string, partial: Partial<FileAccountViewState>, tabId?: string) => {
      setWorkspaces((prev) =>
        mutateWorkspaceTab(prev, account, tabId, (tab) => ({ ...tab, ...partial })),
      );
    },
    [],
  );

  const tabs = useMemo(() => {
    const out: Record<string, FileAccountViewState> = {};
    for (const [acct, ws] of Object.entries(workspaces)) {
      const t = ws.tabs.find((x) => x.id === ws.activeTabId) ?? ws.tabs[0];
      if (t) out[acct] = t;
    }
    return out;
  }, [workspaces]);

  const activeWorkspace = workspaces[activeAccount] ?? null;
  const activeTab = useMemo(() => {
    if (!activeWorkspace) return null;
    return (
      activeWorkspace.tabs.find((t) => t.id === activeWorkspace.activeTabId) ??
      activeWorkspace.tabs[0] ??
      null
    );
  }, [activeWorkspace]);

  const value = useMemo<FileManagerContextValue>(
    () => ({
      accounts,
      defaultAccount,
      hydrated,
      openAccounts,
      activeAccount,
      workspaces,
      activeWorkspace,
      tabs,
      activeTab,
      openAccount,
      closeAccount,
      setActiveAccount,
      reorderAccounts,
      openFolderTab,
      closeFolderTab,
      duplicateFolderTab,
      closeOtherFolderTabs,
      setActiveFolderTab,
      reorderFolderTabs,
      navigate,
      goBack,
      goForward,
      goUp,
      updateView,
      refreshAccounts,
    }),
    [
      accounts,
      defaultAccount,
      hydrated,
      openAccounts,
      activeAccount,
      workspaces,
      activeWorkspace,
      tabs,
      activeTab,
      openAccount,
      closeAccount,
      setActiveAccount,
      reorderAccounts,
      openFolderTab,
      closeFolderTab,
      duplicateFolderTab,
      closeOtherFolderTabs,
      setActiveFolderTab,
      reorderFolderTabs,
      navigate,
      goBack,
      goForward,
      goUp,
      updateView,
      refreshAccounts,
    ],
  );

  return <FileManagerContext.Provider value={value}>{children}</FileManagerContext.Provider>;
}

export function useFileManager(): FileManagerContextValue {
  const ctx = useContext(FileManagerContext);
  if (!ctx) throw new Error('useFileManager must be used within FileManagerProvider');
  return ctx;
}
