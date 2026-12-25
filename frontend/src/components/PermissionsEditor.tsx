import { useState } from 'react'
import type { Connection, ConnectionGroup, SystemPermissionType } from '../api/types'
import { ChevronRightIcon, FolderIcon, LayersIcon, SearchIcon, ShareIcon } from './Icons'
import { ProtocolBadge, ProtocolIcon } from './ProtocolBadge'

const ALL_SYSTEM_PERMISSIONS: Array<{
  id: SystemPermissionType
  label: string
  description: string
}> = [
  { id: 'ADMINISTER', label: 'Administer system', description: 'Full administrative access to all resources' },
  { id: 'CREATE_USER', label: 'Create new users', description: 'Create user accounts' },
  { id: 'CREATE_USER_GROUP', label: 'Create new user groups', description: 'Create user groups' },
  { id: 'CREATE_CONNECTION', label: 'Create new connections', description: 'Create connections' },
  { id: 'CREATE_CONNECTION_GROUP', label: 'Create new connection groups', description: 'Create connection groups' },
  { id: 'CREATE_SHARING_PROFILE', label: 'Create new sharing profiles', description: 'Create sharing profiles' },
]

export interface PermissionSelection {
  system: Set<SystemPermissionType>
  connections: Set<string>
  connectionGroups: Set<string>
  sharingProfiles: Set<string>
}

interface PermissionsEditorProps {
  selection: PermissionSelection
  onChange: (next: PermissionSelection) => void
  connectionTree?: ConnectionGroup
  disabled?: boolean
  hideSystemPermissions?: boolean
}

