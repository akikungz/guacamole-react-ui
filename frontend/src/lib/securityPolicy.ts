import { useSyncExternalStore } from 'react'
import {
  deleteServerSecurityPolicy,
  fetchServerSecurityPolicy,
  putServerSecurityPolicy,
} from '../api/customApi'

export type WatermarkDensity = 'sparse' | 'medium' | 'dense'
export type WatermarkFontSize = 'sm' | 'md' | 'lg'
export type PolicySource = 'api' | 'local'
export type PolicySyncStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface SecurityPolicy {
  watermarkEnabled: boolean
  watermarkText: string
  watermarkSubtext: string
  /** Opacity percentage (4..45). */
  watermarkOpacity: number
  watermarkDensity: WatermarkDensity
  /** Rotation angle in degrees (-60..60). */
  watermarkAngle: number
  watermarkFontSize: WatermarkFontSize
  /** Show a subtle REC / Monitored indicator in active remote sessions. */
  showRecordingIndicator: boolean
  /** Always true — session recording is enforced automatically on all connections. */
  enforceRecording: boolean
  /** Disconnect idle remote sessions after N minutes (0 = disabled). */
  idleTimeoutMinutes: number
  /** Prompt users for an access justification / ticket ID before opening a session. */
  requireAccessReason: boolean
  /** Auto-purge session recording files older than N days (0 = keep forever). */
  recordingRetentionDays: number
  /** Protocols enabled for connections & templates (min 1). */
  allowedProtocols: string[]
  /** Audit log retention window in days (min 90, max 3650). */
  auditRetentionDays: number
  /** Guacamole groups granted Auditor role. */
  auditorGroups: string[]
  /** Guacamole groups granted SOC Operator role. */
  socOperatorGroups: string[]
  /** Restrict non-admin accounts to SSO (LDAP/OIDC) only. */
  enforceSsoForNonAdmins: boolean
}

export interface SecurityPolicyMeta {
  source: PolicySource
  status: PolicySyncStatus
  updatedBy: string | null
  updatedAt: string | null
  errorMessage?: string | null
}

/** Fail-safe defaults used before server policy loads; never persisted in localStorage. */
export const DEFAULT_SECURITY_POLICY: SecurityPolicy = {
  watermarkEnabled: true,
  watermarkText: '{username} · {connection} · {timestamp}',
  watermarkSubtext: 'CONFIDENTIAL',
  watermarkOpacity: 14,
  watermarkDensity: 'medium',
  watermarkAngle: -28,
  watermarkFontSize: 'md',
  showRecordingIndicator: true,
  enforceRecording: true,
  idleTimeoutMinutes: 30,
  requireAccessReason: true,
  recordingRetentionDays: 90,
  allowedProtocols: ['ssh', 'rdp'],
  auditRetentionDays: 365,
  auditorGroups: ['bastion-auditors', 'auditors'],
  socOperatorGroups: ['bastion-soc', 'soc-operators'],
  enforceSsoForNonAdmins: false,
}

export const WATERMARK_TOKENS = [
  { token: '{username}', label: 'Username', sample: 'j.smith' },
  { token: '{connection}', label: 'Connection', sample: 'prod-bastion-01' },
  { token: '{timestamp}', label: 'Date & Time', sample: '2026-12-16 15:30' },
  { token: '{date}', label: 'Date', sample: '2026-12-16' },
  { token: '{protocol}', label: 'Protocol', sample: 'SSH' },
  { token: '{appName}', label: 'Org / App', sample: 'Guacamole' },
] as const

// Purge any legacy client-stored security policy so local browser overrides cannot linger.
try {
  localStorage.removeItem('GUAC_REACT_SECURITY_POLICY')
} catch {
  /* ignore */
}

let cached: SecurityPolicy = { ...DEFAULT_SECURITY_POLICY }
let meta: SecurityPolicyMeta = {
  source: 'api',
  status: 'idle',
  updatedBy: null,
  updatedAt: null,
  errorMessage: null,
}
const listeners = new Set<() => void>()

function emit() {
  listeners.forEach((l) => l())
}

function normalizeStringList(raw: unknown, fallback: string[], lowercase = true): string[] {
  if (!Array.isArray(raw)) return [...fallback]
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const val = lowercase ? item.trim().toLowerCase() : item.trim()
    if (val && !out.includes(val)) out.push(val)
  }
  return out
}

