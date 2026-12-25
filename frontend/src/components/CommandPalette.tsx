import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { getAllConnectionTrees } from '../api/endpoints'
import type { ConnectionGroup } from '../api/types'
import { useSession } from '../auth/useAuth'
import { clientPath, ClientTypes } from '../lib/clientIdentifier'
import {
  ActivityIcon,
  ExternalLinkIcon,
  FileTextIcon,
  HistoryIcon,
  KeyIcon,
  LayersIcon,
  MonitorIcon,
  PaletteIcon,
  PlusIcon,
  SearchIcon,
  ServerIcon,
  ShieldIcon,
  SlidersIcon,
  UserIcon,
  UsersIcon,
} from './Icons'
import { ProtocolBadge, ProtocolIcon } from './ProtocolBadge'

interface PaletteItem {
  id: string
  group: 'Targets' | 'Navigation'
  title: string
  subtitle?: string
  protocol?: string
  href: string
  canOpenNewTab?: boolean
  icon?: typeof MonitorIcon
}

function collectTargets(
  dataSource: string,
  group: ConnectionGroup,
  trail: string[],
  out: PaletteItem[],
) {
  if (group.type === 'BALANCING') {
    out.push({
      id: `g:${dataSource}:${group.identifier}`,
      group: 'Targets',
      title: group.name,
      subtitle: trail.length ? trail.join(' / ') : 'Load-balancing pool',
      protocol: 'balancing',
      href: clientPath({
        id: group.identifier,
        type: ClientTypes.CONNECTION_GROUP,
        dataSource,
      }),
      canOpenNewTab: true,
    })
  }
  const nextTrail = group.name && group.name !== 'ROOT' ? [...trail, group.name] : trail
  for (const conn of group.childConnections ?? []) {
    out.push({
      id: `c:${dataSource}:${conn.identifier}`,
      group: 'Targets',
      title: conn.name,
      subtitle: nextTrail.length ? nextTrail.join(' / ') : dataSource,
      protocol: conn.protocol,
      href: clientPath({
        id: conn.identifier,
        type: ClientTypes.CONNECTION,
        dataSource,
      }),
      canOpenNewTab: true,
    })
  }
  for (const child of group.childConnectionGroups ?? []) {
    collectTargets(dataSource, child, nextTrail, out)
  }
}

