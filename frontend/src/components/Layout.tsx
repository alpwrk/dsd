import { memo, useEffect, useState } from 'react';
import { distroKey, DISTRO_LOGOS } from '../lib/distros';
import { NotificationBell } from './NotificationControl';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  BellRing,
  Boxes,
  Check,
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  LayoutDashboard,
  LogOut,
  Menu,
  Power,
  RefreshCw,
  Server,
  Settings2,
  SquareTerminal,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useTelemetry } from '../contexts/TelemetryContext';
import { useStatus } from '../contexts/StatusContext';
import { useFileManager } from '../contexts/FileManagerContext';
import { classNames, formatBytes } from '../lib/format';
import { DockerIcon, TailscaleIcon } from './BrandIcons';
import { type IconComponent } from './ui';
import { PowerModal } from './PowerModal';
import { SelfUpdateModal } from './SelfUpdateModal';

interface NavItem {
  to: string;
  label: string;
  icon: IconComponent;
}

const NAV_GROUPS: { label: string; items: NavItem[] }[] = [
  {
    label: 'Monitor',
    items: [
      { to: '/', label: 'Overview', icon: LayoutDashboard },
      { to: '/containers', label: 'Containers & Stacks', icon: Boxes },
      { to: '/appstore', label: 'Docker Hub', icon: DockerIcon },
      { to: '/updates', label: 'Updates', icon: RefreshCw },
    ],
  },
  {
    label: 'System',
    items: [
      { to: '/tailscale', label: 'Tailscale', icon: TailscaleIcon },
      { to: '/infrastructure', label: 'Infrastructure', icon: Server },
      { to: '/files', label: 'Files', icon: FolderOpen },
      { to: '/terminal', label: 'Terminal', icon: SquareTerminal },
      { to: '/alerts', label: 'Alerts', icon: BellRing },
    ],
  },
  {
    label: 'Admin',
    items: [
      { to: '/users', label: 'Services', icon: Users },
      { to: '/settings', label: 'Settings', icon: Settings2 },
    ],
  },
];

function tailscaleSummary(tailscale: ReturnType<typeof useStatus>['tailscale'], loading: boolean) {
  if (loading && !tailscale) {
    return { label: 'Checking', dot: 'bg-[#8c8c8c]' };
  }
  if (!tailscale) {
    return { label: 'Unavailable', dot: 'bg-[#8c8c8c]' };
  }
  if (!tailscale.installed || tailscale.backend_state === 'NotInstalled') {
    return { label: 'Not installed', dot: 'bg-[#e0a542]' };
  }
  if (tailscale.backend_state === 'Running') {
    return {
      label: tailscale.serve_enabled ? 'Connected · HTTPS' : 'Connected',
      dot: 'bg-[#3ea376]/85',
    };
  }
  if (tailscale.backend_state === 'NeedsLogin') {
    return { label: 'Needs login', dot: 'bg-[#e0a542]' };
  }
  return { label: 'Stopped', dot: 'bg-[#8c8c8c]' };
}

function HeaderHostStatus() {
  const { snapshot } = useTelemetry();
  useEffect(() => {
    document.title = snapshot?.hostname || 'dsd';
  }, [snapshot?.hostname]);
  return (
    <>
      <span className="mono min-w-0 truncate text-xs font-semibold text-[#ffffff]">
        {snapshot?.hostname || 'DSD'}
      </span>
      <DistroLogo osId={snapshot?.os_id} />
    </>
  );
}

