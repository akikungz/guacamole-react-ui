import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { getAllConnectionTrees } from '../api/endpoints'
import type { Connection, ConnectionGroup, DataSourceTree } from '../api/types'
import { useSession } from '../auth/useAuth'
import { AppShell } from '../components/AppShell'
import {
  AlertTriangleIcon,
  ChevronRightIcon,
  FolderIcon,
  LayersIcon,
  RefreshIcon,
  SearchIcon,
  XIcon,
} from '../components/Icons'
import { ProtocolBadge, ProtocolIcon } from '../components/ProtocolBadge'
import { clientPath, ClientTypes } from '../lib/clientIdentifier'
import { formatRelative, protocolLabel } from '../lib/format'
import { usePreferences } from '../lib/preferences'
import { removeRecent, useRecentConnections } from '../lib/recentConnections'

interface FilteredGroup {
  group: ConnectionGroup
  connections: Connection[]
  children: FilteredGroup[]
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

function collectProtocols(group: ConnectionGroup, acc: Set<string>) {
  if (group.type === 'BALANCING') acc.add('balancing')
  for (const c of group.childConnections ?? []) acc.add(c.protocol.toLowerCase())
  for (const g of group.childConnectionGroups ?? []) collectProtocols(g, acc)
}

function countEntries(node: FilteredGroup): number {
  let n = node.connections.length
  if (node.group.type === 'BALANCING') n += 1
  for (const child of node.children) n += countEntries(child)
  return n
}

export function HomePage() {
  const session = useSession()
  const prefs = usePreferences()
  const recents = useRecentConnections(session.username)
  const [search, setSearch] = useState('')
  const [protocolFilter, setProtocolFilter] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    document.title = 'Connections · Guacamole'
  }, [])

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

  const availableProtocols = useMemo(() => {
    const set = new Set<string>()
    for (const tree of trees) collectProtocols(tree.root, set)
    return Array.from(set).sort()
  }, [trees])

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

  const showMultipleDataSources = trees.filter((t) => hasContent(t.root)).length > 1

  return (
    <AppShell>
      <div className="space-y-8 animate-[fade-in_200ms_ease-out]">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-ink-50">Connections</h1>
            <p className="mt-1 text-sm text-ink-400">
              Select a host or balancing pool to open a remote session.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void refetch()}
            disabled={isFetching}
            className="inline-flex items-center gap-2 self-start sm:self-auto rounded-xl bg-ink-850 px-3.5 py-2 text-xs font-medium text-ink-200 ring-1 ring-white/8 transition-colors hover:bg-ink-800 hover:text-ink-50 disabled:opacity-50"
          >
            <RefreshIcon className={clsx('w-3.5 h-3.5', isFetching && 'animate-spin')} />
            Refresh
          </button>
        </div>

        {/* Recent connections */}
        {prefs.showRecentConnections && recents.length > 0 && !search && !protocolFilter && (
          <section aria-labelledby="recent-heading">
            <div className="mb-3 flex items-center justify-between">
              <h2 id="recent-heading" className="eyebrow">
                Recent connections
              </h2>
              <span className="text-xs text-ink-500">{recents.length} saved locally</span>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {recents.slice(0, prefs.numberOfRecentConnections).map((item) => (
                <div
                  key={item.key}
                  className="group relative surface overflow-hidden ring-1 ring-white/7 transition-all hover:ring-avocado-500/40"
                >
                  <Link
                    to={clientPath(item.identifier)}
                    className="block focus-visible:outline-none"
                  >
                    <div className="relative h-28 w-full overflow-hidden bg-ink-950 border-b hairline flex items-center justify-center">
                      {item.thumbnail ? (
                        <img
                          src={item.thumbnail}
                          alt=""
                          className="h-full w-full object-cover object-top transition-transform duration-300 group-hover:scale-[1.03]"
                        />
                      ) : (
                        <ProtocolIcon
                          protocol={item.protocol}
                          className="w-8 h-8 text-ink-600 transition-colors group-hover:text-avocado-400"
                        />
                      )}
                      <div className="absolute inset-0 bg-gradient-to-t from-ink-950/70 via-transparent to-transparent" />
                      <ProtocolBadge
                        protocol={item.protocol}
                        className="absolute bottom-2 left-2.5"
                      />
                    </div>
                    <div className="px-3.5 py-2.5">
                      <div className="truncate text-sm font-medium text-ink-100 group-hover:text-ink-50">
                        {item.name}
                      </div>
                      <div className="mt-0.5 text-xs text-ink-400">
                        {formatRelative(item.lastUsed)}
                      </div>
                    </div>
                  </Link>
                  <button
                    type="button"
                    aria-label={`Remove ${item.name} from recent`}
                    onClick={() => removeRecent(session.username, item.key)}
                    className="absolute top-2 right-2 rounded-lg bg-ink-950/75 p-1 text-ink-400 opacity-0 backdrop-blur-sm transition-opacity hover:text-ink-100 group-hover:opacity-100 focus-visible:opacity-100"
                  >
                    <XIcon className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Search & protocol filter bar */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1 max-w-md">
            <SearchIcon className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-400" />
            <input
              ref={searchRef}
              id="connection-search"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter connections… (press /)"
              aria-label="Filter connections"
              className="field pl-10 pr-9 py-2 text-sm"
            />
            {search && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-ink-400 hover:text-ink-100"
              >
                <XIcon className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {availableProtocols.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by protocol">
              <FilterChip active={protocolFilter === null} onClick={() => setProtocolFilter(null)}>
                All
              </FilterChip>
              {availableProtocols.map((p) => (
                <FilterChip
                  key={p}
                  active={protocolFilter === p}
                  onClick={() => setProtocolFilter((cur) => (cur === p ? null : p))}
                >
                  {p === 'balancing' ? 'Pools' : protocolLabel(p)}
                </FilterChip>
              ))}
            </div>
          )}
        </div>

        {/* All connections tree */}
        <section aria-labelledby="all-connections-heading">
          <div className="mb-3 flex items-center justify-between">
            <h2 id="all-connections-heading" className="eyebrow">
              All connections
            </h2>
            {!isLoading && !isError && (
              <span className="text-xs text-ink-500">
                {totalVisible} {totalVisible === 1 ? 'target' : 'targets'}
              </span>
            )}
          </div>

          {isLoading ? (
            <div className="surface divide-y hairline ring-1 ring-white/7">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="flex items-center justify-between px-4 py-3.5">
                  <div className="flex items-center gap-3">
                    <div className="h-8 w-8 rounded-lg bg-ink-800 animate-[pulse-soft_1.5s_ease-in-out_infinite]" />
                    <div className="h-4 w-44 rounded bg-ink-800 animate-[pulse-soft_1.5s_ease-in-out_infinite]" />
                  </div>
                  <div className="h-5 w-14 rounded-md bg-ink-800 animate-[pulse-soft_1.5s_ease-in-out_infinite]" />
                </div>
              ))}
            </div>
          ) : isError ? (
            <div className="surface p-6 ring-1 ring-danger-500/25 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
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
                className="rounded-xl bg-ink-800 px-3.5 py-2 text-xs font-medium text-ink-100 ring-1 ring-white/10 hover:bg-ink-700"
              >
                Try again
              </button>
            </div>
          ) : filteredTrees.length === 0 ? (
            <div className="surface px-6 py-12 text-center ring-1 ring-white/7">
              <p className="text-sm font-medium text-ink-200">
                {search || protocolFilter ? 'No connections match your filter.' : 'No connections available.'}
              </p>
              <p className="mt-1 text-xs text-ink-400">
                {search || protocolFilter
                  ? 'Try clearing the search query or protocol filter.'
                  : 'Ask your Guacamole administrator to grant access to a connection.'}
              </p>
              {(search || protocolFilter) && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch('')
                    setProtocolFilter(null)
                  }}
                  className="mt-4 rounded-xl bg-ink-800 px-3.5 py-1.5 text-xs font-medium text-ink-200 ring-1 ring-white/10 hover:bg-ink-700"
                >
                  Clear filters
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {filteredTrees.map(({ dataSource, tree }) => (
                <div key={dataSource} className="surface overflow-hidden ring-1 ring-white/7">
                  {showMultipleDataSources && (
                    <div className="border-b hairline bg-ink-800/40 px-4 py-2 font-mono text-[0.6875rem] uppercase tracking-wider text-ink-400">
                      {dataSource}
                    </div>
                  )}
                  <div className="divide-y hairline">
                    {tree.connections.map((conn) => (
                      <ConnectionRow key={`c-${conn.identifier}`} dataSource={dataSource} connection={conn} depth={0} />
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
  children,
}: {
  active: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={clsx(
        'rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors',
        active
          ? 'bg-avocado-500/20 text-avocado-300 ring-1 ring-avocado-500/40'
          : 'bg-ink-850 text-ink-300 ring-1 ring-white/7 hover:bg-ink-800 hover:text-ink-100',
      )}
    >
      {children}
    </button>
  )
}

function ConnectionRow({
  dataSource,
  connection,
  depth,
}: {
  dataSource: string
  connection: Connection
  depth: number
}) {
  const path = clientPath({
    id: connection.identifier,
    type: ClientTypes.CONNECTION,
    dataSource,
  })
  const active = connection.activeConnections ?? 0

  return (
    <Link
      to={path}
      style={{ paddingLeft: `${16 + depth * 24}px` }}
      className="group flex items-center justify-between gap-4 pr-4 py-3 transition-colors hover:bg-ink-800/75"
    >
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-ink-800 text-ink-300 ring-1 ring-white/7 transition-colors group-hover:bg-avocado-900/80 group-hover:text-avocado-300 group-hover:ring-avocado-600/40">
          <ProtocolIcon protocol={connection.protocol} className="w-4 h-4" />
        </span>
        <div className="min-w-0">
          <div className="truncate text-sm font-medium text-ink-100 group-hover:text-ink-50">
            {connection.name}
          </div>
          {connection.lastActive ? (
            <div className="text-xs text-ink-500">Last active {formatRelative(connection.lastActive)}</div>
          ) : null}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-3">
        {active > 0 && (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-avocado-900/70 px-2 py-0.5 text-[0.6875rem] font-medium text-avocado-300 ring-1 ring-avocado-600/40">
            <span className="h-1.5 w-1.5 rounded-full bg-avocado-400" />
            {active} active
          </span>
        )}
        <ProtocolBadge protocol={connection.protocol} />
        <ChevronRightIcon className="w-4 h-4 text-ink-600 transition-transform group-hover:translate-x-0.5 group-hover:text-ink-300" />
      </div>
    </Link>
  )
}

function GroupBranch({
  dataSource,
  node,
  depth,
  collapsed,
  forceExpand,
  onToggle,
}: {
  dataSource: string
  node: FilteredGroup
  depth: number
  collapsed: Record<string, boolean>
  forceExpand: boolean
  onToggle: (key: string) => void
}) {
  const key = `${dataSource}:${node.group.identifier}`
  const isOpen = forceExpand || !collapsed[key]
  const isBalancing = node.group.type === 'BALANCING'
  const hasChildren = node.connections.length > 0 || node.children.length > 0
  const active = node.group.activeConnections ?? 0

  return (
    <div>
      <div
        style={{ paddingLeft: `${12 + depth * 24}px` }}
        className="flex items-center justify-between gap-3 pr-4 py-2.5 bg-ink-800/25 hover:bg-ink-800/55 transition-colors"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {hasChildren ? (
            <button
              type="button"
              onClick={() => onToggle(key)}
              aria-expanded={isOpen}
              aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${node.group.name}`}
              className="rounded-md p-1 text-ink-400 hover:bg-ink-700/70 hover:text-ink-100"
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
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-amber-950/70 text-amber-300 ring-1 ring-amber-400/25">
                <LayersIcon className="w-3.5 h-3.5" />
              </span>
              <span className="truncate text-sm font-medium text-ink-100 group-hover:text-avocado-300 transition-colors">
                {node.group.name}
              </span>
            </Link>
          ) : (
            <button
              type="button"
              onClick={() => onToggle(key)}
              className="flex min-w-0 flex-1 items-center gap-2.5 py-0.5 text-left"
            >
              <FolderIcon className="w-4 h-4 shrink-0 text-ink-400" />
              <span className="truncate text-sm font-medium text-ink-200">{node.group.name}</span>
              <span className="text-xs text-ink-500">({node.connections.length + node.children.length})</span>
            </button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          {active > 0 && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-avocado-900/70 px-2 py-0.5 text-[0.6875rem] font-medium text-avocado-300 ring-1 ring-avocado-600/40">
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
              <span className="rounded-lg bg-avocado-500/15 px-2.5 py-1 text-xs font-medium text-avocado-300 ring-1 ring-avocado-500/30 hover:bg-avocado-500/25 transition-colors">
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
            />
          ))}
        </div>
      )}
    </div>
  )
}

export type { DataSourceTree }
