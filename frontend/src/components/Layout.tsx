import { useEffect, useMemo, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  BellRing,
  Boxes,
  ChevronLeft,
  ChevronRight,
  LayoutDashboard,
  LogOut,
  Menu,
  Network,
  RefreshCw,
  Server,
  Settings2,
  SquareTerminal,
  Store,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useTelemetry } from '../contexts/TelemetryContext';
import { useStatus } from '../contexts/StatusContext';
import { APP_VERSION, classNames, formatUptime } from '../lib/format';
import { Badge, IconButton, RoleBadge } from './ui';
import { Logo } from './Logo';

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
}

const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'Overview', icon: LayoutDashboard },
  { to: '/containers', label: 'Containers & Stacks', icon: Boxes },
  { to: '/appstore', label: 'App Store', icon: Store },
  { to: '/updates', label: 'Updates', icon: RefreshCw },
  { to: '/tailscale', label: 'Tailscale Tunnel', icon: Network },
  { to: '/users', label: 'Users & Services', icon: Users },
  { to: '/infrastructure', label: 'Infrastructure', icon: Server },
  { to: '/terminal', label: 'Terminal', icon: SquareTerminal },
  { to: '/alerts', label: 'Alerts & Settings', icon: BellRing },
];

function tailscaleSummary(tailscale: ReturnType<typeof useStatus>['tailscale'], loading: boolean) {
  if (loading && !tailscale) {
    return { label: 'Checking…', dot: 'bg-zinc-500', tone: 'text-zinc-400', pulse: false, state: 'unknown' as const };
  }
  if (!tailscale) {
    return { label: 'Unavailable', dot: 'bg-zinc-500', tone: 'text-zinc-400', pulse: false, state: 'unknown' as const };
  }
  if (!tailscale.installed || tailscale.backend_state === 'NotInstalled') {
    return { label: 'Not installed', dot: 'bg-amber-400', tone: 'text-amber-300', pulse: false, state: 'warning' as const };
  }
  if (tailscale.backend_state === 'Running') {
    return {
      label: tailscale.serve_enabled ? 'Connected · HTTPS' : 'Connected',
      dot: 'bg-emerald-400',
      tone: 'text-emerald-300',
      pulse: true,
      state: 'up' as const,
    };
  }
  if (tailscale.backend_state === 'NeedsLogin') {
    return { label: 'Needs login', dot: 'bg-amber-400', tone: 'text-amber-300', pulse: true, state: 'warning' as const };
  }
  return { label: 'Stopped', dot: 'bg-zinc-400', tone: 'text-zinc-400', pulse: false, state: 'unknown' as const };
}

