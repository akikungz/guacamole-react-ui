import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, NavLink, useLocation } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { fetchCustomApiCapabilities } from '../api/customApi'
import {
  changePassword,
  getActiveConnections,
  getEffectivePermissions,
} from '../api/endpoints'
import { GuacamoleApiError } from '../api/http'
import { useAuth, useSession } from '../auth/useAuth'
import { canAdminDataSource } from '../lib/adminHelpers'
import { updateBranding, useBranding } from '../lib/branding'
import { initials } from '../lib/format'
import { BASTION_PERMISSIONS, hasAnyPermission, hasPermission } from '../lib/rbac'
import { BrandMark } from './Brand'
import { CommandPalette } from './CommandPalette'
import {
  ActivityIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  DatabaseIcon,
  FileTextIcon,
  HistoryIcon,
  KeyIcon,
  LayersIcon,
  LogOutIcon,
  MenuIcon,
  MonitorIcon,
  MoonIcon,
  PaletteIcon,
  PanelLeftIcon,
  SearchIcon,
  ServerIcon,
  SettingsIcon,
  ShieldIcon,
  SlidersIcon,
  SunIcon,
  UserIcon,
  UsersIcon,
  XIcon,
} from './Icons'

const SIDEBAR_STORAGE_KEY = 'GUAC_SIDEBAR_COLLAPSED'

function readSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

interface NavItem {
  to: string
  label: string
  icon: typeof MonitorIcon
  end?: boolean
  badge?: number
  matchPrefix?: string
}

function getBreadcrumbs(pathname: string): Array<{ label: string; to?: string }> {
  if (pathname === '/' || pathname === '') {
    return [{ label: 'Access' }, { label: 'Connections' }]
  }
  if (pathname.startsWith('/sessions')) {
    return [{ label: 'Access', to: '/' }, { label: 'Active Sessions' }]
  }
  if (pathname.startsWith('/import/')) {
    return [
      { label: 'Administration' },
      { label: 'Connections', to: '/settings/connections' },
      { label: 'Bulk Import' },
    ]
  }
  if (pathname.startsWith('/manage/')) {
    const parts = pathname.split('/').filter(Boolean)
    const resource = parts[2]
    const id = parts[3]
    const labels: Record<string, { section: string; tab: string }> = {
      connections: { section: 'Connections', tab: 'connections' },
      connectionGroups: { section: 'Connection Groups', tab: 'connections' },
      sharingProfiles: { section: 'Sharing Profiles', tab: 'connections' },
      users: { section: 'Users', tab: 'users' },
      userGroups: { section: 'User Groups', tab: 'userGroups' },
    }
    const meta = labels[resource ?? '']
    const ds = parts[1]
    return [
      { label: 'Administration' },
      ...(meta
        ? [{ label: meta.section, to: ds ? `/settings/${ds}/${meta.tab}` : `/settings/${meta.tab}` }]
        : []),
      { label: id === 'new' ? 'Create New' : 'Edit' },
    ]
  }
  if (pathname.startsWith('/settings')) {
    if (pathname.includes('/recording/')) {
      return [
        { label: 'Administration' },
        { label: 'Session History', to: '/settings/history' },
        { label: 'Recording Playback' },
      ]
    }
    const parts = pathname.split('/').filter(Boolean)
    const tab = parts.length >= 3 ? parts[2] : parts[1]
    const tabMeta: Record<string, { group: string; label: string }> = {
      preferences: { group: 'Configuration', label: 'Preferences' },
      branding: { group: 'Governance', label: 'Branding & Theme' },
      security: { group: 'Governance', label: 'Security & Watermark' },
      identity: { group: 'Governance', label: 'Identity & SSO' },
      history: { group: 'Administration', label: 'Session History' },
      audit: { group: 'Administration', label: 'Audit Log' },
      connections: { group: 'Administration', label: 'Connections Inventory' },
      credentials: { group: 'Administration', label: 'Shared Accounts' },
      templates: { group: 'Administration', label: 'Templates' },
      roles: { group: 'Administration', label: 'Roles & Permissions' },
      users: { group: 'Administration', label: 'Users' },
      userGroups: { group: 'Administration', label: 'User Groups' },
    }
    const info = tabMeta[tab ?? 'preferences'] ?? { group: 'Configuration', label: 'Settings' }
    return [{ label: info.group }, { label: info.label }]
  }
  return [{ label: 'Workspace' }]
}

