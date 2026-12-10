import clsx from 'clsx'
import { protocolLabel } from '../lib/format'
import { LayersIcon, MonitorIcon, TerminalIcon } from './Icons'

const PROTOCOL_STYLES: Record<string, string> = {
  ssh: 'bg-avocado-900/90 text-avocado-300 ring-avocado-700/60',
  telnet: 'bg-warn-900/80 text-warn-400 ring-warn-400/20',
  vnc: 'bg-sky-950/80 text-sky-300 ring-sky-400/20',
  rdp: 'bg-emerald-950/80 text-emerald-300 ring-emerald-400/20',
  kubernetes: 'bg-cyan-950/80 text-cyan-300 ring-cyan-400/20',
  balancing: 'bg-amber-950/70 text-amber-300 ring-amber-400/20',
}

export function ProtocolIcon({ protocol, className = 'w-4 h-4' }: { protocol?: string; className?: string }) {
  if (protocol === 'balancing') return <LayersIcon className={className} />
  if (protocol === 'ssh' || protocol === 'telnet' || protocol === 'kubernetes') {
    return <TerminalIcon className={className} />
  }
  return <MonitorIcon className={className} />
}

export function ProtocolBadge({ protocol, className }: { protocol?: string | null; className?: string }) {
  const key = (protocol ?? '').toLowerCase()
  const label = key === 'balancing' ? 'Pool' : protocolLabel(protocol)
  return (
    <span
      className={clsx(
        'inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-mono text-[0.6875rem] font-medium tracking-wide ring-1 ring-inset',
        PROTOCOL_STYLES[key] ?? 'bg-ink-700/80 text-ink-200 ring-white/10',
        className,
      )}
    >
      {label}
    </span>
  )
}
