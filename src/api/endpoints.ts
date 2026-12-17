import { apiUrl } from '../config'
import { request } from './http'
import type {
  ActiveConnection,
  AuthResult,
  Connection,
  ConnectionGroup,
  ConnectionHistoryEntry,
  DataSourceTree,
  ObjectPermissionType,
  PatchOperation,
  PatchResponse,
  Permissions,
  ProtocolInfo,
  SchemaForm,
  SharingProfile,
  SystemPermissionType,
  User,
  UserCredentials,
  UserGroup,
} from './types'

const ds = (dataSource: string) => `session/data/${encodeURIComponent(dataSource)}`

// ---- Authentication & Languages --------------------------------------------

/** POST /api/tokens with arbitrary credential fields (username, password, guac-totp, key, ...). */
export function authenticate(fields: Record<string, string>): Promise<AuthResult> {
  return request<AuthResult>('tokens', { method: 'POST', form: fields, token: null, silentAuth: true })
}

/** Re-validate an existing token; resolves with the refreshed auth result. */
export function revalidateToken(token: string): Promise<AuthResult> {
  return authenticate({ token })
}

/** DELETE /api/session — invalidates the current token server-side. */
export function revokeSession(token: string): Promise<void> {
  return request<void>('session', { method: 'DELETE', token, silentAuth: true })
}

/** GET /api/languages — supported UI languages from the server. */
export function getLanguages(): Promise<Record<string, string>> {
  return request<Record<string, string>>('languages', { token: null, silentAuth: true })
}

// ---- Schemas ----------------------------------------------------------------

export function getProtocols(dataSource: string): Promise<Record<string, ProtocolInfo>> {
  return request<Record<string, ProtocolInfo>>(`${ds(dataSource)}/schema/protocols`)
}

export function getUserAttributes(dataSource: string): Promise<SchemaForm[]> {
  return request<SchemaForm[]>(`${ds(dataSource)}/schema/userAttributes`)
}

export function getUserGroupAttributes(dataSource: string): Promise<SchemaForm[]> {
  return request<SchemaForm[]>(`${ds(dataSource)}/schema/userGroupAttributes`)
}

export function getConnectionAttributes(dataSource: string): Promise<SchemaForm[]> {
  return request<SchemaForm[]>(`${ds(dataSource)}/schema/connectionAttributes`)
}

export function getConnectionGroupAttributes(dataSource: string): Promise<SchemaForm[]> {
  return request<SchemaForm[]>(`${ds(dataSource)}/schema/connectionGroupAttributes`)
}

export function getSharingProfileAttributes(dataSource: string): Promise<SchemaForm[]> {
  return request<SchemaForm[]>(`${ds(dataSource)}/schema/sharingProfileAttributes`)
}

// ---- Connections & Connection Groups ---------------------------------------

export function getConnectionTree(
  dataSource: string,
  signal?: AbortSignal,
  permissions?: ObjectPermissionType[],
): Promise<ConnectionGroup> {
  return request<ConnectionGroup>(`${ds(dataSource)}/connectionGroups/ROOT/tree`, {
    signal,
    query: permissions ? { permission: permissions } : undefined,
  })
}

export async function getAllConnectionTrees(
  dataSources: string[],
  signal?: AbortSignal,
): Promise<DataSourceTree[]> {
  const results = await Promise.allSettled(dataSources.map((d) => getConnectionTree(d, signal)))
  const trees: DataSourceTree[] = []
  results.forEach((result, i) => {
    if (result.status === 'fulfilled') trees.push({ dataSource: dataSources[i], root: result.value })
  })
  if (!trees.length) {
    const firstError = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')
    if (firstError) throw firstError.reason
  }
  return trees
}

export function getConnection(dataSource: string, id: string): Promise<Connection> {
  return request<Connection>(`${ds(dataSource)}/connections/${encodeURIComponent(id)}`)
}

export function getConnectionParameters(
  dataSource: string,
  id: string,
): Promise<Record<string, string>> {
  return request<Record<string, string>>(
    `${ds(dataSource)}/connections/${encodeURIComponent(id)}/parameters`,
  )
}

export function createConnection(
  dataSource: string,
  connection: Omit<Connection, 'identifier'>,
): Promise<Connection> {
  return request<Connection>(`${ds(dataSource)}/connections`, { method: 'POST', json: connection })
}

