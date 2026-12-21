import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  Box,
  Cpu,
  Download,
  Eye,
  EyeOff,
  FolderOpen,
  HardDrive,
  HeartPulse,
  Layers,
  Network,
  Pencil,
  Play,
  RefreshCw,
  RotateCw,
  ScrollText,
  Search,
  Square,
  Terminal,
  Trash2,
  Zap,
} from 'lucide-react';
import { api, getErrorMessage } from '../lib/api';
import { classNames, formatBytes, shortId } from '../lib/format';
import { containerStateLabel, containerStateTone, exitCodeLabel, formatCpuPct, healthTone, usageTextTone } from '../lib/container';
import type {
  ContainerAction,
  ContainerInfo,
  ContainerInspect,
  ContainerStats,
  ContainerTop,
} from '../types';
import {
  Badge,
  Button,
  CopyButton,
  Drawer,
  EngineBadge,
  Field,
  IconButton,
  Notice,
  Spinner,
  Tabs,
} from './ui';
import { useConfirm } from './Confirm';
import { useToast } from './Toast';

type InspectTab = 'overview' | 'env' | 'mounts' | 'networks' | 'health' | 'json';

function formatNs(ns: number): string {
  if (!ns || ns <= 0) return '—';
  const secs = ns / 1_000_000_000;
  if (secs >= 60) return `${(secs / 60).toFixed(secs % 60 === 0 ? 0 : 1)}m`;
  return `${secs}s`;
}

