import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Clock,
  Container,
  KeyRound,
  Layers,
  RefreshCw,
  ScrollText,
  Search,
  Server,
  ShieldCheck,
  Terminal,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import { api, getErrorMessage } from '../lib/api';
import {
  classNames,
  formatDateTime,
  formatRelative,
  shortId,
} from '../lib/format';
import { containerStateTone, isContainerRunning } from '../lib/container';
import type {
  AuditEntry,
  ContainerInfo,
  DsdUsersResponse,
  HostUser,
  HostUserServices,
  Role,
  SystemdUnit,
  UserInfo,
} from '../types';
import { useAuth } from '../contexts/AuthContext';
import {
  Badge,
  Button,
  buttonClasses,
  Card,
  Drawer,
  EmptyState,
  Field,
  IconButton,
  Modal,
  Notice,
  PageHeader,
  RoleBadge,
  SectionTitle,
  Skeleton,
  StatusDot,
  Tabs,
  Toggle,
} from '../components/ui';
import { useConfirm } from '../components/Confirm';
import { useToast } from '../components/Toast';

type UsersTab = 'host' | 'dsd';

export function UsersPage() {
  const [tab, setTab] = useState<UsersTab>('host');
  const { user: me } = useAuth();

  return (
    <div className="space-y-5">
      <PageHeader
        title="Users & Services"
        description="Manage Linux host accounts and per-user rootless services, plus DSD dashboard access and audit history."
        icon={Users}
        actions={
          <Tabs<UsersTab>
            tabs={[
              { id: 'host', label: 'Host Linux Users', icon: Server },
              { id: 'dsd', label: 'DSD Users & Audit Log', icon: ShieldCheck },
            ]}
            active={tab}
            onChange={setTab}
          />
        }
      />

      {tab === 'host' ? <HostUsersTab /> : <DsdUsersTab currentUserId={me?.id ?? null} currentRole={me?.role ?? 'viewer'} />}
    </div>
  );
}

/* ================================================================== */
/* Host Linux users                                                    */
/* ================================================================== */

const SHELL_OPTIONS = ['/bin/bash', '/bin/zsh', '/bin/fish', '/bin/sh', '/usr/sbin/nologin'];

