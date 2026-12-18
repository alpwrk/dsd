import type { AlertEvent, AlertRule, WebhookConfig } from '../types';

export function isAlertActive(e: AlertEvent): boolean {
  if (typeof e.resolved === 'boolean') return !e.resolved;
  if (e.resolved_at) return false;
  if (typeof e.status === 'string' && /resolve|clear|ok|closed|normal/i.test(e.status)) return false;
  return true;
}

export type SeverityLevel = 'critical' | 'warning' | 'info';

export function eventSeverity(e: AlertEvent): SeverityLevel {
  const s = String(e.severity ?? '').toLowerCase();
  if (s.startsWith('crit') || s === 'error' || s === 'high' || s === 'fatal') return 'critical';
  if (s.startsWith('warn') || s === 'medium') return 'warning';
  return 'info';
}

export function severityTone(level: SeverityLevel): 'rose' | 'amber' | 'cyan' {
  return level === 'critical' ? 'rose' : level === 'warning' ? 'amber' : 'cyan';
}

export function eventMessage(e: AlertEvent): string {
  if (typeof e.message === 'string' && e.message.trim()) return e.message;
  const subject = e.rule_name ?? e.name ?? e.metric ?? 'Alert';
  const value = typeof e.value === 'number' ? ` (value: ${e.value})` : '';
  return `${subject} triggered${value}`;
}

export function eventTime(e: AlertEvent): string | undefined {
  return e.triggered_at ?? e.created_at;
}

export function ruleName(rule: AlertRule): string {
  return rule.name ?? rule.metric ?? `Rule #${rule.id}`;
}

export function ruleOperator(rule: AlertRule): string {
  return rule.operator ?? '>';
}

export function ruleCondition(rule: AlertRule): string {
  const metric = rule.metric ?? 'metric';
  const op = ruleOperator(rule);
  const threshold = rule.threshold ?? '?';
  return `${metric} ${op} ${threshold}`;
}

export function webhookKind(w: WebhookConfig): string {
  const raw = w.kind ?? w.type ?? w.channel_type ?? 'generic';
  return String(raw).toLowerCase();
}

export function webhookUrl(w: WebhookConfig): string {
  return w.url ?? w.target_url ?? w.webhook_url ?? '';
}
