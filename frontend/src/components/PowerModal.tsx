import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Power, RotateCw, X } from 'lucide-react';
import { api, getErrorMessage } from '../lib/api';
import { classNames } from '../lib/format';
import { useToast } from './Toast';

type HoldAction = 'poweroff' | 'reboot' | 'restart-dsd';

const HOLD_MS = 500;

interface PowerModalProps {
  open: boolean;
  onClose: () => void;
}

const GREY_BOX_CLASS =
  'border-[#8c8c8c]/50 bg-white/[0.04] hover:border-[#8c8c8c]/80 hover:bg-white/[0.08] focus:outline-none focus-visible:border-[#8c8c8c]';

function DsdLogoMark() {
  return (
    <svg viewBox="0 0 32 32" className="relative z-10 size-9" role="img" aria-label="dsd logo">
      {/* d */}
      <rect x="8" y="10" width="2" height="2" fill="#efefef" />
      <rect x="2" y="12" width="8" height="2" fill="#efefef" />
      <rect x="2" y="14" width="2" height="2" fill="#efefef" />
      <rect x="8" y="14" width="2" height="2" fill="#efefef" />
      <rect x="2" y="16" width="2" height="4" fill="#cccccc" />
      <rect x="4" y="16" width="4" height="4" fill="#414141" />
      <rect x="8" y="16" width="2" height="4" fill="#cccccc" />
      <rect x="2" y="20" width="8" height="2" fill="#cccccc" />
      {/* s */}
      <rect x="12" y="12" width="8" height="2" fill="#efefef" />
      <rect x="12" y="14" width="2" height="2" fill="#efefef" />
      <rect x="14" y="14" width="4" height="2" fill="#414141" />
      <rect x="12" y="16" width="2" height="2" fill="#cccccc" />
      <rect x="14" y="16" width="6" height="2" fill="#efefef" />
      <rect x="16" y="18" width="2" height="2" fill="#414141" />
      <rect x="18" y="18" width="2" height="2" fill="#cccccc" />
      <rect x="12" y="20" width="8" height="2" fill="#cccccc" />
      {/* d */}
      <rect x="28" y="10" width="2" height="2" fill="#efefef" />
      <rect x="22" y="12" width="8" height="2" fill="#efefef" />
      <rect x="22" y="14" width="2" height="2" fill="#efefef" />
      <rect x="28" y="14" width="2" height="2" fill="#efefef" />
      <rect x="22" y="16" width="2" height="4" fill="#cccccc" />
      <rect x="24" y="16" width="4" height="4" fill="#414141" />
      <rect x="28" y="16" width="2" height="4" fill="#cccccc" />
      <rect x="22" y="20" width="8" height="2" fill="#cccccc" />
    </svg>
  );
}

const ACTION_META: Record<
  HoldAction,
  { endpoint: string; fallback: string; errorTitle: string }
> = {
  poweroff: {
    endpoint: '/api/system/poweroff',
    fallback: 'Power off initiated',
    errorTitle: 'Power off failed',
  },
  reboot: {
    endpoint: '/api/system/reboot',
    fallback: 'Reboot initiated',
    errorTitle: 'Reboot failed',
  },
  'restart-dsd': {
    endpoint: '/api/system/restart-dsd',
    fallback: 'Stopping DSD; restarting in 10s',
    errorTitle: 'Restart DSD failed',
  },
};

