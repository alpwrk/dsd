import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Download, ExternalLink, RefreshCw, RotateCw, Save } from 'lucide-react';
import { api, getErrorMessage } from '../lib/api';
import { classNames, formatDateTime, formatRelative } from '../lib/format';
import type { AuthMode, SelfUpdateStatus, SettingsResponse } from '../types';
import { useAuth } from '../contexts/AuthContext';
import { useStatus } from '../contexts/StatusContext';
import { useTelemetry } from '../contexts/TelemetryContext';
import { useTerminals } from '../contexts/TerminalContext';
import { useFileManager } from '../contexts/FileManagerContext';
import {
  Badge,
  Button,
  Card,
  Field,
  Notice,
  PageHeader,
  SectionTitle,
  Skeleton,
  Toggle,
} from '../components/ui';
import { useConfirm } from '../components/Confirm';
import { useToast } from '../components/Toast';
import { applySelfUpdate, formatVersion } from '../components/SelfUpdateModal';
import { NotificationSettings } from '../components/NotificationControl';
import { SudoPasswordModal } from '../components/SudoPasswordModal';

export function SettingsPage() {
  const { user } = useAuth();
  const { showTailscale, setShowTailscale } = useStatus();
  const isAdmin = user?.role === 'admin';
  const canOperate = isAdmin || user?.role === 'operator';
  return (
    <div className="space-y-5">
      <PageHeader title="Settings" />
      <Card className="space-y-4 p-5">
        <SectionTitle title="Appearance" />
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-semibold text-white">Show Tailscale</p>
            <p className="mt-1 text-xs text-[#b3b3b3]">
              Show Tailscale in the sidebar and on the dashboard in this browser.
            </p>
          </div>
          <Toggle label="Show Tailscale" checked={showTailscale} onChange={setShowTailscale} />
        </div>
      </Card>
      <SettingsTab isAdmin={isAdmin} canOperate={canOperate} />
    </div>
  );
}

/* ================================================================== */
/* System settings                                                     */
/* ================================================================== */

function isValidHostname(name: string): boolean {
  if (!name || name.length > 63) return false;
  return name
    .split('.')
    .every((label) => /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label));
}

