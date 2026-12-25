import { useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import {
  downloadServerAuditCsv,
  fetchAuditEvents,
  verifyAuditChain,
} from '../../api/customApi'
import { LogSinksSection } from '../../components/LogSinksSection'
import {
  AlertTriangleIcon,
  CheckIcon,
  DownloadIcon,
  FileTextIcon,
  RefreshIcon,
  SearchIcon,
  ShieldIcon,
} from '../../components/Icons'
import { formatDateTime } from '../../lib/format'

const PAGE_SIZE = 50

const EVENT_TYPE_OPTIONS = [
  { id: '', label: 'All events' },
  { id: 'AUTH_LOGIN_SUCCESS', label: 'Login succeeded' },
  { id: 'AUTH_LOGIN_FAILED', label: 'Login failed' },
  { id: 'AUTH_LOGOUT', label: 'Logout' },
  { id: 'AUTH_SHARE_KEY_LOGIN', label: 'Share-key login' },
  { id: 'SESSION_ACCESS', label: 'Session justification' },
  { id: 'SESSION_ACCESS_DENIED', label: 'Access denied' },
  { id: 'SESSION_STARTED', label: 'Session started' },
  { id: 'SESSION_JOINED', label: 'Session joined' },
  { id: 'SESSION_ENDED', label: 'Session ended' },
  { id: 'SESSION_IDLE_TIMEOUT', label: 'Idle timeout' },
  { id: 'SESSION_TERMINATED', label: 'Forced disconnect' },
  { id: 'SESSION_SHARE_LINK_CREATED', label: 'Share link created' },
  { id: 'FILE_UPLOADED', label: 'File uploaded' },
  { id: 'FILE_DOWNLOADED', label: 'File downloaded' },
  { id: 'RECORDING_VIEWED', label: 'Recording viewed' },
  { id: 'CONNECTION_CREATED', label: 'Connection created' },
  { id: 'CONNECTION_UPDATED', label: 'Connection updated' },
  { id: 'CONNECTION_DELETED', label: 'Connection deleted' },
  { id: 'CONNECTION_BATCH_PATCHED', label: 'Connection batch patched' },
  { id: 'CREDENTIAL_CREATED', label: 'Shared account created' },
  { id: 'CREDENTIAL_UPDATED', label: 'Shared account updated' },
  { id: 'CREDENTIAL_DELETED', label: 'Shared account deleted' },
  { id: 'TEMPLATE_CREATED', label: 'Template created' },
  { id: 'TEMPLATE_UPDATED', label: 'Template updated' },
  { id: 'TEMPLATE_DELETED', label: 'Template deleted' },
  { id: 'USER_CREATED', label: 'User created' },
  { id: 'USER_UPDATED', label: 'User updated' },
  { id: 'USER_DELETED', label: 'User deleted' },
  { id: 'USER_PASSWORD_CHANGED', label: 'Password changed' },
  { id: 'PERMISSIONS_UPDATED', label: 'Permissions updated' },
  { id: 'ROLE_CREATED', label: 'Role created' },
  { id: 'ROLE_UPDATED', label: 'Role updated' },
  { id: 'ROLE_DELETED', label: 'Role deleted' },
  { id: 'ROLE_ASSIGNMENTS_UPDATED', label: 'Role assignments updated' },
  { id: 'GROUP_MEMBERSHIP_UPDATED', label: 'Group membership updated' },
  { id: 'POLICY_UPDATED', label: 'Policy updated' },
  { id: 'POLICY_RESET', label: 'Policy reset' },
  { id: 'BRANDING_UPDATED', label: 'Branding updated' },
]

function eventBadgeClass(type: string): string {
  if (
    type === 'SESSION_TERMINATED' ||
    type === 'SESSION_ACCESS_DENIED' ||
    type === 'AUTH_LOGIN_FAILED' ||
    type === 'SESSION_IDLE_TIMEOUT'
  ) {
    return 'bg-danger-900/80 text-danger-400 ring-1 ring-inset ring-danger-500/30'
  }
  if (
    type === 'SESSION_ACCESS' ||
    type === 'SESSION_STARTED' ||
    type === 'AUTH_LOGIN_SUCCESS' ||
    type === 'AUTH_SHARE_KEY_LOGIN'
  ) {
    return 'bg-avocado-500/15 text-avocado-300 ring-1 ring-inset ring-avocado-500/30'
  }
  if (
    type.startsWith('POLICY_') ||
    type.startsWith('BRANDING_') ||
    type.startsWith('ROLE_') ||
    type === 'PERMISSIONS_UPDATED' ||
    type === 'USER_DELETED'
  ) {
    return 'bg-warn-900/70 text-warn-400 ring-1 ring-inset ring-warn-400/25'
  }
  return 'bg-ink-800 text-ink-300 border hairline'
}

function parseDateBoundary(dateStr: string, endOfDay: boolean): number | undefined {
  if (!dateStr) return undefined
  const suffix = endOfDay ? 'T23:59:59.999' : 'T00:00:00.000'
  const ms = new Date(`${dateStr}${suffix}`).getTime()
  return Number.isFinite(ms) ? ms : undefined
}

export function AuditLogTab({
  isAdmin = false,
  canReadAudit = true,
  canExportAudit = true,
  canManageSiem,
}: {
  isAdmin?: boolean
  canReadAudit?: boolean
  canExportAudit?: boolean
  canManageSiem?: boolean
}) {
  const showSiemTab = canManageSiem ?? isAdmin
  const [subTab, setSubTab] = useState<'events' | 'sinks'>(canReadAudit ? 'events' : 'sinks')
  const [searchInput, setSearchInput] = useState('')
  const [appliedSearch, setAppliedSearch] = useState('')
  const [eventType, setEventType] = useState('')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [page, setPage] = useState(0)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)

  const fromMs = parseDateBoundary(fromDate, false)
  const toMs = parseDateBoundary(toDate, true)

  const query = useQuery({
    queryKey: ['governance-audit', appliedSearch, eventType, fromMs, toMs, page],
    queryFn: () =>
      fetchAuditEvents({
        search: appliedSearch || undefined,
        eventType: eventType || undefined,
        from: fromMs,
        to: toMs,
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
      }),
    enabled: canReadAudit,
  })

  const verifyQuery = useQuery({
    queryKey: ['governance-audit-verify'],
    queryFn: verifyAuditChain,
    enabled: canReadAudit,
  })

  const events = query.data?.items ?? []
  const total = query.data?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const hasFilters = Boolean(appliedSearch || eventType || fromDate || toDate)

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    setPage(0)
    setAppliedSearch(searchInput.trim())
  }

  const handleExport = async () => {
    setExporting(true)
    setExportError(null)
    try {
      await downloadServerAuditCsv({
        search: appliedSearch || undefined,
        eventType: eventType || undefined,
        from: fromMs,
        to: toMs,
      })
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Unable to export audit CSV.')
    } finally {
      setExporting(false)
    }
  }

  const clearFilters = () => {
    setSearchInput('')
    setAppliedSearch('')
    setEventType('')
    setFromDate('')
    setToDate('')
    setPage(0)
  }

  return (
    <div className="space-y-4">
      {showSiemTab && canReadAudit && (
        <div
          role="tablist"
          aria-label="Audit and SIEM sections"
          className="inline-flex rounded-lg bg-ink-950/70 p-1 border hairline text-xs"
        >
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'events'}
            onClick={() => setSubTab('events')}
            className={clsx(
              'rounded-md px-3 py-1.5 font-medium transition-colors',
              subTab === 'events'
                ? 'bg-ink-800 text-ink-50 ring-1 ring-white/10'
                : 'text-ink-400 hover:text-ink-200',
            )}
          >
            Audit Events &amp; Chain
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'sinks'}
            onClick={() => setSubTab('sinks')}
            className={clsx(
              'rounded-md px-3 py-1.5 font-medium transition-colors',
              subTab === 'sinks'
                ? 'bg-ink-800 text-ink-50 ring-1 ring-white/10'
                : 'text-ink-400 hover:text-ink-200',
            )}
          >
            Log Forwarding &amp; SIEM
          </button>
        </div>
      )}

      {(showSiemTab && subTab === 'sinks') || !canReadAudit ? (
        <LogSinksSection />
      ) : (
        <>
      {/* Chain integrity status banner */}
      <div className="surface px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 text-xs">
          {verifyQuery.isLoading ? (
            <>
              <ShieldIcon className="w-4 h-4 text-ink-400 animate-pulse" />
              <span className="text-ink-300">Verifying SHA-256 tamper-evident audit chain…</span>
            </>
          ) : verifyQuery.data?.valid ? (
            <>
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-avocado-500/15 text-avocado-400 ring-1 ring-avocado-500/30">
                <CheckIcon className="w-3.5 h-3.5" />
              </span>
              <div>
                <span className="font-semibold text-ink-100">Audit Chain Verified (Append-Only)</span>
                <span className="ml-2 font-mono text-[0.6875rem] text-ink-400">
                  {verifyQuery.data.checkedCount} events · head{' '}
                  {verifyQuery.data.headHash ? verifyQuery.data.headHash.slice(0, 12) : 'GENESIS'}
                </span>
              </div>
            </>
          ) : (
            <>
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-danger-900/80 text-danger-400 ring-1 ring-danger-500/35">
                <AlertTriangleIcon className="w-3.5 h-3.5" />
              </span>
              <span className="font-semibold text-danger-400">
                {verifyQuery.isError
                  ? 'Unable to verify audit chain integrity'
                  : `Audit chain mismatch detected at sequence #${verifyQuery.data?.brokenAtSeq ?? '?'}`}
              </span>
            </>
          )}
        </div>

        <button
          type="button"
          onClick={() => void verifyQuery.refetch()}
          disabled={verifyQuery.isFetching}
          className="inline-flex items-center gap-1.5 rounded-lg bg-ink-850 px-3 py-1.5 text-xs font-medium text-ink-200 border hairline hover:bg-ink-800 hover:text-ink-50 disabled:opacity-40"
        >
          <ShieldIcon className="w-3.5 h-3.5 text-avocado-400" />
          {verifyQuery.isFetching ? 'Verifying…' : 'Verify Chain'}
        </button>
      </div>

      {/* Filters & actions */}
      <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
        <div className="flex flex-wrap items-center gap-2 flex-1">
          <form onSubmit={handleSubmit} className="flex items-center gap-2 flex-1 min-w-60 max-w-sm">
            <div className="relative flex-1">
              <SearchIcon className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-400" />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search actor, IP, target, ticket, reason…"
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
            onChange={(e) => {
              setEventType(e.target.value)
              setPage(0)
            }}
            className="field py-1.5 text-xs w-auto"
          >
            {EVENT_TYPE_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-1.5">
            <label htmlFor="audit-from-date" className="text-[0.6875rem] text-ink-400">
              From
            </label>
            <input
              id="audit-from-date"
              type="date"
              value={fromDate}
              onChange={(e) => {
                setFromDate(e.target.value)
                setPage(0)
              }}
              className="field py-1 text-xs w-auto"
            />
          </div>

          <div className="flex items-center gap-1.5">
            <label htmlFor="audit-to-date" className="text-[0.6875rem] text-ink-400">
              To
            </label>
            <input
              id="audit-to-date"
              type="date"
              value={toDate}
              onChange={(e) => {
                setToDate(e.target.value)
                setPage(0)
              }}
              className="field py-1 text-xs w-auto"
            />
          </div>

          {hasFilters && (
            <button
              type="button"
              onClick={clearFilters}
              className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-ink-400 hover:bg-ink-800 hover:text-ink-100"
            >
              Clear
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {canExportAudit && (
            <button
              type="button"
              disabled={total === 0 || exporting}
              onClick={() => void handleExport()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-ink-850 px-3 py-1.5 text-xs font-medium text-ink-200 border hairline hover:bg-ink-800 hover:text-ink-50 disabled:opacity-40"
            >
              <DownloadIcon className="w-3.5 h-3.5 text-ink-400" />
              {exporting ? 'Exporting…' : 'Export CSV'}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              void query.refetch()
              void verifyQuery.refetch()
            }}
            disabled={query.isFetching}
            className="inline-flex items-center gap-1.5 rounded-lg bg-ink-850 px-3 py-1.5 text-xs font-medium text-ink-200 border hairline hover:bg-ink-800 hover:text-ink-50 disabled:opacity-40"
          >
            <RefreshIcon className={clsx('w-3.5 h-3.5 text-ink-400', query.isFetching && 'animate-spin')} />
            Refresh
          </button>
        </div>
      </div>

      {exportError && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-lg bg-danger-900/70 px-4 py-2.5 text-xs text-danger-400 ring-1 ring-danger-500/30"
        >
          <AlertTriangleIcon className="w-4 h-4 shrink-0" />
          <span>{exportError}</span>
        </div>
      )}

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
          <p className="text-sm font-medium text-ink-200">No audit events match your query</p>
          <p className="mt-1 text-xs text-ink-400">
            Authentication, tunnel sessions, file transfers, policy changes, and admin actions are recorded automatically.
          </p>
        </div>
      ) : (
        <div className="surface overflow-hidden">
          <div
            tabIndex={0}
            role="region"
            aria-label="Governance audit log"
            className="overflow-x-auto focus:outline-none"
          >
            <table className="w-full text-left text-xs">
              <thead className="border-b hairline bg-ink-900/45 text-[0.6875rem] uppercase tracking-wider text-ink-500">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">#</th>
                  <th className="px-4 py-2.5 font-semibold">Timestamp</th>
                  <th className="px-4 py-2.5 font-semibold">Event</th>
                  <th className="px-4 py-2.5 font-semibold">Actor &amp; IP</th>
                  <th className="px-4 py-2.5 font-semibold">Target</th>
                  <th className="px-4 py-2.5 font-semibold">Justification / Details</th>
                  <th className="px-4 py-2.5 font-semibold text-right">Hash</th>
                </tr>
              </thead>
              <tbody className="divide-y hairline">
                {events.map((ev) => {
                  const ticket = typeof ev.detail?.ticketId === 'string' ? ev.detail.ticketId : null
                  return (
                    <tr key={ev.id} className="hover:bg-ink-800/45 transition-colors">
                      <td className="px-4 py-2.5 font-mono text-[0.6875rem] text-ink-500 tabular-nums whitespace-nowrap">
                        {ev.seq}
                      </td>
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
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <div className="font-mono text-ink-100">{ev.actor}</div>
                        {ev.actorIp && (
                          <div className="font-mono text-[0.65rem] text-ink-500">{ev.actorIp}</div>
                        )}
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
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <span
                          title={`SHA-256: ${ev.eventHash}\nPrev: ${ev.prevHash}`}
                          className="inline-flex rounded bg-ink-950/70 px-1.5 py-0.5 font-mono text-[0.65rem] text-ink-400 border hairline"
                        >
                          {ev.eventHash ? ev.eventHash.slice(0, 10) : '—'}
                        </span>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between border-t hairline bg-ink-900/40 px-4 py-2.5 text-xs text-ink-400">
            <span>
              Showing {page * PAGE_SIZE + 1}–{Math.min(total, (page + 1) * PAGE_SIZE)} of {total}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page === 0 || query.isFetching}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                className="rounded-lg bg-ink-800 px-2.5 py-1 text-ink-200 hover:bg-ink-700 disabled:opacity-40"
              >
                Previous
              </button>
              <span className="px-2 font-mono">
                {page + 1} / {totalPages}
              </span>
              <button
                type="button"
                disabled={page >= totalPages - 1 || query.isFetching}
                onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                className="rounded-lg bg-ink-800 px-2.5 py-1 text-ink-200 hover:bg-ink-700 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        </div>
      )}
        </>
      )}
    </div>
  )
}