export function PowerModal({ open, onClose }: PowerModalProps) {
  const toast = useToast();
  const [holding, setHolding] = useState<HoldAction | null>(null);
  const [progress, setProgress] = useState(0);
  const [busy, setBusy] = useState<HoldAction | null>(null);

  const rafRef = useRef<number | null>(null);
  const startRef = useRef<number>(0);
  const activeActionRef = useRef<HoldAction | null>(null);
  const firedRef = useRef(false);

  const cancelHold = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    activeActionRef.current = null;
    setHolding(null);
    setProgress(0);
  }, []);

  const closeModal = useCallback(() => {
    cancelHold();
    onClose();
  }, [cancelHold, onClose]);

  useEffect(() => {
    if (!open) {
      cancelHold();
      setBusy(null);
      firedRef.current = false;
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeModal();
      }
    };
    const onBlur = () => cancelHold();
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', onBlur);
      cancelHold();
    };
  }, [open, cancelHold, closeModal]);

  const execute = useCallback(
    async (action: HoldAction) => {
      setBusy(action);
      const meta = ACTION_META[action];
      try {
        const res = await api<{ ok?: boolean; message?: string }>(meta.endpoint, {
          method: 'POST',
        });
        toast.success(res?.message || meta.fallback);
        closeModal();
      } catch (err) {
        toast.error(meta.errorTitle, getErrorMessage(err));
      } finally {
        setBusy(null);
        firedRef.current = false;
      }
    },
    [closeModal, toast],
  );

  const startHold = useCallback(
    (action: HoldAction) => {
      if (busy || firedRef.current || activeActionRef.current === action) return;
      cancelHold();
      activeActionRef.current = action;
      startRef.current = performance.now();
      setHolding(action);
      setProgress(0);

      const tick = (now: number) => {
        if (activeActionRef.current !== action) return;
        const pct = Math.min(1, (now - startRef.current) / HOLD_MS);
        setProgress(pct);
        if (pct >= 1) {
          firedRef.current = true;
          cancelHold();
          void execute(action);
          return;
        }
        rafRef.current = window.requestAnimationFrame(tick);
      };

      rafRef.current = window.requestAnimationFrame(tick);
    },
    [busy, cancelHold, execute],
  );

  if (!open) return null;

  const holdProps = (action: HoldAction) => ({
    disabled: busy !== null,
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      e.currentTarget.setPointerCapture?.(e.pointerId);
      startHold(action);
    },
    onPointerUp: cancelHold,
    onPointerLeave: cancelHold,
    onPointerCancel: cancelHold,
    onKeyDown: (e: React.KeyboardEvent<HTMLButtonElement>) => {
      if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
        e.preventDefault();
        startHold(action);
      }
    },
    onKeyUp: (e: React.KeyboardEvent<HTMLButtonElement>) => {
      if (e.key === ' ' || e.key === 'Enter') cancelHold();
    },
    style: { touchAction: 'none' as const },
  });

  const fillWidth = (action: HoldAction) =>
    holding === action ? `${Math.round(progress * 100)}%` : '0%';

  return createPortal(
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/75 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeModal();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="power-modal-title"
    >
      <div className="w-full max-w-[296px] border border-white/[0.12] bg-[#111111] p-6 shadow-[0_24px_64px_rgba(0,0,0,0.65)]">
        <div className="mb-5 flex items-baseline justify-between gap-2">
          <h2 id="power-modal-title" className="text-sm font-semibold text-[#ffffff]">
            Power
          </h2>
          <span className="text-[11px] font-medium text-[#8c8c8c]">(500ms)</span>
        </div>

        {/* 2x2 grid: Power off & Reboot on top, Restart dsd & Nothing on bottom */}
        <div className="grid grid-cols-2 gap-4">
          {/* Top-left: Power off (grey box, red icon, left-to-right red fill, 500ms hold) */}
          <div className="flex flex-col items-center gap-2">
            <button
              type="button"
              {...holdProps('poweroff')}
              aria-label="Power off (hold 500ms)"
              className={classNames(
                'relative flex size-24 select-none items-center justify-center overflow-hidden border text-[#e5484d] transition-[background-color,border-color] duration-120 ease-out',
                GREY_BOX_CLASS,
                busy !== null && 'cursor-not-allowed opacity-60',
              )}
            >
              <span
                aria-hidden
                className="pointer-events-none absolute inset-y-0 left-0 bg-[#e5484d]/45"
                style={{ width: fillWidth('poweroff') }}
              />
              <Power className="relative z-10 size-7" />
            </button>
            <span className="text-xs font-semibold text-[#ffffff]">Power off</span>
          </div>

          {/* Top-right: Reboot (grey box, orange icon, left-to-right orange fill, 500ms hold) */}
          <div className="flex flex-col items-center gap-2">
            <button
              type="button"
              {...holdProps('reboot')}
              aria-label="Reboot (hold 500ms)"
              className={classNames(
                'relative flex size-24 select-none items-center justify-center overflow-hidden border text-[#f97316] transition-[background-color,border-color] duration-120 ease-out',
                GREY_BOX_CLASS,
                busy !== null && 'cursor-not-allowed opacity-60',
              )}
            >
              <span
                aria-hidden
                className="pointer-events-none absolute inset-y-0 left-0 bg-[#f97316]/45"
                style={{ width: fillWidth('reboot') }}
              />
              <RotateCw className="relative z-10 size-7" />
            </button>
            <span className="text-xs font-semibold text-[#ffffff]">Reboot</span>
          </div>

          {/* Bottom-left: Restart dsd (grey box, dsd logo icon, left-to-right blue fill, 500ms hold) */}
          <div className="flex flex-col items-center gap-2">
            <button
              type="button"
              {...holdProps('restart-dsd')}
              aria-label="Restart dsd (hold 500ms)"
              className={classNames(
                'relative flex size-24 select-none items-center justify-center overflow-hidden border transition-[background-color,border-color] duration-120 ease-out',
                GREY_BOX_CLASS,
                busy !== null && 'cursor-not-allowed opacity-60',
              )}
            >
              <span
                aria-hidden
                className="pointer-events-none absolute inset-y-0 left-0 bg-[#2563eb]/45"
                style={{ width: fillWidth('restart-dsd') }}
              />
              <DsdLogoMark />
            </button>
            <span className="text-xs font-semibold text-[#ffffff]">Restart dsd</span>
          </div>

          {/* Bottom-right: Nothing (grey box, grey X icon, instant dismiss) */}
          <div className="flex flex-col items-center gap-2">
            <button
              type="button"
              onClick={closeModal}
              aria-label="Nothing"
              className={classNames(
                'flex size-24 items-center justify-center border text-[#8c8c8c] transition-[background-color,border-color,color] duration-120 ease-out hover:text-[#b3b3b3]',
                GREY_BOX_CLASS,
              )}
            >
              <X className="size-7" />
            </button>
            <span className="text-xs font-semibold text-[#b3b3b3]">Nothing</span>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
