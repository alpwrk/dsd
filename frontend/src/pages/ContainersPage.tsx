import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Boxes,
  Container,
  FileCode2,
  Layers,
  Play,
  Plus,
  RefreshCw,
  Rocket,
  RotateCw,
  Save,
  ScrollText,
  Search,
  Server,
  Square,
  Store,
  Terminal,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { api, getErrorMessage } from '../lib/api';
import { classNames, shortId } from '../lib/format';
import {
  containerStateLabel,
  containerStateTone,
  isContainerPaused,
  isContainerRunning,
  stackStatusTone,
} from '../lib/container';
import {
  DEFAULT_COMPOSE_TEMPLATE,
  emptyService,
  nextServiceId,
  parseCompose,
  parseValidationError,
  serializeCompose,
  type ComposeModel,
  type ComposeService,
} from '../lib/compose';
import type {
  ContainerAction,
  ContainerInfo,
  Engine,
  RuntimeInfo,
  StackInfo,
} from '../types';
import {
  Badge,
  Button,
  buttonClasses,
  Card,
  EmptyState,
  EngineBadge,
  Field,
  IconButton,
  Notice,
  PageHeader,
  Skeleton,
  Spinner,
  StatusDot,
  Tabs,
} from '../components/ui';
import { LogsDrawer } from '../components/LogsDrawer';
import { useConfirm } from '../components/Confirm';
import { useToast } from '../components/Toast';

type MainTab = 'containers' | 'stacks';

export function ContainersPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const tab: MainTab = searchParams.get('tab') === 'stacks' ? 'stacks' : 'containers';

  const [runtimes, setRuntimes] = useState<RuntimeInfo[] | null>(null);
  const [containers, setContainers] = useState<ContainerInfo[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [cRes, rRes] = await Promise.all([
        api<{ containers: ContainerInfo[] }>('/api/containers'),
        api<{ runtimes: RuntimeInfo[] }>('/api/runtimes'),
      ]);
      setContainers(cRes.containers ?? []);
      setRuntimes(rRes.runtimes ?? []);
      setError(null);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const setTab = (next: MainTab) => {
    const params = new URLSearchParams(searchParams);
    if (next === 'stacks') params.set('tab', 'stacks');
    else params.delete('tab');
    setSearchParams(params, { replace: true });
    if (next === 'containers') void load(true);
  };

  const refresh = () => {
    setRefreshing(true);
    void load(true);
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Containers & Stacks"
        description="One unified view across Docker, rootful Podman and every rootless Podman socket on the host."
        icon={Boxes}
        actions={
          <>
            <Link to="/appstore" className={buttonClasses('secondary', 'md')}>
              <Store className="size-4" />
              Docker Hub
            </Link>
            <Button variant="secondary" icon={RefreshCw} loading={refreshing} onClick={refresh}>
              Refresh
            </Button>
          </>
        }
      />

      <Tabs<MainTab>
        tabs={[
          { id: 'containers', label: 'Containers', icon: Boxes, count: containers?.length },
          { id: 'stacks', label: 'Compose Stacks', icon: Layers },
        ]}
        active={tab}
        onChange={setTab}
      />

      {tab === 'containers' ? (
        <ContainersTab
          runtimes={runtimes}
          containers={containers}
          loading={loading}
          error={error}
          onRefresh={refresh}
          onReload={load}
        />
      ) : (
        <StacksTab runtimes={runtimes} />
      )}
    </div>
  );
}

/* ================================================================== */
/* Containers tab                                                      */
/* ================================================================== */

