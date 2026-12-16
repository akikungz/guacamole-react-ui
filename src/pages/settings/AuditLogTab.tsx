import { useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { fetchAuditEvents, type AuditEvent } from '../../api/customApi'
import {
  AlertTriangleIcon,
  DownloadIcon,
  FileTextIcon,
  RefreshIcon,
  SearchIcon,
} from '../../components/Icons'
import { formatDateTime } from '../../lib/format'

const EVENT_TYPE_OPTIONS = [
  { id: '', label: 'All events' },
  { id: 'SESSION_ACCESS', label: 'Session access' },
  { id: 'SESSION_TERMINATED', label: 'Forced disconnect' },
  { id: 'POLICY_UPDATED', label: 'Policy updated' },
  { id: 'BRANDING_UPDATED', label: 'Branding updated' },
]

function eventBadgeClass(type: string): string {
  if (type === 'SESSION_TERMINATED') {
    return 'bg-danger-900/80 text-danger-400 ring-1 ring-inset ring-danger-500/30'
  }
  if (type === 'SESSION_ACCESS') {
    return 'bg-avocado-500/15 text-avocado-300 ring-1 ring-inset ring-avocado-500/30'
  }
  if (type.startsWith('POLICY_') || type.startsWith('BRANDING_')) {
    return 'bg-warn-900/70 text-warn-400 ring-1 ring-inset ring-warn-400/25'
  }
  return 'bg-ink-800 text-ink-300 border hairline'
}

function escapeCsv(value: unknown): string {
  const s = value == null ? '' : String(value)
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`
  return s
}

function downloadAuditCsv(events: AuditEvent[]) {
  const headers = ['Timestamp', 'Event Type', 'Actor', 'Target Type', 'Target Name', 'Ticket ID', 'Reason']
  const rows = events.map((ev) => [
    escapeCsv(new Date(ev.createdAt).toISOString()),
    escapeCsv(ev.eventType),
    escapeCsv(ev.actor),
    escapeCsv(ev.targetType),
    escapeCsv(ev.targetName),
    escapeCsv(typeof ev.detail?.ticketId === 'string' ? ev.detail.ticketId : ''),
    escapeCsv(ev.reason),
  ].join(','))
  const csv = [headers.join(','), ...rows].join('\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `bastion-audit-log-${new Date().toISOString().slice(0, 10)}.csv`
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

export function AuditLogTab() {
  const [searchInput, setSearchInput] = useState('')
  const [appliedSearch, setAppliedSearch] = useState('')
  const [eventType, setEventType] = useState('')

  const query = useQuery({
    queryKey: ['governance-audit', appliedSearch, eventType],
    queryFn: () =>
      fetchAuditEvents({
        search: appliedSearch || undefined,
        eventType: eventType || undefined,
        limit: 250,
      }),
  })

  const events = query.data ?? []

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    setAppliedSearch(searchInput.trim())
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center flex-1">
          <form onSubmit={handleSubmit} className="flex items-center gap-2 flex-1 max-w-md">
            <div className="relative flex-1">
              <SearchIcon className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-400" />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search actor, target, ticket, reason…"
                className="field pl-9 py-1.5 text-xs"
              />
            </div>
            <button
              type="submit"
              className="rounded-lg bg-ink-800 px-3 py-1.5 text-xs font-medium text-ink-100 border hairline hover:bg-ink-700"
            >
              Search
            </button>
          </form>

          <select
            aria-label="Filter by event type"
            value={eventType}
            onChange={(e) => setEventType(e.target.value)}
            className="field py-1.5 text-xs w-auto"
          >
            {EVENT_TYPE_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={events.length === 0}
            onClick={() => downloadAuditCsv(events)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-ink-850 px-3 py-1.5 text-xs font-medium text-ink-200 border hairline hover:bg-ink-800 hover:text-ink-50 disabled:opacity-40"
          >
            <DownloadIcon className="w-3.5 h-3.5 text-ink-400" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => void query.refetch()}
            disabled={query.isFetching}
            className="inline-flex items-center gap-1.5 rounded-lg bg-ink-850 px-3 py-1.5 text-xs font-medium text-ink-200 border hairline hover:bg-ink-800 hover:text-ink-50 disabled:opacity-40"
          >
            <RefreshIcon className={clsx('w-3.5 h-3.5 text-ink-400', query.isFetching && 'animate-spin')} />
            Refresh
          </button>
        </div>
      </div>

      {query.isError ? (
        <div className="surface p-5 flex items-start gap-3 border-danger-500/30">
          <AlertTriangleIcon className="w-4 h-4 text-danger-400 shrink-0 mt-0.5" />
          <div className="text-xs text-ink-300">
            Unable to load governance audit events. Make sure the companion Rust API (`custom-api`) is running.
          </div>
        </div>
      ) : query.isLoading ? (
        <div className="surface p-5 space-y-3">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-9 rounded-md bg-ink-800 animate-[pulse-soft_1.5s_ease-in-out_infinite]" />
          ))}
        </div>
      ) : events.length === 0 ? (
        <div className="surface px-6 py-12 text-center">
          <FileTextIcon className="mx-auto mb-3 w-7 h-7 text-ink-500" />
          <p className="text-sm font-medium text-ink-200">No audit events recorded yet</p>
          <p className="mt-1 text-xs text-ink-400">
            Session access justifications, policy changes, and forced disconnects will appear here automatically.
          </p>
        </div>
      ) : (
        <div className="surface overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b hairline bg-ink-900/45 text-[0.6875rem] uppercase tracking-wider text-ink-500">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Timestamp</th>
                  <th className="px-4 py-2.5 font-semibold">Event</th>
                  <th className="px-4 py-2.5 font-semibold">Actor</th>
                  <th className="px-4 py-2.5 font-semibold">Target</th>
                  <th className="px-4 py-2.5 font-semibold">Justification / Details</th>
                </tr>
              </thead>
              <tbody className="divide-y hairline">
                {events.map((ev) => {
                  const ticket = typeof ev.detail?.ticketId === 'string' ? ev.detail.ticketId : null
                  return (
                    <tr key={ev.id} className="hover:bg-ink-800/45 transition-colors">
                      <td className="px-4 py-2.5 text-ink-400 tabular-nums whitespace-nowrap">
                        {formatDateTime(ev.createdAt)}
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <span
                          className={clsx(
                            'inline-flex items-center rounded px-2 py-0.5 font-mono text-[0.65rem] font-semibold',
                            eventBadgeClass(ev.eventType),
                          )}
                        >
                          {ev.eventType}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-ink-100 whitespace-nowrap">
                        {ev.actor}
                      </td>
                      <td className="px-4 py-2.5 text-ink-200 font-medium">
                        {ev.targetName || '—'}
                      </td>
                      <td className="px-4 py-2.5 text-ink-300 max-w-md">
                        {ticket && (
                          <span className="mr-1.5 inline-flex rounded bg-ink-900 px-1.5 py-0.5 font-mono text-[0.65rem] text-avocado-300 border hairline">
                            {ticket}
                          </span>
                        )}
                        <span>{ev.reason || '—'}</span>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}
