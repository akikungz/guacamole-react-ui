import { useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { auditorRecordingLogUrl, fetchAuditorHistory } from '../../api/customApi'
import { getGlobalHistory, recordingLogUrl } from '../../api/endpoints'
import type { ConnectionHistoryEntry } from '../../api/types'
import { currentToken } from '../../api/http'
import { AlertTriangleIcon, DownloadIcon, FilmIcon, HistoryIcon, RefreshIcon, SearchIcon } from '../../components/Icons'
import { formatDateTime, formatDuration } from '../../lib/format'
import { escapeCsvCell } from '../../lib/csv'

type SortField = 'startDate' | 'username' | 'connectionName' | 'remoteHost'

function downloadHistoryCsv(entries: ConnectionHistoryEntry[], dataSource: string) {
  const headers = ['Username', 'Start Time', 'End Time', 'Duration (s)', 'Connection Name', 'Remote Host']
  const rows = entries.map((e) => {
    const durationSec = e.endDate ? Math.max(0, Math.round((e.endDate - e.startDate) / 1000)) : ''
    return [
      escapeCsvCell(e.username),
      escapeCsvCell(new Date(e.startDate).toISOString()),
      escapeCsvCell(e.endDate ? new Date(e.endDate).toISOString() : ''),
      escapeCsvCell(durationSec),
      escapeCsvCell(e.connectionName),
      escapeCsvCell(e.remoteHost ?? ''),
    ].join(',')
  })
  const csv = [headers.join(','), ...rows].join('\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `guacamole-history-${dataSource}-${new Date().toISOString().slice(0, 10)}.csv`
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

export function HistoryTab({
  dataSource,
  useAuditorEndpoint = false,
  canPlayRecordings = true,
}: {
  dataSource: string
  useAuditorEndpoint?: boolean
  canPlayRecordings?: boolean
}) {
  const [searchInput, setSearchInput] = useState('')
  const [appliedSearch, setAppliedSearch] = useState('')
  const [sortField, setSortField] = useState<SortField>('startDate')
  const [sortDesc, setSortDesc] = useState(true)
  const [page, setPage] = useState(0)
  const pageSize = 25

  // Apache Guacamole's /history/connections API only supports server-side sorting by `startDate`.
  // All other columns are sorted client-side so we never trigger 400 Invalid sort property errors.
  const serverOrder = sortField === 'startDate' && !sortDesc ? 'startDate' : '-startDate'
  const contains = appliedSearch
    .trim()
    .split(/\s+/)
    .filter(Boolean)

  const query = useQuery({
    queryKey: ['history', dataSource, appliedSearch, serverOrder, useAuditorEndpoint],
    queryFn: () =>
      useAuditorEndpoint
        ? fetchAuditorHistory({
            search: appliedSearch.trim() || undefined,
            order: serverOrder,
          })
        : getGlobalHistory(dataSource, { contains, order: [serverOrder] }),
  })

  const entries = useMemo(() => {
    const raw = query.data ?? []
    if (sortField === 'startDate') return raw
    const dir = sortDesc ? -1 : 1
    return [...raw].sort((a, b) => {
      const av =
        sortField === 'username'
          ? (a.username ?? '')
          : sortField === 'connectionName'
            ? (a.connectionName ?? '')
            : (a.remoteHost ?? '')
      const bv =
        sortField === 'username'
          ? (b.username ?? '')
          : sortField === 'connectionName'
            ? (b.connectionName ?? '')
            : (b.remoteHost ?? '')
      return av.localeCompare(bv, undefined, { sensitivity: 'base' }) * dir
    })
  }, [query.data, sortField, sortDesc])
  const totalPages = Math.max(1, Math.ceil(entries.length / pageSize))
  const currentPage = Math.min(page, totalPages - 1)
  const visible = entries.slice(currentPage * pageSize, (currentPage + 1) * pageSize)

  const toggleSort = (field: SortField) => {
    setPage(0)
    if (sortField === field) setSortDesc((d) => !d)
    else {
      setSortField(field)
      setSortDesc(field === 'startDate')
    }
  }

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault()
    setPage(0)
    setAppliedSearch(searchInput)
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <form onSubmit={handleSearchSubmit} className="flex items-center gap-2 flex-1 max-w-md">
          <div className="relative flex-1">
            <SearchIcon className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-400" />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search username, connection, host…"
              className="field pl-9 py-2 text-sm"
            />
          </div>
          <button
            type="submit"
            className="rounded-lg bg-ink-800 px-3.5 py-2 text-xs font-medium text-ink-100 border hairline hover:bg-ink-700"
          >
            Search
          </button>
        </form>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={entries.length === 0}
            onClick={() => downloadHistoryCsv(entries, dataSource)}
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
        <div role="alert" className="surface px-6 py-8 text-center border-danger-500/30">
          <AlertTriangleIcon className="mx-auto mb-2.5 w-6 h-6 text-danger-400" />
          <p className="text-sm font-medium text-danger-400">Failed to load connection history</p>
          <p className="mt-1 text-xs text-ink-400">
            {query.error instanceof Error ? query.error.message : 'Unable to query session history.'}
          </p>
        </div>
      ) : query.isLoading ? (
        <div className="surface p-5 space-y-3">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-9 rounded-md bg-ink-800 animate-[pulse-soft_1.5s_ease-in-out_infinite]" />
          ))}
        </div>
      ) : entries.length === 0 ? (
        <div className="surface px-6 py-12 text-center">
          <HistoryIcon className="mx-auto mb-3 w-7 h-7 text-ink-500" />
          <p className="text-sm font-medium text-ink-200">No connection history records found</p>
          <p className="mt-1 text-xs text-ink-400">
            {appliedSearch ? 'Try a different search filter.' : 'Past remote sessions will be logged here.'}
          </p>
        </div>
      ) : (
        <div className="surface overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b hairline bg-ink-900/45 text-[0.6875rem] uppercase tracking-wider text-ink-500">
                <tr>
                  <SortHeader label="Username" field="username" active={sortField} desc={sortDesc} onClick={toggleSort} />
                  <SortHeader label="Start Time" field="startDate" active={sortField} desc={sortDesc} onClick={toggleSort} />
                  <th className="px-4 py-2.5 font-semibold">Duration</th>
                  <SortHeader label="Connection" field="connectionName" active={sortField} desc={sortDesc} onClick={toggleSort} />
                  <SortHeader label="Remote Host" field="remoteHost" active={sortField} desc={sortDesc} onClick={toggleSort} />
                  <th className="px-4 py-2.5 text-right font-semibold">Logs / Recordings</th>
                </tr>
              </thead>
              <tbody className="divide-y hairline">
                {visible.map((entry, idx) => {
                  const logs = Object.entries(entry.logs ?? {})
                  return (
                    <tr key={entry.uuid ?? entry.identifier ?? idx} className="hover:bg-ink-800/45 transition-colors">
                      <td className="px-4 py-2.5 font-mono text-ink-100">{entry.username}</td>
                      <td className="px-4 py-2.5 text-ink-300 tabular-nums whitespace-nowrap">
                        {formatDateTime(entry.startDate)}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-ink-300 tabular-nums whitespace-nowrap">
                        {entry.active ? (
                          <span className="text-avocado-300">Active</span>
                        ) : entry.endDate ? (
                          formatDuration(entry.endDate - entry.startDate)
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-ink-100 font-medium">
                        {entry.connectionName}
                        {entry.sharingProfileName && (
                          <span className="ml-1.5 text-[0.6875rem] text-ink-400">
                            ({entry.sharingProfileName})
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-ink-400">{entry.remoteHost ?? '—'}</td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        {!canPlayRecordings || logs.length === 0 ? (
                          <span className="text-ink-600">—</span>
                        ) : (
                          <div className="inline-flex flex-wrap justify-end gap-1.5">
                            {logs.map(([name, log]) =>
                              log.type === 'GUACAMOLE_SESSION_RECORDING' && entry.identifier ? (
                                <Link
                                  key={name}
                                  to={`/settings/${encodeURIComponent(dataSource)}/recording/${encodeURIComponent(entry.identifier)}/${encodeURIComponent(name)}${useAuditorEndpoint ? '?mode=auditor' : ''}`}
                                  className="inline-flex items-center gap-1 rounded-md bg-avocado-500/15 px-2 py-1 text-[0.6875rem] font-medium text-avocado-300 ring-1 ring-avocado-500/30 hover:bg-avocado-500/25"
                                >
                                  <FilmIcon className="w-3 h-3" />
                                  View
                                </Link>
                              ) : entry.identifier ? (
                                <a
                                  key={name}
                                  href={`${useAuditorEndpoint ? auditorRecordingLogUrl(entry.identifier, name) : recordingLogUrl(dataSource, entry.identifier, name)}?token=${encodeURIComponent(currentToken() ?? '')}`}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1 rounded-md bg-ink-800 px-2 py-1 text-[0.6875rem] text-ink-200 hover:bg-ink-700"
                                >
                                  {name}
                                </a>
                              ) : null,
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          {totalPages > 1 && (
            <div className="flex items-center justify-between border-t hairline bg-ink-900/40 px-4 py-2.5 text-xs text-ink-400">
              <span>
                Showing {currentPage * pageSize + 1}–{Math.min(entries.length, (currentPage + 1) * pageSize)} of{' '}
                {entries.length}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={currentPage === 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  className="rounded-lg bg-ink-800 px-2.5 py-1 text-ink-200 hover:bg-ink-700 disabled:opacity-40"
                >
                  Previous
                </button>
                <span className="px-2 font-mono">
                  {currentPage + 1} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={currentPage >= totalPages - 1}
                  onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                  className="rounded-lg bg-ink-800 px-2.5 py-1 text-ink-200 hover:bg-ink-700 disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function SortHeader({
  label,
  field,
  active,
  desc,
  onClick,
}: {
  label: string
  field: SortField
  active: SortField
  desc: boolean
  onClick: (f: SortField) => void
}) {
  const isCurrent = active === field
  return (
    <th className="px-4 py-2.5 font-semibold">
      <button
        type="button"
        onClick={() => onClick(field)}
        className="inline-flex items-center gap-1 uppercase tracking-wider hover:text-ink-100 transition-colors"
      >
        <span>{label}</span>
        {isCurrent && <span className="text-avocado-400">{desc ? '↓' : '↑'}</span>}
      </button>
    </th>
  )
}
