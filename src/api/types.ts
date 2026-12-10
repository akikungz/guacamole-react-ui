/**
 * Types mirroring the Guacamole REST API (guacamole-client 1.5 / 1.6).
 */

export type ApiErrorType =
  | 'BAD_REQUEST'
  | 'INVALID_CREDENTIALS'
  | 'INSUFFICIENT_CREDENTIALS'
  | 'INTERNAL_ERROR'
  | 'NOT_FOUND'
  | 'PERMISSION_DENIED'
  | 'STREAM_ERROR'
  | 'TOO_MANY_REQUESTS'

/** A form field the server expects during authentication (e.g. TOTP code). */
export interface ExpectedField {
  name: string
  type: string
  redirectUrl?: string
  options?: string[]
}

export interface TranslatableMessage {
  key: string
  variables?: Record<string, string>
}

export interface ApiErrorBody {
  message: string
  translatableMessage?: TranslatableMessage | null
  statusCode?: number | null
  expected?: ExpectedField[] | null
  type: ApiErrorType
}

export interface AuthResult {
  authToken: string
  username: string
  dataSource: string
  availableDataSources: string[]
}

export type ConnectionGroupType = 'ORGANIZATIONAL' | 'BALANCING'

export interface Connection {
  identifier: string
  name: string
  parentIdentifier: string
  protocol: string
  attributes?: Record<string, string | null>
  activeConnections?: number
  lastActive?: number
}

export interface ConnectionGroup {
  identifier: string
  name: string
  parentIdentifier?: string
  type: ConnectionGroupType
  attributes?: Record<string, string | null>
  activeConnections?: number
  childConnections?: Connection[]
  childConnectionGroups?: ConnectionGroup[]
}

export interface ActiveConnection {
  identifier: string
  connectionIdentifier?: string
  sharingProfileIdentifier?: string
  startDate?: number
  remoteHost?: string
  username?: string
  connectable?: boolean
}

export interface Permissions {
  connectionPermissions: Record<string, string[]>
  connectionGroupPermissions: Record<string, string[]>
  sharingProfilePermissions: Record<string, string[]>
  activeConnectionPermissions: Record<string, string[]>
  userPermissions: Record<string, string[]>
  userGroupPermissions: Record<string, string[]>
  systemPermissions: string[]
}

export interface ConnectionHistoryEntry {
  connectionIdentifier: string
  connectionName: string
  username: string
  remoteHost?: string
  startDate: number
  endDate?: number | null
  active: boolean
}

/** Tree from one data source, tagged with the data source it came from. */
export interface DataSourceTree {
  dataSource: string
  root: ConnectionGroup
}
