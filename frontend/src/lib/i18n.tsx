import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { GUACAMOLE_BASE } from '../config'
import { usePreferences } from './preferences'

type TranslationTable = Record<string, Record<string, string> | string>

const tableCache = new Map<string, TranslationTable>()

async function fetchTranslation(lang: string): Promise<TranslationTable> {
  const existing = tableCache.get(lang)
  if (existing) return existing
  try {
    const res = await fetch(`${GUACAMOLE_BASE}translations/${encodeURIComponent(lang)}.json`)
    if (!res.ok) return {}
    const data = (await res.json()) as TranslationTable
    tableCache.set(lang, data)
    return data
  } catch {
    return {}
  }
}

function lookupKey(table: TranslationTable, key: string): string | undefined {
  const dot = key.indexOf('.')
  if (dot === -1) {
    const v = table[key]
    return typeof v === 'string' ? v : undefined
  }
  const ns = key.slice(0, dot)
  const sub = key.slice(dot + 1)
  const section = table[ns]
  if (section && typeof section === 'object') {
    const val = section[sub]
    if (typeof val === 'string') return val
  }
  return undefined
}

/** Convert a Guacamole identifier like "enable-sftp" into "ENABLE_SFTP" for translation lookup. */
function toTranslationToken(name: string): string {
  return name.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toUpperCase()
}

function humanizeIdentifier(name: string): string {
  return name
    .replace(/^guac-/i, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
}

export interface I18nContextValue {
  language: string
  /** Look up an official Guacamole translation key (e.g. "PROTOCOL_SSH.FIELD_HEADER_HOSTNAME"). */
  t: (key: string, fallback?: string, vars?: Record<string, string | number>) => string
  /** Translate a schema section header inside a namespace (e.g. "PROTOCOL_SSH", "network"). */
  tSection: (namespace: string, sectionName: string) => string
  /** Translate a schema field header inside a namespace. */
  tField: (namespace: string, fieldName: string) => string
  /** Translate an enum option value inside a namespace. */
  tOption: (namespace: string, fieldName: string, optionValue: string) => string
}

const I18nContext = createContext<I18nContextValue | null>(null)

export function I18nProvider({ children }: { children: ReactNode }) {
  const { language } = usePreferences()
  const [enTable, setEnTable] = useState<TranslationTable>(() => tableCache.get('en') ?? {})
  const [langTable, setLangTable] = useState<TranslationTable>(() => tableCache.get(language) ?? {})

  useEffect(() => {
    let cancelled = false
    fetchTranslation('en').then((data) => {
      if (!cancelled) setEnTable(data)
    })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    if (language === 'en') {
      return
    }
    fetchTranslation(language).then((data) => {
      if (!cancelled) setLangTable(data)
    })
    return () => {
      cancelled = true
    }
  }, [language])

  const activeTable = language === 'en' ? enTable : langTable

  const t = useCallback(
    (key: string, fallback?: string, vars?: Record<string, string | number>): string => {
      let text = lookupKey(activeTable, key) ?? lookupKey(enTable, key) ?? fallback ?? key
      if (vars) {
        for (const [k, v] of Object.entries(vars)) {
          text = text.replace(new RegExp(`\\{\\{\\s*${k}\\s*\\}\\}`, 'g'), String(v))
        }
      }
      return text
    },
    [activeTable, enTable],
  )

  const tSection = useCallback(
    (namespace: string, sectionName: string) => {
      const token = toTranslationToken(sectionName)
      return t(`${namespace}.SECTION_HEADER_${token}`, humanizeIdentifier(sectionName))
    },
    [t],
  )

  const tField = useCallback(
    (namespace: string, fieldName: string) => {
      const token = toTranslationToken(fieldName)
      return t(`${namespace}.FIELD_HEADER_${token}`, humanizeIdentifier(fieldName))
    },
    [t],
  )

  const tOption = useCallback(
    (namespace: string, fieldName: string, optionValue: string) => {
      const fieldToken = toTranslationToken(fieldName)
      const optToken = optionValue === '' ? 'EMPTY' : toTranslationToken(optionValue)
      const fallback = optionValue === '' ? 'Default' : humanizeIdentifier(optionValue)
      return t(`${namespace}.FIELD_OPTION_${fieldToken}_${optToken}`, fallback)
    },
    [t],
  )

  const value = useMemo<I18nContextValue>(
    () => ({ language, t, tSection, tField, tOption }),
    [language, t, tSection, tField, tOption],
  )

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

// eslint-disable-next-line react-refresh/only-export-components
export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext)
  if (!ctx) throw new Error('useI18n must be used within <I18nProvider>')
  return ctx
}
