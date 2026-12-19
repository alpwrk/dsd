import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  Bell,
  BellRing,
  Bookmark as BookmarkIcon,
  CheckCircle2,
  CircleAlert,
  Clock,
  Download,
  ExternalLink,
  Gauge,
  Globe,
  Link2,
  Pencil,
  Plus,
  RefreshCw,
  RotateCw,
  Save,
  Server,
  Settings2,
  SquareTerminal,
  Timer,
  Trash2,
  Webhook,
  X,
  Zap,
} from 'lucide-react';
import { api, getErrorMessage } from '../lib/api';
import { useInterval } from '../lib/ws';
import { classNames, formatDateTime, formatRelative, parseDate } from '../lib/format';
import { formatUptimePct } from '../lib/container';
import {
  eventMessage,
  eventSeverity,
  eventTime,
  isAlertActive,
  ruleCondition,
  ruleName,
  severityTone,
  webhookKind,
  webhookUrl,
  type SeverityLevel,
} from '../lib/alerts';
import type {
  AlertEvent,
  AlertRule,
  AlertsResponse,
  Bookmark,
  SelfUpdateStatus,
  SettingsResponse,
  WebhookConfig,
} from '../types';
import { useAuth } from '../contexts/AuthContext';
import { useStatus } from '../contexts/StatusContext';
import { useTelemetry } from '../contexts/TelemetryContext';
import { useTerminals } from '../contexts/TerminalContext';
import { BookmarkModal } from '../components/BookmarkModal';
import {
  Badge,
  Button,
  Card,
  CopyButton,
  EmptyState,
  Field,
  IconButton,
  Modal,
  Notice,
  PageHeader,
  SectionTitle,
  Skeleton,
  StatusDot,
  Tabs,
  Toggle,
  type BadgeTone,
} from '../components/ui';
import { useConfirm } from '../components/Confirm';
import { useToast } from '../components/Toast';
import { applySelfUpdate, formatVersion } from '../components/SelfUpdateModal';

type AlertsTab = 'events' | 'rules' | 'webhooks' | 'bookmarks' | 'settings';
type EventFilter = 'all' | 'active' | 'resolved';

function eventTimestamp(e: AlertEvent): number {
  const d = parseDate(eventTime(e));
  return d ? d.getTime() : 0;
}

function severityToneFor(severity: string | undefined): BadgeTone {
  return severityTone(eventSeverity({ severity }));
}

function severityLabel(severity: string | undefined): string {
  const level: SeverityLevel = eventSeverity({ severity });
  return level === 'critical' ? 'Critical' : level === 'warning' ? 'Warning' : 'Info';
}

function formatDuration(secs: number | undefined): string {
  if (secs === undefined || secs === null || Number.isNaN(secs)) return '—';
  if (secs < 60) return `${secs}s`;
  if (secs < 3600) return `${Math.round(secs / 60)}m`;
  if (secs < 86400) return `${(secs / 3600).toFixed(1)}h`;
  return `${(secs / 86400).toFixed(1)}d`;
}

export function AlertsPage() {
  const toast = useToast();
  const { user } = useAuth();
  const { refreshAlerts: refreshGlobalAlerts } = useStatus();
  const { alertEvents, lastAlert } = useTelemetry();
  const canOperate = user?.role === 'admin' || user?.role === 'operator';

  const [searchParams, setSearchParams] = useSearchParams();
  const initialTab = ((): AlertsTab => {
    const t = searchParams.get('tab');
    if (t === 'events' || t === 'rules' || t === 'webhooks' || t === 'bookmarks' || t === 'settings') return t;
    return 'events';
  })();
  const [tab, setTab] = useState<AlertsTab>(initialTab);
  useEffect(() => {
    const t = searchParams.get('tab');
    if (t === 'events' || t === 'rules' || t === 'webhooks' || t === 'bookmarks' || t === 'settings') {
      setTab(t);
    } else if (!t) {
      setTab('events');
    }
  }, [searchParams]);
  const changeTab = (next: AlertsTab) => {
    setTab(next);
    setSearchParams(next === 'events' ? {} : { tab: next }, { replace: true });
  };
  const [data, setData] = useState<AlertsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await api<AlertsResponse>('/api/alerts');
      setData({
        rules: res.rules ?? [],
        events: res.events ?? [],
        webhooks: res.webhooks ?? [],
      });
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

  // Refresh when a live telemetry alert arrives
  useEffect(() => {
    if (!lastAlert) return;
    void load(true);
  }, [lastAlert, load]);

  useInterval(() => {
    void load(true);
  }, 20000);

  const refresh = async () => {
    setRefreshing(true);
    await load(true);
    void refreshGlobalAlerts();
  };

  const notifyChanged = async () => {
    await load(true);
    void refreshGlobalAlerts();
  };

  // Merge live telemetry events with the API snapshot so new alerts show instantly
  const mergedEvents = useMemo<AlertEvent[]>(() => {
    const base = [...(data?.events ?? [])];
    for (const live of alertEvents) {
      if (live.id !== undefined) {
        const idx = base.findIndex((e) => e.id === live.id);
        if (idx >= 0) {
          base[idx] = live;
          continue;
        }
      }
      const stamp = eventTime(live);
      const dup = base.some(
        (e) =>
          (stamp && eventTime(e) === stamp && eventMessage(e) === eventMessage(live)) ||
          (live.rule_id !== undefined && e.rule_id === live.rule_id && isAlertActive(e) && isAlertActive(live) && stamp === eventTime(e)),
      );
      if (!dup) base.unshift(live);
    }
    return base.sort((a, b) => eventTimestamp(b) - eventTimestamp(a));
  }, [data?.events, alertEvents]);

  const activeCount = useMemo(() => mergedEvents.filter(isAlertActive).length, [mergedEvents]);

  const rules = data?.rules ?? [];
  const webhooks = data?.webhooks ?? [];

  const header = (
    <PageHeader
      title="Alerts & Settings"
      description="Threshold alerting for CPU, memory, disks and more — delivered to Discord, Telegram, ntfy, Gotify or any webhook, plus DSD system settings."
      icon={BellRing}
      actions={
        tab !== 'settings' && tab !== 'bookmarks' ? (
          <Button variant="secondary" icon={RefreshCw} loading={refreshing} onClick={() => void refresh()}>
            Refresh
          </Button>
        ) : undefined
      }
    />
  );

  return (
    <div className="space-y-5">
      {header}

      <Tabs<AlertsTab>
        tabs={[
          { id: 'events', label: 'Alert Events', icon: Bell, count: activeCount },
          { id: 'rules', label: 'Alert Rules', icon: Gauge, count: rules.length },
          { id: 'webhooks', label: 'Webhook Channels', icon: Webhook, count: webhooks.length },
          { id: 'settings', label: 'Settings', icon: Settings2 },
        ]}
        active={tab}
        onChange={changeTab}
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
          Could not load alert settings: {error}
        </Notice>
      )}

      {tab === 'events' && (
        <EventsTab
          events={mergedEvents}
          loading={loading && !data}
          liveEvents={alertEvents}
        />
      )}

      {tab === 'rules' && (
        <RulesTab
          rules={rules}
          loading={loading && !data}
          canOperate={canOperate}
          onChanged={notifyChanged}
          notifyError={(msg) => toast.error('Alert rule request failed', msg)}
        />
      )}

      {tab === 'webhooks' && (
        <WebhooksTab
          webhooks={webhooks}
          loading={loading && !data}
          canOperate={canOperate}
          onChanged={notifyChanged}
          notifyError={(msg) => toast.error('Webhook request failed', msg)}
        />
      )}

      {tab === 'bookmarks' && <BookmarksTab canOperate={canOperate} />}

      {tab === 'settings' && (
        <SettingsTab isAdmin={user?.role === 'admin'} canOperate={canOperate} />
      )}
    </div>
  );
}

