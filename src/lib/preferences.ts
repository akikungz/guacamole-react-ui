import { useSyncExternalStore } from 'react'
import { fetchServerPreferences, putServerPreferences } from '../api/customApi'
import type { TouchInputMode } from '../guacamole/useGuacamoleClient'

export type InputMethod = 'none' | 'osk' | 'text'

export type OskLayoutId =
  | 'en-us-qwerty'
  | 'de-de-qwertz'
  | 'es-es-qwerty'
  | 'fr-fr-azerty'
  | 'it-it-qwerty'
  | 'nl-nl-qwerty'
  | 'ru-ru-qwerty'

export const OSK_LAYOUTS: Array<{ id: OskLayoutId; label: string }> = [
  { id: 'en-us-qwerty', label: 'English (US) QWERTY' },
  { id: 'de-de-qwertz', label: 'German QWERTZ' },
  { id: 'es-es-qwerty', label: 'Spanish QWERTY' },
  { id: 'fr-fr-azerty', label: 'French AZERTY' },
  { id: 'it-it-qwerty', label: 'Italian QWERTY' },
  { id: 'nl-nl-qwerty', label: 'Dutch QWERTY' },
  { id: 'ru-ru-qwerty', label: 'Russian QWERTY' },
]

export interface UserPreferences {
  language: string
  timezone: string
  showRecentConnections: boolean
  numberOfRecentConnections: number
  touchMode: TouchInputMode
  inputMethod: InputMethod
  oskLayout: OskLayoutId
}

const STORAGE_KEY = 'GUAC_REACT_PREFERENCES'

function detectLanguage(): string {
  const lang = (navigator.language || 'en').toLowerCase().split('-')[0]
  const supported = new Set([
    'ca', 'cs', 'de', 'en', 'es', 'fr', 'it', 'ja', 'ko', 'nl', 'no', 'pl', 'pt', 'ru', 'zh',
  ])
  return supported.has(lang) ? lang : 'en'
}

function detectTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

const DEFAULTS: UserPreferences = {
  language: detectLanguage(),
  timezone: detectTimezone(),
  showRecentConnections: true,
  numberOfRecentConnections: 6,
  touchMode: 'touchpad',
  inputMethod: 'none',
  oskLayout: 'en-us-qwerty',
}

let cached: UserPreferences | null = null
let apiSyncEnabled = false
let saveTimer: number | null = null
const listeners = new Set<() => void>()

function emit() {
  listeners.forEach((l) => l())
}

function writeLocal(next: UserPreferences) {
  cached = next
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    /* storage unavailable */
  }
  emit()
}

export function getPreferences(): UserPreferences {
  if (cached) return cached
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    cached = raw ? { ...DEFAULTS, ...(JSON.parse(raw) as Partial<UserPreferences>) } : { ...DEFAULTS }
  } catch {
    cached = { ...DEFAULTS }
  }
  return cached
}

/** Pull saved preferences for the authenticated user from the Rust API. */
export async function syncPreferencesFromServer(): Promise<void> {
  try {
    const remote = await fetchServerPreferences()
    apiSyncEnabled = true
    if (remote) {
      writeLocal({ ...DEFAULTS, ...remote })
    }
  } catch {
    /* standalone mode — stay on localStorage */
  }
}

export function updatePreferences(patch: Partial<UserPreferences>) {
  const next: UserPreferences = { ...getPreferences(), ...patch }
  next.numberOfRecentConnections = Math.max(
    1,
    Math.min(20, Math.round(next.numberOfRecentConnections || 6)),
  )
  writeLocal(next)

  if (apiSyncEnabled) {
    if (saveTimer) window.clearTimeout(saveTimer)
    saveTimer = window.setTimeout(() => {
      putServerPreferences(getPreferences()).catch(() => {
        /* non-fatal background sync */
      })
    }, 300)
  }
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

export function usePreferences(): UserPreferences {
  return useSyncExternalStore(subscribe, getPreferences)
}