function HostUsersTab() {
  const toast = useToast();
  const { user: me } = useAuth();
  const [users, setUsers] = useState<HostUser[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lingerBusy, setLingerBusy] = useState<Record<string, boolean>>({});
  const [addOpen, setAddOpen] = useState(false);
  const [servicesUser, setServicesUser] = useState<HostUser | null>(null);
  const [query, setQuery] = useState('');

  const isAdmin = me?.role === 'admin';

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await api<{ users: HostUser[] }>('/api/users/host');
      setUsers(res.users ?? []);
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

  const refresh = () => {
    setRefreshing(true);
    void load(true);
  };

  const toggleLinger = async (u: HostUser, enabled: boolean) => {
    setLingerBusy((prev) => ({ ...prev, [u.username]: true }));
    try {
      await api(`/api/users/host/${encodeURIComponent(u.username)}/linger`, {
        method: 'POST',
        body: { enabled },
      });
      setUsers((prev) =>
        prev ? prev.map((x) => (x.username === u.username ? { ...x, linger: enabled } : x)) : prev,
      );
      toast.success(
        enabled ? `Linger enabled for ${u.username}` : `Linger disabled for ${u.username}`,
        enabled
          ? 'User services can keep running without an active login session.'
          : 'User services will stop when the last session ends.',
      );
    } catch (err) {
      toast.error('Could not change linger', getErrorMessage(err));
    } finally {
      setLingerBusy((prev) => {
        const next = { ...prev };
        delete next[u.username];
        return next;
      });
    }
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return users ?? [];
    return (users ?? []).filter((u) =>
      [u.username, String(u.uid), u.home, u.shell, ...(u.groups ?? [])].join(' ').toLowerCase().includes(q),
    );
  }, [users, query]);

  const stats = useMemo(() => {
    const list = users ?? [];
    return {
      total: list.length,
      linger: list.filter((u) => u.linger).length,
      sockets: list.filter((u) => u.has_podman_socket).length,
      keys: list.reduce((sum, u) => sum + (u.ssh_keys_count ?? 0), 0),
    };
  }, [users]);

  return (
    <div className="space-y-4">
      <Card className="flex flex-col gap-3 p-3.5 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-1 flex-wrap items-center gap-3">
          <div className="relative min-w-[200px] flex-1 lg:max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              className="input h-9 pl-8 text-xs"
              placeholder="Filter host users…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Filter host users"
            />
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-500">
            <Badge tone="zinc">{stats.total} users</Badge>
            <Badge tone="cyan">{stats.linger} linger</Badge>
            <Badge tone="violet">{stats.sockets} Podman sockets</Badge>
            <Badge tone="zinc">{stats.keys} SSH keys</Badge>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <IconButton label="Reload host users" icon={RefreshCw} loading={refreshing} onClick={refresh} />
          <Button
            variant="primary"
            size="sm"
            icon={UserPlus}
            disabled={!isAdmin}
            title={isAdmin ? undefined : 'Admin role required to create Linux users'}
            onClick={() => setAddOpen(true)}
          >
            Add Linux User
          </Button>
        </div>
      </Card>

      {error && !users && (
        <Notice
          tone="rose"
          action={
            <Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => void load()}>
              Retry
            </Button>
          }
        >
          Could not load host users: {error}
        </Notice>
      )}

      {loading && !users ? (
        <Card className="space-y-3 p-5">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-14 w-full" />
          ))}
        </Card>
      ) : !users || users.length === 0 ? (
        <EmptyState
          icon={Users}
          title="No host users found"
          description="DSD reads local Linux accounts from /etc/passwd. Add a user to get started."
          action={
            <Button variant="primary" size="sm" icon={UserPlus} disabled={!isAdmin} onClick={() => setAddOpen(true)}>
              Add Linux User
            </Button>
          }
        />
      ) : filtered.length === 0 ? (
        <EmptyState icon={Search} title="No users match your filter" description={`Nothing matched “${query}”.`} />
      ) : (
        <>
          {/* Desktop table */}
          <Card className="hidden overflow-hidden lg:block">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1000px] text-left text-sm">
                <thead>
                  <tr className="border-b border-white/[0.07] bg-white/[0.02] text-[10px] uppercase tracking-wider text-zinc-500">
                    <th className="px-4 py-2.5 font-semibold">User</th>
                    <th className="px-3 py-2.5 font-semibold">UID / GID</th>
                    <th className="px-3 py-2.5 font-semibold">Groups</th>
                    <th className="px-3 py-2.5 font-semibold">SSH keys</th>
                    <th className="px-3 py-2.5 font-semibold">Podman socket</th>
                    <th className="px-3 py-2.5 font-semibold">Linger</th>
                    <th className="px-3 py-2.5 text-right font-semibold">Services</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05]">
                  {filtered.map((u) => (
                    <tr key={u.username} className="transition-colors hover:bg-white/[0.025]">
                      <td className="max-w-[240px] px-4 py-3">
                        <div className="flex items-center gap-2.5">
                          <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-emerald-400/25 to-cyan-400/15 text-xs font-semibold uppercase text-emerald-200 ring-1 ring-white/10">
                            {u.username.slice(0, 1)}
                          </div>
                          <div className="min-w-0">
                            <p className="truncate font-medium text-zinc-100">{u.username}</p>
                            <p className="truncate font-mono text-[10px] text-zinc-500" title={u.home}>
                              {u.home}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-3 align-top font-mono text-xs text-zinc-300">
                        {u.uid} / {u.gid}
                        <p className="mt-0.5 truncate text-[10px] text-zinc-600" title={u.shell}>
                          {u.shell}
                        </p>
                      </td>
                      <td className="max-w-[200px] px-3 py-3 align-top">
                        <GroupChips groups={u.groups ?? []} />
                      </td>
                      <td className="px-3 py-3 align-top">
                        <Badge tone={u.ssh_keys_count > 0 ? 'cyan' : 'zinc'}>
                          <KeyRound className="size-3" />
                          {u.ssh_keys_count}
                        </Badge>
                      </td>
                      <td className="px-3 py-3 align-top">
                        <Badge tone={u.has_podman_socket ? 'violet' : 'zinc'} dot={u.has_podman_socket}>
                          {u.has_podman_socket ? 'Socket ready' : 'None'}
                        </Badge>
                      </td>
                      <td className="px-3 py-3 align-top">
                        <div className="flex items-center gap-2">
                          <Toggle
                            size="sm"
                            checked={u.linger}
                            onChange={(next) => void toggleLinger(u, next)}
                            disabled={!isAdmin || Boolean(lingerBusy[u.username])}
                            label={`Toggle linger for ${u.username}`}
                          />
                          <span className={classNames('text-[11px]', u.linger ? 'text-emerald-300' : 'text-zinc-500')}>
                            {lingerBusy[u.username] ? '…' : u.linger ? 'Enabled' : 'Disabled'}
                          </span>
                        </div>
                      </td>
                      <td className="px-3 py-3 text-right align-top">
                        <Button size="sm" variant="secondary" icon={Layers} onClick={() => setServicesUser(u)}>
                          Inspect
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          {/* Mobile cards */}
          <div className="space-y-3 lg:hidden">
            {filtered.map((u) => (
              <Card key={u.username} className="p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-emerald-400/25 to-cyan-400/15 text-sm font-semibold uppercase text-emerald-200 ring-1 ring-white/10">
                      {u.username.slice(0, 1)}
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-zinc-100">{u.username}</p>
                      <p className="truncate font-mono text-[10px] text-zinc-500">
                        uid {u.uid} · gid {u.gid}
                      </p>
                    </div>
                  </div>
                  <Button size="sm" variant="secondary" icon={Layers} onClick={() => setServicesUser(u)}>
                    Inspect
                  </Button>
                </div>
                <p className="mt-2 truncate font-mono text-[11px] text-zinc-500">{u.home}</p>
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                  <Badge tone={u.ssh_keys_count > 0 ? 'cyan' : 'zinc'}>
                    <KeyRound className="size-3" />
                    {u.ssh_keys_count} SSH keys
                  </Badge>
                  <Badge tone={u.has_podman_socket ? 'violet' : 'zinc'} dot={u.has_podman_socket}>
                    {u.has_podman_socket ? 'Podman socket' : 'No socket'}
                  </Badge>
                  <Badge tone={u.linger ? 'emerald' : 'zinc'}>{u.linger ? 'Linger on' : 'Linger off'}</Badge>
                </div>
                <div className="mt-2.5">
                  <GroupChips groups={u.groups ?? []} />
                </div>
                <div className="mt-3 flex items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
                  <span className="text-[11px] text-zinc-500">Enable linger (boot-time user services)</span>
                  <Toggle
                    size="sm"
                    checked={u.linger}
                    onChange={(next) => void toggleLinger(u, next)}
                    disabled={!isAdmin || Boolean(lingerBusy[u.username])}
                    label={`Toggle linger for ${u.username}`}
                  />
                </div>
              </Card>
            ))}
          </div>
        </>
      )}

      {addOpen && (
        <AddHostUserModal
          onClose={() => setAddOpen(false)}
          onCreated={() => {
            void load(true);
          }}
        />
      )}

      {servicesUser && (
        <UserServicesDrawer user={servicesUser} onClose={() => setServicesUser(null)} />
      )}
    </div>
  );
}

