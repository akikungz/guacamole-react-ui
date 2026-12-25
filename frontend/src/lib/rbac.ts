import type { CustomApiCapabilities } from '../api/customApi'
import type { SystemPermissionType } from '../api/types'

export const BASTION_PERMISSIONS = {
  // Apache Guacamole System Permissions (projected into guacamole_system_permission)
  SYSTEM_ADMINISTER: 'system.administer',
  USERS_CREATE: 'users.create',
  GROUPS_CREATE: 'groups.create',
  CONNECTIONS_CREATE: 'connections.create',
  CONNECTION_GROUPS_CREATE: 'connection_groups.create',
  SHARING_PROFILES_CREATE: 'sharing_profiles.create',
  // Bastion Gateway & Governance Permissions
  AUDIT_READ: 'audit.read',
  AUDIT_EXPORT: 'audit.export',
  HISTORY_READ: 'history.read',
  RECORDINGS_PLAY: 'recordings.play',
  RECORDINGS_MANAGE: 'recordings.manage',
  SESSIONS_VIEW: 'sessions.view',
  SESSIONS_TERMINATE: 'sessions.terminate',
  VAULT_MANAGE: 'vault.manage',
  TEMPLATES_MANAGE: 'templates.manage',
  SIEM_MANAGE: 'siem.manage',
  SECURITY_MANAGE: 'security.manage',
  IDENTITY_MANAGE: 'identity.manage',
  BRANDING_MANAGE: 'branding.manage',
  ROLES_MANAGE: 'roles.manage',
} as const

export type BastionPermission = (typeof BASTION_PERMISSIONS)[keyof typeof BASTION_PERMISSIONS]

export const GUAC_SYSTEM_PERMISSION_MAP: Record<string, SystemPermissionType> = {
  [BASTION_PERMISSIONS.SYSTEM_ADMINISTER]: 'ADMINISTER',
  [BASTION_PERMISSIONS.USERS_CREATE]: 'CREATE_USER',
  [BASTION_PERMISSIONS.GROUPS_CREATE]: 'CREATE_USER_GROUP',
  [BASTION_PERMISSIONS.CONNECTIONS_CREATE]: 'CREATE_CONNECTION',
  [BASTION_PERMISSIONS.CONNECTION_GROUPS_CREATE]: 'CREATE_CONNECTION_GROUP',
  [BASTION_PERMISSIONS.SHARING_PROFILES_CREATE]: 'CREATE_SHARING_PROFILE',
}

export function isSystemPermissionId(id: string): boolean {
  return id in GUAC_SYSTEM_PERMISSION_MAP
}

export function extractGuacSystemPermissions(
  perms: ReadonlyArray<string>,
): SystemPermissionType[] {
  const out = new Set<SystemPermissionType>()
  for (const p of perms) {
    const mapped = GUAC_SYSTEM_PERMISSION_MAP[p]
    if (mapped) out.add(mapped)
  }
  return Array.from(out).sort()
}

export interface PermissionDefinition {
  id: BastionPermission
  label: string
  category: string
  description: string
}

