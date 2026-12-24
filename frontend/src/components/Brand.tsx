import clsx from 'clsx'
import { useBranding } from '../lib/branding'

export function BrandMark({
  className = 'w-8 h-8',
  logoOverride,
}: {
  className?: string
  logoOverride?: string
}) {
  const branding = useBranding()
  const logoSrc = logoOverride !== undefined ? logoOverride : branding.logoUrl

  if (logoSrc) {
    return (
      <span
        className={clsx(
          'inline-flex shrink-0 items-center justify-center overflow-hidden rounded-lg bg-ink-850 ring-1 ring-white/10 p-1',
          className,
        )}
      >
        <img
          src={logoSrc}
          alt=""
          className="h-full w-full object-contain"
        />
      </span>
    )
  }

  return (
    <svg
      viewBox="0 0 64 64"
      className={clsx('shrink-0', className)}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="enterprise-mark-accent" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--color-avocado-300, #93c5fd)" />
          <stop offset="1" stopColor="var(--color-avocado-500, #3b82f6)" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="14" fill="var(--color-ink-950, #0d0f13)" />
      <rect
        x="1.5"
        y="1.5"
        width="61"
        height="61"
        rx="12.5"
        fill="none"
        stroke="var(--border-strong, rgba(255,255,255,0.14))"
        strokeWidth="2"
      />
      {/* Geometric Enterprise Gateway Shield / Terminal Mark */}
      <path
        d="M32 13L49 21V34.5C49 44.2 41.8 50.6 32 53.5C22.2 50.6 15 44.2 15 34.5V21L32 13Z"
        fill="none"
        stroke="url(#enterprise-mark-accent)"
        strokeWidth="3.2"
        strokeLinejoin="round"
      />
      <path
        d="M25 29.5L30.5 34L25 38.5"
        fill="none"
        stroke="var(--color-ink-50, #f8fafc)"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <line
        x1="33.5"
        y1="38.5"
        x2="40"
        y2="38.5"
        stroke="url(#enterprise-mark-accent)"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
  )
}
