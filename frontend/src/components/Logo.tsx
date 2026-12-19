import { classNames } from '../lib/format';

export function Logo({ className }: { className?: string }) {
  return (
    <span
      className={classNames(
        'inline-flex shrink-0 items-center justify-center overflow-hidden rounded-none border border-white/[0.16] bg-[#000000] text-[#ffffff]',
        className ?? 'size-7',
      )}
    >
      <svg viewBox="0 0 32 32" className="size-full" role="img" aria-label="DSD logo">
        <rect width="32" height="32" fill="#000000" />
        <path
          d="M9 9h5.8c4 0 6.7 2.6 6.7 7s-2.7 7-6.7 7H9V9Zm3 2.8v8.4h2.6c2.4 0 3.9-1.5 3.9-4.2s-1.5-4.2-3.9-4.2H12Z"
          fill="#ffffff"
        />
        <rect x="21.5" y="19.5" width="4" height="4" fill="#2563eb" />
      </svg>
    </span>
  );
}
