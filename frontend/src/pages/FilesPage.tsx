import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronRight,
  Copy,
  Download,
  Eye,
  EyeOff,
  File,
  FileImage,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  List,
  LayoutGrid,
  Move,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  TriangleAlert,
  Upload,
  User,
  X,
} from 'lucide-react';
import { api, getErrorMessage } from '../lib/api';
import { classNames, formatBytes } from '../lib/format';
import { useToast } from '../components/Toast';
import { useConfirm } from '../components/Confirm';
import { Badge, Button, EmptyState, IconButton, Modal, Notice, Skeleton, copyText } from '../components/ui';
import { useFileManager } from '../contexts/FileManagerContext';
import type {
  FileColor,
  FileEntry,
  FileListResponse,
  FilePreviewResponse,
  FileSortKey,
} from '../types';

/* ------------------------------------------------------------------ */
/* Constants & helpers                                                 */
/* ------------------------------------------------------------------ */

const COLOR_HEX: Record<FileColor, string> = {
  red: '#e5484d',
  orange: '#f97316',
  amber: '#e0a542',
  green: '#4cc38a',
  blue: '#3b82f6',
  violet: '#a78bfa',
  gray: '#71717a',
};
const COLOR_ORDER: FileColor[] = ['red', 'orange', 'amber', 'green', 'blue', 'violet', 'gray'];
const NEUTRAL = '#8c8c8c';

// Exact drag hover & spring-load timings from `gelenmedya/rustyfiles` (MIT):
// - `crates/rf-app/src/workspace.rs` (`DRAG_HOVER_MS`)
// - `crates/rf-app/src/spring_load.rs` (`SPRING_DELAY`, `SPRING_SLOP`)
const DRAG_HOVER_MS = 500;
const SPRING_DELAY_MS = 700;
const SPRING_SLOP_PX = 6;
const INTERNAL_DRAG_MIME = 'application/x-dsd-files';
const TAB_DRAG_MIME = 'application/x-dsd-tab';
const ACCT_DRAG_MIME = 'application/x-dsd-account';

interface InternalDragPayload {
  sourceAccount: string;
  paths: string[];
}

function tabBaseName(path: string): string {
  const clean = path.replace(/\/+$/, '');
  if (!clean || clean === '/') return '/';
  const idx = clean.lastIndexOf('/');
  return idx >= 0 ? clean.slice(idx + 1) || '/' : clean;
}

function colorHex(color: FileColor | null | undefined): string {
  return color ? COLOR_HEX[color] : NEUTRAL;
}

function rawUrl(account: string, path: string, download: boolean): string {
  const p = new URLSearchParams({
    account,
    path,
    download: download ? '1' : '0',
  });
  return `/api/files/raw?${p.toString()}`;
}

function listUrl(
  account: string,
  path: string,
  showHidden: boolean,
  sortKey: FileSortKey,
  sortDir: 'asc' | 'desc',
  q: string,
): string {
  const p = new URLSearchParams({
    account,
    path,
    show_hidden: showHidden ? '1' : '0',
    sort: sortKey,
    dir: sortDir,
  });
  if (q.trim()) p.set('q', q.trim());
  return `/api/files/list?${p.toString()}`;
}