function GroupChips({ groups }: { groups: string[] }) {
  if (!groups || groups.length === 0) return <span className="text-xs text-zinc-600">—</span>;
  const shown = groups.slice(0, 3);
  return (
    <div className="flex flex-wrap gap-1" title={groups.join(', ')}>
      {shown.map((g) => (
        <span
          key={g}
          className="rounded-md border border-white/10 bg-white/[0.03] px-1.5 py-0.5 font-mono text-[10px] text-zinc-400"
        >
          {g}
        </span>
      ))}
      {groups.length > shown.length && (
        <span className="rounded-md border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] text-zinc-500">
          +{groups.length - shown.length}
        </span>
      )}
    </div>
  );
}

function AddHostUserModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: () => void;
}) {
  const toast = useToast();
  const [username, setUsername] = useState('');
  const [shell, setShell] = useState('/bin/bash');
  const [groupsText, setGroupsText] = useState('');
  const [enableLinger, setEnableLinger] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const name = username.trim();
    if (!name) {
      setError('Enter a username.');
      return;
    }
    if (!/^[a-z_][a-z0-9_-]*$/.test(name)) {
      setError('Linux usernames must start with a lowercase letter or underscore and contain only lowercase letters, digits, dashes and underscores.');
      return;
    }
    const groups = Array.from(
      new Set(
        groupsText
          .split(',')
          .map((g) => g.trim())
          .filter(Boolean),
      ),
    );
    setSaving(true);
    try {
      await api('/api/users/host', {
        method: 'POST',
        body: { username: name, shell: shell || null, groups, enable_linger: enableLinger },
      });
      toast.success(`Linux user "${name}" created`, enableLinger ? 'Linger enabled for boot-time services.' : undefined);
      onCreated();
      onClose();
    } catch (err) {
      const msg = getErrorMessage(err);
      setError(msg);
      toast.error('Could not create Linux user', msg);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Add Linux User"
      description="Creates a local host account. Also enable linger to run rootless Podman and systemd --user services at boot."
      icon={UserPlus}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="add-host-user-form" loading={saving}>
            Create User
          </Button>
        </>
      }
    >
      <form id="add-host-user-form" onSubmit={onSubmit} className="space-y-4">
        <Field label="Username" htmlFor="host-username">
          <input
            id="host-username"
            className="input mono"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="e.g. media"
            autoFocus
            autoComplete="off"
            disabled={saving}
          />
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Login shell" htmlFor="host-shell">
            <select
              id="host-shell"
              className="input mono"
              value={shell}
              onChange={(e) => setShell(e.target.value)}
              disabled={saving}
            >
              {SHELL_OPTIONS.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Groups (comma-separated)" htmlFor="host-groups" hint="Existing Linux groups, e.g. wheel, docker, video.">
            <input
              id="host-groups"
              className="input mono"
              value={groupsText}
              onChange={(e) => setGroupsText(e.target.value)}
              placeholder="wheel, video"
              disabled={saving}
            />
          </Field>
        </div>

        <div className="flex items-center justify-between gap-4 rounded-xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-3">
          <div>
            <p className="text-sm font-medium text-zinc-200">Enable linger</p>
            <p className="mt-0.5 text-xs text-zinc-500">
              Keep this user's rootless services running without an active login session.
            </p>
          </div>
          <Toggle checked={enableLinger} onChange={setEnableLinger} label="Enable linger" disabled={saving} />
        </div>

        <Notice tone="zinc" icon={KeyRound}>
          The account is created without a password. Add SSH keys or set one on the host with{' '}
          <span className="font-mono text-zinc-300">passwd {username.trim() || '<user>'}</span>.
        </Notice>

        {error && <Notice tone="rose">{error}</Notice>}
      </form>
    </Modal>
  );
}

