import { useEffect, useSyncExternalStore } from 'react'
import {
  deleteServerBranding,
  fetchServerBranding,
  putServerBranding,
} from '../api/customApi'
import { GUACAMOLE_BASE } from '../config'

export type ThemeMode = 'dark' | 'light' | 'system'
export type SurfaceTint = 'tinted' | 'neutral'
export type BrandingSource = 'api' | 'local'

export interface OrganizationBranding {
  appName: string
  tagline: string
  loginMessage: string
  footerText: string
  /** Data URL (uploaded PNG/SVG/JPG/WebP) or image URL; empty uses the default avocado mark. */
  logoUrl: string
  accentColor: string
  themeMode: ThemeMode
  surfaceTint: SurfaceTint
}

export interface BrandingMeta {
  source: BrandingSource
  updatedBy: string | null
  updatedAt: string | null
}

export interface AccentPreset {
  id: string
  label: string
  hex: string
}

export const ACCENT_PRESETS: AccentPreset[] = [
  { id: 'cobalt', label: 'Enterprise Blue', hex: '#3b82f6' },
  { id: 'indigo', label: 'Indigo', hex: '#6366f1' },
  { id: 'slate', label: 'Slate', hex: '#64748b' },
  { id: 'emerald', label: 'Emerald', hex: '#10b981' },
  { id: 'teal', label: 'Teal', hex: '#14b8a6' },
  { id: 'amber', label: 'Amber', hex: '#f59e0b' },
  { id: 'coral', label: 'Rose', hex: '#f43f5e' },
  { id: 'avocado', label: 'Classic Green', hex: '#7fc24b' },
]

export const DEFAULT_BRANDING: OrganizationBranding = {
  appName: 'Guacamole',
  tagline: 'Enterprise Remote Access Gateway',
  loginMessage: '',
  footerText: '',
  logoUrl: '',
  accentColor: '#3b82f6',
  themeMode: 'dark',
  surfaceTint: 'neutral',
}

const STORAGE_KEY = 'GUAC_REACT_BRANDING'

let deploymentDefaults: Partial<OrganizationBranding> = {}
let cached: OrganizationBranding | null = null
let meta: BrandingMeta = { source: 'local', updatedBy: null, updatedAt: null }
const listeners = new Set<() => void>()

function emit() {
  listeners.forEach((l) => l())
}

function readLocalOverrides(): Partial<OrganizationBranding> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Partial<OrganizationBranding>) : {}
  } catch {
    return {}
  }
}

function writeLocalCache(branding: OrganizationBranding) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(branding))
  } catch {
    /* storage unavailable */
  }
}

function pickFields(raw: Partial<OrganizationBranding>): OrganizationBranding {
  return {
    appName: raw.appName ?? DEFAULT_BRANDING.appName,
    tagline: raw.tagline ?? DEFAULT_BRANDING.tagline,
    loginMessage: raw.loginMessage ?? DEFAULT_BRANDING.loginMessage,
    footerText: raw.footerText ?? DEFAULT_BRANDING.footerText,
    logoUrl: raw.logoUrl ?? DEFAULT_BRANDING.logoUrl,
    accentColor: raw.accentColor ?? DEFAULT_BRANDING.accentColor,
    themeMode: raw.themeMode ?? DEFAULT_BRANDING.themeMode,
    surfaceTint: raw.surfaceTint ?? DEFAULT_BRANDING.surfaceTint,
  }
}

export function getBranding(): OrganizationBranding {
  if (cached) return cached
  cached = {
    ...DEFAULT_BRANDING,
    ...deploymentDefaults,
    ...readLocalOverrides(),
  }
  return cached
}

export function getBrandingMeta(): BrandingMeta {
  return meta
}

/** Update live preview immediately (and local cache). Call saveBrandingToServer() to persist to PostgreSQL. */
export function updateBranding(patch: Partial<OrganizationBranding>) {
  const next: OrganizationBranding = { ...getBranding(), ...patch }
  cached = next
  writeLocalCache(next)
  applyBrandingToDocument(next)
  emit()
}

