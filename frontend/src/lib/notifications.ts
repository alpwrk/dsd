// Browser (system-level) notifications for alerts, warnings and errors.
// The Notification API needs a secure context (https:// or localhost) and a
// user gesture for the permission prompt.

const PREF_KEY = 'dsd.notifications.enabled';
const listeners = new Set<() => void>();

export type NotifySupport = 'ok' | 'unsupported' | 'insecure';

export function notifySupport(): NotifySupport {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return typeof window !== 'undefined' && !window.isSecureContext ? 'insecure' : 'unsupported';
  }
  return window.isSecureContext ? 'ok' : 'insecure';
}

export function notifyPermission(): NotificationPermission | 'unsupported' {
  return typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;
}

export function notificationsEnabled(): boolean {
  if (notifyPermission() !== 'granted') return false;
  return localStorage.getItem(PREF_KEY) !== '0';
}

export function setNotificationsEnabled(on: boolean): void {
  localStorage.setItem(PREF_KEY, on ? '1' : '0');
  listeners.forEach((fn) => fn());
}

export function subscribeNotifications(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Ask the browser for permission. Must be called from a click handler. */
export async function requestNotificationAccess(): Promise<NotificationPermission | 'unsupported'> {
  if (notifySupport() !== 'ok') return 'unsupported';
  const result = await Notification.requestPermission();
  if (result === 'granted') localStorage.setItem(PREF_KEY, '1');
  listeners.forEach((fn) => fn());
  return result;
}

export type NotifyKind = 'error' | 'warning' | 'alert' | 'info' | 'success';

/**
 * Show a system notification. Skipped while the DSD tab is focused (an
 * in-app toast is already visible) unless `force` is set.
 */
export function sendSystemNotification(
  title: string,
  body?: string,
  opts: { kind?: NotifyKind; force?: boolean } = {},
): boolean {
  if (!notificationsEnabled()) return false;
  if (!opts.force && document.visibilityState === 'visible' && document.hasFocus()) return false;
  try {
    const n = new Notification(title, {
      body,
      tag: `dsd-${opts.kind ?? 'info'}-${title}`,
      icon: '/favicon.ico',
      requireInteraction: opts.kind === 'error' || opts.kind === 'alert',
    });
    n.onclick = () => {
      window.focus();
      n.close();
    };
    return true;
  } catch {
    return false;
  }
}
