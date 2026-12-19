import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, Info, TriangleAlert, X, XCircle } from 'lucide-react';
import { classNames } from '../lib/format';
import { sendSystemNotification } from '../lib/notifications';

type ToastKind = 'success' | 'error' | 'info' | 'warning';

interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
  description?: string;
}

interface ToastApi {
  success: (message: string, description?: string) => void;
  error: (message: string, description?: string) => void;
  info: (message: string, description?: string) => void;
  warning: (message: string, description?: string) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

const styles: Record<ToastKind, { border: string; icon: typeof Info; iconColor: string }> = {
  success: { border: 'border-white/[0.12]', icon: CheckCircle2, iconColor: 'text-[#4cc38a]' },
  error: { border: 'border-white/[0.12]', icon: XCircle, iconColor: 'text-[#e5484d]' },
  info: { border: 'border-white/[0.12]', icon: Info, iconColor: 'text-[#2563eb]' },
  warning: { border: 'border-white/[0.12]', icon: TriangleAlert, iconColor: 'text-[#e0a542]' },
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const idRef = useRef(1);

  const remove = useCallback((id: number) => {
    setItems((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const push = useCallback(
    (kind: ToastKind, message: string, description?: string) => {
      const id = idRef.current++;
      setItems((prev) => [...prev.slice(-4), { id, kind, message, description }]);
      if (kind === 'error' || kind === 'warning') {
        sendSystemNotification(message, description, { kind });
      }
      window.setTimeout(() => remove(id), kind === 'error' ? 7000 : 4200);
    },
    [remove],
  );

  const api = useMemo<ToastApi>(
    () => ({
      success: (m, d) => push('success', m, d),
      error: (m, d) => push('error', m, d),
      info: (m, d) => push('info', m, d),
      warning: (m, d) => push('warning', m, d),
    }),
    [push],
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      {createPortal(
        <div className="pointer-events-none fixed bottom-4 right-4 z-[90] flex w-[min(92vw,380px)] flex-col gap-2">
          {items.map((t) => {
            const s = styles[t.kind];
            const Icon = s.icon;
            return (
              <div
                key={t.id}
                role="status"
                className={classNames(
                  'pointer-events-auto flex animate-slide-up items-start gap-3 rounded-xl border bg-[#1a1a1a] px-4 py-3 shadow-[0_12px_32px_rgba(0,0,0,0.45)]',
                  s.border,
                )}
              >
                <Icon className={classNames('mt-0.5 size-4 shrink-0', s.iconColor)} />
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-medium text-[#ffffff]">{t.message}</p>
                  {t.description && (
                    <p className="mt-0.5 break-words text-xs leading-relaxed text-[#b3b3b3]">{t.description}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => remove(t.id)}
                  className="rounded-md p-0.5 text-[#8c8c8c] transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] hover:bg-white/10 hover:text-[#ffffff]"
                  aria-label="Dismiss notification"
                >
                  <X className="size-3.5" />
                </button>
              </div>
            );
          })}
        </div>,
        document.body,
      )}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used inside ToastProvider');
  return ctx;
}
