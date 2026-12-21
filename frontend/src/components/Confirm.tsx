import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { TriangleAlert } from 'lucide-react';
import { Button } from './ui';

export interface ConfirmOptions {
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

type ConfirmFn = (opts: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<ConfirmFn | null>(null);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const resolverRef = useRef<((ok: boolean) => void) | null>(null);

  const confirm = useCallback<ConfirmFn>((opts) => {
    if (resolverRef.current) resolverRef.current(false);
    setOptions(opts);
    return new Promise<boolean>((resolve) => {
      resolverRef.current = resolve;
    });
  }, []);

  const settle = useCallback((ok: boolean) => {
    resolverRef.current?.(ok);
    resolverRef.current = null;
    setOptions(null);
  }, []);

  useEffect(() => {
    if (!options) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') settle(false);
      // Never auto-confirm destructive actions on a stray Enter key.
      if (e.key === 'Enter' && !options.danger) settle(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [options, settle]);

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {options &&
        createPortal(
          <div className="fixed inset-0 z-[80] flex items-center justify-center p-4">
            <div className="fixed inset-0 animate-fade-in bg-black/65" onClick={() => settle(false)} />
            <div
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="dsd-confirm-title"
              aria-describedby={options.description ? 'dsd-confirm-desc' : undefined}
              className={
                options.danger
                  ? 'relative z-10 w-full max-w-md animate-slide-up border border-white/[0.12] border-t-[#e5484d] bg-[#111111] p-5 shadow-[0_24px_64px_rgba(0,0,0,0.65)]'
                  : 'relative z-10 w-full max-w-md animate-slide-up border border-white/[0.12] bg-[#111111] p-5 shadow-[0_24px_64px_rgba(0,0,0,0.65)]'
              }
            >
              <div className="flex items-start gap-3">
                <TriangleAlert
                  className={
                    options.danger
                      ? 'mt-0.5 size-4 shrink-0 text-[#e5484d]'
                      : 'mt-0.5 size-4 shrink-0 text-[#e0a542]'
                  }
                />
                <div className="min-w-0 flex-1">
                  <h2 id="dsd-confirm-title" className="text-sm font-medium text-[#ffffff]">{options.title}</h2>
                  {options.description && (
                    <p id="dsd-confirm-desc" className="mt-1.5 whitespace-pre-line text-sm leading-relaxed text-[#b3b3b3]">
                      {options.description}
                    </p>
                  )}
                </div>
              </div>
              <div className="mt-5 flex justify-end gap-2">
                <Button variant="ghost" onClick={() => settle(false)} autoFocus={Boolean(options.danger)}>
                  {options.cancelLabel ?? 'Cancel'}
                </Button>
                <Button
                  variant={options.danger ? 'danger' : 'primary'}
                  onClick={() => settle(true)}
                  autoFocus={!options.danger}
                >
                  {options.confirmLabel ?? 'Confirm'}
                </Button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): ConfirmFn {
  const ctx = useContext(ConfirmContext);
  if (!ctx) throw new Error('useConfirm must be used inside ConfirmProvider');
  return ctx;
}