/* ================================================================== */
/* Alert events                                                        */
/* ================================================================== */

function EventsTab({
  events,
  loading,
  liveEvents,
}: {
  events: AlertEvent[];
  loading: boolean;
  liveEvents: AlertEvent[];
}) {
  const [filter, setFilter] = useState<EventFilter>('all');

  const stats = useMemo(() => {
    const active = events.filter(isAlertActive);
    return {
      active: active.length,
      critical: active.filter((e) => eventSeverity(e) === 'critical').length,
      resolved: events.length - active.length,
      total: events.length,
    };
  }, [events]);

  const filtered = useMemo(() => {
    if (filter === 'active') return events.filter(isAlertActive);
    if (filter === 'resolved') return events.filter((e) => !isAlertActive(e));
    return events;
  }, [events, filter]);

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-20 rounded-xl" />
          ))}
        </div>
        <Card className="space-y-3 p-5">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-14 w-full" />
          ))}
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Stats */}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Firing now"
          value={stats.active}
          tone={stats.active > 0 ? 'rose' : 'emerald'}
          icon={BellRing}
          pulse={stats.active > 0}
        />
        <StatCard label="Critical" value={stats.critical} tone={stats.critical > 0 ? 'rose' : 'zinc'} icon={CircleAlert} />
        <StatCard label="Resolved" value={stats.resolved} tone="emerald" icon={CheckCircle2} />
        <StatCard label="Total events" value={stats.total} tone="cyan" icon={Clock} />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-lg border border-white/10 bg-black/30 p-0.5">
          {(
            [
              { id: 'all', label: 'All', count: stats.total },
              { id: 'active', label: 'Firing', count: stats.active },
              { id: 'resolved', label: 'Resolved', count: stats.resolved },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setFilter(opt.id)}
              className={classNames(
                'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors',
                filter === opt.id ? 'bg-white/[0.1] text-white shadow-sm' : 'text-zinc-400 hover:text-zinc-200',
              )}
            >
              {opt.label}
              <span className="rounded-full bg-white/[0.07] px-1.5 text-[10px] leading-4 text-zinc-400 tnum">{opt.count}</span>
            </button>
          ))}
        </div>

        {liveEvents.length > 0 && (
          <span className="inline-flex items-center gap-1.5 text-[11px] text-zinc-500">
            <Zap className="size-3.5 text-amber-400" />
            Live telemetry: {liveEvents.length} alert event{liveEvents.length === 1 ? '' : 's'} received this session
          </span>
        )}
      </div>

      {events.length === 0 ? (
        <EmptyState
          icon={CheckCircle2}
          title="No alert events yet"
          description="When a monitored metric crosses one of your alert rules, the event appears here and a notification is sent to your configured webhook channels."
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={Bell}
          title={filter === 'active' ? 'All clear — nothing firing' : 'No resolved alerts yet'}
          description={
            filter === 'active'
              ? 'No alert rules are currently breaching their thresholds.'
              : 'Resolved alerts will be listed here with the time they cleared.'
          }
        />
      ) : (
        <>
          {/* Desktop table */}
          <Card className="hidden overflow-hidden lg:block">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[940px] text-left text-sm">
                <thead>
                  <tr className="border-b border-white/[0.07] bg-white/[0.02] text-[10px] uppercase tracking-wider text-zinc-500">
                    <th className="px-4 py-2.5 font-semibold">Severity</th>
                    <th className="px-3 py-2.5 font-semibold">Event</th>
                    <th className="px-3 py-2.5 font-semibold">Condition</th>
                    <th className="px-3 py-2.5 font-semibold">Triggered</th>
                    <th className="px-3 py-2.5 font-semibold">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05]">
                  {filtered.map((e, i) => (
                    <EventRow key={eventKey(e, i)} event={e} />
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          {/* Mobile cards */}
          <div className="space-y-2.5 lg:hidden">
            {filtered.map((e, i) => (
              <EventCard key={eventKey(e, i)} event={e} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function eventKey(e: AlertEvent, index: number): string {
  if (e.id !== undefined) return `evt-${e.id}`;
  return `evt-${eventTime(e) ?? 'x'}-${e.rule_id ?? e.rule_name ?? 'r'}-${index}`;
}

function EventRow({ event }: { event: AlertEvent }) {
  const active = isAlertActive(event);
  const level = eventSeverity(event);
  const tone = severityTone(level);
  const time = eventTime(event);
  const condition =
    event.metric || event.value !== undefined || event.threshold !== undefined
      ? [event.metric, event.value !== undefined ? `= ${event.value}` : null, event.threshold !== undefined ? `threshold ${event.threshold}` : null]
          .filter(Boolean)
          .join(' · ')
      : null;

  return (
    <tr className={classNames('transition-colors hover:bg-white/[0.025]', active && level === 'critical' && 'bg-rose-500/[0.035]')}>
      <td className="px-4 py-3 align-top">
        <Badge tone={tone} dot pulse={active && level === 'critical'}>
          {severityLabel(event.severity)}
        </Badge>
      </td>
      <td className="max-w-[360px] px-3 py-3 align-top">
        <p className="font-medium text-zinc-100">{eventMessage(event)}</p>
        <p className="mt-0.5 font-mono text-[11px] text-zinc-500">
          {event.rule_name ?? event.name ?? event.metric ?? 'Alert'}
          {event.rule_id !== undefined ? ` · rule #${event.rule_id}` : ''}
        </p>
      </td>
      <td className="max-w-[240px] px-3 py-3 align-top">
        {condition ? (
          <span className="inline-block break-words rounded-md border border-white/10 bg-black/30 px-2 py-0.5 font-mono text-[10.5px] text-zinc-300">
            {condition}
          </span>
        ) : (
          <span className="text-xs text-zinc-600">—</span>
        )}
      </td>
      <td className="whitespace-nowrap px-3 py-3 align-top text-xs text-zinc-400" title={time ? formatDateTime(time) : undefined}>
        {time ? formatRelative(time) : '—'}
      </td>
      <td className="whitespace-nowrap px-3 py-3 align-top">
        {active ? (
          <Badge tone={tone} dot pulse>
            Firing
          </Badge>
        ) : (
          <Badge tone="zinc" dot>
            Resolved
          </Badge>
        )}
        {!active && event.resolved_at && (
          <p className="mt-1 text-[10px] text-zinc-600" title={formatDateTime(event.resolved_at)}>
            cleared {formatRelative(event.resolved_at)}
          </p>
        )}
      </td>
    </tr>
  );
}

function EventCard({ event }: { event: AlertEvent }) {
  const active = isAlertActive(event);
  const level = eventSeverity(event);
  const tone = severityTone(level);
  const time = eventTime(event);
  const Icon = level === 'critical' ? CircleAlert : level === 'warning' ? AlertTriangle : Bell;
  return (
    <Card
      className={classNames(
        'p-4',
        active && level === 'critical' && 'border-rose-500/25 bg-rose-500/[0.03]',
      )}
    >
      <div className="flex items-start gap-3">
        <div
          className={classNames(
            'mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl border',
            tone === 'rose'
              ? 'border-rose-500/25 bg-rose-500/10 text-rose-300'
              : tone === 'amber'
                ? 'border-amber-500/25 bg-amber-500/10 text-amber-300'
                : 'border-cyan-500/25 bg-cyan-500/10 text-cyan-300',
          )}
        >
          <Icon className="size-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={tone} dot pulse={active && level === 'critical'}>
              {severityLabel(event.severity)}
            </Badge>
            {active ? (
              <Badge tone={tone} dot pulse>
                Firing
              </Badge>
            ) : (
              <Badge tone="zinc" dot>
                Resolved
              </Badge>
            )}
          </div>
          <p className="mt-2 break-words text-sm font-medium text-zinc-100">{eventMessage(event)}</p>
          <p className="mt-1 break-all font-mono text-[11px] text-zinc-500">
            {event.rule_name ?? event.name ?? event.metric ?? 'Alert'}
            {event.rule_id !== undefined ? ` · rule #${event.rule_id}` : ''}
          </p>
          {(event.value !== undefined || event.threshold !== undefined || event.metric) && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {event.metric && (
                <span className="rounded-md border border-white/10 bg-black/30 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                  {event.metric}
                </span>
              )}
              {event.value !== undefined && (
                <span className="rounded-md border border-white/10 bg-black/30 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                  value {event.value}
                </span>
              )}
              {event.threshold !== undefined && (
                <span className="rounded-md border border-white/10 bg-black/30 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                  limit {event.threshold}
                </span>
              )}
            </div>
          )}
          <p className="mt-2 text-[11px] text-zinc-500" title={time ? formatDateTime(time) : undefined}>
            {time ? `Triggered ${formatRelative(time)}` : 'Trigger time unknown'}
            {!active && event.resolved_at ? ` · cleared ${formatRelative(event.resolved_at)}` : ''}
          </p>
        </div>
      </div>
    </Card>
  );
}

function StatCard({
  label,
  value,
  tone,
  icon: Icon,
  pulse = false,
}: {
  label: string;
  value: number;
  tone: 'rose' | 'emerald' | 'cyan' | 'amber' | 'zinc';
  icon: typeof Bell;
  pulse?: boolean;
}) {
  const tones: Record<typeof tone, string> = {
    rose: 'border-rose-500/25 bg-rose-500/10 text-rose-300',
    emerald: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300',
    cyan: 'border-cyan-500/25 bg-cyan-500/10 text-cyan-300',
    amber: 'border-amber-500/25 bg-amber-500/10 text-amber-300',
    zinc: 'border-white/10 bg-white/[0.04] text-zinc-400',
  };
  return (
    <Card className="flex items-center gap-3.5 p-4">
      <div className={classNames('flex size-10 shrink-0 items-center justify-center rounded-xl border', tones[tone])}>
        <Icon className="size-5" />
      </div>
      <div className="min-w-0">
        <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">{label}</p>
        <p className="mt-0.5 flex items-center gap-2 text-xl font-semibold text-white tnum">
          {value}
          {pulse && value > 0 && <StatusDot status="down" pulse className="ml-0.5" />}
        </p>
      </div>
    </Card>
  );
}

/* ================================================================== */
/* Alert rules                                                         */
/* ================================================================== */

const METRIC_SUGGESTIONS = [
  'cpu_pct',
  'mem_pct',
  'disk_pct',
  'swap_pct',
  'load_1',
  'load_5',
  'load_15',
  'temp_max',
  'net_rx',
  'net_tx',
];

interface RuleFormState {
  name: string;
  metric: string;
  operator: string;
  threshold: string;
  duration_secs: string;
  severity: 'info' | 'warning' | 'critical';
  enabled: boolean;
}

const DEFAULT_RULE_FORM: RuleFormState = {
  name: '',
  metric: 'cpu_pct',
  operator: '>',
  threshold: '85',
  duration_secs: '60',
  severity: 'warning',
  enabled: true,
};

function RulesTab({
  rules,
  loading,
  canOperate,
  onChanged,
  notifyError,
}: {
  rules: AlertRule[];
  loading: boolean;
  canOperate: boolean;
  onChanged: () => Promise<void>;
  notifyError: (msg: string) => void;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const [modalOpen, setModalOpen] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const deleteRule = async (rule: AlertRule) => {
    const ok = await confirm({
      title: `Delete rule "${ruleName(rule)}"?`,
      description: 'DSD stops evaluating this threshold condition. Existing alert events are kept in history.',
      confirmLabel: 'Delete Rule',
      danger: true,
    });
    if (!ok) return;
    setDeletingId(rule.id);
    try {
      await api(`/api/alerts/rules/${rule.id}`, { method: 'DELETE' });
      toast.success(`Rule "${ruleName(rule)}" deleted`);
      await onChanged();
    } catch (err) {
      const msg = getErrorMessage(err);
      notifyError(msg);
      toast.error('Could not delete alert rule', msg);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="space-y-4">
      <Card className="p-5">
        <SectionTitle
          title="Threshold rules"
          description="DSD evaluates these against live telemetry every collection cycle. Breaches fire an AlertEvent and notify every enabled webhook channel."
          icon={Gauge}
          actions={
            <Button
              variant="primary"
              size="sm"
              icon={Plus}
              disabled={!canOperate}
              title={canOperate ? undefined : 'Operator or admin role required'}
              onClick={() => setModalOpen(true)}
            >
              New Rule
            </Button>
          }
        />

        <div className="mt-5">
          {loading ? (
            <div className="grid gap-3 md:grid-cols-2">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-36 rounded-xl" />
              ))}
            </div>
          ) : rules.length === 0 ? (
            <EmptyState
              icon={Gauge}
              title="No alert rules configured"
              description="Create a rule like “CPU above 85% for 60 seconds” to get notified when your server is under pressure. No rules means no alerts will fire."
              action={
                <Button variant="primary" size="sm" icon={Plus} disabled={!canOperate} onClick={() => setModalOpen(true)}>
                  Create First Rule
                </Button>
              }
            />
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {rules.map((rule) => {
                const enabled = rule.enabled !== false;
                const tone = severityToneFor(rule.severity);
                return (
                  <div
                    key={rule.id}
                    className={classNames(
                      'rounded-xl border p-4 transition-colors',
                      enabled
                        ? 'border-white/[0.07] bg-white/[0.02] hover:border-white/15'
                        : 'border-white/[0.05] bg-white/[0.01] opacity-65',
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-start gap-3">
                        <div
                          className={classNames(
                            'flex size-9 shrink-0 items-center justify-center rounded-xl border',
                            tone === 'rose'
                              ? 'border-rose-500/25 bg-rose-500/10 text-rose-300'
                              : tone === 'amber'
                                ? 'border-amber-500/25 bg-amber-500/10 text-amber-300'
                                : 'border-cyan-500/25 bg-cyan-500/10 text-cyan-300',
                          )}
                        >
                          <Gauge className="size-4" />
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-zinc-100">{ruleName(rule)}</p>
                          <p className="mt-0.5 max-w-[260px] break-all rounded-md border border-white/10 bg-black/30 px-2 py-1 font-mono text-[11px] text-emerald-200">
                            {ruleCondition(rule)}
                          </p>
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1.5">
                        <Badge tone={tone} dot={enabled} pulse={false}>
                          {severityLabel(rule.severity)}
                        </Badge>
                        <Badge tone={enabled ? 'emerald' : 'zinc'} dot>
                          {enabled ? 'Enabled' : 'Disabled'}
                        </Badge>
                      </div>
                    </div>

                    <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-zinc-500">
                        <span className="inline-flex items-center gap-1.5">
                          <Timer className="size-3.5 text-zinc-600" />
                          for {formatDuration(rule.duration_secs)}
                        </span>
                        {rule.created_at && (
                          <span title={formatDateTime(rule.created_at)}>created {formatRelative(rule.created_at)}</span>
                        )}
                      </div>
                      <IconButton
                        label={`Delete rule ${ruleName(rule)}`}
                        icon={Trash2}
                        tone="danger"
                        disabled={!canOperate || deletingId === rule.id}
                        loading={deletingId === rule.id}
                        onClick={() => void deleteRule(rule)}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Card>

      {modalOpen && (
        <RuleModal
          onClose={() => setModalOpen(false)}
          onCreated={async () => {
            await onChanged();
          }}
        />
      )}
    </div>
  );
}

function RuleModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => Promise<void> }) {
  const toast = useToast();
  const [form, setForm] = useState<RuleFormState>(DEFAULT_RULE_FORM);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const update = <K extends keyof RuleFormState>(key: K, value: RuleFormState[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setError(null);
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const name = form.name.trim();
    const metric = form.metric.trim();
    if (!name) {
      setError('Give this rule a name so alerts are easy to recognise.');
      return;
    }
    if (!metric) {
      setError('Enter the metric to monitor.');
      return;
    }
    const threshold = Number(form.threshold);
    if (form.threshold.trim() === '' || Number.isNaN(threshold)) {
      setError('Threshold must be a number.');
      return;
    }
    const duration = Number(form.duration_secs);
    if (!Number.isFinite(duration) || duration < 0) {
      setError('Duration must be a non-negative number of seconds.');
      return;
    }
    setSaving(true);
    try {
      await api('/api/alerts/rules', {
        method: 'POST',
        body: {
          name,
          metric,
          operator: form.operator,
          threshold,
          duration_secs: Math.round(duration),
          severity: form.severity,
          enabled: form.enabled,
        },
      });
      toast.success(`Rule "${name}" created`, `${metric} ${form.operator} ${threshold} · ${form.severity}`);
      await onCreated();
      onClose();
    } catch (err) {
      const msg = getErrorMessage(err);
      setError(msg);
      toast.error('Could not create alert rule', msg);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      icon={Gauge}
      title="New Alert Rule"
      description="Fire an alert when a system metric crosses a threshold and stays there for the configured duration."
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="alert-rule-form" loading={saving}>
            Create Rule
          </Button>
        </>
      }
    >
      <form id="alert-rule-form" onSubmit={onSubmit} className="space-y-4">
        <Field label="Rule name" htmlFor="rule-name">
          <input
            id="rule-name"
            className="input"
            value={form.name}
            onChange={(e) => update('name', e.target.value)}
            placeholder="High CPU usage"
            autoFocus
            disabled={saving}
          />
        </Field>

        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Metric" htmlFor="rule-metric" hint="e.g. cpu_pct, mem_pct, disk_pct" className="sm:col-span-1">
            <input
              id="rule-metric"
              className="input mono"
              list="rule-metric-list"
              value={form.metric}
              onChange={(e) => update('metric', e.target.value)}
              placeholder="cpu_pct"
              disabled={saving}
              spellCheck={false}
            />
            <datalist id="rule-metric-list">
              {METRIC_SUGGESTIONS.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </Field>
          <Field label="Operator" htmlFor="rule-operator">
            <select
              id="rule-operator"
              className="input mono"
              value={form.operator}
              onChange={(e) => update('operator', e.target.value)}
              disabled={saving}
            >
              <option value=">">&gt; greater than</option>
              <option value=">=">&gt;= greater or equal</option>
              <option value="<">&lt; less than</option>
              <option value="<=">&lt;= less or equal</option>
              <option value="==">== equal</option>
              <option value="!=">!= not equal</option>
            </select>
          </Field>
          <Field label="Threshold" htmlFor="rule-threshold">
            <input
              id="rule-threshold"
              className="input mono"
              type="number"
              inputMode="decimal"
              step="any"
              value={form.threshold}
              onChange={(e) => update('threshold', e.target.value)}
              placeholder="85"
              disabled={saving}
            />
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Duration (seconds)" htmlFor="rule-duration" hint="Condition must hold this long before firing.">
            <input
              id="rule-duration"
              className="input mono"
              type="number"
              inputMode="numeric"
              min={0}
              step={1}
              value={form.duration_secs}
              onChange={(e) => update('duration_secs', e.target.value)}
              disabled={saving}
            />
          </Field>
          <Field label="Severity" htmlFor="rule-severity">
            <select
              id="rule-severity"
              className="input"
              value={form.severity}
              onChange={(e) => update('severity', e.target.value as RuleFormState['severity'])}
              disabled={saving}
            >
              <option value="info">Info</option>
              <option value="warning">Warning</option>
              <option value="critical">Critical</option>
            </select>
          </Field>
        </div>

        <div className="flex items-center justify-between gap-4 rounded-xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-3">
          <div>
            <p className="text-sm font-medium text-zinc-200">Rule enabled</p>
            <p className="mt-0.5 text-xs text-zinc-500">Disabled rules are saved but not evaluated.</p>
          </div>
          <Toggle checked={form.enabled} onChange={(v) => update('enabled', v)} label="Rule enabled" disabled={saving} />
        </div>

        <div className="rounded-xl border border-white/[0.07] bg-black/25 px-3.5 py-3">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-zinc-600">Condition preview</p>
          <p className="mt-1 font-mono text-xs text-emerald-200">
            {form.metric.trim() || 'metric'} {form.operator} {form.threshold.trim() || '?'} for{' '}
            {formatDuration(Number(form.duration_secs) || 0)}
          </p>
        </div>

        {error && <Notice tone="rose">{error}</Notice>}
      </form>
    </Modal>
  );
}

/* ================================================================== */
/* Webhook channels                                                    */
/* ================================================================== */

type WebhookKind = 'discord' | 'telegram' | 'ntfy' | 'gotify' | 'generic';

const WEBHOOK_KINDS: {
  value: WebhookKind;
  label: string;
  tone: BadgeTone;
  hint: string;
  placeholder: string;
}[] = [
  {
    value: 'discord',
    label: 'Discord',
    tone: 'violet',
    hint: 'Paste the Incoming Webhook URL from Discord channel settings → Integrations.',
    placeholder: 'https://discord.com/api/webhooks/…',
  },
  {
    value: 'telegram',
    label: 'Telegram',
    tone: 'sky',
    hint: 'Send messages through your own bot. Create one with @BotFather and find your chat ID.',
    placeholder: '',
  },
  {
    value: 'ntfy',
    label: 'ntfy',
    tone: 'emerald',
    hint: 'Push notifications via ntfy.sh or a self-hosted ntfy server topic.',
    placeholder: '',
  },
  {
    value: 'gotify',
    label: 'Gotify',
    tone: 'cyan',
    hint: 'Send messages to your Gotify server using an application token.',
    placeholder: '',
  },
  {
    value: 'generic',
    label: 'Generic Webhook',
    tone: 'zinc',
    hint: 'DSD POSTs a JSON payload describing the alert to any HTTPS endpoint you control.',
    placeholder: 'https://hooks.example.com/dsd',
  },
];

function kindMeta(kind: string) {
  return WEBHOOK_KINDS.find((k) => k.value === kind) ?? WEBHOOK_KINDS[WEBHOOK_KINDS.length - 1];
}

function maskWebhookUrl(url: string): string {
  if (!url) return '—';
  try {
    const u = new URL(url);
    const path = u.pathname.length > 28 ? `${u.pathname.slice(0, 28)}…` : u.pathname;
    return `${u.protocol}//${u.host}${path}`;
  } catch {
    return url.length > 48 ? `${url.slice(0, 48)}…` : url;
  }
}

function WebhooksTab({
  webhooks,
  loading,
  canOperate,
  onChanged,
  notifyError,
}: {
  webhooks: WebhookConfig[];
  loading: boolean;
  canOperate: boolean;
  onChanged: () => Promise<void>;
  notifyError: (msg: string) => void;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const [modalOpen, setModalOpen] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const deleteWebhook = async (wh: WebhookConfig) => {
    const label = wh.name ?? kindMeta(webhookKind(wh)).label;
    const ok = await confirm({
      title: `Delete webhook "${label}"?`,
      description: 'Alert notifications will no longer be delivered to this channel.',
      confirmLabel: 'Delete Webhook',
      danger: true,
    });
    if (!ok) return;
    setDeletingId(wh.id);
    try {
      await api(`/api/alerts/webhooks/${wh.id}`, { method: 'DELETE' });
      toast.success(`Webhook "${label}" deleted`);
      await onChanged();
    } catch (err) {
      const msg = getErrorMessage(err);
      notifyError(msg);
      toast.error('Could not delete webhook', msg);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="space-y-4">
      <Card className="p-5">
        <SectionTitle
          title="Webhook notification channels"
          description="Every firing alert is delivered to each enabled channel. Add as many Discord, Telegram, ntfy, Gotify or generic endpoints as you like."
          icon={Webhook}
          actions={
            <Button
              variant="primary"
              size="sm"
              icon={Plus}
              disabled={!canOperate}
              title={canOperate ? undefined : 'Operator or admin role required'}
              onClick={() => setModalOpen(true)}
            >
              New Channel
            </Button>
          }
        />

        <div className="mt-5">
          {loading ? (
            <div className="grid gap-3 md:grid-cols-2">
              {Array.from({ length: 2 }).map((_, i) => (
                <Skeleton key={i} className="h-32 rounded-xl" />
              ))}
            </div>
          ) : webhooks.length === 0 ? (
            <EmptyState
              icon={Webhook}
              title="No notification channels yet"
              description="Alerts will still appear in the Alert Events tab, but no push notifications will be sent until you add a webhook channel."
              action={
                <Button variant="primary" size="sm" icon={Plus} disabled={!canOperate} onClick={() => setModalOpen(true)}>
                  Add First Channel
                </Button>
              }
            />
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {webhooks.map((wh) => {
                const kind = webhookKind(wh);
                const meta = kindMeta(kind);
                const url = webhookUrl(wh);
                const enabled = wh.enabled !== false;
                return (
                  <div
                    key={wh.id}
                    className={classNames(
                      'rounded-xl border p-4 transition-colors',
                      enabled
                        ? 'border-white/[0.07] bg-white/[0.02] hover:border-white/15'
                        : 'border-white/[0.05] bg-white/[0.01] opacity-65',
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-start gap-3">
                        <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-zinc-300">
                          {kind === 'discord' ? (
                            <Zap className="size-4 text-violet-300" />
                          ) : kind === 'telegram' ? (
                            <Bell className="size-4 text-sky-300" />
                          ) : kind === 'ntfy' ? (
                            <BellRing className="size-4 text-emerald-300" />
                          ) : kind === 'gotify' ? (
                            <Webhook className="size-4 text-cyan-300" />
                          ) : (
                            <Link2 className="size-4 text-zinc-300" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <p className="truncate text-sm font-semibold text-zinc-100">
                              {wh.name || meta.label}
                            </p>
                            <Badge tone={meta.tone}>{meta.label}</Badge>
                          </div>
                          <p className="mt-1 break-all font-mono text-[11px] text-zinc-500" title={url || undefined}>
                            {maskWebhookUrl(url)}
                          </p>
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1.5">
                        <Badge tone={enabled ? 'emerald' : 'zinc'} dot>
                          {enabled ? 'Enabled' : 'Disabled'}
                        </Badge>
                      </div>
                    </div>

                    <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
                      <span className="text-[11px] text-zinc-500">
                        {wh.created_at ? `Added ${formatRelative(wh.created_at)}` : `Channel #${wh.id}`}
                      </span>
                      <div className="flex items-center gap-1">
                        {url && <CopyButton text={url} label="Copy URL" size="xs" variant="ghost" />}
                        <IconButton
                          label={`Delete webhook ${wh.name ?? meta.label}`}
                          icon={Trash2}
                          tone="danger"
                          disabled={!canOperate || deletingId === wh.id}
                          loading={deletingId === wh.id}
                          onClick={() => void deleteWebhook(wh)}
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

      {modalOpen && (
        <WebhookModal
          onClose={() => setModalOpen(false)}
          onCreated={async () => {
            await onChanged();
          }}
        />
      )}
    </div>
  );
}

function WebhookModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => Promise<void> }) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<WebhookKind>('discord');
  const [enabled, setEnabled] = useState(true);
  const [url, setUrl] = useState('');
  const [tgToken, setTgToken] = useState('');
  const [tgChat, setTgChat] = useState('');
  const [ntfyServer, setNtfyServer] = useState('https://ntfy.sh');
  const [ntfyTopic, setNtfyTopic] = useState('');
  const [gotifyServer, setGotifyServer] = useState('');
  const [gotifyToken, setGotifyToken] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const meta = kindMeta(kind);

  const composedUrl = useMemo(() => {
    switch (kind) {
      case 'telegram': {
        const token = tgToken.trim();
        const chat = tgChat.trim();
        if (!token || !chat) return '';
        return `https://api.telegram.org/bot${token}/sendMessage?chat_id=${encodeURIComponent(chat)}`;
      }
      case 'ntfy': {
        const server = ntfyServer.trim().replace(/\/+$/, '');
        const topic = ntfyTopic.trim().replace(/^\/+/, '');
        if (!server || !topic) return '';
        return `${server}/${encodeURIComponent(topic)}`;
      }
      case 'gotify': {
        const server = gotifyServer.trim().replace(/\/+$/, '');
        const token = gotifyToken.trim();
        if (!server || !token) return '';
        return `${server}/message?token=${encodeURIComponent(token)}`;
      }
      case 'discord':
      case 'generic':
      default:
        return url.trim();
    }
  }, [kind, url, tgToken, tgChat, ntfyServer, ntfyTopic, gotifyServer, gotifyToken]);

  const changeKind = (next: WebhookKind) => {
    setKind(next);
    setError(null);
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleanName = name.trim();
    if (!cleanName) {
      setError('Give this channel a name.');
      return;
    }
    if (!composedUrl) {
      setError('Fill in the required connection details to build the webhook URL.');
      return;
    }
    try {
      const parsed = new URL(composedUrl);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        setError('Webhook URL must use http:// or https://');
        return;
      }
    } catch {
      setError('The resulting webhook URL is not valid. Check the fields above.');
      return;
    }
    setSaving(true);
    try {
      await api('/api/alerts/webhooks', {
        method: 'POST',
        body: { name: cleanName, kind, url: composedUrl, enabled },
      });
      toast.success(`Channel "${cleanName}" added`, `${meta.label} webhook will receive alert notifications.`);
      await onCreated();
      onClose();
    } catch (err) {
      const msg = getErrorMessage(err);
      setError(msg);
      toast.error('Could not add webhook channel', msg);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      icon={Webhook}
      title="New Webhook Channel"
      description="Pick a destination, fill in its credentials and DSD builds the delivery URL for you."
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="webhook-form" loading={saving}>
            Add Channel
          </Button>
        </>
      }
    >
      <form id="webhook-form" onSubmit={onSubmit} className="space-y-4">
        <Field label="Channel name" htmlFor="wh-name">
          <input
            id="wh-name"
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Homelab Alerts"
            autoFocus
            disabled={saving}
          />
        </Field>

        <div>
          <label className="label">Channel type</label>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {WEBHOOK_KINDS.map((k) => (
              <button
                key={k.value}
                type="button"
                onClick={() => changeKind(k.value)}
                disabled={saving}
                className={classNames(
                  'rounded-xl border px-2.5 py-2 text-xs font-medium transition-all',
                  kind === k.value
                    ? 'border-emerald-500/35 bg-emerald-500/[0.1] text-emerald-100 ring-1 ring-emerald-500/15'
                    : 'border-white/[0.07] bg-white/[0.02] text-zinc-400 hover:border-white/20 hover:text-zinc-100',
                )}
              >
                {k.label}
              </button>
            ))}
          </div>
          <p className="mt-2 text-[11px] leading-relaxed text-zinc-500">{meta.hint}</p>
        </div>

        {kind === 'telegram' ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Bot token" htmlFor="wh-tg-token" hint="From @BotFather, e.g. 123456:ABC-DEF…">
              <input
                id="wh-tg-token"
                className="input mono text-xs"
                value={tgToken}
                onChange={(e) => setTgToken(e.target.value)}
                placeholder="123456789:AAH…"
                autoComplete="off"
                disabled={saving}
              />
            </Field>
            <Field label="Chat ID" htmlFor="wh-tg-chat" hint="Numeric ID of the user, group or channel.">
              <input
                id="wh-tg-chat"
                className="input mono text-xs"
                value={tgChat}
                onChange={(e) => setTgChat(e.target.value)}
                placeholder="-1001234567890"
                autoComplete="off"
                disabled={saving}
              />
            </Field>
          </div>
        ) : kind === 'ntfy' ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="ntfy server" htmlFor="wh-ntfy-server">
              <input
                id="wh-ntfy-server"
                className="input mono text-xs"
                value={ntfyServer}
                onChange={(e) => setNtfyServer(e.target.value)}
                placeholder="https://ntfy.sh"
                autoComplete="off"
                disabled={saving}
              />
            </Field>
            <Field label="Topic" htmlFor="wh-ntfy-topic" hint="Use a hard-to-guess topic name; anyone who knows it can read it on public servers.">
              <input
                id="wh-ntfy-topic"
                className="input mono text-xs"
                value={ntfyTopic}
                onChange={(e) => setNtfyTopic(e.target.value)}
                placeholder="dsd-alerts-8f3k"
                autoComplete="off"
                disabled={saving}
              />
            </Field>
          </div>
        ) : kind === 'gotify' ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Gotify server URL" htmlFor="wh-gotify-server">
              <input
                id="wh-gotify-server"
                className="input mono text-xs"
                value={gotifyServer}
                onChange={(e) => setGotifyServer(e.target.value)}
                placeholder="https://gotify.example.com"
                autoComplete="off"
                disabled={saving}
              />
            </Field>
            <Field label="App token" htmlFor="wh-gotify-token" hint="Create an application in Gotify and copy its token.">
              <input
                id="wh-gotify-token"
                className="input mono text-xs"
                value={gotifyToken}
                onChange={(e) => setGotifyToken(e.target.value)}
                placeholder="A.xxxxxxxxxxxx"
                autoComplete="off"
                disabled={saving}
              />
            </Field>
          </div>
        ) : (
          <Field label="Webhook URL" htmlFor="wh-url" hint={meta.hint}>
            <input
              id="wh-url"
              className="input mono text-xs"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder={meta.placeholder}
              autoComplete="off"
              spellCheck={false}
              disabled={saving}
            />
          </Field>
        )}

        <div className="rounded-xl border border-white/[0.07] bg-black/25 px-3.5 py-3">
          <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-600">
            <Link2 className="size-3" />
            Delivery URL preview
          </p>
          <p className="mt-1.5 break-all font-mono text-[11px] leading-relaxed text-zinc-300">
            {composedUrl || <span className="text-zinc-600">Fill in the fields above to build the URL…</span>}
          </p>
        </div>

        <div className="flex items-center justify-between gap-4 rounded-xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-3">
          <div>
            <p className="text-sm font-medium text-zinc-200">Channel enabled</p>
            <p className="mt-0.5 text-xs text-zinc-500">Disabled channels stay saved but receive no notifications.</p>
          </div>
          <Toggle checked={enabled} onChange={setEnabled} label="Channel enabled" disabled={saving} />
        </div>

        {error && <Notice tone="rose">{error}</Notice>}
      </form>
    </Modal>
  );
}

/* ================================================================== */
/* Bookmarks manager                                                   */
/* ================================================================== */

function BookmarksTab({ canOperate }: { canOperate: boolean }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [bookmarks, setBookmarks] = useState<Bookmark[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Bookmark | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [query, setQuery] = useState('');

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await api<{ bookmarks: Bookmark[] } | Bookmark[]>('/api/bookmarks');
      const list = Array.isArray(res) ? res : res.bookmarks ?? [];
      setBookmarks(list);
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
  useInterval(() => {
    void load(true);
  }, 20000);

  const refresh = () => {
    setRefreshing(true);
    void load(true);
  };

  const deleteBookmark = async (bm: Bookmark) => {
    const ok = await confirm({
      title: `Delete bookmark "${bm.name}"?`,
      description: 'This removes the bookmark from the Overview launcher and stops its health checks.',
      confirmLabel: 'Delete Bookmark',
      danger: true,
    });
    if (!ok) return;
    setDeletingId(bm.id);
    try {
      await api(`/api/bookmarks/${bm.id}`, { method: 'DELETE' });
      toast.success('Bookmark deleted', bm.name);
      await load(true);
    } catch (err) {
      toast.error('Could not delete bookmark', getErrorMessage(err));
    } finally {
      setDeletingId(null);
    }
  };

  const openAdd = () => {
    setEditing(null);
    setModalOpen(true);
  };
  const openEdit = (bm: Bookmark) => {
    setEditing(bm);
    setModalOpen(true);
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return bookmarks ?? [];
    return (bookmarks ?? []).filter((bm) =>
      [bm.name, bm.url, bm.category].join(' ').toLowerCase().includes(q),
    );
  }, [bookmarks, query]);

  return (
    <div className="space-y-4">
      <Card className="p-5">
        <SectionTitle
          title="Bookmark health checks"
          description="Bookmarks pinned on the Overview launcher. Health checks probe each URL for status, latency and 24h uptime."
          icon={BookmarkIcon}
          actions={
            <>
              <div className="relative w-full sm:w-56">
                <input
                  className="input h-9 text-xs"
                  placeholder="Filter bookmarks…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="Filter bookmarks"
                />
              </div>
              <IconButton label="Reload bookmarks" icon={RefreshCw} loading={refreshing} onClick={refresh} />
              <Button
                variant="primary"
                size="sm"
                icon={Plus}
                disabled={!canOperate}
                title={canOperate ? undefined : 'Operator or admin role required'}
                onClick={openAdd}
              >
                Add Bookmark
              </Button>
            </>
          }
        />

        <div className="mt-5">
          {error && !bookmarks && (
            <Notice
              tone="rose"
              action={
                <Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => void load()}>
                  Retry
                </Button>
              }
            >
              Could not load bookmarks: {error}
            </Notice>
          )}

          {loading && !bookmarks ? (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {Array.from({ length: 3 }).map((_, i) => (
                <Skeleton key={i} className="h-36 rounded-xl" />
              ))}
            </div>
          ) : !bookmarks || bookmarks.length === 0 ? (
            <EmptyState
              icon={BookmarkIcon}
              title="No bookmarks yet"
              description="Pin your self-hosted services — Jellyfin, Grafana, Home Assistant and more — to the Overview launcher with live health checks."
              action={
                <Button variant="primary" size="sm" icon={Plus} disabled={!canOperate} onClick={openAdd}>
                  Add First Bookmark
                </Button>
              }
            />
          ) : filtered.length === 0 ? (
            <EmptyState
              icon={Globe}
              title="No bookmarks match your filter"
              description={`Nothing matched “${query}”.`}
              action={
                <Button
                  variant="secondary"
                  size="sm"
                  icon={X}
                  onClick={() => {
                    setQuery('');
                  }}
                >
                  Clear filter
                </Button>
              }
            />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {filtered.map((bm) => {
                const tone = bm.status === 'up' ? 'emerald' : bm.status === 'down' ? 'rose' : 'zinc';
                return (
                  <div
                    key={bm.id}
                    className="flex flex-col rounded-xl border border-white/[0.07] bg-white/[0.02] p-4 transition-colors hover:border-white/15"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-white/10 bg-gradient-to-br from-white/[0.09] to-white/[0.02]">
                          {bm.icon && /^https?:\/\//i.test(bm.icon) ? (
                            <img src={bm.icon} alt="" className="size-full object-cover" />
                          ) : bm.icon ? (
                            <span className="text-lg leading-none">{bm.icon}</span>
                          ) : (
                            <Globe className="size-5 text-zinc-400" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-zinc-100">{bm.name}</p>
                          <Badge tone="zinc" className="mt-1">
                            {bm.category || 'Services'}
                          </Badge>
                        </div>
                      </div>
                      <StatusDot
                        status={bm.status === 'up' ? 'up' : bm.status === 'down' ? 'down' : 'unknown'}
                        pulse={bm.status === 'up'}
                      />
                    </div>

                    <a
                      href={bm.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-3 flex items-center gap-1.5 truncate font-mono text-[11px] text-zinc-500 transition-colors hover:text-emerald-300"
                      title={bm.url}
                    >
                      <ExternalLink className="size-3 shrink-0" />
                      <span className="truncate">{bm.url}</span>
                    </a>

                    <div className="mt-3 flex flex-wrap items-center gap-1.5">
                      <Badge tone={tone} dot={bm.check_enabled}>
                        {bm.check_enabled ? (bm.status === 'up' ? 'Online' : bm.status === 'down' ? 'Offline' : 'Unknown') : 'Checks off'}
                      </Badge>
                      {bm.check_enabled && (
                        <>
                          <Badge tone="zinc" className="font-mono">
                            {bm.latency_ms !== null && bm.latency_ms !== undefined ? `${bm.latency_ms} ms` : '— ms'}
                          </Badge>
                          <Badge tone="zinc" className="font-mono">
                            {formatUptimePct(bm.uptime_24h)} 24h
                          </Badge>
                        </>
                      )}
                    </div>

                    <div className="mt-3 flex items-center justify-end gap-1 border-t border-white/[0.06] pt-2.5">
                      <Button
                        size="xs"
                        variant="ghost"
                        icon={Pencil}
                        disabled={!canOperate}
                        onClick={() => openEdit(bm)}
                      >
                        Edit
                      </Button>
                      <IconButton
                        label={`Delete bookmark ${bm.name}`}
                        icon={Trash2}
                        tone="danger"
                        disabled={!canOperate || deletingId === bm.id}
                        loading={deletingId === bm.id}
                        onClick={() => void deleteBookmark(bm)}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Card>

      {modalOpen && (
        <BookmarkModal
          key={editing?.id ?? 'new'}
          open={modalOpen}
          bookmark={editing}
          onClose={() => {
            setModalOpen(false);
            setEditing(null);
          }}
          onSaved={() => {
            void load(true);
          }}
        />
      )}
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
  const { refresh: refreshTelemetry } = useTelemetry();

  const [settings, setSettings] = useState<SettingsResponse | null>(null);
  const [intervalHours, setIntervalHours] = useState<string>('6');
  const [idleMinutes, setIdleMinutes] = useState<string>('180');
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
  const [rebooting, setRebooting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api<SettingsResponse>('/api/settings');
      setSettings(res);
      setIntervalHours(String(res.update_check_interval_hours));
      setIdleMinutes(String(res.terminal_idle_timeout_minutes));
      setHostnameDraft(res.hostname ?? '');
      setIdleTimeoutMinutes(res.terminal_idle_timeout_minutes);
      setError(null);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [setIdleTimeoutMinutes]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    const h = Number(intervalHours);
    const m = Number(idleMinutes);
    if (!Number.isInteger(h) || h < 0 || h > 168) {
      toast.error('Invalid update interval', 'Enter a whole number of hours between 0 (manual) and 168.');
      return;
    }
    if (!Number.isInteger(m) || m < 1 || m > 1440) {
      toast.error('Invalid terminal timeout', 'Enter a whole number of minutes between 1 and 1440.');
      return;
    }
    setSaving(true);
    try {
      const res = await api<SettingsResponse>('/api/settings', {
        method: 'PUT',
        body: {
          update_check_interval_hours: h,
          terminal_idle_timeout_minutes: m,
        },
      });
      setSettings(res);
      setIntervalHours(String(res.update_check_interval_hours));
      setIdleMinutes(String(res.terminal_idle_timeout_minutes));
      setHostnameDraft((prev) => res.hostname ?? prev);
      setIdleTimeoutMinutes(res.terminal_idle_timeout_minutes);
      toast.success('Settings saved', 'Update scheduler and terminal reaper updated.');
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
      toast.success(
        next ? 'Auto-update enabled' : 'Auto-update disabled',
        next
          ? 'DSD will install new releases automatically and restart.'
          : 'New DSD releases will no longer install automatically.',
      );
    } catch (err) {
      toast.error('Could not save auto-update setting', getErrorMessage(err));
    } finally {
      setAutoUpdateSaving(false);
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
      setHostnameError('Enter a server hostname.');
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
      toast.success(
        'Reboot initiated',
        'The server is restarting now. DSD will be back in a moment — reload the page if it does not reconnect on its own.',
      );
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
        <Notice tone="amber">Only administrators can change system settings.</Notice>
      )}

      <Card className="p-5 space-y-4">
        <SectionTitle
          title="Update checks"
          description="Control how often DSD checks OCI registries and the host package manager (dnf/apt/pacman/apk). Default is every 6 hours."
          icon={RefreshCw}
        />

        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Check interval (hours)"
            hint="Set to 0 to disable automatic background checks (manual only). Max 168h (7 days)."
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
                    'rounded-md border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50',
                    intervalHours === p.v
                      ? 'border-[#5b72f5]/50 bg-[#5b72f5]/15 text-[#f1f3f7]'
                      : 'border-white/[0.08] bg-white/[0.03] text-neutral-400 hover:bg-white/[0.06] hover:text-neutral-200',
                  )}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-lg border border-white/[0.06] bg-black/25 px-3.5 py-2.5 text-xs text-neutral-400">
          <span>
            Last checked:{' '}
            <span className="mono text-neutral-200">
              {settings?.last_update_check_at ? `${formatRelative(settings.last_update_check_at)} (${formatDateTime(settings.last_update_check_at)})` : 'Never checked'}
            </span>
          </span>
          <span>
            Next scheduled:{' '}
            <span className="mono text-neutral-200">
              {settings?.next_update_check_at ? formatDateTime(settings.next_update_check_at) : 'Manual only'}
            </span>
          </span>
        </div>
      </Card>

      <Card className="p-5 space-y-4">
        <SectionTitle
          title="Persistent web terminals"
          description="Terminal tabs stay alive on the server when you switch tabs or reload the page. Sessions are automatically closed after this period of inactivity (default: 3 hours)."
          icon={SquareTerminal}
          actions={
            <Link to="/terminal" className="text-xs text-blue-400 hover:underline">
              {targets.length} open tab{targets.length === 1 ? '' : 's'} →
            </Link>
          }
        />

        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Inactivity timeout (minutes)"
            hint="1 to 1440 minutes (24h). Default is 180 minutes (3 hours)."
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
                    'rounded-md border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50',
                    idleMinutes === p.v
                      ? 'border-[#5b72f5]/50 bg-[#5b72f5]/15 text-[#f1f3f7]'
                      : 'border-white/[0.08] bg-white/[0.03] text-neutral-400 hover:bg-white/[0.06] hover:text-neutral-200',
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
      <SectionTitle
        title="DSD Software & Auto-Update"
        description="Check GitHub for the latest DSD release and install it without leaving the dashboard. DSD restarts itself after updating."
        icon={Download}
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
            <span className="mono rounded-md border border-white/[0.08] bg-black/30 px-2 py-1 text-xs text-neutral-200">
              {formatVersion(suStatus.current_version)}
            </span>
            {suStatus.latest_version && (
              <>
                <span className="text-zinc-600">→</span>
                <span className="mono rounded-md border border-white/[0.08] bg-black/30 px-2 py-1 text-xs text-neutral-200">
                  {formatVersion(suStatus.latest_version)}
                </span>
              </>
            )}
            {updateAvailable ? (
              <Badge tone="amber" dot pulse>
                Update available
              </Badge>
            ) : (
              <Badge tone="emerald" dot>
                Up to date
              </Badge>
            )}
            {suStatus.updating && (
              <Badge tone="cyan" dot pulse>
                Updating…
              </Badge>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-lg border border-white/[0.06] bg-black/25 px-3.5 py-2.5 text-xs text-neutral-400">
            {!suStatus.latest_version && (
              <span>
                Latest release: <span className="mono text-neutral-200">Not checked yet</span>
              </span>
            )}
            <span>
              Last checked:{' '}
              <span className="mono text-neutral-200">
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
                className="inline-flex items-center gap-1 font-medium text-[#8b9bff] transition-colors hover:text-[#b3bfff] hover:underline"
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
                {!isAdmin && <span className="text-xs text-zinc-500">Only administrators can apply updates.</span>}
              </div>
            )
          )}
        </>
      ) : null}

      <div className="flex items-center justify-between gap-4 rounded-xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-3">
        <div>
          <p className="text-sm font-medium text-zinc-200">Auto-update DSD</p>
          <p className="mt-0.5 text-xs text-zinc-500">
            Automatically download and install new DSD releases, then restart.
          </p>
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
      <SectionTitle
        title="Server Hostname & Reboot"
        description="Rename this host as it appears across DSD, or reboot the machine when you need a clean restart."
        icon={Server}
      />

      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
        <Field
          label="Server hostname"
          htmlFor="settings-hostname"
          hint="Letters, numbers, dashes and dots — e.g. homelab-server. Saved to the host and reflected in DSD right away."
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
        <p className="text-xs text-zinc-500">Only administrators can change the hostname or reboot the server.</p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] pt-4">
        <div className="min-w-0">
          <p className="text-sm font-medium text-zinc-200">Reboot Server</p>
          <p className="mt-0.5 text-xs leading-relaxed text-zinc-500">
            Restart the whole machine. All services and containers stop and start again with the host.
          </p>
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
    </div>
  );
}
