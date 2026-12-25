import { describe, expect, it } from 'vitest'
import {
  BASTION_PERMISSIONS,
  extractGuacSystemPermissions,
  groupPermissionsByCategory,
  hasAnyPermission,
  hasPermission,
  isSystemPermissionId,
} from '../rbac'

describe('rbac helpers', () => {
  it('denies everything when capabilities are absent', () => {
    expect(hasPermission(undefined, BASTION_PERMISSIONS.AUDIT_READ)).toBe(false)
    expect(hasPermission(null, BASTION_PERMISSIONS.ROLES_MANAGE)).toBe(false)
    expect(hasAnyPermission(undefined, [BASTION_PERMISSIONS.AUDIT_READ])).toBe(false)
  })

  it('grants every permission to system admins', () => {
    const adminCaps = {
      username: 'guacadmin',
      dataSource: 'postgresql',
      isAdmin: true,
      canManageTemplates: true,
      permissions: [],
    }
    expect(hasPermission(adminCaps, BASTION_PERMISSIONS.ROLES_MANAGE)).toBe(true)
    expect(hasPermission(adminCaps, BASTION_PERMISSIONS.SIEM_MANAGE)).toBe(true)
    expect(hasPermission(adminCaps, BASTION_PERMISSIONS.SYSTEM_ADMINISTER)).toBe(true)
  })

  it('checks fine-grained permissions strictly for non-admins', () => {
    const socL1 = {
      username: 'analyst',
      dataSource: 'postgresql',
      isAdmin: false,
      canManageTemplates: false,
      roles: ['soc-analyst'],
      permissions: [
        BASTION_PERMISSIONS.SESSIONS_VIEW,
        BASTION_PERMISSIONS.AUDIT_READ,
      ],
    }
    expect(hasPermission(socL1, BASTION_PERMISSIONS.SESSIONS_VIEW)).toBe(true)
    expect(hasPermission(socL1, BASTION_PERMISSIONS.SESSIONS_TERMINATE)).toBe(false)
    expect(hasPermission(socL1, BASTION_PERMISSIONS.AUDIT_EXPORT)).toBe(false)
    expect(
      hasAnyPermission(socL1, [
        BASTION_PERMISSIONS.AUDIT_READ,
        BASTION_PERMISSIONS.SIEM_MANAGE,
      ]),
    ).toBe(true)
    expect(
      hasAnyPermission(socL1, [
        BASTION_PERMISSIONS.SECURITY_MANAGE,
        BASTION_PERMISSIONS.BRANDING_MANAGE,
      ]),
    ).toBe(false)
  })

  it('maps Guacamole system permissions accurately', () => {
    expect(isSystemPermissionId(BASTION_PERMISSIONS.SYSTEM_ADMINISTER)).toBe(true)
    expect(isSystemPermissionId(BASTION_PERMISSIONS.CONNECTIONS_CREATE)).toBe(true)
    expect(isSystemPermissionId(BASTION_PERMISSIONS.AUDIT_READ)).toBe(false)
    expect(
      extractGuacSystemPermissions([
        BASTION_PERMISSIONS.CONNECTIONS_CREATE,
        BASTION_PERMISSIONS.USERS_CREATE,
        BASTION_PERMISSIONS.AUDIT_READ,
      ]),
    ).toEqual(['CREATE_CONNECTION', 'CREATE_USER'])
  })

  it('groups all 20 permissions into 5 categories', () => {
    const grouped = groupPermissionsByCategory()
    const total = grouped.reduce((acc, g) => acc + g.items.length, 0)
    expect(total).toBe(20)
    expect(grouped.length).toBe(5)
  })
})
