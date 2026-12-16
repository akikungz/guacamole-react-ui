import { useSyncExternalStore } from 'react'
import {
  deleteServerSecurityPolicy,
  fetchServerSecurityPolicy,
  putServerSecurityPolicy,
} from '../api/customApi'

export type WatermarkDensity = 'sparse' | 'medium' | 'dense'
export type WatermarkFontSize = 'sm' | 'md' | 'lg'
export type PolicySource = 'api' | 'local'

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
}

export interface SecurityPolicyMeta {
  source: PolicySource
  updatedBy: string | null
  updatedAt: string | null
}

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
  requireAccessReason: false,
}

export const WATERMARK_TOKENS = [
  { token: '{username}', label: 'Username', sample: 'j.smith' },
  { token: '{connection}', label: 'Connection', sample: 'prod-bastion-01' },
  { token: '{timestamp}', label: 'Date & Time', sample: '2026-12-16 15:30' },
  { token: '{date}', label: 'Date', sample: '2026-12-16' },
  { token: '{protocol}', label: 'Protocol', sample: 'SSH' },
  { token: '{appName}', label: 'Org / App', sample: 'Guacamole' },
] as const

const STORAGE_KEY = 'GUAC_REACT_SECURITY_POLICY'

let cached: SecurityPolicy | null = null
let meta: SecurityPolicyMeta = { source: 'local', updatedBy: null, updatedAt: null }
const listeners = new Set<() => void>()

function emit() {
  listeners.forEach((l) => l())
}

function readLocal(): Partial<SecurityPolicy> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Partial<SecurityPolicy>) : {}
  } catch {
    return {}
  }
}

function writeLocal(policy: SecurityPolicy) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(policy))
  } catch {
    /* ignore */
  }
}

function normalize(raw: Partial<SecurityPolicy>): SecurityPolicy {
  const opacity = Number(raw.watermarkOpacity)
  const angle = Number(raw.watermarkAngle)
  const timeout = Number(raw.idleTimeoutMinutes)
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
  }
}

export function getSecurityPolicy(): SecurityPolicy {
  if (cached) return cached
  cached = normalize({ ...DEFAULT_SECURITY_POLICY, ...readLocal() })
  return cached
}

export function getSecurityPolicyMeta(): SecurityPolicyMeta {
  return meta
}

export function updateSecurityPolicyDraft(patch: Partial<SecurityPolicy>) {
  const next = normalize({ ...getSecurityPolicy(), ...patch })
  cached = next
  writeLocal(next)
  emit()
}

export async function syncSecurityPolicyFromServer(): Promise<SecurityPolicy> {
  try {
    const server = await fetchServerSecurityPolicy()
    const normalized = normalize(server)
    cached = normalized
    meta = {
      source: 'api',
      updatedBy: server.updatedBy ?? null,
      updatedAt: server.updatedAt ?? null,
    }
    writeLocal(normalized)
    emit()
    return normalized
  } catch {
    return getSecurityPolicy()
  }
}

export async function saveSecurityPolicyToServer(
  policy?: SecurityPolicy,
): Promise<SecurityPolicy> {
  const payload = normalize(policy ?? getSecurityPolicy())
  try {
    const saved = await putServerSecurityPolicy(payload)
    const normalized = normalize(saved)
    cached = normalized
    meta = {
      source: 'api',
      updatedBy: saved.updatedBy ?? null,
      updatedAt: saved.updatedAt ?? null,
    }
    writeLocal(normalized)
    emit()
    return normalized
  } catch (err) {
    if (meta.source === 'local') {
      updateSecurityPolicyDraft(payload)
      return payload
    }
    throw err
  }
}

export async function resetSecurityPolicy(): Promise<SecurityPolicy> {
  if (meta.source === 'api') {
    const reset = await deleteServerSecurityPolicy()
    const normalized = normalize(reset)
    cached = normalized
    meta = {
      source: 'api',
      updatedBy: reset.updatedBy ?? null,
      updatedAt: reset.updatedAt ?? null,
    }
    writeLocal(normalized)
    emit()
    return normalized
  }
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    /* ignore */
  }
  cached = { ...DEFAULT_SECURITY_POLICY }
  emit()
  return cached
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
    .replaceAll('{username}', ctx.username || 'unknown')
    .replaceAll('{connection}', ctx.connection || 'session')
    .replaceAll('{protocol}', (ctx.protocol || 'REMOTE').toUpperCase())
    .replaceAll('{appName}', ctx.appName || 'Guacamole')
    .replaceAll('{date}', dateStr)
    .replaceAll('{timestamp}', timestampStr)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) {
      cached = null
      listener()
    }
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function useSecurityPolicy(): SecurityPolicy {
  return useSyncExternalStore(subscribe, getSecurityPolicy)
}

export function useSecurityPolicyMeta(): SecurityPolicyMeta {
  return useSyncExternalStore(subscribe, getSecurityPolicyMeta)
}
