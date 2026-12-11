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
  SlidersIcon,
  UserIcon,
  UsersIcon,
} from '../components/Icons'
import { canAdminDataSource } from '../lib/adminHelpers'
import { BrandingTab } from './settings/BrandingTab'
import { ConnectionsAdminTab } from './settings/ConnectionsAdminTab'
import { HistoryTab } from './settings/HistoryTab'
import { PreferencesTab } from './settings/PreferencesTab'
import { TemplatesTab } from './settings/TemplatesTab'
import { UserGroupsAdminTab } from './settings/UserGroupsAdminTab'
import { UsersAdminTab } from './settings/UsersAdminTab'

type SettingsTabId =
  | 'preferences'
  | 'branding'
  | 'sessions'
  | 'history'
  | 'connections'
  | 'templates'
  | 'users'
  | 'userGroups'

export function SettingsPage() {
  const { tab: rawTab, dataSource: urlDataSource } = useParams()
  const navigate = useNavigate()
  const session = useSession()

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
    rawTab === 'history' ||
    rawTab === 'connections' ||
    rawTab === 'templates' ||
    rawTab === 'users' ||
    rawTab === 'userGroups' ||
    rawTab === 'sessions'
      ? rawTab
      : 'preferences'

  useEffect(() => {
    document.title = 'Settings · Guacamole'
  }, [])

  const tabs: Array<{ id: SettingsTabId; label: string; icon: typeof SlidersIcon; visible: boolean }> = [
    { id: 'preferences', label: 'Preferences', icon: SlidersIcon, visible: true },
    { id: 'branding', label: 'Branding', icon: PaletteIcon, visible: true },
    { id: 'sessions', label: 'Active sessions', icon: ActivityIcon, visible: true },
    { id: 'history', label: 'History', icon: HistoryIcon, visible: isAdmin },
    { id: 'connections', label: 'Connections', icon: MonitorIcon, visible: canManageConnections },
    { id: 'templates', label: 'Templates', icon: LayersIcon, visible: canManageConnections },
    { id: 'users', label: 'Users', icon: UserIcon, visible: canManageUsers },
    { id: 'userGroups', label: 'Groups', icon: UsersIcon, visible: canManageGroups },
  ]

  return (
    <AppShell>
      <div className="space-y-6 animate-[fade-in_200ms_ease-out]">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-ink-50">Settings</h1>
            <p className="mt-1 text-sm text-ink-400">
              Manage preferences, organization branding, session history, connections, templates, users, and permissions.
            </p>
          </div>

          {editableDataSources.length > 1 && activeTab !== 'preferences' && activeTab !== 'branding' && (
            <div className="flex items-center gap-2">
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

        {/* Settings sub-navigation */}
        <div
          role="tablist"
          aria-label="Settings sections"
          className="flex flex-wrap items-center gap-1 border-b hairline pb-3"
        >
          {tabs
            .filter((t) => t.visible)
            .map(({ id, label, icon: TabIcon }) => {
              const isActive = activeTab === id
              const href =
                id === 'sessions'
                  ? '/sessions'
                  : id === 'preferences' || id === 'branding'
                    ? `/settings/${id}`
                    : `/settings/${encodeURIComponent(dataSource)}/${id}`
              return (
                <Link
                  key={id}
                  to={href}
                  role="tab"
                  aria-selected={isActive}
                  className={clsx(
                    'inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-medium transition-colors',
                    isActive
                      ? 'bg-avocado-500/18 text-avocado-300 ring-1 ring-avocado-500/35'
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
