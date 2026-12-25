import { customApiUrl } from '../config'
import { currentToken } from './http'
import type { OrganizationBranding } from '../lib/branding'
import type { ConnectionTemplate } from '../lib/connectionTemplates'
import type { UserPreferences } from '../lib/preferences'
import type { FavoriteConnection } from '../lib/favorites'
import type { RecentConnection } from '../lib/recentConnections'
import type { SecurityPolicy } from '../lib/securityPolicy'

export class CustomApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, message: string, code = 'CUSTOM_API_ERROR') {
    super(message)
    this.name = 'CustomApiError'
    this.status = status
    this.code = code
  }
}

async function customRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
    json?: unknown
    auth?: boolean
  } = {},
): Promise<T> {
  const { method = 'GET', json, auth = true } = options
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (auth) {
    const token = currentToken()
    if (token) headers['Guacamole-Token'] = token
  }
  let body: BodyInit | undefined
  if (json !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(json)
  }

  let res: Response
  try {
    res = await fetch(customApiUrl(path), {
      method,
      headers,
      body,
      credentials: 'same-origin',
    })
  } catch {
    throw new CustomApiError(0, 'Customization API is unreachable.', 'NETWORK_ERROR')
  }

  if (res.status === 204) return undefined as T

  const contentType = res.headers.get('content-type') ?? ''
  const text = await res.text()
  let parsed: unknown = null
  if (text && contentType.includes('json')) {
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = null
    }
  }

  if (!res.ok) {
    const errObj = (parsed ?? {}) as { error?: string; code?: string }
    throw new CustomApiError(
      res.status,
      errObj.error || `Customization API request failed (HTTP ${res.status})`,
      errObj.code || 'HTTP_ERROR',
    )
  }

  if (!contentType.includes('json')) {
    throw new CustomApiError(502, 'Customization API returned a non-JSON response.', 'INVALID_RESPONSE')
  }

  return parsed as T
}

// ---- Capabilities -----------------------------------------------------------

export interface CustomApiCapabilities {
  username: string
  dataSource: string
  isAdmin: boolean
  isAuditor?: boolean
  isSocOperator?: boolean
  canManageTemplates: boolean
  isAnonymous?: boolean
  groups?: string[]
  roles?: string[]
  permissions?: string[]
  vaultKeyExplicit?: boolean | null
}

// ---- Enterprise Custom Roles (RBAC) -----------------------------------------

export interface BastionPermissionMeta {
  id: string
  label: string
  category: string
  description: string
}

export interface BastionRole {
  id: string
  slug: string
  name: string
  description: string
  isSystem: boolean
  permissions: string[]
  assignedUsers: string[]
  assignedGroups: string[]
  createdBy?: string | null
  updatedBy?: string | null
  createdAt: string
  updatedAt: string
}

export interface UpsertRoleInput {
  slug: string
  name: string
  description: string
  permissions: string[]
}

export function fetchRolePermissions(): Promise<BastionPermissionMeta[]> {
  return customRequest<BastionPermissionMeta[]>('roles/permissions')
}

export function fetchRoles(): Promise<BastionRole[]> {
  return customRequest<BastionRole[]>('roles')
}

export function createRole(input: UpsertRoleInput): Promise<BastionRole> {
  return customRequest<BastionRole>('roles', { method: 'POST', json: input })
}

export function updateRole(id: string, input: UpsertRoleInput): Promise<BastionRole> {
  return customRequest<BastionRole>(`roles/${encodeURIComponent(id)}`, {
    method: 'PUT',
    json: input,
  })
}

