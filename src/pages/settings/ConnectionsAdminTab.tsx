import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { getConnectionTree } from '../../api/endpoints'
import type { Connection, ConnectionGroup, Permissions } from '../../api/types'
import {
  ChevronRightIcon,
  CopyIcon,
  EditIcon,
  FolderIcon,
  LayersIcon,
  PlusIcon,
  SearchIcon,
  ShareIcon,
  UploadIcon,
} from '../../components/Icons'
import { ProtocolBadge, ProtocolIcon } from '../../components/ProtocolBadge'

export function ConnectionsAdminTab({
  dataSource,
  permissions,
}: {
  dataSource: string
  permissions?: Permissions
}) {
  const [search, setSearch] = useState('')
  const treeQuery = useQuery({
    queryKey: ['admin-connection-tree', dataSource],
    queryFn: ({ signal }) => getConnectionTree(dataSource, signal),
  })

  const sys = new Set(permissions?.systemPermissions ?? [])
  const canCreateConn = sys.has('ADMINISTER') || sys.has('CREATE_CONNECTION')
  const canCreateGroup = sys.has('ADMINISTER') || sys.has('CREATE_CONNECTION_GROUP')
  const canCreateShare = sys.has('ADMINISTER') || sys.has('CREATE_SHARING_PROFILE')

  const root = treeQuery.data

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 max-w-md">
          <SearchIcon className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter connections, groups, sharing profiles…"
            className="field pl-9 py-2 text-sm"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canCreateConn && (
            <Link
              to={`/manage/${encodeURIComponent(dataSource)}/connections/new`}
              className="inline-flex items-center gap-1.5 rounded-xl bg-avocado-500 px-3.5 py-2 text-xs font-semibold text-ink-950 hover:bg-avocado-400 transition-colors"
            >
              <PlusIcon className="w-3.5 h-3.5" />
              New connection
            </Link>
          )}
          {canCreateConn && (
            <Link
              to={`/settings/${encodeURIComponent(dataSource)}/templates`}
              className="inline-flex items-center gap-1.5 rounded-xl bg-ink-850 px-3.5 py-2 text-xs font-medium text-avocado-300 ring-1 ring-avocado-500/30 hover:bg-ink-800"
            >
              <LayersIcon className="w-3.5 h-3.5" />
              From template
            </Link>
          )}
          {canCreateGroup && (
            <Link
              to={`/manage/${encodeURIComponent(dataSource)}/connectionGroups/new`}
              className="inline-flex items-center gap-1.5 rounded-xl bg-ink-850 px-3.5 py-2 text-xs font-medium text-ink-100 ring-1 ring-white/8 hover:bg-ink-800"
            >
              <FolderIcon className="w-3.5 h-3.5 text-ink-400" />
              New group
            </Link>
          )}
          {canCreateConn && (
            <Link
              to={`/import/${encodeURIComponent(dataSource)}/connection`}
              className="inline-flex items-center gap-1.5 rounded-xl bg-ink-850 px-3.5 py-2 text-xs font-medium text-ink-100 ring-1 ring-white/8 hover:bg-ink-800"
            >
              <UploadIcon className="w-3.5 h-3.5 text-ink-400" />
              Import
            </Link>
          )}
        </div>
      </div>

      {treeQuery.isLoading ? (
        <div className="surface p-6 ring-1 ring-white/7 space-y-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-10 rounded-lg bg-ink-800 animate-[pulse-soft_1.5s_ease-in-out_infinite]" />
          ))}
        </div>
      ) : !root || (!(root.childConnections?.length) && !(root.childConnectionGroups?.length)) ? (
        <div className="surface px-6 py-12 text-center ring-1 ring-white/7">
          <p className="text-sm font-medium text-ink-200">No connections configured yet</p>
          <p className="mt-1 text-xs text-ink-400">
            Create a connection, organize into groups, or bulk import from CSV/JSON/YAML.
          </p>
        </div>
      ) : (
        <div className="surface overflow-hidden ring-1 ring-white/7 divide-y hairline">
          {(root.childConnections ?? []).map((conn) => (
            <AdminConnRow
              key={`c-${conn.identifier}`}
              dataSource={dataSource}
              connection={conn}
              depth={0}
              search={search}
              canCreateConn={canCreateConn}
              canCreateShare={canCreateShare}
            />
          ))}
          {(root.childConnectionGroups ?? []).map((grp) => (
            <AdminGroupRow
              key={`g-${grp.identifier}`}
              dataSource={dataSource}
              group={grp}
              depth={0}
              search={search}
              canCreateConn={canCreateConn}
              canCreateShare={canCreateShare}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function matches(text: string, q: string) {
  const s = q.trim().toLowerCase()
  return !s || text.toLowerCase().includes(s)
}

function groupMatches(g: ConnectionGroup, q: string): boolean {
  if (matches(g.name, q)) return true
  for (const c of g.childConnections ?? []) {
    if (matches(c.name, q) || matches(c.protocol, q)) return true
    if (c.sharingProfiles?.some((sp) => matches(sp.name, q))) return true
  }
  return (g.childConnectionGroups ?? []).some((child) => groupMatches(child, q))
}

function AdminConnRow({
  dataSource,
  connection,
  depth,
  search,
  canCreateConn,
  canCreateShare,
}: {
  dataSource: string
  connection: Connection
  depth: number
  search: string
  canCreateConn: boolean
  canCreateShare: boolean
}) {
  const profiles = connection.sharingProfiles ?? []
  const selfOk = matches(connection.name, search) || matches(connection.protocol, search)
  const matchingProfiles = profiles.filter((p) => selfOk || matches(p.name, search))
  if (!selfOk && matchingProfiles.length === 0) return null

  const ds = encodeURIComponent(dataSource)

  return (
    <div>
      <div
        style={{ paddingLeft: `${16 + depth * 22}px` }}
        className="flex items-center justify-between gap-3 pr-4 py-3 hover:bg-ink-800/50 transition-colors"
      >
        <Link
          to={`/manage/${ds}/connections/${encodeURIComponent(connection.identifier)}`}
          className="flex min-w-0 flex-1 items-center gap-3 group"
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-ink-800 text-ink-300 ring-1 ring-white/7 group-hover:text-avocado-300">
            <ProtocolIcon protocol={connection.protocol} className="w-4 h-4" />
          </span>
          <span className="truncate text-sm font-medium text-ink-100 group-hover:text-avocado-300">
            {connection.name}
          </span>
          <ProtocolBadge protocol={connection.protocol} />
        </Link>

        <div className="flex shrink-0 items-center gap-1.5">
          {canCreateShare && (
            <Link
              to={`/manage/${ds}/sharingProfiles/new?parent=${encodeURIComponent(connection.identifier)}`}
              title="Add sharing profile"
              className="inline-flex items-center gap-1 rounded-lg bg-ink-800 px-2 py-1 text-[0.6875rem] text-ink-300 hover:bg-ink-700 hover:text-ink-100"
            >
              <ShareIcon className="w-3 h-3" />
              <span className="hidden sm:inline">Share profile</span>
            </Link>
          )}
          {canCreateConn && (
            <Link
              to={`/manage/${ds}/connections/new?clone=${encodeURIComponent(connection.identifier)}`}
              title="Clone connection"
              className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-100"
            >
              <CopyIcon className="w-3.5 h-3.5" />
            </Link>
          )}
          <Link
            to={`/manage/${ds}/connections/${encodeURIComponent(connection.identifier)}`}
            title="Edit connection"
            className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-800 hover:text-avocado-300"
          >
            <EditIcon className="w-3.5 h-3.5" />
          </Link>
        </div>
      </div>

      {matchingProfiles.map((sp) => (
        <div
          key={`sp-${sp.identifier}`}
          style={{ paddingLeft: `${44 + depth * 22}px` }}
          className="flex items-center justify-between gap-3 pr-4 py-2 border-t hairline bg-ink-900/35 hover:bg-ink-800/40"
        >
          <Link
            to={`/manage/${ds}/sharingProfiles/${encodeURIComponent(sp.identifier)}`}
            className="flex min-w-0 flex-1 items-center gap-2 text-xs text-ink-300 hover:text-avocado-300"
          >
            <ShareIcon className="w-3.5 h-3.5 shrink-0 text-avocado-400" />
            <span className="truncate">{sp.name}</span>
          </Link>
          <Link
            to={`/manage/${ds}/sharingProfiles/${encodeURIComponent(sp.identifier)}`}
            className="rounded-lg p-1 text-ink-400 hover:bg-ink-800 hover:text-avocado-300"
          >
            <EditIcon className="w-3.5 h-3.5" />
          </Link>
        </div>
      ))}
    </div>
  )
}

function AdminGroupRow({
  dataSource,
  group,
  depth,
  search,
  canCreateConn,
  canCreateShare,
}: {
  dataSource: string
  group: ConnectionGroup
  depth: number
  search: string
  canCreateConn: boolean
  canCreateShare: boolean
}) {
  const [open, setOpen] = useState(true)
  if (!groupMatches(group, search)) return null

  const ds = encodeURIComponent(dataSource)
  const isBalancing = group.type === 'BALANCING'

  return (
    <div>
      <div
        style={{ paddingLeft: `${12 + depth * 22}px` }}
        className="flex items-center justify-between gap-3 pr-4 py-2.5 bg-ink-800/25 hover:bg-ink-800/50 transition-colors"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            className="rounded p-1 text-ink-400 hover:bg-ink-700 hover:text-ink-100"
          >
            <ChevronRightIcon className={`w-3.5 h-3.5 transition-transform ${open ? 'rotate-90' : ''}`} />
          </button>
          <Link
            to={`/manage/${ds}/connectionGroups/${encodeURIComponent(group.identifier)}`}
            className="flex min-w-0 flex-1 items-center gap-2.5 group"
          >
            {isBalancing ? (
              <LayersIcon className="w-4 h-4 shrink-0 text-amber-300" />
            ) : (
              <FolderIcon className="w-4 h-4 shrink-0 text-ink-400" />
            )}
            <span className="truncate text-sm font-medium text-ink-100 group-hover:text-avocado-300">
              {group.name}
            </span>
            {isBalancing && <ProtocolBadge protocol="balancing" />}
          </Link>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {canCreateConn && (
            <Link
              to={`/manage/${ds}/connections/new?parent=${encodeURIComponent(group.identifier)}`}
              title="Add connection in group"
              className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-100"
            >
              <PlusIcon className="w-3.5 h-3.5" />
            </Link>
          )}
          <Link
            to={`/manage/${ds}/connectionGroups/${encodeURIComponent(group.identifier)}`}
            title="Edit group"
            className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-800 hover:text-avocado-300"
          >
            <EditIcon className="w-3.5 h-3.5" />
          </Link>
        </div>
      </div>

      {open && (
        <div className="divide-y hairline border-t hairline">
          {(group.childConnections ?? []).map((conn) => (
            <AdminConnRow
              key={`c-${conn.identifier}`}
              dataSource={dataSource}
              connection={conn}
              depth={depth + 1}
              search={matches(group.name, search) ? '' : search}
              canCreateConn={canCreateConn}
              canCreateShare={canCreateShare}
            />
          ))}
          {(group.childConnectionGroups ?? []).map((child) => (
            <AdminGroupRow
              key={`g-${child.identifier}`}
              dataSource={dataSource}
              group={child}
              depth={depth + 1}
              search={matches(group.name, search) ? '' : search}
              canCreateConn={canCreateConn}
              canCreateShare={canCreateShare}
            />
          ))}
        </div>
      )}
    </div>
  )
}
