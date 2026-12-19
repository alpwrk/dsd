import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowUpCircle,
  CheckCircle2,
  Clock,
  Download,
  Package,
  RefreshCw,
  Terminal,
} from 'lucide-react';
import { api, getErrorMessage } from '../lib/api';
import {
  classNames,
  formatDateTime,
  formatRelative,
  shortDigest,
} from '../lib/format';
import type { ContainerUpdate, UpdatesResponse } from '../types';
import {
  Badge,
  Button,
  buttonClasses,
  Card,
  EmptyState,
  EngineBadge,
  Notice,
  PageHeader,
  SectionTitle,
  Skeleton,
  Spinner,
} from '../components/ui';
import { useConfirm } from '../components/Confirm';
import { useToast } from '../components/Toast';

function updateStatus(u: ContainerUpdate): { tone: 'amber' | 'emerald' | 'zinc'; label: string } {
  if (u.update_available) return { tone: 'amber', label: 'Update available' };
  if (u.local_digest && u.remote_digest) return { tone: 'emerald', label: 'Up to date' };
  return { tone: 'zinc', label: 'No digest data' };
}

export function UpdatesPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const [data, setData] = useState<UpdatesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Record<string, boolean>>({});

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await api<UpdatesResponse>('/api/updates');
      setData({
        containers: res.containers ?? [],
        host_packages: res.host_packages ?? { manager: null, pending_count: 0, checked_at: null },
        check_interval_hours: res.check_interval_hours,
        last_checked_at: res.last_checked_at ?? null,
        next_check_at: res.next_check_at ?? null,
      });
      setError(null);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const checkNow = async () => {
    setChecking(true);
    try {
      const res = await api<UpdatesResponse>('/api/updates/check', { method: 'POST' });
      if (res && Array.isArray(res.containers)) {
        setData({
          containers: res.containers,
          host_packages: res.host_packages ?? { manager: null, pending_count: 0, checked_at: null },
          check_interval_hours: res.check_interval_hours,
          last_checked_at: res.last_checked_at ?? null,
          next_check_at: res.next_check_at ?? null,
        });
      } else {
        await load(true);
      }
      setError(null);
      const count = (res?.containers ?? []).filter((c) => c.update_available).length;
      if (count > 0) {
        toast.warning(`${count} container update${count === 1 ? '' : 's'} available`, 'Digest check finished across all running containers.');
      } else {
        toast.success('Everything is up to date', 'No newer image digests were found.');
      }
    } catch (err) {
      const msg = getErrorMessage(err);
      setError(msg);
      toast.error('Update check failed', msg);
    } finally {
      setChecking(false);
    }
  };

  const applyUpdate = async (u: ContainerUpdate) => {
    const ok = await confirm({
      title: `Update "${u.name}"?`,
      description: `DSD will pull the latest ${u.image} image and recreate the container${u.runtime_id ? ` (${u.engine} · ${u.runtime_id})` : ''}. Expect a brief interruption while it restarts.`,
      confirmLabel: 'Pull & Update',
    });
    if (!ok) return;
    const key = `${u.runtime_id}:${u.container_id}`;
    setBusy((prev) => ({ ...prev, [key]: true }));
    try {
      await api('/api/updates/apply', {
        method: 'POST',
        body: { runtime_id: u.runtime_id, container_id: u.container_id },
      });
      toast.success(`${u.name} updated`, 'A newer image was pulled and the container recreated.');
      await load(true);
    } catch (err) {
      toast.error(`Could not update ${u.name}`, getErrorMessage(err));
      await load(true);
    } finally {
      setBusy((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  const containers = data?.containers ?? [];
  const updatesAvailable = useMemo(() => containers.filter((c) => c.update_available).length, [containers]);
  const hostPkgs = data?.host_packages;
  const lastChecked = useMemo(() => {
    const candidates = [data?.last_checked_at, hostPkgs?.checked_at, ...containers.map((c) => c.checked_at)].filter(
      (v): v is string => Boolean(v),
    );
    if (candidates.length === 0) return null;
    return candidates.sort().slice(-1)[0];
  }, [data?.last_checked_at, containers, hostPkgs]);
  const intervalHours = data?.check_interval_hours ?? 6;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Update Center"
        description="Zero-pull OCI registry HEAD digest checks for Docker Hub, GHCR, LSCR and Quay images, plus host package status."
        icon={ArrowUpCircle}
        actions={
          <>
            <Button variant="secondary" icon={RefreshCw} loading={loading && !data} onClick={() => void load()}>
              Reload
            </Button>
            <Button variant="primary" icon={RefreshCw} loading={checking} onClick={() => void checkNow()}>
              {checking ? 'Checking registries…' : 'Check for Updates'}
            </Button>
          </>
        }
      />

      {error && !data && (
        <Notice
          tone="rose"
          action={
            <Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => void load()}>
              Retry
            </Button>
          }
        >
          Could not load update status: {error}
        </Notice>
      )}

      {error && data && <Notice tone="rose">{error}</Notice>}

      {/* Summary strip */}
      <div className="grid gap-3 sm:grid-cols-3">
        <Card className="flex items-center gap-3.5 p-4">
          <div
            className={classNames(
              'flex size-10 shrink-0 items-center justify-center rounded-xl border',
              updatesAvailable > 0
                ? 'border-amber-500/25 bg-amber-500/10 text-amber-300'
                : 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300',
            )}
          >
            {updatesAvailable > 0 ? <ArrowUpCircle className="size-5" /> : <CheckCircle2 className="size-5" />}
          </div>
          <div className="min-w-0">
            <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">Container images</p>
            <p className="mt-0.5 text-sm font-semibold text-white">
              {data
                ? updatesAvailable > 0
                  ? `${updatesAvailable} update${updatesAvailable === 1 ? '' : 's'} available`
                  : 'All running containers current'
                : 'Loading…'}
            </p>
          </div>
        </Card>

        <Card className="flex items-center gap-3.5 p-4">
          <div
            className={classNames(
              'flex size-10 shrink-0 items-center justify-center rounded-xl border',
              (hostPkgs?.pending_count ?? 0) > 0
                ? 'border-amber-500/25 bg-amber-500/10 text-amber-300'
                : 'border-cyan-500/25 bg-cyan-500/10 text-cyan-300',
            )}
          >
            <Package className="size-5" />
          </div>
          <div className="min-w-0">
            <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">Host packages</p>
            <p className="mt-0.5 truncate text-sm font-semibold text-white">
              {data
                ? hostPkgs?.manager
                  ? `${hostPkgs.pending_count} pending · ${hostPkgs.manager}`
                  : 'No supported package manager'
                : 'Loading…'}
            </p>
          </div>
        </Card>

        <Card className="flex items-center gap-3.5 p-4">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-zinc-400">
            <Clock className="size-5" />
          </div>
          <div className="min-w-0">
            <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">Last checked</p>
            <p className="mt-0.5 truncate text-sm font-semibold text-white" title={lastChecked ? formatDateTime(lastChecked) : undefined}>
              {lastChecked ? formatRelative(lastChecked) : 'Never checked'}
            </p>
            <p className="mt-0.5 truncate text-[11px] text-zinc-500">
              {intervalHours > 0 ? `Auto every ${intervalHours}h` : 'Manual only'}
              {' · '}
              <Link to="/alerts?tab=settings" className="text-blue-400 hover:underline">
                Configure
              </Link>
            </p>
          </div>
        </Card>
      </div>

      {/* Host packages detail */}
      <Card className="p-5">
        <SectionTitle
          title="Host OS package manager"
          description="Informational summary of pending system package updates on this server"
          icon={Package}
          actions={
            <Link to="/terminal" className={buttonClasses('secondary', 'sm')}>
              <Terminal className="size-4" />
              Update from terminal
            </Link>
          }
        />
        {loading && !data ? (
          <Skeleton className="mt-4 h-16 w-full" />
        ) : !hostPkgs?.manager ? (
          <div className="mt-4 rounded-xl border border-dashed border-white/10 bg-white/[0.015] px-4 py-4 text-xs leading-relaxed text-zinc-500">
            No supported host package manager was detected (looked for apt, dnf, pacman, apk, zypper and similar). Container
            image updates are tracked independently above.
          </div>
        ) : (
          <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-white/[0.07] bg-black/20 px-4 py-3.5">
            <Badge tone="zinc" className="font-mono uppercase">
              {hostPkgs.manager}
            </Badge>
            <Badge tone={hostPkgs.pending_count > 0 ? 'amber' : 'emerald'} dot pulse={hostPkgs.pending_count > 0}>
              {hostPkgs.pending_count > 0
                ? `${hostPkgs.pending_count} package update${hostPkgs.pending_count === 1 ? '' : 's'} pending`
                : 'Up to date'}
            </Badge>
            <span className="text-[11px] text-zinc-500">
              Checked {hostPkgs.checked_at ? formatRelative(hostPkgs.checked_at) : '—'}
            </span>
          </div>
        )}
      </Card>

      {/* Containers */}
      <section aria-label="Container image updates" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-zinc-100">Container images</h2>
          {data && (
            <span className="font-mono text-[11px] text-zinc-500">
              {containers.length} container{containers.length === 1 ? '' : 's'} · {updatesAvailable} update
              {updatesAvailable === 1 ? '' : 's'} available
            </span>
          )}
        </div>

        {loading && !data ? (
          <Card className="space-y-3 p-5">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-14 w-full" />
            ))}
          </Card>
        ) : containers.length === 0 ? (
          <EmptyState
            icon={Download}
            title="No containers to check"
            description="Once containers are running, DSD compares their local image digest with the remote registry digest."
            action={
              <Link to="/containers" className={buttonClasses('secondary', 'sm')}>
                Go to Containers
              </Link>
            }
          />
        ) : (
          <>
            {/* Desktop table */}
            <Card className="hidden overflow-hidden md:block">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[960px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-white/[0.07] bg-white/[0.02] text-[10px] uppercase tracking-wider text-zinc-500">
                      <th className="px-4 py-2.5 font-semibold">Container</th>
                      <th className="px-3 py-2.5 font-semibold">Engine</th>
                      <th className="px-3 py-2.5 font-semibold">Local digest</th>
                      <th className="px-3 py-2.5 font-semibold">Remote digest</th>
                      <th className="px-3 py-2.5 font-semibold">Status</th>
                      <th className="px-3 py-2.5 text-right font-semibold">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05]">
                    {containers.map((u) => {
                      const key = `${u.runtime_id}:${u.container_id}`;
                      const status = updateStatus(u);
                      const busyRow = Boolean(busy[key]);
                      return (
                        <tr key={key} className="transition-colors hover:bg-white/[0.025]">
                          <td className="max-w-[280px] px-4 py-3">
                            <p className="truncate font-medium text-zinc-100">{u.name}</p>
                            <p className="mt-0.5 truncate font-mono text-[11px] text-zinc-500" title={u.image}>
                              {u.image}
                            </p>
                            <p className="mt-0.5 font-mono text-[10px] text-zinc-600">{u.runtime_id}</p>
                          </td>
                          <td className="px-3 py-3 align-top">
                            <EngineBadge engine={u.engine} />
                          </td>
                          <td className="px-3 py-3 align-top">
                            <DigestChip digest={u.local_digest} />
                          </td>
                          <td className="px-3 py-3 align-top">
                            <DigestChip digest={u.remote_digest} highlight={u.update_available} />
                          </td>
                          <td className="px-3 py-3 align-top">
                            <Badge tone={status.tone} dot pulse={u.update_available}>
                              {status.label}
                            </Badge>
                            <p className="mt-1 text-[11px] text-zinc-500" title={u.checked_at ? formatDateTime(u.checked_at) : undefined}>
                              {u.checked_at ? formatRelative(u.checked_at) : 'never checked'}
                            </p>
                          </td>
                          <td className="px-3 py-3 text-right align-top">
                            <Button
                              variant={u.update_available ? 'primary' : 'secondary'}
                              size="sm"
                              icon={Download}
                              loading={busyRow}
                              disabled={!u.update_available || busyRow}
                              title={u.update_available ? 'Pull latest image and recreate container' : 'Already up to date'}
                              onClick={() => void applyUpdate(u)}
                            >
                              {u.update_available ? 'Update' : 'Up to date'}
                            </Button>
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
              {containers.map((u) => {
                const key = `${u.runtime_id}:${u.container_id}`;
                const status = updateStatus(u);
                const busyRow = Boolean(busy[key]);
                return (
                  <Card key={key} className="p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-zinc-100">{u.name}</p>
                        <p className="mt-0.5 break-all font-mono text-[11px] text-zinc-500">{u.image}</p>
                      </div>
                      <EngineBadge engine={u.engine} />
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-2 text-[11px]">
                      <div className="rounded-lg border border-white/[0.06] bg-black/25 p-2.5">
                        <p className="text-[10px] uppercase tracking-wider text-zinc-600">Local</p>
                        <div className="mt-1">
                          <DigestChip digest={u.local_digest} />
                        </div>
                      </div>
                      <div className="rounded-lg border border-white/[0.06] bg-black/25 p-2.5">
                        <p className="text-[10px] uppercase tracking-wider text-zinc-600">Remote</p>
                        <div className="mt-1">
                          <DigestChip digest={u.remote_digest} highlight={u.update_available} />
                        </div>
                      </div>
                    </div>
                    <div className="mt-3 flex items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
                      <Badge tone={status.tone} dot pulse={u.update_available}>
                        {status.label}
                      </Badge>
                      <Button
                        variant={u.update_available ? 'primary' : 'secondary'}
                        size="sm"
                        icon={Download}
                        loading={busyRow}
                        disabled={!u.update_available || busyRow}
                        onClick={() => void applyUpdate(u)}
                      >
                        {u.update_available ? 'Update' : 'Up to date'}
                      </Button>
                    </div>
                  </Card>
                );
              })}
            </div>
          </>
        )}
      </section>

      {checking && (
        <p className="flex items-center gap-2 text-xs text-zinc-500">
          <Spinner className="size-3.5" />
          Sending HEAD requests to image registries — this can take a few seconds.
        </p>
      )}
    </div>
  );
}

function DigestChip({ digest, highlight = false }: { digest: string | null; highlight?: boolean }) {
  if (!digest) return <span className="font-mono text-xs text-zinc-600">—</span>;
  return (
    <span
      title={digest}
      className={classNames(
        'inline-flex cursor-help items-center rounded-md border px-2 py-0.5 font-mono text-[11px]',
        highlight
          ? 'border-amber-500/30 bg-amber-500/10 text-amber-200'
          : 'border-white/10 bg-black/30 text-zinc-300',
      )}
    >
      {shortDigest(digest)}
    </span>
  );
}
