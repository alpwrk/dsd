import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  BellRing,
  Boxes,
  Cpu,
  ExternalLink,
  Globe,
  HardDrive,
  MemoryStick,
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
  pctTone,
  toPercent,
} from '../lib/format';
import { formatUptimePct, isContainerRunning } from '../lib/container';
import type {
  Bookmark,
  ContainerInfo,
  HardwareSpecs,
  HistoryPoint,
  HistoryRange,
  SystemSnapshot,
  UpdatesResponse,
} from '../types';
import { useTelemetry } from '../contexts/TelemetryContext';
import { useStatus } from '../contexts/StatusContext';
import { LineChart, Meter } from '../components/charts';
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
import { TailscaleIcon } from '../components/BrandIcons';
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

  /* ----------------------------- hardware ---------------------------- */
  const [hardware, setHardware] = useState<HardwareSpecs | null>(null);
  const [hardwareError, setHardwareError] = useState<string | null>(null);

  const loadHardware = useCallback(async () => {
    try {
      const res = await api<HardwareSpecs>('/api/system/hardware');
      setHardware(res);
      setHardwareError(null);
    } catch (err) {
      setHardwareError(getErrorMessage(err));
    }
  }, []);

  useEffect(() => {
    void loadHardware();
  }, [loadHardware]);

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
        actions={
          <Button variant="secondary" icon={RefreshCw} loading={refreshing} onClick={() => void refreshAll()}>
            Refresh
          </Button>
        }
      />

      {/* Tailscale onboarding banner */}
      {showTailscaleBanner && tailscale && (
        <section className="card p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <TailscaleIcon className="size-6 shrink-0 text-neutral-300" />
              <h2 className="text-base font-medium text-white">
                {notInstalled
                  ? 'Tailscale not installed'
                  : tailscale.backend_state === 'NeedsLogin'
                    ? 'Sign in to Tailscale'
                    : 'Tailscale not connected'}
              </h2>
              <Badge tone="amber" dot>
                {notInstalled ? 'Not installed' : tailscale.backend_state === 'NeedsLogin' ? 'Needs login' : 'Stopped'}
              </Badge>
            </div>
            <Link to="/tailscale" className={buttonClasses('primary', 'md')}>
              {notInstalled ? 'Install Tailscale' : 'Open Tailscale setup'}
              <ArrowRight className="size-4" />
            </Link>
          </div>
        </section>
      )}

      {/* Live metric cards */}
      <section aria-label="Live system metrics" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {/* CPU */}
        <Card className="flex flex-col p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Cpu className="size-3.5 text-neutral-400" />
              <span className="text-xs font-medium tracking-normal text-neutral-400">CPU</span>
            </div>
            {snapshot && (
              <Badge tone="zinc">
                {snapshot.cpu_cores?.length ?? 0} cores
              </Badge>
            )}
          </div>
          <div className="mt-3 flex items-baseline gap-1">
            {snapshot ? (
              <>
                <span className="mono text-2xl font-semibold text-[#f1f3f7]">{cpuPct.toFixed(1)}</span>
                <span className="text-sm text-neutral-500">%</span>
              </>
            ) : (
              <Skeleton className="h-8 w-24" />
            )}
          </div>
          <p className="mt-1 truncate font-mono text-[11px] text-neutral-500" title="1 / 5 / 15 minute load average">
            {snapshot ? `Load ${(snapshot.load_avg ?? []).slice(0, 3).map((n) => n.toFixed(2)).join(' · ')}` : '\u00a0'}
          </p>
          <div className="mt-2.5">
            <Meter value={cpuPct} color={TONE_METER[pctTone(cpuPct)]} />
          </div>
        </Card>

        {/* Memory */}
        <Card className="flex flex-col p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <MemoryStick className="size-3.5 text-neutral-400" />
              <span className="text-xs font-medium tracking-normal text-neutral-400">Memory</span>
            </div>
            {snapshot && <Badge tone={pctTone(memPct) === 'emerald' ? 'cyan' : pctTone(memPct)}>{formatPct(memPct, 0)}</Badge>}
          </div>
          <div className="mt-3 flex items-baseline gap-1.5">
            {snapshot ? (
              <>
                <span className="mono text-2xl font-semibold text-[#f1f3f7]">
                  {formatBytes(snapshot.mem_used_bytes, 1)}
                </span>
                <span className="text-xs text-neutral-500">/ {formatBytes(snapshot.mem_total_bytes, 1)}</span>
              </>
            ) : (
              <Skeleton className="h-8 w-32" />
            )}
          </div>
          <p className="mt-1 truncate font-mono text-[11px] text-neutral-500">
            {snapshot
              ? snapshot.swap_total_bytes > 0
                ? `Swap ${formatBytes(snapshot.swap_used_bytes)} / ${formatBytes(snapshot.swap_total_bytes)} (${swapPct.toFixed(0)}%)`
                : 'Swap not configured'
              : '\u00a0'}
          </p>
          <div className="mt-2.5">
            <Meter value={memPct} color={TONE_METER[pctTone(memPct)]} />
          </div>
        </Card>

        {/* Storage */}
        <Card className="flex flex-col p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <HardDrive className="size-3.5 text-neutral-400" />
              <span className="text-xs font-medium tracking-normal text-neutral-400">Storage</span>
            </div>
            {primaryDisk && <Badge tone="zinc">{primaryDisk.fs}</Badge>}
          </div>
          <div className="mt-3 flex items-baseline gap-1.5">
            {snapshot ? (
              primaryDisk ? (
                <>
                  <span className="mono text-2xl font-semibold text-[#f1f3f7]">
                    {primaryDiskPct.toFixed(0)}
                  </span>
                  <span className="text-sm text-neutral-500">%</span>
                  <span className="ml-1 truncate text-xs text-neutral-500">
                    {formatBytes(primaryDisk.used_bytes)} / {formatBytes(primaryDisk.total_bytes)}
                  </span>
                </>
              ) : (
                <span className="text-sm text-neutral-500">No disks reported</span>
              )
            ) : (
              <Skeleton className="h-8 w-24" />
            )}
          </div>
          <p className="mt-1 truncate font-mono text-[11px] text-neutral-500">
            {primaryDisk ? `${primaryDisk.mount} · ${primaryDisk.name}` : '\u00a0'}
          </p>
          <div className="mt-2.5">
            <Meter value={primaryDiskPct} color={TONE_METER[pctTone(primaryDiskPct)]} />
          </div>
          <div className="mt-auto space-y-1.5 pt-2.5">
            {disks.slice(primaryDisk ? 1 : 0, primaryDisk ? 3 : 2).map((d) => {
              const pct = toPercent(d.used_bytes, d.total_bytes);
              return (
                <div key={`${d.name}-${d.mount}`} className="flex items-center gap-2 text-[11px]">
                  <span className="w-12 shrink-0 truncate font-mono text-neutral-400" title={d.mount}>
                    {d.mount}
                  </span>
                  <div className="min-w-0 flex-1">
                    <Meter value={pct} color={TONE_METER[pctTone(pct)]} className="h-1" />
                  </div>
                  <span className="w-9 shrink-0 text-right font-mono text-neutral-500 tnum">{pct.toFixed(0)}%</span>
                </div>
              );
            })}
            {disks.length === 0 && snapshot && (
              <span className="text-[11px] text-neutral-600">No filesystem data</span>
            )}
          </div>
        </Card>

        {/* Network */}
        <Card className="flex flex-col p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Activity className="size-3.5 text-neutral-400" />
              <span className="text-xs font-medium tracking-normal text-neutral-400">Network</span>
            </div>
            {snapshot && (
              <Badge tone="zinc" className="max-w-[120px]">
                <span className="truncate font-mono">{net.names.join(', ') || 'no iface'}</span>
              </Badge>
            )}
          </div>
          {snapshot ? (
            <>
              <div className="mt-3 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs text-neutral-500">
                    <ArrowDown className="size-3.5 text-[#8b9bff]" />
                    RX
                  </span>
                  <span className="mono text-base font-semibold text-[#f1f3f7]">{formatRate(net.rx)}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs text-neutral-500">
                    <ArrowUp className="size-3.5 text-neutral-400" />
                    TX
                  </span>
                  <span className="mono text-base font-semibold text-neutral-300">{formatRate(net.tx)}</span>
                </div>
              </div>
              <div className="mt-auto pt-2.5">
                <div className="divider mb-2" />
                <div className="flex items-center justify-between gap-2 font-mono text-[11px] text-neutral-500">
                  <span className="truncate">↓ {formatBytes(net.rxTotal)}</span>
                  <span className="truncate">↑ {formatBytes(net.txTotal)}</span>
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="mt-3 space-y-2.5">
                <Skeleton className="h-5 w-full" />
                <Skeleton className="h-5 w-3/4" />
              </div>
              <div className="mt-auto pt-2.5">
                <Skeleton className="h-4 w-2/3" />
              </div>
            </>
          )}
        </Card>
      </section>

      {/* Hardware */}
      <Card className="p-5">
        <SectionTitle title="Hardware" />
        {!hardware && !hardwareError ? (
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-14 w-full" />
            ))}
          </div>
        ) : hardwareError && !hardware ? (
          <Notice tone="rose" className="mt-4">
            Could not load hardware details: {hardwareError}
          </Notice>
        ) : hardware ? (
          <dl className="mt-4 grid gap-x-8 gap-y-4 sm:grid-cols-2">
            <HardwareRow label="Processor">
              <p className="text-sm font-medium text-zinc-100">{hardware.cpu_model || '—'}</p>
              <p className="mt-0.5 text-xs text-zinc-500 tnum">
                {[
                  hardware.cpu_arch || null,
                  `${hardware.physical_cores} core${hardware.physical_cores === 1 ? '' : 's'}`,
                  `${hardware.logical_cores} thread${hardware.logical_cores === 1 ? '' : 's'}`,
                  formatClock(hardware.cpu_mhz),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </HardwareRow>

            <HardwareRow label="Memory">
              <p className="text-sm font-medium text-zinc-100 tnum">{formatBytes(hardware.memory_total_bytes)}</p>
              <p className="mt-0.5 text-xs text-zinc-500 tnum">
                {[
                  hardware.memory_type || null,
                  hardware.memory_speed_mts ? `${hardware.memory_speed_mts} MT/s` : null,
                  hardware.swap_total_bytes > 0 ? `Swap ${formatBytes(hardware.swap_total_bytes)}` : 'No swap',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </HardwareRow>

            <HardwareRow label="System">
              <p className="text-sm font-medium text-zinc-100">
                {[hardware.board_vendor, hardware.board_name].filter(Boolean).join(' ') || '—'}
              </p>
              {hardware.bios_version && (
                <p className="mt-0.5 text-xs text-zinc-500">BIOS {hardware.bios_version}</p>
              )}
            </HardwareRow>

            <HardwareRow label="Operating system">
              <p className="text-sm font-medium text-zinc-100">{hardware.os_name || '—'}</p>
              {hardware.kernel && <p className="mt-0.5 font-mono text-xs text-zinc-500">{hardware.kernel}</p>}
            </HardwareRow>

            <HardwareRow label="Graphics">
              {hardware.gpus?.length ? (
                <ul className="space-y-1">
                  {hardware.gpus.map((gpu) => (
                    <li key={gpu} className="text-sm text-zinc-200">
                      {gpu}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-zinc-500">None reported</p>
              )}
            </HardwareRow>

            <HardwareRow label="Storage">
              {hardware.disks?.length ? (
                <ul className="space-y-1.5">
                  {hardware.disks.map((disk) => (
                    <li key={`${disk.name}-${disk.model ?? ''}`} className="text-sm text-zinc-200">
                      <span className="font-medium">{disk.model || disk.name}</span>
                      <span className="mt-0.5 block text-xs text-zinc-500 tnum">
                        {[
                          formatBytes(disk.size_bytes),
                          disk.kind || null,
                          disk.transport && disk.transport.toLowerCase() !== (disk.kind ?? '').toLowerCase()
                            ? disk.transport.toUpperCase()
                            : null,
                          disk.model && disk.name ? disk.name : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-zinc-500">None reported</p>
              )}
            </HardwareRow>

            <HardwareRow label="Network adapters">
              {hardware.nics?.length ? (
                <ul className="space-y-1.5">
                  {hardware.nics.map((nic) => (
                    <li key={nic.name} className="text-sm text-zinc-200">
                      <span className="font-medium">{nic.name}</span>
                      <span className="mt-0.5 block font-mono text-xs text-zinc-500 tnum">
                        {[
                          formatLinkSpeed(nic.speed_mbps),
                          nic.mac || null,
                          nic.state || null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-zinc-500">None reported</p>
              )}
            </HardwareRow>
          </dl>
        ) : null}
      </Card>

      {/* Quick stats strip */}
      <section aria-label="Quick stats" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <QuickStat
          to="/containers"
          icon={Boxes}
          label="Running containers"
          value={containers ? String(running.length) : '—'}
          hint={containers ? `Docker ${dockerRunning} · Podman ${podmanRunning}` : 'Loading…'}
        />
        <QuickStat
          to="/updates"
          icon={RefreshCw}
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
        />
        <QuickStat
          to="/alerts"
          icon={BellRing}
          label="Active alerts"
          value={String(activeAlerts)}
          hint={
            activeAlerts > 0
              ? `${alerts?.events?.length ?? activeAlerts} event${(alerts?.events?.length ?? activeAlerts) === 1 ? '' : 's'} recorded`
              : 'All systems clear'
          }
        />
        <QuickStat
          to="/tailscale"
          icon={ShieldCheck}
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
          actions={
            <div className="flex items-center gap-2">
              <div className="inline-flex rounded-lg border border-white/10 bg-black/30 p-0.5">
                {RANGES.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setRange(r)}
                    className={classNames(
                      'rounded-md px-2.5 py-1 text-xs font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]',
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
              <h3 className="text-xs font-medium tracking-normal text-zinc-400">CPU &amp; Memory</h3>
              <span className="font-mono text-[10px] text-zinc-600">{points.length} points</span>
            </div>
            {historyLoading && points.length === 0 ? (
              <Skeleton className="h-[220px] w-full" />
            ) : (
              <LineChart
                series={[
                  { name: 'CPU %', color: '#5b72f5', values: cpuSeries },
                  { name: 'Memory %', color: '#8b95a5', values: memSeries },
                ]}
                timestamps={timestamps}
                yMin={0}
                yMax={100}
                height={220}
                formatValue={(v) => `${v.toFixed(1)}%`}
                formatTick={(v) => `${v.toFixed(0)}%`}
                formatTime={formatChartTime}
                emptyTitle="No history collected yet"
              />
            )}
          </div>

          <div className="min-w-0 rounded-xl border border-white/[0.06] bg-black/20 p-4">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-medium tracking-normal text-zinc-400">Network throughput</h3>
              <span className="font-mono text-[10px] text-zinc-600">RX / TX per second</span>
            </div>
            {historyLoading && points.length === 0 ? (
              <Skeleton className="h-[220px] w-full" />
            ) : (
              <LineChart
                series={[
                  { name: 'RX', color: '#5b72f5', values: rxSeries },
                  { name: 'TX', color: '#8b95a5', values: txSeries },
                ]}
                timestamps={timestamps}
                yMin={0}
                yMax="auto"
                height={220}
                formatValue={(v) => formatRate(v)}
                formatTick={(v) => formatBytes(v, 0) + '/s'}
                formatTime={formatChartTime}
                emptyTitle="No network samples yet"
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
                    'rounded-full border px-3 py-1 text-xs font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]',
                    activeCategory === cat
                      ? 'border-white/[0.15] bg-[#191a1d] text-[#f1f3f7]'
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
                  <Skeleton key={i} className="h-36 w-full rounded-xl" />
                ))}
              </div>
            ) : visibleBookmarks.length === 0 ? (
              <EmptyState
                icon={Globe}
                title={bookmarks && bookmarks.length > 0 ? 'No bookmarks in this category' : 'No bookmarks yet'}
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
                      className="card card-hover group relative flex flex-col p-4"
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
                            <ExternalLink className="size-3 shrink-0 text-zinc-600 opacity-0 transition-opacity duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:opacity-100" />
                          </div>
                          <p className="mt-0.5 truncate font-mono text-[11px] text-zinc-500" title={bm.url}>
                            {bm.url.replace(/^https?:\/\//, '')}
                          </p>
                        </div>
                      </a>

                      <div className="mt-3 flex items-center justify-between gap-2 text-[11px]">
                        <span className="flex items-center gap-1.5">
                          <StatusDot status={isUp ? 'up' : isDown ? 'down' : 'unknown'} />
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
                        <div className="relative z-10 flex shrink-0 items-center gap-0.5 opacity-70 transition-opacity duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:opacity-100">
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

function formatClock(mhz: number | null | undefined): string | null {
  if (!mhz || mhz <= 0) return null;
  return mhz >= 1000 ? `${(mhz / 1000).toFixed(2)} GHz` : `${Math.round(mhz)} MHz`;
}

function formatLinkSpeed(mbps: number | null | undefined): string | null {
  if (mbps === null || mbps === undefined || mbps <= 0) return null;
  return mbps >= 1000 ? `${mbps % 1000 === 0 ? mbps / 1000 : (mbps / 1000).toFixed(1)} Gbps` : `${mbps} Mbps`;
}

function HardwareRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-zinc-500">{label}</dt>
      <dd className="mt-1 min-w-0">{children}</dd>
    </div>
  );
}

function QuickStat({
  to,
  icon: Icon,
  label,
  value,
  hint,
}: {
  to: string;
  icon: typeof Boxes;
  label: string;
  value: string;
  hint: string;
}) {
  return (
    <Link
      to={to}
      className="card card-hover group flex items-center gap-3 px-4 py-3"
    >
      <Icon className="size-4 shrink-0 text-neutral-400" />
      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium text-neutral-400">{label}</p>
        <div className="mt-0.5 flex items-baseline gap-2">
          <span className="mono text-lg font-medium leading-none text-[#f1f3f7] tnum">{value}</span>
          <span className="truncate text-[11px] text-neutral-500">{hint}</span>
        </div>
      </div>
      <ArrowRight className="size-3.5 shrink-0 text-neutral-600 transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:text-neutral-300" />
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
