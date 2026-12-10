import { useEffect, useSyncExternalStore } from 'react'
import { GUACAMOLE_BASE } from '../config'

export type ThemeMode = 'dark' | 'light' | 'system'
export type SurfaceTint = 'tinted' | 'neutral'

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

export interface AccentPreset {
  id: string
  label: string
  hex: string
}

export const ACCENT_PRESETS: AccentPreset[] = [
  { id: 'avocado', label: 'Avocado', hex: '#7fc24b' },
  { id: 'emerald', label: 'Emerald', hex: '#34d399' },
  { id: 'ocean', label: 'Ocean', hex: '#38bdf8' },
  { id: 'cobalt', label: 'Cobalt', hex: '#60a5fa' },
  { id: 'amber', label: 'Amber', hex: '#f59e0b' },
  { id: 'coral', label: 'Coral', hex: '#fb7185' },
  { id: 'teal', label: 'Teal', hex: '#2dd4bf' },
]

export const DEFAULT_BRANDING: OrganizationBranding = {
  appName: 'Guacamole',
  tagline: 'Remote Desktop Gateway',
  loginMessage: '',
  footerText: '',
  logoUrl: '',
  accentColor: '#7fc24b',
  themeMode: 'dark',
  surfaceTint: 'tinted',
}

const STORAGE_KEY = 'GUAC_REACT_BRANDING'

let deploymentDefaults: Partial<OrganizationBranding> = {}
let cached: OrganizationBranding | null = null
const listeners = new Set<() => void>()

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

export function getBranding(): OrganizationBranding {
  if (cached) return cached
  cached = {
    ...DEFAULT_BRANDING,
    ...deploymentDefaults,
    ...readLocalOverrides(),
  }
  return cached
}

export function updateBranding(patch: Partial<OrganizationBranding>) {
  const next: OrganizationBranding = { ...getBranding(), ...patch }
  cached = next
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    /* storage unavailable */
  }
  applyBrandingToDocument(next)
  listeners.forEach((l) => l())
}

export function resetBranding() {
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    /* ignore */
  }
  cached = { ...DEFAULT_BRANDING, ...deploymentDefaults }
  applyBrandingToDocument(cached)
  listeners.forEach((l) => l())
}

export function exportBrandingJson(): string {
  return JSON.stringify(getBranding(), null, 2)
}

export function importBrandingJson(text: string): OrganizationBranding {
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
  updateBranding(patch)
  return getBranding()
}

