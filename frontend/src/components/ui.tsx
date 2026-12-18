import {
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  useEffect,
  useId,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  ChevronDown,
  Copy,
  Inbox,
  LoaderCircle,
  TriangleAlert,
  X,
  type LucideIcon,
} from 'lucide-react';
import { classNames } from '../lib/format';

/* ------------------------------------------------------------------ */
/* Buttons                                                             */
/* ------------------------------------------------------------------ */

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'outline' | 'cyan';
type ButtonSize = 'xs' | 'sm' | 'md';

const buttonVariants: Record<ButtonVariant, string> = {
  primary:
    'border border-transparent bg-[var(--color-primary)] text-white shadow-xs inset-shadow-[0_1px_rgba(255,255,255,0.16)] hover:bg-[var(--color-primary-hover)] active:scale-[0.97] font-medium',
  secondary:
    'border border-white/[0.11] bg-white/[0.04] text-neutral-100 inset-shadow-[0_-1px_rgba(255,255,255,0.04)] hover:border-white/[0.16] hover:bg-white/[0.08] active:scale-[0.97]',
  ghost:
    'border border-transparent text-neutral-400 hover:bg-white/[0.06] hover:text-neutral-100 active:scale-[0.97]',
  danger:
    'border border-red-500/25 bg-red-500/12 text-red-300 hover:border-red-500/40 hover:bg-red-500/20 active:scale-[0.97]',
  outline:
    'border border-white/[0.11] bg-transparent text-neutral-200 hover:bg-white/[0.06] active:scale-[0.97]',
  cyan: 'border border-blue-500/25 bg-blue-500/12 text-blue-300 hover:bg-blue-500/20 active:scale-[0.97]',
};

const buttonSizes: Record<ButtonSize, string> = {
  xs: 'h-6 gap-1 rounded-md px-2 text-[11px]',
  sm: 'h-7 gap-1.5 rounded-[var(--control-radius)] px-2.5 text-xs',
  md: 'h-8 gap-1.5 rounded-[var(--control-radius)] px-3 text-[13px]',
};

export function buttonClasses(variant: ButtonVariant = 'secondary', size: ButtonSize = 'md', extra?: string): string {
  return classNames(
    'inline-flex select-none items-center justify-center whitespace-nowrap font-medium transition-all duration-150 disabled:pointer-events-none disabled:opacity-50',
    buttonVariants[variant],
    buttonSizes[size],
    extra,
  );
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: LucideIcon;
}

export function Button({
  variant = 'secondary',
  size = 'md',
  loading = false,
  icon: Icon,
  className,
  children,
  disabled,
  type = 'button',
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={buttonClasses(variant, size, className)}
      {...rest}
    >
      {loading ? (
        <LoaderCircle className="size-3.5 animate-spin" />
      ) : Icon ? (
        <Icon className={size === 'xs' ? 'size-3.5' : 'size-4'} />
      ) : null}
      {children}
    </button>
  );
}

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  icon: LucideIcon;
  tone?: 'default' | 'danger' | 'success' | 'ghost';
  size?: 'sm' | 'md';
  loading?: boolean;
}

