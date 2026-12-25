import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import {
  fetchCustomApiCapabilities,
  fetchSocSessions,
  terminateSocSession,
} from '../api/customApi'
import {
  getActiveConnections,
  getAllConnectionTrees,
  killActiveConnections,
} from '../api/endpoints'
import type { ActiveConnection, Connection, ConnectionGroup } from '../api/types'
import { useSession } from '../auth/useAuth'
import { AppShell } from '../components/AppShell'
import {
  ActivityIcon,
  AlertTriangleIcon,
  ExternalLinkIcon,
  PowerIcon,
  RefreshIcon,
  SearchIcon,
  UsersIcon,
  XIcon,
} from '../components/Icons'
import { ProtocolBadge } from '../components/ProtocolBadge'
import { ACTIVE_SESSION_REFRESH_MS } from '../config'
import { useBranding } from '../lib/branding'
import { clientPath, ClientTypes } from '../lib/clientIdentifier'
import { formatDateTime, formatDuration } from '../lib/format'
import { BASTION_PERMISSIONS, hasAnyPermission, hasPermission } from '../lib/rbac'

interface EnrichedSession {
  key: string
  dataSource: string
  session: ActiveConnection
  connection?: Connection
  viaSoc?: boolean
  protocolOverride?: string
  nameOverride?: string
}

function indexConnections(group: ConnectionGroup, map: Map<string, Connection>) {
  for (const c of group.childConnections ?? []) map.set(c.identifier, c)
  for (const g of group.childConnectionGroups ?? []) indexConnections(g, map)
}