export function Layout() {
  const location = useLocation();
  const { user, authMode, logout } = useAuth();
  const { showTailscale, tailscale, tailscaleLoading, activeAlerts } = useStatus();

  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('dsd.sidebar.collapsed') === '1';
    } catch {
      return false;
    }
  });
  const [mobileOpen, setMobileOpen] = useState(false);
  const [powerOpen, setPowerOpen] = useState(false);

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

  const isFullHeight = location.pathname === '/terminal' || location.pathname === '/files';
  const ts = tailscaleSummary(tailscale, tailscaleLoading);

  const sidebar = (
    <div className="flex h-full min-h-0 flex-col bg-[#000000]">
      {/* Mobile-only close header */}
      <div className="flex h-14 shrink-0 items-center justify-end border-b border-white/[0.09] px-3 lg:hidden">
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          className="p-2.5 text-[#8c8c8c] transition-colors duration-120 ease-out hover:bg-white/[0.06] hover:text-[#ffffff]"
          aria-label="Close navigation"
        >
          <X className="size-4" />
        </button>
      </div>

      {/* Navigation with minimal color/border transition */}
      <nav className="scroll-pane min-h-0 flex-1 overflow-y-auto px-3 py-4">
        <div className="space-y-6">
          {NAV_GROUPS.map((group) => (
            <div key={group.label}>
              {group.label === 'Monitor' ? (
                <div
                  className={classNames(
                    'mb-2 flex items-center gap-2',
                    collapsed ? 'lg:justify-center lg:px-0' : 'justify-between px-2.5',
                  )}
                >
                  <p className={classNames('text-xs font-semibold text-[#8c8c8c]', collapsed && 'lg:hidden')}>
                    {group.label}
                  </p>
                  <button
                    type="button"
                    onClick={() => setCollapsed((c) => !c)}
                    className="hidden size-6 shrink-0 items-center justify-center text-[#8c8c8c] transition-colors duration-120 ease-out hover:bg-white/[0.06] hover:text-[#ffffff] lg:inline-flex"
                    title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                    aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                  >
                    {collapsed ? <ChevronRight className="size-3.5" /> : <ChevronLeft className="size-3.5" />}
                  </button>
                </div>
              ) : (
                <p
                  className={classNames(
                    'mb-2 px-2.5 text-xs font-semibold text-[#8c8c8c]',
                    collapsed && 'lg:hidden',
                  )}
                >
                  {group.label}
                </p>
              )}
              <div className="space-y-1">
                {group.items.map((item) => {
                  if (!showTailscale && item.to === '/tailscale') return null;
                  const Icon = item.icon;
                  return (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      end={item.to === '/'}
                      title={collapsed ? item.label : undefined}
                      className={({ isActive }) =>
                        classNames(
                          'group flex h-11 items-center gap-2.5 border px-2.5 text-[13px] transition-[background-color,border-color,color] duration-120 ease-out lg:h-8',
                          collapsed && 'lg:justify-center lg:px-0',
                          isActive
                            ? 'border-white/[0.1] bg-[#1a1a1a] font-semibold text-[#ffffff]'
                            : 'border-transparent font-medium text-[#b3b3b3] hover:bg-white/[0.04] hover:text-[#ffffff]',
                        )
                      }
                    >
                      {({ isActive }) => (
                        <>
                          <Icon
                            className={classNames(
                              'size-4 shrink-0 transition-colors duration-120 ease-out',
                              isActive ? 'text-[#ffffff]' : 'text-[#8c8c8c] group-hover:text-[#ffffff]',
                            )}
                          />
                          <span className={classNames('truncate', collapsed && 'lg:hidden')}>{item.label}</span>
                          {item.to === '/tailscale' && (
                            <span
                              role="img"
                              className={classNames(
                                'ml-auto size-2 shrink-0',
                                ts.dot,
                                collapsed && 'lg:hidden',
                              )}
                              title={`Tailscale: ${ts.label}`}
                              aria-label={`Tailscale: ${ts.label}`}
                            />
                          )}
                          {item.to === '/alerts' && activeAlerts > 0 && (
                            <span
                              className={classNames(
                                'mono ml-auto text-xs font-semibold text-[#f59ea0]',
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
                {group.label === 'System' && (
                  <button
                    type="button"
                    onClick={() => {
                      setMobileOpen(false);
                      setPowerOpen(true);
                    }}
                    title={collapsed ? 'Power' : undefined}
                    className={classNames(
                      'group flex h-11 w-full items-center gap-2.5 border border-transparent px-2.5 text-[13px] font-medium text-[#b3b3b3] transition-[background-color,border-color,color] duration-120 ease-out hover:bg-white/[0.04] hover:text-[#ffffff] lg:h-8',
                      collapsed && 'lg:justify-center lg:px-0',
                    )}
                  >
                    <Power className="size-4 shrink-0 text-[#8c8c8c] transition-colors duration-120 ease-out group-hover:text-[#ffffff]" />
                    <span className={classNames('truncate', collapsed && 'lg:hidden')}>Power</span>
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </nav>

      {/* Minimal footer (host account name + Log out, no role/pfp) */}
      <div className="shrink-0 border-t border-white/[0.09] p-3">
        <div
          className={classNames(
            'flex items-center gap-2 px-2 py-1',
            collapsed && 'lg:justify-center lg:px-0',
          )}
        >
          <p
            className={classNames(
              'min-w-0 flex-1 truncate text-[13px] font-semibold text-[#ffffff]',
              collapsed && 'lg:hidden',
            )}
          >
            {user?.username}
          </p>
          {authMode !== 'disabled' && (
            <button
              type="button"
              onClick={() => void logout()}
              title="Log out"
              aria-label="Log out"
              className="flex size-8 shrink-0 items-center justify-center text-[#b3b3b3] transition-colors duration-120 ease-out hover:bg-[#e5484d]/14 hover:text-[#f59ea0]"
            >
              <LogOut className="size-4" />
            </button>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-[#0a0a0a] text-[#ffffff]">
      {/* Mobile backdrop */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/70 lg:hidden"
          onClick={() => setMobileOpen(false)}
          aria-hidden
        />
      )}

      {/* Sidebar */}
      <aside
        className={classNames(
          'fixed inset-y-0 left-0 z-40 w-60 border-r border-white/[0.09] bg-[#000000] transition-[transform,width] duration-180 ease-out lg:static lg:z-auto lg:translate-x-0',
          mobileOpen ? 'translate-x-0' : '-translate-x-full',
          collapsed ? 'lg:w-16' : 'lg:w-60',
        )}
      >
        {sidebar}
      </aside>

      {/* Main workspace column */}
      <div className="flex h-full min-w-0 flex-1 flex-col bg-[#0a0a0a]">
        <header
          className={classNames(
            'z-20 flex shrink-0 items-center gap-3 border-b border-white/[0.09] bg-[#0a0a0a] px-4 [padding-top:env(safe-area-inset-top)] sm:px-6',
            isFullHeight ? 'min-h-12 lg:hidden' : 'min-h-14',
          )}
        >
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            className="-ml-2 p-2.5 text-[#b3b3b3] transition-colors duration-120 ease-out hover:bg-white/[0.06] hover:text-[#ffffff] lg:hidden"
            aria-label="Open navigation"
          >
            <Menu className="size-4" />
          </button>

          <HeaderHostStatus />
          <NotificationBell />
        </header>

        {isFullHeight ? (
          <main className="min-h-0 flex-1 overflow-hidden">
            <Outlet />
          </main>
        ) : (
          <main className="scroll-pane min-h-0 flex-1 overflow-y-auto">
            <div key={location.pathname} className="animate-panel-in mx-auto w-full max-w-[1440px] p-4 sm:p-6">
              <Outlet />
            </div>
          </main>
        )}
      </div>

      <PowerModal open={powerOpen} onClose={() => setPowerOpen(false)} />

      {(user?.role === 'admin' || user?.role === 'operator') && (
        <SelfUpdateModal isAdmin={user.role === 'admin'} />
      )}

      <GlobalUploadTray />
    </div>
  );
}

const GlobalUploadTray = memo(function GlobalUploadTray() {
  const { uploads, cancelUpload, dismissUpload, clearFinishedUploads } = useFileManager();
  if (uploads.length === 0) return null;
  const activeCount = uploads.filter((u) => u.status === 'uploading').length;
  return (
    <div
      aria-label="Uploads"
      className="fixed bottom-3 left-3 right-3 z-50 border border-white/[0.12] bg-[#111111] [padding-bottom:env(safe-area-inset-bottom)] sm:bottom-4 sm:left-auto sm:right-4 sm:w-[360px]"
    >
      <div className="flex items-center justify-between border-b border-white/[0.09] px-3 py-2">
        <span className="inline-flex items-center gap-2 text-xs font-medium text-white">
          <Upload className="size-3.5 text-[#60a5fa]" />
          {activeCount > 0 ? `Transferring ${activeCount}` : 'Transfers'}
        </span>
        {activeCount < uploads.length && (
          <button
            type="button"
            onClick={clearFinishedUploads}
            className="text-[11px] text-[#8c8c8c] transition-colors hover:text-white"
          >
            Clear
          </button>
        )}
      </div>
      <div className="scroll-pane max-h-60 divide-y divide-white/[0.06] overflow-y-auto">
        {uploads.map((u) => {
          const pct = u.size > 0 ? Math.min(100, Math.round((u.loaded / u.size) * 100)) : 100;
          return (
            <div key={u.id} className="px-3 py-2 text-xs">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-white" title={`${u.account}:${u.dir}/${u.name}`}>
                  {u.name}
                </span>
                {u.status === 'done' ? (
                  <Check className="size-3.5 shrink-0 text-[#4cc38a]" />
                ) : u.status === 'cancelled' ? (
                  <span className="text-[11px] text-[#8c8c8c]">Cancelled</span>
                ) : u.status === 'error' ? (
                  <span className="text-[11px] text-[#e57376]">Error</span>
                ) : (
                  <span className="tnum shrink-0 text-[11px] text-[#8c8c8c]">
                    {pct}%{u.speedBps > 0 ? ` · ${formatBytes(u.speedBps)}/s` : ''}
                  </span>
                )}
                <button
                  type="button"
                  aria-label={u.status === 'uploading' ? `Cancel ${u.name}` : `Dismiss ${u.name}`}
                  onClick={() => (u.status === 'uploading' ? cancelUpload(u.id) : dismissUpload(u.id))}
                  className="inline-flex size-8 shrink-0 items-center justify-center text-[#8c8c8c] hover:text-white"
                >
                  <X className="size-3" />
                </button>
              </div>
              {u.status === 'uploading' && (
                <div className="mt-1.5 h-[2px] w-full bg-white/[0.08]">
                  <div className="h-full bg-[#2563eb]" style={{ width: `${pct}%` }} />
                </div>
              )}
              {u.error && <p className="mt-1 truncate text-[11px] text-[#e57376]">{u.error}</p>}
            </div>
          );
        })}
      </div>
    </div>
  );
});

function DistroLogo({ osId }: { osId?: string }) {
  const key = distroKey(osId);
  if (!key) return null;
  const logo = DISTRO_LOGOS[key];
  return (
    <svg viewBox="0 0 24 24" className="size-[18px] shrink-0" fill={logo.color} role="img" aria-label={`${key} logo`}>
      <path d={logo.path} />
    </svg>
  );
}
