import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { getAllConnectionTrees } from '../api/endpoints'
import type { Connection, ConnectionGroup, DataSourceTree } from '../api/types'
import { useAuth, useSession } from '../auth/useAuth'
import { AppShell } from '../components/AppShell'
import {
  ActivityIcon,
  AlertTriangleIcon,
  ChevronRightIcon,
  ChevronsUpDownIcon,
  ExternalLinkIcon,
  FolderIcon,
  LayersIcon,
  MonitorIcon,
  RefreshIcon,
  SearchIcon,
  ServerIcon,
  StarIcon,
  XIcon,
} from '../components/Icons'
import { ProtocolBadge, ProtocolIcon } from '../components/ProtocolBadge'
import { useBranding } from '../lib/branding'
import { clientPath, ClientTypes } from '../lib/clientIdentifier'
import { favoriteKey, toggleFavorite, useFavorites } from '../lib/favorites'
import { formatRelative, protocolLabel } from '../lib/format'
import { usePreferences } from '../lib/preferences'
import { removeRecent, useRecentConnections } from '../lib/recentConnections'

interface FilteredGroup {
  group: ConnectionGroup
  connections: Connection[]
  children: FilteredGroup[]
}

interface TreeStats {
  totalTargets: number
  totalGroups: number
  activeSessions: number
  protocolCounts: Record<string, number>
  groupKeys: string[]
}

function collectStats(dataSource: string, group: ConnectionGroup, acc: TreeStats, isRoot = false) {
  if (!isRoot) {
    acc.totalGroups += 1
    acc.groupKeys.push(`${dataSource}:${group.identifier}`)
    if (group.type === 'BALANCING') {
      acc.totalTargets += 1
      acc.activeSessions += group.activeConnections ?? 0
      acc.protocolCounts.balancing = (acc.protocolCounts.balancing ?? 0) + 1
    }
  }
  for (const c of group.childConnections ?? []) {
    acc.totalTargets += 1
    acc.activeSessions += c.activeConnections ?? 0
    const p = c.protocol.toLowerCase()
    acc.protocolCounts[p] = (acc.protocolCounts[p] ?? 0) + 1
  }
  for (const g of group.childConnectionGroups ?? []) {
    collectStats(dataSource, g, acc, false)
  }
}

function filterGroup(group: ConnectionGroup, query: string, protocol: string | null): FilteredGroup | null {
  const q = query.trim().toLowerCase()
  const groupMatchesQuery = !q || group.name.toLowerCase().includes(q)

  const matchingConnections = (group.childConnections ?? []).filter((c) => {
    const protoOk = !protocol || c.protocol.toLowerCase() === protocol
    const textOk =
      !q ||
      c.name.toLowerCase().includes(q) ||
      c.protocol.toLowerCase().includes(q) ||
      groupMatchesQuery
    return protoOk && textOk
  })

  const matchingChildren = (group.childConnectionGroups ?? [])
    .map((child) => filterGroup(child, q && groupMatchesQuery ? '' : query, protocol))
    .filter((x): x is FilteredGroup => x !== null)

  const balancingMatches =
    group.type === 'BALANCING' &&
    groupMatchesQuery &&
    (!protocol || protocol === 'balancing')

  if (matchingConnections.length > 0 || matchingChildren.length > 0 || balancingMatches) {
    return { group, connections: matchingConnections, children: matchingChildren }
  }
  return null
}

function countEntries(node: FilteredGroup): number {
  let n = node.connections.length
  if (node.group.type === 'BALANCING') n += 1
  for (const child of node.children) n += countEntries(child)
  return n
}

function collectConnectables(
  dataSource: string,
  group: ConnectionGroup,
  out: Array<{ id: string; type: 'c' | 'g'; dataSource: string }>,
) {
  for (const c of group.childConnections ?? []) {
    out.push({ id: c.identifier, type: ClientTypes.CONNECTION, dataSource })
  }
  for (const g of group.childConnectionGroups ?? []) {
    if (g.type === 'BALANCING') {
      out.push({ id: g.identifier, type: ClientTypes.CONNECTION_GROUP, dataSource })
    }
    collectConnectables(dataSource, g, out)
  }
}

