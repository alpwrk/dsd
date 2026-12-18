import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  BellRing,
  Bookmark as BookmarkIcon,
  Boxes,
  Cpu,
  ExternalLink,
  Globe,
  HardDrive,
  MemoryStick,
  Network,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { api, getErrorMessage } from '../lib/api';
import { useInterval } from '../lib/ws';
import {
  APP_VERSION,
  classNames,
  formatBytes,
  formatPct,
  formatRate,
  formatUptime,
  pctTone,
  toPercent,
} from '../lib/format';
import { formatUptimePct, isContainerRunning } from '../lib/container';
import type {
  Bookmark,
  ContainerInfo,
  HistoryPoint,
  HistoryRange,
  SystemSnapshot,
  UpdatesResponse,
} from '../types';
import { useTelemetry } from '../contexts/TelemetryContext';
import { useStatus } from '../contexts/StatusContext';
import { LineChart, Meter, Sparkline } from '../components/charts';
import {
  Badge,
  Button,
  buttonClasses,
  Card,
  EmptyState,
  IconButton,
  Notice,
  PageHeader,
  SectionTitle,
  Skeleton,
  StatusDot,
} from '../components/ui';
import { BookmarkModal } from '../components/BookmarkModal';
import { useConfirm } from '../components/Confirm';
import { useToast } from '../components/Toast';

interface NetAggregate {
  rx: number;
  tx: number;
  rxTotal: number;
  txTotal: number;
  names: string[];
}

function aggregateNetworks(snapshot: SystemSnapshot): NetAggregate {
  const out: NetAggregate = { rx: 0, tx: 0, rxTotal: 0, txTotal: 0, names: [] };
  for (const n of snapshot.networks ?? []) {
    out.rx += n.rx_bytes_sec || 0;
    out.tx += n.tx_bytes_sec || 0;
    out.rxTotal += n.rx_total || 0;
    out.txTotal += n.tx_total || 0;
    if (n.name) out.names.push(n.name);
  }
  return out;
}

const TONE_COLORS: Record<'emerald' | 'amber' | 'rose', string> = {
  emerald: '#34d399',
  amber: '#fbbf24',
  rose: '#fb7185',
};

const TONE_METER: Record<'emerald' | 'amber' | 'rose', 'emerald' | 'amber' | 'rose'> = {
  emerald: 'emerald',
  amber: 'amber',
  rose: 'rose',
};

const RANGES: HistoryRange[] = ['1h', '24h', '7d'];

