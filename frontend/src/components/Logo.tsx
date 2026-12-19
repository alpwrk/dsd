import { classNames } from '../lib/format';

export function Logo({ className }: { className?: string }) {
  return (
    <span
      className={classNames(
        'inline-flex shrink-0 items-center justify-center overflow-hidden border border-white/[0.16] bg-[#000000]',
        className ?? 'size-8',
      )}
    >
      <svg viewBox="0 0 32 32" className="size-full" role="img" aria-label="dsd logo">
        <rect width="32" height="32" fill="#000000" />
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
    </span>
  );
}
