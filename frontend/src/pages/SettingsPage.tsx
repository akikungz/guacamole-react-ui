import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { fetchCustomApiCapabilities } from '../api/customApi'
import { getEffectivePermissions } from '../api/endpoints'
import { useSession } from '../auth/useAuth'
import { AppShell } from '../components/AppShell'
import {
  ActivityIcon,
  FileTextIcon,
  HistoryIcon,
  KeyIcon,
  LayersIcon,
  LockIcon,
  MonitorIcon,
  PaletteIcon,
  ShieldIcon,
  SlidersIcon,
  UserIcon,
  UsersIcon,
} from '../components/Icons'
import { canAdminDataSource } from '../lib/adminHelpers'
import { useBranding } from '../lib/branding'
import { BASTION_PERMISSIONS, hasPermission } from '../lib/rbac'
import { AuditLogTab } from './settings/AuditLogTab'
import { BrandingTab } from './settings/BrandingTab'
import { ConnectionsAdminTab } from './settings/ConnectionsAdminTab'
import { CredentialsTab } from './settings/CredentialsTab'
import { HistoryTab } from './settings/HistoryTab'
import { IdentityTab } from './settings/IdentityTab'
import { PreferencesTab } from './settings/PreferencesTab'
import { RolesTab } from './settings/RolesTab'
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
  | 'audit'
  | 'connections'
  | 'credentials'
  | 'identity'
  | 'templates'
  | 'roles'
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
  audit: {
    title: 'Governance Audit Log',
    subtitle: 'Track session access justifications, forced disconnects, and security/branding policy changes.',
  },
  connections: {
    title: 'Connections Inventory',
    subtitle: 'Create, organize, clone, and bulk-import remote connections, groups, and sharing profiles.',
  },
  credentials: {
    title: 'Shared Accounts',
    subtitle: 'Manage reusable central login accounts (passwords and SSH keys) shared across multiple connections.',
  },
  identity: {
    title: 'Identity & SSO',
    subtitle: 'Configure OpenID Connect (OIDC), SAML 2.0, LDAP / Active Directory, and SCIM 2.0 user/group provisioning.',
  },
  templates: {
    title: 'Connection Templates',
    subtitle: 'Standardize connection configurations and provision single or batch targets from templates.',
  },
  roles: {
    title: 'Roles & Permissions',
    subtitle: 'Create custom least-privilege Bastion roles and assign them to users or IdP-synced groups.',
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

  const capsQuery = useQuery({
    queryKey: ['custom-api-capabilities'],
    queryFn: fetchCustomApiCapabilities,
    staleTime: 30_000,
    retry: false,
  })

  const perms = permsQuery.data
  const caps = capsQuery.data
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
    rawTab === 'audit' ||
    rawTab === 'connections' ||
    rawTab === 'credentials' ||
    rawTab === 'identity' ||
    rawTab === 'templates' ||
    rawTab === 'roles' ||
    rawTab === 'users' ||
    rawTab === 'userGroups' ||
    rawTab === 'sessions'
      ? rawTab
      : 'preferences'

  const section = SECTION_META[activeTab]
  const isSystemAdmin = sys.has('ADMINISTER')
  const canReadAudit = isSystemAdmin || hasPermission(caps, BASTION_PERMISSIONS.AUDIT_READ)
  const canExportAudit = isSystemAdmin || hasPermission(caps, BASTION_PERMISSIONS.AUDIT_EXPORT)
  const canManageSiem = isSystemAdmin || hasPermission(caps, BASTION_PERMISSIONS.SIEM_MANAGE)
  const canViewAudit = canReadAudit || canManageSiem
  const canViewHistory =
    isAdmin || isSystemAdmin || hasPermission(caps, BASTION_PERMISSIONS.HISTORY_READ)
  const canPlayRecordings =
    isAdmin || isSystemAdmin || hasPermission(caps, BASTION_PERMISSIONS.RECORDINGS_PLAY)
  const canManageSecurity =
    isSystemAdmin || hasPermission(caps, BASTION_PERMISSIONS.SECURITY_MANAGE)
  const canManageRecordings =
    isSystemAdmin || hasPermission(caps, BASTION_PERMISSIONS.RECORDINGS_MANAGE)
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
  const canEditTemplates =
    isSystemAdmin ||
    sys.has('CREATE_CONNECTION') ||
    hasPermission(caps, BASTION_PERMISSIONS.TEMPLATES_MANAGE)
  const canManageTemplates = canManageConnections || canEditTemplates

  const isTabAllowed =
    activeTab === 'preferences' ||
    activeTab === 'sessions' ||
    (activeTab === 'security' && (canManageSecurity || canManageRecordings)) ||
    (activeTab === 'branding' && canManageBranding) ||
    (activeTab === 'identity' && canManageIdentity) ||
    (activeTab === 'roles' && canManageRoles) ||
    (activeTab === 'audit' && canViewAudit) ||
    (activeTab === 'history' && canViewHistory) ||
    (activeTab === 'connections' && canManageConnections) ||
    (activeTab === 'credentials' && canManageVault) ||
    (activeTab === 'templates' && canManageTemplates) ||
    (activeTab === 'users' && canManageUsers) ||
    (activeTab === 'userGroups' && canManageGroups)

  useEffect(() => {
    document.title = `${section.title} · ${branding.appName || 'Guacamole'}`
  }, [section.title, branding.appName])

  const tabs: Array<{ id: SettingsTabId; label: string; icon: typeof SlidersIcon; visible: boolean }> = [
    { id: 'preferences', label: 'Preferences', icon: SlidersIcon, visible: true },
    { id: 'security', label: 'Security', icon: ShieldIcon, visible: canManageSecurity || canManageRecordings },
    { id: 'branding', label: 'Branding', icon: PaletteIcon, visible: canManageBranding },
    { id: 'identity', label: 'Identity & SSO', icon: ShieldIcon, visible: canManageIdentity },
    { id: 'sessions', label: 'Sessions', icon: ActivityIcon, visible: true },
    { id: 'history', label: 'History', icon: HistoryIcon, visible: canViewHistory },
    { id: 'audit', label: 'Audit Log', icon: FileTextIcon, visible: canViewAudit },
    { id: 'connections', label: 'Connections', icon: MonitorIcon, visible: canManageConnections },
    { id: 'credentials', label: 'Shared Accounts', icon: KeyIcon, visible: canManageVault },
    { id: 'templates', label: 'Templates', icon: LayersIcon, visible: canManageTemplates },
    { id: 'roles', label: 'Roles', icon: ShieldIcon, visible: canManageRoles },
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
            activeTab !== 'security' &&
            activeTab !== 'identity' &&
            activeTab !== 'audit' && (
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
                  : id === 'preferences' || id === 'branding' || id === 'security' || id === 'identity'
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
          {permsQuery.isLoading && activeTab !== 'preferences' ? (
            <div className="surface p-6 space-y-3">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-9 rounded-md bg-ink-800 animate-[pulse-soft_1.5s_ease-in-out_infinite]" />
              ))}
            </div>
          ) : !isTabAllowed ? (
            <div className="surface px-6 py-14 text-center">
              <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-lg bg-ink-800 text-ink-400 border hairline">
                <LockIcon className="w-5 h-5" />
              </div>
              <p className="text-sm font-semibold text-ink-100">Administrator access required</p>
              <p className="mt-1 text-xs text-ink-400">
                Your account does not have permission to access {section.title}.
              </p>
              <Link
                to="/"
                className="mt-5 inline-flex items-center rounded-lg bg-avocado-500 px-4 py-2 text-xs font-semibold hover:bg-avocado-400 transition-colors"
              >
                Return to Connections
              </Link>
            </div>
          ) : (
            <>
              {activeTab === 'preferences' && <PreferencesTab />}
              {activeTab === 'security' && (
                <SecurityTab
                  isAdmin={canManageSecurity}
                  canManageSecurity={canManageSecurity}
                  canManageRecordings={canManageRecordings}
                />
              )}
              {activeTab === 'branding' && <BrandingTab isAdmin={canManageBranding} />}
              {activeTab === 'identity' && <IdentityTab isAdmin={canManageIdentity} />}
              {activeTab === 'roles' && <RolesTab dataSource={dataSource} />}
              {activeTab === 'history' && (
                <HistoryTab
                  dataSource={dataSource}
                  useAuditorEndpoint={!isAdmin}
                  canPlayRecordings={canPlayRecordings}
                />
              )}
              {activeTab === 'audit' && (
                <AuditLogTab
                  isAdmin={canManageSiem}
                  canReadAudit={canReadAudit}
                  canExportAudit={canExportAudit}
                  canManageSiem={canManageSiem}
                />
              )}
              {activeTab === 'connections' && (
                <ConnectionsAdminTab dataSource={dataSource} permissions={perms} />
              )}
              {activeTab === 'credentials' && (
                <CredentialsTab
                  dataSource={dataSource}
                  permissions={perms}
                  currentUsername={session.username}
                  canManageVault={canManageVault}
                />
              )}
              {activeTab === 'templates' && (
                <TemplatesTab
                  dataSource={dataSource}
                  permissions={perms}
                  canEditTemplates={canEditTemplates}
                />
              )}
              {activeTab === 'users' && <UsersAdminTab dataSource={dataSource} permissions={perms} />}
              {activeTab === 'userGroups' && (
                <UserGroupsAdminTab dataSource={dataSource} permissions={perms} />
              )}
            </>
          )}
        </div>
      </div>
    </AppShell>
  )
}