export function ContainerInspectDrawer({
  container,
  initialStats,
  onClose,
  onAction,
  onLogs,
  onChanged,
}: {
  container: ContainerInfo;
  initialStats?: ContainerStats;
  onClose: () => void;
  onAction: (c: ContainerInfo, action: ContainerAction) => void;
  onLogs: (c: ContainerInfo) => void;
  onChanged: () => void;
}) {
  const navigate = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();

  const [tab, setTab] = useState<InspectTab>('overview');
  const [inspect, setInspect] = useState<ContainerInspect | null>(null);
  const [stats, setStats] = useState<ContainerStats | null>(initialStats ?? null);
  const [top, setTop] = useState<ContainerTop | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyOp, setBusyOp] = useState<string | null>(null);

  // Env search & reveal
  const [envQuery, setEnvQuery] = useState('');
  const [revealEnv, setRevealEnv] = useState(false);
  const [revealedKeys, setRevealedKeys] = useState<Set<string>>(() => new Set());

  // Rename state
  const [renaming, setRenaming] = useState(false);
  const [newName, setNewName] = useState(container.name);

  // Resource limits edit + dirty tracking
  const [memMb, setMemMb] = useState('');
  const [cpus, setCpus] = useState('');
  const [restartPolicy, setRestartPolicy] = useState('unless-stopped');
  const [initialResources, setInitialResources] = useState({ memMb: '', cpus: '', restartPolicy: 'unless-stopped' });

  const base = `/api/containers/${encodeURIComponent(container.runtime_id)}/${encodeURIComponent(container.id)}`;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api<ContainerInspect>(`${base}/inspect`);
      setInspect(data);
      setNewName(data.name);
      const initMem = data.memory_limit_bytes > 0 ? String(Math.round(data.memory_limit_bytes / (1024 * 1024))) : '';
      const initCpus = data.nano_cpus > 0 ? String(+(data.nano_cpus / 1_000_000_000).toFixed(2)) : '';
      const initRp = data.restart_policy || 'no';
      setMemMb(initMem);
      setCpus(initCpus);
      setRestartPolicy(initRp);
      setInitialResources({ memMb: initMem, cpus: initCpus, restartPolicy: initRp });
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [base]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!inspect?.running) return;
    let cancelled = false;
    const fetchStats = () => {
      api<ContainerStats>(`${base}/stats`)
        .then((s) => { if (!cancelled) setStats(s); })
        .catch(() => {});
    };
    fetchStats();
    const id = window.setInterval(fetchStats, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [base, inspect?.running]);

  useEffect(() => {
    if (tab !== 'health' || !inspect?.running) return;
    let cancelled = false;
    api<ContainerTop>(`${base}/top`)
      .then((t) => { if (!cancelled) setTop(t); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [tab, base, inspect?.running]);

  const handleRename = async () => {
    const trimmed = newName.trim();
    if (!trimmed || trimmed === inspect?.name) {
      setRenaming(false);
      return;
    }
    setBusyOp('rename');
    try {
      await api(`${base}/rename`, { method: 'POST', body: { name: trimmed } });
      toast.success(`Renamed to ${trimmed}`);
      setRenaming(false);
      onChanged();
      await load();
    } catch (err) {
      toast.error('Rename failed', getErrorMessage(err));
    } finally {
      setBusyOp(null);
    }
  };

  const handlePull = async () => {
    setBusyOp('pull');
    try {
      await api(`${base}/pull`, { method: 'POST' });
      toast.success(`Pulled latest ${container.image}`);
      onChanged();
    } catch (err) {
      toast.error('Pull failed', getErrorMessage(err));
    } finally {
      setBusyOp(null);
    }
  };

  const handleRecreate = async () => {
    const ok = await confirm({
      title: `Recreate "${container.name}"?`,
      description: 'Pulls the latest image tag, stops the container, creates a replacement with identical config, mounts, ports and networks, and rolls back automatically on failure.',
      confirmLabel: 'Pull & Recreate',
    });
    if (!ok) return;
    setBusyOp('recreate');
    try {
      await api(`${base}/recreate`, { method: 'POST', body: { pull: true } });
      toast.success(`Recreated ${container.name}`, 'Running latest image');
      onChanged();
      onClose();
    } catch (err) {
      toast.error('Recreate failed', getErrorMessage(err));
    } finally {
      setBusyOp(null);
    }
  };

  const handleUpdateResources = async () => {
    setBusyOp('update');
    try {
      const body: Record<string, unknown> = { restart_policy: restartPolicy };
      if (memMb.trim() !== '') {
        const mb = Number(memMb);
        if (!Number.isFinite(mb) || mb < 0) {
          toast.error('Memory limit must be 0 or a positive number (MB)');
          setBusyOp(null);
          return;
        }
        body.memory_limit_bytes = Math.round(mb * 1024 * 1024);
      }
      if (cpus.trim() !== '') {
        const c = Number(cpus);
        if (!Number.isFinite(c) || c < 0) {
          toast.error('CPU limit must be 0 or a positive number');
          setBusyOp(null);
          return;
        }
        body.nano_cpus = Math.round(c * 1_000_000_000);
      }
      await api(`${base}/update`, { method: 'POST', body });
      toast.success('Updated container limits');
      onChanged();
      await load();
    } catch (err) {
      toast.error('Update failed', getErrorMessage(err));
    } finally {
      setBusyOp(null);
    }
  };

  const filteredEnv = useMemo(() => {
    const q = envQuery.trim().toLowerCase();
    const list = inspect?.env ?? [];
    if (!q) return list;
    return list.filter(([k, v]) => k.toLowerCase().includes(q) || v.toLowerCase().includes(q));
  }, [inspect?.env, envQuery]);

  const rawJson = useMemo(() => (inspect ? JSON.stringify(inspect.raw, null, 2) : ''), [inspect]);
  const envAsText = useMemo(() => (inspect ? inspect.env.map(([k, v]) => `${k}=${v}`).join('\n') : ''), [inspect]);

  const openFiles = (path = '/') => {
    navigate(`/files?${new URLSearchParams({ runtime_id: container.runtime_id, container_id: container.id, path })}`);
  };

  const openShell = () => {
    navigate(`/terminal?mode=container&runtime_id=${encodeURIComponent(container.runtime_id)}&container_id=${encodeURIComponent(container.id)}&name=${encodeURIComponent(container.name)}`);
  };

  const running = inspect?.running ?? container.state === 'running';

  return (
    <Drawer
      open
      onClose={onClose}
      title={inspect?.name ?? container.name}
      subtitle={`${container.engine} · ${container.runtime_id} · ${shortId(container.id, 12)}`}
      icon={Box}
      width="max-w-3xl"
      headerExtra={
        inspect?.health_status ? (
          <Badge tone={healthTone(inspect.health_status)}>
            <span className="capitalize">{inspect.health_status}</span>
          </Badge>
        ) : (
          <Badge tone={containerStateTone(inspect?.state ?? container.state)}>
            <span className="capitalize">{containerStateLabel(inspect?.state ?? container.state)}</span>
          </Badge>
        )
      }
    >
      <div className="flex h-full min-h-0 flex-col">
        {/* Quick action bar */}
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-white/[0.07] bg-white/[0.015] px-4 py-2.5">
          {running ? (
            <>
              <Button size="xs" variant="primary" icon={RotateCw} onClick={() => onAction(container, 'restart')}>
                Restart
              </Button>
              <Button size="xs" variant="danger" icon={Square} onClick={() => onAction(container, 'stop')}>
                Stop
              </Button>
            </>
          ) : (
            <Button size="xs" variant="primary" icon={Play} onClick={() => onAction(container, 'start')}>
              Start
            </Button>
          )}
          <Button size="xs" variant="secondary" icon={Download} loading={busyOp === 'pull'} onClick={() => void handlePull()}>
            Pull
          </Button>
          <Button size="xs" variant="secondary" icon={RefreshCw} loading={busyOp === 'recreate'} onClick={() => void handleRecreate()}>
            Recreate
          </Button>
          <div className="ml-auto flex items-center gap-1">
            <IconButton label="Logs" icon={ScrollText} onClick={() => onLogs(container)} />
            <IconButton label="Browse files" icon={FolderOpen} onClick={() => openFiles('/')} />
            {running && <IconButton label="Shell" icon={Terminal} onClick={openShell} />}
            <IconButton label="Refresh inspect" icon={RefreshCw} loading={loading} onClick={() => void load()} />
            <span aria-hidden="true" className="mx-1 h-4 w-px bg-white/[0.1]" />
            {running && (
              <IconButton label="Kill container (SIGKILL)" icon={Zap} tone="danger" className="text-[#e57376]/80" onClick={() => onAction(container, 'kill')} />
            )}
            <IconButton label="Remove container" icon={Trash2} tone="danger" className="text-[#e57376]/80" onClick={() => onAction(container, 'remove')} />
          </div>
        </div>

        {/* Sub-tabs */}
        <div className="shrink-0 border-b border-white/[0.07] px-4 py-2">
          <Tabs<InspectTab>
            tabs={[
              { id: 'overview', label: 'Overview', icon: Activity },
              { id: 'env', label: 'Env', count: inspect?.env.length },
              { id: 'mounts', label: 'Mounts', icon: HardDrive, count: inspect?.mounts.length },
              { id: 'networks', label: 'Networks', icon: Network, count: inspect?.networks.length },
              { id: 'health', label: 'Health & Top', icon: HeartPulse },
              { id: 'json', label: 'JSON' },
            ]}
            active={tab}
            onChange={setTab}
          />
        </div>

        {/* Content */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {loading && !inspect ? (
            <div className="flex h-48 items-center justify-center gap-2 text-xs text-[#8c8c8c]">
              <Spinner /> Inspecting container…
            </div>
          ) : error ? (
            <Notice tone="rose">{error}</Notice>
          ) : !inspect ? null : tab === 'overview' ? (
            <div className="space-y-4">
              {inspect.oom_killed && (
                <Notice tone="rose">
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <AlertTriangle className="size-3.5" /> Container was killed by the OOM killer (out of memory).
                  </span>
                </Notice>
              )}
              {inspect.error && <Notice tone="rose">{inspect.error}</Notice>}

              {/* Live stats strip */}
              {running && (
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  <div className="border border-white/[0.08] bg-[#0a0a0a] p-3">
                    <p className="text-[11px] text-[#8c8c8c]">CPU</p>
                    <p className={classNames('mt-1 font-mono text-base font-semibold tnum', stats ? usageTextTone(stats.cpu_pct) : 'text-[#b3b3b3]')}>
                      {stats ? formatCpuPct(stats.cpu_pct) : '—'}
                    </p>
                  </div>
                  <div className="border border-white/[0.08] bg-[#0a0a0a] p-3">
                    <p className="text-[11px] text-[#8c8c8c]">Memory</p>
                    <p className={classNames('mt-1 font-mono text-base font-semibold tnum', stats && stats.mem_limit_bytes > 0 ? usageTextTone(stats.mem_pct) : 'text-[#b3b3b3]')}>
                      {stats ? formatBytes(stats.mem_used_bytes) : '—'}
                    </p>
                    <p className="mt-1 font-mono text-[11px] text-[#8c8c8c] tnum">
                      {stats && stats.mem_limit_bytes > 0 ? `/ ${formatBytes(stats.mem_limit_bytes)} (${Math.round(stats.mem_pct)}%)` : 'No limit'}
                    </p>
                  </div>
                  <div className="border border-white/[0.08] bg-[#0a0a0a] p-3">
                    <p className="text-[11px] text-[#8c8c8c]">Net I/O</p>
                    <p className="mt-1 font-mono text-xs font-medium text-white tnum">
                      {stats ? `↓ ${formatBytes(stats.net_rx_bytes)}` : '—'}
                    </p>
                    <p className="mt-0.5 font-mono text-xs text-[#b3b3b3] tnum">
                      {stats ? `↑ ${formatBytes(stats.net_tx_bytes)}` : '—'}
                    </p>
                  </div>
                  <div className="border border-white/[0.08] bg-[#0a0a0a] p-3">
                    <p className="text-[11px] text-[#8c8c8c]">Block / PIDs</p>
                    <p className="mt-1 font-mono text-xs font-medium text-white tnum">
                      {stats ? `R ${formatBytes(stats.blk_read_bytes)} · W ${formatBytes(stats.blk_write_bytes)}` : '—'}
                    </p>
                    <p className="mt-0.5 font-mono text-[11px] text-[#b3b3b3] tnum">
                      {stats ? `${stats.pids} PIDs` : '—'}
                    </p>
                  </div>
                </div>
              )}

              {/* Identity / Rename */}
              <div className="rounded-lg border border-white/[0.07] bg-[#0a0a0a] p-3.5">
                <div className="grid gap-3 text-xs sm:grid-cols-2">
                  <div>
                    <span className="text-[#8c8c8c]">Name</span>
                    {renaming ? (
                      <div className="mt-1 flex items-center gap-1.5">
                        <input
                          className="input mono h-7 flex-1 text-xs"
                          value={newName}
                          onChange={(e) => setNewName(e.target.value)}
                          autoFocus
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void handleRename();
                            if (e.key === 'Escape') setRenaming(false);
                          }}
                        />
                        <Button size="xs" variant="primary" loading={busyOp === 'rename'} onClick={() => void handleRename()}>
                          Save
                        </Button>
                        <Button size="xs" variant="ghost" onClick={() => setRenaming(false)}>
                          Cancel
                        </Button>
                      </div>
                    ) : (
                      <div className="mt-0.5 flex items-center gap-1">
                        <span className="font-mono text-white">{inspect.name}</span>
                        <IconButton label="Rename container" icon={Pencil} size="sm" className="size-6" onClick={() => setRenaming(true)} />
                      </div>
                    )}
                  </div>
                  <div>
                    <span className="text-[#8c8c8c]">Image</span>
                    <div className="mt-0.5 flex items-center gap-1">
                      <p className="min-w-0 truncate font-mono text-white" title={inspect.image}>{inspect.image}</p>
                      <CopyButton text={inspect.image} size="xs" variant="ghost" />
                    </div>
                  </div>
                  <div>
                    <span className="text-[#8c8c8c]">Container ID</span>
                    <div className="mt-0.5 flex items-center gap-1.5">
                      <span className="font-mono text-[#d4d4d4]">{shortId(inspect.id, 16)}</span>
                      <CopyButton text={inspect.id} size="xs" variant="ghost" />
                    </div>
                  </div>
                  <div>
                    <span className="text-[#8c8c8c]">Engine / Owner</span>
                    <div className="mt-0.5 flex items-center gap-2">
                      <EngineBadge engine={inspect.engine} />
                      <span className="font-mono text-[#d4d4d4]">{inspect.owner}</span>
                    </div>
                  </div>
                  <div>
                    <span className="text-[#8c8c8c]">Exit code / Restarts</span>
                    <p className="mt-0.5 font-mono text-[#d4d4d4]">
                      {inspect.running ? `PID ${inspect.pid}` : exitCodeLabel(inspect.exit_code) ?? '—'} · {inspect.restart_count} restart{inspect.restart_count === 1 ? '' : 's'}
                    </p>
                  </div>
                  <div>
                    <span className="text-[#8c8c8c]">User / Workdir</span>
                    <p className="mt-0.5 truncate font-mono text-[#d4d4d4]">
                      {inspect.user || 'root'} · {inspect.working_dir || '/'}
                    </p>
                  </div>
                  <div className="sm:col-span-2">
                    <span className="text-[#8c8c8c]">Entrypoint & Command</span>
                    <p className="mt-0.5 break-all rounded border border-white/[0.06] bg-black px-2.5 py-1.5 font-mono text-[11px] text-[#d4d4d4]">
                      {[...inspect.entrypoint, ...inspect.command].join(' ') || '—'}
                    </p>
                  </div>
                  {inspect.privileged && (
                    <div className="sm:col-span-2">
                      <Badge tone="amber">Privileged container</Badge>
                    </div>
                  )}
                </div>
              </div>

              {/* Resource limits & restart policy editor */}
              {(() => {
                const isDirty =
                  memMb !== initialResources.memMb ||
                  cpus !== initialResources.cpus ||
                  restartPolicy !== initialResources.restartPolicy;
                const memNum = Number(memMb);
                const memHint = memMb.trim() !== '' && Number.isFinite(memNum) && memNum > 0
                  ? `≈ ${(memNum / 1024).toFixed(memNum % 1024 === 0 ? 0 : 2)} GiB`
                  : '0 = unlimited';
                return (
                  <div className="border border-white/[0.08] bg-[#0a0a0a] p-3.5">
                    <div className="mb-3 flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 text-xs font-medium text-white">
                        <Cpu className="size-3.5 text-[#8c8c8c]" /> Resource Limits & Restart Policy
                        {isDirty && <Badge tone="amber">Unsaved</Badge>}
                      </span>
                      <div className="flex items-center gap-1.5">
                        {isDirty && (
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => {
                              setMemMb(initialResources.memMb);
                              setCpus(initialResources.cpus);
                              setRestartPolicy(initialResources.restartPolicy);
                            }}
                          >
                            Reset
                          </Button>
                        )}
                        <Button
                          size="xs"
                          variant={isDirty ? 'primary' : 'secondary'}
                          disabled={!isDirty}
                          loading={busyOp === 'update'}
                          onClick={() => void handleUpdateResources()}
                        >
                          Apply
                        </Button>
                      </div>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-3">
                      <Field label="Memory (MB)" hint={memHint}>
                        <input
                          className="input mono h-8 text-xs"
                          type="number"
                          min="0"
                          placeholder="0"
                          value={memMb}
                          onChange={(e) => setMemMb(e.target.value)}
                        />
                      </Field>
                      <Field label="CPUs" hint="0 = unlimited">
                        <input
                          className="input mono h-8 text-xs"
                          type="number"
                          min="0"
                          step="0.25"
                          placeholder="0"
                          value={cpus}
                          onChange={(e) => setCpus(e.target.value)}
                        />
                      </Field>
                      <Field label="Restart policy">
                        <select
                          className="input h-8 text-xs"
                          value={restartPolicy}
                          onChange={(e) => setRestartPolicy(e.target.value)}
                        >
                          <option value="no">no</option>
                          <option value="unless-stopped">unless-stopped</option>
                          <option value="always">always</option>
                          <option value="on-failure">on-failure</option>
                        </select>
                      </Field>
                    </div>
                  </div>
                );
              })()}

              {/* Labels */}
              {Object.keys(inspect.labels).length > 0 && (
                <div className="rounded-lg border border-white/[0.07] bg-[#0a0a0a] p-3.5">
                  <p className="mb-2 flex items-center gap-1.5 text-xs font-medium text-white">
                    <Layers className="size-3.5 text-[#8c8c8c]" /> Labels ({Object.keys(inspect.labels).length})
                  </p>
                  <div className="max-h-48 space-y-1 overflow-y-auto font-mono text-[11px]">
                    {Object.entries(inspect.labels).map(([k, v]) => (
                      <div key={k} className="flex gap-2 rounded px-1.5 py-0.5 hover:bg-white/[0.03]">
                        <span className="shrink-0 text-[#8c8c8c]">{k}</span>
                        <span className="min-w-0 break-all text-[#d4d4d4]">{v}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : tab === 'env' ? (
            <div className="space-y-3">
              {inspect.env_redacted && (
                <Notice tone="amber">
                  Environment variable values are redacted for viewer accounts.
                </Notice>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[180px] flex-1">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-[#8c8c8c]" />
                  <input
                    className="input h-8 pl-8 text-xs"
                    placeholder="Filter variables"
                    value={envQuery}
                    onChange={(e) => setEnvQuery(e.target.value)}
                  />
                </div>
                {!inspect.env_redacted && (
                  <Button size="xs" variant="secondary" icon={revealEnv ? EyeOff : Eye} onClick={() => setRevealEnv((r) => !r)}>
                    {revealEnv ? 'Hide values' : 'Reveal values'}
                  </Button>
                )}
                <CopyButton text={envAsText} label="Copy .env" size="xs" variant="secondary" />
              </div>
              <div className="overflow-hidden rounded-lg border border-white/[0.07]">
                <table className="w-full text-left font-mono text-xs">
                  <thead className="border-b border-white/[0.07] bg-white/[0.02] text-[11px] text-[#8c8c8c]">
                    <tr>
                      <th className="px-3 py-2 font-medium">Key</th>
                      <th className="px-3 py-2 font-medium">Value</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05]">
                    {filteredEnv.map(([k, v]) => {
                      const looksSecret = /(^|_)(secret|password|passwd|token|api_?key|private_?key|auth)($|_)/i.test(k);
                      const rowRevealed = revealEnv || revealedKeys.has(k);
                      const hidden = inspect.env_redacted || (looksSecret && !rowRevealed);
                      return (
                        <tr key={k} className="hover:bg-white/[0.025]">
                          <td className="px-3 py-1.5 align-top text-[#d4d4d4]">{k}</td>
                          <td className="px-3 py-1.5 text-[#b3b3b3]">
                            <div className="flex items-start justify-between gap-2">
                              <span className="min-w-0 break-all">{hidden ? '••••••••' : v}</span>
                              {!inspect.env_redacted && (
                                <div className="flex shrink-0 items-center gap-0.5">
                                  {looksSecret && (
                                    <IconButton
                                      label={rowRevealed ? `Hide ${k}` : `Reveal ${k}`}
                                      icon={rowRevealed ? EyeOff : Eye}
                                      size="sm"
                                      className="size-6"
                                      onClick={() =>
                                        setRevealedKeys((prev) => {
                                          const next = new Set(prev);
                                          if (next.has(k)) next.delete(k);
                                          else next.add(k);
                                          return next;
                                        })
                                      }
                                    />
                                  )}
                                  <CopyButton text={`${k}=${v}`} size="xs" variant="ghost" />
                                </div>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : tab === 'mounts' ? (
            inspect.mounts.length === 0 ? (
              <p className="py-10 text-center text-xs text-[#8c8c8c]">No mounts configured.</p>
            ) : (
              <div className="space-y-2">
                {inspect.mounts.map((m, i) => (
                  <div key={i} className="rounded-lg border border-white/[0.07] bg-[#0a0a0a] p-3 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone="zinc">{m.mount_type || 'mount'}</Badge>
                      <Badge tone={m.rw ? 'emerald' : 'amber'}>{m.rw ? 'RW' : 'RO'}</Badge>
                      {m.name && <span className="font-mono text-[#d4d4d4]">{m.name}</span>}
                      <button
                        type="button"
                        className="ml-auto inline-flex items-center gap-1 text-[11px] text-[#60a5fa] hover:underline"
                        onClick={() => openFiles(m.destination || '/')}
                      >
                        <FolderOpen className="size-3" /> Open in Files
                      </button>
                    </div>
                    <p className="mt-2 break-all font-mono text-[11px] text-[#8c8c8c]">
                      <span className="text-[#d4d4d4]">{m.source || '—'}</span> → <span className="text-white">{m.destination}</span>
                    </p>
                  </div>
                ))}
              </div>
            )
          ) : tab === 'networks' ? (
            <div className="space-y-4">
              <div className="space-y-2">
                <p className="text-xs font-medium text-white">Connected networks ({inspect.networks.length})</p>
                {inspect.networks.length === 0 ? (
                  <p className="text-xs text-[#8c8c8c]">Mode: {inspect.network_mode || 'none'}</p>
                ) : (
                  inspect.networks.map((n) => (
                    <div key={n.name} className="rounded-lg border border-white/[0.07] bg-[#0a0a0a] p-3 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-medium text-white">{n.name}</span>
                        <span className="font-mono text-[11px] text-[#8c8c8c]">{shortId(n.network_id, 12)}</span>
                      </div>
                      <div className="mt-2 grid gap-1 font-mono text-[11px] text-[#b3b3b3] sm:grid-cols-3">
                        <span>IP: <span className="text-white">{n.ip_address || '—'}</span></span>
                        <span>GW: <span className="text-[#d4d4d4]">{n.gateway || '—'}</span></span>
                        <span>MAC: <span className="text-[#d4d4d4]">{n.mac_address || '—'}</span></span>
                      </div>
                    </div>
                  ))
                )}
              </div>
              {inspect.ports.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-medium text-white">Port bindings ({inspect.ports.length})</p>
                  <div className="flex flex-wrap gap-1.5">
                    {inspect.ports.map((p, i) => (
                      <span key={i} className="rounded border border-white/10 bg-black px-2 py-1 font-mono text-[11px] text-[#d4d4d4]">
                        {p.host_port ? `${p.host_ip ? `${p.host_ip}:` : ''}${p.host_port} → ${p.container_port}` : p.container_port}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : tab === 'health' ? (
            <div className="space-y-4">
              <div className="rounded-lg border border-white/[0.07] bg-[#0a0a0a] p-3.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-white">Healthcheck</span>
                  {inspect.health_status ? (
                    <Badge tone={healthTone(inspect.health_status)} dot>
                      <span className="capitalize">{inspect.health_status}</span>
                    </Badge>
                  ) : (
                    <Badge tone="zinc">Not configured</Badge>
                  )}
                </div>
                {inspect.health_test.length > 0 && (
                  <p className="mt-2 break-all rounded border border-white/[0.06] bg-black px-2.5 py-1.5 font-mono text-[11px] text-[#d4d4d4]">
                    {inspect.health_test.join(' ')}
                  </p>
                )}
                {inspect.health_status && (
                  <div className="mt-2 flex flex-wrap gap-4 font-mono text-[11px] text-[#8c8c8c]">
                    <span>Interval: {formatNs(inspect.health_interval_ns)}</span>
                    <span>Timeout: {formatNs(inspect.health_timeout_ns)}</span>
                    <span>Retries: {inspect.health_retries || '—'}</span>
                    <span>Failing streak: {inspect.health_failing_streak}</span>
                  </div>
                )}
                {inspect.health_logs.length > 0 && (
                  <div className="mt-3 space-y-1.5">
                    {inspect.health_logs.map((l, i) => (
                      <div key={i} className="rounded border border-white/[0.06] bg-black px-2.5 py-1.5 font-mono text-[11px]">
                        <div className="flex items-center justify-between text-[#8c8c8c]">
                          <span>{l.start.slice(0, 19).replace('T', ' ')}</span>
                          <span className={classNames(l.exit_code === 0 ? 'text-emerald-400' : 'text-rose-400')}>
                            exit {l.exit_code}
                          </span>
                        </div>
                        {l.output && <pre className="mt-1 whitespace-pre-wrap break-all text-[#d4d4d4]">{l.output}</pre>}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-lg border border-white/[0.07] bg-[#0a0a0a] p-3.5 text-xs">
                <p className="mb-2 font-medium text-white">Processes (top)</p>
                {!running ? (
                  <p className="text-[#8c8c8c]">Container is not running.</p>
                ) : !top ? (
                  <p className="text-[#8c8c8c]">Loading processes…</p>
                ) : top.processes.length === 0 ? (
                  <p className="text-[#8c8c8c]">No processes reported.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left font-mono text-[11px]">
                      <thead className="border-b border-white/[0.07] text-[#8c8c8c]">
                        <tr>
                          {top.titles.map((t) => (
                            <th key={t} className="px-2 py-1.5 font-medium">{t}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/[0.04]">
                        {top.processes.map((row, idx) => (
                          <tr key={idx}>
                            {row.map((cell, ci) => (
                              <td key={ci} className="whitespace-nowrap px-2 py-1 text-[#d4d4d4]">{cell}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex justify-end">
                <CopyButton text={rawJson} label="Copy JSON" size="xs" variant="secondary" />
              </div>
              <pre className="max-h-[70vh] overflow-auto rounded-lg border border-white/[0.07] bg-black p-3 font-mono text-[11px] leading-relaxed text-[#d4d4d4]">
                {rawJson}
              </pre>
            </div>
          )}
        </div>
      </div>
    </Drawer>
  );
}