/** Persist the current or supplied branding to PostgreSQL via the Rust customization API. */
export async function saveBrandingToServer(branding?: OrganizationBranding): Promise<OrganizationBranding> {
  const payload = branding ? pickFields(branding) : getBranding()
  try {
    const saved = await putServerBranding(payload)
    const normalized = pickFields(saved)
    cached = normalized
    meta = {
      source: 'api',
      updatedBy: saved.updatedBy ?? null,
      updatedAt: saved.updatedAt ?? null,
    }
    writeLocalCache(normalized)
    applyBrandingToDocument(normalized)
    emit()
    return normalized
  } catch (err) {
    // If API is unavailable (standalone mode without Rust API), keep local save.
    if (meta.source === 'local') {
      updateBranding(payload)
      return payload
    }
    throw err
  }
}

export async function resetBranding(): Promise<OrganizationBranding> {
  if (meta.source === 'api') {
    const reset = await deleteServerBranding()
    const normalized = pickFields(reset)
    cached = normalized
    meta = {
      source: 'api',
      updatedBy: reset.updatedBy ?? null,
      updatedAt: reset.updatedAt ?? null,
    }
    writeLocalCache(normalized)
    applyBrandingToDocument(normalized)
    emit()
    return normalized
  }

  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    /* ignore */
  }
  cached = { ...DEFAULT_BRANDING, ...deploymentDefaults }
  applyBrandingToDocument(cached)
  emit()
  return cached
}

export function exportBrandingJson(): string {
  return JSON.stringify(getBranding(), null, 2)
}

export function parseBrandingJson(text: string): Partial<OrganizationBranding> {
  const parsed = JSON.parse(text) as unknown
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Branding file must be a JSON object.')
  }
  const obj = parsed as Record<string, unknown>
  const patch: Partial<OrganizationBranding> = {}
  if (typeof obj.appName === 'string') patch.appName = obj.appName
  if (typeof obj.tagline === 'string') patch.tagline = obj.tagline
  if (typeof obj.loginMessage === 'string') patch.loginMessage = obj.loginMessage
  if (typeof obj.footerText === 'string') patch.footerText = obj.footerText
  if (typeof obj.logoUrl === 'string') patch.logoUrl = obj.logoUrl
  if (typeof obj.accentColor === 'string' && /^#[0-9a-f]{6}$/i.test(obj.accentColor)) {
    patch.accentColor = obj.accentColor
  }
  if (obj.themeMode === 'dark' || obj.themeMode === 'light' || obj.themeMode === 'system') {
    patch.themeMode = obj.themeMode
  }
  if (obj.surfaceTint === 'tinted' || obj.surfaceTint === 'neutral') {
    patch.surfaceTint = obj.surfaceTint
  }
  return patch
}

export function importBrandingJson(text: string): OrganizationBranding {
  const patch = parseBrandingJson(text)
  updateBranding(patch)
  return getBranding()
}

/**
 * Load org-wide branding on boot:
 *  1. Prefer the companion Rust API (`GET /custom-api/branding`, backed by PostgreSQL).
 *  2. Fall back to optional static `/branding.json` (and localStorage) when running standalone.
 */
let loadedRemote = false
export async function loadRemoteBranding(force = false): Promise<void> {
  if (loadedRemote && !force) return
  loadedRemote = true

  try {
    const server = await fetchServerBranding()
    const normalized = pickFields(server)
    cached = normalized
    meta = {
      source: 'api',
      updatedBy: server.updatedBy ?? null,
      updatedAt: server.updatedAt ?? null,
    }
    writeLocalCache(normalized)
    applyBrandingToDocument(normalized)
    emit()
    return
  } catch {
    /* Rust API not running — fall back to static /branding.json */
  }

  try {
    const res = await fetch(`${GUACAMOLE_BASE}branding.json`, { cache: 'no-cache' })
    if (!res.ok) return
    const contentType = res.headers.get('content-type') ?? ''
    if (!contentType.includes('json')) return
    const parsed = (await res.json()) as Partial<OrganizationBranding>
    if (parsed && typeof parsed === 'object') {
      deploymentDefaults = parsed
      cached = null
      const next = getBranding()
      applyBrandingToDocument(next)
      emit()
    }
  } catch {
    /* optional file not deployed */
  }
}

// ---- Color math & DOM application ------------------------------------------

