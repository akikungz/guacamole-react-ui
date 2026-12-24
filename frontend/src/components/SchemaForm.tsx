import { useMemo, useState } from 'react'
import type { SchemaField, SchemaForm as SchemaFormDef } from '../api/types'
import { useI18n } from '../lib/i18n'
import { EyeIcon, EyeOffIcon } from './Icons'

export interface SchemaFormProps {
  forms: SchemaFormDef[]
  /** Translation namespace, e.g. "PROTOCOL_SSH", "USER_ATTRIBUTES", "CONNECTION_ATTRIBUTES". */
  namespace: string
  values: Record<string, string | null | undefined>
  onChange: (name: string, value: string | null) => void
  disabled?: boolean
  /** Render sections as collapsible cards when there are many sections (e.g. RDP parameters). */
  collapsible?: boolean
}

let cachedTimezones: string[] | null = null
function getTimezones(): string[] {
  if (cachedTimezones) return cachedTimezones
  try {
    const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] }
    cachedTimezones = intl.supportedValuesOf ? intl.supportedValuesOf('timeZone') : ['UTC']
  } catch {
    cachedTimezones = ['UTC']
  }
  return cachedTimezones
}

export function SchemaForm({
  forms,
  namespace,
  values,
  onChange,
  disabled = false,
  collapsible = false,
}: SchemaFormProps) {
  const { tSection } = useI18n()
  const nonEmpty = useMemo(() => forms.filter((f) => f.fields && f.fields.length > 0), [forms])

  if (nonEmpty.length === 0) return null

  return (
    <div className="space-y-4">
      {nonEmpty.map((form, idx) => {
        const key = form.name ?? `section-${idx}`
        const title = form.name ? tSection(namespace, form.name) : null

        if (collapsible && title) {
          return (
            <details
              key={key}
              open={idx < 2}
              className="group rounded-xl bg-ink-950/50 ring-1 ring-white/7 overflow-hidden"
            >
              <summary className="cursor-pointer select-none px-4 py-3 text-xs font-semibold uppercase tracking-wider text-ink-200 hover:bg-ink-800/50 transition-colors flex items-center justify-between">
                <span>{title}</span>
                <span className="text-[0.6875rem] font-normal normal-case text-ink-500">
                  {form.fields.length} {form.fields.length === 1 ? 'field' : 'fields'}
                </span>
              </summary>
              <div className="border-t hairline px-4 py-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                {form.fields.map((field) => (
                  <SchemaFieldControl
                    key={field.name}
                    field={field}
                    namespace={namespace}
                    value={values[field.name] ?? ''}
                    onChange={(v) => onChange(field.name, v)}
                    disabled={disabled}
                  />
                ))}
              </div>
            </details>
          )
        }

        return (
          <div
            key={key}
            className="rounded-xl bg-ink-950/50 p-4 ring-1 ring-white/7 space-y-4"
          >
            {title && <h4 className="eyebrow">{title}</h4>}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {form.fields.map((field) => (
                <SchemaFieldControl
                  key={field.name}
                  field={field}
                  namespace={namespace}
                  value={values[field.name] ?? ''}
                  onChange={(v) => onChange(field.name, v)}
                  disabled={disabled}
                />
              ))}
            </div>
          </div>
        )
      })}
    </div>
  )
}

