import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, Info, TriangleAlert, X, XCircle } from 'lucide-react';
import { classNames } from '../lib/format';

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
  success: { border: 'border-white/10', icon: CheckCircle2, iconColor: 'text-emerald-400' },
  error: { border: 'border-white/10', icon: XCircle, iconColor: 'text-rose-400' },
  info: { border: 'border-white/10', icon: Info, iconColor: 'text-[#8b9bff]' },
  warning: { border: 'border-white/10', icon: TriangleAlert, iconColor: 'text-amber-400' },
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
                  'pointer-events-auto flex animate-slide-up items-start gap-3 rounded-xl border bg-[#111113] px-4 py-3 shadow-lg shadow-black/50',
                  s.border,
                )}
              >
                <Icon className={classNames('mt-0.5 size-4 shrink-0', s.iconColor)} />
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-medium text-zinc-100">{t.message}</p>
                  {t.description && (
                    <p className="mt-0.5 break-words text-xs leading-relaxed text-zinc-400">{t.description}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => remove(t.id)}
                  className="rounded-md p-0.5 text-zinc-500 transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] hover:bg-white/10 hover:text-zinc-200"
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