export function HomePage() {
  const { sharedSessionPendingRedirect, clearSharedSessionRedirect } = useAuth()
  const session = useSession()
  const navigate = useNavigate()
  const branding = useBranding()
  const prefs = usePreferences()
  const isAnonymous = !session.username
  const recents = useRecentConnections(session.username)
  const favorites = useFavorites(session.username)
  const favoriteKeys = useMemo(() => new Set(favorites.map((f) => f.key)), [favorites])
  const [search, setSearch] = useState('')
  const [protocolFilter, setProtocolFilter] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    document.title = `Connections · ${branding.appName || 'Guacamole'}`
  }, [branding.appName])

  // Press "/" anywhere outside an input to focus the search bar.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.key === '/' &&
        !(e.target instanceof HTMLInputElement) &&
        !(e.target instanceof HTMLTextAreaElement)
      ) {
        e.preventDefault()
        searchRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const {
    data: trees = [],
    isLoading,
    isError,
    error,
    refetch,
    isFetching,
  } = useQuery({
    queryKey: ['connection-trees', session.availableDataSources],
    queryFn: ({ signal }) => getAllConnectionTrees(session.availableDataSources, signal),
    staleTime: 15_000,
  })

  // Auto-launch directly into a shared target when arriving via ?key=... share link.
  useEffect(() => {
    if (!sharedSessionPendingRedirect || isLoading) return
    const sharedTrees = trees.filter((t) => t.dataSource.endsWith('-shared'))
    const candidateTrees = sharedTrees.length > 0 ? sharedTrees : isAnonymous ? trees : []
    const targets: Array<{ id: string; type: 'c' | 'g'; dataSource: string }> = []
    for (const tree of candidateTrees) {
      collectConnectables(tree.dataSource, tree.root, targets)
    }
    clearSharedSessionRedirect()
    if (targets.length === 1) {
      navigate(clientPath(targets[0]), { replace: true })
    }
  }, [sharedSessionPendingRedirect, isLoading, trees, isAnonymous, clearSharedSessionRedirect, navigate])

  const stats = useMemo<TreeStats>(() => {
    const acc: TreeStats = {
      totalTargets: 0,
      totalGroups: 0,
      activeSessions: 0,
      protocolCounts: {},
      groupKeys: [],
    }
    for (const tree of trees) collectStats(tree.dataSource, tree.root, acc, true)
    return acc
  }, [trees])

  const availableProtocols = useMemo(
    () => Object.keys(stats.protocolCounts).sort(),
    [stats.protocolCounts],
  )

  const filteredTrees = useMemo(() => {
    return trees
      .map((tree) => {
        const filtered = filterGroup(tree.root, search, protocolFilter)
        return filtered ? { dataSource: tree.dataSource, tree: filtered } : null
      })
      .filter((x): x is { dataSource: string; tree: FilteredGroup } => x !== null)
  }, [trees, search, protocolFilter])

  const totalVisible = useMemo(
    () => filteredTrees.reduce((sum, t) => sum + countEntries(t.tree), 0),
    [filteredTrees],
  )

  const toggleGroup = (key: string) => {
    setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  const allCollapsed =
    stats.groupKeys.length > 0 && stats.groupKeys.every((k) => Boolean(collapsed[k]))

  const toggleAllGroups = () => {
    if (allCollapsed) {
      setCollapsed({})
    } else {
      setCollapsed(Object.fromEntries(stats.groupKeys.map((k) => [k, true])))
    }
  }

  const showMultipleDataSources = trees.filter((t) => hasContent(t.root)).length > 1

  return (
    <AppShell>
      <div className="space-y-6 animate-[fade-in_180ms_ease-out]">
        {/* Page Header */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-ink-50">Connections</h1>
            <p className="mt-0.5 text-xs text-ink-400">
              Select an authorized server, workstation, or load-balancing pool to initiate a remote session.
            </p>
          </div>
          <div className="flex items-center gap-2 self-start sm:self-auto">
            <Link
              to="/sessions"
              className="inline-flex items-center gap-2 rounded-lg bg-ink-850 px-3 py-1.5 text-xs font-medium text-ink-200 border hairline transition-colors hover:bg-ink-800 hover:text-ink-50"
            >
              <ActivityIcon className="w-3.5 h-3.5 text-ink-400" />
              <span>Active Sessions</span>
              {stats.activeSessions > 0 && (
                <span className="rounded-full bg-avocado-500/18 px-1.5 py-0.5 font-mono text-[0.65rem] font-semibold tabular-nums text-avocado-300">
                  {stats.activeSessions}
                </span>
              )}
            </Link>
            <button
              type="button"
              onClick={() => void refetch()}
              disabled={isFetching}
              className="inline-flex items-center gap-1.5 rounded-lg bg-ink-850 px-3 py-1.5 text-xs font-medium text-ink-200 border hairline transition-colors hover:bg-ink-800 hover:text-ink-50 disabled:opacity-50"
            >
              <RefreshIcon className={clsx('w-3.5 h-3.5 text-ink-400', isFetching && 'animate-spin')} />
              Refresh
            </button>
          </div>
        </div>

        {/* Enterprise KPI Overview Strip */}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="kpi-card">
            <div className="flex items-center justify-between text-ink-400">
              <span className="text-[0.6875rem] font-medium uppercase tracking-wider">Targets</span>
              <ServerIcon className="w-3.5 h-3.5 text-ink-500" />
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-2xl font-semibold tracking-tight tabular-nums text-ink-50">
                {isLoading ? '—' : stats.totalTargets}
              </span>
              <span className="text-[0.6875rem] text-ink-500">authorized</span>
            </div>
          </div>

          <Link to="/sessions" className="kpi-card hover:border-avocado-500/35 group">
            <div className="flex items-center justify-between text-ink-400">
              <span className="text-[0.6875rem] font-medium uppercase tracking-wider">
                Active Sessions
              </span>
              <ActivityIcon
                className={clsx(
                  'w-3.5 h-3.5',
                  stats.activeSessions > 0 ? 'text-avocado-400' : 'text-ink-500',
                )}
              />
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-2xl font-semibold tracking-tight tabular-nums text-ink-50">
                {isLoading ? '—' : stats.activeSessions}
              </span>
              <span className="inline-flex items-center gap-1 text-[0.6875rem] text-ink-500 group-hover:text-avocado-400 transition-colors">
                {stats.activeSessions > 0 && (
                  <span className="h-1.5 w-1.5 rounded-full bg-avocado-400" />
                )}
                {stats.activeSessions > 0 ? 'live now' : 'idle'}
              </span>
            </div>
          </Link>

          <div className="kpi-card">
            <div className="flex items-center justify-between text-ink-400">
              <span className="text-[0.6875rem] font-medium uppercase tracking-wider">Groups</span>
              <FolderIcon className="w-3.5 h-3.5 text-ink-500" />
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-2xl font-semibold tracking-tight tabular-nums text-ink-50">
                {isLoading ? '—' : stats.totalGroups}
              </span>
              <span className="text-[0.6875rem] text-ink-500">folders &amp; pools</span>
            </div>
          </div>

          <div className="kpi-card">
            <div className="flex items-center justify-between text-ink-400">
              <span className="text-[0.6875rem] font-medium uppercase tracking-wider">Protocols</span>
              <MonitorIcon className="w-3.5 h-3.5 text-ink-500" />
            </div>
            <div className="mt-2 flex items-center gap-1.5 flex-wrap min-h-8">
              {isLoading ? (
                <span className="text-2xl font-semibold tabular-nums text-ink-50">—</span>
              ) : availableProtocols.length === 0 ? (
                <span className="text-xs text-ink-500">None</span>
              ) : (
                availableProtocols.slice(0, 4).map((p) => (
                  <ProtocolBadge key={p} protocol={p} />
                ))
              )}
            </div>
          </div>
        </div>

        {/* Pinned / Favorite targets */}
        {!isAnonymous && favorites.length > 0 && !search && !protocolFilter && (
          <section aria-labelledby="favorites-heading">
            <div className="mb-2.5 flex items-center justify-between">
              <h2 id="favorites-heading" className="eyebrow inline-flex items-center gap-1.5">
                <StarIcon className="w-3.5 h-3.5 text-warn-400 fill-warn-400" />
                Pinned Targets
              </h2>
              <span className="text-[0.6875rem] font-mono tabular-nums text-ink-500">
                {favorites.length} pinned
              </span>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              {favorites.map((fav) => {
                const href = clientPath(fav.identifier)
                return (
                  <div
                    key={fav.key}
                    className="group surface flex items-center justify-between gap-2 px-3 py-2.5 transition-colors hover:border-avocado-500/40"
                  >
                    <Link to={href} className="flex min-w-0 flex-1 items-center gap-2.5">
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-ink-900 text-avocado-400 border hairline">
                        <ProtocolIcon protocol={fav.protocol} className="w-3.5 h-3.5" />
                      </span>
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-ink-100 group-hover:text-ink-50">
                          {fav.name}
                        </div>
                        <div className="mt-0.5">
                          <ProtocolBadge protocol={fav.protocol} />
                        </div>
                      </div>
                    </Link>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <a
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Open in new tab"
                        className="rounded p-1 text-ink-500 opacity-0 group-hover:opacity-100 hover:bg-ink-800 hover:text-ink-100 transition-all"
                      >
                        <ExternalLinkIcon className="w-3.5 h-3.5" />
                      </a>
                      <button
                        type="button"
                        title="Unpin target"
                        aria-label={`Unpin ${fav.name}`}
                        onClick={() =>
                          toggleFavorite(session.username, {
                            identifier: fav.identifier,
                            name: fav.name,
                            protocol: fav.protocol,
                          })
                        }
                        className="rounded p-1 text-warn-400 hover:bg-ink-800 transition-colors"
                      >
                        <StarIcon className="w-3.5 h-3.5 fill-current" />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          </section>
        )}

        {/* Recent connections */}
        {!isAnonymous && prefs.showRecentConnections && recents.length > 0 && !search && !protocolFilter && (
          <section aria-labelledby="recent-heading">
            <div className="mb-2.5 flex items-center justify-between">
              <h2 id="recent-heading" className="eyebrow">
                Recent Sessions
              </h2>
              <span className="text-[0.6875rem] font-mono tabular-nums text-ink-500">
                {Math.min(recents.length, prefs.numberOfRecentConnections)} of {recents.length}
              </span>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {recents.slice(0, prefs.numberOfRecentConnections).map((item) => (
                <div
                  key={item.key}
                  className="group relative surface overflow-hidden transition-colors hover:border-avocado-500/40"
                >
                  <Link
                    to={clientPath(item.identifier)}
                    className="block focus-visible:outline-none"
                  >
                    <div className="relative h-24 w-full overflow-hidden bg-ink-950 border-b hairline flex items-center justify-center">
                      {item.thumbnail ? (
                        <img
                          src={item.thumbnail}
                          alt=""
                          className="h-full w-full object-cover object-top transition-transform duration-300 group-hover:scale-[1.02]"
                        />
                      ) : (
                        <ProtocolIcon
                          protocol={item.protocol}
                          className="w-7 h-7 text-ink-600 transition-colors group-hover:text-avocado-400"
                        />
                      )}
                      <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent" />
                      <ProtocolBadge
                        protocol={item.protocol}
                        className="absolute bottom-2 left-2"
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2 px-3 py-2.5">
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-ink-100 group-hover:text-ink-50">
                          {item.name}
                        </div>
                        <div className="mt-0.5 text-[0.6875rem] text-ink-400">
                          {formatRelative(item.lastUsed)}
                        </div>
                      </div>
                      <ChevronRightIcon className="w-3.5 h-3.5 shrink-0 text-ink-500 transition-transform group-hover:translate-x-0.5 group-hover:text-avocado-400" />
                    </div>
                  </Link>
                  <button
                    type="button"
                    aria-label={`Remove ${item.name} from recent`}
                    onClick={() => removeRecent(session.username, item.key)}
                    className="absolute top-2 right-2 rounded-md bg-ink-950/80 p-1 text-ink-300 opacity-0 backdrop-blur-xs transition-opacity hover:text-ink-50 group-hover:opacity-100 focus-visible:opacity-100"
                  >
                    <XIcon className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Directory Section */}
        <section aria-labelledby="all-connections-heading" className="space-y-3">
          {/* Toolbar */}
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div className="relative flex-1 max-w-md">
              <SearchIcon className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-400" />
              <input
                ref={searchRef}
                id="connection-search"
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter by hostname, group, or protocol…"
                aria-label="Filter connections"
                className="field pl-9 pr-10 py-1.5 text-xs"
              />
              {search ? (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setSearch('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-ink-400 hover:text-ink-100"
                >
                  <XIcon className="w-3.5 h-3.5" />
                </button>
              ) : (
                <kbd className="kbd pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2">
                  /
                </kbd>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {availableProtocols.length > 1 && (
                <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Filter by protocol">
                  <FilterChip
                    active={protocolFilter === null}
                    onClick={() => setProtocolFilter(null)}
                    count={stats.totalTargets}
                  >
                    All
                  </FilterChip>
                  {availableProtocols.map((p) => (
                    <FilterChip
                      key={p}
                      active={protocolFilter === p}
                      onClick={() => setProtocolFilter((cur) => (cur === p ? null : p))}
                      count={stats.protocolCounts[p]}
                    >
                      {p === 'balancing' ? 'Pools' : protocolLabel(p)}
                    </FilterChip>
                  ))}
                </div>
              )}

              {stats.groupKeys.length > 0 && !search && !protocolFilter && (
                <button
                  type="button"
                  onClick={toggleAllGroups}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-ink-850 px-2.5 py-1.5 text-xs font-medium text-ink-300 border hairline hover:bg-ink-800 hover:text-ink-100 transition-colors"
                >
                  <ChevronsUpDownIcon className="w-3.5 h-3.5 text-ink-400" />
                  <span>{allCollapsed ? 'Expand all' : 'Collapse all'}</span>
                </button>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between">
            <h2 id="all-connections-heading" className="eyebrow">
              Target Directory
            </h2>
            {!isLoading && !isError && (
              <span className="text-[0.6875rem] font-mono tabular-nums text-ink-500">
                {totalVisible} {totalVisible === 1 ? 'target' : 'targets'}
              </span>
            )}
          </div>

          {isLoading ? (
            <div className="surface divide-y hairline">
              {[0, 1, 2, 3, 4].map((i) => (
                <div key={i} className="flex items-center justify-between px-4 py-3">
                  <div className="flex items-center gap-3">
                    <div className="h-7 w-7 rounded-md bg-ink-800 animate-[pulse-soft_1.5s_ease-in-out_infinite]" />
                    <div className="h-3.5 w-48 rounded bg-ink-800 animate-[pulse-soft_1.5s_ease-in-out_infinite]" />
                  </div>
                  <div className="h-5 w-14 rounded bg-ink-800 animate-[pulse-soft_1.5s_ease-in-out_infinite]" />
                </div>
              ))}
            </div>
          ) : isError ? (
            <div className="surface p-5 border-danger-500/30 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div className="flex items-start gap-3">
                <AlertTriangleIcon className="w-5 h-5 text-danger-400 shrink-0 mt-0.5" />
                <div>
                  <div className="text-sm font-medium text-ink-100">Unable to load connections</div>
                  <p className="mt-0.5 text-xs text-ink-400">
                    {error instanceof Error ? error.message : 'Unexpected server error.'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void refetch()}
                className="rounded-lg bg-ink-800 px-3.5 py-1.5 text-xs font-medium text-ink-100 border hairline hover:bg-ink-700"
              >
                Try again
              </button>
            </div>
          ) : filteredTrees.length === 0 ? (
            <div className="surface px-6 py-12 text-center">
              <p className="text-sm font-medium text-ink-200">
                {search || protocolFilter ? 'No connections match your filter.' : 'No connections available.'}
              </p>
              <p className="mt-1 text-xs text-ink-400">
                {search || protocolFilter
                  ? 'Try clearing the search query or protocol filter.'
                  : 'Contact your administrator to request access to remote targets.'}
              </p>
              {(search || protocolFilter) && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch('')
                    setProtocolFilter(null)
                  }}
                  className="mt-4 rounded-lg bg-ink-800 px-3.5 py-1.5 text-xs font-medium text-ink-200 border hairline hover:bg-ink-700"
                >
                  Clear filters
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {filteredTrees.map(({ dataSource, tree }) => (
                <div key={dataSource} className="surface overflow-hidden">
                  {showMultipleDataSources && (
                    <div className="border-b hairline bg-ink-900/60 px-4 py-1.5 font-mono text-[0.6875rem] uppercase tracking-wider text-ink-400">
                      Data Source: {dataSource}
                    </div>
                  )}

                  {/* Column header strip */}
                  <div className="hidden sm:grid sm:grid-cols-12 items-center gap-4 border-b hairline bg-ink-900/45 px-4 py-2 text-[0.6875rem] font-semibold uppercase tracking-wider text-ink-500">
                    <div className="col-span-6">Target</div>
                    <div className="col-span-2">Last Active</div>
                    <div className="col-span-2">Status</div>
                    <div className="col-span-2 text-right">Protocol</div>
                  </div>

                  <div className="divide-y hairline">
                    {tree.connections.map((conn) => (
                      <ConnectionRow
                        key={`c-${conn.identifier}`}
                        dataSource={dataSource}
                        connection={conn}
                        depth={0}
                        username={session.username}
                        favoriteKeys={favoriteKeys}
                      />
                    ))}
                    {tree.children.map((child) => (
                      <GroupBranch
                        key={`g-${child.group.identifier}`}
                        dataSource={dataSource}
                        node={child}
                        depth={0}
                        collapsed={collapsed}
                        forceExpand={Boolean(search || protocolFilter)}
                        onToggle={toggleGroup}
                        username={session.username}
                        favoriteKeys={favoriteKeys}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </AppShell>
  )
}

function hasContent(root: ConnectionGroup): boolean {
  return Boolean(root.childConnections?.length || root.childConnectionGroups?.length)
}

function FilterChip({
  active,
  onClick,
  count,
  children,
}: {
  active: boolean
  onClick: () => void
  count?: number
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={clsx(
        'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors',
        active
          ? 'bg-avocado-500/15 text-avocado-300 ring-1 ring-inset ring-avocado-500/35'
          : 'bg-ink-850 text-ink-300 border hairline hover:bg-ink-800 hover:text-ink-100',
      )}
    >
      <span>{children}</span>
      {count !== undefined && (
        <span
          className={clsx(
            'font-mono text-[0.65rem] tabular-nums',
            active ? 'text-avocado-300/80' : 'text-ink-500',
          )}
        >
          {count}
        </span>
      )}
    </button>
  )
}

function ConnectionRow({
  dataSource,
  connection,
  depth,
  username,
  favoriteKeys,
}: {
  dataSource: string
  connection: Connection
  depth: number
  username: string
  favoriteKeys: Set<string>
}) {
  const identifier = {
    id: connection.identifier,
    type: ClientTypes.CONNECTION,
    dataSource,
  }
  const path = clientPath(identifier)
  const active = connection.activeConnections ?? 0
  const isFav = favoriteKeys.has(favoriteKey(identifier))

  return (
    <div className="group grid grid-cols-12 items-center gap-3 sm:gap-4 px-4 py-2.5 transition-colors hover:bg-ink-800/60">
      <div
        className="col-span-7 sm:col-span-6 flex min-w-0 items-center gap-2"
        style={{ paddingLeft: `${depth * 20}px` }}
      >
        {username && (
          <button
            type="button"
            title={isFav ? 'Unpin target' : 'Pin to top'}
            aria-label={isFav ? `Unpin ${connection.name}` : `Pin ${connection.name}`}
            onClick={() =>
              toggleFavorite(username, {
                identifier,
                name: connection.name,
                protocol: connection.protocol,
              })
            }
            className={clsx(
              'rounded p-1 transition-colors shrink-0',
              isFav
                ? 'text-warn-400 hover:bg-ink-700/60'
                : 'text-ink-600 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-ink-200 hover:bg-ink-700/60',
            )}
          >
            <StarIcon className={clsx('w-3.5 h-3.5', isFav && 'fill-current')} />
          </button>
        )}

        <Link to={path} className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-ink-900 text-ink-300 border hairline transition-colors group-hover:border-avocado-500/40 group-hover:text-avocado-400">
            <ProtocolIcon protocol={connection.protocol} className="w-3.5 h-3.5" />
          </span>
          <div className="min-w-0">
            <div className="truncate text-[0.8125rem] font-medium text-ink-100 group-hover:text-ink-50">
              {connection.name}
            </div>
            {connection.lastActive && (
              <div className="sm:hidden text-[0.6875rem] text-ink-500">
                {formatRelative(connection.lastActive)}
              </div>
            )}
          </div>
        </Link>
      </div>

      <Link to={path} className="hidden sm:block sm:col-span-2 text-xs text-ink-400 truncate">
        {connection.lastActive ? formatRelative(connection.lastActive) : '—'}
      </Link>

      <Link to={path} className="hidden sm:block sm:col-span-2">
        {active > 0 ? (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-avocado-500/15 px-2 py-0.5 text-[0.6875rem] font-medium tabular-nums text-avocado-300 ring-1 ring-inset ring-avocado-500/30">
            <span className="h-1.5 w-1.5 rounded-full bg-avocado-400" />
            {active} active
          </span>
        ) : (
          <span className="text-xs text-ink-500">Ready</span>
        )}
      </Link>

      <div className="col-span-5 sm:col-span-2 flex items-center justify-end gap-1.5">
        {active > 0 && (
          <span className="sm:hidden h-2 w-2 rounded-full bg-avocado-400" title={`${active} active`} />
        )}
        <ProtocolBadge protocol={connection.protocol} />
        <a
          href={path}
          target="_blank"
          rel="noopener noreferrer"
          title="Open in new tab"
          aria-label={`Open ${connection.name} in new tab`}
          className="rounded p-1 text-ink-500 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-ink-700/70 hover:text-ink-100 transition-all"
        >
          <ExternalLinkIcon className="w-3.5 h-3.5" />
        </a>
        <Link to={path} aria-label={`Connect to ${connection.name}`} className="p-0.5">
          <ChevronRightIcon className="w-3.5 h-3.5 text-ink-600 transition-transform group-hover:translate-x-0.5 group-hover:text-avocado-400" />
        </Link>
      </div>
    </div>
  )
}

function GroupBranch({
  dataSource,
  node,
  depth,
  collapsed,
  forceExpand,
  onToggle,
  username,
  favoriteKeys,
}: {
  dataSource: string
  node: FilteredGroup
  depth: number
  collapsed: Record<string, boolean>
  forceExpand: boolean
  onToggle: (key: string) => void
  username: string
  favoriteKeys: Set<string>
}) {
  const key = `${dataSource}:${node.group.identifier}`
  const isOpen = forceExpand || !collapsed[key]
  const isBalancing = node.group.type === 'BALANCING'
  const hasChildren = node.connections.length > 0 || node.children.length > 0
  const active = node.group.activeConnections ?? 0

  return (
    <div>
      <div
        className="flex items-center justify-between gap-3 px-4 py-2 bg-ink-900/35 hover:bg-ink-800/45 transition-colors"
      >
        <div
          className="flex min-w-0 flex-1 items-center gap-2"
          style={{ paddingLeft: `${depth * 20}px` }}
        >
          {hasChildren ? (
            <button
              type="button"
              onClick={() => onToggle(key)}
              aria-expanded={isOpen}
              aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${node.group.name}`}
              className="rounded p-1 text-ink-400 hover:bg-ink-700/70 hover:text-ink-100"
            >
              <ChevronRightIcon className={clsx('w-3.5 h-3.5 transition-transform', isOpen && 'rotate-90')} />
            </button>
          ) : (
            <span className="w-5.5" />
          )}

          {isBalancing ? (
            <Link
              to={clientPath({
                id: node.group.identifier,
                type: ClientTypes.CONNECTION_GROUP,
                dataSource,
              })}
              className="group flex min-w-0 flex-1 items-center gap-2.5 py-0.5"
            >
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md proto-badge-balancing">
                <LayersIcon className="w-3.5 h-3.5" />
              </span>
              <span className="truncate text-[0.8125rem] font-medium text-ink-100 group-hover:text-avocado-300 transition-colors">
                {node.group.name}
              </span>
            </Link>
          ) : (
            <button
              type="button"
              onClick={() => onToggle(key)}
              className="flex min-w-0 flex-1 items-center gap-2 py-0.5 text-left"
            >
              <FolderIcon className="w-4 h-4 shrink-0 text-ink-400" />
              <span className="truncate text-[0.8125rem] font-semibold text-ink-200">{node.group.name}</span>
              <span className="font-mono text-[0.6875rem] tabular-nums text-ink-500">
                {node.connections.length + node.children.length}
              </span>
            </button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {active > 0 && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-avocado-500/15 px-2 py-0.5 text-[0.6875rem] font-medium tabular-nums text-avocado-300 ring-1 ring-inset ring-avocado-500/30">
              <span className="h-1.5 w-1.5 rounded-full bg-avocado-400" />
              {active} active
            </span>
          )}
          {isBalancing && (
            <Link
              to={clientPath({
                id: node.group.identifier,
                type: ClientTypes.CONNECTION_GROUP,
                dataSource,
              })}
              className="inline-flex items-center gap-2"
            >
              <ProtocolBadge protocol="balancing" />
              <span className="rounded-md bg-avocado-500/15 px-2.5 py-1 text-xs font-medium text-avocado-300 ring-1 ring-inset ring-avocado-500/30 hover:bg-avocado-500/25 transition-colors">
                Connect
              </span>
            </Link>
          )}
        </div>
      </div>

      {isOpen && hasChildren && (
        <div className="divide-y hairline border-t hairline">
          {node.connections.map((conn) => (
            <ConnectionRow
              key={`c-${conn.identifier}`}
              dataSource={dataSource}
              connection={conn}
              depth={depth + 1}
              username={username}
              favoriteKeys={favoriteKeys}
            />
          ))}
          {node.children.map((child) => (
            <GroupBranch
              key={`g-${child.group.identifier}`}
              dataSource={dataSource}
              node={child}
              depth={depth + 1}
              collapsed={collapsed}
              forceExpand={forceExpand}
              onToggle={onToggle}
              username={username}
              favoriteKeys={favoriteKeys}
            />
          ))}
        </div>
      )}
    </div>
  )
}

export type { DataSourceTree }
