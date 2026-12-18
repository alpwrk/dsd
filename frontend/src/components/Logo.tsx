import { classNames } from '../lib/format';

export function Logo({ className }: { className?: string }) {
  return (
    <span
      className={classNames(
        'inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[22%] shadow-[0_6px_18px_-6px_rgba(220,38,38,0.7)] ring-1 ring-white/10',
        className ?? 'size-9',
      )}
    >
      <svg viewBox="0 0 64 64" className="size-full" role="img" aria-label="DSD logo">
        <rect width="64" height="64" rx="14" fill="#dc2626" />
        <text
          x="32"
          y="32"
          dy="0.35em"
          textAnchor="middle"
          fontFamily="ui-sans-serif, system-ui, -apple-system, sans-serif"
          fontSize="32"
          fontWeight="600"
          fill="#ffffff"
        >
          D
        </text>
      </svg>
    </span>
  );
}