export function Layout() {
  const location = useLocation();
  const { user, logout } = useAuth();
  const { snapshot, connected, connecting } = useTelemetry();
  const { tailscale, tailscaleLoading, activeAlerts } = useStatus();

  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('dsd.sidebar.collapsed') === '1';
    } catch {
      return false;
    }
  });
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    try {
      window.localStorage.setItem('dsd.sidebar.collapsed', collapsed ? '1' : '0');
    } catch {
      // ignore
    }
  }, [collapsed]);

  const isTerminal = location.pathname === '/terminal';

  const currentTitle = useMemo(() => {
    const match =
      NAV_ITEMS.find((n) => n.to !== '/' && location.pathname.startsWith(n.to)) ??
      NAV_ITEMS.find((n) => n.to === location.pathname);
    return match?.label ?? 'DSD';
  }, [location.pathname]);

  const ts = tailscaleSummary(tailscale, tailscaleLoading);

  const sidebar = (
    <div className="flex h-full min-h-0 flex-col">
      {/* Brand */}
      <div
        className={classNames(
          'flex h-16 shrink-0 items-center gap-3 border-b border-white/[0.06] px-4',
          collapsed && 'lg:justify-center lg:px-0',
        )}
      >
        <Link to="/" className="flex min-w-0 items-center gap-3" title="DSD — Dank Server Dashboard">
          <Logo className="size-9" />
          <div className={classNames('min-w-0', collapsed && 'lg:hidden')}>
            <div className="flex items-center gap-2">
              <span className="text-base font-bold leading-none tracking-tight text-white">DSD</span>
              <span className="rounded-md border border-white/10 bg-white/[0.05] px-1.5 py-0.5 font-mono text-[10px] leading-none text-zinc-400">
                v{APP_VERSION}
              </span>
            </div>
            <p className="mt-1 truncate text-[11px] text-zinc-500">Dank Server Dashboard</p>
          </div>
        </Link>
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          className="ml-auto rounded-lg p-1.5 text-zinc-400 hover:bg-white/5 hover:text-zinc-100 lg:hidden"
          aria-label="Close navigation"
        >
          <X className="size-5" />
        </button>
      </div>

      {/* Nav */}
      <nav className="min-h-0 flex-1 space-y-1 overflow-y-auto px-3 py-4">
        <p className={classNames('mb-2 px-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-600', collapsed && 'lg:hidden')}>
          Workspace
        </p>
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              title={collapsed ? item.label : undefined}
              className={({ isActive }) =>
                classNames(
                  'group relative flex items-center gap-3 rounded-xl px-2.5 py-2 text-sm font-medium transition-all duration-150',
                  collapsed && 'lg:justify-center lg:px-0',
                  isActive
                    ? 'bg-gradient-to-r from-emerald-500/[0.16] to-emerald-500/[0.04] text-white ring-1 ring-emerald-500/20'
                    : 'text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100',
                )
              }
            >
              {({ isActive }) => (
                <>
                  <span
                    className={classNames(
                      'absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-emerald-400 transition-opacity',
                      isActive ? 'opacity-100' : 'opacity-0',
                      collapsed && 'lg:hidden',
                    )}
                  />
                  <Icon
                    className={classNames(
                      'size-[18px] shrink-0 transition-colors',
                      isActive ? 'text-emerald-300' : 'text-zinc-500 group-hover:text-zinc-300',
                    )}
                  />
                  <span className={classNames('truncate', collapsed && 'lg:hidden')}>{item.label}</span>
                  {item.to === '/alerts' && activeAlerts > 0 && (
                    <span
                      className={classNames(
                        'ml-auto rounded-full border border-rose-500/30 bg-rose-500/15 px-1.5 py-px text-[10px] font-semibold leading-4 text-rose-300 tnum',
                        collapsed && 'lg:hidden',
                      )}
                    >
                      {activeAlerts}
                    </span>
                  )}
                </>
              )}
            </NavLink>
          );
        })}
      </nav>

      {/* Status shortcuts + account */}
      <div className="shrink-0 space-y-2 border-t border-white/[0.06] p-3">
        <Link
          to="/tailscale"
          title={collapsed ? `Tailscale — ${ts.label}` : undefined}
          className={classNames(
            'group flex items-center gap-3 rounded-xl border border-white/[0.07] bg-white/[0.025] px-3 py-2.5 transition-colors hover:border-white/15 hover:bg-white/[0.05]',
            collapsed && 'lg:justify-center lg:px-0 lg:py-2',
          )}
        >
          <span className="relative flex size-5 shrink-0 items-center justify-center">
            <Network className={classNames('size-4', ts.tone)} />
            <span className={classNames('absolute -right-0.5 -top-0.5 size-2 rounded-full ring-2 ring-[#0d1016]', ts.dot)}>
              {ts.pulse && <span className={classNames('absolute inline-flex size-full animate-ping rounded-full opacity-60', ts.dot)} />}
            </span>
          </span>
          <span className={classNames('min-w-0 flex-1', collapsed && 'lg:hidden')}>
            <span className="block text-xs font-medium text-zinc-200">Tailscale</span>
            <span className={classNames('block truncate text-[11px]', ts.tone)}>{ts.label}</span>
          </span>
          <ChevronRight className={classNames('size-3.5 shrink-0 text-zinc-600 transition-transform group-hover:translate-x-0.5', collapsed && 'lg:hidden')} />
        </Link>

        <Link
          to="/alerts"
          title={collapsed ? `Active alerts — ${activeAlerts}` : undefined}
          className={classNames(
            'group flex items-center gap-3 rounded-xl border border-white/[0.07] bg-white/[0.025] px-3 py-2.5 transition-colors hover:border-white/15 hover:bg-white/[0.05]',
            collapsed && 'lg:justify-center lg:px-0 lg:py-2',
          )}
        >
          <span className="relative flex size-5 shrink-0 items-center justify-center">
            <BellRing className={classNames('size-4', activeAlerts > 0 ? 'text-rose-300' : 'text-zinc-500')} />
            {collapsed && activeAlerts > 0 && (
              <span className="absolute -right-1 -top-1 size-2 rounded-full bg-rose-400 ring-2 ring-[#0d1016] lg:block" />
            )}
          </span>
          <span className={classNames('min-w-0 flex-1', collapsed && 'lg:hidden')}>
            <span className="block text-xs font-medium text-zinc-200">Active alerts</span>
            <span className={classNames('block text-[11px]', activeAlerts > 0 ? 'text-rose-300' : 'text-zinc-500')}>
              {activeAlerts > 0 ? `${activeAlerts} firing` : 'All clear'}
            </span>
          </span>
          <span
            className={classNames(
              'rounded-full border px-1.5 py-px text-[10px] font-semibold leading-4 tnum',
              activeAlerts > 0
                ? 'border-rose-500/30 bg-rose-500/15 text-rose-300'
                : 'border-white/10 bg-white/[0.05] text-zinc-400',
              collapsed && 'lg:hidden',
            )}
          >
            {activeAlerts}
          </span>
        </Link>

        <div
          className={classNames(
            'flex items-center gap-2.5 rounded-xl border border-white/[0.07] bg-white/[0.025] p-2',
            collapsed && 'lg:flex-col lg:gap-1.5 lg:border-transparent lg:bg-transparent lg:p-0',
          )}
        >
          <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-emerald-400/30 to-cyan-400/20 text-sm font-semibold uppercase text-emerald-200 ring-1 ring-white/10">
            {user?.username.slice(0, 1) ?? '?'}
          </div>
          <div className={classNames('min-w-0 flex-1', collapsed && 'lg:hidden')}>
            <p className="truncate text-xs font-medium text-zinc-100">{user?.username}</p>
            <div className="mt-0.5">
              <RoleBadge role={user?.role ?? 'viewer'} />
            </div>
          </div>
          <IconButton
            label="Sign out"
            icon={LogOut}
            onClick={() => void logout()}
            className={classNames('hover:bg-rose-500/15 hover:text-rose-300', collapsed && 'lg:hidden')}
          />
        </div>

        <button
          type="button"
          onClick={() => setCollapsed((c) => !c)}
          className="hidden w-full items-center justify-center gap-1.5 rounded-lg py-1.5 text-[11px] text-zinc-500 transition-colors hover:bg-white/[0.05] hover:text-zinc-300 lg:flex"
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {collapsed ? <ChevronRight className="size-3.5" /> : <ChevronLeft className="size-3.5" />}
          {!collapsed && 'Collapse'}
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex h-screen w-full overflow-hidden bg-canvas text-zinc-100">
      {/* Mobile backdrop */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/65 backdrop-blur-sm lg:hidden"
          onClick={() => setMobileOpen(false)}
          aria-hidden
        />
      )}

      {/* Sidebar */}
      <aside
        className={classNames(
          'fixed inset-y-0 left-0 z-40 w-[272px] border-r border-white/[0.07] bg-[#0a0d12]/95 backdrop-blur-xl transition-transform duration-200 lg:static lg:z-auto lg:translate-x-0 lg:bg-[#0a0d12]',
          mobileOpen ? 'translate-x-0' : '-translate-x-full',
          collapsed ? 'lg:w-[76px]' : 'lg:w-[260px]',
        )}
      >
        {sidebar}
      </aside>

      {/* Main column */}
      <div className="flex h-full min-w-0 flex-1 flex-col">
        <header className="z-20 flex h-14 shrink-0 items-center gap-3 border-b border-white/[0.06] bg-canvas/85 px-3 backdrop-blur-xl sm:px-5">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            className="rounded-lg p-2 text-zinc-400 hover:bg-white/5 hover:text-zinc-100 lg:hidden"
            aria-label="Open navigation"
          >
            <Menu className="size-5" />
          </button>

          <div className="flex min-w-0 items-center gap-2">
            <h1 className="truncate text-sm font-semibold text-zinc-100">{currentTitle}</h1>
            {snapshot && (
              <>
                <span className="hidden text-zinc-700 sm:inline">/</span>
                <span className="hidden truncate text-xs text-zinc-500 sm:inline">
                  {snapshot.hostname} · {snapshot.os}
                </span>
              </>
            )}
          </div>

          <div className="ml-auto flex items-center gap-2 sm:gap-3">
            {snapshot && (
              <span className="hidden items-center gap-1.5 text-[11px] text-zinc-500 md:flex">
                <span className="text-zinc-600">Uptime</span>
                <span className="mono text-zinc-300">{formatUptime(snapshot.uptime_secs)}</span>
              </span>
            )}
            <span className="hidden h-4 w-px bg-white/10 md:block" />
            {connected ? (
              <Badge tone="emerald" dot pulse>
                Live
              </Badge>
            ) : connecting ? (
              <Badge tone="amber" dot pulse>
                Connecting
              </Badge>
            ) : (
              <Badge tone="rose" dot>
                Reconnecting
              </Badge>
            )}
            <Link
              to="/terminal"
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:border-emerald-500/30 hover:bg-emerald-500/10 hover:text-emerald-200"
              title="Open web terminal"
            >
              <SquareTerminal className="size-3.5" />
              <span className="hidden sm:inline">Terminal</span>
            </Link>
            {user?.role === 'admin' && (
              <Link
                to="/alerts"
                className="hidden items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:bg-white/[0.08] sm:inline-flex"
                title="Alerts & settings"
              >
                <Settings2 className="size-3.5" />
              </Link>
            )}
          </div>
        </header>

        {isTerminal ? (
          <main className="min-h-0 flex-1 overflow-hidden">
            <Outlet />
          </main>
        ) : (
          <main className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto w-full max-w-[1500px] p-4 sm:p-6 lg:p-8">
              <Outlet />
            </div>
          </main>
        )}
      </div>
    </div>
  );
}