export function AppShell({ children }: { children: ReactNode }) {
  const { logout } = useAuth()
  const session = useSession()
  const displayUsername = session.username || 'Shared Guest'
  const branding = useBranding()
  const location = useLocation()

  const [menuOpen, setMenuOpen] = useState(false)
  const [passwordModalOpen, setPasswordModalOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const [collapsed, setCollapsed] = useState<boolean>(readSidebarCollapsed)
  const menuRef = useRef<HTMLDivElement>(null)

  const editableDataSources = useMemo(
    () => session.availableDataSources.filter((ds) => !ds.endsWith('-shared')),
    [session.availableDataSources],
  )
  const primaryDs = editableDataSources[0] ?? session.dataSource
  const encodedDs = encodeURIComponent(primaryDs)

  // Shares cache key with SettingsPage so there are no redundant requests.
  const permsQuery = useQuery({
    queryKey: ['effective-permissions', primaryDs],
    queryFn: () => getEffectivePermissions(primaryDs),
    staleTime: 30_000,
  })

  const capsQuery = useQuery({
    queryKey: ['custom-api-capabilities'],
    queryFn: fetchCustomApiCapabilities,
    staleTime: 30_000,
    retry: false,
  })

  // Lightweight live session count badge for sidebar.
  const activeCountQuery = useQuery({
    queryKey: ['sidebar-active-count', session.availableDataSources],
    queryFn: async () => {
      const results = await Promise.allSettled(
        session.availableDataSources.map((ds) => getActiveConnections(ds)),
      )
      let count = 0
      for (const r of results) {
        if (r.status === 'fulfilled') count += Object.keys(r.value).length
      }
      return count
    },
    staleTime: 15_000,
    refetchInterval: 30_000,
  })

  const perms = permsQuery.data
  const caps = capsQuery.data
  const isAdmin = canAdminDataSource(perms)
  const sys = new Set(perms?.systemPermissions ?? [])
  const isSystemAdmin = sys.has('ADMINISTER')
  const isSocOperator =
    isSystemAdmin ||
    hasAnyPermission(caps, [
      BASTION_PERMISSIONS.SESSIONS_VIEW,
      BASTION_PERMISSIONS.SESSIONS_TERMINATE,
    ])
  const isAuditor =
    isSystemAdmin ||
    hasAnyPermission(caps, [
      BASTION_PERMISSIONS.AUDIT_READ,
      BASTION_PERMISSIONS.HISTORY_READ,
    ])
  const roleLabel = isSystemAdmin
    ? 'System Admin'
    : (caps?.roles?.length ?? 0) > 0
      ? caps!.roles!.join(', ')
      : isSocOperator
        ? 'SOC Operator'
        : isAuditor
          ? 'Auditor (Read-only)'
          : isAdmin
            ? 'Administrator'
            : 'Standard User'
  const canViewAudit =
    isSystemAdmin ||
    hasAnyPermission(caps, [BASTION_PERMISSIONS.AUDIT_READ, BASTION_PERMISSIONS.SIEM_MANAGE])
  const canViewHistory =
    isAdmin || isSystemAdmin || hasPermission(caps, BASTION_PERMISSIONS.HISTORY_READ)
  const canManageSecurity =
    isSystemAdmin ||
    hasAnyPermission(caps, [
      BASTION_PERMISSIONS.SECURITY_MANAGE,
      BASTION_PERMISSIONS.RECORDINGS_MANAGE,
    ])
  const canManageIdentity =
    isSystemAdmin || hasPermission(caps, BASTION_PERMISSIONS.IDENTITY_MANAGE)
  const canManageBranding =
    isSystemAdmin || hasPermission(caps, BASTION_PERMISSIONS.BRANDING_MANAGE)
  const canManageRoles =
    isSystemAdmin || hasPermission(caps, BASTION_PERMISSIONS.ROLES_MANAGE)
  const canManageVault =
    isSystemAdmin ||
    sys.has('CREATE_CONNECTION') ||
    hasPermission(caps, BASTION_PERMISSIONS.VAULT_MANAGE)
  const canManageTemplates =
    isSystemAdmin ||
    sys.has('CREATE_CONNECTION') ||
    sys.has('CREATE_CONNECTION_GROUP') ||
    sys.has('CREATE_SHARING_PROFILE') ||
    isAdmin ||
    hasPermission(caps, BASTION_PERMISSIONS.TEMPLATES_MANAGE)

  const canManageUsers =
    isSystemAdmin ||
    sys.has('CREATE_USER') ||
    Object.keys(perms?.userPermissions ?? {}).length > 1
  const canManageGroups =
    isSystemAdmin ||
    sys.has('CREATE_USER_GROUP') ||
    Object.keys(perms?.userGroupPermissions ?? {}).length > 0
  const canManageConnections =
    isSystemAdmin ||
    sys.has('CREATE_CONNECTION') ||
    sys.has('CREATE_CONNECTION_GROUP') ||
    sys.has('CREATE_SHARING_PROFILE') ||
    isAdmin
  const canCreateConnections = isSystemAdmin || sys.has('CREATE_CONNECTION')

  const activeCount = activeCountQuery.data ?? 0

  const accessItems: NavItem[] = [
    { to: '/', label: 'Connections', icon: MonitorIcon, end: true },
    {
      to: '/sessions',
      label: 'Active Sessions',
      icon: ActivityIcon,
      badge: activeCount > 0 ? activeCount : undefined,
    },
  ]

  const adminItems: NavItem[] = [
    ...(canViewHistory
      ? [{ to: `/settings/${encodedDs}/history`, label: 'Session History', icon: HistoryIcon }]
      : []),
    ...(canViewAudit
      ? [{ to: `/settings/${encodedDs}/audit`, label: 'Audit Log', icon: FileTextIcon }]
      : []),
    ...(canManageConnections
      ? [
          {
            to: `/settings/${encodedDs}/connections`,
            label: 'Connections',
            icon: ServerIcon,
            matchPrefix: `/manage/${encodedDs}/connection`,
          },
        ]
      : []),
    ...(canManageVault
      ? [{ to: `/settings/${encodedDs}/credentials`, label: 'Shared Accounts', icon: KeyIcon }]
      : []),
    ...(canManageTemplates
      ? [{ to: `/settings/${encodedDs}/templates`, label: 'Templates', icon: LayersIcon }]
      : []),
    ...(canManageRoles
      ? [{ to: `/settings/${encodedDs}/roles`, label: 'Roles', icon: ShieldIcon }]
      : []),
    ...(canManageUsers
      ? [
          {
            to: `/settings/${encodedDs}/users`,
            label: 'Users',
            icon: UserIcon,
            matchPrefix: `/manage/${encodedDs}/users`,
          },
        ]
      : []),
    ...(canManageGroups
      ? [
          {
            to: `/settings/${encodedDs}/userGroups`,
            label: 'User Groups',
            icon: UsersIcon,
            matchPrefix: `/manage/${encodedDs}/userGroups`,
          },
        ]
      : []),
  ]

  const configItems: NavItem[] = [
    ...(canManageSecurity
      ? [{ to: '/settings/security', label: 'Security & Watermark', icon: ShieldIcon }]
      : []),
    ...(canManageIdentity
      ? [{ to: '/settings/identity', label: 'Identity & SSO', icon: UsersIcon }]
      : []),
    ...(canManageBranding
      ? [{ to: '/settings/branding', label: 'Branding & Theme', icon: PaletteIcon }]
      : []),
    { to: '/settings/preferences', label: 'Preferences', icon: SlidersIcon },
  ]

  // Global Ctrl+K / Cmd+K Quick Connect shortcut.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen((o) => !o)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev
      try {
        localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? '1' : '0')
      } catch {
        /* ignore */
      }
      return next
    })
  }

  const resolvedTheme =
    branding.themeMode === 'system'
      ? window.matchMedia?.('(prefers-color-scheme: light)').matches
        ? 'light'
        : 'dark'
      : branding.themeMode

  const toggleQuickTheme = () => {
    updateBranding({ themeMode: resolvedTheme === 'dark' ? 'light' : 'dark' })
  }

  const breadcrumbs = getBreadcrumbs(location.pathname)

  const renderNavSection = (title: string, items: NavItem[], isCompact: boolean) => {
    if (items.length === 0) return null
    return (
      <div className="space-y-1">
        {!isCompact && (
          <div className="px-2.5 pb-1 pt-2 text-[0.65rem] font-semibold uppercase tracking-wider text-ink-500">
            {title}
          </div>
        )}
        {isCompact && <div className="my-2 mx-2 border-t hairline" />}
        {items.map((item) => {
          const IconComp = item.icon
          const extraActive = item.matchPrefix ? location.pathname.startsWith(item.matchPrefix) : false
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              title={isCompact ? item.label : undefined}
              onClick={() => setMobileNavOpen(false)}
              className={({ isActive }) => {
                const active = isActive || extraActive
                return clsx(
                  'group relative flex items-center rounded-lg text-[0.8125rem] font-medium transition-colors',
                  isCompact ? 'justify-center p-2' : 'gap-2.5 px-2.5 py-2',
                  active
                    ? 'bg-avocado-500/12 text-ink-50 ring-1 ring-inset ring-avocado-500/25'
                    : 'text-ink-300 hover:bg-ink-800/80 hover:text-ink-100',
                )
              }}
            >
              {({ isActive }) => {
                const active = isActive || extraActive
                return (
                  <>
                    <IconComp
                      className={clsx(
                        'w-4 h-4 shrink-0 transition-colors',
                        active ? 'text-avocado-400' : 'text-ink-400 group-hover:text-ink-200',
                      )}
                    />
                    {!isCompact && <span className="truncate flex-1">{item.label}</span>}
                    {!isCompact && item.badge !== undefined && (
                      <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-avocado-500/18 px-1.5 py-0.5 font-mono text-[0.65rem] font-semibold tabular-nums text-avocado-300 ring-1 ring-inset ring-avocado-500/30">
                        {item.badge}
                      </span>
                    )}
                    {isCompact && item.badge !== undefined && (
                      <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-avocado-400" />
                    )}
                  </>
                )
              }}
            </NavLink>
          )
        })}
      </div>
    )
  }

  const sidebarContent = (isCompact: boolean) => (
    <div className="flex h-full flex-col bg-ink-950 border-r hairline">
      {/* Brand header */}
      <div
        className={clsx(
          'flex h-14 shrink-0 items-center border-b hairline',
          isCompact ? 'justify-center px-2' : 'justify-between px-4',
        )}
      >
        <Link
          to="/"
          onClick={() => setMobileNavOpen(false)}
          className={clsx('flex items-center min-w-0 group', isCompact ? 'justify-center' : 'gap-2.5')}
        >
          <BrandMark className="w-7 h-7 shrink-0" />
          {!isCompact && (
            <div className="min-w-0 leading-tight">
              <span className="block truncate text-sm font-semibold tracking-tight text-ink-50">
                {branding.appName || 'Guacamole'}
              </span>
              <span className="block truncate text-[0.65rem] text-ink-400">
                {branding.tagline || 'Enterprise Gateway'}
              </span>
            </div>
          )}
        </Link>
        {mobileNavOpen && (
          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            aria-label="Close navigation"
            className="lg:hidden rounded-lg p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-100"
          >
            <XIcon className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Navigation */}
      <nav
        aria-label="Sidebar navigation"
        className={clsx('flex-1 overflow-y-auto py-3 space-y-4', isCompact ? 'px-2' : 'px-3')}
      >
        {renderNavSection('Access', accessItems, isCompact)}
        {renderNavSection('Administration', adminItems, isCompact)}
        {renderNavSection('Configuration', configItems, isCompact)}
      </nav>

      {/* Sidebar footer */}
      <div className={clsx('shrink-0 border-t hairline p-2.5 space-y-2', isCompact && 'px-2')}>
        {!isCompact && (
          <div className="flex items-center justify-between gap-2 rounded-lg bg-ink-900/90 px-2.5 py-2 border hairline">
            <div className="flex items-center gap-2 min-w-0">
              <ShieldIcon
                className={clsx(
                  'w-3.5 h-3.5 shrink-0',
                  isSystemAdmin ? 'text-avocado-400' : 'text-ink-400',
                )}
              />
              <div className="min-w-0">
                <div className="truncate text-[0.6875rem] font-medium text-ink-200">
                  {roleLabel}
                </div>
                <div className="truncate font-mono text-[0.625rem] text-ink-500">
                  {session.dataSource}
                </div>
              </div>
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={toggleCollapsed}
          title={isCompact ? 'Expand sidebar' : 'Collapse sidebar'}
          className={clsx(
            'hidden lg:flex w-full items-center rounded-lg py-1.5 text-xs font-medium text-ink-400 hover:bg-ink-800/80 hover:text-ink-100 transition-colors',
            isCompact ? 'justify-center px-2' : 'gap-2 px-2.5',
          )}
        >
          <PanelLeftIcon className="w-4 h-4 shrink-0" />
          {!isCompact && <span>Collapse sidebar</span>}
        </button>
      </div>
    </div>
  )

  return (
    <div className="min-h-full flex bg-ink-900 text-ink-100">
      {/* Desktop persistent sidebar */}
      <aside
        className={clsx(
          'hidden lg:block shrink-0 sticky top-0 h-screen transition-[width] duration-200 z-30',
          collapsed ? 'w-16' : 'w-60',
        )}
      >
        {sidebarContent(collapsed)}
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-50 flex lg:hidden bg-black/60 backdrop-blur-[2px] animate-[fade-in_150ms_ease-out]"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMobileNavOpen(false)
          }}
        >
          <div className="w-64 max-w-[82vw] h-full animate-[slide-in-left_200ms_ease-out]">
            {sidebarContent(false)}
          </div>
        </div>
      )}

      {/* Right workspace column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top utility bar */}
        <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center justify-between gap-4 border-b hairline bg-ink-900/90 px-4 sm:px-6 lg:px-8 backdrop-blur-md">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden rounded-lg p-1.5 text-ink-300 hover:bg-ink-800 hover:text-ink-50"
            >
              <MenuIcon className="w-5 h-5" />
            </button>

            <Link to="/" className="lg:hidden flex items-center gap-2">
              <BrandMark className="w-7 h-7" />
            </Link>

            {/* Breadcrumbs */}
            <nav aria-label="Breadcrumb" className="hidden sm:flex items-center gap-1.5 text-xs min-w-0">
              {breadcrumbs.map((crumb, idx) => {
                const isLast = idx === breadcrumbs.length - 1
                return (
                  <span key={`${crumb.label}-${idx}`} className="inline-flex items-center gap-1.5 min-w-0">
                    {idx > 0 && <ChevronRightIcon className="w-3.5 h-3.5 text-ink-600 shrink-0" />}
                    {crumb.to && !isLast ? (
                      <Link
                        to={crumb.to}
                        className="truncate text-ink-400 hover:text-ink-100 transition-colors"
                      >
                        {crumb.label}
                      </Link>
                    ) : (
                      <span
                        className={clsx(
                          'truncate',
                          isLast ? 'font-medium text-ink-100' : 'text-ink-400',
                        )}
                      >
                        {crumb.label}
                      </span>
                    )}
                  </span>
                )
              })}
            </nav>
          </div>

          <div className="flex items-center gap-2">
            {/* Global Quick Connect trigger (Ctrl+K / Cmd+K) */}
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="inline-flex items-center gap-2 rounded-lg bg-ink-850 px-2.5 py-1.5 text-xs text-ink-400 border hairline transition-colors hover:bg-ink-800 hover:text-ink-100"
            >
              <SearchIcon className="w-3.5 h-3.5 text-ink-400" />
              <span className="hidden sm:inline">Quick connect…</span>
              <kbd className="kbd hidden md:inline-flex">Ctrl K</kbd>
            </button>

            {/* Data source indicator */}
            <div
              title={`Authenticated via ${session.dataSource}`}
              className="hidden md:inline-flex items-center gap-1.5 rounded-lg bg-ink-850 px-2.5 py-1.5 text-[0.6875rem] font-mono text-ink-400 border hairline"
            >
              <DatabaseIcon className="w-3.5 h-3.5 text-ink-500" />
              <span>{session.dataSource}</span>
            </div>

            {/* Quick Light / Dark theme toggle */}
            <button
              type="button"
              onClick={toggleQuickTheme}
              title={`Switch to ${resolvedTheme === 'dark' ? 'light' : 'dark'} theme`}
              aria-label={`Switch to ${resolvedTheme === 'dark' ? 'light' : 'dark'} theme`}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-ink-850 text-ink-300 border hairline transition-colors hover:bg-ink-800 hover:text-ink-50"
            >
              {resolvedTheme === 'dark' ? (
                <SunIcon className="w-4 h-4" />
              ) : (
                <MoonIcon className="w-4 h-4" />
              )}
            </button>

            {/* User account dropdown */}
            <div className="relative" ref={menuRef}>
              <button
                id="user-menu-button"
                type="button"
                onClick={() => setMenuOpen((o) => !o)}
                aria-expanded={menuOpen}
                aria-haspopup="menu"
                className="flex items-center gap-2 rounded-lg bg-ink-850 px-2 py-1 text-xs text-ink-100 border hairline transition-colors hover:bg-ink-800"
              >
                <span className="flex h-6 w-6 items-center justify-center rounded-md bg-avocado-500/16 font-mono text-[0.6875rem] font-semibold text-avocado-300 ring-1 ring-inset ring-avocado-500/30">
                  {initials(displayUsername)}
                </span>
                <span className="hidden sm:inline font-medium max-w-32 truncate">
                  {displayUsername}
                </span>
                <ChevronDownIcon
                  className={clsx(
                    'w-3.5 h-3.5 text-ink-400 transition-transform',
                    menuOpen && 'rotate-180',
                  )}
                />
              </button>

              {menuOpen && (
                <div
                  role="menu"
                  className="surface-float absolute right-0 mt-2 w-60 p-1.5 animate-[rise-in_150ms_ease-out_both]"
                >
                  <div className="px-3 py-2 border-b hairline mb-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium text-ink-50 truncate">
                        {displayUsername}
                      </span>
                      {isAdmin && (
                        <span className="rounded bg-avocado-500/15 px-1.5 py-0.5 text-[0.625rem] font-semibold uppercase tracking-wider text-avocado-300">
                          Admin
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-xs text-ink-400 font-mono truncate">
                      {session.dataSource}
                    </div>
                  </div>
                  <Link
                    to="/settings/preferences"
                    role="menuitem"
                    onClick={() => setMenuOpen(false)}
                    className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-ink-200 hover:bg-ink-700/60 hover:text-ink-50 transition-colors"
                  >
                    <SettingsIcon className="w-4 h-4 text-ink-400" />
                    Preferences
                  </Link>
                  {canManageSecurity && (
                    <Link
                      to="/settings/security"
                      role="menuitem"
                      onClick={() => setMenuOpen(false)}
                      className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-ink-200 hover:bg-ink-700/60 hover:text-ink-50 transition-colors"
                    >
                      <ShieldIcon className="w-4 h-4 text-ink-400" />
                      Security &amp; Watermark
                    </Link>
                  )}
                  {canManageBranding && (
                    <Link
                      to="/settings/branding"
                      role="menuitem"
                      onClick={() => setMenuOpen(false)}
                      className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-ink-200 hover:bg-ink-700/60 hover:text-ink-50 transition-colors"
                    >
                      <PaletteIcon className="w-4 h-4 text-ink-400" />
                      Branding &amp; Theme
                    </Link>
                  )}
                  {Boolean(session.username) && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false)
                        setPasswordModalOpen(true)
                      }}
                      className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-ink-200 hover:bg-ink-700/60 hover:text-ink-50 transition-colors"
                    >
                      <KeyIcon className="w-4 h-4 text-ink-400" />
                      Change password
                    </button>
                  )}
                  <div className="my-1 border-t hairline" />
                  <button
                    id="sign-out-button"
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false)
                      void logout()
                    }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-danger-400 hover:bg-danger-900/60 transition-colors"
                  >
                    <LogOutIcon className="w-4 h-4" />
                    Sign out
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Main workspace content */}
        <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-6 sm:px-6 lg:px-8">
          {children}
        </main>

        {branding.footerText && (
          <footer className="border-t hairline bg-ink-950/50 py-3 px-6 text-center text-xs text-ink-400">
            {branding.footerText}
          </footer>
        )}
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        primaryDs={primaryDs}
        isAdmin={isAdmin}
        isSystemAdmin={isSystemAdmin}
        canManageConnections={canManageConnections}
        canCreateConnections={canCreateConnections}
        canManageUsers={canManageUsers}
        canManageGroups={canManageGroups}
        canManageRoles={canManageRoles}
        canViewHistory={canViewHistory}
        canViewAudit={canViewAudit}
        canManageSecurity={canManageSecurity}
        canManageBranding={canManageBranding}
        canManageIdentity={canManageIdentity}
        canManageVault={canManageVault}
        canManageTemplates={canManageTemplates}
      />

      {passwordModalOpen && (
        <ChangePasswordModal
          dataSource={session.dataSource}
          username={session.username}
          onClose={() => setPasswordModalOpen(false)}
        />
      )}
    </div>
  )
}