export function updateConnection(dataSource: string, connection: Connection): Promise<void> {
  return request<void>(
    `${ds(dataSource)}/connections/${encodeURIComponent(connection.identifier)}`,
    { method: 'PUT', json: connection },
  )
}

export function deleteConnection(dataSource: string, id: string): Promise<void> {
  return request<void>(`${ds(dataSource)}/connections/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
}

export function patchConnections(
  dataSource: string,
  patches: PatchOperation[],
): Promise<PatchResponse> {
  return request<PatchResponse>(`${ds(dataSource)}/connections`, {
    method: 'PATCH',
    json: patches,
  })
}

export function getConnectionGroup(dataSource: string, id: string): Promise<ConnectionGroup> {
  return request<ConnectionGroup>(`${ds(dataSource)}/connectionGroups/${encodeURIComponent(id)}`)
}

export function createConnectionGroup(
  dataSource: string,
  group: Omit<ConnectionGroup, 'identifier'>,
): Promise<ConnectionGroup> {
  return request<ConnectionGroup>(`${ds(dataSource)}/connectionGroups`, {
    method: 'POST',
    json: group,
  })
}

export function updateConnectionGroup(
  dataSource: string,
  group: ConnectionGroup,
): Promise<void> {
  return request<void>(
    `${ds(dataSource)}/connectionGroups/${encodeURIComponent(group.identifier)}`,
    { method: 'PUT', json: group },
  )
}

export function deleteConnectionGroup(dataSource: string, id: string): Promise<void> {
  return request<void>(`${ds(dataSource)}/connectionGroups/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
}

// ---- Sharing Profiles -------------------------------------------------------

export function getSharingProfile(dataSource: string, id: string): Promise<SharingProfile> {
  return request<SharingProfile>(`${ds(dataSource)}/sharingProfiles/${encodeURIComponent(id)}`)
}

export function getSharingProfileParameters(
  dataSource: string,
  id: string,
): Promise<Record<string, string>> {
  return request<Record<string, string>>(
    `${ds(dataSource)}/sharingProfiles/${encodeURIComponent(id)}/parameters`,
  )
}

export function createSharingProfile(
  dataSource: string,
  profile: Omit<SharingProfile, 'identifier'>,
): Promise<SharingProfile> {
  return request<SharingProfile>(`${ds(dataSource)}/sharingProfiles`, {
    method: 'POST',
    json: profile,
  })
}

export function updateSharingProfile(
  dataSource: string,
  profile: SharingProfile,
): Promise<void> {
  return request<void>(
    `${ds(dataSource)}/sharingProfiles/${encodeURIComponent(profile.identifier)}`,
    { method: 'PUT', json: profile },
  )
}

export function deleteSharingProfile(dataSource: string, id: string): Promise<void> {
  return request<void>(`${ds(dataSource)}/sharingProfiles/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
}

// ---- Active Sessions --------------------------------------------------------

export function getActiveConnections(
  dataSource: string,
): Promise<Record<string, ActiveConnection>> {
  return request<Record<string, ActiveConnection>>(`${ds(dataSource)}/activeConnections`)
}

export function killActiveConnections(
  dataSource: string,
  identifiers: string[],
  reason?: string,
): Promise<void> {
  const trimmed = reason?.trim()
  return request<void>(`${ds(dataSource)}/activeConnections`, {
    method: 'PATCH',
    headers: trimmed
      ? {
          'X-Audit-Reason': encodeURIComponent(trimmed),
          'X-Audit-Reason-Encoding': 'uri',
        }
      : undefined,
    json: identifiers.map((id) => ({ op: 'remove', path: `/${id}` })),
  })
}

// ---- Users ------------------------------------------------------------------

export function getUsers(
  dataSource: string,
  permissions?: ObjectPermissionType[],
): Promise<Record<string, User>> {
  return request<Record<string, User>>(`${ds(dataSource)}/users`, {
    query: permissions ? { permission: permissions } : undefined,
  })
}

export function getUser(dataSource: string, username: string): Promise<User> {
  return request<User>(`${ds(dataSource)}/users/${encodeURIComponent(username)}`)
}

export function createUser(dataSource: string, user: User): Promise<User> {
  return request<User>(`${ds(dataSource)}/users`, { method: 'POST', json: user })
}

export function updateUser(dataSource: string, user: User): Promise<void> {
  return request<void>(`${ds(dataSource)}/users/${encodeURIComponent(user.username)}`, {
    method: 'PUT',
    json: user,
  })
}

export function deleteUser(dataSource: string, username: string): Promise<void> {
  return request<void>(`${ds(dataSource)}/users/${encodeURIComponent(username)}`, {
    method: 'DELETE',
  })
}

export function changePassword(
  dataSource: string,
  username: string,
  oldPassword: string,
  newPassword: string,
): Promise<void> {
  return request<void>(`${ds(dataSource)}/users/${encodeURIComponent(username)}/password`, {
    method: 'PUT',
    json: { oldPassword, newPassword },
  })
}

// ---- User Groups ------------------------------------------------------------

export function getUserGroups(
  dataSource: string,
  permissions?: ObjectPermissionType[],
): Promise<Record<string, UserGroup>> {
  return request<Record<string, UserGroup>>(`${ds(dataSource)}/userGroups`, {
    query: permissions ? { permission: permissions } : undefined,
  })
}

export function getUserGroup(dataSource: string, identifier: string): Promise<UserGroup> {
  return request<UserGroup>(`${ds(dataSource)}/userGroups/${encodeURIComponent(identifier)}`)
}

export function createUserGroup(dataSource: string, group: UserGroup): Promise<UserGroup> {
  return request<UserGroup>(`${ds(dataSource)}/userGroups`, { method: 'POST', json: group })
}

export function updateUserGroup(dataSource: string, group: UserGroup): Promise<void> {
  return request<void>(`${ds(dataSource)}/userGroups/${encodeURIComponent(group.identifier)}`, {
    method: 'PUT',
    json: group,
  })
}

export function deleteUserGroup(dataSource: string, identifier: string): Promise<void> {
  return request<void>(`${ds(dataSource)}/userGroups/${encodeURIComponent(identifier)}`, {
    method: 'DELETE',
  })
}

// ---- Permissions & Memberships ---------------------------------------------

export function getEffectivePermissions(dataSource: string): Promise<Permissions> {
  return request<Permissions>(`${ds(dataSource)}/self/effectivePermissions`)
}

export function getEntityPermissions(
  dataSource: string,
  entityType: 'users' | 'userGroups',
  identifier: string,
): Promise<Permissions> {
  return request<Permissions>(
    `${ds(dataSource)}/${entityType}/${encodeURIComponent(identifier)}/permissions`,
  )
}

export function patchEntityPermissions(
  dataSource: string,
  entityType: 'users' | 'userGroups',
  identifier: string,
  add: Partial<Permissions>,
  remove: Partial<Permissions>,
): Promise<void> {
  const patches: PatchOperation[] = []
  const pushSet = (op: 'add' | 'remove', perms: Partial<Permissions>) => {
    const objectMaps: Array<[keyof Permissions, string]> = [
      ['connectionPermissions', '/connectionPermissions'],
      ['connectionGroupPermissions', '/connectionGroupPermissions'],
      ['sharingProfilePermissions', '/sharingProfilePermissions'],
      ['activeConnectionPermissions', '/activeConnectionPermissions'],
      ['userPermissions', '/userPermissions'],
      ['userGroupPermissions', '/userGroupPermissions'],
    ]
    for (const [key, basePath] of objectMaps) {
      const map = perms[key] as Record<string, ObjectPermissionType[]> | undefined
      if (!map) continue
      for (const [id, types] of Object.entries(map)) {
        for (const val of types) {
          patches.push({ op, path: `${basePath}/${id}`, value: val })
        }
      }
    }
    for (const sys of (perms.systemPermissions ?? []) as SystemPermissionType[]) {
      patches.push({ op, path: '/systemPermissions', value: sys })
    }
  }
  pushSet('add', add)
  pushSet('remove', remove)
  if (!patches.length) return Promise.resolve()
  return request<void>(
    `${ds(dataSource)}/${entityType}/${encodeURIComponent(identifier)}/permissions`,
    { method: 'PATCH', json: patches },
  )
}

export function getParentUserGroups(
  dataSource: string,
  entityType: 'users' | 'userGroups',
  identifier: string,
): Promise<string[]> {
  return request<string[]>(
    `${ds(dataSource)}/${entityType}/${encodeURIComponent(identifier)}/userGroups`,
  )
}

export function patchParentUserGroups(
  dataSource: string,
  entityType: 'users' | 'userGroups',
  identifier: string,
  add: string[],
  remove: string[],
): Promise<void> {
  const patches: PatchOperation[] = [
    ...add.map((value) => ({ op: 'add' as const, path: '/', value })),
    ...remove.map((value) => ({ op: 'remove' as const, path: '/', value })),
  ]
  if (!patches.length) return Promise.resolve()
  return request<void>(
    `${ds(dataSource)}/${entityType}/${encodeURIComponent(identifier)}/userGroups`,
    { method: 'PATCH', json: patches },
  )
}

export function getMemberUsers(dataSource: string, groupId: string): Promise<string[]> {
  return request<string[]>(
    `${ds(dataSource)}/userGroups/${encodeURIComponent(groupId)}/memberUsers`,
  )
}

export function patchMemberUsers(
  dataSource: string,
  groupId: string,
  add: string[],
  remove: string[],
): Promise<void> {
  const patches: PatchOperation[] = [
    ...add.map((value) => ({ op: 'add' as const, path: '/', value })),
    ...remove.map((value) => ({ op: 'remove' as const, path: '/', value })),
  ]
  if (!patches.length) return Promise.resolve()
  return request<void>(
    `${ds(dataSource)}/userGroups/${encodeURIComponent(groupId)}/memberUsers`,
    { method: 'PATCH', json: patches },
  )
}

export function getMemberUserGroups(dataSource: string, groupId: string): Promise<string[]> {
  return request<string[]>(
    `${ds(dataSource)}/userGroups/${encodeURIComponent(groupId)}/memberUserGroups`,
  )
}

export function patchMemberUserGroups(
  dataSource: string,
  groupId: string,
  add: string[],
  remove: string[],
): Promise<void> {
  const patches: PatchOperation[] = [
    ...add.map((value) => ({ op: 'add' as const, path: '/', value })),
    ...remove.map((value) => ({ op: 'remove' as const, path: '/', value })),
  ]
  if (!patches.length) return Promise.resolve()
  return request<void>(
    `${ds(dataSource)}/userGroups/${encodeURIComponent(groupId)}/memberUserGroups`,
    { method: 'PATCH', json: patches },
  )
}

// ---- History & Recordings ---------------------------------------------------

export function getConnectionHistory(
  dataSource: string,
  connectionId: string,
): Promise<ConnectionHistoryEntry[]> {
  return request<ConnectionHistoryEntry[]>(
    `${ds(dataSource)}/connections/${encodeURIComponent(connectionId)}/history`,
  )
}

export function getGlobalHistory(
  dataSource: string,
  options?: { contains?: string[]; order?: string[] },
): Promise<ConnectionHistoryEntry[]> {
  return request<ConnectionHistoryEntry[]>(`${ds(dataSource)}/history/connections`, {
    query: {
      contains: options?.contains?.length ? options.contains : undefined,
      order: options?.order?.length ? options.order : ['-startDate'],
    },
  })
}

export function recordingLogUrl(
  dataSource: string,
  historyIdentifier: string,
  logName: string,
): string {
  return apiUrl(
    `${ds(dataSource)}/history/connections/${encodeURIComponent(historyIdentifier)}/logs/${encodeURIComponent(logName)}`,
  )
}

// ---- Tunnel Sharing & Protocol Metadata ------------------------------------

export function getTunnelProtocol(tunnelUuid: string): Promise<ProtocolInfo> {
  return request<ProtocolInfo>(`session/tunnels/${encodeURIComponent(tunnelUuid)}/protocol`)
}

export function getTunnelSharingProfiles(
  tunnelUuid: string,
): Promise<Record<string, SharingProfile>> {
  return request<Record<string, SharingProfile>>(
    `session/tunnels/${encodeURIComponent(tunnelUuid)}/activeConnection/connection/sharingProfiles`,
  )
}

export function getTunnelSharingCredentials(
  tunnelUuid: string,
  sharingProfileId: string,
): Promise<UserCredentials> {
  return request<UserCredentials>(
    `session/tunnels/${encodeURIComponent(tunnelUuid)}/activeConnection/sharingCredentials/${encodeURIComponent(sharingProfileId)}`,
  )
}

/** Build a shareable URL from tunnel sharing credentials (compatible with Guacamole share links). */
export function buildShareLink(credentials: UserCredentials): string {
  const url = new URL(window.location.origin + '/')
  for (const field of credentials.expected ?? []) {
    const val = credentials.values?.[field.name]
    if (val !== undefined) url.searchParams.set(field.name, val)
  }
  return url.toString()
}
