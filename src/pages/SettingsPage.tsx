import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { getEffectivePermissions } from '../api/endpoints'
import { useSession } from '../auth/useAuth'
import { AppShell } from '../components/AppShell'
import {
  ActivityIcon,
  HistoryIcon,
  LayersIcon,
  MonitorIcon,
  PaletteIcon,
  ShieldIcon,
  SlidersIcon,
  UserIcon,
  UsersIcon,
} from '../components/Icons'
import { canAdminDataSource } from '../lib/adminHelpers'
import { useBranding } from '../lib/branding'
import { BrandingTab } from './settings/BrandingTab'
import { ConnectionsAdminTab } from './settings/ConnectionsAdminTab'
import { HistoryTab } from './settings/HistoryTab'
import { PreferencesTab } from './settings/PreferencesTab'
import { SecurityTab } from './settings/SecurityTab'
import { TemplatesTab } from './settings/TemplatesTab'
import { UserGroupsAdminTab } from './settings/UserGroupsAdminTab'
import { UsersAdminTab } from './settings/UsersAdminTab'

type SettingsTabId =
  | 'preferences'
  | 'branding'
  | 'security'
  | 'sessions'
  | 'history'
  | 'connections'
  | 'templates'
  | 'users'
  | 'userGroups'

const SECTION_META: Record<SettingsTabId, { title: string; subtitle: string }> = {
  preferences: {
    title: 'Preferences',
    subtitle: 'Configure your personal locale, timezone, recent sessions, input defaults, and password.',
  },
  branding: {
    title: 'Branding & Theme',
    subtitle: 'Customize organization identity, logo, login notice, surface palette, and accent theme.',
  },
  security: {
    title: 'Security & Watermark',
    subtitle: 'Configure visual session watermarks, recording indicators, and organization compliance defaults.',
  },
  sessions: {
    title: 'Active Sessions',
    subtitle: 'Monitor and manage currently open remote sessions.',
  },
  history: {
    title: 'Session History',
    subtitle: 'Search connection audit logs, export compliance CSV reports, and replay session recordings.',
  },
  connections: {
    title: 'Connections Inventory',
    subtitle: 'Create, organize, clone, and bulk-import remote connections, groups, and sharing profiles.',
  },
  templates: {
    title: 'Connection Templates',
    subtitle: 'Standardize connection configurations and provision single or batch targets from templates.',
  },
  users: {
    title: 'Users',
    subtitle: 'Manage user accounts, profile attributes, group memberships, and access permissions.',
  },
  userGroups: {
    title: 'User Groups',
    subtitle: 'Define role-based access groups and assign inherited system and connection permissions.',
  },
}