function formatModified(ms: number): string {
  if (!ms) return '—';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function parentPath(path: string): string {
  if (path === '/' || !path) return '/';
  const idx = path.lastIndexOf('/');
  return idx <= 0 ? '/' : path.slice(0, idx);
}

function joinPath(dir: string, name: string): string {
  if (dir === '/') return `/${name}`;
  return `${dir.replace(/\/$/, '')}/${name}`;
}

function segmentsOf(path: string): Array<{ label: string; path: string }> {
  const out: Array<{ label: string; path: string }> = [{ label: '/', path: '/' }];
  if (!path || path === '/') return out;
  const parts = path.split('/').filter(Boolean);
  let cur = '';
  for (const part of parts) {
    cur += `/${part}`;
    out.push({ label: part, path: cur });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Upload types                                                        */
/* ------------------------------------------------------------------ */

interface UploadItem {
  id: number;
  name: string;
  dir: string;
  size: number;
  loaded: number;
  status: 'uploading' | 'done' | 'error';
  error?: string;
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

export function FilesPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const toast = useToast();
  const confirm = useConfirm();
  const {
    accounts,
    defaultAccount,
    hydrated,
    openAccounts,
    activeAccount,
    workspaces,
    activeWorkspace,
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
  } = useFileManager();

  const pendingLinkRef = useRef<{ account: string | null; path: string | null } | null>(null);
  const paramsHandledRef = useRef(false);
  useEffect(() => {
    if (paramsHandledRef.current) return;
    paramsHandledRef.current = true;
    const accountParam = searchParams.get('account');
    const pathParam = searchParams.get('path');
    if (accountParam || pathParam) {
      pendingLinkRef.current = { account: accountParam || null, path: pathParam || null };
      if (accountParam) openAccount(accountParam, pathParam || undefined);
    }
    if (searchParams.toString()) setSearchParams({}, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!hydrated || !pendingLinkRef.current) return;
    const { account, path } = pendingLinkRef.current;
    pendingLinkRef.current = null;
    const targetAcct = account || activeAccount || defaultAccount;
    if (targetAcct && path) {
      openAccount(targetAcct, path);
    }
  }, [hydrated, activeAccount, defaultAccount, openAccount]);

  const tab = activeTab;
  const currentPath = tab?.currentPath ?? '/';
  const viewMode = tab?.viewMode ?? 'list';
  const sortKey = tab?.sortKey ?? 'name';
  const sortDir = tab?.sortDir ?? 'asc';
  const showHidden = tab?.showHidden ?? false;

  /* Listing */
  const [data, setData] = useState<FileListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const refreshListing = useCallback(() => setRefreshNonce((n) => n + 1), []);

  const [filterInput, setFilterInput] = useState('');
  const [debouncedFilter, setDebouncedFilter] = useState('');
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedFilter(filterInput), 150);
    return () => window.clearTimeout(t);
  }, [filterInput]);
  // Reset filter when switching accounts.
  const lastAccountRef = useRef<string>('');
  useEffect(() => {
    if (lastAccountRef.current && lastAccountRef.current !== activeAccount) {
      setFilterInput('');
      setDebouncedFilter('');
    }
    lastAccountRef.current = activeAccount;
  }, [activeAccount]);

  const fetchKey = `${activeAccount}|${currentPath}|${showHidden ? 1 : 0}|${sortKey}|${sortDir}|${debouncedFilter}|${refreshNonce}`;
  useEffect(() => {
    if (!activeAccount || !tab) return;
    const ctrl = new AbortController();
    let cancelled = false;
    setLoading(true);
    setListError(null);
    api<FileListResponse>(
      listUrl(activeAccount, currentPath, showHidden, sortKey, sortDir, debouncedFilter),
      { signal: ctrl.signal },
    )
      .then((res) => {
        if (cancelled) return;
        setData(res);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setListError(getErrorMessage(err));
        setLoading(false);
      });
    return () => {
      cancelled = true;
      ctrl.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchKey]);

  const entries = useMemo<FileEntry[]>(() => data?.entries ?? [], [data]);
  const accountInfo = useMemo(
    () => accounts.find((a) => a.username === activeAccount) ?? null,
    [accounts, activeAccount],
  );

  /* Selection & preview */
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [imageDims, setImageDims] = useState<{ w: number; h: number } | null>(null);
  const [previewData, setPreviewData] = useState<FilePreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const selectedEntry = useMemo(
    () => entries.find((e) => e.path === selectedPath) ?? null,
    [entries, selectedPath],
  );
  const imageEntries = useMemo(
    () => entries.filter((e) => e.is_image && e.kind === 'file'),
    [entries],
  );

  // Clear selection/preview context when navigating.
  const lastPathKeyRef = useRef('');
  useEffect(() => {
    const key = `${activeAccount}|${currentPath}`;
    if (lastPathKeyRef.current && lastPathKeyRef.current !== key) {
      setSelectedPath(null);
      setPreviewOpen(false);
      setImageDims(null);
      setPreviewData(null);
    }
    lastPathKeyRef.current = key;
  }, [activeAccount, currentPath]);

  useEffect(() => {
    setImageDims(null);
  }, [selectedPath]);

  useEffect(() => {
    if (!previewOpen || !selectedEntry || selectedEntry.kind === 'dir' || !activeAccount) {
      if (!previewOpen) setPreviewData(null);
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    setPreviewError(null);
    const p = new URLSearchParams({ account: activeAccount, path: selectedEntry.path });
    api<FilePreviewResponse>(`/api/files/preview?${p.toString()}`)
      .then((res) => {
        if (cancelled) return;
        setPreviewData(res);
        setPreviewLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setPreviewData(null);
        setPreviewError(getErrorMessage(err));
        setPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [previewOpen, selectedEntry?.path, selectedEntry?.kind, activeAccount]); // eslint-disable-line react-hooks/exhaustive-deps

  const selectEntry = useCallback((entry: FileEntry, openPreview = true) => {
    setSelectedPath(entry.path);
    if (openPreview) setPreviewOpen(true);
  }, []);

  const openEntry = useCallback(
    (entry: FileEntry) => {
      if (entry.kind === 'dir') {
        navigate(activeAccount, entry.path);
      } else {
        selectEntry(entry, true);
      }
    },
    [activeAccount, navigate, selectEntry],
  );

  const stepImage = useCallback(
    (dir: 1 | -1) => {
      if (imageEntries.length === 0 || !selectedPath) return;
      const idx = imageEntries.findIndex((e) => e.path === selectedPath);
      const nextIdx =
        idx < 0
          ? 0
          : (idx + dir + imageEntries.length) % imageEntries.length;
      const next = imageEntries[nextIdx];
      if (next) {
        setSelectedPath(next.path);
        setPreviewOpen(true);
      }
    },
    [imageEntries, selectedPath],
  );

  /* Path editing */
  const [pathEditing, setPathEditing] = useState(false);
  const [pathDraft, setPathDraft] = useState('');
  const beginPathEdit = useCallback(() => {
    setPathDraft(currentPath);
    setPathEditing(true);
  }, [currentPath]);
  const commitPathEdit = useCallback(() => {
    const target = pathDraft.trim();
    if (target) navigate(activeAccount, target.startsWith('/') ? target : `/${target}`);
    setPathEditing(false);
  }, [activeAccount, navigate, pathDraft]);

  /* Account picker */
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);

  /* Context menu & color popover */
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; entry: FileEntry } | null>(null);
  const [colorPop, setColorPop] = useState<{ x: number; y: number; entry: FileEntry } | null>(null);
  useEffect(() => {
    if (!contextMenu && !colorPop) return;
    const onClick = () => {
      setContextMenu(null);
      setColorPop(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setContextMenu(null);
        setColorPop(null);
      }
    };
    window.addEventListener('click', onClick);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', onClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu, colorPop]);

  const openColorPopAt = useCallback((entry: FileEntry, x: number, y: number) => {
    setContextMenu(null);
    setColorPop({ x: Math.min(x, Math.max(8, window.innerWidth - 280)), y: Math.min(y, Math.max(8, window.innerHeight - 140)), entry });
  }, []);

  /* Folder colors */
  const [busyColorPath, setBusyColorPath] = useState<string | null>(null);
  const applyColor = useCallback(
    async (entry: FileEntry, color: FileColor | null) => {
      const previous = entry.color;
      setBusyColorPath(entry.path);
      setData((prev) =>
        prev
          ? { ...prev, entries: prev.entries.map((e) => (e.path === entry.path ? { ...e, color } : e)) }
          : prev,
      );
      setColorPop(null);
      setContextMenu(null);
      try {
        await api('/api/files/color', { method: 'PUT', body: { path: entry.path, color } });
        toast.success(color ? `Folder marked ${color}` : 'Folder color cleared', entry.name);
      } catch (err) {
        setData((prev) =>
          prev
            ? { ...prev, entries: prev.entries.map((e) => (e.path === entry.path ? { ...e, color: previous } : e)) }
            : prev,
        );
        toast.error('Could not set folder color', getErrorMessage(err));
      } finally {
        setBusyColorPath(null);
      }
    },
    [toast],
  );

  /* Modals: new folder / rename / move */
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [creatingFolder, setCreatingFolder] = useState(false);

  const [renameTarget, setRenameTarget] = useState<FileEntry | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renaming, setRenaming] = useState(false);

  const [moveTarget, setMoveTarget] = useState<FileEntry | null>(null);
  const [moveDest, setMoveDest] = useState('');
  const [moving, setMoving] = useState(false);
  const [opMode, setOpMode] = useState<'move' | 'copy'>('move');

  const openRename = useCallback((entry: FileEntry) => {
    setContextMenu(null);
    setRenameTarget(entry);
    setRenameValue(entry.name);
  }, []);

  const openMove = useCallback(
    (entry: FileEntry, mode: 'move' | 'copy') => {
      setContextMenu(null);
      setOpMode(mode);
      setMoveTarget(entry);
      setMoveDest(currentPath);
    },
    [currentPath],
  );

  const submitMkdir = useCallback(async () => {
    const name = newFolderName.trim();
    if (!name || creatingFolder) return;
    setCreatingFolder(true);
    try {
      await api('/api/files/mkdir', {
        method: 'POST',
        body: { account: activeAccount, path: currentPath, name },
      });
      toast.success('Folder created', name);
      setNewFolderOpen(false);
      setNewFolderName('');
      refreshListing();
    } catch (err) {
      toast.error('Could not create folder', getErrorMessage(err));
    } finally {
      setCreatingFolder(false);
    }
  }, [activeAccount, creatingFolder, currentPath, newFolderName, refreshListing, toast]);

  const submitRename = useCallback(async () => {
    if (!renameTarget || renaming) return;
    const newName = renameValue.trim();
    if (!newName || newName.includes('/')) {
      toast.error('Invalid name', 'Enter a name without slashes.');
      return;
    }
    setRenaming(true);
    try {
      await api('/api/files/rename', {
        method: 'POST',
        body: { account: activeAccount, path: renameTarget.path, new_name: newName },
      });
      toast.success('Renamed', newName);
      setRenameTarget(null);
      if (selectedPath === renameTarget.path) setSelectedPath(joinPath(parentPath(renameTarget.path), newName));
      refreshListing();
    } catch (err) {
      toast.error('Could not rename', getErrorMessage(err));
    } finally {
      setRenaming(false);
    }
  }, [activeAccount, renameTarget, renameValue, renaming, refreshListing, selectedPath, toast]);

  const submitMoveCopy = useCallback(async () => {
    if (!moveTarget || moving) return;
    const destination = moveDest.trim();
    if (!destination) return;
    setMoving(true);
    try {
      if (opMode === 'move') {
        await api('/api/files/move', {
          method: 'POST',
          body: { account: activeAccount, paths: [moveTarget.path], destination },
        });
        toast.success('Moved', moveTarget.name);
        if (selectedPath === moveTarget.path) {
          setSelectedPath(null);
          setPreviewOpen(false);
        }
      } else {
        await api('/api/files/copy', {
          method: 'POST',
          body: { account: activeAccount, paths: [moveTarget.path], destination },
        });
        toast.success('Copied', moveTarget.name);
      }
      setMoveTarget(null);
      refreshListing();
    } catch (err) {
      toast.error(opMode === 'move' ? 'Could not move' : 'Could not copy', getErrorMessage(err));
    } finally {
      setMoving(false);
    }
  }, [activeAccount, moveDest, moveTarget, moving, opMode, refreshListing, selectedPath, toast]);

  const deleteEntry = useCallback(
    async (entry: FileEntry) => {
      setContextMenu(null);
      const ok = await confirm({
        title: `Delete ${entry.name}?`,
        description:
          entry.kind === 'dir'
            ? 'This folder and everything inside it will be permanently deleted.'
            : 'This file will be permanently deleted.',
        confirmLabel: 'Delete',
        danger: true,
      });
      if (!ok) return;
      try {
        await api('/api/files/delete', {
          method: 'POST',
          body: { account: activeAccount, paths: [entry.path] },
        });
        toast.success('Deleted', entry.name);
        if (selectedPath === entry.path) {
          setSelectedPath(null);
          setPreviewOpen(false);
        }
        refreshListing();
      } catch (err) {
        toast.error('Could not delete', getErrorMessage(err));
      }
    },
    [activeAccount, confirm, refreshListing, selectedPath, toast],
  );

  const downloadEntry = useCallback(
    (entry: FileEntry) => {
      setContextMenu(null);
      const a = document.createElement('a');
      a.href = rawUrl(activeAccount, entry.path, true);
      a.download = entry.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
    },
    [activeAccount],
  );

  const copyEntryPath = useCallback((entry: FileEntry) => {
    setContextMenu(null);
    void copyText(entry.path).then((ok) => {
      if (ok) toast.success('Path copied', entry.path);
    });
  }, [toast]);

  /* Uploads */
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const uploadIdRef = useRef(1);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadQueueRef = useRef<Array<{ id: number; file: File; dir: string; account: string }>>([]);
  const [uploadTargetDir, setUploadTargetDir] = useState<string | null>(null);
  const uploadingRef = useRef(false);

  const runUploadQueue = useCallback(async () => {
    if (uploadingRef.current) return;
    uploadingRef.current = true;
    const touchedDirs = new Set<string>();
    try {
      while (uploadQueueRef.current.length > 0) {
        const job = uploadQueueRef.current.shift()!;
        touchedDirs.add(job.dir);
        const doUpload = (overwrite: boolean) =>
          new Promise<{ ok: boolean; status: number; text: string }>((resolve) => {
            const params = new URLSearchParams({
              account: job.account,
              dir: job.dir,
              name: job.file.name,
              overwrite: overwrite ? '1' : '0',
            });
            const xhr = new XMLHttpRequest();
            xhr.open('POST', `/api/files/upload?${params.toString()}`);
            xhr.withCredentials = true;
            xhr.setRequestHeader('Content-Type', 'application/octet-stream');
            xhr.upload.onprogress = (ev) => {
              if (ev.lengthComputable) {
                setUploads((prev) =>
                  prev.map((u) => (u.id === job.id ? { ...u, loaded: ev.loaded } : u)),
                );
              }
            };
            xhr.onload = () => {
              resolve({
                ok: xhr.status >= 200 && xhr.status < 300,
                status: xhr.status,
                text: xhr.responseText ?? '',
              });
            };
            xhr.onerror = () => resolve({ ok: false, status: 0, text: 'Network error during upload.' });
            xhr.onabort = () => resolve({ ok: false, status: 0, text: 'Upload aborted.' });
            xhr.send(job.file);
          });

        let result = await doUpload(false);
        if (!result.ok && result.status === 409) {
          const overwrite = await confirm({
            title: `Overwrite ${job.file.name}?`,
            description: `A file with this name already exists in ${job.dir}.`,
            confirmLabel: 'Overwrite',
            danger: true,
          });
          if (overwrite) result = await doUpload(true);
        }

        if (result.ok) {
          setUploads((prev) =>
            prev.map((u) => (u.id === job.id ? { ...u, status: 'done', loaded: u.size } : u)),
          );
        } else {
          let message = result.text || `Upload failed (${result.status || 'network'})`;
          try {
            const parsed = JSON.parse(result.text) as Record<string, unknown>;
            const m = parsed.error ?? parsed.message;
            if (typeof m === 'string' && m.trim()) message = m;
          } catch {
            // plain text
          }
          setUploads((prev) =>
            prev.map((u) => (u.id === job.id ? { ...u, status: 'error', error: message } : u)),
          );
          toast.error(`Upload failed: ${job.file.name}`, message);
        }
      }
    } finally {
      uploadingRef.current = false;
      if (touchedDirs.has(currentPath)) refreshListing();
      if (uploadQueueRef.current.length > 0) void runUploadQueue();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [confirm, currentPath, refreshListing, toast]);

  const queueUploads = useCallback(
    (files: File[], dir: string, targetAccount?: string) => {
      if (files.length === 0) return;
      const acct = targetAccount || activeAccount;
      const jobs = files.map((file) => {
        const id = uploadIdRef.current++;
        setUploads((prev) => [
          ...prev.slice(-11),
          { id, name: file.name, dir, size: file.size, loaded: 0, status: 'uploading' as const },
        ]);
        return { id, file, dir, account: acct };
      });
      uploadQueueRef.current.push(...jobs);
      void runUploadQueue();
    },
    [activeAccount, runUploadQueue],
  );

  const dismissUpload = useCallback((id: number) => {
    setUploads((prev) => prev.filter((u) => u.id !== id));
  }, []);
  const clearFinishedUploads = useCallback(() => {
    setUploads((prev) => prev.filter((u) => u.status === 'uploading'));
  }, []);

  /* Internal & OS drag & drop + RustyFiles hover-to-open (500ms) + spring-load (700ms) */
  const [dragOverPane, setDragOverPane] = useState(false);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [draggingInternal, setDraggingInternal] = useState<InternalDragPayload | null>(null);
  const [dragCopyMode, setDragCopyMode] = useState(false);
  const [dwellAccount, setDwellAccount] = useState<string | null>(null);
  const [dwellTabId, setDwellTabId] = useState<string | null>(null);
  const [springFolder, setSpringFolder] = useState<string | null>(null);
  const [tabDropIdx, setTabDropIdx] = useState<number | null>(null);
  const [acctDropIdx, setAcctDropIdx] = useState<number | null>(null);
  const [tabContextMenu, setTabContextMenu] = useState<{ x: number; y: number; tabId: string; path: string } | null>(null);

  const dragCounterRef = useRef(0);
  const internalDragRef = useRef<InternalDragPayload | null>(null);
  const tabDragIdxRef = useRef<number | null>(null);
  const acctDragIdxRef = useRef<number | null>(null);
  const acctHoverTimerRef = useRef<number | null>(null);
  const acctHoverKeyRef = useRef<string | null>(null);
  const tabHoverTimerRef = useRef<number | null>(null);
  const tabHoverKeyRef = useRef<string | null>(null);
  const springTimerRef = useRef<number | null>(null);
  const springKeyRef = useRef<string | null>(null);
  const springAnchorRef = useRef<{ x: number; y: number } | null>(null);

  const clearAcctDwell = useCallback(() => {
    if (acctHoverTimerRef.current !== null) {
      window.clearTimeout(acctHoverTimerRef.current);
      acctHoverTimerRef.current = null;
    }
    acctHoverKeyRef.current = null;
    setDwellAccount(null);
  }, []);

  const clearTabDwell = useCallback(() => {
    if (tabHoverTimerRef.current !== null) {
      window.clearTimeout(tabHoverTimerRef.current);
      tabHoverTimerRef.current = null;
    }
    tabHoverKeyRef.current = null;
    setDwellTabId(null);
  }, []);

  const clearSpring = useCallback(() => {
    if (springTimerRef.current !== null) {
      window.clearTimeout(springTimerRef.current);
      springTimerRef.current = null;
    }
    springKeyRef.current = null;
    springAnchorRef.current = null;
    setSpringFolder(null);
  }, []);

  const resetAllDragState = useCallback(() => {
    dragCounterRef.current = 0;
    internalDragRef.current = null;
    tabDragIdxRef.current = null;
    acctDragIdxRef.current = null;
    setDraggingInternal(null);
    setDragCopyMode(false);
    setDragOverPane(false);
    setDropTarget(null);
    setTabDropIdx(null);
    setAcctDropIdx(null);
    clearAcctDwell();
    clearTabDwell();
    clearSpring();
  }, [clearAcctDwell, clearTabDwell, clearSpring]);

  useEffect(() => {
    const onGlobalDragEnd = () => resetAllDragState();
    const onGlobalClick = () => setTabContextMenu(null);
    window.addEventListener('dragend', onGlobalDragEnd);
    window.addEventListener('drop', onGlobalDragEnd);
    window.addEventListener('click', onGlobalClick);
    return () => {
      window.removeEventListener('dragend', onGlobalDragEnd);
      window.removeEventListener('drop', onGlobalDragEnd);
      window.removeEventListener('click', onGlobalClick);
      clearAcctDwell();
      clearTabDwell();
      clearSpring();
    };
  }, [resetAllDragState, clearAcctDwell, clearTabDwell, clearSpring]);

  const hasExternalFiles = (e: DragEvent) =>
    Array.from(e.dataTransfer.types ?? []).includes('Files');

  const isFileDrag = (e: DragEvent) =>
    Boolean(internalDragRef.current) ||
    Array.from(e.dataTransfer.types ?? []).includes(INTERNAL_DRAG_MIME) ||
    hasExternalFiles(e);

  const readInternalPayload = (e: DragEvent): InternalDragPayload | null => {
    if (internalDragRef.current) return internalDragRef.current;
    try {
      const raw = e.dataTransfer.getData(INTERNAL_DRAG_MIME);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as InternalDragPayload;
      if (parsed && Array.isArray(parsed.paths) && parsed.paths.length > 0) return parsed;
    } catch {
      // ignore
    }
    return null;
  };

  const transferItems = useCallback(
    async (
      paths: string[],
      destination: string,
      destAccount: string,
      mode: 'move' | 'copy',
    ) => {
      if (paths.length === 0) return;
      const cleanDest = destination === '/' ? '/' : destination.replace(/\/+$/, '');
      const validPaths = paths.filter((p) => {
        const cleanSrc = p === '/' ? '/' : p.replace(/\/+$/, '');
        if (cleanSrc === cleanDest) return false;
        if (cleanDest.startsWith(`${cleanSrc}/`)) return false;
        if (mode === 'move' && parentPath(cleanSrc) === cleanDest) return false;
        return true;
      });
      if (validPaths.length === 0) {
        toast.info('Nothing to transfer', mode === 'move' ? 'Items are already in that folder.' : 'Choose a different folder.');
        return;
      }
      try {
        const endpoint = mode === 'copy' ? '/api/files/copy' : '/api/files/move';
        await api(endpoint, {
          method: 'POST',
          body: { account: destAccount, paths: validPaths, destination: cleanDest },
        });
        toast.success(
          mode === 'copy' ? `Copied ${validPaths.length} item${validPaths.length > 1 ? 's' : ''}` : `Moved ${validPaths.length} item${validPaths.length > 1 ? 's' : ''}`,
          `${destAccount}:${cleanDest}`,
        );
        refreshListing();
      } catch (err) {
        toast.error(mode === 'copy' ? 'Copy failed' : 'Move failed', getErrorMessage(err));
      }
    },
    [toast, refreshListing],
  );

  const startEntryDrag = useCallback((entry: FileEntry, e: DragEvent) => {
    const payload: InternalDragPayload = { sourceAccount: activeAccount, paths: [entry.path] };
    internalDragRef.current = payload;
    setDraggingInternal(payload);
    setDragCopyMode(e.ctrlKey || e.altKey);
    e.dataTransfer.effectAllowed = 'copyMove';
    e.dataTransfer.setData(INTERNAL_DRAG_MIME, JSON.stringify(payload));
    e.dataTransfer.setData('text/plain', entry.path);
  }, [activeAccount]);

  const armAccountDwell = useCallback(
    (username: string) => {
      if (username === activeAccount) {
        clearAcctDwell();
        return;
      }
      if (acctHoverKeyRef.current === username) return;
      clearAcctDwell();
      acctHoverKeyRef.current = username;
      setDwellAccount(username);
      acctHoverTimerRef.current = window.setTimeout(() => {
        acctHoverTimerRef.current = null;
        acctHoverKeyRef.current = null;
        setDwellAccount(null);
        setActiveAccount(username);
      }, DRAG_HOVER_MS);
    },
    [activeAccount, clearAcctDwell, setActiveAccount],
  );

  const armTabDwell = useCallback(
    (tabId: string) => {
      if (activeTab?.id === tabId) {
        clearTabDwell();
        return;
      }
      if (tabHoverKeyRef.current === tabId) return;
      clearTabDwell();
      tabHoverKeyRef.current = tabId;
      setDwellTabId(tabId);
      tabHoverTimerRef.current = window.setTimeout(() => {
        tabHoverTimerRef.current = null;
        tabHoverKeyRef.current = null;
        setDwellTabId(null);
        setActiveFolderTab(activeAccount, tabId);
      }, DRAG_HOVER_MS);
    },
    [activeAccount, activeTab?.id, clearTabDwell, setActiveFolderTab],
  );

  const feedSpringFolder = useCallback(
    (folderPath: string, clientX: number, clientY: number) => {
      const payload = internalDragRef.current;
      // Never spring-open a folder that is itself being dragged
      if (payload && payload.paths.some((p) => p === folderPath || folderPath.startsWith(`${p}/`))) {
        clearSpring();
        return;
      }
      if (springKeyRef.current === folderPath && springAnchorRef.current) {
        const dx = clientX - springAnchorRef.current.x;
        const dy = clientY - springAnchorRef.current.y;
        if (dx * dx + dy * dy <= SPRING_SLOP_PX * SPRING_SLOP_PX) {
          return;
        }
      }
      clearSpring();
      springKeyRef.current = folderPath;
      springAnchorRef.current = { x: clientX, y: clientY };
      setSpringFolder(folderPath);
      springTimerRef.current = window.setTimeout(() => {
        springTimerRef.current = null;
        springKeyRef.current = null;
        springAnchorRef.current = null;
        setSpringFolder(null);
        setDropTarget(null);
        navigate(activeAccount, folderPath);
      }, SPRING_DELAY_MS);
    },
    [activeAccount, clearSpring, navigate],
  );

  const onPaneDragEnter = (e: DragEvent) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    dragCounterRef.current += 1;
    setDragOverPane(true);
    setDragCopyMode(e.ctrlKey || e.altKey);
  };
  const onPaneDragLeave = (e: DragEvent) => {
    if (!isFileDrag(e)) return;
    dragCounterRef.current -= 1;
    if (dragCounterRef.current <= 0) {
      dragCounterRef.current = 0;
      setDragOverPane(false);
      setDropTarget(null);
      clearSpring();
    }
  };
  const onPaneDragOver = (e: DragEvent) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    const copy = Boolean(internalDragRef.current) && (e.ctrlKey || e.altKey);
    setDragCopyMode(copy);
    e.dataTransfer.dropEffect = hasExternalFiles(e) ? 'copy' : copy ? 'copy' : 'move';
  };
  const onPaneDrop = (e: DragEvent) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    const targetDir = dropTarget ?? currentPath;
    const copy = e.ctrlKey || e.altKey;
    const internal = readInternalPayload(e);
    const extFiles = Array.from(e.dataTransfer.files ?? []);
    resetAllDragState();
    if (internal) {
      void transferItems(internal.paths, targetDir, activeAccount, copy ? 'copy' : 'move');
    } else if (extFiles.length > 0) {
      queueUploads(extFiles, targetDir, activeAccount);
    }
  };

  /* Keyboard shortcuts */
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase() ?? '';
      const inField =
        tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable === true;
      if (inField) return;
      if (newFolderOpen || renameTarget || moveTarget) return;

      if (e.key === 'Escape') {
        setPreviewOpen(false);
        setContextMenu(null);
        setColorPop(null);
        setPathEditing(false);
        return;
      }
      if (!activeAccount) return;

      if (e.key === ' ' || e.code === 'Space') {
        if (selectedEntry) {
          e.preventDefault();
          setPreviewOpen((open) => !open);
        }
        return;
      }
      if (previewOpen && selectedEntry?.is_image) {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          stepImage(-1);
          return;
        }
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          stepImage(1);
          return;
        }
      }
      if (e.altKey && e.key === 'ArrowUp') {
        e.preventDefault();
        goUp(activeAccount);
        return;
      }
      if (e.key === 'Backspace') {
        e.preventDefault();
        goUp(activeAccount);
        return;
      }
      if (e.key === 'Enter') {
        if (selectedEntry) {
          e.preventDefault();
          openEntry(selectedEntry);
        }
        return;
      }
      if (e.key === 'F2') {
        if (selectedEntry) {
          e.preventDefault();
          openRename(selectedEntry);
        }
        return;
      }
      if (e.key === 'Delete' || e.key === 'Del') {
        if (selectedEntry) {
          e.preventDefault();
          void deleteEntry(selectedEntry);
        }
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (entries.length === 0) return;
        e.preventDefault();
        const idx = selectedPath ? entries.findIndex((en) => en.path === selectedPath) : -1;
        const nextIdx =
          e.key === 'ArrowDown'
            ? Math.min(entries.length - 1, idx + 1)
            : Math.max(0, idx - 1);
        const next = entries[idx < 0 && e.key === 'ArrowUp' ? entries.length - 1 : nextIdx];
        if (next) {
          setSelectedPath(next.path);
          setPreviewOpen(true);
        }
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [
    activeAccount,
    deleteEntry,
    entries,
    goUp,
    newFolderOpen,
    openEntry,
    openRename,
    previewOpen,
    renameTarget,
    moveTarget,
    selectedEntry,
    selectedPath,
    stepImage,
  ]);

  /* Sort helpers */
  const setSort = useCallback(
    (key: FileSortKey) => {
      if (!activeAccount) return;
      if (key === sortKey) {
        updateView(activeAccount, { sortDir: sortDir === 'asc' ? 'desc' : 'asc' });
      } else {
        updateView(activeAccount, { sortKey: key, sortDir: 'asc' });
      }
    },
    [activeAccount, sortDir, sortKey, updateView],
  );

  const SortHeader = ({ label, k, className }: { label: string; k: FileSortKey; className?: string }) => (
    <th className={className}>
      <button
        type="button"
        onClick={() => setSort(k)}
        aria-label={`Sort by ${label}`}
        className={classNames(
          'inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide transition-colors',
          sortKey === k ? 'text-[#60a5fa]' : 'text-[#8c8c8c] hover:text-white',
        )}
      >
        {label}
        {sortKey === k &&
          (sortDir === 'asc' ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
      </button>
    </th>
  );

  const canGoBack = (tab?.historyIndex ?? 0) > 0;
  const canGoForward = tab ? tab.historyIndex < tab.history.length - 1 : false;
  const crumbs = segmentsOf(data?.current_path || currentPath);
  const effectivePath = data?.current_path || currentPath;

  if (!hydrated && openAccounts.length === 0) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-[#000000]" aria-label="Files">
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-white/[0.12] bg-[#0a0a0a] px-3">
          <Skeleton className="h-8 w-40" />
          <Skeleton className="h-8 w-24" />
        </div>
        <div className="space-y-2 p-4">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-9 w-full" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#000000]" aria-label="Files">
      {/* ---------- Account tab bar (hover 500ms while dragging to switch account) ---------- */}
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-white/[0.1] bg-[#000000] px-3 sm:px-4">
        <div
          role="tablist"
          aria-label="File accounts"
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto overflow-y-hidden"
        >
          {openAccounts.map((username, idx) => {
            const info = accounts.find((a) => a.username === username);
            const isActiveTab = username === activeAccount;
            const ws = workspaces[username];
            const wsActivePath =
              ws?.tabs.find((t) => t.id === ws.activeTabId)?.currentPath ??
              ws?.tabs[0]?.currentPath ??
              info?.home ??
              '/';
            const isDwelling = dwellAccount === username;
            const isAcctReorderTarget = acctDropIdx === idx;
            return (
              <div
                key={username}
                draggable
                onDragStart={(e) => {
                  acctDragIdxRef.current = idx;
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData(ACCT_DRAG_MIME, String(idx));
                }}
                onDragEnd={resetAllDragState}
                onDragOver={(e) => {
                  if (acctDragIdxRef.current !== null) {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    setAcctDropIdx(idx);
                    return;
                  }
                  if (!isFileDrag(e)) return;
                  e.preventDefault();
                  const copy = Boolean(internalDragRef.current) && (e.ctrlKey || e.altKey);
                  setDragCopyMode(copy);
                  e.dataTransfer.dropEffect = hasExternalFiles(e) ? 'copy' : copy ? 'copy' : 'move';
                  armAccountDwell(username);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    if (acctHoverKeyRef.current === username) clearAcctDwell();
                    if (acctDropIdx === idx) setAcctDropIdx(null);
                  }
                }}
                onDrop={(e) => {
                  if (acctDragIdxRef.current !== null) {
                    e.preventDefault();
                    const from = acctDragIdxRef.current;
                    resetAllDragState();
                    reorderAccounts(from, idx);
                    return;
                  }
                  if (!isFileDrag(e)) return;
                  e.preventDefault();
                  const copy = e.ctrlKey || e.altKey;
                  const internal = readInternalPayload(e);
                  const extFiles = Array.from(e.dataTransfer.files ?? []);
                  resetAllDragState();
                  if (internal) {
                    void transferItems(internal.paths, wsActivePath, username, copy ? 'copy' : 'move');
                  } else if (extFiles.length > 0) {
                    queueUploads(extFiles, wsActivePath, username);
                  }
                }}
                onMouseDown={(e) => {
                  if (e.button === 1 && openAccounts.length > 1) {
                    e.preventDefault();
                    closeAccount(username);
                  }
                }}
                className={classNames(
                  'group relative inline-flex h-7 max-w-[240px] shrink-0 items-center border pl-2.5 pr-1 text-xs font-semibold transition-colors duration-120',
                  isActiveTab
                    ? 'border-[#2563eb]/70 bg-[#1a1a1a] text-white'
                    : 'border-white/[0.09] bg-[#0a0a0a] text-[#b3b3b3] hover:border-white/[0.2] hover:text-white',
                  isDwelling && 'border-[#2563eb] bg-[#2563eb]/15 text-white',
                  isAcctReorderTarget && 'border-l-2 border-l-[#2563eb]',
                )}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActiveTab}
                  aria-label={`Account ${username}`}
                  onClick={() => setActiveAccount(username)}
                  className="inline-flex min-w-0 items-center gap-2 pr-1.5"
                  title={`${username} · ${wsActivePath} (hover ${DRAG_HOVER_MS}ms while dragging to open)`}
                >
                  <User className={classNames('size-3 shrink-0', isActiveTab ? 'text-[#60a5fa]' : 'text-[#8c8c8c]')} />
                  <span className="truncate">{username}</span>
                  {info?.is_default && (
                    <span className="shrink-0 text-[10px] font-medium text-[#8c8c8c]">default</span>
                  )}
                  {ws && ws.tabs.length > 1 && (
                    <span className="tnum shrink-0 bg-white/[0.08] px-1 text-[10px] text-[#b3b3b3]">
                      {ws.tabs.length}
                    </span>
                  )}
                </button>
                {openAccounts.length > 1 && (
                  <button
                    type="button"
                    onClick={() => closeAccount(username)}
                    className="p-0.5 text-[#8c8c8c] transition-colors hover:bg-white/[0.08] hover:text-white"
                    aria-label={`Close ${username} tab`}
                    title="Close account tab"
                  >
                    <X className="size-3" />
                  </button>
                )}
                {isDwelling && (
                  <span
                    className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] origin-left bg-[#2563eb]"
                    style={{ animation: `rf-dwell ${DRAG_HOVER_MS}ms linear forwards` }}
                  />
                )}
              </div>
            );
          })}

          <div className="relative shrink-0">
            <button
              type="button"
              onClick={() => setAccountMenuOpen((v) => !v)}
              aria-label="Add account"
              aria-haspopup="menu"
              aria-expanded={accountMenuOpen}
              className="inline-flex h-7 items-center gap-1 border border-dashed border-white/[0.18] px-2 text-xs font-semibold text-[#b3b3b3] transition-colors hover:border-[#2563eb] hover:bg-[#2563eb]/10 hover:text-white"
            >
              <Plus className="size-3" />
              Account
            </button>
            {accountMenuOpen && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setAccountMenuOpen(false)} aria-hidden />
                <div
                  role="menu"
                  aria-label="Accounts"
                  className="absolute left-0 top-[calc(100%+6px)] z-40 w-[320px] max-w-[92vw] border border-white/[0.14] bg-[#111111] shadow-[0_16px_40px_rgba(0,0,0,0.55)]"
                >
                  <div className="border-b border-white/[0.09] px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-[#8c8c8c]">
                    Accounts
                  </div>
                  <div className="max-h-[320px] overflow-y-auto p-1">
                    {accounts.length === 0 ? (
                      <div className="px-3 py-4 text-xs text-[#8c8c8c]">No accounts available</div>
                    ) : (
                      accounts.map((a) => (
                        <button
                          key={a.username}
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            openAccount(a.username);
                            setAccountMenuOpen(false);
                          }}
                          className="flex w-full items-center gap-2.5 px-2.5 py-2 text-left transition-colors hover:bg-[#1a1a1a]"
                        >
                          <User className="size-4 shrink-0 text-[#60a5fa]" />
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-1.5">
                              <span className="truncate text-xs font-semibold text-white">{a.username}</span>
                              {a.is_default && <Badge tone="brand">default</Badge>}
                            </span>
                            <span className="mono block truncate text-[11px] text-[#8c8c8c]">
                              uid {a.uid} · {a.home}
                            </span>
                          </span>
                          {a.has_podman_socket && <Badge tone="zinc">Podman</Badge>}
                          {!a.accessible && (
                            <TriangleAlert className="size-3.5 shrink-0 text-[#e0a542]" aria-label="Not accessible" />
                          )}
                          {openAccounts.includes(a.username) && <Check className="size-3.5 shrink-0 text-[#4cc38a]" />}
                        </button>
                      ))
                    )}
                  </div>
                  <div className="border-t border-white/[0.09] px-3 py-2">
                    <Button size="xs" variant="ghost" icon={RefreshCw} onClick={() => void refreshAccounts()}>
                      Refresh accounts
                    </Button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>

        <span
          className="hidden shrink-0 items-center gap-1.5 border border-white/[0.1] bg-[#0a0a0a] px-2 py-1 text-[11px] text-[#8c8c8c] md:inline-flex"
          title="File manager tabs never expire"
        >
          <span className="inline-block size-1.5 bg-[#4cc38a]" />
          Persistent
        </span>
      </div>

      {/* ---------- Per-account folder tab bar (RustyFiles-style, 500ms hover-to-open) ---------- */}
      {activeWorkspace && (
        <div
          role="tablist"
          aria-label={`Tabs for ${activeAccount}`}
          className="flex h-9 shrink-0 items-center gap-1 overflow-x-auto overflow-y-hidden border-b border-white/[0.1] bg-[#0a0a0a] px-3 sm:px-4"
        >
          {activeWorkspace.tabs.map((ft, idx) => {
            const isActiveFt = ft.id === activeTab?.id;
            const isDwelling = dwellTabId === ft.id;
            const isReorderTarget = tabDropIdx === idx;
            const label = tabBaseName(ft.currentPath);
            return (
              <div
                key={ft.id}
                draggable
                onDragStart={(e) => {
                  tabDragIdxRef.current = idx;
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData(TAB_DRAG_MIME, String(idx));
                }}
                onDragEnd={resetAllDragState}
                onDragOver={(e) => {
                  if (tabDragIdxRef.current !== null) {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    setTabDropIdx(idx);
                    return;
                  }
                  if (!isFileDrag(e)) return;
                  e.preventDefault();
                  const copy = Boolean(internalDragRef.current) && (e.ctrlKey || e.altKey);
                  setDragCopyMode(copy);
                  e.dataTransfer.dropEffect = hasExternalFiles(e) ? 'copy' : copy ? 'copy' : 'move';
                  armTabDwell(ft.id);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    if (tabHoverKeyRef.current === ft.id) clearTabDwell();
                    if (tabDropIdx === idx) setTabDropIdx(null);
                  }
                }}
                onDrop={(e) => {
                  if (tabDragIdxRef.current !== null) {
                    e.preventDefault();
                    const from = tabDragIdxRef.current;
                    resetAllDragState();
                    reorderFolderTabs(activeAccount, from, idx);
                    return;
                  }
                  if (!isFileDrag(e)) return;
                  e.preventDefault();
                  const copy = e.ctrlKey || e.altKey;
                  const internal = readInternalPayload(e);
                  const extFiles = Array.from(e.dataTransfer.files ?? []);
                  resetAllDragState();
                  if (internal) {
                    void transferItems(internal.paths, ft.currentPath, activeAccount, copy ? 'copy' : 'move');
                  } else if (extFiles.length > 0) {
                    queueUploads(extFiles, ft.currentPath, activeAccount);
                  }
                }}
                onMouseDown={(e) => {
                  if (e.button === 1 && activeWorkspace.tabs.length > 1) {
                    e.preventDefault();
                    closeFolderTab(activeAccount, ft.id);
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setTabContextMenu({
                    x: Math.min(e.clientX, window.innerWidth - 220),
                    y: Math.min(e.clientY, window.innerHeight - 180),
                    tabId: ft.id,
                    path: ft.currentPath,
                  });
                }}
                className={classNames(
                  'group relative inline-flex h-7 max-w-[200px] min-w-[76px] shrink-0 items-center border pl-2 pr-1 text-xs transition-colors',
                  isActiveFt
                    ? 'border-white/[0.16] border-b-[#0a0a0a] bg-[#161616] font-semibold text-white'
                    : 'border-white/[0.06] bg-[#0a0a0a] font-medium text-[#8c8c8c] hover:border-white/[0.14] hover:bg-[#111111] hover:text-[#e5e5e5]',
                  isDwelling && 'border-[#2563eb] bg-[#2563eb]/15 text-white',
                  isReorderTarget && 'border-l-2 border-l-[#2563eb]',
                )}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActiveFt}
                  aria-label={`Folder tab ${label}`}
                  onClick={() => setActiveFolderTab(activeAccount, ft.id)}
                  title={`${ft.currentPath} (drag files here or hold ${DRAG_HOVER_MS}ms to open)`}
                  className="inline-flex min-w-0 flex-1 items-center gap-1.5 pr-1 text-left"
                >
                  <Folder className={classNames('size-3 shrink-0', isActiveFt ? 'text-[#60a5fa]' : 'text-[#8c8c8c]')} />
                  <span className="truncate">{label}</span>
                </button>
                {activeWorkspace.tabs.length > 1 && (
                  <button
                    type="button"
                    aria-label={`Close tab ${label}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      closeFolderTab(activeAccount, ft.id);
                    }}
                    className="p-0.5 text-[#8c8c8c] transition-colors hover:bg-white/[0.1] hover:text-white"
                  >
                    <X className="size-3" />
                  </button>
                )}
                {isDwelling && (
                  <span
                    className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] origin-left bg-[#2563eb]"
                    style={{ animation: `rf-dwell ${DRAG_HOVER_MS}ms linear forwards` }}
                  />
                )}
              </div>
            );
          })}
          <button
            type="button"
            aria-label="New tab"
            title="New tab (same folder)"
            onClick={() => openFolderTab(activeAccount, currentPath, true)}
            className="inline-flex size-7 shrink-0 items-center justify-center border border-transparent text-[#8c8c8c] transition-colors hover:border-white/[0.14] hover:bg-white/[0.06] hover:text-white"
          >
            <Plus className="size-3.5" />
          </button>
        </div>
      )}

      {/* ---------- Toolbar ---------- */}
      <div className="shrink-0 border-b border-white/[0.09] bg-[#0a0a0a] px-3 py-2 sm:px-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            <IconButton label="Back" icon={ArrowLeft} disabled={!canGoBack} onClick={() => goBack(activeAccount)} />
            <IconButton label="Forward" icon={ArrowRight} disabled={!canGoForward} onClick={() => goForward(activeAccount)} />
            <IconButton label="Up" icon={ArrowUp} disabled={currentPath === '/'} onClick={() => goUp(activeAccount)} />
            <IconButton label="Refresh" icon={RefreshCw} loading={loading} onClick={refreshListing} />
          </div>

          {/* Breadcrumb / path edit */}
          {pathEditing ? (
            <input
              className="input h-8 min-w-[200px] flex-1 font-mono text-xs"
              aria-label="Path"
              value={pathDraft}
              autoFocus
              onChange={(e) => setPathDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitPathEdit();
                if (e.key === 'Escape') setPathEditing(false);
              }}
              onBlur={() => setPathEditing(false)}
            />
          ) : (
            <div
              className="flex h-8 min-w-[180px] flex-1 cursor-text items-center gap-0.5 overflow-x-auto overflow-y-hidden border border-white/[0.15] bg-[#000000] px-2 font-mono text-xs"
              aria-label="Current path"
              onClick={beginPathEdit}
            >
              {crumbs.map((seg, i) => (
                <span key={seg.path} className="inline-flex shrink-0 items-center">
                  {i > 0 && <ChevronRight className="size-3 text-[#525252]" />}
                  <button
                    type="button"
                    aria-label={`Go to ${seg.path}`}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      navigate(activeAccount, seg.path);
                    }}
                    className={classNames(
                      'px-1 py-0.5 transition-colors hover:text-[#60a5fa]',
                      i === crumbs.length - 1 ? 'font-semibold text-white' : 'text-[#b3b3b3]',
                    )}
                  >
                    {seg.label}
                  </button>
                </span>
              ))}
              <span className="flex-1" />
              <IconButton label="Edit path" icon={Pencil} onClick={(ev) => { ev.stopPropagation(); beginPathEdit(); }} />
            </div>
          )}

          <div className="relative w-full sm:w-36">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-[#8c8c8c]" />
            <input
              className="input h-8 pl-8 text-xs"
              aria-label="Filter files"
              placeholder="Filter…"
              value={filterInput}
              onChange={(e) => setFilterInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setFilterInput('');
              }}
            />
          </div>

          <div className="flex items-center gap-1" role="group" aria-label="View mode">
            <IconButton
              label="List view"
              icon={List}
              tone={viewMode === 'list' ? 'default' : 'ghost'}
              aria-pressed={viewMode === 'list'}
              onClick={() => updateView(activeAccount, { viewMode: 'list' })}
              className={viewMode === 'list' ? 'border-[#2563eb]/60 bg-[#2563eb]/15 text-[#60a5fa]' : undefined}
            />
            <IconButton
              label="Grid view"
              icon={LayoutGrid}
              tone={viewMode === 'grid' ? 'default' : 'ghost'}
              aria-pressed={viewMode === 'grid'}
              onClick={() => updateView(activeAccount, { viewMode: 'grid' })}
              className={viewMode === 'grid' ? 'border-[#2563eb]/60 bg-[#2563eb]/15 text-[#60a5fa]' : undefined}
            />
            <IconButton
              label="Show hidden files"
              icon={showHidden ? Eye : EyeOff}
              aria-pressed={showHidden}
              tone={showHidden ? 'default' : 'ghost'}
              onClick={() => updateView(activeAccount, { showHidden: !showHidden })}
              className={showHidden ? 'border-[#2563eb]/60 bg-[#2563eb]/15 text-[#60a5fa]' : undefined}
            />
          </div>

          <div className="flex items-center gap-1">
            <div className="w-[106px]">
              <select
                className="input h-8 text-xs"
                aria-label="Sort by"
                value={sortKey}
                onChange={(e) => updateView(activeAccount, { sortKey: e.target.value as FileSortKey })}
              >
                <option value="name">Name</option>
                <option value="modified">Modified</option>
                <option value="size">Size</option>
                <option value="type">Type</option>
                <option value="color">Color</option>
              </select>
            </div>
            <IconButton
              label="Toggle sort direction"
              icon={sortDir === 'asc' ? ArrowUp : ArrowDown}
              onClick={() => updateView(activeAccount, { sortDir: sortDir === 'asc' ? 'desc' : 'asc' })}
            />
          </div>

          <div className="flex items-center gap-1.5">
            <Button size="sm" variant="secondary" icon={FolderPlus} aria-label="New folder" onClick={() => { setNewFolderName(''); setNewFolderOpen(true); }}>
              New folder
            </Button>
            <Button size="sm" variant="primary" icon={Upload} aria-label="Upload" onClick={() => { setUploadTargetDir(null); fileInputRef.current?.click(); }}>
              Upload
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              aria-label="Upload files"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                if (files.length > 0) queueUploads(files, uploadTargetDir ?? currentPath);
                setUploadTargetDir(null);
                e.target.value = '';
              }}
            />
          </div>
        </div>

        {/* Root chips */}
        {data && data.roots.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5" aria-label="Quick locations">
            <HardDrive className="size-3.5 text-[#8c8c8c]" />
            {data.roots.map((root) => (
              <button
                key={`${root.label}:${root.path}`}
                type="button"
                onClick={() => navigate(activeAccount, root.path)}
                aria-label={`Go to ${root.label}`}
                className={classNames(
                  'border px-2 py-0.5 font-mono text-[11px] transition-colors',
                  effectivePath === root.path
                    ? 'border-[#2563eb]/70 bg-[#2563eb]/15 text-[#93c5fd]'
                    : 'border-white/[0.12] bg-[#000000] text-[#b3b3b3] hover:border-white/[0.25] hover:text-white',
                )}
              >
                {root.label}
              </button>
            ))}
            {accountInfo && (
              <span className="mono ml-1 truncate text-[11px] text-[#8c8c8c]">
                {activeAccount} · {accountInfo.home}
              </span>
            )}
          </div>
        )}
      </div>

      {/* ---------- Main pane + preview ---------- */}
      <div className="flex min-h-0 flex-1">
        <div
          className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-[#0a0a0a]"
          onDragEnter={onPaneDragEnter}
          onDragLeave={onPaneDragLeave}
          onDragOver={onPaneDragOver}
          onDrop={onPaneDrop}
        >
          {listError && (
            <div className="p-3">
              <Notice tone="rose" action={<Button size="sm" variant="secondary" icon={RefreshCw} onClick={refreshListing}>Retry</Button>}>
                {listError}
              </Notice>
            </div>
          )}

          <div className="min-h-0 flex-1 overflow-auto">
            {loading && !data ? (
              <div className="space-y-2 p-4">
                {Array.from({ length: 6 }).map((_, i) => (
                  <Skeleton key={i} className="h-9 w-full" />
                ))}
              </div>
            ) : entries.length === 0 && !listError ? (
              <div className="p-6">
                <EmptyState
                  icon={FolderOpen}
                  title={debouncedFilter ? 'No files match the filter' : 'This folder is empty'}
                  action={
                    <div className="flex gap-2">
                      <Button size="sm" variant="secondary" icon={FolderPlus} onClick={() => setNewFolderOpen(true)}>
                        New folder
                      </Button>
                      <Button size="sm" variant="primary" icon={Upload} onClick={() => fileInputRef.current?.click()}>
                        Upload
                      </Button>
                    </div>
                  }
                />
              </div>
            ) : viewMode === 'list' ? (
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10 bg-[#0a0a0a]">
                  <tr className="border-b border-white/[0.12]">
                    <SortHeader label="Name" k="name" className="px-3 py-2" />
                    <SortHeader label="Size" k="size" className="w-[110px] px-3 py-2 text-right" />
                    <SortHeader label="Modified" k="modified" className="hidden w-[196px] whitespace-nowrap px-3 py-2 md:table-cell" />
                    <SortHeader label="Perms" k="type" className="hidden w-[110px] px-3 py-2 lg:table-cell" />
                    <th className="hidden w-[110px] px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-[#8c8c8c] xl:table-cell">
                      Owner
                    </th>
                    <th className="w-[132px] px-3 py-2 text-right text-[11px] font-semibold uppercase tracking-wide text-[#8c8c8c]">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map((entry) => (
                    <ListRow
                      key={entry.path}
                      entry={entry}
                      account={activeAccount}
                      selected={selectedPath === entry.path}
                      dropTarget={dropTarget === entry.path}
                      springActive={springFolder === entry.path}
                      colorBusy={busyColorPath === entry.path}
                      onSelect={() => selectEntry(entry)}
                      onOpen={() => openEntry(entry)}
                      onDragStartEntry={(ev) => startEntryDrag(entry, ev)}
                      onDragEndEntry={resetAllDragState}
                      onContextMenu={(ev) => {
                        ev.preventDefault();
                        setSelectedPath(entry.path);
                        const x = Math.min(ev.clientX, window.innerWidth - 260);
                        const y = Math.min(ev.clientY, window.innerHeight - 300);
                        setContextMenu({ x: Math.max(8, x), y: Math.max(8, y), entry });
                      }}
                      onColorClick={(ev) => {
                        ev.stopPropagation();
                        openColorPopAt(entry, ev.clientX, ev.clientY);
                      }}
                      onDownload={() => downloadEntry(entry)}
                      onRename={() => openRename(entry)}
                      onDelete={() => void deleteEntry(entry)}
                      onDragEnterFolder={() => {
                        if (entry.kind === 'dir') setDropTarget(entry.path);
                      }}
                      onDragOverFolder={(ev) => {
                        if (entry.kind === 'dir') {
                          setDropTarget(entry.path);
                          feedSpringFolder(entry.path, ev.clientX, ev.clientY);
                        }
                      }}
                      onDragLeaveFolder={() => {
                        if (dropTarget === entry.path) setDropTarget(null);
                        if (springKeyRef.current === entry.path) clearSpring();
                      }}
                    />
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(136px,1fr))] gap-2 p-3">
                {entries.map((entry) => (
                  <GridTile
                    key={entry.path}
                    entry={entry}
                    account={activeAccount}
                    selected={selectedPath === entry.path}
                    dropTarget={dropTarget === entry.path}
                    springActive={springFolder === entry.path}
                    onSelect={() => selectEntry(entry)}
                    onOpen={() => openEntry(entry)}
                    onDragStartEntry={(ev) => startEntryDrag(entry, ev)}
                    onDragEndEntry={resetAllDragState}
                    onContextMenu={(ev) => {
                      ev.preventDefault();
                      setSelectedPath(entry.path);
                      const x = Math.min(ev.clientX, window.innerWidth - 260);
                      const y = Math.min(ev.clientY, window.innerHeight - 300);
                      setContextMenu({ x: Math.max(8, x), y: Math.max(8, y), entry });
                    }}
                    onColorClick={(ev) => {
                      ev.stopPropagation();
                      openColorPopAt(entry, ev.clientX, ev.clientY);
                    }}
                    onDragEnterFolder={() => {
                      if (entry.kind === 'dir') setDropTarget(entry.path);
                    }}
                    onDragOverFolder={(ev) => {
                      if (entry.kind === 'dir') {
                        setDropTarget(entry.path);
                        feedSpringFolder(entry.path, ev.clientX, ev.clientY);
                      }
                    }}
                    onDragLeaveFolder={() => {
                      if (dropTarget === entry.path) setDropTarget(null);
                      if (springKeyRef.current === entry.path) clearSpring();
                    }}
                  />
                ))}
              </div>
            )}
          </div>

          {/* Status line */}
          <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-white/[0.09] bg-[#0a0a0a] px-3 py-1.5 font-mono text-[11px] text-[#8c8c8c]">
            <span className="tnum">{data ? data.filtered_count : entries.length} shown</span>
            <span className="tnum">{data ? data.total_count : entries.length} total</span>
            {selectedEntry && <span className="truncate text-[#b3b3b3]">{selectedEntry.path}</span>}
            <span className="flex-1" />
            {draggingInternal ? (
              <span className="text-[#60a5fa]">
                {dragCopyMode ? 'Copy' : 'Move'} {draggingInternal.paths.length} item{draggingInternal.paths.length > 1 ? 's' : ''} · Hold Ctrl to copy · Hover tab 500ms / folder 700ms
              </span>
            ) : (
              <span className="hidden sm:inline">Space preview · Enter open · F2 rename · Del delete</span>
            )}
          </div>

          {/* Drop overlay */}
          {dragOverPane && !dropTarget && (
            <div className="pointer-events-none absolute inset-2 z-20 flex items-center justify-center border-2 border-dashed border-[#2563eb] bg-[#2563eb]/10">
              <div className="flex items-center gap-2 bg-[#000000]/85 px-4 py-2 text-sm font-semibold text-white">
                {draggingInternal ? (
                  <>
                    <Move className="size-5 text-[#60a5fa]" />
                    {dragCopyMode ? 'Copy' : 'Move'} to <span className="mono text-[#93c5fd]">{activeAccount}:{currentPath}</span>
                  </>
                ) : (
                  <>
                    <Upload className="size-5 text-[#60a5fa]" />
                    Drop files to upload to <span className="mono text-[#93c5fd]">{currentPath}</span>
                  </>
                )}
              </div>
            </div>
          )}
          {dragOverPane && dropTarget && (
            <div className="pointer-events-none absolute left-1/2 top-3 z-20 flex -translate-x-1/2 items-center gap-2 border border-dashed border-[#2563eb] bg-[#000000]/90 px-3 py-1.5 text-xs font-semibold text-white">
              {draggingInternal ? (
                <>
                  <Move className="size-4 text-[#60a5fa]" />
                  {dragCopyMode ? 'Copy' : 'Move'} to <span className="mono text-[#93c5fd]">{dropTarget}</span>
                </>
              ) : (
                <>
                  <Upload className="size-4 text-[#60a5fa]" />
                  Release to upload to <span className="mono text-[#93c5fd]">{dropTarget}</span>
                </>
              )}
              {springFolder === dropTarget && (
                <span className="text-[#8c8c8c]">· opening…</span>
              )}
            </div>
          )}
        </div>

        {/* Preview panel */}
        {previewOpen && selectedEntry && (
          <>
            <div className="fixed inset-0 z-30 bg-black/60 lg:hidden" onClick={() => setPreviewOpen(false)} aria-hidden />
            <PreviewPanel
              entry={selectedEntry}
              account={activeAccount}
              previewData={previewData}
              previewLoading={previewLoading}
              previewError={previewError}
              imageDims={imageDims}
              onImageLoad={(w, h) => setImageDims({ w, h })}
              hasPrev={imageEntries.length > 1}
              hasNext={imageEntries.length > 1}
              onPrev={() => stepImage(-1)}
              onNext={() => stepImage(1)}
              onClose={() => setPreviewOpen(false)}
              onOpen={() => openEntry(selectedEntry)}
              onDownload={() => downloadEntry(selectedEntry)}
              onUploadHere={() => {
                if (selectedEntry.kind === 'dir') {
                  setUploadTargetDir(selectedEntry.path);
                  // Navigate the hidden input's target without changing the
                  // listing: queueUploads uses uploadTargetDir on change.
                  fileInputRef.current?.click();
                }
              }}
              onColor={(color) => void applyColor(selectedEntry, color)}
              colorBusy={busyColorPath === selectedEntry.path}
              onRename={() => openRename(selectedEntry)}
              onDelete={() => void deleteEntry(selectedEntry)}
            />
          </>
        )}
      </div>

      {/* ---------- Context menu ---------- */}
      {contextMenu && (
        <div
          role="menu"
          aria-label={`Actions for ${contextMenu.entry.name}`}
          className="fixed z-50 w-[248px] border border-white/[0.14] bg-[#111111] py-1 shadow-[0_16px_40px_rgba(0,0,0,0.6)]"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <MenuItem icon={contextMenu.entry.kind === 'dir' ? FolderOpen : Eye} label="Open" onClick={() => { setContextMenu(null); openEntry(contextMenu.entry); }} />
          {contextMenu.entry.kind === 'dir' && (
            <MenuItem
              icon={Plus}
              label="Open in new tab"
              onClick={() => {
                const p = contextMenu.entry.path;
                setContextMenu(null);
                openFolderTab(activeAccount, p, true);
              }}
            />
          )}
          <MenuItem icon={Eye} label="Preview" onClick={() => { setContextMenu(null); selectEntry(contextMenu.entry, true); }} />
          {contextMenu.entry.kind !== 'dir' && (
            <MenuItem icon={Download} label="Download" onClick={() => downloadEntry(contextMenu.entry)} />
          )}
          {contextMenu.entry.kind === 'dir' && (
            <div className="border-y border-white/[0.09] px-3 py-2">
              <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#8c8c8c]">Folder color</p>
              <ColorSwatches current={contextMenu.entry.color} busy={busyColorPath === contextMenu.entry.path} onPick={(c) => void applyColor(contextMenu.entry, c)} />
            </div>
          )}
          <MenuItem icon={Pencil} label="Rename" onClick={() => openRename(contextMenu.entry)} />
          <MenuItem icon={Move} label="Move to…" onClick={() => openMove(contextMenu.entry, 'move')} />
          <MenuItem icon={Copy} label="Copy" onClick={() => openMove(contextMenu.entry, 'copy')} />
          <MenuItem icon={Copy} label="Copy path" onClick={() => copyEntryPath(contextMenu.entry)} />
          <MenuItem icon={Trash2} label="Delete" danger onClick={() => void deleteEntry(contextMenu.entry)} />
        </div>
      )}

      {/* ---------- Folder tab context menu ---------- */}
      {tabContextMenu && (
        <div
          role="menu"
          aria-label="Tab actions"
          className="fixed z-50 w-[210px] border border-white/[0.14] bg-[#111111] py-1 shadow-[0_16px_40px_rgba(0,0,0,0.6)]"
          style={{ left: tabContextMenu.x, top: tabContextMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <MenuItem
            icon={Plus}
            label="New tab"
            onClick={() => {
              const p = tabContextMenu.path;
              setTabContextMenu(null);
              openFolderTab(activeAccount, p, true);
            }}
          />
          <MenuItem
            icon={Copy}
            label="Duplicate tab"
            onClick={() => {
              const id = tabContextMenu.tabId;
              setTabContextMenu(null);
              duplicateFolderTab(activeAccount, id);
            }}
          />
          {activeWorkspace && activeWorkspace.tabs.length > 1 && (
            <>
              <MenuItem
                icon={X}
                label="Close other tabs"
                onClick={() => {
                  const id = tabContextMenu.tabId;
                  setTabContextMenu(null);
                  closeOtherFolderTabs(activeAccount, id);
                }}
              />
              <MenuItem
                icon={Trash2}
                label="Close tab"
                danger
                onClick={() => {
                  const id = tabContextMenu.tabId;
                  setTabContextMenu(null);
                  closeFolderTab(activeAccount, id);
                }}
              />
            </>
          )}
        </div>
      )}

      {/* ---------- Color popover ---------- */}
      {colorPop && (
        <div
          role="dialog"
          aria-label={`Folder color for ${colorPop.entry.name}`}
          className="fixed z-50 w-[260px] border border-white/[0.14] bg-[#111111] px-3 py-2.5 shadow-[0_16px_40px_rgba(0,0,0,0.6)]"
          style={{ left: colorPop.x, top: colorPop.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-[#8c8c8c]">Folder color</span>
            <span className="mono max-w-[150px] truncate text-[11px] text-[#b3b3b3]">{colorPop.entry.name}</span>
          </div>
          <ColorSwatches current={colorPop.entry.color} busy={busyColorPath === colorPop.entry.path} onPick={(c) => void applyColor(colorPop.entry, c)} />
        </div>
      )}

      {/* ---------- Upload tray ---------- */}
      {uploads.length > 0 && (
        <div
          aria-label="Uploads"
          className="fixed bottom-4 right-4 z-40 w-[min(92vw,360px)] border border-white/[0.14] bg-[#111111] shadow-[0_16px_40px_rgba(0,0,0,0.6)]"
        >
          <div className="flex items-center justify-between border-b border-white/[0.09] px-3 py-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-white">
              <Upload className="size-3.5 text-[#60a5fa]" />
              Uploads
              <span className="tnum text-[#8c8c8c]">({uploads.filter((u) => u.status === 'uploading').length} active)</span>
            </span>
            <span className="flex items-center gap-1">
              <Button size="xs" variant="ghost" onClick={clearFinishedUploads}>Clear finished</Button>
              <IconButton label="Dismiss uploads" icon={X} onClick={() => setUploads((prev) => prev.filter((u) => u.status === 'uploading'))} />
            </span>
          </div>
          <div className="max-h-[280px] space-y-2 overflow-y-auto px-3 py-2">
            {uploads.map((u) => {
              const pct = u.size > 0 ? Math.min(100, Math.round((u.loaded / u.size) * 100)) : u.status === 'done' ? 100 : 0;
              return (
                <div key={u.id} className="border border-white/[0.09] bg-[#0a0a0a] px-2.5 py-2">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-xs font-medium text-white" title={u.name}>{u.name}</span>
                    {u.status === 'uploading' && <Badge tone="brand">Uploading</Badge>}
                    {u.status === 'done' && <Badge tone="emerald">Done</Badge>}
                    {u.status === 'error' && <Badge tone="rose">Error</Badge>}
                    {u.status !== 'uploading' && (
                      <button type="button" aria-label={`Dismiss ${u.name}`} onClick={() => dismissUpload(u.id)} className="p-0.5 text-[#8c8c8c] hover:text-white">
                        <X className="size-3.5" />
                      </button>
                    )}
                  </div>
                  <p className="mono mt-0.5 truncate text-[11px] text-[#8c8c8c]">→ {u.dir}</p>
                  <div className="mt-1.5 h-1.5 w-full bg-white/[0.08]">
                    <div
                      className={classNames('h-full transition-[width] duration-150', u.status === 'error' ? 'bg-[#e5484d]' : 'bg-[#2563eb]')}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <div className="tnum mt-1 flex items-center justify-between text-[11px] text-[#8c8c8c]">
                    <span>{formatBytes(u.loaded)} / {formatBytes(u.size)}</span>
                    <span>{pct}%</span>
                  </div>
                  {u.status === 'error' && u.error && <p className="mt-1 break-words text-[11px] text-[#f5b0b2]">{u.error}</p>}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ---------- Modals ---------- */}
      <Modal
        open={newFolderOpen}
        onClose={() => setNewFolderOpen(false)}
        title="New folder"
        icon={FolderPlus}
        footer={
          <>
            <Button variant="ghost" onClick={() => setNewFolderOpen(false)}>Cancel</Button>
            <Button variant="primary" icon={FolderPlus} loading={creatingFolder} disabled={!newFolderName.trim()} onClick={() => void submitMkdir()}>
              Create folder
            </Button>
          </>
        }
      >
        <form
          onSubmit={(e) => { e.preventDefault(); void submitMkdir(); }}
          className="space-y-2"
        >
          <p className="font-mono text-[11px] text-[#8c8c8c]">in {currentPath}</p>
          <label className="label" htmlFor="new-folder-name">Folder name</label>
          <input
            id="new-folder-name"
            className="input"
            aria-label="New folder name"
            value={newFolderName}
            autoFocus
            onChange={(e) => setNewFolderName(e.target.value)}
            placeholder="folder-name"
          />
        </form>
      </Modal>

      <Modal
        open={renameTarget !== null}
        onClose={() => setRenameTarget(null)}
        title="Rename"
        icon={Pencil}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRenameTarget(null)}>Cancel</Button>
            <Button variant="primary" loading={renaming} disabled={!renameValue.trim()} onClick={() => void submitRename()}>
              Rename
            </Button>
          </>
        }
      >
        <form onSubmit={(e) => { e.preventDefault(); void submitRename(); }} className="space-y-2">
          <p className="break-all font-mono text-[11px] text-[#8c8c8c]">{renameTarget?.path}</p>
          <label className="label" htmlFor="rename-name">New name</label>
          <input
            id="rename-name"
            className="input"
            aria-label="New name"
            value={renameValue}
            autoFocus
            onChange={(e) => setRenameValue(e.target.value)}
          />
        </form>
      </Modal>

      <Modal
        open={moveTarget !== null}
        onClose={() => setMoveTarget(null)}
        title={opMode === 'move' ? 'Move to…' : 'Copy to…'}
        icon={Move}
        footer={
          <>
            <Button variant="ghost" onClick={() => setMoveTarget(null)}>Cancel</Button>
            <Button variant="primary" loading={moving} disabled={!moveDest.trim()} onClick={() => void submitMoveCopy()}>
              {opMode === 'move' ? 'Move' : 'Copy'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <p className="break-all font-mono text-[11px] text-[#8c8c8c]">{moveTarget?.path}</p>
          <div>
            <label className="label" htmlFor="move-destination">Destination folder</label>
            <input
              id="move-destination"
              className="input font-mono"
              aria-label="Destination folder"
              value={moveDest}
              autoFocus
              onChange={(e) => setMoveDest(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submitMoveCopy();
              }}
              placeholder="/home/user"
            />
          </div>
          <div className="flex flex-wrap gap-1.5">
            <Button size="xs" variant="secondary" onClick={() => setMoveDest(currentPath)}>Current folder</Button>
            <Button size="xs" variant="secondary" onClick={() => setMoveDest(parentPath(currentPath))}>Parent</Button>
            {data?.home && (
              <Button size="xs" variant="secondary" onClick={() => setMoveDest(data.home)}>Account home</Button>
            )}
            {accountInfo && accountInfo.home !== data?.home && (
              <Button size="xs" variant="secondary" onClick={() => setMoveDest(accountInfo.home)}>{accountInfo.username} home</Button>
            )}
          </div>
        </div>
      </Modal>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Menu item                                                           */
/* ------------------------------------------------------------------ */

function MenuItem({
  icon: Icon,
  label,
  danger = false,
  onClick,
}: {
  icon: typeof Folder;
  label: string;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={classNames(
        'flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-xs transition-colors',
        danger ? 'text-[#f5b0b2] hover:bg-[#e5484d]/15' : 'text-[#e5e5e5] hover:bg-[#1a1a1a]',
      )}
    >
      <Icon className={classNames('size-3.5', danger ? 'text-[#e5484d]' : 'text-[#8c8c8c]')} />
      {label}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Color swatches                                                      */
/* ------------------------------------------------------------------ */

function ColorSwatches({
  current,
  busy = false,
  onPick,
}: {
  current: FileColor | null;
  busy?: boolean;
  onPick: (color: FileColor | null) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" aria-label="Folder colors">
      {COLOR_ORDER.map((color) => {
        const active = current === color;
        return (
          <button
            key={color}
            type="button"
            disabled={busy}
            aria-label={`Set folder color ${color}`}
            aria-pressed={active}
            title={color}
            onClick={() => onPick(color)}
            className={classNames(
              'flex size-6 items-center justify-center border transition-transform hover:scale-105 disabled:opacity-50',
              active ? 'border-white' : 'border-white/[0.18]',
            )}
            style={{ backgroundColor: COLOR_HEX[color] }}
          >
            {active && <Check className="size-3.5 text-white" />}
          </button>
        );
      })}
      <button
        type="button"
        disabled={busy || current === null}
        aria-label="Clear folder color"
        onClick={() => onPick(null)}
        className="ml-1 inline-flex h-6 items-center gap-1 border border-white/[0.15] bg-[#000000] px-2 text-[11px] text-[#b3b3b3] transition-colors hover:text-white disabled:opacity-40"
      >
        <X className="size-3" />
        Clear
      </button>
    </div>
  );
}

function ColorDot({
  color,
  busy = false,
  label,
  onClick,
}: {
  color: FileColor | null;
  busy?: boolean;
  label: string;
  onClick: (e: ReactMouseEvent) => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title="Folder color"
      disabled={busy}
      onClick={onClick}
      className="inline-flex size-5 shrink-0 items-center justify-center border border-white/[0.12] bg-[#000000] transition-colors hover:border-white/[0.35] disabled:opacity-50"
    >
      <span className="inline-block size-2.5" style={{ backgroundColor: colorHex(color) }} />
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* List row                                                            */
/* ------------------------------------------------------------------ */

interface EntryHandlers {
  onSelect: () => void;
  onOpen: () => void;
  onContextMenu: (e: ReactMouseEvent) => void;
  onColorClick: (e: ReactMouseEvent) => void;
  onDragStartEntry: (e: DragEvent) => void;
  onDragEndEntry: () => void;
  onDragEnterFolder: () => void;
  onDragOverFolder: (e: DragEvent) => void;
  onDragLeaveFolder: () => void;
}

function EntryIcon({ entry, className }: { entry: FileEntry; className?: string }) {
  if (entry.kind === 'dir') {
    return (
      <Folder
        className={className}
        style={{ color: colorHex(entry.color) }}
        fill={entry.color ? `${COLOR_HEX[entry.color]}33` : 'transparent'}
      />
    );
  }
  if (entry.is_image) return <FileImage className={className} />;
  if (entry.is_text) return <FileText className={className} />;
  return <File className={className} />;
}

function ListRow({
  entry,
  account,
  selected,
  dropTarget,
  springActive,
  colorBusy,
  onSelect,
  onOpen,
  onContextMenu,
  onColorClick,
  onDownload,
  onRename,
  onDelete,
  onDragStartEntry,
  onDragEndEntry,
  onDragEnterFolder,
  onDragOverFolder,
  onDragLeaveFolder,
}: EntryHandlers & {
  entry: FileEntry;
  account: string;
  selected: boolean;
  dropTarget: boolean;
  springActive: boolean;
  colorBusy: boolean;
  onDownload: () => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  return (
    <tr
      draggable
      aria-selected={selected}
      onClick={onSelect}
      onDoubleClick={onOpen}
      onContextMenu={onContextMenu}
      onDragStart={onDragStartEntry}
      onDragEnd={onDragEndEntry}
      onDragEnter={(e) => {
        if (entry.kind === 'dir') {
          e.preventDefault();
          onDragEnterFolder();
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          onDragLeaveFolder();
        }
      }}
      onDragOver={(e) => {
        if (entry.kind === 'dir') {
          e.preventDefault();
          onDragOverFolder(e);
        }
      }}
      className={classNames(
        'group relative h-9 cursor-pointer border-b border-white/[0.06] transition-colors',
        selected ? 'bg-[#1a1a1a]' : 'hover:bg-[#161616]',
        dropTarget && 'bg-[#2563eb]/15 outline outline-1 outline-[#2563eb]',
        springActive && 'shadow-[inset_0_-2px_0_#2563eb]',
      )}
    >
      <td className="px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="w-4 shrink-0 border-l-2 pl-0" style={{ borderColor: selected ? '#2563eb' : 'transparent' }} />
          {entry.is_image && entry.kind === 'file' ? (
            <img
              src={rawUrl(account, entry.path, false)}
              alt=""
              loading="lazy"
              className="size-6 shrink-0 border border-white/[0.12] bg-[#000000] object-cover"
            />
          ) : (
            <EntryIcon entry={entry} className="size-4 shrink-0 text-[#b3b3b3]" />
          )}
          <span className={classNames('truncate', entry.kind === 'dir' ? 'font-semibold text-white' : 'text-[#e5e5e5]')}>
            {entry.name}
          </span>
          {entry.is_symlink && entry.symlink_target && (
            <span className="mono hidden shrink-0 truncate text-[11px] text-[#8c8c8c] xl:inline">→ {entry.symlink_target}</span>
          )}
          {entry.is_hidden && <span className="shrink-0 text-[10px] text-[#8c8c8c]">hidden</span>}
        </div>
      </td>
      <td className="tnum px-3 py-1.5 text-right text-[#b3b3b3]">{entry.kind === 'dir' ? '—' : formatBytes(entry.size)}</td>
      <td className="tnum hidden whitespace-nowrap px-3 py-1.5 text-[#8c8c8c] md:table-cell">{formatModified(entry.modified_ms)}</td>
      <td className="mono hidden px-3 py-1.5 text-[#8c8c8c] lg:table-cell">{entry.perms}</td>
      <td className="hidden px-3 py-1.5 text-[#8c8c8c] xl:table-cell">{entry.owner}</td>
      <td className="px-3 py-1.5">
        <div className="flex items-center justify-end gap-1">
          {entry.kind === 'dir' && (
            <ColorDot color={entry.color} busy={colorBusy} label={`Set color for ${entry.name}`} onClick={onColorClick} />
          )}
          {entry.kind !== 'dir' && (
            <span className="opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
              <IconButton label={`Download ${entry.name}`} icon={Download} onClick={(e) => { e.stopPropagation(); onDownload(); }} />
            </span>
          )}
          <span className="opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
            <IconButton label={`Rename ${entry.name}`} icon={Pencil} onClick={(e) => { e.stopPropagation(); onRename(); }} />
          </span>
          <span className="opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
            <IconButton label={`Delete ${entry.name}`} icon={Trash2} tone="danger" onClick={(e) => { e.stopPropagation(); onDelete(); }} />
          </span>
        </div>
      </td>
    </tr>
  );
}

/* ------------------------------------------------------------------ */
/* Grid tile                                                           */
/* ------------------------------------------------------------------ */

function GridTile({
  entry,
  account,
  selected,
  dropTarget,
  springActive,
  onSelect,
  onOpen,
  onContextMenu,
  onColorClick,
  onDragStartEntry,
  onDragEndEntry,
  onDragEnterFolder,
  onDragOverFolder,
  onDragLeaveFolder,
}: EntryHandlers & {
  entry: FileEntry;
  account: string;
  selected: boolean;
  dropTarget: boolean;
  springActive: boolean;
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      draggable
      aria-selected={selected}
      aria-label={entry.name}
      onClick={onSelect}
      onDoubleClick={onOpen}
      onContextMenu={onContextMenu}
      onDragStart={onDragStartEntry}
      onDragEnd={onDragEndEntry}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onOpen();
      }}
      onDragEnter={(e) => {
        if (entry.kind === 'dir') {
          e.preventDefault();
          onDragEnterFolder();
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          onDragLeaveFolder();
        }
      }}
      onDragOver={(e) => {
        if (entry.kind === 'dir') {
          e.preventDefault();
          onDragOverFolder(e);
        }
      }}
      className={classNames(
        'group relative cursor-pointer border bg-[#0a0a0a] transition-colors',
        selected ? 'border-[#2563eb] bg-[#161616]' : 'border-white/[0.1] hover:border-white/[0.25] hover:bg-[#161616]',
        dropTarget && 'border-dashed border-[#2563eb] bg-[#2563eb]/15',
      )}
    >
      {springActive && (
        <span
          className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-[2px] origin-left bg-[#2563eb]"
          style={{ animation: `rf-dwell ${SPRING_DELAY_MS}ms linear forwards` }}
        />
      )}
      {entry.color && entry.kind === 'dir' && (
        <span className="absolute inset-x-0 top-0 block h-0.5" style={{ backgroundColor: COLOR_HEX[entry.color] }} />
      )}
      {entry.kind === 'dir' && (
        <span className="absolute right-1.5 top-1.5 z-10">
          <ColorDot color={entry.color} label={`Set color for ${entry.name}`} onClick={onColorClick} />
        </span>
      )}
      <div className="flex h-24 items-center justify-center overflow-hidden bg-[#000000]">
        {entry.is_image && entry.kind === 'file' ? (
          <img src={rawUrl(account, entry.path, false)} alt={entry.name} loading="lazy" className="h-full w-full object-cover" />
        ) : entry.kind === 'dir' ? (
          <Folder
            className="size-10"
            style={{ color: colorHex(entry.color) }}
            fill={entry.color ? `${COLOR_HEX[entry.color]}33` : 'transparent'}
          />
        ) : (
          <EntryIcon entry={entry} className="size-9 text-[#8c8c8c]" />
        )}
      </div>
      <div className="px-2 py-1.5">
        <p className="truncate text-center text-xs font-medium text-white" title={entry.name}>{entry.name}</p>
        <p className="tnum mt-0.5 text-center text-[11px] text-[#8c8c8c]">
          {entry.kind === 'dir' ? entry.perms : formatBytes(entry.size)}
        </p>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Preview panel                                                       */
/* ------------------------------------------------------------------ */

function MetaRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-white/[0.07] py-1.5 text-xs">
      <span className="shrink-0 text-[#8c8c8c]">{label}</span>
      <span className="mono min-w-0 break-all text-right text-[#e5e5e5]">{value}</span>
    </div>
  );
}

function PreviewPanel({
  entry,
  account,
  previewData,
  previewLoading,
  previewError,
  imageDims,
  onImageLoad,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  onClose,
  onOpen,
  onDownload,
  onUploadHere,
  onColor,
  colorBusy,
  onRename,
  onDelete,
}: {
  entry: FileEntry;
  account: string;
  previewData: FilePreviewResponse | null;
  previewLoading: boolean;
  previewError: string | null;
  imageDims: { w: number; h: number } | null;
  onImageLoad: (w: number, h: number) => void;
  hasPrev: boolean;
  hasNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
  onOpen: () => void;
  onDownload: () => void;
  onUploadHere: () => void;
  onColor: (color: FileColor | null) => void;
  colorBusy: boolean;
  onRename: () => void;
  onDelete: () => void;
}) {
  const toast = useToast();
  const isImage = entry.is_image && entry.kind === 'file';
  const isText = previewData?.kind === 'text' || (!isImage && entry.is_text && entry.kind === 'file');
  const rawSrc = previewData?.raw_url || rawUrl(account, entry.path, false);
  const downloadSrc = previewData?.download_url || rawUrl(account, entry.path, true);

  return (
    <aside
      aria-label={`Preview ${entry.name}`}
      className="fixed inset-y-0 right-0 z-40 flex w-full max-w-[400px] flex-col border-l border-white/[0.12] bg-[#111111] shadow-[0_0_64px_rgba(0,0,0,0.55)] lg:static lg:z-auto lg:w-[360px] lg:max-w-none lg:shrink-0 lg:shadow-none"
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-white/[0.09] px-3 py-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-semibold text-white">{entry.name}</p>
          <p className="mono truncate text-[11px] text-[#8c8c8c]">{entry.path}</p>
        </div>
        {isImage && hasPrev && (
          <IconButton label="Previous image" icon={ArrowLeft} onClick={onPrev} />
        )}
        {isImage && hasNext && (
          <IconButton label="Next image" icon={ArrowRight} onClick={onNext} />
        )}
        <IconButton label="Close preview" icon={X} onClick={onClose} />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {entry.kind === 'dir' ? (
          <div className="space-y-4 px-4 py-4">
            <div className="flex flex-col items-center border border-white/[0.09] bg-[#000000] px-4 py-6">
              <Folder
                className="size-16"
                style={{ color: colorHex(entry.color) }}
                fill={entry.color ? `${COLOR_HEX[entry.color]}33` : 'transparent'}
              />
              <p className="mt-2 break-all text-center font-mono text-xs text-[#b3b3b3]">{entry.path}</p>
            </div>
            <div>
              <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-[#8c8c8c]">Folder color</p>
              <ColorSwatches current={entry.color} busy={colorBusy} onPick={onColor} />
            </div>
            <div>
              <MetaRow label="Owner" value={`${entry.owner}:${entry.group}`} />
              <MetaRow label="Permissions" value={entry.perms} />
              <MetaRow label="Modified" value={formatModified(entry.modified_ms)} />
              <MetaRow label="Type" value="Folder" />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="primary" icon={FolderOpen} onClick={onOpen}>Open</Button>
              <Button size="sm" variant="secondary" icon={Upload} onClick={onUploadHere}>Upload here</Button>
            </div>
            <PreviewActions onRename={onRename} onDelete={onDelete} />
          </div>
        ) : isImage ? (
          <div className="space-y-3 px-4 py-4">
            <div
              className="relative flex items-center justify-center border border-white/[0.1] bg-[#000000]"
              style={{
                backgroundImage:
                  'repeating-conic-gradient(#111111 0% 25%, #000000 0% 50%)',
                backgroundSize: '16px 16px',
              }}
            >
              {hasPrev && (
                <button
                  type="button"
                  aria-label="Previous image"
                  onClick={onPrev}
                  className="absolute left-2 top-1/2 z-10 -translate-y-1/2 border border-white/[0.15] bg-[#000000]/80 p-1.5 text-white hover:bg-[#2563eb]"
                >
                  <ArrowLeft className="size-4" />
                </button>
              )}
              <img
                src={rawSrc}
                alt={entry.name}
                className="max-h-[420px] w-full object-contain"
                onLoad={(e) => onImageLoad(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)}
              />
              {hasNext && (
                <button
                  type="button"
                  aria-label="Next image"
                  onClick={onNext}
                  className="absolute right-2 top-1/2 z-10 -translate-y-1/2 border border-white/[0.15] bg-[#000000]/80 p-1.5 text-white hover:bg-[#2563eb]"
                >
                  <ArrowRight className="size-4" />
                </button>
              )}
            </div>
            <div>
              <MetaRow label="Dimensions" value={imageDims ? `${imageDims.w} × ${imageDims.h}` : '—'} />
              <MetaRow label="Size" value={formatBytes(entry.size)} />
              <MetaRow label="MIME" value={entry.mime || previewData?.mime || '—'} />
              <MetaRow label="Modified" value={formatModified(entry.modified_ms)} />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="primary" icon={Download} onClick={onDownload}>Download</Button>
              <a
                href={rawSrc}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-8 items-center border border-white/[0.14] bg-transparent px-3 text-xs font-semibold text-white hover:bg-white/[0.06]"
              >
                Open raw
              </a>
            </div>
            <PreviewActions onRename={onRename} onDelete={onDelete} />
          </div>
        ) : isText ? (
          <div className="space-y-3 px-4 py-4">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge tone="cyan">{previewData?.encoding || 'text'}</Badge>
              {previewData?.mime && <Badge tone="zinc">{previewData.mime}</Badge>}
              <span className="tnum text-[11px] text-[#8c8c8c]">{formatBytes(entry.size)}</span>
            </div>
            {previewLoading && !previewData && <Skeleton className="h-40 w-full" />}
            {previewError && <Notice tone="rose">{previewError}</Notice>}
            {previewData?.truncated && (
              <Notice tone="amber">Preview truncated. Download the file to see all contents.</Notice>
            )}
            {previewData?.content != null && (
              <pre className="code-panel max-h-[480px] overflow-auto whitespace-pre-wrap break-words p-3 text-xs leading-relaxed">
                {previewData.content}
              </pre>
            )}
            {!previewLoading && !previewError && previewData?.content == null && (
              <p className="text-xs text-[#8c8c8c]">No text preview available.</p>
            )}
            <div>
              <MetaRow label="Modified" value={formatModified(entry.modified_ms)} />
              <MetaRow label="Permissions" value={entry.perms} />
              <MetaRow label="Owner" value={`${entry.owner}:${entry.group}`} />
            </div>
            <div className="flex flex-wrap gap-2">
              {previewData?.content != null && (
                <Button
                  size="sm"
                  variant="secondary"
                  icon={Copy}
                  onClick={() =>
                    void copyText(previewData.content ?? '').then((ok) => {
                      if (ok) toast.success('Text copied');
                    })
                  }
                >
                  Copy text
                </Button>
              )}
              <Button size="sm" variant="primary" icon={Download} onClick={onDownload}>Download</Button>
              <a href={downloadSrc} className="hidden" aria-hidden tabIndex={-1} />
            </div>
            <PreviewActions onRename={onRename} onDelete={onDelete} />
          </div>
        ) : (
          <div className="space-y-3 px-4 py-4">
            <div className="flex flex-col items-center border border-white/[0.09] bg-[#000000] px-4 py-6">
              <EntryIcon entry={entry} className="size-12 text-[#8c8c8c]" />
              <p className="mt-2 break-all text-center font-mono text-xs text-[#b3b3b3]">{entry.path}</p>
            </div>
            {previewLoading && <Skeleton className="h-24 w-full" />}
            {previewError && <Notice tone="rose">{previewError}</Notice>}
            <div>
              <MetaRow label="Size" value={formatBytes(previewData?.size ?? entry.size)} />
              <MetaRow label="MIME" value={previewData?.mime || entry.mime || '—'} />
              <MetaRow label="Modified" value={formatModified(previewData?.modified_ms ?? entry.modified_ms)} />
              <MetaRow label="Permissions" value={entry.perms} />
              <MetaRow label="Owner" value={`${entry.owner}:${entry.group}`} />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="primary" icon={Download} onClick={onDownload}>Download</Button>
            </div>
            <PreviewActions onRename={onRename} onDelete={onDelete} />
          </div>
        )}
      </div>
    </aside>
  );
}

function PreviewActions({ onRename, onDelete }: { onRename: () => void; onDelete: () => void }) {
  return (
    <div className="flex flex-wrap gap-2 border-t border-white/[0.09] pt-3">
      <Button size="sm" variant="ghost" icon={Pencil} onClick={onRename}>Rename</Button>
      <Button size="sm" variant="danger" icon={Trash2} onClick={onDelete}>Delete</Button>
    </div>
  );
}