export function deleteRole(id: string): Promise<void> {
  return customRequest<void>(`roles/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function updateRoleAssignments(
  id: string,
  input: { users: string[]; groups: string[] },
): Promise<BastionRole> {
  return customRequest<BastionRole>(`roles/${encodeURIComponent(id)}/assignments`, {
    method: 'PUT',
    json: input,
  })
}

export function fetchSubjectRoles(
  subjectType: 'user' | 'group',
  subjectName: string,
): Promise<{ roleIds: string[] }> {
  return customRequest<{ roleIds: string[] }>(
    `roles/by-subject/${encodeURIComponent(subjectType)}/${encodeURIComponent(subjectName)}`,
  )
}

export function updateSubjectRoles(
  subjectType: 'user' | 'group',
  subjectName: string,
  roleIds: string[],
): Promise<{ roleIds: string[] }> {
  return customRequest<{ roleIds: string[] }>(
    `roles/by-subject/${encodeURIComponent(subjectType)}/${encodeURIComponent(subjectName)}`,
    {
      method: 'PUT',
      json: { roleIds },
    },
  )
}

export function fetchCustomApiCapabilities(): Promise<CustomApiCapabilities> {
  return customRequest<CustomApiCapabilities>('me/capabilities')
}

// ---- Branding ---------------------------------------------------------------

export interface ServerBranding extends OrganizationBranding {
  updatedBy?: string | null
  updatedAt?: string
}

export function fetchServerBranding(): Promise<ServerBranding> {
  return customRequest<ServerBranding>('branding', { auth: false })
}

export function putServerBranding(branding: OrganizationBranding): Promise<ServerBranding> {
  return customRequest<ServerBranding>('branding', { method: 'PUT', json: branding })
}

export function deleteServerBranding(): Promise<ServerBranding> {
  return customRequest<ServerBranding>('branding', { method: 'DELETE' })
}

// ---- Connection Templates ---------------------------------------------------

export interface TemplateInput {
  name: string
  description: string
  protocol: string
  parameters: Record<string, string>
  attributes?: Record<string, string | null>
}

export function fetchServerTemplates(): Promise<ConnectionTemplate[]> {
  return customRequest<ConnectionTemplate[]>('templates')
}

export function postServerTemplate(input: TemplateInput): Promise<ConnectionTemplate> {
  return customRequest<ConnectionTemplate>('templates', { method: 'POST', json: input })
}

export function putServerTemplate(id: string, input: TemplateInput): Promise<ConnectionTemplate> {
  return customRequest<ConnectionTemplate>(`templates/${encodeURIComponent(id)}`, {
    method: 'PUT',
    json: input,
  })
}

export function deleteServerTemplate(id: string): Promise<void> {
  return customRequest<void>(`templates/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function postImportServerTemplates(items: TemplateInput[]): Promise<ConnectionTemplate[]> {
  return customRequest<ConnectionTemplate[]>('templates/import', { method: 'POST', json: items })
}

// ---- User Preferences -------------------------------------------------------

export function fetchServerPreferences(): Promise<UserPreferences | null> {
  return customRequest<UserPreferences | null>('preferences')
}

export function putServerPreferences(prefs: UserPreferences): Promise<UserPreferences> {
  return customRequest<UserPreferences>('preferences', { method: 'PUT', json: prefs })
}

// ---- Recent Connections -----------------------------------------------------

export function fetchServerRecents(): Promise<RecentConnection[]> {
  return customRequest<RecentConnection[]>('recent')
}

export function putServerRecent(entry: {
  identifier: RecentConnection['identifier']
  name: string
  protocol?: string
  thumbnail?: string
}): Promise<RecentConnection> {
  return customRequest<RecentConnection>('recent', { method: 'PUT', json: entry })
}

export function deleteServerRecent(key: string): Promise<void> {
  const encoded = key
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')
  return customRequest<void>(`recent/${encoded}`, { method: 'DELETE' })
}

// ---- Security & Watermark Policy -------------------------------------------

export interface ServerSecurityPolicy extends SecurityPolicy {
  updatedBy?: string | null
  updatedAt?: string
}

export function fetchServerSecurityPolicy(): Promise<ServerSecurityPolicy> {
  return customRequest<ServerSecurityPolicy>('security-policy')
}

export function putServerSecurityPolicy(policy: SecurityPolicy): Promise<ServerSecurityPolicy> {
  return customRequest<ServerSecurityPolicy>('security-policy', { method: 'PUT', json: policy })
}

export function deleteServerSecurityPolicy(): Promise<ServerSecurityPolicy> {
  return customRequest<ServerSecurityPolicy>('security-policy', { method: 'DELETE' })
}

// ---- Favorite Connections ---------------------------------------------------

export function fetchServerFavorites(): Promise<FavoriteConnection[]> {
  return customRequest<FavoriteConnection[]>('favorites')
}

export function putServerFavorite(entry: {
  identifier: FavoriteConnection['identifier']
  name: string
  protocol?: string
}): Promise<FavoriteConnection> {
  return customRequest<FavoriteConnection>('favorites', { method: 'PUT', json: entry })
}

export function deleteServerFavorite(key: string): Promise<void> {
  const encoded = key
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')
  return customRequest<void>(`favorites/${encoded}`, { method: 'DELETE' })
}

// ---- Governance & Session Audit Log -----------------------------------------

export interface AuditEvent {
  seq: number
  id: string
  eventType: string
  actor: string
  actorIp: string
  targetType: string
  targetName: string
  reason: string
  detail: Record<string, unknown>
  createdAt: number
  prevHash: string
  eventHash: string
}

export interface AuditEventPage {
  items: AuditEvent[]
  total: number
  limit: number
  offset: number
}

export interface AuditVerifyResult {
  valid: boolean
  checkedCount: number
  headHash: string | null
  brokenAtSeq: number | null
  brokenEventId: string | null
}

export interface SessionAccessGrant {
  event: AuditEvent
  grantToken: string
  expiresAt: number
}

export interface AuditQueryOptions {
  search?: string
  eventType?: string
  actor?: string
  from?: number
  to?: number
  limit?: number
  offset?: number
}

function buildAuditQueryString(params?: AuditQueryOptions): string {
  const qs = new URLSearchParams()
  if (params?.search) qs.set('search', params.search)
  if (params?.eventType) qs.set('eventType', params.eventType)
  if (params?.actor) qs.set('actor', params.actor)
  if (params?.from !== undefined) qs.set('from', String(params.from))
  if (params?.to !== undefined) qs.set('to', String(params.to))
  if (params?.limit !== undefined) qs.set('limit', String(params.limit))
  if (params?.offset !== undefined) qs.set('offset', String(params.offset))
  return qs.toString() ? `?${qs.toString()}` : ''
}

export function fetchAuditEvents(params?: AuditQueryOptions): Promise<AuditEventPage> {
  return customRequest<AuditEventPage>(`audit/events${buildAuditQueryString(params)}`)
}

export function verifyAuditChain(): Promise<AuditVerifyResult> {
  return customRequest<AuditVerifyResult>('audit/verify')
}

export async function downloadServerAuditCsv(params?: AuditQueryOptions): Promise<void> {
  const headers: Record<string, string> = {}
  const token = currentToken()
  if (token) headers['Guacamole-Token'] = token

  const res = await fetch(customApiUrl(`audit/export.csv${buildAuditQueryString(params)}`), {
    method: 'GET',
    headers,
    credentials: 'same-origin',
  })
  if (!res.ok) {
    throw new CustomApiError(res.status, `Unable to export audit CSV (HTTP ${res.status}).`, 'EXPORT_ERROR')
  }
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `bastion-audit-log-${new Date().toISOString().slice(0, 10)}.csv`
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

export function postSessionAccessAudit(payload: {
  dataSource: string
  targetType: 'c' | 'g' | 'a'
  targetId: string
  connectionName: string
  protocol?: string
  ticketId?: string
  reason: string
}): Promise<SessionAccessGrant> {
  return customRequest<SessionAccessGrant>('audit/session-access', { method: 'POST', json: payload })
}

export function postSessionKeepalive(): Promise<{ ok: boolean; refreshedTunnels: number }> {
  return customRequest<{ ok: boolean; refreshedTunnels: number }>('sessions/keepalive', {
    method: 'POST',
  })
}

// ---- Shared Accounts (Central Credential Vault) -----------------------------

/**
 * Sentinel connection parameter sent when linking a connection to a Shared Account.
 * The Bastion gateway resolves the encrypted account server-side, injects credentials,
 * and strips this key before forwarding the connection payload to Apache Guacamole.
 */
export const CREDENTIAL_SENTINEL_PARAM = '__credential_id'

export type SharedCredentialAuthType = 'password' | 'ssh-key'
export type SharedCredentialVisibility = 'all' | 'restricted'

export interface SharedCredential {
  id: string
  name: string
  description: string
  authType: SharedCredentialAuthType
  username: string
  domain: string
  hasPassword: boolean
  hasPrivateKey: boolean
  hasPassphrase: boolean
  linkedConnections: number
  visibility: SharedCredentialVisibility
  allowedUsers: string[]
  allowedGroups: string[]
  createdBy?: string | null
  updatedBy?: string | null
  createdAt: number
  updatedAt: number
}

export interface UpsertCredentialInput {
  name: string
  description?: string
  authType: SharedCredentialAuthType
  username: string
  domain?: string
  password?: string
  privateKey?: string
  passphrase?: string
  clearPassphrase?: boolean
  visibility?: SharedCredentialVisibility
  allowedUsers?: string[]
  allowedGroups?: string[]
}

export function isCredentialCompatibleWithProtocol(
  credential: Pick<SharedCredential, 'authType'>,
  protocol: string,
): boolean {
  const proto = protocol.trim().toLowerCase()
  if (credential.authType === 'ssh-key') return proto === 'ssh'
  return proto === 'ssh' || proto === 'rdp' || proto === 'vnc' || proto === 'telnet'
}

export function formatCredentialSummary(cred: Pick<SharedCredential, 'username' | 'domain' | 'authType'>): string {
  const identity = cred.domain ? `${cred.domain}\\${cred.username}` : cred.username
  const method = cred.authType === 'ssh-key' ? 'SSH Key' : 'Password'
  return `${identity} · ${method}`
}

export function fetchSharedCredentials(): Promise<SharedCredential[]> {
  return customRequest<SharedCredential[]>('credentials')
}

export async function fetchCredentialBindings(
  dataSource: string,
): Promise<Record<string, string>> {
  const qs = dataSource ? `?dataSource=${encodeURIComponent(dataSource)}` : ''
  const res = await customRequest<{ bindings: Record<string, string> }>(`credentials/bindings${qs}`)
  return res.bindings ?? {}
}

export function postSharedCredential(input: UpsertCredentialInput): Promise<SharedCredential> {
  return customRequest<SharedCredential>('credentials', { method: 'POST', json: input })
}

export function putSharedCredential(
  id: string,
  input: UpsertCredentialInput,
): Promise<SharedCredential> {
  return customRequest<SharedCredential>(`credentials/${encodeURIComponent(id)}`, {
    method: 'PUT',
    json: input,
  })
}

export function deleteSharedCredential(id: string): Promise<void> {
  return customRequest<void>(`credentials/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

// ---- Auditor Read-Only History & Recording Playback -------------------------

export function fetchAuditorHistory(options?: {
  search?: string
  order?: 'startDate' | '-startDate'
  limit?: number
}): Promise<import('./types').ConnectionHistoryEntry[]> {
  const qs = new URLSearchParams()
  if (options?.search?.trim()) qs.set('search', options.search.trim())
  if (options?.order) qs.set('order', options.order)
  if (options?.limit) qs.set('limit', String(options.limit))
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return customRequest<import('./types').ConnectionHistoryEntry[]>(`history/connections${suffix}`)
}

export function auditorRecordingLogUrl(historyIdentifier: string, logName: string): string {
  return customApiUrl(
    `history/connections/${encodeURIComponent(historyIdentifier)}/logs/${encodeURIComponent(logName)}`,
  )
}

// ---- SOC Operator Active Session Management ---------------------------------

export interface SocActiveSession {
  sessionId: string
  dataSource: string
  targetType: string
  targetId: string
  connectionName: string
  protocol: string
  username: string
  remoteHost: string
  startDate: number
  idleSeconds: number
}

export function fetchSocSessions(): Promise<SocActiveSession[]> {
  return customRequest<SocActiveSession[]>('soc/sessions')
}

export function terminateSocSession(sessionId: string, reason?: string): Promise<{ ok: boolean; sessionId: string }> {
  return customRequest<{ ok: boolean; sessionId: string }>(
    `soc/sessions/${encodeURIComponent(sessionId)}/terminate`,
    { method: 'POST', json: { reason: reason?.trim() ?? '' } },
  )
}

// ---- Identity Providers & Directory Sync (OIDC / SAML 2.0 / LDAP) ----------

export type IdentityProviderType = 'oidc' | 'saml' | 'ldap'

export interface IdentityProviderConfig {
  baseUrl?: string
  issuerUrl?: string
  jwksUrl?: string
  clientId?: string
  redirectUri?: string
  usernameClaim?: string
  groupsClaim?: string
  // SAML 2.0 Service Provider
  idpMetadataUrl?: string
  idpEntityId?: string
  idpSsoUrl?: string
  idpCertificatePem?: string
  spEntityId?: string
  acsUrl?: string
  groupsAttribute?: string
  // LDAP / Active Directory
  hostname?: string
  port?: number | null
  encryptionMethod?: string
  userBaseDn?: string
  groupBaseDn?: string
  bindDn?: string
  usernameAttribute?: string
  groupNameAttribute?: string
  memberAttribute?: string
  userSearchFilter?: string
  groupSearchFilter?: string
  // Enterprise PKI & lifecycle
  caCertPem?: string
  reconcileGroups?: boolean
}

export interface IdentityProvider {
  id: string
  name: string
  providerType: IdentityProviderType
  enabled: boolean
  description: string
  config: IdentityProviderConfig
  hasSecret: boolean
  syncIntervalMinutes: number
  lastSyncAt: string | null
  lastSyncStatus: string | null
  lastSyncSummary: string
  syncedUsersCount: number
  syncedGroupsCount: number
  createdBy?: string | null
  updatedBy?: string | null
  createdAt: string
  updatedAt: string
}

export interface UpsertIdentityProviderInput {
  name: string
  providerType: IdentityProviderType
  enabled: boolean
  description: string
  config: IdentityProviderConfig
  secret?: string
  clearSecret?: boolean
  syncIntervalMinutes?: number
}

export interface IdentityStatus {
  auditorGroups: string[]
  socOperatorGroups: string[]
  providersCount: number
  enabledProvidersCount: number
}

export interface ProviderTestResult {
  ok: boolean
  message: string
  details: Record<string, unknown>
}

export interface ProviderSyncResult {
  ok: boolean
  message: string
  usersCreated: number
  usersUpdated: number
  groupsCreated: number
  membershipsAdded: number
  membershipsRemoved?: number
  totalUsersSeen: number
  totalGroupsSeen: number
}

export function fetchIdentityStatus(): Promise<IdentityStatus> {
  return customRequest<IdentityStatus>('identity/status')
}

export function fetchIdentityProviders(): Promise<IdentityProvider[]> {
  return customRequest<IdentityProvider[]>('identity/providers')
}

export function postIdentityProvider(input: UpsertIdentityProviderInput): Promise<IdentityProvider> {
  return customRequest<IdentityProvider>('identity/providers', { method: 'POST', json: input })
}

export function putIdentityProvider(
  id: string,
  input: UpsertIdentityProviderInput,
): Promise<IdentityProvider> {
  return customRequest<IdentityProvider>(`identity/providers/${encodeURIComponent(id)}`, {
    method: 'PUT',
    json: input,
  })
}

export function deleteIdentityProvider(id: string): Promise<void> {
  return customRequest<void>(`identity/providers/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function testIdentityProvider(id: string): Promise<ProviderTestResult> {
  return customRequest<ProviderTestResult>(`identity/providers/${encodeURIComponent(id)}/test`, {
    method: 'POST',
  })
}

export function syncIdentityProvider(id: string): Promise<ProviderSyncResult> {
  return customRequest<ProviderSyncResult>(`identity/providers/${encodeURIComponent(id)}/sync`, {
    method: 'POST',
  })
}

// ---- Recording Storage Health & Auto-Purge Retention ------------------------

export interface RecordingStorageStatus {
  recordingPath: string
  pathExists: boolean
  pathWritable: boolean
  diskTotalBytes: number
  diskUsedBytes: number
  diskAvailableBytes: number
  diskUsagePercent: number
  recordingDirsCount: number
  recordingFilesCount: number
  recordingsBytes: number
  oldestRecordingAt: number | null
  newestRecordingAt: number | null
  retentionDays: number
  expiredDirsCount: number
  expiredBytes: number
}

export interface PurgeRecordingsResult {
  ok: boolean
  retentionDays: number
  deletedDirs: number
  deletedFiles: number
  freedBytes: number
  message: string
}

export function fetchRecordingStorage(): Promise<RecordingStorageStatus> {
  return customRequest<RecordingStorageStatus>('storage/recordings')
}

export function purgeExpiredRecordings(retentionDays?: number): Promise<PurgeRecordingsResult> {
  return customRequest<PurgeRecordingsResult>('storage/recordings/purge', {
    method: 'POST',
    json: retentionDays !== undefined ? { retentionDays } : {},
  })
}

// ---- Log Forwarding / SIEM Sinks (Webhook & Syslog) -------------------------

export type LogSinkType = 'webhook' | 'syslog'
export type SyslogTransport = 'udp' | 'tcp' | 'tls'
export type SyslogFormat = 'rfc5424' | 'json' | 'cef'

export interface LogSinkConfig {
  url?: string
  authHeaderName?: string
  hmacHeader?: string
  customHeaders?: Record<string, string>
  timeoutSecs?: number
  host?: string
  port?: number | null
  transport?: SyslogTransport | string
  format?: SyslogFormat | string
  hostname?: string
  appName?: string
  caCertPem?: string
}

export interface LogSink {
  id: string
  name: string
  sinkType: LogSinkType
  enabled: boolean
  description: string
  config: LogSinkConfig
  hasSecret: boolean
  eventFilter: string[]
  lastDeliveryAt: string | null
  lastDeliveryStatus: string | null
  lastDeliveryError: string
  deliveredCount: number
  failedCount: number
  createdBy?: string | null
  updatedBy?: string | null
  createdAt: string
  updatedAt: string
}

export interface UpsertLogSinkInput {
  name: string
  sinkType: LogSinkType
  enabled: boolean
  description: string
  config: LogSinkConfig
  secret?: string
  clearSecret?: boolean
  eventFilter: string[]
}

export interface LogSinkTestResult {
  ok: boolean
  message: string
}

export function fetchLogSinks(): Promise<LogSink[]> {
  return customRequest<LogSink[]>('log-sinks')
}

export function postLogSink(input: UpsertLogSinkInput): Promise<LogSink> {
  return customRequest<LogSink>('log-sinks', { method: 'POST', json: input })
}

export function putLogSink(id: string, input: UpsertLogSinkInput): Promise<LogSink> {
  return customRequest<LogSink>(`log-sinks/${encodeURIComponent(id)}`, {
    method: 'PUT',
    json: input,
  })
}

export function deleteLogSink(id: string): Promise<void> {
  return customRequest<void>(`log-sinks/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function testLogSink(id: string): Promise<LogSinkTestResult> {
  return customRequest<LogSinkTestResult>(`log-sinks/${encodeURIComponent(id)}/test`, {
    method: 'POST',
  })
}

// ---- Public Auth Providers & OIDC SSO ---------------------------------------

export interface PublicAuthProvider {
  id: string
  name: string
}

export interface PublicAuthProvidersResponse {
  hasLdap: boolean
  enforceSsoForNonAdmins: boolean
  oidcProviders: PublicAuthProvider[]
  samlProviders: PublicAuthProvider[]
}

export function fetchAuthProviders(): Promise<PublicAuthProvidersResponse> {
  return customRequest<PublicAuthProvidersResponse>('auth/providers', { auth: false })
}

export function exchangeOidcTicket(ticket: string): Promise<import('./types').AuthResult> {
  return customRequest<import('./types').AuthResult>('auth/oidc/exchange', {
    method: 'POST',
    auth: false,
    json: { ticket },
  })
}

export function oidcLoginUrl(providerId: string, returnTo?: string): string {
  const qs = returnTo ? `?from=${encodeURIComponent(returnTo)}` : ''
  return customApiUrl(`auth/oidc/${encodeURIComponent(providerId)}/login${qs}`)
}

export function samlLoginUrl(providerId: string, returnTo?: string): string {
  const qs = returnTo ? `?from=${encodeURIComponent(returnTo)}` : ''
  return customApiUrl(`auth/saml/${encodeURIComponent(providerId)}/login${qs}`)
}

// ---- SCIM 2.0 Provisioning Tokens (RFC 7643 / 7644) -------------------------

export interface ScimToken {
  id: string
  name: string
  description: string
  tokenPrefix: string
  enabled: boolean
  lastUsedAt: string | null
  lastUsedIp: string
  requestCount: number
  createdBy?: string | null
  createdAt: string
  expiresAt: string | null
}

export interface CreatedScimTokenResponse {
  token: ScimToken
  secretToken: string
}

export function fetchScimTokens(): Promise<ScimToken[]> {
  return customRequest<ScimToken[]>('scim/tokens')
}

export function createScimToken(input: {
  name: string
  description?: string
  expiresInDays?: number
}): Promise<CreatedScimTokenResponse> {
  return customRequest<CreatedScimTokenResponse>('scim/tokens', {
    method: 'POST',
    json: input,
  })
}

export function updateScimToken(
  id: string,
  input: { name: string; description?: string; enabled: boolean },
): Promise<ScimToken> {
  return customRequest<ScimToken>(`scim/tokens/${encodeURIComponent(id)}`, {
    method: 'PUT',
    json: input,
  })
}

export function deleteScimToken(id: string): Promise<void> {
  return customRequest<void>(`scim/tokens/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
}