export function SettingsPage() {
  const { tab: rawTab, dataSource: urlDataSource } = useParams()
  const navigate = useNavigate()
  const session = useSession()
  const branding = useBranding()

  // Filter out the virtual "*-shared" data source from admin editing unless selected.
  const editableDataSources = session.availableDataSources.filter((ds) => !ds.endsWith('-shared'))
  const defaultDs = editableDataSources[0] ?? session.dataSource
  const [selectedDs, setSelectedDs] = useState(urlDataSource || defaultDs)
  const dataSource = urlDataSource || selectedDs

  const permsQuery = useQuery({
    queryKey: ['effective-permissions', dataSource],
    queryFn: () => getEffectivePermissions(dataSource),
    staleTime: 30_000,
  })

  const perms = permsQuery.data
  const isAdmin = canAdminDataSource(perms)
  const sys = new Set(perms?.systemPermissions ?? [])

  const canManageUsers =
    sys.has('ADMINISTER') ||
    sys.has('CREATE_USER') ||
    Object.keys(perms?.userPermissions ?? {}).length > 1
  const canManageGroups =
    sys.has('ADMINISTER') ||
    sys.has('CREATE_USER_GROUP') ||
    Object.keys(perms?.userGroupPermissions ?? {}).length > 0
  const canManageConnections =
    sys.has('ADMINISTER') ||
    sys.has('CREATE_CONNECTION') ||
    sys.has('CREATE_CONNECTION_GROUP') ||
    sys.has('CREATE_SHARING_PROFILE') ||
    isAdmin

  const activeTab: SettingsTabId =
    rawTab === 'branding' ||
    rawTab === 'security' ||
    rawTab === 'history' ||
    rawTab === 'connections' ||
    rawTab === 'templates' ||
    rawTab === 'users' ||
    rawTab === 'userGroups' ||
    rawTab === 'sessions'
      ? rawTab
      : 'preferences'

  const section = SECTION_META[activeTab]

  useEffect(() => {
    document.title = `${section.title} · ${branding.appName || 'Guacamole'}`
  }, [section.title, branding.appName])

  const tabs: Array<{ id: SettingsTabId; label: string; icon: typeof SlidersIcon; visible: boolean }> = [
    { id: 'preferences', label: 'Preferences', icon: SlidersIcon, visible: true },
    { id: 'security', label: 'Security', icon: ShieldIcon, visible: sys.has('ADMINISTER') },
    { id: 'branding', label: 'Branding', icon: PaletteIcon, visible: sys.has('ADMINISTER') },
    { id: 'sessions', label: 'Sessions', icon: ActivityIcon, visible: true },
    { id: 'history', label: 'History', icon: HistoryIcon, visible: isAdmin },
    { id: 'connections', label: 'Connections', icon: MonitorIcon, visible: canManageConnections },
    { id: 'templates', label: 'Templates', icon: LayersIcon, visible: canManageConnections },
    { id: 'users', label: 'Users', icon: UserIcon, visible: canManageUsers },
    { id: 'userGroups', label: 'Groups', icon: UsersIcon, visible: canManageGroups },
  ]

  return (
    <AppShell>
      <div className="space-y-6 animate-[fade-in_180ms_ease-out]">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b hairline pb-4">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-ink-50">{section.title}</h1>
            <p className="mt-0.5 text-xs text-ink-400">{section.subtitle}</p>
          </div>

          {editableDataSources.length > 1 &&
            activeTab !== 'preferences' &&
            activeTab !== 'branding' &&
            activeTab !== 'security' && (
            <div className="flex items-center gap-2 self-start sm:self-auto">
              <span className="text-xs text-ink-400">Data source</span>
              <select
                value={dataSource}
                onChange={(e) => {
                  setSelectedDs(e.target.value)
                  navigate(`/settings/${encodeURIComponent(e.target.value)}/${activeTab}`)
                }}
                className="field py-1.5 text-xs font-mono w-auto"
              >
                {editableDataSources.map((ds) => (
                  <option key={ds} value={ds}>
                    {ds}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* Mobile / tablet quick section switcher (desktop uses the persistent left sidebar) */}
        <div
          role="tablist"
          aria-label="Settings sections"
          className="lg:hidden flex flex-wrap items-center gap-1 border-b hairline pb-3"
        >
          {tabs
            .filter((t) => t.visible)
            .map(({ id, label, icon: TabIcon }) => {
              const isActive = activeTab === id
              const href =
                id === 'sessions'
                  ? '/sessions'
                  : id === 'preferences' || id === 'branding' || id === 'security'
                    ? `/settings/${id}`
                    : `/settings/${encodeURIComponent(dataSource)}/${id}`
              return (
                <Link
                  key={id}
                  to={href}
                  role="tab"
                  aria-selected={isActive}
                  className={clsx(
                    'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors',
                    isActive
                      ? 'bg-avocado-500/15 text-avocado-300 ring-1 ring-inset ring-avocado-500/35'
                      : 'text-ink-300 hover:bg-ink-800 hover:text-ink-100',
                  )}
                >
                  <TabIcon className="w-3.5 h-3.5" />
                  <span>{label}</span>
                </Link>
              )
            })}
        </div>

        {/* Active tab content */}
        <div role="tabpanel">
          {activeTab === 'preferences' && <PreferencesTab />}
          {activeTab === 'security' && <SecurityTab isAdmin={sys.has('ADMINISTER')} />}
          {activeTab === 'branding' && <BrandingTab isAdmin={sys.has('ADMINISTER')} />}
          {activeTab === 'history' && <HistoryTab dataSource={dataSource} />}
          {activeTab === 'connections' && (
            <ConnectionsAdminTab dataSource={dataSource} permissions={perms} />
          )}
          {activeTab === 'templates' && (
            <TemplatesTab dataSource={dataSource} permissions={perms} />
          )}
          {activeTab === 'users' && <UsersAdminTab dataSource={dataSource} permissions={perms} />}
          {activeTab === 'userGroups' && (
            <UserGroupsAdminTab dataSource={dataSource} permissions={perms} />
          )}
        </div>
      </div>
    </AppShell>
  )
}