function normalize(raw: Partial<SecurityPolicy>): SecurityPolicy {
  const opacity = Number(raw.watermarkOpacity)
  const angle = Number(raw.watermarkAngle)
  const timeout = Number(raw.idleTimeoutMinutes)
  const retention = Number(raw.recordingRetentionDays)
  const auditRetention = Number(raw.auditRetentionDays)
  const protocols = normalizeStringList(
    raw.allowedProtocols,
    DEFAULT_SECURITY_POLICY.allowedProtocols,
    true,
  )
  return {
    watermarkEnabled: raw.watermarkEnabled ?? DEFAULT_SECURITY_POLICY.watermarkEnabled,
    watermarkText: raw.watermarkText ?? DEFAULT_SECURITY_POLICY.watermarkText,
    watermarkSubtext: raw.watermarkSubtext ?? DEFAULT_SECURITY_POLICY.watermarkSubtext,
    watermarkOpacity: Number.isFinite(opacity)
      ? Math.min(45, Math.max(4, Math.round(opacity)))
      : DEFAULT_SECURITY_POLICY.watermarkOpacity,
    watermarkDensity:
      raw.watermarkDensity === 'sparse' ||
      raw.watermarkDensity === 'medium' ||
      raw.watermarkDensity === 'dense'
        ? raw.watermarkDensity
        : DEFAULT_SECURITY_POLICY.watermarkDensity,
    watermarkAngle: Number.isFinite(angle)
      ? Math.min(60, Math.max(-60, Math.round(angle)))
      : DEFAULT_SECURITY_POLICY.watermarkAngle,
    watermarkFontSize:
      raw.watermarkFontSize === 'sm' ||
      raw.watermarkFontSize === 'md' ||
      raw.watermarkFontSize === 'lg'
        ? raw.watermarkFontSize
        : DEFAULT_SECURITY_POLICY.watermarkFontSize,
    showRecordingIndicator:
      raw.showRecordingIndicator ?? DEFAULT_SECURITY_POLICY.showRecordingIndicator,
    enforceRecording: true,
    idleTimeoutMinutes: Number.isFinite(timeout)
      ? Math.min(480, Math.max(0, Math.round(timeout)))
      : DEFAULT_SECURITY_POLICY.idleTimeoutMinutes,
    requireAccessReason:
      raw.requireAccessReason ?? DEFAULT_SECURITY_POLICY.requireAccessReason,
    recordingRetentionDays: Number.isFinite(retention)
      ? Math.min(3650, Math.max(0, Math.round(retention)))
      : DEFAULT_SECURITY_POLICY.recordingRetentionDays,
    allowedProtocols: protocols.length > 0 ? protocols : [...DEFAULT_SECURITY_POLICY.allowedProtocols],
    auditRetentionDays: Number.isFinite(auditRetention)
      ? Math.min(3650, Math.max(90, Math.round(auditRetention)))
      : DEFAULT_SECURITY_POLICY.auditRetentionDays,
    auditorGroups: normalizeStringList(
      raw.auditorGroups,
      DEFAULT_SECURITY_POLICY.auditorGroups,
      true,
    ),
    socOperatorGroups: normalizeStringList(
      raw.socOperatorGroups,
      DEFAULT_SECURITY_POLICY.socOperatorGroups,
      true,
    ),
    enforceSsoForNonAdmins:
      raw.enforceSsoForNonAdmins ?? DEFAULT_SECURITY_POLICY.enforceSsoForNonAdmins,
  }
}

export function getSecurityPolicy(): SecurityPolicy {
  return cached
}

export function getSecurityPolicyMeta(): SecurityPolicyMeta {
  return meta
}

export function updateSecurityPolicyDraft(patch: Partial<SecurityPolicy>) {
  cached = normalize({ ...cached, ...patch })
  emit()
}

export async function syncSecurityPolicyFromServer(): Promise<SecurityPolicy> {
  meta = { ...meta, status: 'loading', errorMessage: null }
  emit()
  try {
    const server = await fetchServerSecurityPolicy()
    const normalized = normalize(server)
    cached = normalized
    meta = {
      source: 'api',
      status: 'ready',
      updatedBy: server.updatedBy ?? null,
      updatedAt: server.updatedAt ?? null,
      errorMessage: null,
    }
    emit()
    return normalized
  } catch (err) {
    meta = {
      ...meta,
      source: 'api',
      status: 'error',
      errorMessage: err instanceof Error ? err.message : 'Unable to fetch organization security policy.',
    }
    emit()
    return cached
  }
}

export async function saveSecurityPolicyToServer(
  policy?: SecurityPolicy,
): Promise<SecurityPolicy> {
  const payload = normalize(policy ?? cached)
  const saved = await putServerSecurityPolicy(payload)
  const normalized = normalize(saved)
  cached = normalized
  meta = {
    source: 'api',
    status: 'ready',
    updatedBy: saved.updatedBy ?? null,
    updatedAt: saved.updatedAt ?? null,
    errorMessage: null,
  }
  emit()
  return normalized
}

export async function resetSecurityPolicy(): Promise<SecurityPolicy> {
  const reset = await deleteServerSecurityPolicy()
  const normalized = normalize(reset)
  cached = normalized
  meta = {
    source: 'api',
    status: 'ready',
    updatedBy: reset.updatedBy ?? null,
    updatedAt: reset.updatedAt ?? null,
    errorMessage: null,
  }
  emit()
  return normalized
}

export function formatWatermarkTemplate(
  template: string,
  ctx: {
    username: string
    connection: string
    protocol?: string
    appName?: string
    now?: Date
  },
): string {
  const dateObj = ctx.now ?? new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const dateStr = `${dateObj.getFullYear()}-${pad(dateObj.getMonth() + 1)}-${pad(dateObj.getDate())}`
  const timeStr = `${pad(dateObj.getHours())}:${pad(dateObj.getMinutes())}`
  const timestampStr = `${dateStr} ${timeStr}`

  return template
    .replaceAll('{username}', ctx.username || 'Shared Guest')
    .replaceAll('{connection}', ctx.connection || 'session')
    .replaceAll('{protocol}', (ctx.protocol || 'REMOTE').toUpperCase())
    .replaceAll('{appName}', ctx.appName || 'Guacamole')
    .replaceAll('{date}', dateStr)
    .replaceAll('{timestamp}', timestampStr)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useSecurityPolicy(): SecurityPolicy {
  return useSyncExternalStore(subscribe, getSecurityPolicy)
}

export function useSecurityPolicyMeta(): SecurityPolicyMeta {
  return useSyncExternalStore(subscribe, getSecurityPolicyMeta)
}
