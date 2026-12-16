import clsx from 'clsx'
import { protocolLabel } from '../lib/format'
import { LayersIcon, MonitorIcon, TerminalIcon } from './Icons'

const PROTOCOL_BADGE_CLASSES: Record<string, string> = {
  ssh: 'proto-badge-ssh',
  telnet: 'proto-badge-telnet',
  vnc: 'proto-badge-vnc',
  rdp: 'proto-badge-rdp',
  kubernetes: 'proto-badge-kubernetes',
  balancing: 'proto-badge-balancing',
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
        'inline-flex items-center gap-1 rounded px-2 py-0.5 font-mono text-[0.6875rem] font-medium tracking-wide',
        PROTOCOL_BADGE_CLASSES[key] ?? 'proto-badge-default',
        className,
      )}
    >
      {label}
    </span>
  )
}