function ChangePasswordModal({
  dataSource,
  username,
  onClose,
}: {
  dataSource: string
  username: string
  onClose: () => void
}) {
  const [oldPassword, setOldPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (newPassword !== confirm) {
      setError('New passwords do not match.')
      return
    }
    if (!newPassword) {
      setError('Enter a new password.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      await changePassword(dataSource, username, oldPassword, newPassword)
      setDone(true)
      window.setTimeout(onClose, 900)
    } catch (err) {
      setError(err instanceof GuacamoleApiError ? err.message : 'Unable to update password.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs animate-[fade-in_150ms_ease-out]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="surface-float w-full max-w-md p-6 animate-[rise-in_180ms_ease-out]">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-base font-semibold text-ink-50">Change password</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-700 hover:text-ink-100"
          >
            <XIcon className="w-4 h-4" />
          </button>
        </div>

        {done ? (
          <div className="flex items-center gap-2.5 rounded-lg bg-avocado-900/70 px-4 py-3 text-sm text-avocado-300 ring-1 ring-avocado-600/40">
            <CheckIcon className="w-4 h-4 shrink-0" />
            Password updated.
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <div>
              <label htmlFor="old-password" className="block text-xs font-medium text-ink-300 mb-1.5">
                Current password
              </label>
              <input
                id="old-password"
                type="password"
                autoComplete="current-password"
                required
                value={oldPassword}
                onChange={(e) => setOldPassword(e.target.value)}
                className="field"
              />
            </div>
            <div>
              <label htmlFor="new-password" className="block text-xs font-medium text-ink-300 mb-1.5">
                New password
              </label>
              <input
                id="new-password"
                type="password"
                autoComplete="new-password"
                required
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="field"
              />
            </div>
            <div>
              <label htmlFor="confirm-password" className="block text-xs font-medium text-ink-300 mb-1.5">
                Confirm new password
              </label>
              <input
                id="confirm-password"
                type="password"
                autoComplete="new-password"
                required
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                className="field"
              />
            </div>

            {error && (
              <div className="rounded-lg bg-danger-900/70 px-3.5 py-2.5 text-sm text-danger-400 ring-1 ring-danger-500/30">
                {error}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg px-4 py-2 text-xs font-medium text-ink-300 hover:bg-ink-700/70 hover:text-ink-100"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-avocado-500 px-4 py-2 text-xs font-semibold transition-colors hover:bg-avocado-400 disabled:opacity-50"
              >
                {saving ? 'Updating…' : 'Update password'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