export function IconButton({
  label,
  icon: Icon,
  tone = 'ghost',
  size = 'sm',
  loading = false,
  className,
  disabled,
  type = 'button',
  ...rest
}: IconButtonProps) {
  const tones = {
    default: 'border border-white/10 bg-white/[0.05] text-zinc-200 hover:bg-white/[0.1]',
    ghost: 'text-zinc-400 hover:bg-white/[0.07] hover:text-zinc-100',
    danger: 'text-rose-300/80 hover:bg-rose-500/15 hover:text-rose-200',
    success: 'text-emerald-300/90 hover:bg-emerald-500/15 hover:text-emerald-200',
  };
  return (
    <button
      type={type}
      title={label}
      aria-label={label}
      disabled={disabled || loading}
      className={classNames(
        'inline-flex shrink-0 items-center justify-center rounded-lg transition-colors disabled:pointer-events-none disabled:opacity-40',
        size === 'sm' ? 'size-8' : 'size-9',
        tones[tone],
        className,
      )}
      {...rest}
    >
      {loading ? (
        <LoaderCircle className="size-4 animate-spin" />
      ) : (
        <Icon className="size-4" />
      )}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Badges / status                                                     */
/* ------------------------------------------------------------------ */

export type BadgeTone = 'zinc' | 'emerald' | 'cyan' | 'amber' | 'rose' | 'violet' | 'brand' | 'sky';

const badgeTones: Record<BadgeTone, string> = {
  zinc: 'border-white/[0.08] bg-white/[0.04] text-neutral-300',
  emerald: 'border-transparent bg-emerald-500/14 text-emerald-400',
  cyan: 'border-transparent bg-blue-500/14 text-blue-400',
  amber: 'border-transparent bg-amber-500/14 text-amber-400',
  rose: 'border-transparent bg-red-500/14 text-red-400',
  violet: 'border-transparent bg-violet-500/14 text-violet-300',
  brand: 'border-transparent bg-blue-500/16 text-blue-300',
  sky: 'border-transparent bg-sky-500/14 text-sky-400',
};

const dotTones: Record<BadgeTone, string> = {
  zinc: 'bg-zinc-400',
  emerald: 'bg-emerald-400',
  cyan: 'bg-cyan-400',
  amber: 'bg-amber-400',
  rose: 'bg-rose-400',
  violet: 'bg-violet-400',
  brand: 'bg-red-400',
  sky: 'bg-sky-400',
};

export function Badge({
  tone = 'zinc',
  dot = false,
  pulse = false,
  className,
  children,
}: {
  tone?: BadgeTone;
  dot?: boolean;
  pulse?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={classNames(
        'inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[11px] font-medium leading-4',
        badgeTones[tone],
        className,
      )}
    >
      {dot && (
        <span className="relative flex size-1.5">
          {pulse && (
            <span
              className={classNames('absolute inline-flex size-full animate-ping rounded-full opacity-60', dotTones[tone])}
            />
          )}
          <span className={classNames('relative inline-flex size-1.5 rounded-full', dotTones[tone])} />
        </span>
      )}
      {children}
    </span>
  );
}

export function StatusDot({
  status,
  pulse = true,
  className,
}: {
  status: 'up' | 'down' | 'unknown' | 'warning' | 'info';
  pulse?: boolean;
  className?: string;
}) {
  const color = {
    up: 'bg-emerald-400',
    down: 'bg-rose-400',
    unknown: 'bg-zinc-500',
    warning: 'bg-amber-400',
    info: 'bg-cyan-400',
  }[status];
  return (
    <span className={classNames('relative flex size-2 shrink-0', className)}>
      {pulse && status !== 'unknown' && (
        <span className={classNames('absolute inline-flex size-full animate-ping rounded-full opacity-50', color)} />
      )}
      <span className={classNames('relative inline-flex size-2 rounded-full', color)} />
    </span>
  );
}

export function EngineBadge({ engine, className }: { engine: string; className?: string }) {
  const isPodman = engine === 'podman';
  return (
    <Badge tone={isPodman ? 'violet' : 'sky'} className={className}>
      <span className="font-mono text-[10px] uppercase tracking-wide">{isPodman ? 'podman' : 'docker'}</span>
    </Badge>
  );
}

export function RoleBadge({ role }: { role: string }) {
  const tone: BadgeTone = role === 'admin' ? 'brand' : role === 'operator' ? 'cyan' : 'zinc';
  return (
    <Badge tone={tone} className="capitalize">
      {role}
    </Badge>
  );
}

/* ------------------------------------------------------------------ */
/* Surfaces                                                            */
/* ------------------------------------------------------------------ */

export function Card({
  className,
  children,
  ...rest
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={classNames('card', className)} {...rest}>
      {children}
    </div>
  );
}

export function SectionTitle({
  title,
  description,
  icon: Icon,
  actions,
  className,
}: {
  title: string;
  description?: string;
  icon?: LucideIcon;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={classNames('flex flex-wrap items-start justify-between gap-3', className)}>
      <div className="flex min-w-0 items-start gap-3">
        {Icon && (
          <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-zinc-300">
            <Icon className="size-4" />
          </div>
        )}
        <div className="min-w-0">
          <h2 className="text-base font-semibold tracking-tight text-zinc-100">{title}</h2>
          {description && <p className="mt-0.5 text-sm text-zinc-500">{description}</p>}
        </div>
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function PageHeader({
  title,
  description,
  icon: Icon,
  actions,
}: {
  title: string;
  description?: string;
  icon?: LucideIcon;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] pb-4">
      <div className="flex min-w-0 items-center gap-3">
        {Icon && (
          <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.03] text-neutral-300">
            <Icon className="size-4" />
          </div>
        )}
        <div className="min-w-0">
          <h1 className="text-lg font-semibold tracking-tight text-[#f1f3f7]">{title}</h1>
          {description && <p className="mt-0.5 max-w-2xl text-xs text-neutral-400">{description}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <LoaderCircle className={classNames('size-4 animate-spin text-zinc-500', className)} />;
}

export function EmptyState({
  icon: Icon = Inbox,
  title,
  description,
  action,
  className,
}: {
  icon?: LucideIcon;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={classNames(
        'flex flex-col items-center justify-center rounded-xl border border-dashed border-white/10 bg-white/[0.015] px-6 py-12 text-center',
        className,
      )}
    >
      <div className="mb-3 flex size-11 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-zinc-500">
        <Icon className="size-5" />
      </div>
      <p className="text-sm font-medium text-zinc-200">{title}</p>
      {description && <p className="mt-1 max-w-md text-xs leading-relaxed text-zinc-500">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Notice({
  tone = 'amber',
  icon: Icon = TriangleAlert,
  children,
  className,
  action,
}: {
  tone?: 'amber' | 'rose' | 'emerald' | 'cyan' | 'zinc';
  icon?: LucideIcon;
  children: ReactNode;
  className?: string;
  action?: ReactNode;
}) {
  const tones = {
    amber: 'border-amber-500/25 bg-amber-500/[0.08] text-amber-200/90',
    rose: 'border-rose-500/25 bg-rose-500/[0.08] text-rose-200/90',
    emerald: 'border-emerald-500/25 bg-emerald-500/[0.08] text-emerald-200/90',
    cyan: 'border-cyan-500/25 bg-cyan-500/[0.08] text-cyan-200/90',
    zinc: 'border-white/10 bg-white/[0.04] text-zinc-300',
  };
  const iconTones = {
    amber: 'text-amber-300',
    rose: 'text-rose-300',
    emerald: 'text-emerald-300',
    cyan: 'text-cyan-300',
    zinc: 'text-zinc-400',
  };
  return (
    <div className={classNames('flex flex-wrap items-start gap-3 rounded-xl border px-3.5 py-3 text-sm', tones[tone], className)}>
      <Icon className={classNames('mt-0.5 size-4 shrink-0', iconTones[tone])} />
      <div className="min-w-0 flex-1 leading-relaxed">{children}</div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={classNames('skeleton', className)} />;
}

/* ------------------------------------------------------------------ */
/* Form helpers                                                        */
/* ------------------------------------------------------------------ */

export function Field({
  label,
  hint,
  htmlFor,
  children,
  className,
}: {
  label: string;
  hint?: string;
  htmlFor?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      <label className="label" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
      {hint && <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-500">{hint}</p>}
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  disabled = false,
  label,
  size = 'md',
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label?: string;
  size?: 'sm' | 'md';
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={classNames(
        'relative inline-flex shrink-0 items-center rounded-full border transition-colors duration-200 disabled:opacity-40',
        size === 'sm' ? 'h-4.5 w-8' : 'h-5 w-9',
        checked
          ? 'border-[var(--color-primary)] bg-[var(--color-primary)]'
          : 'border-white/[0.12] bg-white/[0.07]',
      )}
    >
      <span
        className={classNames(
          'inline-block rounded-full bg-white shadow transition-transform duration-200',
          size === 'sm' ? 'size-3' : 'size-3.5',
          checked ? (size === 'sm' ? 'translate-x-[15px]' : 'translate-x-[17px]') : 'translate-x-[2.5px]',
        )}
      />
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Tabs                                                                */
/* ------------------------------------------------------------------ */

export interface TabItem<T extends string = string> {
  id: T;
  label: string;
  icon?: LucideIcon;
  count?: number;
}

export function Tabs<T extends string>({
  tabs,
  active,
  onChange,
  className,
}: {
  tabs: TabItem<T>[];
  active: T;
  onChange: (id: T) => void;
  className?: string;
}) {
  return (
    <div
      className={classNames(
        'inline-flex max-w-full gap-0.5 overflow-x-auto rounded-lg border border-white/[0.08] bg-white/[0.025] p-0.5',
        className,
      )}
    >
      {tabs.map((tab) => {
        const Icon = tab.icon;
        const isActive = tab.id === active;
        return (
          <button
            key={tab.id}
            type="button"
            onClick={() => onChange(tab.id)}
            className={classNames(
              'inline-flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
              isActive
                ? 'bg-[#191a1d] text-[#f1f3f7] ring-1 ring-white/[0.09]'
                : 'text-neutral-400 hover:bg-white/[0.04] hover:text-neutral-200',
            )}
          >
            {Icon && <Icon className={classNames('size-3.5', isActive ? 'text-[#f1f3f7]' : 'text-neutral-500')} />}
            {tab.label}
            {tab.count !== undefined && (
              <span
                className={classNames(
                  'rounded px-1.5 py-px text-[10px] leading-4 tnum',
                  isActive ? 'bg-white/[0.09] text-neutral-200' : 'bg-white/[0.05] text-neutral-500',
                )}
              >
                {tab.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Modal & Drawer                                                      */
/* ------------------------------------------------------------------ */

const modalSizes = {
  sm: 'max-w-md',
  md: 'max-w-lg',
  lg: 'max-w-2xl',
  xl: 'max-w-4xl',
  '2xl': 'max-w-6xl',
};

export function Modal({
  open,
  onClose,
  title,
  description,
  icon: Icon,
  size = 'md',
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  icon?: LucideIcon;
  size?: keyof typeof modalSizes;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center overflow-y-auto p-0 sm:items-center sm:p-5">
      <div
        className="fixed inset-0 animate-fade-in bg-black/70 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={classNames(
          'relative z-10 flex max-h-[92vh] w-full animate-slide-up flex-col overflow-hidden rounded-t-xl border border-white/[0.11] bg-[#0c0c0d] shadow-2xl shadow-black/80 sm:rounded-xl',
          modalSizes[size],
        )}
      >
        <div className="flex items-start justify-between gap-4 border-b border-white/[0.07] px-5 py-4">
          <div className="flex min-w-0 items-start gap-3">
            {Icon && (
              <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.04] text-neutral-300">
                <Icon className="size-4" />
              </div>
            )}
            <div className="min-w-0">
              <h2 id={titleId} className="text-sm font-semibold text-white">
                {title}
              </h2>
              {description && <p className="mt-0.5 text-xs leading-relaxed text-zinc-500">{description}</p>}
            </div>
          </div>
          <IconButton label="Close" icon={X} onClick={onClose} />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-white/[0.07] bg-black/20 px-5 py-3.5">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

export function Drawer({
  open,
  onClose,
  title,
  subtitle,
  icon: Icon,
  headerExtra,
  children,
  width = 'max-w-2xl',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  icon?: LucideIcon;
  headerExtra?: ReactNode;
  children: ReactNode;
  width?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 animate-fade-in bg-black/60 backdrop-blur-[2px]" onClick={onClose} aria-hidden />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={classNames(
          'relative z-10 flex h-full w-full animate-slide-in-right flex-col border-l border-white/[0.1] bg-[#0a0a0b] shadow-2xl shadow-black/80',
          width,
        )}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/[0.07] px-5 py-4">
          <div className="flex min-w-0 items-center gap-3">
            {Icon && (
              <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.04] text-neutral-300">
                <Icon className="size-4" />
              </div>
            )}
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold text-white">{title}</h2>
              {subtitle && <p className="truncate text-xs text-zinc-500">{subtitle}</p>}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {headerExtra}
            <IconButton label="Close" icon={X} onClick={onClose} />
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      </aside>
    </div>,
    document.body,
  );
}

/* ------------------------------------------------------------------ */
/* Misc                                                                */
/* ------------------------------------------------------------------ */

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall back
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function CopyButton({
  text,
  label,
  size = 'sm',
  variant = 'ghost',
  className,
}: {
  text: string;
  label?: string;
  size?: ButtonSize;
  variant?: ButtonVariant;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    const ok = await copyText(text);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    }
  };

  return (
    <Button
      variant={variant}
      size={size}
      icon={copied ? Check : Copy}
      onClick={handleCopy}
      className={classNames(copied ? 'text-emerald-300' : '', className)}
      title={label ? `Copy ${label}` : 'Copy'}
    >
      {label ? (copied ? 'Copied' : label) : null}
    </Button>
  );
}

export function NativeSelect({
  value,
  onChange,
  options,
  className,
  ...rest
}: {
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  className?: string;
} & Omit<SelectHTMLAttributes<HTMLSelectElement>, 'onChange' | 'value'>) {
  return (
    <select
      className={classNames('input', className)}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      {...rest}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export { ChevronDown };
