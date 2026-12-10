import { request } from './http'
import type {
  ActiveConnection,
  AuthResult,
  Connection,
  ConnectionGroup,
  ConnectionHistoryEntry,
  DataSourceTree,
  Permissions,
} from './types'

const ds = (dataSource: string) => `session/data/${encodeURIComponent(dataSource)}`

// ---- Authentication ---------------------------------------------------------

/** POST /api/tokens with arbitrary credential fields (username, password, guac-totp, ...). */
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

// ---- Connections ------------------------------------------------------------

export function getConnectionTree(dataSource: string, signal?: AbortSignal): Promise<ConnectionGroup> {
  return request<ConnectionGroup>(`${ds(dataSource)}/connectionGroups/ROOT/tree`, { signal })
}

/**
 * Fetch the connection tree from every available data source. Data sources
 * that fail (e.g. "postgresql-shared" for users without share keys) are skipped.
 */
export async function getAllConnectionTrees(dataSources: string[], signal?: AbortSignal): Promise<DataSourceTree[]> {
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

export function getConnectionGroup(dataSource: string, id: string): Promise<ConnectionGroup> {
  return request<ConnectionGroup>(`${ds(dataSource)}/connectionGroups/${encodeURIComponent(id)}`)
}

// ---- Active sessions --------------------------------------------------------

export function getActiveConnections(dataSource: string): Promise<Record<string, ActiveConnection>> {
  return request<Record<string, ActiveConnection>>(`${ds(dataSource)}/activeConnections`)
}

/** Forcibly disconnect the given active connections (JSON Patch "remove"). */
export function killActiveConnections(dataSource: string, identifiers: string[]): Promise<void> {
  return request<void>(`${ds(dataSource)}/activeConnections`, {
    method: 'PATCH',
    json: identifiers.map((id) => ({ op: 'remove', path: `/${id}` })),
  })
}

// ---- Users / permissions ----------------------------------------------------

export function getEffectivePermissions(dataSource: string): Promise<Permissions> {
  return request<Permissions>(`${ds(dataSource)}/self/effectivePermissions`)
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

// ---- History ----------------------------------------------------------------

export function getConnectionHistory(dataSource: string, connectionId: string): Promise<ConnectionHistoryEntry[]> {
  return request<ConnectionHistoryEntry[]>(
    `${ds(dataSource)}/connections/${encodeURIComponent(connectionId)}/history`,
  )
}
