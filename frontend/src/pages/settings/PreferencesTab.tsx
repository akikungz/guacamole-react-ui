import { useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { changePassword, getLanguages } from '../../api/endpoints'
import { GuacamoleApiError } from '../../api/http'
import { useSession } from '../../auth/useAuth'
import { CheckIcon, AlertTriangleIcon } from '../../components/Icons'
import {
  OSK_LAYOUTS,
  updatePreferences,
  usePreferences,
  type InputMethod,
  type OskLayoutId,
} from '../../lib/preferences'

const FALLBACK_LANGUAGES: Record<string, string> = {
  en: 'English',
  ca: 'Catalan',
  cs: 'Čeština',
  de: 'Deutsch',
  es: 'Spanish',
  fr: 'Français',
  it: 'Italiano',
  ja: '日本語',
  ko: '한국어',
  nl: 'Nederlands',
  no: 'Norsk Bokmål',
  pl: 'Polski',
  pt: 'Português',
  ru: 'Русский',
  zh: '简体中文',
}

function listTimezones(): string[] {
  try {
    const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] }
    return intl.supportedValuesOf ? intl.supportedValuesOf('timeZone') : ['UTC']
  } catch {
    return ['UTC']
  }
}

export function PreferencesTab() {
  const session = useSession()
  const prefs = usePreferences()
  const languagesQuery = useQuery({
    queryKey: ['languages'],
    queryFn: getLanguages,
    staleTime: Infinity,
  })
  const languages = languagesQuery.data ?? FALLBACK_LANGUAGES
  const timezones = listTimezones()

  const [oldPassword, setOldPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [pwSaving, setPwSaving] = useState(false)
  const [pwError, setPwError] = useState<string | null>(null)
  const [pwSuccess, setPwSuccess] = useState(false)

  const handlePasswordSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (newPassword !== confirmPassword) {
      setPwError('New passwords do not match.')
      return
    }
    setPwSaving(true)
    setPwError(null)
    setPwSuccess(false)
    try {
      await changePassword(session.dataSource, session.username, oldPassword, newPassword)
      setOldPassword('')
      setNewPassword('')
      setConfirmPassword('')
      setPwSuccess(true)
    } catch (err) {
      setPwError(err instanceof GuacamoleApiError ? err.message : 'Unable to update password.')
    } finally {
      setPwSaving(false)
    }
  }

  return (
    <div className="space-y-6">
      {/* Locale & Timezone */}
      <section className="surface p-5 ring-1 ring-white/7 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-ink-50">Locale &amp; Region</h2>
          <p className="mt-0.5 text-xs text-ink-400">
            Display language and timezone forwarded to remote sessions during connection.
          </p>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="pref-language" className="block text-xs font-medium text-ink-300 mb-1.5">
              Display language
            </label>
            <select
              id="pref-language"
              value={prefs.language}
              onChange={(e) => updatePreferences({ language: e.target.value })}
              className="field py-2 text-sm"
            >
              {Object.entries(languages)
                .sort((a, b) => a[1].localeCompare(b[1]))
                .map(([code, label]) => (
                  <option key={code} value={code}>
                    {label} ({code})
                  </option>
                ))}
            </select>
          </div>

          <div>
            <label htmlFor="pref-timezone" className="block text-xs font-medium text-ink-300 mb-1.5">
              Timezone
            </label>
            <select
              id="pref-timezone"
              value={prefs.timezone}
              onChange={(e) => updatePreferences({ timezone: e.target.value })}
              className="field py-2 text-sm"
            >
              {timezones.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      {/* Appearance */}
      <section className="surface p-5 ring-1 ring-white/7 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-ink-50">Appearance</h2>
          <p className="mt-0.5 text-xs text-ink-400">
            Configure recent connection thumbnails shown on the Connections home screen.
          </p>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 items-center">
          <label className="flex items-center gap-3 rounded-xl bg-ink-950/60 px-3.5 py-2.5 ring-1 ring-white/7 cursor-pointer">
            <input
              type="checkbox"
              checked={prefs.showRecentConnections}
              onChange={(e) => updatePreferences({ showRecentConnections: e.target.checked })}
              className="h-4 w-4 rounded accent-avocado-500"
            />
            <span className="text-xs font-medium text-ink-200">Show recent connections on home page</span>
          </label>

          <div>
            <label htmlFor="pref-recent-count" className="block text-xs font-medium text-ink-300 mb-1.5">
              Maximum recent connections (1–20)
            </label>
            <input
              id="pref-recent-count"
              type="number"
              min={1}
              max={20}
              disabled={!prefs.showRecentConnections}
              value={prefs.numberOfRecentConnections}
              onChange={(e) => updatePreferences({ numberOfRecentConnections: Number(e.target.value) })}
              className="field py-2 text-sm disabled:opacity-40"
            />
          </div>
        </div>
      </section>

      {/* Default Input Method & Mouse Emulation */}
      <section className="surface p-5 ring-1 ring-white/7 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-ink-50">Default Input Settings</h2>
          <p className="mt-0.5 text-xs text-ink-400">
            Applied automatically when launching a remote session (can still be changed per session).
          </p>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <label htmlFor="pref-input-method" className="block text-xs font-medium text-ink-300 mb-1.5">
              Input method
            </label>
            <select
              id="pref-input-method"
              value={prefs.inputMethod}
              onChange={(e) => updatePreferences({ inputMethod: e.target.value as InputMethod })}
              className="field py-2 text-sm"
            >
              <option value="none">None (direct hardware keyboard)</option>
              <option value="osk">On-screen keyboard</option>
              <option value="text">Text input (IME / mobile)</option>
            </select>
          </div>

          <div>
            <label htmlFor="pref-osk-layout" className="block text-xs font-medium text-ink-300 mb-1.5">
              On-screen keyboard layout
            </label>
            <select
              id="pref-osk-layout"
              value={prefs.oskLayout}
              onChange={(e) => updatePreferences({ oskLayout: e.target.value as OskLayoutId })}
              className="field py-2 text-sm"
            >
              {OSK_LAYOUTS.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="pref-touch-mode" className="block text-xs font-medium text-ink-300 mb-1.5">
              Touch mouse emulation
            </label>
            <select
              id="pref-touch-mode"
              value={prefs.touchMode}
              onChange={(e) =>
                updatePreferences({ touchMode: e.target.value as 'touchpad' | 'touchscreen' })
              }
              className="field py-2 text-sm"
            >
              <option value="touchpad">Touchpad (relative drag)</option>
              <option value="touchscreen">Touchscreen (direct tap)</option>
            </select>
          </div>
        </div>
      </section>

      {/* Change Password */}
      {Boolean(session.username) && (
        <section className="surface p-5 ring-1 ring-white/7 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-ink-50">Change Password</h2>
            <p className="mt-0.5 text-xs text-ink-400">
              Update the password for <span className="font-mono text-ink-200">{session.username}</span>.
            </p>
          </div>

          <form onSubmit={handlePasswordSubmit} className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor="pref-old-pw" className="block text-xs font-medium text-ink-300 mb-1.5">
                Current password
              </label>
              <input
                id="pref-old-pw"
                type="password"
                required
                autoComplete="current-password"
                value={oldPassword}
                onChange={(e) => setOldPassword(e.target.value)}
                className="field py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="pref-new-pw" className="block text-xs font-medium text-ink-300 mb-1.5">
                New password
              </label>
              <input
                id="pref-new-pw"
                type="password"
                required
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="field py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="pref-confirm-pw" className="block text-xs font-medium text-ink-300 mb-1.5">
                Confirm new password
              </label>
              <input
                id="pref-confirm-pw"
                type="password"
                required
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="field py-2 text-sm"
              />
            </div>

            <div className="sm:col-span-3 flex flex-wrap items-center justify-between gap-3">
              <div>
                {pwError && (
                  <span className="inline-flex items-center gap-1.5 text-xs text-danger-400">
                    <AlertTriangleIcon className="w-4 h-4" />
                    {pwError}
                  </span>
                )}
                {pwSuccess && (
                  <span className="inline-flex items-center gap-1.5 text-xs text-avocado-300">
                    <CheckIcon className="w-4 h-4" />
                    Password updated successfully.
                  </span>
                )}
              </div>
              <button
                type="submit"
                disabled={pwSaving}
                className="rounded-xl bg-avocado-500 px-4 py-2 text-xs font-semibold text-ink-950 hover:bg-avocado-400 disabled:opacity-50"
              >
                {pwSaving ? 'Updating…' : 'Update password'}
              </button>
            </div>
          </form>
        </section>
      )}
    </div>
  )
}