function ContainersTab({
  runtimes,
  containers,
  loading,
  error,
  onRefresh,
  onReload,
}: {
  runtimes: RuntimeInfo[] | null;
  containers: ContainerInfo[] | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onReload: (silent?: boolean) => Promise<void>;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const navigate = useNavigate();

  const [engineFilter, setEngineFilter] = useState<'all' | 'docker' | 'podman'>('all');
  const [ownerFilter, setOwnerFilter] = useState('all');
  const [stateFilter, setStateFilter] = useState<'all' | 'running' | 'stopped'>('all');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [logsTarget, setLogsTarget] = useState<ContainerInfo | null>(null);

  const keyOf = (c: ContainerInfo) => `${c.runtime_id}:${c.id}`;

  const owners = useMemo(() => {
    const set = new Set<string>();
    for (const c of containers ?? []) if (c.owner) set.add(c.owner);
    for (const r of runtimes ?? []) if (r.owner) set.add(r.owner);
    return Array.from(set).sort();
  }, [containers, runtimes]);

  const counts = useMemo(() => {
    const list = containers ?? [];
    return {
      all: list.length,
      docker: list.filter((c) => c.engine === 'docker').length,
      podman: list.filter((c) => c.engine === 'podman').length,
    };
  }, [containers]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (containers ?? []).filter((c) => {
      if (engineFilter !== 'all' && c.engine !== engineFilter) return false;
      if (ownerFilter !== 'all' && c.owner !== ownerFilter) return false;
      const running = isContainerRunning(c.state);
      if (stateFilter === 'running' && !running) return false;
      if (stateFilter === 'stopped' && running) return false;
      if (q) {
        const haystack = [c.name, c.image, c.stack ?? '', c.owner, c.id, c.runtime_id, ...(c.ports ?? [])]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [containers, engineFilter, ownerFilter, stateFilter, query]);

  const clearFilters = () => {
    setEngineFilter('all');
    setOwnerFilter('all');
    setStateFilter('all');
    setQuery('');
  };
  const hasFilters = engineFilter !== 'all' || ownerFilter !== 'all' || stateFilter !== 'all' || query.trim() !== '';

  const doAction = async (c: ContainerInfo, action: ContainerAction) => {
    if (action === 'remove') {
      const ok = await confirm({
        title: `Remove container "${c.name}"?`,
        description: `This force-removes the container from ${c.engine} (${c.owner}). Images, volumes and compose files are left untouched.`,
        confirmLabel: 'Remove Container',
        danger: true,
      });
      if (!ok) return;
    }
    const key = keyOf(c);
    setBusy((prev) => ({ ...prev, [key]: true }));
    try {
      await api(
        `/api/containers/${encodeURIComponent(c.runtime_id)}/${encodeURIComponent(c.id)}/${action}`,
        { method: 'POST' },
      );
      const past: Record<ContainerAction, string> = {
        start: 'started',
        stop: 'stopped',
        restart: 'restarted',
        pause: 'paused',
        unpause: 'resumed',
        remove: 'removed',
      };
      toast.success(`${c.name} ${past[action]}`, `${c.engine} · ${c.runtime_id}`);
      if (action === 'remove' && logsTarget && keyOf(logsTarget) === key) setLogsTarget(null);
      await onReload(true);
    } catch (err) {
      toast.error(`Could not ${action} ${c.name}`, getErrorMessage(err));
      await onReload(true);
    } finally {
      setBusy((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  const openShell = (c: ContainerInfo) => {
    navigate(
      `/terminal?mode=container&runtime_id=${encodeURIComponent(c.runtime_id)}&container_id=${encodeURIComponent(c.id)}&name=${encodeURIComponent(c.name)}`,
    );
  };

  return (
    <div className="space-y-5">
      <RuntimesBar runtimes={runtimes} loading={loading} />

      {error && !containers && (
        <Notice
          tone="rose"
          action={
            <Button size="sm" variant="secondary" icon={RefreshCw} onClick={onRefresh}>
              Retry
            </Button>
          }
        >
          Could not load containers: {error}
        </Notice>
      )}

      {/* Filter bar */}
      <Card className="p-3.5">
        <div className="flex flex-col gap-3 xl:flex-row xl:items-center">
          <div className="inline-flex shrink-0 self-start rounded-lg border border-white/10 bg-black/30 p-0.5 xl:self-auto">
            {(
              [
                { id: 'all', label: 'All', count: counts.all },
                { id: 'docker', label: 'Docker', count: counts.docker },
                { id: 'podman', label: 'Podman', count: counts.podman },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setEngineFilter(opt.id)}
                className={classNames(
                  'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors',
                  engineFilter === opt.id
                    ? 'bg-white/[0.1] text-white shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200',
                )}
              >
                {opt.label}
                <span className="rounded-full bg-white/[0.07] px-1.5 text-[10px] leading-4 text-zinc-400 tnum">
                  {opt.count}
                </span>
              </button>
            ))}
          </div>

          <div className="flex flex-1 flex-wrap items-center gap-2">
            <select
              className="input h-9 w-auto min-w-[136px] text-xs"
              value={ownerFilter}
              onChange={(e) => setOwnerFilter(e.target.value)}
              aria-label="Filter by Linux owner"
            >
              <option value="all">All owners</option>
              {owners.map((o) => (
                <option key={o} value={o}>
                  Owner: {o}
                </option>
              ))}
            </select>
            <select
              className="input h-9 w-auto min-w-[126px] text-xs"
              value={stateFilter}
              onChange={(e) => setStateFilter(e.target.value as 'all' | 'running' | 'stopped')}
              aria-label="Filter by state"
            >
              <option value="all">All states</option>
              <option value="running">Running</option>
              <option value="stopped">Stopped</option>
            </select>
            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-zinc-500" />
              <input
                className="input h-9 pl-8 text-xs"
                placeholder="Search name, image, stack, port…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Search containers"
              />
            </div>
            {hasFilters && (
              <Button variant="ghost" size="sm" icon={X} onClick={clearFilters}>
                Clear
              </Button>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2 text-[11px] text-zinc-500">
            <span className="font-mono tnum">
              {filtered.length} of {containers?.length ?? 0} containers
            </span>
            <IconButton label="Reload containers" icon={RefreshCw} loading={loading && !containers} onClick={onRefresh} />
          </div>
        </div>
      </Card>

      {/* List */}
      {loading && !containers ? (
        <Card className="space-y-3 p-5">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-14 w-full" />
          ))}
        </Card>
      ) : !containers || containers.length === 0 ? (
        <EmptyState
          icon={Container}
          title="No containers found"
          description="No containers were reported by Docker or Podman. Deploy something from Docker Hub or create a Compose stack to get started."
          action={
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Link to="/appstore" className={buttonClasses('primary', 'sm')}>
                <Store className="size-4" />
                Browse Docker Hub
              </Link>
            </div>
          }
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={Search}
          title="No containers match your filters"
          description="Try a different engine, owner or search term."
          action={
            <Button variant="secondary" size="sm" icon={X} onClick={clearFilters}>
              Clear filters
            </Button>
          }
        />
      ) : (
        <>
          {/* Desktop table */}
          <Card className="hidden overflow-hidden md:block">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[980px] text-left text-sm">
                <thead>
                  <tr className="border-b border-white/[0.07] bg-white/[0.02] text-[10px] uppercase tracking-wider text-zinc-500">
                    <th className="px-4 py-2.5 font-semibold">Container</th>
                    <th className="px-3 py-2.5 font-semibold">Engine</th>
                    <th className="px-3 py-2.5 font-semibold">Owner</th>
                    <th className="px-3 py-2.5 font-semibold">State</th>
                    <th className="px-3 py-2.5 font-semibold">Ports</th>
                    <th className="px-3 py-2.5 font-semibold">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05]">
                  {filtered.map((c) => {
                    const running = isContainerRunning(c.state);
                    const busyRow = Boolean(busy[keyOf(c)]);
                    return (
                      <tr key={keyOf(c)} className="group transition-colors hover:bg-white/[0.025]">
                        <td className="max-w-[300px] px-4 py-3">
                          <div className="flex items-center gap-2">
                            <span className="truncate font-medium text-zinc-100">{c.name}</span>
                            {c.stack && (
                              <Badge tone="zinc" className="shrink-0">
                                <Layers className="size-2.5" />
                                {c.stack}
                              </Badge>
                            )}
                            {c.update_available && (
                              <Link to="/updates" className="shrink-0">
                                <Badge tone="amber" dot>
                                  Update
                                </Badge>
                              </Link>
                            )}
                          </div>
                          <p className="mt-0.5 truncate font-mono text-[11px] text-zinc-500" title={c.image}>
                            {c.image}
                          </p>
                          <p className="mt-0.5 font-mono text-[10px] text-zinc-600" title={c.id}>
                            {shortId(c.id, 12)}
                          </p>
                        </td>
                        <td className="px-3 py-3 align-top">
                          <EngineBadge engine={c.engine} />
                        </td>
                        <td className="px-3 py-3 align-top">
                          <span className="inline-flex items-center gap-1.5 font-mono text-xs text-zinc-300">
                            <User className="size-3 text-zinc-600" />
                            {c.owner || 'root'}
                          </span>
                        </td>
                        <td className="max-w-[190px] px-3 py-3 align-top">
                          <Badge tone={containerStateTone(c.state)} dot pulse={running}>
                            <span className="capitalize">{containerStateLabel(c.state)}</span>
                          </Badge>
                          <p className="mt-1 truncate text-[11px] text-zinc-500" title={c.status}>
                            {c.status || '—'}
                          </p>
                        </td>
                        <td className="max-w-[220px] px-3 py-3 align-top">
                          <PortChips ports={c.ports ?? []} />
                        </td>
                        <td className="px-3 py-3 align-top">
                          <div className="flex items-center justify-end gap-1">
                            {busyRow ? (
                              <span className="flex size-8 items-center justify-center">
                                <Spinner className="size-4" />
                              </span>
                            ) : (
                              <ContainerActionButtons
                                c={c}
                                onAction={(cc, a) => void doAction(cc, a)}
                                onLogs={setLogsTarget}
                                onShell={openShell}
                              />
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>

          {/* Mobile cards */}
          <div className="space-y-3 md:hidden">
            {filtered.map((c) => {
              const running = isContainerRunning(c.state);
              const busyRow = Boolean(busy[keyOf(c)]);
              return (
                <Card key={keyOf(c)} className="p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-semibold text-zinc-100">{c.name}</span>
                        {c.stack && <Badge tone="zinc">{c.stack}</Badge>}
                        {c.update_available && (
                          <Link to="/updates">
                            <Badge tone="amber" dot>
                              Update
                            </Badge>
                          </Link>
                        )}
                      </div>
                      <p className="mt-1 break-all font-mono text-[11px] text-zinc-500">{c.image}</p>
                    </div>
                    <Badge tone={containerStateTone(c.state)} dot pulse={running}>
                      <span className="capitalize">{containerStateLabel(c.state)}</span>
                    </Badge>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
                    <EngineBadge engine={c.engine} />
                    <span className="inline-flex items-center gap-1 font-mono">
                      <User className="size-3 text-zinc-600" />
                      {c.owner || 'root'}
                    </span>
                    <span className="text-zinc-600">·</span>
                    <span className="truncate text-zinc-500">{c.status || '—'}</span>
                  </div>

                  {(c.ports ?? []).length > 0 && (
                    <div className="mt-2.5">
                      <PortChips ports={c.ports} />
                    </div>
                  )}

                  <div className="mt-3 flex items-center justify-end gap-1 border-t border-white/[0.06] pt-2.5">
                    {busyRow ? (
                      <Spinner className="size-4" />
                    ) : (
                      <ContainerActionButtons
                        c={c}
                        onAction={(cc, a) => void doAction(cc, a)}
                        onLogs={setLogsTarget}
                        onShell={openShell}
                      />
                    )}
                  </div>
                </Card>
              );
            })}
          </div>
        </>
      )}

      {logsTarget && (
        <LogsDrawer
          key={keyOf(logsTarget)}
          container={logsTarget}
          onClose={() => setLogsTarget(null)}
        />
      )}
    </div>
  );
}

function PortChips({ ports }: { ports: string[] }) {
  if (!ports || ports.length === 0) return <span className="text-xs text-zinc-600">—</span>;
  const shown = ports.slice(0, 2);
  const rest = ports.length - shown.length;
  return (
    <div className="flex flex-wrap gap-1" title={ports.join('\n')}>
      {shown.map((p) => (
        <span
          key={p}
          className="max-w-full truncate rounded border border-white/10 bg-black/30 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400"
        >
          {p}
        </span>
      ))}
      {rest > 0 && (
        <span className="rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
          +{rest}
        </span>
      )}
    </div>
  );
}

function ContainerActionButtons({
  c,
  onAction,
  onLogs,
  onShell,
}: {
  c: ContainerInfo;
  onAction: (c: ContainerInfo, action: ContainerAction) => void;
  onLogs: (c: ContainerInfo) => void;
  onShell: (c: ContainerInfo) => void;
}) {
  const running = isContainerRunning(c.state);
  const paused = isContainerPaused(c.state);
  return (
    <div className="flex items-center justify-end gap-0.5">
      {running && (
        <>
          <IconButton label="Restart" icon={RotateCw} onClick={() => onAction(c, 'restart')} />
          <IconButton label="Stop" icon={Square} tone="danger" onClick={() => onAction(c, 'stop')} />
        </>
      )}
      {paused && (
        <>
          <IconButton label="Unpause" icon={Play} tone="success" onClick={() => onAction(c, 'unpause')} />
          <IconButton label="Stop" icon={Square} tone="danger" onClick={() => onAction(c, 'stop')} />
        </>
      )}
      {!running && !paused && (
        <IconButton label="Start" icon={Play} tone="success" onClick={() => onAction(c, 'start')} />
      )}
      <IconButton label="View live logs" icon={ScrollText} onClick={() => onLogs(c)} />
      <IconButton label="Open shell in Terminal" icon={Terminal} onClick={() => onShell(c)} />
      <IconButton label="Remove container" icon={Trash2} tone="danger" onClick={() => onAction(c, 'remove')} />
    </div>
  );
}

function RuntimesBar({ runtimes, loading }: { runtimes: RuntimeInfo[] | null; loading: boolean }) {
  const availableCount = (runtimes ?? []).filter((r) => r.available).length;
  return (
    <section aria-label="Detected runtimes">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
          Detected container runtimes
        </h2>
        {runtimes && (
          <span className="font-mono text-[11px] text-zinc-600">
            {availableCount} of {runtimes.length} socket{runtimes.length === 1 ? '' : 's'} available
          </span>
        )}
      </div>
      {loading && !runtimes ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-[92px] rounded-xl" />
          ))}
        </div>
      ) : !runtimes || runtimes.length === 0 ? (
        <Notice tone="amber">
          No container runtimes detected. Install Docker or Podman (rootful or rootless) on the host, then refresh.
        </Notice>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {runtimes.map((r) => {
            const isPodman = r.engine === 'podman';
            const label = isPodman
              ? r.scope === 'rootless'
                ? `Rootless Podman · ${r.owner}`
                : 'Rootful Podman'
              : r.scope === 'rootless'
                ? `Rootless Docker · ${r.owner}`
                : 'Docker Engine';
            return (
              <div
                key={r.id}
                className={classNames('card flex flex-col p-3.5', !r.available && 'opacity-75')}
                title={r.error ?? r.socket}
              >
                <div className="flex items-center gap-2.5">
                  <div
                    className={classNames(
                      'flex size-8 shrink-0 items-center justify-center rounded-lg border',
                      isPodman
                        ? 'border-violet-500/20 bg-violet-500/10 text-violet-300'
                        : 'border-sky-500/20 bg-sky-500/10 text-sky-300',
                    )}
                  >
                    {isPodman ? <Container className="size-4" /> : <Server className="size-4" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-semibold text-zinc-100">{label}</p>
                    <p className="truncate font-mono text-[10px] text-zinc-500" title={r.socket}>
                      {r.socket}
                    </p>
                  </div>
                  <Badge tone={r.available ? 'emerald' : 'rose'} dot>
                    {r.available ? 'Ready' : 'Unavailable'}
                  </Badge>
                </div>
                <div className="mt-2.5 flex items-center justify-between gap-2 text-[11px]">
                  <span className="shrink-0 font-mono text-zinc-500">
                    {r.version ? `v${r.version.replace(/^v/, '')}` : r.id}
                  </span>
                  {r.error ? (
                    <span className="truncate text-rose-300/80" title={r.error}>
                      {r.error}
                    </span>
                  ) : (
                    <span className="font-mono text-zinc-600">uid {r.uid ?? '—'}</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

/* ================================================================== */
/* Compose Stacks tab                                                  */
/* ================================================================== */

function StacksTab({ runtimes }: { runtimes: RuntimeInfo[] | null }) {
  const toast = useToast();
  const confirm = useConfirm();

  const [stacks, setStacks] = useState<StackInfo[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const [draftName, setDraftName] = useState('');
  const [draftEngine, setDraftEngine] = useState<Engine>('podman');
  const [draftOwner, setDraftOwner] = useState('root');
  const [composeText, setComposeText] = useState(DEFAULT_COMPOSE_TEMPLATE);
  const [editorMode, setEditorMode] = useState<'visual' | 'yaml'>('visual');
  const [visualModel, setVisualModel] = useState<ComposeModel | null>(null);
  const [composeError, setComposeError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savingMode, setSavingMode] = useState<'save' | 'deploy' | null>(null);

  const selectedStack = stacks?.find((s) => s.name === selectedName) ?? null;

  const makeServiceId = useCallback(() => nextServiceId(), []);

  const loadStacks = useCallback(async (silent = false): Promise<StackInfo[] | null> => {
    if (!silent) setLoading(true);
    try {
      const res = await api<{ stacks: StackInfo[] }>('/api/stacks');
      const list = res.stacks ?? [];
      setStacks(list);
      setError(null);
      return list;
    } catch (err) {
      setError(getErrorMessage(err));
      return null;
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadStacks();
  }, [loadStacks]);

  const openStack = useCallback((stack: StackInfo) => {
    setSelectedName(stack.name);
    setCreating(false);
    setDraftName(stack.name);
    setDraftEngine(stack.engine);
    setDraftOwner(stack.owner || 'root');
    setComposeText(stack.compose_yaml || '');
    setComposeError(null);
    setSaveError(null);
    try {
      const model = parseCompose(stack.compose_yaml || '', makeServiceId);
      setVisualModel(model);
      setEditorMode('visual');
    } catch {
      setVisualModel(null);
      setEditorMode('yaml');
    }
  }, [makeServiceId]);

  // Auto-select the first stack when nothing valid is selected
  useEffect(() => {
    if (!stacks || creating) return;
    if (selectedName && stacks.some((s) => s.name === selectedName)) return;
    if (stacks.length > 0) openStack(stacks[0]);
    else if (!selectedName) setVisualModel(null);
  }, [stacks, creating, selectedName, openStack]);

  const startCreate = () => {
    const available = (runtimes ?? []).filter((r) => r.available);
    const engine: Engine =
      available.find((r) => r.engine === 'podman')?.engine ?? available[0]?.engine ?? 'podman';
    setCreating(true);
    setSelectedName(null);
    setDraftName('');
    setDraftEngine(engine);
    setDraftOwner('root');
    setComposeText(DEFAULT_COMPOSE_TEMPLATE);
    setComposeError(null);
    setSaveError(null);
    try {
      const model = parseCompose(DEFAULT_COMPOSE_TEMPLATE, makeServiceId);
      setVisualModel(model);
      setEditorMode('visual');
    } catch {
      setVisualModel(null);
      setEditorMode('yaml');
    }
  };

  const refresh = () => {
    setRefreshing(true);
    void loadStacks(true);
  };

  const switchMode = (next: 'visual' | 'yaml') => {
    if (next === editorMode) return;
    if (next === 'yaml') {
      setEditorMode('yaml');
      return;
    }
    try {
      const model = parseCompose(composeText, makeServiceId);
      setVisualModel(model);
      setComposeError(null);
      setEditorMode('visual');
    } catch (err) {
      setComposeError(getErrorMessage(err));
    }
  };

  const commitModel = (next: ComposeModel) => {
    setVisualModel(next);
    setComposeText(serializeCompose(next));
    setComposeError(null);
    setSaveError(null);
  };

  const mutateService = (id: string, fn: (svc: ComposeService) => ComposeService) => {
    if (!visualModel) return;
    commitModel({
      ...visualModel,
      services: visualModel.services.map((s) => (s.id === id ? fn(s) : s)),
    });
  };

  const addService = () => {
    if (!visualModel) return;
    const names = new Set(visualModel.services.map((s) => s.name));
    let n = visualModel.services.length + 1;
    let name = `service-${n}`;
    while (names.has(name)) {
      n += 1;
      name = `service-${n}`;
    }
    commitModel({ ...visualModel, services: [...visualModel.services, emptyService(name)] });
  };

  const removeService = async (svc: ComposeService) => {
    if (!visualModel) return;
    const ok = await confirm({
      title: `Remove service "${svc.name || 'unnamed'}"?`,
      description: 'Removes the service from the visual form and regenerated compose.yaml. Nothing changes on the host until you save.',
      confirmLabel: 'Remove Service',
      danger: true,
    });
    if (!ok) return;
    commitModel({ ...visualModel, services: visualModel.services.filter((s) => s.id !== svc.id) });
  };

  const saveStack = async (deploy: boolean) => {
    setSaveError(null);
    const name = (creating ? draftName : selectedName ?? '').trim();
    if (!name) {
      setSaveError('Give your stack a name.');
      return;
    }
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name)) {
      setSaveError('Stack names may only contain letters, numbers, dots, dashes and underscores.');
      return;
    }
    const yamlError = parseValidationError(composeText);
    if (yamlError) {
      setSaveError(yamlError);
      setEditorMode('yaml');
      return;
    }
    setSavingMode(deploy ? 'deploy' : 'save');
    try {
      if (creating) {
        const owner = draftEngine === 'podman' ? draftOwner.trim() || 'root' : null;
        const res = await api<{ deployed?: boolean; output?: string }>('/api/stacks', {
          method: 'POST',
          body: {
            name,
            engine: draftEngine,
            owner,
            compose_yaml: composeText,
            deploy,
          },
        });
        if (deploy && res.deployed === false) {
          const detail = (res.output || '').trim();
          const msg = detail
            ? `Stack saved, but ${draftEngine} could not start it. ${detail}`
            : `Stack saved, but ${draftEngine} could not start it.`;
          setSaveError(msg);
          toast.error('Saved but not started', msg);
        } else {
          toast.success(
            deploy ? `Stack "${name}" deployed` : `Stack "${name}" saved`,
            deploy
              ? `Compose up started on ${draftEngine}${owner ? ` as ${owner}` : ''}.`
              : 'Saved to the stacks directory. Deploy it whenever you are ready.',
          );
        }
        const list = await loadStacks(true);
        setCreating(false);
        setSelectedName(list?.some((s) => s.name === name) ? name : null);
      } else {
        const res = await api<{ deployed?: boolean; output?: string }>(`/api/stacks/${encodeURIComponent(name)}`, {
          method: 'PUT',
          body: { compose_yaml: composeText, engine: draftEngine, redeploy: deploy },
        });
        if (deploy && res.deployed === false) {
          const detail = (res.output || '').trim();
          const msg = detail
            ? `Changes saved, but ${draftEngine} could not redeploy. ${detail}`
            : `Changes saved, but ${draftEngine} could not redeploy.`;
          setSaveError(msg);
          toast.error('Saved but not redeployed', msg);
        } else {
          toast.success(
            deploy ? `Stack "${name}" redeployed` : `Stack "${name}" saved`,
            deploy ? 'Containers recreated with the updated compose.yaml.' : 'Changes saved without redeploying.',
          );
        }
        await loadStacks(true);
      }
    } catch (err) {
      const msg = getErrorMessage(err);
      setSaveError(msg);
      toast.error(deploy ? 'Deploy failed' : 'Save failed', msg);
    } finally {
      setSavingMode(null);
    }
  };

  const deleteStack = async (stack: StackInfo) => {
    const ok = await confirm({
      title: `Delete stack "${stack.name}"?`,
      description: 'DSD runs compose down for this stack, stopping and removing its containers. The compose files on disk are kept.',
      confirmLabel: 'Delete Stack',
      danger: true,
    });
    if (!ok) return;
    setDeleting(true);
    try {
      await api(`/api/stacks/${encodeURIComponent(stack.name)}?remove_files=false`, { method: 'DELETE' });
      toast.success(`Stack "${stack.name}" deleted`, 'Containers stopped and removed.');
      setSelectedName(null);
      await loadStacks(true);
    } catch (err) {
      toast.error('Could not delete stack', getErrorMessage(err));
    } finally {
      setDeleting(false);
    }
  };

  const ownerOptions = useMemo(() => {
    const set = new Set<string>(['root']);
    for (const r of runtimes ?? []) if (r.owner) set.add(r.owner);
    return Array.from(set);
  }, [runtimes]);

  const editorOpen = creating || Boolean(selectedStack);
  const busy = savingMode !== null;

  return (
    <div className="grid gap-4 xl:grid-cols-[290px_minmax(0,1fr)]">
      {/* Stack list */}
      <Card className="flex max-h-[calc(100vh-230px)] min-h-[280px] flex-col p-3 xl:sticky xl:top-4">
        <div className="flex items-center justify-between gap-2 px-1 pb-2.5">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Stacks</h2>
            <p className="text-[11px] text-zinc-500">
              {stacks ? `${stacks.length} compose stack${stacks.length === 1 ? '' : 's'}` : 'Loading…'}
            </p>
          </div>
          <div className="flex items-center gap-1">
            <IconButton label="Reload stacks" icon={RefreshCw} loading={refreshing} onClick={refresh} />
            <Button size="sm" variant="primary" icon={Plus} onClick={startCreate}>
              New
            </Button>
          </div>
        </div>

        <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-0.5">
          {loading && !stacks ? (
            <div className="space-y-2">
              {Array.from({ length: 3 }).map((_, i) => (
                <Skeleton key={i} className="h-[74px] rounded-xl" />
              ))}
            </div>
          ) : error && !stacks ? (
            <Notice tone="rose">{error}</Notice>
          ) : !stacks || stacks.length === 0 ? (
            <div className="rounded-xl border border-dashed border-white/10 px-3 py-6 text-center text-xs text-zinc-500">
              No compose stacks yet.
              <br />
              Create one to get started.
            </div>
          ) : (
            stacks.map((s) => {
              const active = !creating && selectedName === s.name;
              return (
                <button
                  key={s.name}
                  type="button"
                  onClick={() => openStack(s)}
                  className={classNames(
                    'w-full rounded-xl border p-3 text-left transition-all',
                    active
                      ? 'border-emerald-500/35 bg-emerald-500/[0.08] ring-1 ring-emerald-500/15'
                      : 'border-white/[0.06] bg-white/[0.02] hover:border-white/15 hover:bg-white/[0.045]',
                  )}
                >
                  <div className="flex items-center gap-2">
                    <StatusDot
                      status={s.status === 'running' ? 'up' : s.status === 'partial' ? 'warning' : 'unknown'}
                      pulse={s.status === 'running'}
                    />
                    <span className="truncate text-sm font-medium text-zinc-100">{s.name}</span>
                    <span className="ml-auto shrink-0">
                      <EngineBadge engine={s.engine} />
                    </span>
                  </div>
                  <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-zinc-500">
                    <span
                      className={classNames(
                        'capitalize',
                        s.status === 'running'
                          ? 'text-emerald-300/90'
                          : s.status === 'partial'
                            ? 'text-amber-300/90'
                            : '',
                      )}
                    >
                      {s.status}
                    </span>
                    <span>·</span>
                    <span>
                      {s.services_count} service{s.services_count === 1 ? '' : 's'}
                    </span>
                    <span>·</span>
                    <span className="truncate font-mono">{s.owner || 'root'}</span>
                  </div>
                  {s.path && (
                    <p className="mt-1 truncate font-mono text-[10px] text-zinc-600" title={s.path}>
                      {s.path}
                    </p>
                  )}
                </button>
              );
            })
          )}
        </div>
      </Card>

      {/* Editor */}
      {!editorOpen ? (
        <Card className="flex min-h-[420px] items-center justify-center p-6">
          <EmptyState
            icon={Layers}
            title="Visual Compose Stacks"
            description="Create a stack with the friendly visual form or hand-write compose.yaml — both stay in sync. Deploy to Docker or Podman (rootful or rootless) with one click."
            action={
              <Button variant="primary" icon={Plus} onClick={startCreate}>
                New Stack
              </Button>
            }
            className="border-0 bg-transparent"
          />
        </Card>
      ) : (
        <Card className="min-w-0 p-5">
          {/* Editor header */}
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              {creating ? (
                <div className="max-w-sm">
                  <label className="label" htmlFor="stack-new-name">
                    New stack name
                  </label>
                  <input
                    id="stack-new-name"
                    className="input mono"
                    placeholder="media-stack"
                    value={draftName}
                    onChange={(e) => {
                      setDraftName(e.target.value);
                      setSaveError(null);
                    }}
                    disabled={busy}
                  />
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="truncate text-lg font-semibold text-white">{selectedStack?.name}</h2>
                    {selectedStack && (
                      <Badge tone={stackStatusTone(selectedStack.status)} dot pulse={selectedStack.status === 'running'}>
                        <span className="capitalize">{selectedStack.status}</span>
                      </Badge>
                    )}
                    {selectedStack && <EngineBadge engine={draftEngine} />}
                  </div>
                  <p className="mt-1 break-all font-mono text-[11px] text-zinc-500">
                    {selectedStack?.path}
                  </p>
                </>
              )}
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {!creating && selectedStack && (
                <Button
                  variant="danger"
                  size="sm"
                  icon={Trash2}
                  loading={deleting}
                  disabled={busy}
                  onClick={() => void deleteStack(selectedStack)}
                >
                  Delete
                </Button>
              )}
              <Button
                variant="secondary"
                size="sm"
                icon={Save}
                loading={savingMode === 'save'}
                disabled={busy || deleting}
                onClick={() => void saveStack(false)}
              >
                Save
              </Button>
              <Button
                variant="primary"
                size="sm"
                icon={Rocket}
                loading={savingMode === 'deploy'}
                disabled={busy || deleting}
                onClick={() => void saveStack(true)}
              >
                {creating ? 'Save & Deploy' : 'Save & Redeploy'}
              </Button>
            </div>
          </div>

          {/* Target controls */}
          <div className="mt-4 grid gap-3 rounded-xl border border-white/[0.07] bg-white/[0.02] p-3.5 sm:grid-cols-2">
            <Field label="Engine" htmlFor="stack-engine">
              <select
                id="stack-engine"
                className="input h-9"
                value={draftEngine}
                onChange={(e) => setDraftEngine(e.target.value === 'docker' ? 'docker' : 'podman')}
                disabled={busy}
              >
                <option value="podman">Podman</option>
                <option value="docker">Docker</option>
              </select>
            </Field>
            {creating ? (
              <Field
                label="Owner (Podman)"
                htmlFor="stack-owner"
                hint={
                  draftEngine === 'podman'
                    ? 'root = rootful; a Linux username = rootless Podman for that user.'
                    : 'Docker stacks always deploy via the system Docker socket.'
                }
              >
                <input
                  id="stack-owner"
                  className="input mono h-9"
                  list="stack-owner-list"
                  value={draftEngine === 'podman' ? draftOwner : 'root'}
                  onChange={(e) => setDraftOwner(e.target.value)}
                  disabled={busy || draftEngine !== 'podman'}
                  placeholder="root"
                />
                <datalist id="stack-owner-list">
                  {ownerOptions.map((o) => (
                    <option key={o} value={o} />
                  ))}
                </datalist>
              </Field>
            ) : (
              <Field label="Owner">
                <div className="flex h-9 items-center gap-2 rounded-lg border border-white/10 bg-black/30 px-3 font-mono text-xs text-zinc-300">
                  <User className="size-3.5 text-zinc-600" />
                  {selectedStack?.owner || 'root'}
                  <span className="ml-auto text-[10px] text-zinc-600">fixed at creation</span>
                </div>
              </Field>
            )}
          </div>

          {/* Mode switch */}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-xl border border-white/[0.07] bg-white/[0.025] p-1">
              <button
                type="button"
                onClick={() => switchMode('visual')}
                className={classNames(
                  'inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition-all',
                  editorMode === 'visual'
                    ? 'bg-white/[0.09] text-white shadow-sm ring-1 ring-white/10'
                    : 'text-zinc-400 hover:text-zinc-200',
                )}
              >
                <Layers className={classNames('size-3.5', editorMode === 'visual' ? 'text-emerald-300' : '')} />
                Visual Form
              </button>
              <button
                type="button"
                onClick={() => switchMode('yaml')}
                className={classNames(
                  'inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition-all',
                  editorMode === 'yaml'
                    ? 'bg-white/[0.09] text-white shadow-sm ring-1 ring-white/10'
                    : 'text-zinc-400 hover:text-zinc-200',
                )}
              >
                <FileCode2 className={classNames('size-3.5', editorMode === 'yaml' ? 'text-emerald-300' : '')} />
                compose.yaml
              </button>
            </div>
            <span className="text-[11px] text-zinc-600">
              {editorMode === 'visual'
                ? 'Edits regenerate compose.yaml live'
                : 'Switching back to Visual Form parses your YAML'}
            </span>
          </div>

          {composeError && (
            <Notice tone="rose" className="mt-3">
              {composeError}
            </Notice>
          )}

          {/* Editor body */}
          <div className="mt-3">
            {editorMode === 'yaml' ? (
              <div>
                <textarea
                  className="input code-panel min-h-[460px] w-full resize-y p-4 text-xs leading-5"
                  style={{ tabSize: 2 }}
                  spellCheck={false}
                  value={composeText}
                  onChange={(e) => {
                    setComposeText(e.target.value);
                    setSaveError(null);
                    setComposeError(null);
                  }}
                  aria-label="compose.yaml editor"
                  disabled={busy}
                />
                <div className="mt-1.5 flex items-center justify-between text-[11px] text-zinc-600">
                  <span>compose.yaml</span>
                  <span className="font-mono">{composeText.split('\n').length} lines</span>
                </div>
              </div>
            ) : !visualModel ? (
              <Notice tone="amber">
                This compose file could not be parsed into the visual form. Edit it in the compose.yaml tab.
              </Notice>
            ) : (
              <div className="space-y-3">
                {Object.keys(visualModel.extra).length > 0 && (
                  <p className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-3 py-2 text-[11px] text-zinc-500">
                    Preserving top-level YAML keys:{' '}
                    <span className="font-mono text-zinc-400">{Object.keys(visualModel.extra).join(', ')}</span>
                  </p>
                )}

                {visualModel.services.length === 0 && (
                  <div className="rounded-xl border border-dashed border-white/10 px-4 py-8 text-center">
                    <p className="text-sm font-medium text-zinc-300">No services yet</p>
                    <p className="mt-1 text-xs text-zinc-500">Add your first service to build the stack.</p>
                  </div>
                )}

                {visualModel.services.map((svc, index) => (
                  <ServiceCard
                    key={svc.id}
                    svc={svc}
                    index={index}
                    disabled={busy}
                    onChange={(fn) => mutateService(svc.id, fn)}
                    onRemove={() => void removeService(svc)}
                  />
                ))}

                <Button variant="secondary" icon={Plus} onClick={addService} disabled={busy}>
                  Add Service
                </Button>
              </div>
            )}
          </div>

          {saveError && (
            <Notice tone="rose" className="mt-4">
              {saveError}
            </Notice>
          )}
        </Card>
      )}
    </div>
  );
}

function ServiceCard({
  svc,
  index,
  disabled,
  onChange,
  onRemove,
}: {
  svc: ComposeService;
  index: number;
  disabled: boolean;
  onChange: (fn: (svc: ComposeService) => ComposeService) => void;
  onRemove: () => void;
}) {
  const extraKeys = Object.keys(svc.extra ?? {});
  return (
    <div className="rounded-xl border border-white/[0.07] bg-black/20 p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex size-6 items-center justify-center rounded-md border border-white/10 bg-white/[0.04] font-mono text-[10px] text-zinc-400">
            {String(index + 1).padStart(2, '0')}
          </span>
          <span className="text-xs font-semibold text-zinc-200">{svc.name.trim() || 'unnamed service'}</span>
        </div>
        <IconButton
          label="Remove service"
          icon={Trash2}
          tone="danger"
          onClick={onRemove}
          disabled={disabled}
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label">Service name</label>
          <input
            className="input mono h-8 px-2.5 text-xs"
            value={svc.name}
            onChange={(e) => onChange((s) => ({ ...s, name: e.target.value }))}
            placeholder="app"
            disabled={disabled}
          />
        </div>
        <div>
          <label className="label">Image</label>
          <input
            className="input mono h-8 px-2.5 text-xs"
            value={svc.image}
            onChange={(e) => onChange((s) => ({ ...s, image: e.target.value }))}
            placeholder="nginx:alpine"
            disabled={disabled}
          />
        </div>
        <div>
          <label className="label">Container name (optional)</label>
          <input
            className="input mono h-8 px-2.5 text-xs"
            value={svc.container_name}
            onChange={(e) => onChange((s) => ({ ...s, container_name: e.target.value }))}
            placeholder="my-app"
            disabled={disabled}
          />
        </div>
        <div>
          <label className="label">Restart policy</label>
          <select
            className="input h-8 px-2.5 text-xs"
            value={svc.restart}
            onChange={(e) => onChange((s) => ({ ...s, restart: e.target.value }))}
            disabled={disabled}
          >
            <option value="">(not set)</option>
            <option value="unless-stopped">unless-stopped</option>
            <option value="always">always</option>
            <option value="on-failure">on-failure</option>
            <option value="no">no</option>
          </select>
        </div>
        <div className="sm:col-span-2">
          <label className="label">Command (optional)</label>
          <input
            className="input mono h-8 px-2.5 text-xs"
            value={svc.command}
            onChange={(e) => onChange((s) => ({ ...s, command: e.target.value }))}
            placeholder="e.g. --port 8080"
            disabled={disabled}
          />
        </div>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        {/* Ports */}
        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">Ports</span>
            <Button
              size="xs"
              variant="ghost"
              icon={Plus}
              disabled={disabled}
              onClick={() => onChange((s) => ({ ...s, ports: [...s.ports, ''] }))}
            >
              Add
            </Button>
          </div>
          {svc.ports.length === 0 ? (
            <p className="text-[11px] text-zinc-600">No ports published.</p>
          ) : (
            <div className="space-y-1.5">
              {svc.ports.map((p, i) => (
                <div key={i} className="flex items-center gap-1">
                  <input
                    className="input mono h-8 min-w-0 flex-1 px-2 text-xs"
                    value={p}
                    placeholder="8080:80/tcp"
                    onChange={(e) =>
                      onChange((s) => ({
                        ...s,
                        ports: s.ports.map((v, idx) => (idx === i ? e.target.value : v)),
                      }))
                    }
                    disabled={disabled}
                  />
                  <IconButton
                    label="Remove port"
                    icon={X}
                    tone="danger"
                    disabled={disabled}
                    onClick={() => onChange((s) => ({ ...s, ports: s.ports.filter((_, idx) => idx !== i) }))}
                  />
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Volumes */}
        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">Volumes</span>
            <Button
              size="xs"
              variant="ghost"
              icon={Plus}
              disabled={disabled}
              onClick={() => onChange((s) => ({ ...s, volumes: [...s.volumes, ''] }))}
            >
              Add
            </Button>
          </div>
          {svc.volumes.length === 0 ? (
            <p className="text-[11px] text-zinc-600">No volumes mounted.</p>
          ) : (
            <div className="space-y-1.5">
              {svc.volumes.map((v, i) => (
                <div key={i} className="flex items-center gap-1">
                  <input
                    className="input mono h-8 min-w-0 flex-1 px-2 text-xs"
                    value={v}
                    placeholder="/host/path:/container/path"
                    onChange={(e) =>
                      onChange((s) => ({
                        ...s,
                        volumes: s.volumes.map((val, idx) => (idx === i ? e.target.value : val)),
                      }))
                    }
                    disabled={disabled}
                  />
                  <IconButton
                    label="Remove volume"
                    icon={X}
                    tone="danger"
                    disabled={disabled}
                    onClick={() =>
                      onChange((s) => ({ ...s, volumes: s.volumes.filter((_, idx) => idx !== i) }))
                    }
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Environment */}
      <div className="mt-4">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">Environment</span>
          <Button
            size="xs"
            variant="ghost"
            icon={Plus}
            disabled={disabled}
            onClick={() => onChange((s) => ({ ...s, env: [...s.env, { key: '', value: '' }] }))}
          >
            Add
          </Button>
        </div>
        {svc.env.length === 0 ? (
          <p className="text-[11px] text-zinc-600">No environment variables.</p>
        ) : (
          <div className="space-y-1.5">
            {svc.env.map((row, i) => (
              <div key={i} className="flex items-center gap-1.5">
                <input
                  className="input mono h-8 min-w-0 flex-1 px-2 text-xs"
                  value={row.key}
                  placeholder="KEY"
                  onChange={(e) =>
                    onChange((s) => ({
                      ...s,
                      env: s.env.map((r, idx) => (idx === i ? { ...r, key: e.target.value } : r)),
                    }))
                  }
                  disabled={disabled}
                />
                <span className="text-zinc-600">=</span>
                <input
                  className="input mono h-8 min-w-0 flex-[1.5] px-2 text-xs"
                  value={row.value}
                  placeholder="value"
                  onChange={(e) =>
                    onChange((s) => ({
                      ...s,
                      env: s.env.map((r, idx) => (idx === i ? { ...r, value: e.target.value } : r)),
                    }))
                  }
                  disabled={disabled}
                />
                <IconButton
                  label="Remove variable"
                  icon={X}
                  tone="danger"
                  disabled={disabled}
                  onClick={() => onChange((s) => ({ ...s, env: s.env.filter((_, idx) => idx !== i) }))}
                />
              </div>
            ))}
          </div>
        )}
      </div>

      {extraKeys.length > 0 && (
        <p className="mt-3 text-[10px] text-zinc-600">
          Preserving {extraKeys.length} additional key{extraKeys.length === 1 ? '' : 's'} from YAML:{' '}
          <span className="font-mono text-zinc-500">{extraKeys.join(', ')}</span>
        </p>
      )}
    </div>
  );
}

