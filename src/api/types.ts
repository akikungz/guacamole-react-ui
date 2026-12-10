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

// ---- Schemas & Forms --------------------------------------------------------

export interface SchemaField {
  name: string
  type: string
  options?: string[] | null
}

export interface SchemaForm {
  name?: string | null
  fields: SchemaField[]
}

export interface ProtocolInfo {
  name: string
  connectionForms: SchemaForm[]
  sharingProfileForms?: SchemaForm[]
}

// ---- Connections, Groups, Sharing Profiles ----------------------------------

export type ConnectionGroupType = 'ORGANIZATIONAL' | 'BALANCING'

export interface SharingProfile {
  identifier: string
  name: string
  primaryConnectionIdentifier: string
  parameters?: Record<string, string>
  attributes?: Record<string, string | null>
}

export interface Connection {
  identifier: string
  name: string
  parentIdentifier: string
  protocol: string
  parameters?: Record<string, string>
  attributes?: Record<string, string | null>
  activeConnections?: number
  lastActive?: number
  sharingProfiles?: SharingProfile[]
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

// ---- Users, User Groups, Permissions ----------------------------------------

export interface User {
  username: string
  password?: string
  disabled?: boolean
  lastActive?: number
  attributes?: Record<string, string | null>
}

export interface UserGroup {
  identifier: string
  disabled?: boolean
  attributes?: Record<string, string | null>
}

export type SystemPermissionType =
  | 'ADMINISTER'
  | 'CREATE_USER'
  | 'CREATE_USER_GROUP'
  | 'CREATE_CONNECTION'
  | 'CREATE_CONNECTION_GROUP'
  | 'CREATE_SHARING_PROFILE'

export type ObjectPermissionType = 'READ' | 'UPDATE' | 'DELETE' | 'ADMINISTER'

export interface Permissions {
  connectionPermissions: Record<string, ObjectPermissionType[]>
  connectionGroupPermissions: Record<string, ObjectPermissionType[]>
  sharingProfilePermissions: Record<string, ObjectPermissionType[]>
  activeConnectionPermissions: Record<string, ObjectPermissionType[]>
  userPermissions: Record<string, ObjectPermissionType[]>
  userGroupPermissions: Record<string, ObjectPermissionType[]>
  systemPermissions: SystemPermissionType[]
}

export interface PatchOperation {
  op: 'add' | 'remove' | 'replace'
  path: string
  value?: unknown
}

export interface PatchFailure {
  op: string
  path: string
  identifier?: string
  error?: ApiErrorBody
}

export interface PatchResponse {
  patches: Array<{
    op: string
    path: string
    identifier?: string
    error?: ApiErrorBody
  }>
}

// ---- History & Recordings ---------------------------------------------------

export interface ActivityLog {
  type: 'GUACAMOLE_SESSION_RECORDING' | 'SERVER_LOG' | string
  description?: TranslatableMessage
}

export interface ConnectionHistoryEntry {
  identifier?: string
  uuid?: string
  connectionIdentifier: string
  connectionName: string
  sharingProfileIdentifier?: string | null
  sharingProfileName?: string | null
  username: string
  remoteHost?: string
  startDate: number
  endDate?: number | null
  active: boolean
  attributes?: Record<string, string | null>
  logs?: Record<string, ActivityLog>
}

// ---- Tunnel Sharing ---------------------------------------------------------

export interface UserCredentials {
  expected: ExpectedField[]
  values: Record<string, string>
}

/** Tree from one data source, tagged with the data source it came from. */
export interface DataSourceTree {
  dataSource: string
  root: ConnectionGroup
}