function UserServicesDrawer({ user, onClose }: { user: HostUser; onClose: () => void }) {
  const navigate = useNavigate();
  const [data, setData] = useState<HostUserServices | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api<HostUserServices>(`/api/users/host/${encodeURIComponent(user.username)}/services`);
      setData({
        podman_containers: res.podman_containers ?? [],
        systemd_user_units: res.systemd_user_units ?? [],
      });
      setError(null);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [user.username]);

  useEffect(() => {
    void load();
  }, [load]);

  const openShell = (c: ContainerInfo) => {
    navigate(
      `/terminal?mode=container&runtime_id=${encodeURIComponent(c.runtime_id)}&container_id=${encodeURIComponent(c.id)}&name=${encodeURIComponent(c.name)}`,
    );
  };

  return (
    <Drawer
      open
      onClose={onClose}
      title={`Services · ${user.username}`}
      subtitle={`Rootless Podman containers and systemd --user units · UID ${user.uid}`}
      icon={Layers}
      width="max-w-3xl"
    >
      <div className="space-y-6 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            <Badge tone={user.has_podman_socket ? 'violet' : 'zinc'} dot={user.has_podman_socket}>
              {user.has_podman_socket ? 'Podman socket active' : 'No Podman socket'}
            </Badge>
            <Badge tone={user.linger ? 'emerald' : 'zinc'}>{user.linger ? 'Linger enabled' : 'Linger disabled'}</Badge>
            <Badge tone="zinc">
              <KeyRound className="size-3" />
              {user.ssh_keys_count} SSH keys
            </Badge>
            <Badge tone="zinc" className="font-mono">
              {user.shell}
            </Badge>
          </div>
          <Button size="sm" variant="secondary" icon={RefreshCw} loading={loading} onClick={() => void load()}>
            Refresh
          </Button>
        </div>

        {error && <Notice tone="rose">Could not load user services: {error}</Notice>}

        <section>
          <h3 className="mb-2.5 flex items-center gap-2 text-sm font-semibold text-zinc-100">
            <Container className="size-4 text-violet-300" />
            Rootless Podman containers
            <Badge tone="zinc">{data?.podman_containers.length ?? 0}</Badge>
          </h3>
          {loading && !data ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Skeleton className="h-28 rounded-xl" />
              <Skeleton className="h-28 rounded-xl" />
            </div>
          ) : !data || data.podman_containers.length === 0 ? (
            <div className="rounded-xl border border-dashed border-white/10 bg-white/[0.015] px-4 py-5 text-xs leading-relaxed text-zinc-500">
              {user.has_podman_socket
                ? 'No rootless Podman containers are running for this user yet.'
                : 'This user does not have an active rootless Podman socket. A socket is usually created after the first rootless container runs or by enabling the podman.socket user unit.'}
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {data.podman_containers.map((c) => {
                const running = isContainerRunning(c.state);
                return (
                  <div key={`${c.runtime_id}:${c.id}`} className="rounded-xl border border-white/[0.07] bg-black/20 p-3.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-zinc-100">{c.name}</p>
                        <p className="mt-0.5 truncate font-mono text-[10px] text-zinc-500" title={c.image}>
                          {c.image}
                        </p>
                      </div>
                      <Badge tone={containerStateTone(c.state)} dot pulse={running}>
                        <span className="capitalize">{c.state}</span>
                      </Badge>
                    </div>
                    <p className="mt-2 truncate text-[11px] text-zinc-500" title={c.status}>
                      {c.status || '—'}
                    </p>
                    {(c.ports ?? []).length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1">
                        {c.ports.slice(0, 3).map((p) => (
                          <span
                            key={p}
                            className="rounded border border-white/10 bg-black/30 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400"
                          >
                            {p}
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="mt-3 flex items-center justify-between gap-2 border-t border-white/[0.06] pt-2.5">
                      <span className="font-mono text-[10px] text-zinc-600" title={c.id}>
                        {shortId(c.id, 12)} · {c.runtime_id}
                      </span>
                      <Button size="xs" variant="secondary" icon={Terminal} onClick={() => openShell(c)}>
                        Shell
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section>
          <h3 className="mb-2.5 flex items-center gap-2 text-sm font-semibold text-zinc-100">
            <Server className="size-4 text-cyan-300" />
            systemd --user units
            <Badge tone="zinc">{data?.systemd_user_units.length ?? 0}</Badge>
          </h3>
          {loading && !data ? (
            <Skeleton className="h-32 w-full rounded-xl" />
          ) : !data || data.systemd_user_units.length === 0 ? (
            <div className="rounded-xl border border-dashed border-white/10 bg-white/[0.015] px-4 py-5 text-xs leading-relaxed text-zinc-500">
              No user-level systemd units were found for this account.
            </div>
          ) : (
            <div className="space-y-1.5">
              {data.systemd_user_units.map((unit) => (
                <UserUnitRow key={unit.name} unit={unit} />
              ))}
            </div>
          )}
        </section>
      </div>
    </Drawer>
  );
}

function unitTone(active: string): 'emerald' | 'rose' | 'amber' | 'zinc' {
  const a = active.toLowerCase();
  if (a === 'active') return 'emerald';
  if (a === 'failed') return 'rose';
  if (a === 'activating' || a === 'deactivating' || a === 'reloading') return 'amber';
  return 'zinc';
}

function UserUnitRow({ unit }: { unit: SystemdUnit }) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-white/[0.06] bg-white/[0.02] px-3.5 py-2.5">
      <StatusDot
        status={unit.active === 'active' ? 'up' : unit.active === 'failed' ? 'down' : 'unknown'}
        pulse={unit.active === 'active'}
      />
      <div className="min-w-0 flex-1">
        <p className="truncate font-mono text-xs text-zinc-200">{unit.name}</p>
        <p className="truncate text-[11px] text-zinc-500">{unit.description || unit.load}</p>
      </div>
      <Badge tone={unitTone(unit.active)}>
        {unit.active} · {unit.sub}
      </Badge>
    </div>
  );
}

/* ================================================================== */
/* DSD users & audit log                                               */
/* ================================================================== */

function DsdUsersTab({ currentUserId, currentRole }: { currentUserId: number | null; currentRole: Role }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [data, setData] = useState<DsdUsersResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [auditQuery, setAuditQuery] = useState('');

  const isAdmin = currentRole === 'admin';

  const load = useCallback(async (silent = false) => {
    if (!isAdmin) {
      setLoading(false);
      return;
    }
    if (!silent) setLoading(true);
    try {
      const res = await api<DsdUsersResponse>('/api/users/dsd');
      setData({ users: res.users ?? [], audit_log: res.audit_log ?? [] });
      setError(null);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!isAdmin) {
    return (
      <Card className="p-6">
        <Notice tone="amber">
          Administrator access is required to view and manage DSD accounts and audit logs.
        </Notice>
      </Card>
    );
  }

  const refresh = () => {
    setRefreshing(true);
    void load(true);
  };

  const deleteUser = async (u: UserInfo) => {
    const ok = await confirm({
      title: `Delete DSD user "${u.username}"?`,
      description: 'This revokes their dashboard sessions and removes their DSD account. The Linux user, if any, is not touched.',
      confirmLabel: 'Delete User',
      danger: true,
    });
    if (!ok) return;
    setDeletingId(u.id);
    try {
      await api(`/api/users/dsd/${u.id}`, { method: 'DELETE' });
      toast.success(`DSD user "${u.username}" deleted`);
      await load(true);
    } catch (err) {
      toast.error('Could not delete user', getErrorMessage(err));
    } finally {
      setDeletingId(null);
    }
  };

  const audit = data?.audit_log ?? [];
  const filteredAudit = useMemo(() => {
    const q = auditQuery.trim().toLowerCase();
    const sorted = [...audit].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    if (!q) return sorted;
    return sorted.filter((e) =>
      [e.username, e.action, e.target, formatDateTime(e.created_at)].join(' ').toLowerCase().includes(q),
    );
  }, [audit, auditQuery]);

  return (
    <div className="space-y-5">
      {/* DSD users */}
      <Card className="p-5">
        <SectionTitle
          title="Dashboard users"
          description="Role-based access control for signing in to DSD (admin, operator, viewer)"
          icon={ShieldCheck}
          actions={
            <>
              <IconButton label="Reload DSD users and audit log" icon={RefreshCw} loading={refreshing} onClick={refresh} />
              <Button
                variant="primary"
                size="sm"
                icon={UserPlus}
                disabled={!isAdmin}
                title={isAdmin ? undefined : 'Admin role required to add DSD users'}
                onClick={() => setAddOpen(true)}
              >
                Add DSD User
              </Button>
            </>
          }
        />

        {error && !data && (
          <Notice
            tone="rose"
            className="mt-4"
            action={
              <Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => void load()}>
                Retry
              </Button>
            }
          >
            Could not load DSD users: {error}
          </Notice>
        )}

        <div className="mt-4">
          {loading && !data ? (
            <div className="space-y-2">
              {Array.from({ length: 3 }).map((_, i) => (
                <Skeleton key={i} className="h-14 w-full" />
              ))}
            </div>
          ) : !data || data.users.length === 0 ? (
            <EmptyState icon={Users} title="No DSD users" description="Create a dashboard account to get started." />
          ) : (
            <div className="overflow-x-auto rounded-xl border border-white/[0.07]">
              <table className="w-full min-w-[620px] text-left text-sm">
                <thead>
                  <tr className="border-b border-white/[0.07] bg-white/[0.02] text-[10px] uppercase tracking-wider text-zinc-500">
                    <th className="px-4 py-2.5 font-semibold">Username</th>
                    <th className="px-3 py-2.5 font-semibold">Role</th>
                    <th className="px-3 py-2.5 font-semibold">Created</th>
                    <th className="px-3 py-2.5 text-right font-semibold">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05]">
                  {data.users.map((u) => {
                    const isSelf = currentUserId !== null && u.id === currentUserId;
                    return (
                      <tr key={u.id} className="transition-colors hover:bg-white/[0.025]">
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2.5">
                            <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-emerald-400/25 to-cyan-400/15 text-xs font-semibold uppercase text-emerald-200 ring-1 ring-white/10">
                              {u.username.slice(0, 1)}
                            </div>
                            <div>
                              <p className="font-medium text-zinc-100">
                                {u.username}
                                {isSelf && <span className="ml-1.5 text-[11px] font-normal text-zinc-500">(you)</span>}
                              </p>
                              <p className="font-mono text-[10px] text-zinc-600">ID {u.id}</p>
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <RoleBadge role={u.role} />
                        </td>
                        <td className="px-3 py-3 text-xs text-zinc-500" title={formatDateTime(u.created_at)}>
                          {formatRelative(u.created_at)}
                        </td>
                        <td className="px-3 py-3 text-right">
                          <IconButton
                            label={isSelf ? 'You cannot delete your own account' : `Delete ${u.username}`}
                            icon={Trash2}
                            tone="danger"
                            disabled={!isAdmin || isSelf || deletingId === u.id}
                            loading={deletingId === u.id}
                            onClick={() => void deleteUser(u)}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Card>

      {/* Audit log */}
      <Card className="p-5">
        <SectionTitle
          title="Audit log"
          description="Chronological record of dashboard actions, deployments and account changes"
          icon={ScrollText}
          actions={
            <div className="relative w-full sm:w-64">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-zinc-500" />
              <input
                className="input h-9 pl-8 text-xs"
                placeholder="Filter user, action, target…"
                value={auditQuery}
                onChange={(e) => setAuditQuery(e.target.value)}
                aria-label="Filter audit log"
              />
            </div>
          }
        />

        <div className="mt-4">
          {loading && !data ? (
            <Skeleton className="h-48 w-full" />
          ) : audit.length === 0 ? (
            <EmptyState
              icon={ScrollText}
              title="No audit events yet"
              description="Actions performed in DSD — logins, container operations, deploys and setting changes — will be recorded here."
            />
          ) : filteredAudit.length === 0 ? (
            <p className="rounded-xl border border-dashed border-white/10 px-4 py-6 text-center text-xs text-zinc-500">
              No audit entries match “{auditQuery}”.
            </p>
          ) : (
            <>
              <div className="hidden overflow-x-auto rounded-xl border border-white/[0.07] md:block">
                <table className="w-full min-w-[680px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-white/[0.07] bg-white/[0.02] text-[10px] uppercase tracking-wider text-zinc-500">
                      <th className="px-4 py-2.5 font-semibold">Time</th>
                      <th className="px-3 py-2.5 font-semibold">User</th>
                      <th className="px-3 py-2.5 font-semibold">Action</th>
                      <th className="px-3 py-2.5 font-semibold">Target</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05]">
                    {filteredAudit.slice(0, 200).map((entry) => (
                      <AuditRow key={entry.id} entry={entry} />
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="space-y-2 md:hidden">
                {filteredAudit.slice(0, 200).map((entry) => (
                  <div key={entry.id} className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-3">
                    <div className="flex items-center justify-between gap-2">
                      <Badge tone="cyan" className="font-mono">
                        {entry.action}
                      </Badge>
                      <span className="text-[11px] text-zinc-500" title={formatDateTime(entry.created_at)}>
                        {formatRelative(entry.created_at)}
                      </span>
                    </div>
                    <p className="mt-2 break-all font-mono text-[11px] text-zinc-300">{entry.target || '—'}</p>
                    <p className="mt-1 text-[11px] text-zinc-500">by {entry.username}</p>
                  </div>
                ))}
              </div>
              {filteredAudit.length > 200 && (
                <p className="mt-2 text-center text-[11px] text-zinc-600">
                  Showing the 200 most recent of {filteredAudit.length} entries.
                </p>
              )}
            </>
          )}
        </div>
      </Card>

      {addOpen && (
        <AddDsdUserModal
          onClose={() => setAddOpen(false)}
          onCreated={() => {
            void load(true);
          }}
        />
      )}
    </div>
  );
}

function AuditRow({ entry }: { entry: AuditEntry }) {
  return (
    <tr className="transition-colors hover:bg-white/[0.025]">
      <td className="whitespace-nowrap px-4 py-2.5 text-xs text-zinc-500" title={formatDateTime(entry.created_at)}>
        <span className="inline-flex items-center gap-1.5">
          <Clock className="size-3.5 text-zinc-600" />
          {formatRelative(entry.created_at)}
        </span>
      </td>
      <td className="px-3 py-2.5 text-xs font-medium text-zinc-200">
        <Link to="/users" className="hover:text-emerald-300">
          {entry.username}
        </Link>
      </td>
      <td className="px-3 py-2.5">
        <Badge tone="cyan" className="font-mono">
          {entry.action}
        </Badge>
      </td>
      <td className="max-w-[360px] px-3 py-2.5">
        <p className="truncate font-mono text-[11px] text-zinc-400" title={entry.target}>
          {entry.target || '—'}
        </p>
      </td>
    </tr>
  );
}

function AddDsdUserModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const toast = useToast();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>('operator');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const name = username.trim();
    if (!name) {
      setError('Enter a username.');
      return;
    }
    if (password.length < 6) {
      setError('Password must be at least 6 characters long.');
      return;
    }
    setSaving(true);
    try {
      await api('/api/users/dsd', {
        method: 'POST',
        body: { username: name, password, role },
      });
      toast.success(`DSD user "${name}" created`, `Role: ${role}`);
      onCreated();
      onClose();
    } catch (err) {
      const msg = getErrorMessage(err);
      setError(msg);
      toast.error('Could not create DSD user', msg);
    } finally {
      setSaving(false);
    }
  };

  const roleInfo: Record<Role, string> = {
    admin: 'Full access: users, settings, updates, deploys, and destructive actions.',
    operator: 'Day-to-day operations: manage containers, stacks, updates and alerts.',
    viewer: 'Read-only access to dashboards, logs and status pages.',
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Add DSD User"
      description="Create a dashboard login with a specific role."
      icon={UserPlus}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="add-dsd-user-form" loading={saving}>
            Create DSD User
          </Button>
        </>
      }
    >
      <form id="add-dsd-user-form" onSubmit={onSubmit} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Username" htmlFor="dsd-username">
            <input
              id="dsd-username"
              className="input"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g. alex"
              autoFocus
              autoComplete="off"
              disabled={saving}
            />
          </Field>
          <Field label="Password" htmlFor="dsd-password" hint="At least 6 characters.">
            <input
              id="dsd-password"
              type="password"
              className="input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              autoComplete="new-password"
              disabled={saving}
            />
          </Field>
        </div>

        <Field label="Role" htmlFor="dsd-role">
          <select
            id="dsd-role"
            className="input"
            value={role}
            onChange={(e) => setRole(e.target.value as Role)}
            disabled={saving}
          >
            <option value="admin">Admin</option>
            <option value="operator">Operator</option>
            <option value="viewer">Viewer</option>
          </select>
        </Field>
        <p className="rounded-xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-3 text-xs leading-relaxed text-zinc-400">
          <span className="font-medium capitalize text-zinc-200">{role}:</span> {roleInfo[role]}
        </p>

        {error && <Notice tone="rose">{error}</Notice>}
        <span className={classNames('hidden', buttonClasses())} aria-hidden />
      </form>
    </Modal>
  );
}