export const PERMISSION_CATALOG: PermissionDefinition[] = [
  {
    id: BASTION_PERMISSIONS.SYSTEM_ADMINISTER,
    label: 'Administer System',
    category: 'Guacamole System & Resources',
    description: 'Full administrative access to all Apache Guacamole and Bastion resources (implies all permissions).',
  },
  {
    id: BASTION_PERMISSIONS.USERS_CREATE,
    label: 'Create Users',
    category: 'Guacamole System & Resources',
    description: 'Create new user accounts in Apache Guacamole.',
  },
  {
    id: BASTION_PERMISSIONS.GROUPS_CREATE,
    label: 'Create User Groups',
    category: 'Guacamole System & Resources',
    description: 'Create new user groups in Apache Guacamole.',
  },
  {
    id: BASTION_PERMISSIONS.CONNECTIONS_CREATE,
    label: 'Create Connections',
    category: 'Guacamole System & Resources',
    description: 'Create new remote connections (also implies vault and template management).',
  },
  {
    id: BASTION_PERMISSIONS.CONNECTION_GROUPS_CREATE,
    label: 'Create Connection Groups',
    category: 'Guacamole System & Resources',
    description: 'Create new connection folders and load-balancing pools.',
  },
  {
    id: BASTION_PERMISSIONS.SHARING_PROFILES_CREATE,
    label: 'Create Sharing Profiles',
    category: 'Guacamole System & Resources',
    description: 'Create new session sharing profiles.',
  },
  {
    id: BASTION_PERMISSIONS.AUDIT_READ,
    label: 'View Audit Log & Verify Chain',
    category: 'Audit & Compliance',
    description: 'Read governance audit events, verify hash-chain integrity, and scrape Prometheus metrics.',
  },
  {
    id: BASTION_PERMISSIONS.AUDIT_EXPORT,
    label: 'Export Audit CSV',
    category: 'Audit & Compliance',
    description: 'Download filtered governance audit event logs as CSV reports.',
  },
  {
    id: BASTION_PERMISSIONS.HISTORY_READ,
    label: 'View Session History',
    category: 'Audit & Compliance',
    description: 'Browse historical connection logs across all users without connection read grants.',
  },
  {
    id: BASTION_PERMISSIONS.RECORDINGS_PLAY,
    label: 'Play Session Recordings',
    category: 'Audit & Compliance',
    description: 'Stream and inspect recorded session playback files.',
  },
  {
    id: BASTION_PERMISSIONS.RECORDINGS_MANAGE,
    label: 'Manage Recording Retention',
    category: 'Audit & Compliance',
    description: 'Inspect recording storage usage and trigger manual retention purges.',
  },
  {
    id: BASTION_PERMISSIONS.SESSIONS_VIEW,
    label: 'View Active Sessions',
    category: 'SOC & Live Monitoring',
    description: 'Monitor currently open remote sessions across all HA gateway replicas.',
  },
  {
    id: BASTION_PERMISSIONS.SESSIONS_TERMINATE,
    label: 'Terminate Active Sessions',
    category: 'SOC & Live Monitoring',
    description: 'Force-disconnect active user sessions immediately (implies viewing live sessions).',
  },
  {
    id: BASTION_PERMISSIONS.VAULT_MANAGE,
    label: 'Manage Shared Accounts',
    category: 'PAM & Provisioning',
    description: 'Create, update, inspect bindings, and delete encrypted shared vault credentials.',
  },
  {
    id: BASTION_PERMISSIONS.TEMPLATES_MANAGE,
    label: 'Manage Connection Templates',
    category: 'PAM & Provisioning',
    description: 'Create, edit, import, and delete reusable connection templates.',
  },
  {
    id: BASTION_PERMISSIONS.SIEM_MANAGE,
    label: 'Manage SIEM & Log Sinks',
    category: 'Platform Administration',
    description: 'Configure, test, and delete Webhook and Syslog forwarding sinks.',
  },
  {
    id: BASTION_PERMISSIONS.SECURITY_MANAGE,
    label: 'Manage Security Policy',
    category: 'Platform Administration',
    description: 'Update watermarks, idle timeouts, protocol allowlists, retention windows, and SSO enforcement.',
  },
  {
    id: BASTION_PERMISSIONS.IDENTITY_MANAGE,
    label: 'Manage Identity & SCIM',
    category: 'Platform Administration',
    description: 'Configure OIDC, SAML 2.0, LDAP / AD providers, directory sync, and SCIM 2.0 tokens.',
  },
  {
    id: BASTION_PERMISSIONS.BRANDING_MANAGE,
    label: 'Manage Branding & Theme',
    category: 'Platform Administration',
    description: 'Customize application name, logos, login notices, palette, and theme mode.',
  },
  {
    id: BASTION_PERMISSIONS.ROLES_MANAGE,
    label: 'Manage Roles & Assignments',
    category: 'Platform Administration',
    description: 'Create, edit, delete custom Bastion roles and assign roles to users or groups.',
  },
]

export function hasPermission(
  caps: CustomApiCapabilities | null | undefined,
  perm: BastionPermission | string,
): boolean {
  if (!caps) return false
  if (caps.isAdmin) return true
  return Boolean(caps.permissions?.includes(perm))
}

export function hasAnyPermission(
  caps: CustomApiCapabilities | null | undefined,
  perms: ReadonlyArray<BastionPermission | string>,
): boolean {
  if (!caps) return false
  if (caps.isAdmin) return true
  const granted = caps.permissions ?? []
  return perms.some((p) => granted.includes(p))
}

export function permissionLabel(perm: string): string {
  return PERMISSION_CATALOG.find((p) => p.id === perm)?.label ?? perm
}

export function groupPermissionsByCategory(
  catalog: PermissionDefinition[] = PERMISSION_CATALOG,
): Array<{ category: string; items: PermissionDefinition[] }> {
  const map = new Map<string, PermissionDefinition[]>()
  for (const item of catalog) {
    const list = map.get(item.category) ?? []
    list.push(item)
    map.set(item.category, list)
  }
  return Array.from(map.entries()).map(([category, items]) => ({ category, items }))
}