export function PermissionsEditor({
  selection,
  onChange,
  connectionTree,
  disabled = false,
  hideSystemPermissions = false,
}: PermissionsEditorProps) {
  const [filter, setFilter] = useState('')

  const toggleSystem = (perm: SystemPermissionType) => {
    const next = new Set(selection.system)
    if (next.has(perm)) next.delete(perm)
    else next.add(perm)
    onChange({ ...selection, system: next })
  }

  const toggleSet = (key: 'connections' | 'connectionGroups' | 'sharingProfiles', id: string) => {
    const next = new Set(selection[key])
    if (next.has(id)) next.delete(id)
    else next.add(id)
    onChange({ ...selection, [key]: next })
  }

  return (
    <div className="space-y-6">
      {/* System permissions (hidden when unified under Custom RBAC Roles) */}
      {!hideSystemPermissions && (
        <section className="space-y-3">
          <h3 className="eyebrow">System permissions</h3>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {ALL_SYSTEM_PERMISSIONS.map((perm) => {
              const checked = selection.system.has(perm.id)
              return (
                <label
                  key={perm.id}
                  className="flex items-start gap-3 rounded-xl bg-ink-950/60 p-3 ring-1 ring-white/7 cursor-pointer hover:ring-white/14 transition-colors"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={disabled}
                    onChange={() => toggleSystem(perm.id)}
                    className="mt-0.5 h-4 w-4 rounded accent-avocado-500"
                  />
                  <div>
                    <div className="text-xs font-medium text-ink-100">{perm.label}</div>
                    <div className="text-[0.6875rem] text-ink-400">{perm.description}</div>
                  </div>
                </label>
              )
            })}
          </div>
        </section>
      )}

      {/* Connection / Group / Sharing Profile access */}
      {connectionTree && (
        <section className="space-y-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <h3 className="eyebrow">Connection access</h3>
            <div className="relative w-full sm:w-64">
              <SearchIcon className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-ink-400" />
              <input
                type="search"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filter connections…"
                className="field pl-8 py-1.5 text-xs"
              />
            </div>
          </div>

          <div className="rounded-xl bg-ink-950/60 ring-1 ring-white/7 divide-y hairline max-h-96 overflow-y-auto">
            {(connectionTree.childConnections ?? []).map((conn) => (
              <ConnectionPermRow
                key={`c-${conn.identifier}`}
                connection={conn}
                depth={0}
                filter={filter}
                selection={selection}
                disabled={disabled}
                onToggleConnection={(id) => toggleSet('connections', id)}
                onToggleSharing={(id) => toggleSet('sharingProfiles', id)}
              />
            ))}
            {(connectionTree.childConnectionGroups ?? []).map((grp) => (
              <GroupPermBranch
                key={`g-${grp.identifier}`}
                group={grp}
                depth={0}
                filter={filter}
                selection={selection}
                disabled={disabled}
                onToggleConnection={(id) => toggleSet('connections', id)}
                onToggleGroup={(id) => toggleSet('connectionGroups', id)}
                onToggleSharing={(id) => toggleSet('sharingProfiles', id)}
              />
            ))}
            {!(connectionTree.childConnections?.length || connectionTree.childConnectionGroups?.length) && (
              <div className="px-4 py-6 text-center text-xs text-ink-500">
                No connections exist in this data source yet.
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  )
}

function matchesFilter(text: string, filter: string): boolean {
  const q = filter.trim().toLowerCase()
  return !q || text.toLowerCase().includes(q)
}

function groupHasMatch(group: ConnectionGroup, filter: string): boolean {
  if (matchesFilter(group.name, filter)) return true
  for (const c of group.childConnections ?? []) {
    if (matchesFilter(c.name, filter)) return true
    if (c.sharingProfiles?.some((sp) => matchesFilter(sp.name, filter))) return true
  }
  return (group.childConnectionGroups ?? []).some((g) => groupHasMatch(g, filter))
}

function ConnectionPermRow({
  connection,
  depth,
  filter,
  selection,
  disabled,
  onToggleConnection,
  onToggleSharing,
}: {
  connection: Connection
  depth: number
  filter: string
  selection: PermissionSelection
  disabled: boolean
  onToggleConnection: (id: string) => void
  onToggleSharing: (id: string) => void
}) {
  const profiles = connection.sharingProfiles ?? []
  const selfMatch = matchesFilter(connection.name, filter)
  const matchingProfiles = profiles.filter((p) => selfMatch || matchesFilter(p.name, filter))
  if (!selfMatch && matchingProfiles.length === 0) return null

  return (
    <div>
      <label
        style={{ paddingLeft: `${14 + depth * 22}px` }}
        className="flex items-center justify-between gap-3 pr-4 py-2.5 hover:bg-ink-800/40 cursor-pointer"
      >
        <span className="flex items-center gap-2.5 min-w-0">
          <input
            type="checkbox"
            checked={selection.connections.has(connection.identifier)}
            disabled={disabled}
            onChange={() => onToggleConnection(connection.identifier)}
            className="h-4 w-4 rounded accent-avocado-500"
          />
          <ProtocolIcon protocol={connection.protocol} className="w-3.5 h-3.5 shrink-0 text-ink-400" />
          <span className="truncate text-xs font-medium text-ink-100">{connection.name}</span>
        </span>
        <ProtocolBadge protocol={connection.protocol} />
      </label>

      {matchingProfiles.map((sp) => (
        <label
          key={`sp-${sp.identifier}`}
          style={{ paddingLeft: `${38 + depth * 22}px` }}
          className="flex items-center justify-between gap-3 pr-4 py-2 bg-ink-900/35 hover:bg-ink-800/40 cursor-pointer border-t hairline"
        >
          <span className="flex items-center gap-2 min-w-0">
            <input
              type="checkbox"
              checked={selection.sharingProfiles.has(sp.identifier)}
              disabled={disabled}
              onChange={() => onToggleSharing(sp.identifier)}
              className="h-3.5 w-3.5 rounded accent-avocado-500"
            />
            <ShareIcon className="w-3.5 h-3.5 shrink-0 text-avocado-400" />
            <span className="truncate text-xs text-ink-300">{sp.name}</span>
          </span>
          <span className="text-[0.65rem] font-mono text-ink-500">Sharing profile</span>
        </label>
      ))}
    </div>
  )
}

function GroupPermBranch({
  group,
  depth,
  filter,
  selection,
  disabled,
  onToggleConnection,
  onToggleGroup,
  onToggleSharing,
}: {
  group: ConnectionGroup
  depth: number
  filter: string
  selection: PermissionSelection
  disabled: boolean
  onToggleConnection: (id: string) => void
  onToggleGroup: (id: string) => void
  onToggleSharing: (id: string) => void
}) {
  const [open, setOpen] = useState(true)
  if (!groupHasMatch(group, filter)) return null

  const isBalancing = group.type === 'BALANCING'

  return (
    <div>
      <div
        style={{ paddingLeft: `${10 + depth * 22}px` }}
        className="flex items-center justify-between gap-2 pr-4 py-2.5 bg-ink-800/20 hover:bg-ink-800/40"
      >
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            className="rounded p-0.5 text-ink-400 hover:text-ink-100"
          >
            <ChevronRightIcon className={`w-3.5 h-3.5 transition-transform ${open ? 'rotate-90' : ''}`} />
          </button>
          <input
            type="checkbox"
            checked={selection.connectionGroups.has(group.identifier)}
            disabled={disabled}
            onChange={() => onToggleGroup(group.identifier)}
            className="h-4 w-4 rounded accent-avocado-500"
          />
          {isBalancing ? (
            <LayersIcon className="w-3.5 h-3.5 shrink-0 text-amber-300" />
          ) : (
            <FolderIcon className="w-3.5 h-3.5 shrink-0 text-ink-400" />
          )}
          <span className="truncate text-xs font-medium text-ink-100">{group.name}</span>
        </div>
        {isBalancing && <ProtocolBadge protocol="balancing" />}
      </div>

      {open && (
        <div className="divide-y hairline border-t hairline">
          {(group.childConnections ?? []).map((conn) => (
            <ConnectionPermRow
              key={`c-${conn.identifier}`}
              connection={conn}
              depth={depth + 1}
              filter={matchesFilter(group.name, filter) ? '' : filter}
              selection={selection}
              disabled={disabled}
              onToggleConnection={onToggleConnection}
              onToggleSharing={onToggleSharing}
            />
          ))}
          {(group.childConnectionGroups ?? []).map((child) => (
            <GroupPermBranch
              key={`g-${child.identifier}`}
              group={child}
              depth={depth + 1}
              filter={matchesFilter(group.name, filter) ? '' : filter}
              selection={selection}
              disabled={disabled}
              onToggleConnection={onToggleConnection}
              onToggleGroup={onToggleGroup}
              onToggleSharing={onToggleSharing}
            />
          ))}
        </div>
      )}
    </div>
  )
}