function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const clean = hex.replace('#', '')
  if (clean.length !== 6) return { h: 94, s: 46, l: 52 }
  const r = parseInt(clean.slice(0, 2), 16) / 255
  const g = parseInt(clean.slice(2, 4), 16) / 255
  const b = parseInt(clean.slice(4, 6), 16) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  let h = 0
  let s = 0
  if (max !== min) {
    const d = max - min
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60
    else if (max === g) h = ((b - r) / d + 2) * 60
    else h = ((r - g) / d + 4) * 60
  }
  return { h: Math.round(h), s: Math.round(s * 100), l: Math.round(l * 100) }
}

function resolveTheme(mode: ThemeMode): 'dark' | 'light' {
  if (mode === 'light' || mode === 'dark') return mode
  return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
}

function hslToRelativeLuminance(h: number, s: number, l: number): number {
  const sn = s / 100
  const ln = l / 100
  const c = (1 - Math.abs(2 * ln - 1)) * sn
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = ln - c / 2
  let r: number
  let g: number
  let b: number
  if (h < 60) [r, g, b] = [c, x, 0]
  else if (h < 120) [r, g, b] = [x, c, 0]
  else if (h < 180) [r, g, b] = [0, c, x]
  else if (h < 240) [r, g, b] = [0, x, c]
  else if (h < 300) [r, g, b] = [x, 0, c]
  else [r, g, b] = [c, 0, x]
  const lin = (v: number) => {
    const ch = v + m
    return ch <= 0.03928 ? ch / 12.92 : ((ch + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

export function applyBrandingToDocument(branding: OrganizationBranding) {
  const root = document.documentElement
  const resolved = resolveTheme(branding.themeMode)
  root.dataset.theme = resolved

  const { h, s, l } = hexToHsl(branding.accentColor)
  const isNeutralAccent = s < 18
  const sat = isNeutralAccent ? Math.max(6, s) : Math.max(25, Math.min(88, s))
  const baseL =
    resolved === 'light'
      ? Math.min(46, Math.max(32, l))
      : Math.min(60, Math.max(46, l))

  if (resolved === 'light') {
    root.style.setProperty('--color-avocado-300', `hsl(${h} ${Math.min(88, sat)}% 30%)`)
    root.style.setProperty('--color-avocado-400', `hsl(${h} ${sat}% ${Math.max(26, baseL - 6)}%)`)
    root.style.setProperty('--color-avocado-500', `hsl(${h} ${sat}% ${baseL}%)`)
    root.style.setProperty('--color-avocado-600', `hsl(${h} ${sat}% ${Math.min(54, baseL + 8)}%)`)
    root.style.setProperty('--color-avocado-700', `hsl(${h} ${Math.max(12, sat - 10)}% 78%)`)
    root.style.setProperty('--color-avocado-900', `hsl(${h} ${Math.max(12, sat - 15)}% 93%)`)
  } else {
    root.style.setProperty('--color-avocado-300', `hsl(${h} ${Math.min(90, sat + 6)}% ${Math.min(82, baseL + 20)}%)`)
    root.style.setProperty('--color-avocado-400', `hsl(${h} ${Math.min(88, sat + 3)}% ${Math.min(72, baseL + 10)}%)`)
    root.style.setProperty('--color-avocado-500', `hsl(${h} ${sat}% ${baseL}%)`)
    root.style.setProperty('--color-avocado-600', `hsl(${h} ${sat}% ${Math.max(28, baseL - 11)}%)`)
    root.style.setProperty('--color-avocado-700', `hsl(${h} ${sat}% ${Math.max(20, baseL - 22)}%)`)
    root.style.setProperty('--color-avocado-900', `hsl(${h} ${Math.max(12, sat - 14)}% 14%)`)
  }

  // Pick crisp white or dark text on primary buttons based on WCAG relative luminance.
  const accentLum = hslToRelativeLuminance(h, sat, baseL)
  root.style.setProperty('--color-accent-fg', accentLum > 0.36 ? '#090b0f' : '#ffffff')

  // Neutral minimal slate surfaces by default; subtle tinting when opted in.
  const surfaceHue = branding.surfaceTint === 'tinted' ? h : 222
  const tintScale = branding.surfaceTint === 'tinted' ? 0.9 : 0.7
  if (resolved === 'dark') {
    root.style.setProperty('--color-ink-950', `hsl(${surfaceHue} ${Math.round(14 * tintScale)}% 5.5%)`)
    root.style.setProperty('--color-ink-900', `hsl(${surfaceHue} ${Math.round(12 * tintScale)}% 7.5%)`)
    root.style.setProperty('--color-ink-850', `hsl(${surfaceHue} ${Math.round(11 * tintScale)}% 10%)`)
    root.style.setProperty('--color-ink-800', `hsl(${surfaceHue} ${Math.round(10 * tintScale)}% 13%)`)
    root.style.setProperty('--color-ink-700', `hsl(${surfaceHue} ${Math.round(9 * tintScale)}% 18%)`)
    root.style.setProperty('--color-ink-600', `hsl(${surfaceHue} ${Math.round(8 * tintScale)}% 25%)`)
    root.style.setProperty('--color-ink-500', `hsl(${surfaceHue} ${Math.round(7 * tintScale)}% 39%)`)
    root.style.setProperty('--color-ink-400', `hsl(${surfaceHue} ${Math.round(8 * tintScale)}% 57%)`)
    root.style.setProperty('--color-ink-300', `hsl(${surfaceHue} ${Math.round(10 * tintScale)}% 72%)`)
    root.style.setProperty('--color-ink-200', `hsl(${surfaceHue} ${Math.round(12 * tintScale)}% 84%)`)
    root.style.setProperty('--color-ink-100', `hsl(${surfaceHue} ${Math.round(14 * tintScale)}% 93%)`)
    root.style.setProperty('--color-ink-50', `hsl(${surfaceHue} ${Math.round(18 * tintScale)}% 98%)`)
  } else {
    root.style.setProperty('--color-ink-950', `hsl(${surfaceHue} ${Math.round(16 * tintScale)}% 98.5%)`)
    root.style.setProperty('--color-ink-900', `hsl(${surfaceHue} ${Math.round(16 * tintScale)}% 96.5%)`)
    root.style.setProperty('--color-ink-850', `hsl(0 0% 100%)`)
    root.style.setProperty('--color-ink-800', `hsl(${surfaceHue} ${Math.round(14 * tintScale)}% 93.5%)`)
    root.style.setProperty('--color-ink-700', `hsl(${surfaceHue} ${Math.round(12 * tintScale)}% 88.5%)`)
    root.style.setProperty('--color-ink-600', `hsl(${surfaceHue} ${Math.round(10 * tintScale)}% 78%)`)
    root.style.setProperty('--color-ink-500', `hsl(${surfaceHue} ${Math.round(8 * tintScale)}% 52%)`)
    root.style.setProperty('--color-ink-400', `hsl(${surfaceHue} ${Math.round(8 * tintScale)}% 40%)`)
    root.style.setProperty('--color-ink-300', `hsl(${surfaceHue} ${Math.round(10 * tintScale)}% 30%)`)
    root.style.setProperty('--color-ink-200', `hsl(${surfaceHue} ${Math.round(12 * tintScale)}% 20%)`)
    root.style.setProperty('--color-ink-100', `hsl(${surfaceHue} ${Math.round(14 * tintScale)}% 12%)`)
    root.style.setProperty('--color-ink-50', `hsl(${surfaceHue} ${Math.round(16 * tintScale)}% 7%)`)
  }

  const metaTheme = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (metaTheme) metaTheme.content = resolved === 'light' ? '#f5f6f8' : '#101216'

  const favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
  if (favicon) {
    favicon.href = branding.logoUrl || `${GUACAMOLE_BASE}favicon.svg`
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) {
      cached = null
      applyBrandingToDocument(getBranding())
      listener()
    }
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function useBranding(): OrganizationBranding {
  return useSyncExternalStore(subscribe, getBranding)
}

export function useBrandingMeta(): BrandingMeta {
  return useSyncExternalStore(subscribe, getBrandingMeta)
}

/** Syncs branding CSS variables, favicon, system theme changes, and Rust API / /branding.json. */
export function useBrandingBootstrap() {
  const branding = useBranding()

  useEffect(() => {
    void loadRemoteBranding()
  }, [])

  useEffect(() => {
    applyBrandingToDocument(branding)
    if (branding.themeMode !== 'system') return
    const mq = window.matchMedia?.('(prefers-color-scheme: light)')
    if (!mq) return
    const onChange = () => applyBrandingToDocument(getBranding())
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [branding])
}