function SettingsTab({ isAdmin, canOperate }: { isAdmin: boolean; canOperate: boolean }) {
  const toast = useToast();
  const confirm = useConfirm();
  const { setIdleTimeoutMinutes, targets } = useTerminals();
  const { setIdleTimeoutHours } = useFileManager();
  const { refresh: refreshTelemetry } = useTelemetry();

  const { setAuthMode } = useAuth();
  const [authModeDraft, setAuthModeDraft] = useState<AuthMode>('always');
  const [authModeSaving, setAuthModeSaving] = useState(false);

  const [settings, setSettings] = useState<SettingsResponse | null>(null);
  const [intervalHours, setIntervalHours] = useState<string>('6');
  const [idleMinutes, setIdleMinutes] = useState<string>('180');
  const [fileIdleHours, setFileIdleHours] = useState<string>('3');
  const [hostnameDraft, setHostnameDraft] = useState('');
  const [hostnameError, setHostnameError] = useState<string | null>(null);
  const [savingHostname, setSavingHostname] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [suStatus, setSuStatus] = useState<SelfUpdateStatus | null>(null);
  const [suLoading, setSuLoading] = useState(true);
  const [suChecking, setSuChecking] = useState(false);
  const [suApplying, setSuApplying] = useState(false);
  const [suError, setSuError] = useState<string | null>(null);
  const [autoUpdateSaving, setAutoUpdateSaving] = useState(false);
  const [hostAutoSaving, setHostAutoSaving] = useState(false);
  const [hostSudoOpen, setHostSudoOpen] = useState(false);
  const [hostAutoPending, setHostAutoPending] = useState<boolean | null>(null);
  const [rebooting, setRebooting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api<SettingsResponse>('/api/settings');
      setSettings(res);
      setIntervalHours(String(res.update_check_interval_hours));
      setIdleMinutes(String(res.terminal_idle_timeout_minutes));
      const fmHours = res.file_manager_idle_timeout_hours ?? 3;
      setFileIdleHours(String(fmHours));
      setIdleTimeoutHours(fmHours);
      setHostnameDraft(res.hostname ?? '');
      setIdleTimeoutMinutes(res.terminal_idle_timeout_minutes);
      if (res.auth_mode) setAuthModeDraft(res.auth_mode);
      setError(null);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [setIdleTimeoutMinutes, setIdleTimeoutHours]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    const h = Number(intervalHours);
    const m = Number(idleMinutes);
    const fmH = Number(fileIdleHours);
    if (!Number.isInteger(h) || h < 0 || h > 168) {
      toast.error('Invalid update interval', 'Whole hours from 0 (manual) to 168');
      return;
    }
    if (!Number.isInteger(m) || m < 1 || m > 1440) {
      toast.error('Invalid terminal timeout', 'Whole minutes from 1 to 1440');
      return;
    }
    if (!Number.isInteger(fmH) || fmH < 1 || fmH > 168) {
      toast.error('Invalid file manager reset timeout', 'Whole hours from 1 to 168');
      return;
    }
    setSaving(true);
    try {
      const res = await api<SettingsResponse>('/api/settings', {
        method: 'PUT',
        body: {
          update_check_interval_hours: h,
          terminal_idle_timeout_minutes: m,
          file_manager_idle_timeout_hours: fmH,
        },
      });
      setSettings(res);
      setIntervalHours(String(res.update_check_interval_hours));
      setIdleMinutes(String(res.terminal_idle_timeout_minutes));
      const savedFmH = res.file_manager_idle_timeout_hours ?? fmH;
      setFileIdleHours(String(savedFmH));
      setIdleTimeoutHours(savedFmH);
      setHostnameDraft((prev) => res.hostname ?? prev);
      setIdleTimeoutMinutes(res.terminal_idle_timeout_minutes);
      toast.success('Settings saved');
    } catch (err) {
      toast.error('Could not save settings', getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const loadSelfUpdate = useCallback(
    async (check = false) => {
      if (check) setSuChecking(true);
      else setSuLoading(true);
      setSuError(null);
      try {
        const res = check
          ? await api<SelfUpdateStatus>('/api/self-update/check', { method: 'POST' })
          : await api<SelfUpdateStatus>('/api/self-update/status');
        setSuStatus(res);
        if (check) {
          if (res.error) {
            toast.warning('Update check finished with a warning', res.error);
          } else if (res.update_available && res.latest_version) {
            toast.success(
              'Update available',
              `${formatVersion(res.current_version)} → ${formatVersion(res.latest_version)}`,
            );
          } else {
            toast.success('DSD is up to date', formatVersion(res.current_version));
          }
        }
        return res;
      } catch (err) {
        const msg = getErrorMessage(err);
        setSuError(msg);
        if (check) toast.error('Could not check for DSD updates', msg);
        return null;
      } finally {
        setSuLoading(false);
        setSuChecking(false);
      }
    },
    [toast],
  );

  useEffect(() => {
    void loadSelfUpdate();
  }, [loadSelfUpdate]);

  const saveAutoUpdate = async (next: boolean) => {
    if (!isAdmin || autoUpdateSaving) return;
    setAutoUpdateSaving(true);
    try {
      const res = await api<SettingsResponse>('/api/settings', {
        method: 'PUT',
        body: { dsd_auto_update: next },
      });
      setSettings(res);
      setHostnameDraft((prev) => res.hostname ?? prev);
      toast.success(next ? 'Auto-update enabled' : 'Auto-update disabled');
    } catch (err) {
      toast.error('Could not save auto-update setting', getErrorMessage(err));
    } finally {
      setAutoUpdateSaving(false);
    }
  };

  const requestHostAutoUpdate = (next: boolean) => {
    if (!isAdmin || hostAutoSaving) return;
    setHostAutoPending(next);
    setHostSudoOpen(true);
  };

  const submitHostAutoUpdate = async (sudoPassword: string) => {
    if (hostAutoPending === null || hostAutoSaving) return;
    const next = hostAutoPending;
    setHostAutoSaving(true);
    try {
      const res = await api<SettingsResponse>('/api/settings', {
        method: 'PUT',
        body: { host_auto_update: next, sudo_password: sudoPassword },
        suppressUnauthorized: true,
      });
      setSettings(res);
      setHostnameDraft((prev) => res.hostname ?? prev);
      toast.success(next ? 'Host auto-updates on' : 'Host auto-updates off');
    } finally {
      setHostAutoSaving(false);
    }
  };

  const saveAuthMode = async (mode: AuthMode) => {
    if (mode === authModeDraft || authModeSaving) return;
    setAuthModeSaving(true);
    try {
      const res = await api<SettingsResponse>('/api/settings', {
        method: 'PUT',
        body: { auth_mode: mode },
      });
      const saved: AuthMode = res.auth_mode ?? mode;
      setSettings(res);
      setAuthModeDraft(saved);
      setAuthMode(saved);
      toast.success(
        saved === 'disabled'
          ? 'Password prompt disabled'
          : saved === 'once_per_device'
            ? 'Password required once per device'
            : 'Password required every time',
      );
    } catch (err) {
      toast.error('Failed to update password setting', getErrorMessage(err));
    } finally {
      setAuthModeSaving(false);
    }
  };

  const applyUpdateNow = async () => {
    if (!suStatus || suApplying) return;
    setSuApplying(true);
    setSuError(null);
    try {
      await applySelfUpdate(suStatus.current_version, suStatus.latest_version);
    } catch (err) {
      setSuApplying(false);
      const msg = getErrorMessage(err);
      setSuError(msg);
      toast.error('Could not start the DSD update', msg);
    }
  };

  const saveHostname = async () => {
    if (!isAdmin || savingHostname) return;
    const hostname = hostnameDraft.trim();
    setHostnameError(null);
    if (!hostname) {
      setHostnameError('Enter a server hostname');
      return;
    }
    if (!isValidHostname(hostname)) {
      setHostnameError(
        'Use letters, numbers, dashes and dots only. Each part must start and end with a letter or number (1–63 characters).',
      );
      return;
    }
    if (settings && hostname === settings.hostname) {
      toast.info('Hostname unchanged', hostname);
      return;
    }
    setSavingHostname(true);
    try {
      const res = await api<SettingsResponse>('/api/settings', {
        method: 'PUT',
        body: { hostname },
      });
      setSettings(res);
      setHostnameDraft(res.hostname ?? hostname);
      toast.success('Server hostname updated', res.hostname ?? hostname);
      void refreshTelemetry();
    } catch (err) {
      const msg = getErrorMessage(err);
      setHostnameError(msg);
      toast.error('Could not save hostname', msg);
    } finally {
      setSavingHostname(false);
    }
  };

  const rebootServer = async () => {
    if (!isAdmin || rebooting) return;
    const first = await confirm({
      title: 'Reboot the server?',
      description:
        'The whole machine will restart. All services and containers stop and start again with the host, and DSD is unavailable until it comes back.',
      confirmLabel: 'Continue',
      danger: true,
    });
    if (!first) return;
    const second = await confirm({
      title: 'Confirm reboot',
      description: 'Are you sure you want to reboot this server now?',
      confirmLabel: 'Reboot Server',
      danger: true,
    });
    if (!second) return;
    setRebooting(true);
    try {
      await api('/api/system/reboot', { method: 'POST' });
      toast.success('Reboot initiated', 'Reload the page if it does not reconnect');
    } catch (err) {
      setRebooting(false);
      toast.error('Could not reboot the server', getErrorMessage(err));
    }
  };

  const updateAvailable = Boolean(suStatus?.update_available && suStatus.latest_version);
  const autoUpdateChecked = settings?.dsd_auto_update ?? suStatus?.auto_update ?? false;
  const hostnameChanged = Boolean(settings && hostnameDraft.trim() !== settings.hostname);

  if (loading && !settings) {
    return (
      <Card className="space-y-3 p-5">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-20 w-full" />
      </Card>
    );
  }

  return (
    <div className="space-y-4">
    <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
      {error && <Notice tone="rose">{error}</Notice>}
      {!isAdmin && (
        <Notice tone="amber">Only administrators can change system settings</Notice>
      )}

      <Card className="p-5 space-y-4">
        <SectionTitle
          title="System notifications"
        />
        <p className="text-xs text-[#b3b3b3]">
          Get browser notifications for alerts, warnings and errors while DSD is in the background.
        </p>
        <NotificationSettings />
      </Card>

      <Card className="p-5 space-y-4">
        <SectionTitle
          title="Update checks"
        />

        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Check interval (hours)"
            hint="0 = manual only · max 168"
          >
            <input
              type="number"
              min={0}
              max={168}
              step={1}
              className="input mono"
              value={intervalHours}
              disabled={!isAdmin}
              onChange={(e) => setIntervalHours(e.target.value)}
            />
          </Field>

          <div className="space-y-2">
            <p className="label">Presets</p>
            <div className="flex flex-wrap gap-1.5">
              {[
                { label: 'Manual', v: '0' },
                { label: '1h', v: '1' },
                { label: '6h', v: '6' },
                { label: '12h', v: '12' },
                { label: '24h', v: '24' },
              ].map((p) => (
                <button
                  key={p.v}
                  type="button"
                  disabled={!isAdmin}
                  onClick={() => setIntervalHours(p.v)}
                  className={classNames(
                    'rounded-md border px-2.5 py-1 text-xs font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] disabled:opacity-50',
                    intervalHours === p.v
                      ? 'border-[#2563eb]/50 bg-[#2563eb]/15 text-[#ffffff]'
                      : 'border-white/[0.08] bg-white/[0.03] text-[#b3b3b3] hover:bg-white/[0.06] hover:text-[#ffffff]',
                  )}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-lg border border-white/[0.06] bg-[#0a0a0a] px-3.5 py-2.5 text-xs text-[#b3b3b3]">
          <span>
            Last checked:{' '}
            <span className="mono text-[#ffffff]">
              {settings?.last_update_check_at ? `${formatRelative(settings.last_update_check_at)} (${formatDateTime(settings.last_update_check_at)})` : 'Never checked'}
            </span>
          </span>
          <span>
            Next scheduled:{' '}
            <span className="mono text-[#ffffff]">
              {settings?.next_update_check_at ? formatDateTime(settings.next_update_check_at) : 'Manual only'}
            </span>
          </span>
        </div>
      </Card>

      <Card className="p-5 space-y-4">
        <SectionTitle
          title="Persistent web terminals"
          actions={
            <Link to="/terminal" className="inline-flex min-h-8 items-center py-1 text-xs text-[#60a5fa] hover:underline sm:min-h-0 sm:py-0">
              {targets.length} open tab{targets.length === 1 ? '' : 's'} →
            </Link>
          }
        />

        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Inactivity timeout (minutes)"
            hint="1 to 1440 minutes"
          >
            <input
              type="number"
              min={1}
              max={1440}
              step={1}
              className="input mono"
              value={idleMinutes}
              disabled={!isAdmin}
              onChange={(e) => setIdleMinutes(e.target.value)}
            />
          </Field>

          <div className="space-y-2">
            <p className="label">Presets</p>
            <div className="flex flex-wrap gap-1.5">
              {[
                { label: '30m', v: '30' },
                { label: '1h', v: '60' },
                { label: '3h', v: '180' },
                { label: '6h', v: '360' },
                { label: '12h', v: '720' },
              ].map((p) => (
                <button
                  key={p.v}
                  type="button"
                  disabled={!isAdmin}
                  onClick={() => setIdleMinutes(p.v)}
                  className={classNames(
                    'rounded-md border px-2.5 py-1 text-xs font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] disabled:opacity-50',
                    idleMinutes === p.v
                      ? 'border-[#2563eb]/50 bg-[#2563eb]/15 text-[#ffffff]'
                      : 'border-white/[0.08] bg-white/[0.03] text-[#b3b3b3] hover:bg-white/[0.06] hover:text-[#ffffff]',
                  )}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </Card>

      <Card className="p-5 space-y-4">
        <SectionTitle
          title="File manager"
          actions={
            <Link to="/files" className="inline-flex min-h-8 items-center py-1 text-xs text-[#60a5fa] hover:underline sm:min-h-0 sm:py-0">
              Open files →
            </Link>
          }
        />

        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Reset to home after inactivity (hours)"
            hint="1 to 168 hours"
          >
            <input
              type="number"
              min={1}
              max={168}
              step={1}
              className="input mono"
              value={fileIdleHours}
              disabled={!isAdmin}
              onChange={(e) => setFileIdleHours(e.target.value)}
            />
          </Field>

          <div className="space-y-2">
            <p className="label">Presets</p>
            <div className="flex flex-wrap gap-1.5">
              {[
                { label: '1h', v: '1' },
                { label: '3h', v: '3' },
                { label: '6h', v: '6' },
                { label: '12h', v: '12' },
                { label: '24h', v: '24' },
              ].map((p) => (
                <button
                  key={p.v}
                  type="button"
                  disabled={!isAdmin}
                  onClick={() => setFileIdleHours(p.v)}
                  className={classNames(
                    'border px-2.5 py-1 text-xs font-medium transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] disabled:opacity-50',
                    fileIdleHours === p.v
                      ? 'border-[#2563eb]/50 bg-[#2563eb]/15 text-[#ffffff]'
                      : 'border-white/[0.08] bg-white/[0.03] text-[#b3b3b3] hover:bg-white/[0.06] hover:text-[#ffffff]',
                  )}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </Card>

      {isAdmin && (
        <div className="flex justify-end">
          <Button type="submit" variant="primary" icon={Save} loading={saving}>
            Save Settings
          </Button>
        </div>
      )}
    </form>

    <Card className="p-5 space-y-4">
      <SectionTitle title="Host OS auto-updates" />
      <div className="flex items-center justify-between gap-4 rounded-xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-3">
        <p className="text-sm font-semibold text-[#ffffff]">Install operating system updates automatically</p>
        <Toggle
          checked={settings?.host_auto_update ?? false}
          onChange={(v) => requestHostAutoUpdate(v)}
          label="Host OS auto-updates"
          disabled={!isAdmin || hostAutoSaving}
        />
      </div>
    </Card>

    <Card className="p-5 space-y-4">
      <SectionTitle
        title="DSD software and auto-update"
        actions={
          <Button
            variant="secondary"
            size="sm"
            icon={RefreshCw}
            loading={suChecking}
            disabled={!canOperate || suApplying}
            title={canOperate ? undefined : 'Operator or admin role required'}
            onClick={() => void loadSelfUpdate(true)}
          >
            Check for DSD update
          </Button>
        }
      />

      {suLoading && !suStatus ? (
        <Skeleton className="h-16 w-full" />
      ) : suError && !suStatus ? (
        <Notice
          tone="rose"
          action={
            <Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => void loadSelfUpdate()}>
              Retry
            </Button>
          }
        >
          Could not load DSD update status: {suError}
        </Notice>
      ) : suStatus ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="mono rounded-md border border-white/[0.08] bg-[#000000] px-2 py-1 text-xs text-[#ffffff]">
              {formatVersion(suStatus.current_version)}
            </span>
            {suStatus.latest_version && (
              <>
                <span className="text-[#8c8c8c]">→</span>
                <span className="mono rounded-md border border-white/[0.08] bg-[#000000] px-2 py-1 text-xs text-[#ffffff]">
                  {formatVersion(suStatus.latest_version)}
                </span>
              </>
            )}
            {updateAvailable ? (
              <Badge tone="amber" dot>
                Update available
              </Badge>
            ) : (
              <Badge tone="emerald" dot>
                Up to date
              </Badge>
            )}
            {suStatus.updating && (
              <Badge tone="cyan" dot>
                Updating…
              </Badge>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-lg border border-white/[0.06] bg-[#0a0a0a] px-3.5 py-2.5 text-xs text-[#b3b3b3]">
            {!suStatus.latest_version && (
              <span>
                Latest release: <span className="mono text-[#ffffff]">Not checked yet</span>
              </span>
            )}
            <span>
              Last checked:{' '}
              <span className="mono text-[#ffffff]">
                {suStatus.last_checked_at
                  ? `${formatRelative(suStatus.last_checked_at)} (${formatDateTime(suStatus.last_checked_at)})`
                  : 'Never'}
              </span>
            </span>
            {suStatus.release_url && (
              <a
                href={suStatus.release_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-medium text-[#60a5fa] transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] hover:text-[#93c5fd] hover:underline"
              >
                <ExternalLink className="size-3" />
                Release notes
              </a>
            )}
          </div>

          {suStatus.error && <Notice tone="rose">{suStatus.error}</Notice>}
          {suError && <Notice tone="rose">{suError}</Notice>}

          {suApplying || suStatus.updating ? (
            <Notice tone="cyan" icon={RefreshCw}>
              Downloading &amp; restarting DSD… This page reloads automatically as soon as the new version is live.
            </Notice>
          ) : (
            updateAvailable && (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="primary"
                  icon={Download}
                  disabled={!isAdmin}
                  title={isAdmin ? undefined : 'Only administrators can apply updates'}
                  onClick={() => void applyUpdateNow()}
                >
                  Update Now
                </Button>
                {!isAdmin && <span className="text-xs text-[#8c8c8c]">Only administrators can apply updates</span>}
              </div>
            )
          )}
        </>
      ) : null}

      <div className="flex items-center justify-between gap-4 rounded-xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-3">
        <div>
          <p className="text-sm font-semibold text-[#ffffff]">Auto-update DSD</p>
        </div>
        <Toggle
          checked={autoUpdateChecked}
          onChange={(v) => void saveAutoUpdate(v)}
          label="Auto-update DSD"
          disabled={!isAdmin || autoUpdateSaving || suApplying}
        />
      </div>
    </Card>

    <Card className="p-5 space-y-4">
      <SectionTitle title="Login" />
      <p className="text-xs text-[#8c8c8c]">
        Choose how often DSD asks for the host password.
      </p>
      <div className="grid gap-2 sm:grid-cols-3">
        {(
          [
            {
              id: 'always' as AuthMode,
              label: 'Every open',
              hint: 'Ask each time the website opens',
            },
            {
              id: 'once_per_device' as AuthMode,
              label: 'Once per device',
              hint: 'Remember each logged-in device',
            },
            {
              id: 'disabled' as AuthMode,
              label: 'Never ask',
              hint: 'Open DSD without a password',
            },
          ] as const
        ).map((opt) => {
          const active = authModeDraft === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              disabled={!isAdmin || authModeSaving}
              onClick={() => void saveAuthMode(opt.id)}
              className={classNames(
                'flex flex-col items-start gap-1 border px-3.5 py-3 text-left transition-[background-color,border-color,color] duration-120 ease-out',
                active
                  ? 'border-[#2563eb] bg-[#2563eb]/12 text-[#ffffff]'
                  : 'border-white/[0.09] bg-[#0a0a0a] text-[#b3b3b3] hover:border-white/[0.2] hover:text-[#ffffff]',
                (!isAdmin || authModeSaving) && 'cursor-not-allowed opacity-60',
              )}
            >
              <span className="text-xs font-semibold">{opt.label}</span>
              <span className="text-[11px] text-[#8c8c8c]">{opt.hint}</span>
            </button>
          );
        })}
      </div>
    </Card>

    <Card className="p-5 space-y-4">
      <SectionTitle
        title="Server hostname and reboot"
      />

      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
        <Field
          label="Server hostname"
          htmlFor="settings-hostname"
          hint="Letters, numbers, dashes and dots"
        >
          <input
            id="settings-hostname"
            className="input mono"
            value={hostnameDraft}
            disabled={!isAdmin || savingHostname}
            onChange={(e) => {
              setHostnameDraft(e.target.value);
              setHostnameError(null);
            }}
            placeholder="homelab-server"
            spellCheck={false}
            autoComplete="off"
          />
        </Field>
        <Button
          variant="secondary"
          icon={Save}
          loading={savingHostname}
          disabled={!isAdmin || !hostnameChanged || rebooting}
          onClick={() => void saveHostname()}
        >
          Save Hostname
        </Button>
      </div>

      {hostnameError && <Notice tone="rose">{hostnameError}</Notice>}
      {!isAdmin && (
        <p className="text-xs text-[#8c8c8c]">Only administrators can change the hostname or reboot the server</p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] pt-4">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-[#ffffff]">Reboot Server</p>
        </div>
        <Button
          variant="danger"
          icon={RotateCw}
          loading={rebooting}
          disabled={!isAdmin || savingHostname}
          title={isAdmin ? undefined : 'Only administrators can reboot the server'}
          onClick={() => void rebootServer()}
        >
          {rebooting ? 'Rebooting…' : 'Reboot Server'}
        </Button>
      </div>
    </Card>

    <SudoPasswordModal
      open={hostSudoOpen}
      title="Host OS auto-updates"
      description="Changing host OS auto-updates requires sudo authentication"
      confirmLabel="Save change"
      onClose={() => {
        setHostSudoOpen(false);
        setHostAutoPending(null);
      }}
      onSubmit={submitHostAutoUpdate}
    />
    </div>
  );
}