export function CommandPalette({
  open,
  onClose,
  primaryDs,
  isAdmin,
  isSystemAdmin,
  canManageConnections,
  canCreateConnections,
  canManageUsers,
  canManageGroups,
  canManageRoles = false,
  canViewHistory,
  canViewAudit,
  canManageSecurity,
  canManageBranding,
  canManageIdentity,
  canManageVault,
  canManageTemplates,
}: {
  open: boolean
  onClose: () => void
  primaryDs: string
  isAdmin: boolean
  isSystemAdmin: boolean
  canManageConnections: boolean
  canCreateConnections: boolean
  canManageUsers: boolean
  canManageGroups: boolean
  canManageRoles?: boolean
  canViewHistory?: boolean
  canViewAudit?: boolean
  canManageSecurity?: boolean
  canManageBranding?: boolean
  canManageIdentity?: boolean
  canManageVault?: boolean
  canManageTemplates?: boolean
}) {
  const session = useSession()
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  const treesQuery = useQuery({
    queryKey: ['connection-trees', session.availableDataSources],
    queryFn: ({ signal }) => getAllConnectionTrees(session.availableDataSources, signal),
    enabled: open,
    staleTime: 15_000,
  })

  useEffect(() => {
    if (!open) return
    window.requestAnimationFrame(() => inputRef.current?.focus())
  }, [open])

  const encodedDs = encodeURIComponent(primaryDs)

  const allItems = useMemo<PaletteItem[]>(() => {
    const targets: PaletteItem[] = []
    for (const tree of treesQuery.data ?? []) {
      collectTargets(tree.dataSource, tree.root, [], targets)
    }

    const nav: PaletteItem[] = [
      { id: 'nav-home', group: 'Navigation', title: 'Connections Directory', subtitle: 'Access', href: '/', icon: MonitorIcon },
      { id: 'nav-sessions', group: 'Navigation', title: 'Active Sessions', subtitle: 'Access', href: '/sessions', icon: ActivityIcon },
      ...(canCreateConnections
        ? [
            {
              id: 'nav-new-conn',
              group: 'Navigation' as const,
              title: 'New Connection',
              subtitle: 'Quick setup',
              href: `/manage/${encodedDs}/connections/new`,
              icon: PlusIcon,
            },
          ]
        : []),
      ...(canManageVault ?? canCreateConnections
        ? [
            {
              id: 'nav-credentials',
              group: 'Navigation' as const,
              title: 'Shared Accounts',
              subtitle: 'Central login vault',
              href: `/settings/${encodedDs}/credentials`,
              icon: KeyIcon,
            },
          ]
        : []),
      ...(canManageConnections
        ? [
            {
              id: 'nav-conn-inv',
              group: 'Navigation' as const,
              title: 'Connections Inventory',
              subtitle: 'Administration',
              href: `/settings/${encodedDs}/connections`,
              icon: ServerIcon,
            },
          ]
        : []),
      ...(canManageTemplates ?? canManageConnections
        ? [
            {
              id: 'nav-templates',
              group: 'Navigation' as const,
              title: 'Connection Templates',
              subtitle: 'Administration',
              href: `/settings/${encodedDs}/templates`,
              icon: LayersIcon,
            },
          ]
        : []),
      ...(canViewHistory ?? isAdmin
        ? [
            {
              id: 'nav-history',
              group: 'Navigation' as const,
              title: 'Session History & Recordings',
              subtitle: 'Administration',
              href: `/settings/${encodedDs}/history`,
              icon: HistoryIcon,
            },
          ]
        : []),
      ...(canViewAudit ?? isSystemAdmin
        ? [
            {
              id: 'nav-audit',
              group: 'Navigation' as const,
              title: 'Governance Audit Log',
              subtitle: 'Administration',
              href: `/settings/${encodedDs}/audit`,
              icon: FileTextIcon,
            },
          ]
        : []),
      ...(canManageSecurity ?? isSystemAdmin
        ? [
            {
              id: 'nav-security',
              group: 'Navigation' as const,
              title: 'Security & Watermark Policy',
              subtitle: 'Governance',
              href: '/settings/security',
              icon: ShieldIcon,
            },
          ]
        : []),
      ...(canManageIdentity ?? isSystemAdmin
        ? [
            {
              id: 'nav-identity',
              group: 'Navigation' as const,
              title: 'Identity & SSO',
              subtitle: 'Governance',
              href: '/settings/identity',
              icon: UsersIcon,
            },
          ]
        : []),
      ...(canManageBranding ?? isSystemAdmin
        ? [
            {
              id: 'nav-branding',
              group: 'Navigation' as const,
              title: 'Branding & Theme',
              subtitle: 'Governance',
              href: '/settings/branding',
              icon: PaletteIcon,
            },
          ]
        : []),
      ...(canManageUsers
        ? [
            {
              id: 'nav-users',
              group: 'Navigation' as const,
              title: 'Users',
              subtitle: 'Administration',
              href: `/settings/${encodedDs}/users`,
              icon: UserIcon,
            },
          ]
        : []),
      ...(canManageRoles
        ? [
            {
              id: 'nav-roles',
              group: 'Navigation' as const,
              title: 'Roles & Permissions',
              subtitle: 'Administration',
              href: `/settings/${encodedDs}/roles`,
              icon: ShieldIcon,
            },
          ]
        : []),
      ...(canManageGroups
        ? [
            {
              id: 'nav-groups',
              group: 'Navigation' as const,
              title: 'User Groups',
              subtitle: 'Administration',
              href: `/settings/${encodedDs}/userGroups`,
              icon: UsersIcon,
            },
          ]
        : []),
      { id: 'nav-prefs', group: 'Navigation', title: 'Preferences', subtitle: 'Configuration', href: '/settings/preferences', icon: SlidersIcon },
    ]

    return [...targets, ...nav]
  }, [
    treesQuery.data,
    encodedDs,
    isAdmin,
    isSystemAdmin,
    canManageConnections,
    canCreateConnections,
    canManageUsers,
    canManageGroups,
    canManageRoles,
    canViewHistory,
    canViewAudit,
    canManageSecurity,
    canManageBranding,
    canManageIdentity,
    canManageVault,
    canManageTemplates,
  ])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return allItems.slice(0, 14)
    return allItems
      .filter(
        (item) =>
          item.title.toLowerCase().includes(q) ||
          (item.subtitle ?? '').toLowerCase().includes(q) ||
          (item.protocol ?? '').toLowerCase().includes(q),
      )
      .slice(0, 16)
  }, [allItems, query])

  const clampedIndex = Math.min(activeIndex, Math.max(0, filtered.length - 1))

  const handleClose = () => {
    setQuery('')
    setActiveIndex(0)
    onClose()
  }

  const selectItem = (item: PaletteItem, newTab = false) => {
    handleClose()
    if (newTab && item.canOpenNewTab) {
      window.open(item.href, '_blank', 'noopener,noreferrer')
    } else {
      navigate(item.href)
    }
  }

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/65 px-4 pt-[12vh] backdrop-blur-xs animate-[fade-in_120ms_ease-out]"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          handleClose()
        } else if (e.key === 'ArrowDown') {
          e.preventDefault()
          setActiveIndex((i) => Math.min(filtered.length - 1, i + 1))
        } else if (e.key === 'ArrowUp') {
          e.preventDefault()
          setActiveIndex((i) => Math.max(0, i - 1))
        } else if (e.key === 'Enter' && filtered[clampedIndex]) {
          e.preventDefault()
          selectItem(filtered[clampedIndex], e.shiftKey || e.metaKey || e.ctrlKey)
        }
      }}
    >
      <div
        role="dialog"
        aria-label="Quick connect and command palette"
        className="surface-float w-full max-w-xl overflow-hidden animate-[rise-in_150ms_ease-out]"
      >
        <div className="flex items-center gap-3 border-b hairline px-4 py-3">
          <SearchIcon className="w-4 h-4 shrink-0 text-ink-400" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setActiveIndex(0)
            }}
            placeholder="Quick connect to a host, or jump to a section…"
            className="w-full bg-transparent text-sm text-ink-50 placeholder:text-ink-500 outline-none"
          />
          <kbd className="kbd">ESC</kbd>
        </div>

        <div className="max-h-80 overflow-y-auto p-1.5">
          {filtered.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-ink-400">
              No targets or pages match “{query}”.
            </div>
          ) : (
            filtered.map((item, idx) => {
              const isSelected = idx === clampedIndex
              const NavIcon = item.icon
              return (
                <div
                  key={item.id}
                  onMouseEnter={() => setActiveIndex(idx)}
                  className={clsx(
                    'flex items-center justify-between gap-2 rounded-lg px-3 py-2 cursor-pointer transition-colors',
                    isSelected ? 'bg-avocado-500/14 text-ink-50' : 'text-ink-200 hover:bg-ink-800/60',
                  )}
                  onClick={() => selectItem(item)}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-ink-900 text-ink-300 border hairline">
                      {item.protocol ? (
                        <ProtocolIcon protocol={item.protocol} className="w-3.5 h-3.5" />
                      ) : NavIcon ? (
                        <NavIcon className="w-3.5 h-3.5" />
                      ) : null}
                    </span>
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium">{item.title}</div>
                      {item.subtitle && (
                        <div className="truncate text-[0.6875rem] text-ink-400">{item.subtitle}</div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {item.protocol && <ProtocolBadge protocol={item.protocol} />}
                    {item.canOpenNewTab && (
                      <button
                        type="button"
                        title="Open in new tab (Shift+Enter)"
                        onClick={(e) => {
                          e.stopPropagation()
                          selectItem(item, true)
                        }}
                        className="rounded p-1 text-ink-400 hover:bg-ink-700 hover:text-ink-100"
                      >
                        <ExternalLinkIcon className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              )
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t hairline bg-ink-950/60 px-4 py-2 text-[0.6875rem] text-ink-500">
          <div className="flex items-center gap-3">
            <span><kbd className="kbd mr-1">↑↓</kbd> Navigate</span>
            <span><kbd className="kbd mr-1">↵</kbd> Open</span>
            <span className="hidden sm:inline"><kbd className="kbd mr-1">⇧↵</kbd> New tab</span>
          </div>
          <span>Quick Connect</span>
        </div>
      </div>
    </div>
  )
}
