import type {
  ConnectionGroup,
  ObjectPermissionType,
  Permissions,
  SystemPermissionType,
} from '../api/types'
import type { PermissionSelection } from '../components/PermissionsEditor'

/** Extract READ/system permissions into a PermissionSelection for checkboxes. */
export function permissionsToSelection(perms?: Permissions): PermissionSelection {
  const hasRead = (list?: ObjectPermissionType[]) => Boolean(list?.includes('READ'))
  const collectIds = (map?: Record<string, ObjectPermissionType[]>) => {
    const set = new Set<string>()
    if (!map) return set
    for (const [id, list] of Object.entries(map)) {
      if (hasRead(list)) set.add(id)
    }
    return set
  }
  return {
    system: new Set<SystemPermissionType>(perms?.systemPermissions ?? []),
    connections: collectIds(perms?.connectionPermissions),
    connectionGroups: collectIds(perms?.connectionGroupPermissions),
    sharingProfiles: collectIds(perms?.sharingProfilePermissions),
  }
}

/** Compute the add/remove permission delta between initial and updated selections. */
export function diffPermissions(
  initial: PermissionSelection,
  next: PermissionSelection,
): { add: Partial<Permissions>; remove: Partial<Permissions> } {
  const diffSet = <T extends string>(prev: Set<T>, cur: Set<T>) => {
    const added: T[] = []
    const removed: T[] = []
    cur.forEach((v) => {
      if (!prev.has(v)) added.push(v)
    })
    prev.forEach((v) => {
      if (!cur.has(v)) removed.push(v)
    })
    return { added, removed }
  }

  const sys = diffSet(initial.system, next.system)
  const conns = diffSet(initial.connections, next.connections)
  const groups = diffSet(initial.connectionGroups, next.connectionGroups)
  const shares = diffSet(initial.sharingProfiles, next.sharingProfiles)

  const toReadMap = (ids: string[]): Record<string, ObjectPermissionType[]> =>
    Object.fromEntries(ids.map((id) => [id, ['READ']]))

  return {
    add: {
      systemPermissions: sys.added,
      connectionPermissions: toReadMap(conns.added),
      connectionGroupPermissions: toReadMap(groups.added),
      sharingProfilePermissions: toReadMap(shares.added),
    },
    remove: {
      systemPermissions: sys.removed,
      connectionPermissions: toReadMap(conns.removed),
      connectionGroupPermissions: toReadMap(groups.removed),
      sharingProfilePermissions: toReadMap(shares.removed),
    },
  }
}

/** Diff two string Sets for membership PATCH operations. */
export function diffStringSet(prev: Set<string>, next: Set<string>): { add: string[]; remove: string[] } {
  const add: string[] = []
  const remove: string[] = []
  next.forEach((v) => {
    if (!prev.has(v)) add.push(v)
  })
  prev.forEach((v) => {
    if (!next.has(v)) remove.push(v)
  })
  return { add, remove }
}

/** Flatten connection groups into indented dropdown options, optionally excluding a subtree. */
export function flattenGroupOptions(
  root: ConnectionGroup,
  excludeId?: string,
): Array<{ id: string; label: string }> {
  const options: Array<{ id: string; label: string }> = [{ id: 'ROOT', label: 'ROOT (Top level)' }]
  const walk = (group: ConnectionGroup, prefix: string) => {
    for (const child of group.childConnectionGroups ?? []) {
      if (child.identifier === excludeId) continue
      const label = prefix ? `${prefix} / ${child.name}` : child.name
      options.push({ id: child.identifier, label })
      walk(child, label)
    }
  }
  walk(root, '')
  return options
}

/** Check if a user has any administrative permission on a data source. */
export function canAdminDataSource(perms?: Permissions): boolean {
  if (!perms) return false
  if (perms.systemPermissions?.length > 0) return true
  const hasManage = (map?: Record<string, ObjectPermissionType[]>) =>
    Object.values(map ?? {}).some((list) =>
      list.some((p) => p === 'UPDATE' || p === 'DELETE' || p === 'ADMINISTER'),
    )
  return (
    hasManage(perms.connectionPermissions) ||
    hasManage(perms.connectionGroupPermissions) ||
    hasManage(perms.sharingProfilePermissions) ||
    hasManage(perms.userPermissions) ||
    hasManage(perms.userGroupPermissions)
  )
}