export function ActiveSessionsPage() {
  const session = useSession()
  const branding = useBranding()
  const queryClient = useQueryClient()
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [search, setSearch] = useState('')
  const [pendingKill, setPendingKill] = useState<EnrichedSession[] | null>(null)
  const [killReason, setKillReason] = useState('')
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    document.title = `Active Sessions · ${branding.appName || 'Guacamole'}`
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [branding.appName])

  const capsQuery = useQuery({
    queryKey: ['custom-api-capabilities'],
    queryFn: fetchCustomApiCapabilities,
    staleTime: 30_000,
    retry: false,
  })
  const canTerminateSessions =
    Boolean(capsQuery.data?.isAdmin) ||
    hasPermission(capsQuery.data, BASTION_PERMISSIONS.SESSIONS_TERMINATE)
  const useSocGateway =
    !capsQuery.data?.isAdmin &&
    hasAnyPermission(capsQuery.data, [
      BASTION_PERMISSIONS.SESSIONS_VIEW,
      BASTION_PERMISSIONS.SESSIONS_TERMINATE,
    ])

  const treesQuery = useQuery({
    queryKey: ['connection-trees', session.availableDataSources],
    queryFn: ({ signal }) => getAllConnectionTrees(session.availableDataSources, signal),
    staleTime: 30_000,
  })

  const sessionsQuery = useQuery({
    queryKey: ['active-sessions', session.availableDataSources, useSocGateway],
    queryFn: async () => {
      if (useSocGateway) {
        const socList = await fetchSocSessions()
        return socList.map((s) => ({
          dataSource: s.dataSource,
          viaSoc: true,
          nameOverride: s.connectionName,
          protocolOverride: s.protocol,
          session: {
            identifier: s.sessionId,
            connectionIdentifier: s.targetId,
            startDate: s.startDate,
            remoteHost: s.remoteHost,
            username: s.username,
            connectable: false,
          } as ActiveConnection,
        }))
      }
      const results = await Promise.allSettled(
        session.availableDataSources.map(async (ds) => ({
          dataSource: ds,
          entries: await getActiveConnections(ds),
        })),
      )
      const list: Array<{
        dataSource: string
        session: ActiveConnection
        viaSoc?: boolean
        nameOverride?: string
        protocolOverride?: string
      }> = []
      for (const r of results) {
        if (r.status !== 'fulfilled') continue
        for (const item of Object.values(r.value.entries)) {
          list.push({ dataSource: r.value.dataSource, session: item })
        }
      }
      return list
    },
    refetchInterval: ACTIVE_SESSION_REFRESH_MS,
  })

  const connectionLookup = useMemo(() => {
    const byDs = new Map<string, Map<string, Connection>>()
    for (const tree of treesQuery.data ?? []) {
      const map = new Map<string, Connection>()
      indexConnections(tree.root, map)
      byDs.set(tree.dataSource, map)
    }
    return byDs
  }, [treesQuery.data])

  const enriched: EnrichedSession[] = useMemo(() => {
    return (sessionsQuery.data ?? [])
      .map(({ dataSource, session: active, viaSoc, nameOverride, protocolOverride }) => ({
        key: `${dataSource}:${active.identifier}`,
        dataSource,
        session: active,
        viaSoc,
        nameOverride,
        protocolOverride,
        connection: active.connectionIdentifier
          ? connectionLookup.get(dataSource)?.get(active.connectionIdentifier)
          : undefined,
      }))
      .sort((a, b) => (b.session.startDate ?? 0) - (a.session.startDate ?? 0))
  }, [sessionsQuery.data, connectionLookup])

  const killMutation = useMutation({
    mutationFn: async ({ items, reason }: { items: EnrichedSession[]; reason?: string }) => {
      const socItems = items.filter((i) => i.viaSoc)
      const guacItems = items.filter((i) => !i.viaSoc)
      const tasks: Array<Promise<unknown>> = socItems.map((i) =>
        terminateSocSession(i.session.identifier, reason),
      )
      const byDs = new Map<string, string[]>()
      for (const item of guacItems) {
        const arr = byDs.get(item.dataSource) ?? []
        arr.push(item.session.identifier)
        byDs.set(item.dataSource, arr)
      }
      for (const [ds, ids] of byDs.entries()) {
        tasks.push(killActiveConnections(ds, ids, reason))
      }
      await Promise.all(tasks)
    },
    onSuccess: () => {
      setSelected(new Set())
      setPendingKill(null)
      setKillReason('')
      void queryClient.invalidateQueries({ queryKey: ['active-sessions'] })
      void queryClient.invalidateQueries({ queryKey: ['sidebar-active-count'] })
      void queryClient.invalidateQueries({ queryKey: ['connection-trees'] })
      void queryClient.invalidateQueries({ queryKey: ['governance-audit'] })
    },
  })

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return enriched
    return enriched.filter((item) => {
      const name = (item.connection?.name ?? '').toLowerCase()
      const user = (item.session.username ?? '').toLowerCase()
      const host = (item.session.remoteHost ?? '').toLowerCase()
      const proto = (item.connection?.protocol ?? '').toLowerCase()
      return name.includes(q) || user.includes(q) || host.includes(q) || proto.includes(q)
    })
  }, [enriched, search])

  const toggleOne = (key: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const allSelected = filtered.length > 0 && filtered.every((e) => selected.has(e.key))
  const toggleAll = () => {
    if (allSelected) setSelected(new Set())
    else setSelected(new Set(filtered.map((e) => e.key)))
  }

  const selectedItems = enriched.filter((e) => selected.has(e.key))
  const uniqueUsers = useMemo(
    () => new Set(enriched.map((e) => e.session.username).filter(Boolean)).size,
    [enriched],
  )
  const joinableCount = useMemo(
    () => enriched.filter((e) => e.session.connectable).length,
    [enriched],
  )

  return (
    <AppShell>
      <div className="space-y-6 animate-[fade-in_180ms_ease-out]">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-ink-50">Active Sessions</h1>
            <p className="mt-0.5 text-xs text-ink-400">
              Live remote connections currently open across the gateway. Auto-refreshes every 5 seconds.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {canTerminateSessions && selectedItems.length > 0 && (
              <button
                type="button"
                disabled={killMutation.isPending}
                onClick={() => setPendingKill(selectedItems)}
                className="inline-flex items-center gap-2 rounded-lg bg-danger-900/90 px-3 py-1.5 text-xs font-semibold text-danger-400 ring-1 ring-danger-500/35 transition-colors hover:bg-danger-900 disabled:opacity-50"
              >
                <PowerIcon className="w-3.5 h-3.5" />
                Disconnect {selectedItems.length} selected
              </button>
            )}
            <button
              type="button"
              onClick={() => void sessionsQuery.refetch()}
              disabled={sessionsQuery.isFetching}
              className="inline-flex items-center gap-1.5 rounded-lg bg-ink-850 px-3 py-1.5 text-xs font-medium text-ink-200 border hairline transition-colors hover:bg-ink-800 hover:text-ink-50 disabled:opacity-50"
            >
              <RefreshIcon className={clsx('w-3.5 h-3.5 text-ink-400', sessionsQuery.isFetching && 'animate-spin')} />
              Refresh
            </button>
          </div>
        </div>

        {/* Live Session Metrics */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="kpi-card">
            <div className="flex items-center justify-between text-ink-400">
              <span className="text-[0.6875rem] font-medium uppercase tracking-wider">Live Sessions</span>
              <ActivityIcon className={clsx('w-3.5 h-3.5', enriched.length > 0 ? 'text-avocado-400' : 'text-ink-500')} />
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-2xl font-semibold tracking-tight tabular-nums text-ink-50">
                {sessionsQuery.isLoading ? '—' : enriched.length}
              </span>
              <span className="text-[0.6875rem] text-ink-500">active tunnels</span>
            </div>
          </div>

          <div className="kpi-card">
            <div className="flex items-center justify-between text-ink-400">
              <span className="text-[0.6875rem] font-medium uppercase tracking-wider">Connected Users</span>
              <UsersIcon className="w-3.5 h-3.5 text-ink-500" />
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-2xl font-semibold tracking-tight tabular-nums text-ink-50">
                {sessionsQuery.isLoading ? '—' : uniqueUsers}
              </span>
              <span className="text-[0.6875rem] text-ink-500">unique identities</span>
            </div>
          </div>

          <div className="kpi-card">
            <div className="flex items-center justify-between text-ink-400">
              <span className="text-[0.6875rem] font-medium uppercase tracking-wider">Joinable</span>
              <ExternalLinkIcon className="w-3.5 h-3.5 text-ink-500" />
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-2xl font-semibold tracking-tight tabular-nums text-ink-50">
                {sessionsQuery.isLoading ? '—' : joinableCount}
              </span>
              <span className="text-[0.6875rem] text-ink-500">shadowable sessions</span>
            </div>
          </div>
        </div>

        {killMutation.isError && (
          <div className="flex items-center gap-2.5 rounded-lg bg-danger-900/70 px-4 py-3 text-xs text-danger-400 ring-1 ring-danger-500/30">
            <AlertTriangleIcon className="w-4 h-4 shrink-0" />
            <span>
              {killMutation.error instanceof Error
                ? killMutation.error.message
                : 'Unable to disconnect the selected session(s).'}
            </span>
          </div>
        )}

        {enriched.length > 0 && (
          <div className="relative max-w-md">
            <SearchIcon className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter active sessions by user, connection, or client IP…"
              className="field pl-9 py-1.5 text-xs"
            />
          </div>
        )}

        {sessionsQuery.isLoading ? (
          <div className="surface p-5 space-y-3">
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                className="h-9 rounded-md bg-ink-800 animate-[pulse-soft_1.5s_ease-in-out_infinite]"
              />
            ))}
          </div>
        ) : enriched.length === 0 ? (
          <div className="surface px-6 py-14 text-center">
            <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-lg bg-ink-800 text-ink-400 border hairline">
              <ActivityIcon className="w-5 h-5" />
            </div>
            <p className="text-sm font-medium text-ink-200">No active sessions right now</p>
            <p className="mt-1 text-xs text-ink-400">
              Active connections visible to your account will appear here as soon as someone connects.
            </p>
            <Link
              to="/"
              className="mt-5 inline-flex items-center rounded-lg bg-avocado-500 px-4 py-2 text-xs font-semibold hover:bg-avocado-400 transition-colors"
            >
              Browse connections
            </Link>
          </div>
        ) : (
          <div className="surface overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b hairline bg-ink-900/45 text-[0.6875rem] uppercase tracking-wider text-ink-500">
                  <tr>
                    {canTerminateSessions && (
                      <th className="w-10 px-4 py-2.5">
                        <input
                          type="checkbox"
                          aria-label="Select all sessions"
                          checked={allSelected}
                          onChange={toggleAll}
                          className="h-3.5 w-3.5 rounded accent-avocado-500"
                        />
                      </th>
                    )}
                    <th className="px-4 py-2.5 font-semibold">Connection</th>
                    <th className="px-4 py-2.5 font-semibold">User</th>
                    <th className="px-4 py-2.5 font-semibold">Client Host</th>
                    <th className="px-4 py-2.5 font-semibold">Started</th>
                    <th className="px-4 py-2.5 font-semibold">Duration</th>
                    <th className="px-4 py-2.5 text-right font-semibold">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y hairline">
                  {filtered.map((item) => {
                    const isChecked = selected.has(item.key)
                    const start = item.session.startDate
                    return (
                      <tr
                        key={item.key}
                        className={clsx(
                          'transition-colors hover:bg-ink-800/55',
                          isChecked && 'bg-avocado-500/8',
                        )}
                      >
                        {canTerminateSessions && (
                          <td className="px-4 py-2.5">
                            <input
                              type="checkbox"
                              aria-label={`Select session ${item.session.identifier}`}
                              checked={isChecked}
                              onChange={() => toggleOne(item.key)}
                              className="h-3.5 w-3.5 rounded accent-avocado-500"
                            />
                          </td>
                        )}
                        <td className="px-4 py-2.5">
                          <div className="flex items-center gap-2.5">
                            <span className="h-2 w-2 shrink-0 rounded-full bg-avocado-400" />
                            <span className="font-medium text-ink-100 text-[0.8125rem]">
                              {item.nameOverride ?? item.connection?.name ?? `Connection #${item.session.connectionIdentifier ?? '?'}`}
                            </span>
                            {(item.protocolOverride || item.connection?.protocol) && (
                              <ProtocolBadge protocol={item.protocolOverride || item.connection!.protocol} />
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 text-ink-200 font-mono text-xs">
                          {item.session.username ?? '—'}
                        </td>
                        <td className="px-4 py-2.5 text-ink-300 font-mono text-xs">
                          {item.session.remoteHost ?? '—'}
                        </td>
                        <td className="px-4 py-2.5 text-ink-400 text-xs tabular-nums whitespace-nowrap">
                          {start ? formatDateTime(start) : '—'}
                        </td>
                        <td className="px-4 py-2.5 text-ink-200 font-mono text-xs tabular-nums whitespace-nowrap">
                          {start ? formatDuration(now - start) : '—'}
                        </td>
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {item.session.connectable && (
                              <Link
                                to={clientPath({
                                  id: item.session.identifier,
                                  type: ClientTypes.ACTIVE_CONNECTION,
                                  dataSource: item.dataSource,
                                })}
                                className="inline-flex items-center gap-1.5 rounded-md bg-avocado-500/15 px-2.5 py-1 text-xs font-medium text-avocado-300 ring-1 ring-inset ring-avocado-500/30 hover:bg-avocado-500/25 transition-colors"
                              >
                                <ExternalLinkIcon className="w-3.5 h-3.5" />
                                Join
                              </Link>
                            )}
                            {canTerminateSessions ? (
                              <button
                                type="button"
                                disabled={killMutation.isPending}
                                onClick={() => setPendingKill([item])}
                                className="inline-flex items-center gap-1.5 rounded-md bg-ink-800 px-2.5 py-1 text-xs font-medium text-danger-400 border hairline hover:bg-danger-900/70 transition-colors disabled:opacity-50"
                              >
                                <PowerIcon className="w-3.5 h-3.5" />
                                Disconnect
                              </button>
                            ) : !item.session.connectable ? (
                              <span className="text-[0.6875rem] text-ink-500">Read-only</span>
                            ) : null}
                          </div>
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

      {/* Confirmation dialog before terminating live sessions */}
      {pendingKill && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs animate-[fade-in_140ms_ease-out]"
          onClick={(e) => {
            if (e.target === e.currentTarget && !killMutation.isPending) setPendingKill(null)
          }}
        >
          <div className="surface-float w-full max-w-md p-6 space-y-4 animate-[rise-in_160ms_ease-out]">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-danger-900/80 text-danger-400 ring-1 ring-danger-500/30">
                  <PowerIcon className="w-4 h-4" />
                </span>
                <div>
                  <h2 className="text-sm font-semibold text-ink-50">
                    Terminate {pendingKill.length === 1 ? 'live session' : `${pendingKill.length} live sessions`}?
                  </h2>
                  <p className="text-xs text-ink-400">
                    Active users will be disconnected immediately.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPendingKill(null)}
                className="rounded-lg p-1 text-ink-400 hover:bg-ink-700 hover:text-ink-100"
              >
                <XIcon className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-lg bg-ink-950/70 p-2.5 border hairline max-h-32 overflow-y-auto space-y-1 text-xs">
              {pendingKill.map((item) => (
                <div key={item.key} className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium text-ink-100">
                    {item.connection?.name ?? `Connection #${item.session.connectionIdentifier ?? '?'}`}
                  </span>
                  <span className="font-mono text-ink-400 shrink-0">{item.session.username}</span>
                </div>
              ))}
            </div>

            <div>
              <label htmlFor="kill-reason" className="block text-xs font-medium text-ink-300 mb-1.5">
                Reason for audit log (optional)
              </label>
              <input
                id="kill-reason"
                type="text"
                maxLength={300}
                value={killReason}
                onChange={(e) => setKillReason(e.target.value)}
                placeholder="e.g. Unattended session or maintenance window"
                className="field text-xs"
              />
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={killMutation.isPending}
                onClick={() => setPendingKill(null)}
                className="rounded-lg px-3.5 py-1.5 text-xs font-medium text-ink-300 hover:bg-ink-700/70"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={killMutation.isPending}
                onClick={() => killMutation.mutate({ items: pendingKill, reason: killReason })}
                className="rounded-lg bg-danger-500 px-4 py-1.5 text-xs font-semibold text-white hover:bg-danger-400 disabled:opacity-50"
              >
                {killMutation.isPending ? 'Disconnecting…' : 'Terminate session'}
              </button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  )
}
