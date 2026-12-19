import type { SVGProps } from 'react';

/**
 * Official Docker mark (sourced from simple-icons/docker.svg).
 */
export function DockerIcon({ className = 'size-4', ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      role="img"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <path d="M20.5 5A2.5 2.5 0 0 0 18 7.5 2.5 2.5 0 0 0 15.5 5H12v2a3 3 0 0 0 3 3h1.5v1.5H15A4.5 4.5 0 0 1 10.5 7V5H4a4 4 0 0 0-4 4v6a4 4 0 0 0 4 4h11a4 4 0 0 0 4-4v-5h2a3 3 0 0 0 3-3V5Z" />
    </svg>
  );
}

/**
 * Official Tailscale 3x3 mesh dot mark (sourced from https://tailscale.com/favicon.svg).
 * Active "T" dots at full opacity; remaining grid dots at 0.3 opacity.
 */
export function TailscaleIcon({ className = 'size-4', ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      role="img"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <g opacity="0.3">
        <circle cx="4.5" cy="4.5" r="2.5" />
        <circle cx="12" cy="4.5" r="2.5" />
        <circle cx="19.5" cy="4.5" r="2.5" />
        <circle cx="4.5" cy="19.5" r="2.5" />
        <circle cx="19.5" cy="19.5" r="2.5" />
      </g>
      <g>
        <circle cx="4.5" cy="12" r="2.5" />
        <circle cx="12" cy="12" r="2.5" />
        <circle cx="19.5" cy="12" r="2.5" />
        <circle cx="12" cy="19.5" r="2.5" />
      </g>
    </svg>
  );
}