function SchemaFieldControl({
  field,
  namespace,
  value,
  onChange,
  disabled,
}: {
  field: SchemaField
  namespace: string
  value: string
  onChange: (value: string | null) => void
  disabled: boolean
}) {
  const { tField, tOption } = useI18n()
  const [showSecret, setShowSecret] = useState(false)

  const id = `schema-${namespace}-${field.name}`
  const label = tField(namespace, field.name)
  const type = (field.type || 'TEXT').toUpperCase()

  if (type === 'BOOLEAN') {
    const truthy = field.options?.[0] ?? 'true'
    const checked = value === truthy
    return (
      <label
        htmlFor={id}
        className="flex items-center gap-3 rounded-xl bg-ink-900/70 px-3.5 py-2.5 ring-1 ring-white/6 cursor-pointer hover:ring-white/12 transition-colors sm:col-span-1"
      >
        <input
          id={id}
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked ? truthy : null)}
          className="h-4 w-4 rounded accent-avocado-500"
        />
        <span className="text-xs font-medium text-ink-200">{label}</span>
      </label>
    )
  }

  if (type === 'MULTILINE') {
    return (
      <div className="sm:col-span-2">
        <label htmlFor={id} className="block text-xs font-medium text-ink-300 mb-1.5">
          {label}
        </label>
        <textarea
          id={id}
          rows={4}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value || null)}
          className="field font-mono text-xs resize-y"
        />
      </div>
    )
  }

  if (type === 'ENUM') {
    const options = field.options ?? ['']
    return (
      <div>
        <label htmlFor={id} className="block text-xs font-medium text-ink-300 mb-1.5">
          {label}
        </label>
        <select
          id={id}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value || null)}
          className="field text-sm py-2"
        >
          {!options.includes('') && <option value="">Default</option>}
          {options.map((opt) => (
            <option key={opt} value={opt}>
              {tOption(namespace, field.name, opt)}
            </option>
          ))}
        </select>
      </div>
    )
  }

  if (type === 'TERMINAL_COLOR_SCHEME') {
    const presets = field.options ?? ['', 'black-white', 'gray-black', 'green-black', 'white-black']
    const isCustom = value !== '' && !presets.includes(value)
    return (
      <div className="sm:col-span-2 space-y-2">
        <label htmlFor={id} className="block text-xs font-medium text-ink-300">
          {label}
        </label>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <select
            id={id}
            value={isCustom ? '__custom__' : value}
            disabled={disabled}
            onChange={(e) => {
              if (e.target.value === '__custom__') onChange('foreground: rgb:dd/dd/dd;\nbackground: rgb:10/14/12;')
              else onChange(e.target.value || null)
            }}
            className="field text-sm py-2"
          >
            {presets.map((opt) => (
              <option key={opt} value={opt}>
                {tOption(namespace, field.name, opt)}
              </option>
            ))}
            <option value="__custom__">Custom color scheme…</option>
          </select>
          {isCustom && (
            <input
              type="text"
              value={value}
              disabled={disabled}
              placeholder="foreground: rgb:ff/ff/ff; background: rgb:00/00/00;"
              onChange={(e) => onChange(e.target.value || null)}
              className="field font-mono text-xs py-2"
            />
          )}
        </div>
      </div>
    )
  }

  if (type === 'TIMEZONE') {
    const zones = getTimezones()
    return (
      <div>
        <label htmlFor={id} className="block text-xs font-medium text-ink-300 mb-1.5">
          {label}
        </label>
        <select
          id={id}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value || null)}
          className="field text-sm py-2"
        >
          <option value="">Default</option>
          {zones.map((tz) => (
            <option key={tz} value={tz}>
              {tz}
            </option>
          ))}
        </select>
      </div>
    )
  }

  if (type === 'PASSWORD') {
    return (
      <div>
        <label htmlFor={id} className="block text-xs font-medium text-ink-300 mb-1.5">
          {label}
        </label>
        <div className="relative">
          <input
            id={id}
            type={showSecret ? 'text' : 'password'}
            value={value}
            disabled={disabled}
            autoComplete="new-password"
            onChange={(e) => onChange(e.target.value || null)}
            className="field pr-10 py-2 text-sm"
          />
          <button
            type="button"
            tabIndex={-1}
            aria-label={showSecret ? 'Hide value' : 'Show value'}
            onClick={() => setShowSecret((s) => !s)}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-ink-400 hover:text-ink-100"
          >
            {showSecret ? <EyeOffIcon className="w-4 h-4" /> : <EyeIcon className="w-4 h-4" />}
          </button>
        </div>
      </div>
    )
  }

  const inputType =
    type === 'NUMERIC'
      ? 'number'
      : type === 'EMAIL'
        ? 'email'
        : type === 'DATE'
          ? 'date'
          : type === 'TIME'
            ? 'time'
            : 'text'

  return (
    <div>
      <label htmlFor={id} className="block text-xs font-medium text-ink-300 mb-1.5">
        {label}
      </label>
      <input
        id={id}
        type={inputType}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value || null)}
        className="field py-2 text-sm"
      />
    </div>
  )
}