/** Optional deployment-wide /branding.json loaded once on boot (ignored if 404). */
let loadedDeployment = false
export async function loadDeploymentBranding(): Promise<void> {
  if (loadedDeployment) return
  loadedDeployment = true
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
      listeners.forEach((l) => l())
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

export function applyBrandingToDocument(branding: OrganizationBranding) {
  const root = document.documentElement
  const resolved = resolveTheme(branding.themeMode)
  root.dataset.theme = resolved

  const { h, s, l } = hexToHsl(branding.accentColor)
  const sat = Math.max(25, Math.min(85, s))
  const baseL = resolved === 'light' ? Math.min(44, Math.max(32, l)) : Math.min(62, Math.max(46, l))

  if (resolved === 'light') {
    root.style.setProperty('--color-avocado-300', `hsl(${h} ${Math.min(85, sat)}% 30%)`)
    root.style.setProperty('--color-avocado-400', `hsl(${h} ${sat}% ${Math.max(26, baseL - 6)}%)`)
    root.style.setProperty('--color-avocado-500', `hsl(${h} ${sat}% ${baseL}%)`)
    root.style.setProperty('--color-avocado-600', `hsl(${h} ${sat}% ${Math.min(54, baseL + 8)}%)`)
    root.style.setProperty('--color-avocado-700', `hsl(${h} ${Math.max(20, sat - 10)}% 78%)`)
    root.style.setProperty('--color-avocado-900', `hsl(${h} ${Math.max(20, sat - 15)}% 92%)`)
  } else {
    root.style.setProperty('--color-avocado-300', `hsl(${h} ${Math.min(85, sat + 8)}% ${Math.min(82, baseL + 22)}%)`)
    root.style.setProperty('--color-avocado-400', `hsl(${h} ${Math.min(80, sat + 4)}% ${Math.min(72, baseL + 11)}%)`)
    root.style.setProperty('--color-avocado-500', `hsl(${h} ${sat}% ${baseL}%)`)
    root.style.setProperty('--color-avocado-600', `hsl(${h} ${sat}% ${Math.max(28, baseL - 12)}%)`)
    root.style.setProperty('--color-avocado-700', `hsl(${h} ${sat}% ${Math.max(20, baseL - 24)}%)`)
    root.style.setProperty('--color-avocado-900', `hsl(${h} ${Math.max(20, sat - 10)}% 13%)`)
  }

  // Optional subtle surface hue tinting aligned with the organization's accent color.
  const surfaceHue = branding.surfaceTint === 'tinted' ? h : 150
  const tintScale = branding.surfaceTint === 'tinted' ? 1 : 0.15
  if (resolved === 'dark') {
    root.style.setProperty('--color-ink-950', `hsl(${surfaceHue} ${Math.round(14 * tintScale)}% 5%)`)
    root.style.setProperty('--color-ink-900', `hsl(${surfaceHue} ${Math.round(12 * tintScale)}% 7%)`)
    root.style.setProperty('--color-ink-850', `hsl(${surfaceHue} ${Math.round(10 * tintScale)}% 9.5%)`)
    root.style.setProperty('--color-ink-800', `hsl(${surfaceHue} ${Math.round(9 * tintScale)}% 12%)`)
    root.style.setProperty('--color-ink-700', `hsl(${surfaceHue} ${Math.round(7 * tintScale)}% 16.5%)`)
    root.style.setProperty('--color-ink-600', `hsl(${surfaceHue} ${Math.round(6 * tintScale)}% 23%)`)
    root.style.setProperty('--color-ink-500', `hsl(${surfaceHue} ${Math.round(5 * tintScale)}% 36%)`)
    root.style.setProperty('--color-ink-400', `hsl(${surfaceHue} ${Math.round(5 * tintScale)}% 54%)`)
    root.style.setProperty('--color-ink-300', `hsl(${surfaceHue} ${Math.round(6 * tintScale)}% 68%)`)
    root.style.setProperty('--color-ink-200', `hsl(${surfaceHue} ${Math.round(8 * tintScale)}% 81%)`)
    root.style.setProperty('--color-ink-100', `hsl(${surfaceHue} ${Math.round(10 * tintScale)}% 92%)`)
    root.style.setProperty('--color-ink-50', `hsl(${surfaceHue} ${Math.round(16 * tintScale)}% 97%)`)
  } else {
    root.style.setProperty('--color-ink-950', `hsl(${surfaceHue} ${Math.round(14 * tintScale)}% 98%)`)
    root.style.setProperty('--color-ink-900', `hsl(${surfaceHue} ${Math.round(14 * tintScale)}% 96%)`)
    root.style.setProperty('--color-ink-850', `hsl(0 0% 100%)`)
    root.style.setProperty('--color-ink-800', `hsl(${surfaceHue} ${Math.round(12 * tintScale)}% 93%)`)
    root.style.setProperty('--color-ink-700', `hsl(${surfaceHue} ${Math.round(10 * tintScale)}% 88%)`)
    root.style.setProperty('--color-ink-600', `hsl(${surfaceHue} ${Math.round(8 * tintScale)}% 78%)`)
    root.style.setProperty('--color-ink-500', `hsl(${surfaceHue} ${Math.round(7 * tintScale)}% 54%)`)
    root.style.setProperty('--color-ink-400', `hsl(${surfaceHue} ${Math.round(7 * tintScale)}% 42%)`)
    root.style.setProperty('--color-ink-300', `hsl(${surfaceHue} ${Math.round(8 * tintScale)}% 32%)`)
    root.style.setProperty('--color-ink-200', `hsl(${surfaceHue} ${Math.round(10 * tintScale)}% 22%)`)
    root.style.setProperty('--color-ink-100', `hsl(${surfaceHue} ${Math.round(12 * tintScale)}% 14%)`)
    root.style.setProperty('--color-ink-50', `hsl(${surfaceHue} ${Math.round(15 * tintScale)}% 8%)`)
  }

  // Update theme-color meta tag
  const metaTheme = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (metaTheme) metaTheme.content = resolved === 'light' ? '#f4f6f5' : '#0f1412'

  // Update browser favicon if custom logo is provided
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

/** Syncs branding CSS variables, favicon, system theme changes, and optional /branding.json. */
export function useBrandingBootstrap() {
  const branding = useBranding()

  useEffect(() => {
    void loadDeploymentBranding()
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