export function OverviewPage() {
  const { snapshot, refresh: refreshTelemetry } = useTelemetry();
  const { tailscale, activeAlerts, alerts } = useStatus();
  const confirm = useConfirm();
  const toast = useToast();

  /* ----------------------------- history ----------------------------- */
  const [range, setRange] = useState<HistoryRange>('1h');
  const [points, setPoints] = useState<HistoryPoint[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const lastLiveTs = useRef<number | null>(null);

  const loadHistory = useCallback(async (r: HistoryRange) => {
    setHistoryLoading(true);
    try {
      const res = await api<{ points: HistoryPoint[] }>(`/api/metrics/history?range=${r}`);
      setPoints(res.points ?? []);
      setHistoryError(null);
    } catch (err) {
      setHistoryError(getErrorMessage(err));
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    setPoints([]);
    lastLiveTs.current = null;
    void loadHistory(range);
  }, [range, loadHistory]);

  useEffect(() => {
    if (!snapshot || range !== '1h') return;
    if (lastLiveTs.current === snapshot.timestamp) return;
    lastLiveTs.current = snapshot.timestamp;
    const memPct =
      snapshot.mem_total_bytes > 0 ? (snapshot.mem_used_bytes / snapshot.mem_total_bytes) * 100 : 0;
    const net = aggregateNetworks(snapshot);
    const point: HistoryPoint = {
      timestamp: snapshot.timestamp,
      cpu_pct: snapshot.cpu_usage_pct,
      mem_pct: memPct,
      net_rx: net.rx,
      net_tx: net.tx,
    };
    setPoints((prev) => {
      if (prev.length > 0 && prev[prev.length - 1].timestamp >= point.timestamp) return prev;
      return [...prev, point].slice(-1800);
    });
  }, [snapshot, range]);

  /* --------------------------- quick stats --------------------------- */
  const [containers, setContainers] = useState<ContainerInfo[] | null>(null);
  const [updates, setUpdates] = useState<UpdatesResponse | null>(null);

  const loadQuick = useCallback(async () => {
    const [cRes, uRes] = await Promise.allSettled([
      api<{ containers: ContainerInfo[] }>('/api/containers'),
      api<UpdatesResponse>('/api/updates'),
    ]);
    if (cRes.status === 'fulfilled') setContainers(cRes.value.containers ?? []);
    if (uRes.status === 'fulfilled') setUpdates(uRes.value);
  }, []);

  useEffect(() => {
    void loadQuick();
  }, [loadQuick]);
  useInterval(() => {
    void loadQuick();
  }, 20000);

  /* ---------------------------- bookmarks ---------------------------- */
  const [bookmarks, setBookmarks] = useState<Bookmark[] | null>(null);
  const [bookmarksLoading, setBookmarksLoading] = useState(true);
  const [bookmarksError, setBookmarksError] = useState<string | null>(null);
  const [bookmarkCategory, setBookmarkCategory] = useState('All');
  const [bookmarkModalOpen, setBookmarkModalOpen] = useState(false);
  const [editingBookmark, setEditingBookmark] = useState<Bookmark | null>(null);

  const loadBookmarks = useCallback(async (silent = false) => {
    if (!silent) setBookmarksLoading(true);
    try {
      const res = await api<{ bookmarks: Bookmark[] } | Bookmark[]>('/api/bookmarks');
      const list = Array.isArray(res) ? res : res.bookmarks ?? [];
      setBookmarks(list);
      setBookmarksError(null);
    } catch (err) {
      setBookmarksError(getErrorMessage(err));
      if (!silent) setBookmarks(null);
    } finally {
      if (!silent) setBookmarksLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBookmarks();
  }, [loadBookmarks]);
  useInterval(() => {
    void loadBookmarks(true);
  }, 20000);

  const deleteBookmark = async (bm: Bookmark) => {
    const ok = await confirm({
      title: `Delete "${bm.name}"?`,
      description: 'This removes the bookmark and stops its health checks.',
      confirmLabel: 'Delete Bookmark',
      danger: true,
    });
    if (!ok) return;
    try {
      await api(`/api/bookmarks/${bm.id}`, { method: 'DELETE' });
      toast.success('Bookmark deleted', bm.name);
      await loadBookmarks(true);
    } catch (err) {
      toast.error('Could not delete bookmark', getErrorMessage(err));
    }
  };

  const [refreshing, setRefreshing] = useState(false);
  const refreshAll = async () => {
    setRefreshing(true);
    await Promise.allSettled([
      refreshTelemetry(),
      loadHistory(range),
      loadQuick(),
      loadBookmarks(true),
    ]);
    setRefreshing(false);
  };

  /* ----------------------------- derived ----------------------------- */
  const net = useMemo<NetAggregate>(() => {
    if (!snapshot) return { rx: 0, tx: 0, rxTotal: 0, txTotal: 0, names: [] };
    return aggregateNetworks(snapshot);
  }, [snapshot]);

  const cpuPct = snapshot ? Math.max(0, Math.min(100, snapshot.cpu_usage_pct)) : 0;
  const memPct = snapshot ? toPercent(snapshot.mem_used_bytes, snapshot.mem_total_bytes) : 0;
  const swapPct = snapshot ? toPercent(snapshot.swap_used_bytes, snapshot.swap_total_bytes) : 0;
  const disks = snapshot?.disks ?? [];
  const primaryDisk = disks.find((d) => d.mount === '/') ?? disks[0];
  const primaryDiskPct = primaryDisk ? toPercent(primaryDisk.used_bytes, primaryDisk.total_bytes) : 0;

  const cpuSeries = useMemo(() => points.map((p) => p.cpu_pct), [points]);
  const memSeries = useMemo(() => points.map((p) => p.mem_pct), [points]);
  const rxSeries = useMemo(() => points.map((p) => p.net_rx), [points]);
  const txSeries = useMemo(() => points.map((p) => p.net_tx), [points]);
  const timestamps = useMemo(() => points.map((p) => p.timestamp), [points]);

  const formatChartTime = useCallback(
    (ts: number) => {
      const d = new Date(ts >= 1e12 ? ts : ts * 1000);
      if (range === '7d') return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    },
    [range],
  );

  const running = (containers ?? []).filter((c) => isContainerRunning(c.state));
  const dockerRunning = running.filter((c) => c.engine === 'docker').length;
  const podmanRunning = running.filter((c) => c.engine === 'podman').length;
  const pendingUpdates = (updates?.containers ?? []).filter((c) => c.update_available).length;
  const hostPending = updates?.host_packages?.pending_count ?? 0;
  const onlinePeers = tailscale?.peers?.filter((p) => p.online).length ?? 0;
  const totalPeers = tailscale?.peers?.length ?? 0;

  const bookmarkCategories = useMemo(() => {
    const set = new Set<string>();
    for (const b of bookmarks ?? []) if (b.category) set.add(b.category);
    return Array.from(set).sort();
  }, [bookmarks]);
  const activeCategory = bookmarkCategories.includes(bookmarkCategory) ? bookmarkCategory : 'All';
  const visibleBookmarks = useMemo(() => {
    const list = bookmarks ?? [];
    if (activeCategory === 'All') return list;
    return list.filter((b) => b.category === activeCategory);
  }, [bookmarks, activeCategory]);

  const notInstalled = tailscale ? !tailscale.installed || tailscale.backend_state === 'NotInstalled' : false;
  const showTailscaleBanner = Boolean(tailscale && (notInstalled || tailscale.backend_state !== 'Running'));

  const openAddBookmark = () => {
    setEditingBookmark(null);
    setBookmarkModalOpen(true);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Overview"
        description={
          snapshot
            ? `${snapshot.hostname} · ${snapshot.os} · kernel ${snapshot.kernel} · up ${formatUptime(snapshot.uptime_secs)}`
            : 'Live telemetry and your homelab at a glance.'
        }
        actions={
          <Button variant="secondary" icon={RefreshCw} loading={refreshing} onClick={() => void refreshAll()}>
            Refresh
          </Button>
        }
      />

      {/* Tailscale onboarding banner */}
      {showTailscaleBanner && tailscale && (
        <section className="card relative overflow-hidden p-5 sm:p-6">
          <div className="pointer-events-none absolute -right-24 -top-24 size-72 rounded-full bg-cyan-500/10 blur-3xl" />
          <div className="pointer-events-none absolute -bottom-24 left-1/3 size-64 rounded-full bg-emerald-500/[0.07] blur-3xl" />
          <div className="relative flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex items-start gap-4">
              <div className="flex size-12 shrink-0 items-center justify-center rounded-2xl border border-cyan-500/25 bg-cyan-500/10 text-cyan-300">
                <Network className="size-6" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold text-white">
                    {notInstalled
                      ? 'Reach your homelab from anywhere with Tailscale'
                      : tailscale.backend_state === 'NeedsLogin'
                        ? 'Tailscale is almost ready — sign in to connect'
                        : 'Tailscale is not connected yet'}
                  </h2>
                  <Badge tone={notInstalled ? 'amber' : 'amber'} dot>
                    {notInstalled ? 'Not installed' : tailscale.backend_state === 'NeedsLogin' ? 'Needs login' : 'Stopped'}
                  </Badge>
                </div>
                <p className="mt-1.5 max-w-3xl text-sm leading-relaxed text-zinc-400">
                  {notInstalled
                    ? 'Set up a private mesh VPN in under a minute. DSD can install Tailscale, walk you through browser sign-in, and expose this dashboard over HTTPS — no port forwarding required.'
                    : tailscale.backend_state === 'NeedsLogin'
                      ? 'Tailscale is installed on this server, but it is not signed in to your tailnet yet. Open the wizard, click Connect & Sign In, and approve the device in your browser.'
                      : 'The Tailscale daemon is installed but not running or connected. Open the guided wizard to reconnect and manage your tailnet.'}
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
                  <span className="rounded-full border border-white/10 bg-white/[0.03] px-2 py-0.5">1 · One-click install</span>
                  <span className="rounded-full border border-white/10 bg-white/[0.03] px-2 py-0.5">2 · Browser sign-in</span>
                  <span className="rounded-full border border-white/10 bg-white/[0.03] px-2 py-0.5">3 · HTTPS serve</span>
                </div>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-3 lg:flex-col lg:items-stretch xl:flex-row">
              <Link to="/tailscale" className={buttonClasses('primary', 'md')}>
                {notInstalled ? 'Install Tailscale' : 'Open Tailscale Setup'}
                <ArrowRight className="size-4" />
              </Link>
            </div>
          </div>
        </section>
      )}

      {/* Live metric cards */}
      <section aria-label="Live system metrics" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {/* CPU */}
        <Card className="flex flex-col p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="flex size-8 items-center justify-center rounded-lg border border-emerald-500/20 bg-emerald-500/10 text-emerald-300">
                <Cpu className="size-4" />
              </div>
              <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">CPU</span>
            </div>
            {snapshot && (
              <Badge tone="zinc">
                {snapshot.cpu_cores?.length ?? 0} cores
              </Badge>
            )}
          </div>
          <div className="mt-4 flex items-baseline gap-1.5">
            {snapshot ? (
              <>
                <span className="mono text-3xl font-semibold tracking-tight text-white">{cpuPct.toFixed(1)}</span>
                <span className="text-lg text-zinc-500">%</span>
              </>
            ) : (
              <Skeleton className="h-9 w-28" />
            )}
          </div>
          <p className="mt-1 truncate font-mono text-[11px] text-zinc-500" title="1 / 5 / 15 minute load average">
            {snapshot ? `Load ${(snapshot.load_avg ?? []).slice(0, 3).map((n) => n.toFixed(2)).join(' · ')}` : '\u00a0'}
          </p>
          <div className="mt-3">
            <Meter value={cpuPct} color={TONE_METER[pctTone(cpuPct)]} />
          </div>
          <div className="mt-auto pt-3">
            <Sparkline values={cpuSeries} color={TONE_COLORS[pctTone(cpuPct)]} height={34} />
          </div>
        </Card>

        {/* Memory */}
        <Card className="flex flex-col p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="flex size-8 items-center justify-center rounded-lg border border-cyan-500/20 bg-cyan-500/10 text-cyan-300">
                <MemoryStick className="size-4" />
              </div>
              <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Memory</span>
            </div>
            {snapshot && <Badge tone={pctTone(memPct) === 'emerald' ? 'cyan' : pctTone(memPct)}>{formatPct(memPct, 0)}</Badge>}
          </div>
          <div className="mt-4 flex items-baseline gap-1.5">
            {snapshot ? (
              <>
                <span className="mono text-3xl font-semibold tracking-tight text-white">
                  {formatBytes(snapshot.mem_used_bytes, 1)}
                </span>
                <span className="text-sm text-zinc-500">/ {formatBytes(snapshot.mem_total_bytes, 1)}</span>
              </>
            ) : (
              <Skeleton className="h-9 w-36" />
            )}
          </div>
          <p className="mt-1 truncate font-mono text-[11px] text-zinc-500">
            {snapshot
              ? snapshot.swap_total_bytes > 0
                ? `Swap ${formatBytes(snapshot.swap_used_bytes)} / ${formatBytes(snapshot.swap_total_bytes)} (${swapPct.toFixed(0)}%)`
                : 'Swap not configured'
              : '\u00a0'}
          </p>
          <div className="mt-3">
            <Meter value={memPct} color={TONE_METER[pctTone(memPct)]} />
          </div>
          <div className="mt-auto pt-3">
            <Sparkline values={memSeries} color="#22d3ee" height={34} />
          </div>
        </Card>

        {/* Storage */}
        <Card className="flex flex-col p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="flex size-8 items-center justify-center rounded-lg border border-amber-500/20 bg-amber-500/10 text-amber-300">
                <HardDrive className="size-4" />
              </div>
              <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Storage</span>
            </div>
            {primaryDisk && <Badge tone="zinc">{primaryDisk.fs}</Badge>}
          </div>
          <div className="mt-4 flex items-baseline gap-1.5">
            {snapshot ? (
              primaryDisk ? (
                <>
                  <span className="mono text-3xl font-semibold tracking-tight text-white">
                    {primaryDiskPct.toFixed(0)}
                  </span>
                  <span className="text-lg text-zinc-500">%</span>
                  <span className="ml-1 truncate text-xs text-zinc-500">
                    {formatBytes(primaryDisk.used_bytes)} / {formatBytes(primaryDisk.total_bytes)}
                  </span>
                </>
              ) : (
                <span className="text-sm text-zinc-500">No disks reported</span>
              )
            ) : (
              <Skeleton className="h-9 w-28" />
            )}
          </div>
          <p className="mt-1 truncate font-mono text-[11px] text-zinc-500">
            {primaryDisk ? `${primaryDisk.mount} · ${primaryDisk.name}` : '\u00a0'}
          </p>
          <div className="mt-3">
            <Meter value={primaryDiskPct} color={TONE_METER[pctTone(primaryDiskPct)]} />
          </div>
          <div className="mt-auto space-y-1.5 pt-3">
            {disks.slice(primaryDisk ? 1 : 0, primaryDisk ? 3 : 2).map((d) => {
              const pct = toPercent(d.used_bytes, d.total_bytes);
              return (
                <div key={`${d.name}-${d.mount}`} className="flex items-center gap-2 text-[11px]">
                  <span className="w-12 shrink-0 truncate font-mono text-zinc-400" title={d.mount}>
                    {d.mount}
                  </span>
                  <div className="min-w-0 flex-1">
                    <Meter value={pct} color={TONE_METER[pctTone(pct)]} className="h-1" />
                  </div>
                  <span className="w-9 shrink-0 text-right font-mono text-zinc-500 tnum">{pct.toFixed(0)}%</span>
                </div>
              );
            })}
            {disks.length === 0 && snapshot && (
              <span className="text-[11px] text-zinc-600">No filesystem data available.</span>
            )}
          </div>
        </Card>

        {/* Network */}
        <Card className="flex flex-col p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="flex size-8 items-center justify-center rounded-lg border border-violet-500/20 bg-violet-500/10 text-violet-300">
                <Activity className="size-4" />
              </div>
              <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Network</span>
            </div>
            {snapshot && (
              <Badge tone="zinc" className="max-w-[120px]">
                <span className="truncate font-mono">{net.names.join(', ') || 'no iface'}</span>
              </Badge>
            )}
          </div>
          {snapshot ? (
            <>
              <div className="mt-4 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs text-zinc-500">
                    <ArrowDown className="size-3.5 text-cyan-400" />
                    RX
                  </span>
                  <span className="mono text-lg font-semibold tracking-tight text-cyan-300">{formatRate(net.rx)}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs text-zinc-500">
                    <ArrowUp className="size-3.5 text-amber-400" />
                    TX
                  </span>
                  <span className="mono text-lg font-semibold tracking-tight text-amber-300">{formatRate(net.tx)}</span>
                </div>
              </div>
              <div className="mt-auto pt-3">
                <div className="divider mb-2.5" />
                <div className="flex items-center justify-between gap-2 font-mono text-[11px] text-zinc-500">
                  <span className="truncate">↓ {formatBytes(net.rxTotal)}</span>
                  <span className="truncate">↑ {formatBytes(net.txTotal)}</span>
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="mt-4 space-y-3">
                <Skeleton className="h-5 w-full" />
                <Skeleton className="h-5 w-3/4" />
              </div>
              <div className="mt-auto pt-3">
                <Skeleton className="h-4 w-2/3" />
              </div>
            </>
          )}
        </Card>
      </section>

      {/* Quick stats strip */}
      <section aria-label="Quick stats" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <QuickStat
          to="/containers"
          icon={Boxes}
          tone="emerald"
          label="Running containers"
          value={containers ? String(running.length) : '—'}
          hint={containers ? `Docker ${dockerRunning} · Podman ${podmanRunning}` : 'Loading…'}
        />
        <QuickStat
          to="/updates"
          icon={RefreshCw}
          tone={pendingUpdates > 0 ? 'amber' : 'emerald'}
          label="Pending updates"
          value={updates ? String(pendingUpdates) : '—'}
          hint={
            updates
              ? pendingUpdates > 0
                ? `Container images behind${hostPending > 0 ? ` · ${hostPending} host pkgs` : ''}`
                : hostPending > 0
                  ? `Containers current · ${hostPending} host pkgs`
                  : 'Everything up to date'
              : 'Loading…'
          }
          highlight={pendingUpdates > 0}
        />
        <QuickStat
          to="/alerts"
          icon={BellRing}
          tone={activeAlerts > 0 ? 'rose' : 'emerald'}
          label="Active alerts"
          value={String(activeAlerts)}
          hint={
            activeAlerts > 0
              ? `${alerts?.events?.length ?? activeAlerts} event${(alerts?.events?.length ?? activeAlerts) === 1 ? '' : 's'} recorded`
              : 'All systems clear'
          }
          highlight={activeAlerts > 0}
        />
        <QuickStat
          to="/tailscale"
          icon={ShieldCheck}
          tone={tailscale?.backend_state === 'Running' ? 'cyan' : 'zinc'}
          label="Tailnet peers"
          value={tailscale?.backend_state === 'Running' ? `${onlinePeers}/${totalPeers}` : '—'}
          hint={
            tailscale?.backend_state === 'Running'
              ? `${onlinePeers} online of ${totalPeers} peers`
              : notInstalled
                ? 'Tailscale not installed'
                : 'Tailscale not connected'
          }
        />
      </section>

      {/* History charts */}
      <Card className="p-5">
        <SectionTitle
          title="Resource history"
          description="CPU load, memory pressure and network throughput over time"
          icon={Activity}
          actions={
            <div className="flex items-center gap-2">
              <div className="inline-flex rounded-lg border border-white/10 bg-black/30 p-0.5">
                {RANGES.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setRange(r)}
                    className={classNames(
                      'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                      range === r ? 'bg-white/[0.1] text-white shadow-sm' : 'text-zinc-400 hover:text-zinc-200',
                    )}
                  >
                    {r}
                  </button>
                ))}
              </div>
              <IconButton
                label="Refresh history"
                icon={RefreshCw}
                loading={historyLoading}
                onClick={() => void loadHistory(range)}
              />
            </div>
          }
        />

        {historyError && (
          <Notice tone="rose" className="mt-4">
            Could not load history: {historyError}
          </Notice>
        )}

        <div className="mt-5 grid gap-6 xl:grid-cols-2">
          <div className="min-w-0 rounded-xl border border-white/[0.06] bg-black/20 p-4">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">CPU &amp; Memory</h3>
              <span className="font-mono text-[10px] text-zinc-600">{points.length} points</span>
            </div>
            {historyLoading && points.length === 0 ? (
              <Skeleton className="h-[220px] w-full" />
            ) : (
              <LineChart
                series={[
                  { name: 'CPU %', color: '#34d399', values: cpuSeries },
                  { name: 'Memory %', color: '#22d3ee', values: memSeries },
                ]}
                timestamps={timestamps}
                yMin={0}
                yMax={100}
                height={220}
                formatValue={(v) => `${v.toFixed(1)}%`}
                formatTick={(v) => `${v.toFixed(0)}%`}
                formatTime={formatChartTime}
                emptyTitle="No history collected yet"
                emptyHint="Points are recorded continuously — live samples will begin charting shortly."
              />
            )}
          </div>

          <div className="min-w-0 rounded-xl border border-white/[0.06] bg-black/20 p-4">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Network throughput</h3>
              <span className="font-mono text-[10px] text-zinc-600">RX / TX per second</span>
            </div>
            {historyLoading && points.length === 0 ? (
              <Skeleton className="h-[220px] w-full" />
            ) : (
              <LineChart
                series={[
                  { name: 'RX', color: '#22d3ee', values: rxSeries },
                  { name: 'TX', color: '#f59e0b', values: txSeries },
                ]}
                timestamps={timestamps}
                yMin={0}
                yMax="auto"
                height={220}
                formatValue={(v) => formatRate(v)}
                formatTick={(v) => formatBytes(v, 0) + '/s'}
                formatTime={formatChartTime}
                emptyTitle="No network samples yet"
                emptyHint="RX and TX throughput will chart as telemetry arrives."
              />
            )}
          </div>
        </div>
      </Card>

      {/* Bookmarks launcher */}
      <section aria-label="Service bookmarks">
        <Card className="p-5">
          <SectionTitle
            title="Service launcher"
            description="One-click access to your self-hosted services with live health checks"
            icon={BookmarkIcon}
            actions={
              <>
                <IconButton
                  label="Refresh bookmarks"
                  icon={RefreshCw}
                  loading={bookmarksLoading && !bookmarks}
                  onClick={() => void loadBookmarks()}
                />
                <Button variant="primary" size="sm" icon={Plus} onClick={openAddBookmark}>
                  Add Bookmark
                </Button>
              </>
            }
          />

          {bookmarkCategories.length > 1 && (
            <div className="mt-4 flex flex-wrap gap-1.5">
              {['All', ...bookmarkCategories].map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setBookmarkCategory(cat)}
                  className={classNames(
                    'rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                    activeCategory === cat
                      ? 'border-emerald-500/35 bg-emerald-500/12 text-emerald-200'
                      : 'border-white/10 bg-white/[0.02] text-zinc-400 hover:border-white/20 hover:text-zinc-200',
                  )}
                >
                  {cat}
                </button>
              ))}
            </div>
          )}

          {bookmarksError && !bookmarks && (
            <Notice tone="rose" className="mt-4">
              Could not load bookmarks: {bookmarksError}
            </Notice>
          )}

          <div className="mt-5">
            {bookmarksLoading && !bookmarks ? (
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                {Array.from({ length: 4 }).map((_, i) => (
                  <Skeleton key={i} className="h-[138px] w-full rounded-xl" />
                ))}
              </div>
            ) : visibleBookmarks.length === 0 ? (
              <EmptyState
                icon={Globe}
                title={bookmarks && bookmarks.length > 0 ? 'No bookmarks in this category' : 'No bookmarks yet'}
                description="Add links to Jellyfin, Home Assistant, Pi-hole, routers and anything else you self-host. DSD will probe them for uptime and latency."
                action={
                  <Button variant="primary" size="sm" icon={Plus} onClick={openAddBookmark}>
                    Add your first bookmark
                  </Button>
                }
              />
            ) : (
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                {visibleBookmarks.map((bm) => {
                  const isUp = bm.status === 'up';
                  const isDown = bm.status === 'down';
                  return (
                    <div
                      key={bm.id}
                      className={classNames(
                        'card card-hover group relative flex flex-col p-4',
                        isDown && 'border-rose-500/20',
                      )}
                    >
                      <a
                        href={bm.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex min-w-0 items-start gap-3 after:absolute after:inset-0 after:rounded-xl after:content-['']"
                        title={`Open ${bm.name}`}
                      >
                        <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-white/10 bg-white/[0.04] text-zinc-300">
                          <BookmarkIconView icon={bm.icon} />
                        </div>
                        <div className="min-w-0 flex-1 pr-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-sm font-semibold text-zinc-100 group-hover:text-white">
                              {bm.name}
                            </span>
                            <ExternalLink className="size-3 shrink-0 text-zinc-600 opacity-0 transition-opacity group-hover:opacity-100" />
                          </div>
                          <p className="mt-0.5 truncate font-mono text-[11px] text-zinc-500" title={bm.url}>
                            {bm.url.replace(/^https?:\/\//, '')}
                          </p>
                        </div>
                      </a>

                      <div className="mt-3 flex items-center justify-between gap-2 text-[11px]">
                        <span className="flex items-center gap-1.5">
                          <StatusDot status={isUp ? 'up' : isDown ? 'down' : 'unknown'} pulse={isUp} />
                          <span
                            className={classNames(
                              'font-medium capitalize',
                              isUp ? 'text-emerald-300' : isDown ? 'text-rose-300' : 'text-zinc-500',
                            )}
                          >
                            {bm.status === 'up' ? 'Online' : bm.status === 'down' ? 'Offline' : 'Unknown'}
                          </span>
                        </span>
                        {bm.check_enabled ? (
                          <span className="font-mono text-zinc-500 tnum">
                            {bm.latency_ms !== null && bm.latency_ms !== undefined ? `${bm.latency_ms} ms` : '—'}
                          </span>
                        ) : (
                          <span className="text-zinc-600">checks off</span>
                        )}
                      </div>

                      <div className="mt-3 flex items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="truncate rounded-md border border-white/10 bg-white/[0.03] px-1.5 py-0.5 text-[10px] font-medium text-zinc-400">
                            {bm.category || 'General'}
                          </span>
                          <span
                            className={classNames(
                              'truncate font-mono text-[10px] tnum',
                              bm.uptime_24h !== null && bm.uptime_24h !== undefined
                                ? 'text-zinc-500'
                                : 'text-zinc-600',
                            )}
                            title="24 hour uptime"
                          >
                            {formatUptimePct(bm.uptime_24h)} 24h
                          </span>
                        </div>
                        <div className="relative z-10 flex shrink-0 items-center gap-0.5 opacity-70 transition-opacity group-hover:opacity-100">
                          <IconButton
                            label={`Edit ${bm.name}`}
                            icon={Pencil}
                            onClick={() => {
                              setEditingBookmark(bm);
                              setBookmarkModalOpen(true);
                            }}
                            className="size-7"
                          />
                          <IconButton
                            label={`Delete ${bm.name}`}
                            icon={Trash2}
                            tone="danger"
                            onClick={() => void deleteBookmark(bm)}
                            className="size-7"
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </Card>
      </section>

      <footer className="flex flex-wrap items-center justify-between gap-2 pb-2 text-[11px] text-zinc-600">
        <span>
          DSD — Dank Server Dashboard <span className="font-mono">v{APP_VERSION}</span>
        </span>
        <span className="flex items-center gap-1.5">
          <Activity className="size-3" />
          Telemetry refreshes every 2s over WebSocket
        </span>
      </footer>

      {bookmarkModalOpen && (
        <BookmarkModal
          key={editingBookmark ? `edit-${editingBookmark.id}` : 'add'}
          open={bookmarkModalOpen}
          bookmark={editingBookmark}
          onClose={() => {
            setBookmarkModalOpen(false);
            setEditingBookmark(null);
          }}
          onSaved={() => void loadBookmarks(true)}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */

function QuickStat({
  to,
  icon: Icon,
  tone,
  label,
  value,
  hint,
  highlight = false,
}: {
  to: string;
  icon: typeof Boxes;
  tone: 'emerald' | 'amber' | 'rose' | 'cyan' | 'zinc';
  label: string;
  value: string;
  hint: string;
  highlight?: boolean;
}) {
  const toneBox = {
    emerald: 'border-emerald-500/20 bg-emerald-500/10 text-emerald-300',
    amber: 'border-amber-500/20 bg-amber-500/10 text-amber-300',
    rose: 'border-rose-500/20 bg-rose-500/10 text-rose-300',
    cyan: 'border-cyan-500/20 bg-cyan-500/10 text-cyan-300',
    zinc: 'border-white/10 bg-white/[0.04] text-zinc-400',
  }[tone];
  return (
    <Link
      to={to}
      className={classNames(
        'card card-hover group flex items-center gap-3.5 px-4 py-3.5',
        highlight && tone === 'rose' && 'border-rose-500/20',
        highlight && tone === 'amber' && 'border-amber-500/20',
      )}
    >
      <div className={classNames('flex size-10 shrink-0 items-center justify-center rounded-xl border', toneBox)}>
        <Icon className="size-[18px]" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">{label}</p>
        <div className="mt-0.5 flex items-baseline gap-2">
          <span className="mono text-xl font-semibold leading-none text-white tnum">{value}</span>
          <span className="truncate text-[11px] text-zinc-500">{hint}</span>
        </div>
      </div>
      <ArrowRight className="size-4 shrink-0 text-zinc-600 transition-transform group-hover:translate-x-0.5 group-hover:text-zinc-300" />
    </Link>
  );
}

function BookmarkIconView({ icon }: { icon: string }) {
  const trimmed = (icon ?? '').trim();
  if (trimmed && /^https?:\/\//i.test(trimmed)) {
    return (
      <img
        src={trimmed}
        alt=""
        className="size-6 rounded object-cover"
        onError={(e) => {
          e.currentTarget.style.display = 'none';
        }}
      />
    );
  }
  if (trimmed) {
    return <span className="text-lg leading-none">{trimmed.length <= 4 ? trimmed : trimmed.slice(0, 1).toUpperCase()}</span>;
  }
  return <Globe className="size-5" />;
}
