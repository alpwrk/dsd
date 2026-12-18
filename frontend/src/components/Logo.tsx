import { classNames } from '../lib/format';

export function Logo({ className }: { className?: string }) {
  return (
    <span
      className={classNames(
        'inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[7px] border border-white/[0.14] bg-[#111113] text-[#f1f3f7]',
        className ?? 'size-7',
      )}
    >
      <svg viewBox="0 0 32 32" className="size-full" role="img" aria-label="DSD logo">
        <rect width="32" height="32" fill="#111113" />
        <path
          d="M9.5 9.5h5.8c3.9 0 6.7 2.5 6.7 6.5s-2.8 6.5-6.7 6.5H9.5V9.5Zm3 2.7v7.6h2.7c2.3 0 3.7-1.4 3.7-3.8s-1.4-3.8-3.7-3.8h-2.7Z"
          fill="#f1f3f7"
        />
        <circle cx="24.2" cy="22.2" r="2.1" fill="#5b72f5" />
      </svg>
    </span>
  );
}
