import clsx from 'clsx'

export function BrandMark({ className = 'w-8 h-8' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 64 64"
      className={clsx('shrink-0', className)}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="guac-mark" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#a3d977" />
          <stop offset="1" stopColor="#5fa83a" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="16" fill="#171f1b" />
      <rect
        x="1"
        y="1"
        width="62"
        height="62"
        rx="15"
        fill="none"
        stroke="rgba(255,255,255,0.08)"
        strokeWidth="2"
      />
      <path
        d="M32 10c-8.8 0-14.6 9.8-16.5 19.6C13.2 41 20.4 54.5 32 54.5S50.8 41 48.5 29.6C46.6 19.8 40.8 10 32 10z"
        fill="url(#guac-mark)"
      />
      <circle cx="32" cy="37" r="8.6" fill="#6b4a2b" />
      <circle cx="29.6" cy="34.6" r="2.3" fill="#9a744d" />
    </svg>
  )
}
