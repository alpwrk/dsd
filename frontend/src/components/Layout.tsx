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
    return { label: 'Checking…', dot: 'bg-neutral-500', tone: 'text-neutral-400', pulse: false };
  }
  if (!tailscale) {
    return { label: 'Unavailable', dot: 'bg-neutral-500', tone: 'text-neutral-400', pulse: false };
  }
  if (!tailscale.installed || tailscale.backend_state === 'NotInstalled') {
    return { label: 'Not installed', dot: 'bg-amber-400', tone: 'text-amber-400', pulse: false };
  }
  if (tailscale.backend_state === 'Running') {
    return {
      label: tailscale.serve_enabled ? 'Connected · HTTPS' : 'Connected',
      dot: 'bg-emerald-400',
      tone: 'text-emerald-400',
      pulse: true,
    };
  }
  if (tailscale.backend_state === 'NeedsLogin') {
    return { label: 'Needs login', dot: 'bg-amber-400', tone: 'text-amber-400', pulse: true };
  }
  return { label: 'Stopped', dot: 'bg-neutral-500', tone: 'text-neutral-400', pulse: false };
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
    <div className="flex h-full min-h-0 flex-col bg-black">
      {/* Brand header — T3 Code compact 52px chrome */}
      <div
        className={classNames(
          'flex h-[52px] shrink-0 items-center gap-2.5 border-b border-white/[0.08] px-3',
          collapsed && 'lg:justify-center lg:px-0',
        )}
      >
        <Link to="/" className="flex min-w-0 items-center gap-2.5" title="DSD — Dank Server Dashboard">
          <Logo className="size-7" />
          <div className={classNames('min-w-0', collapsed && 'lg:hidden')}>
            <div className="flex items-center gap-1.5">
              <span className="text-[13px] font-semibold leading-none tracking-tight text-[#f1f3f7]">DSD</span>
              <span className="rounded bg-white/[0.05] px-1.5 py-0.5 font-mono text-[10px] leading-none text-neutral-400">
                v{APP_VERSION}
              </span>
            </div>
            <p className="mt-0.5 truncate text-[11px] text-neutral-500">Dank Server Dashboard</p>
          </div>
        </Link>
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          className="ml-auto rounded-md p-1.5 text-neutral-400 hover:bg-white/[0.06] hover:text-neutral-100 lg:hidden"
          aria-label="Close navigation"
        >
          <X className="size-4" />
        </button>
      </div>

      {/* Navigation — quiet monochrome T3 rows */}
      <nav className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 py-2.5">
        <p
          className={classNames(
            'mb-1.5 px-2.5 text-[10px] font-medium uppercase tracking-[0.1em] text-neutral-500',
            collapsed && 'lg:hidden',
          )}
        >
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
                  'group flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] font-medium transition-colors duration-100',
                  collapsed && 'lg:justify-center lg:px-0',
                  isActive
                    ? 'bg-[#191a1d] text-[#f1f3f7]'
                    : 'text-neutral-400 hover:bg-white/[0.05] hover:text-neutral-100',
                )
              }
            >
              {({ isActive }) => (
                <>
                  <Icon
                    className={classNames(
                      'size-[15px] shrink-0 transition-colors',
                      isActive ? 'text-[#f1f3f7]' : 'text-neutral-500 group-hover:text-neutral-300',
                    )}
                  />
                  <span className={classNames('truncate', collapsed && 'lg:hidden')}>{item.label}</span>
                  {item.to === '/alerts' && activeAlerts > 0 && (
                    <span
                      className={classNames(
                        'ml-auto rounded bg-red-500/16 px-1.5 py-px text-[10px] font-medium leading-4 text-red-400 tnum',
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

      {/* Compact status footer */}
      <div className="shrink-0 space-y-1 border-t border-white/[0.08] p-2">
        <Link
          to="/tailscale"
          title={collapsed ? `Tailscale — ${ts.label}` : undefined}
          className={classNames(
            'group flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 transition-colors hover:bg-white/[0.05]',
            collapsed && 'lg:justify-center lg:px-0',
          )}
        >
          <span className="relative flex size-4 shrink-0 items-center justify-center">
            <Network className={classNames('size-3.5', ts.tone)} />
            <span className={classNames('absolute -right-0.5 -top-0.5 size-1.5 rounded-full ring-2 ring-black', ts.dot)}>
              {ts.pulse && (
                <span className={classNames('absolute inline-flex size-full animate-ping rounded-full opacity-60', ts.dot)} />
              )}
            </span>
          </span>
          <span className={classNames('min-w-0 flex-1', collapsed && 'lg:hidden')}>
            <span className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-neutral-300">Tailscale</span>
              <span className={classNames('truncate text-[11px]', ts.tone)}>{ts.label}</span>
            </span>
          </span>
        </Link>

        <Link
          to="/alerts"
          title={collapsed ? `Active alerts — ${activeAlerts}` : undefined}
          className={classNames(
            'group flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 transition-colors hover:bg-white/[0.05]',
            collapsed && 'lg:justify-center lg:px-0',
          )}
        >
          <span className="relative flex size-4 shrink-0 items-center justify-center">
            <BellRing className={classNames('size-3.5', activeAlerts > 0 ? 'text-red-400' : 'text-neutral-500')} />
            {collapsed && activeAlerts > 0 && (
              <span className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-red-400 ring-2 ring-black lg:block" />
            )}
          </span>
          <span className={classNames('min-w-0 flex-1', collapsed && 'lg:hidden')}>
            <span className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-neutral-300">Alerts</span>
              <span className={classNames('text-[11px] tnum', activeAlerts > 0 ? 'text-red-400' : 'text-neutral-500')}>
                {activeAlerts > 0 ? `${activeAlerts} firing` : 'All clear'}
              </span>
            </span>
          </span>
        </Link>

        <div className="my-1 h-px bg-white/[0.06]" />

        <div
          className={classNames(
            'flex items-center gap-2 rounded-lg px-2 py-1.5',
            collapsed && 'lg:flex-col lg:gap-1 lg:px-0',
          )}
        >
          <div className="flex size-7 shrink-0 items-center justify-center rounded-md border border-white/[0.1] bg-[#141416] text-xs font-medium uppercase text-neutral-200">
            {user?.username.slice(0, 1) ?? '?'}
          </div>
          <div className={classNames('min-w-0 flex-1', collapsed && 'lg:hidden')}>
            <div className="flex items-center gap-1.5">
              <p className="truncate text-xs font-medium text-[#f1f3f7]">{user?.username}</p>
              <RoleBadge role={user?.role ?? 'viewer'} />
            </div>
          </div>
          <IconButton
            label="Sign out"
            icon={LogOut}
            onClick={() => void logout()}
            className={classNames('size-7 hover:bg-red-500/14 hover:text-red-300', collapsed && 'lg:hidden')}
          />
        </div>

        <button
          type="button"
          onClick={() => setCollapsed((c) => !c)}
          className="hidden w-full items-center justify-center gap-1.5 rounded-md py-1 text-[11px] text-neutral-500 transition-colors hover:bg-white/[0.05] hover:text-neutral-300 lg:flex"
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {collapsed ? <ChevronRight className="size-3.5" /> : <ChevronLeft className="size-3.5" />}
          {!collapsed && 'Collapse'}
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex h-screen w-full overflow-hidden bg-black text-[#f1f3f7]">
      {/* Mobile backdrop */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/75 backdrop-blur-xs lg:hidden"
          onClick={() => setMobileOpen(false)}
          aria-hidden
        />
      )}

      {/* Sidebar */}
      <aside
        className={classNames(
          'fixed inset-y-0 left-0 z-40 w-[252px] border-r border-white/[0.08] bg-black transition-transform duration-150 lg:static lg:z-auto lg:translate-x-0',
          mobileOpen ? 'translate-x-0' : '-translate-x-full',
          collapsed ? 'lg:w-[60px]' : 'lg:w-[240px]',
        )}
      >
        {sidebar}
      </aside>

      {/* Main workspace column */}
      <div className="flex h-full min-w-0 flex-1 flex-col bg-black">
        <header className="z-20 flex h-[52px] shrink-0 items-center gap-3 border-b border-white/[0.08] bg-black/90 px-3 backdrop-blur-md sm:px-5">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            className="rounded-md p-1.5 text-neutral-400 hover:bg-white/[0.06] hover:text-neutral-100 lg:hidden"
            aria-label="Open navigation"
          >
            <Menu className="size-4" />
          </button>

          <div className="flex min-w-0 items-center gap-2">
            <h1 className="truncate text-[13px] font-medium text-[#f1f3f7]">{currentTitle}</h1>
            {snapshot && (
              <>
                <span className="hidden text-neutral-700 sm:inline">/</span>
                <span className="hidden truncate font-mono text-[11px] text-neutral-500 sm:inline">
                  {snapshot.hostname} · {snapshot.os}
                </span>
              </>
            )}
          </div>

          <div className="ml-auto flex items-center gap-2">
            {snapshot && (
              <span className="hidden items-center gap-1.5 text-[11px] text-neutral-500 md:flex">
                <span>Uptime</span>
                <span className="mono text-neutral-300">{formatUptime(snapshot.uptime_secs)}</span>
              </span>
            )}
            <span className="hidden h-3.5 w-px bg-white/[0.08] md:block" />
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
              className="inline-flex h-7 items-center gap-1.5 rounded-[var(--control-radius)] border border-white/[0.11] bg-white/[0.03] px-2.5 text-xs font-medium text-neutral-300 transition-colors hover:border-white/[0.18] hover:bg-white/[0.07] hover:text-[#f1f3f7]"
              title="Open web terminal"
            >
              <SquareTerminal className="size-3.5 text-neutral-400" />
              <span className="hidden sm:inline">Terminal</span>
            </Link>
            {user?.role === 'admin' && (
              <Link
                to="/alerts"
                className="hidden h-7 w-7 items-center justify-center rounded-[var(--control-radius)] border border-white/[0.11] bg-white/[0.03] text-neutral-400 transition-colors hover:border-white/[0.18] hover:bg-white/[0.07] hover:text-[#f1f3f7] sm:inline-flex"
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
            <div className="mx-auto w-full max-w-[1440px] p-4 sm:p-5 lg:p-6">
              <Outlet />
            </div>
          </main>
        )}
      </div>
    </div>
  );
}
