import { useRef, useState } from 'react'
import clsx from 'clsx'
import { BrandMark } from '../../components/Brand'
import {
  AlertTriangleIcon,
  CheckIcon,
  DownloadIcon,
  RefreshIcon,
  TrashIcon,
  UploadIcon,
} from '../../components/Icons'
import {
  ACCENT_PRESETS,
  exportBrandingJson,
  importBrandingJson,
  resetBranding,
  saveBrandingToServer,
  updateBranding,
  useBranding,
  useBrandingMeta,
  type SurfaceTint,
  type ThemeMode,
} from '../../lib/branding'

const MAX_LOGO_BYTES = 512 * 1024 // 512 KB

export function BrandingTab({ isAdmin = true }: { isAdmin?: boolean }) {
  const branding = useBranding()
  const meta = useBrandingMeta()
  const logoInputRef = useRef<HTMLInputElement>(null)
  const importInputRef = useRef<HTMLInputElement>(null)
  const [saving, setSaving] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)

  const canSaveToOrg = meta.source === 'api' && isAdmin
  const isReadOnlyApi = meta.source === 'api' && !isAdmin

  const applyDraft = (patch: Partial<typeof branding>) => {
    if (isReadOnlyApi) return
    updateBranding(patch)
    setDirty(true)
  }

  const handleSave = async () => {
    setSaving(true)
    setNotice(null)
    try {
      await saveBrandingToServer()
      setDirty(false)
      setNotice({
        type: 'ok',
        text:
          meta.source === 'api'
            ? 'Saved organization branding to PostgreSQL.'
            : 'Branding saved locally.',
      })
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to save branding.',
      })
    } finally {
      setSaving(false)
    }
  }

  const handleReset = async () => {
    setSaving(true)
    setNotice(null)
    try {
      await resetBranding()
      setDirty(false)
      setNotice({ type: 'ok', text: 'Restored default Guacamole branding.' })
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to reset branding.',
      })
    } finally {
      setSaving(false)
    }
  }

  const handleLogoFile = (file: File) => {
    if (!file.type.startsWith('image/')) {
      setNotice({ type: 'err', text: 'Please select an image file (SVG, PNG, WebP, or JPG).' })
      return
    }
    if (file.size > MAX_LOGO_BYTES) {
      setNotice({ type: 'err', text: 'Logo image must be 512 KB or smaller.' })
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        applyDraft({ logoUrl: reader.result })
        setNotice({ type: 'ok', text: `Loaded logo from "${file.name}". Click Save to persist org-wide.` })
      }
    }
    reader.readAsDataURL(file)
  }

  const handleExport = () => {
    const json = exportBrandingJson()
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'branding.json'
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
  }

  const handleImport = async (file: File) => {
    try {
      const text = await file.text()
      importBrandingJson(text)
      setDirty(true)
      setNotice({
        type: 'ok',
        text: `Loaded branding from "${file.name}". Click Save to persist org-wide.`,
      })
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to parse branding.json.',
      })
    }
  }

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-ink-50">Organization Branding &amp; Theme</h2>
            {meta.source === 'api' ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-avocado-900/70 px-2.5 py-0.5 text-[0.6875rem] font-medium text-avocado-300 ring-1 ring-avocado-600/40">
                <span className="h-1.5 w-1.5 rounded-full bg-avocado-400" />
                Synced to PostgreSQL
                {meta.updatedBy ? ` · updated by ${meta.updatedBy}` : ''}
              </span>
            ) : (
              <span className="inline-flex items-center rounded-full bg-ink-800 px-2.5 py-0.5 text-[0.6875rem] text-ink-400 ring-1 ring-white/8">
                Local browser storage
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-ink-400">
            Customize organization identity, logo, colors, and theme mode.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={importInputRef}
            type="file"
            accept=".json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) void handleImport(file)
              e.target.value = ''
            }}
          />
          {!isReadOnlyApi && (
            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-ink-850 px-3 py-2 text-xs font-medium text-ink-200 ring-1 ring-white/8 hover:bg-ink-800"
            >
              <UploadIcon className="w-3.5 h-3.5 text-ink-400" />
              Import JSON
            </button>
          )}
          <button
            id="export-branding-btn"
            type="button"
            onClick={handleExport}
            className="inline-flex items-center gap-1.5 rounded-xl bg-ink-850 px-3 py-2 text-xs font-medium text-ink-200 ring-1 ring-white/8 hover:bg-ink-800"
          >
            <DownloadIcon className="w-3.5 h-3.5 text-ink-400" />
            Export branding.json
          </button>
          {!isReadOnlyApi && (
            <button
              id="reset-branding-btn"
              type="button"
              disabled={saving}
              onClick={() => void handleReset()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-ink-850 px-3 py-2 text-xs font-medium text-ink-300 ring-1 ring-white/8 hover:bg-ink-800 hover:text-ink-50 disabled:opacity-50"
            >
              <RefreshIcon className="w-3.5 h-3.5" />
              Reset
            </button>
          )}
          {canSaveToOrg && (
            <button
              id="save-branding-btn"
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-avocado-500 px-4 py-2 text-xs font-semibold text-ink-950 hover:bg-avocado-400 disabled:opacity-50"
            >
              <CheckIcon className="w-3.5 h-3.5" />
              {saving ? 'Saving…' : dirty ? 'Save changes' : 'Save'}
            </button>
          )}
        </div>
      </div>

      {isReadOnlyApi && (
        <div className="rounded-xl bg-ink-850 px-4 py-3 text-xs text-ink-300 ring-1 ring-white/8">
          Organization branding is managed by Guacamole administrators. Sign in with an admin account to edit.
        </div>
      )}

      {notice && (
        <div
          className={clsx(
            'flex items-center justify-between gap-2 rounded-xl px-4 py-2.5 text-xs ring-1',
            notice.type === 'ok'
              ? 'bg-avocado-900/70 text-avocado-300 ring-avocado-600/40'
              : 'bg-danger-900/70 text-danger-400 ring-danger-500/30',
          )}
        >
          <span className="inline-flex items-center gap-2">
            {notice.type === 'ok' ? <CheckIcon className="w-4 h-4" /> : <AlertTriangleIcon className="w-4 h-4" />}
            {notice.text}
          </span>
          <button type="button" onClick={() => setNotice(null)} className="text-ink-400 hover:text-ink-100">
            Dismiss
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Left 2 cols: Controls */}
        <fieldset disabled={isReadOnlyApi} className="space-y-6 lg:col-span-2 disabled:opacity-65">
          {/* Identity & Login Copy */}
          <section className="surface p-5 ring-1 ring-white/7 space-y-4">
            <h3 className="eyebrow">Organization identity</h3>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="brand-app-name" className="block text-xs font-medium text-ink-300 mb-1.5">
                  Organization / App name
                </label>
                <input
                  id="brand-app-name"
                  type="text"
                  value={branding.appName}
                  onChange={(e) => applyDraft({ appName: e.target.value })}
                  placeholder="Guacamole"
                  className="field py-2 text-sm"
                />
              </div>
              <div>
                <label htmlFor="brand-tagline" className="block text-xs font-medium text-ink-300 mb-1.5">
                  Tagline / Subtitle
                </label>
                <input
                  id="brand-tagline"
                  type="text"
                  value={branding.tagline}
                  onChange={(e) => applyDraft({ tagline: e.target.value })}
                  placeholder="Remote Desktop Gateway"
                  className="field py-2 text-sm"
                />
              </div>
            </div>

            <div>
              <label htmlFor="brand-login-msg" className="block text-xs font-medium text-ink-300 mb-1.5">
                Login notice / acceptable use banner (optional)
              </label>
              <textarea
                id="brand-login-msg"
                rows={2}
                value={branding.loginMessage}
                onChange={(e) => applyDraft({ loginMessage: e.target.value })}
                placeholder="e.g. Authorized personnel only. All remote sessions are logged."
                className="field py-2 text-sm resize-y"
              />
            </div>

            <div>
              <label htmlFor="brand-footer" className="block text-xs font-medium text-ink-300 mb-1.5">
                Footer / Support text (optional)
              </label>
              <input
                id="brand-footer"
                type="text"
                value={branding.footerText}
                onChange={(e) => applyDraft({ footerText: e.target.value })}
                placeholder="e.g. Need access? Contact IT Helpdesk (helpdesk@acme.internal)"
                className="field py-2 text-sm"
              />
            </div>
          </section>

          {/* Logo */}
          <section className="surface p-5 ring-1 ring-white/7 space-y-4">
            <h3 className="eyebrow">Logo &amp; Favicon</h3>
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
              <BrandMark className="w-16 h-16" />
              <div className="flex-1 space-y-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    ref={logoInputRef}
                    type="file"
                    accept="image/svg+xml,image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0]
                      if (file) handleLogoFile(file)
                      e.target.value = ''
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => logoInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-avocado-500 px-3.5 py-2 text-xs font-semibold text-ink-950 hover:bg-avocado-400"
                  >
                    <UploadIcon className="w-3.5 h-3.5" />
                    Upload logo
                  </button>
                  {branding.logoUrl && (
                    <button
                      type="button"
                      onClick={() => applyDraft({ logoUrl: '' })}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-ink-800 px-3 py-2 text-xs font-medium text-danger-400 ring-1 ring-white/8 hover:bg-danger-900/70"
                    >
                      <TrashIcon className="w-3.5 h-3.5" />
                      Remove logo
                    </button>
                  )}
                </div>
                <div>
                  <label htmlFor="brand-logo-url" className="block text-[0.6875rem] text-ink-400 mb-1">
                    Or paste an image URL (SVG, PNG, WebP — also updates the browser favicon)
                  </label>
                  <input
                    id="brand-logo-url"
                    type="text"
                    value={branding.logoUrl.startsWith('data:') ? '' : branding.logoUrl}
                    onChange={(e) => applyDraft({ logoUrl: e.target.value.trim() })}
                    placeholder={
                      branding.logoUrl.startsWith('data:')
                        ? 'Using uploaded image (paste a URL to replace)'
                        : 'https://example.com/logo.svg'
                    }
                    className="field py-1.5 text-xs font-mono"
                  />
                </div>
              </div>
            </div>
          </section>

          {/* Theme Mode & Accent Color */}
          <section className="surface p-5 ring-1 ring-white/7 space-y-5">
            <h3 className="eyebrow">Theme &amp; Colors</h3>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <div className="text-xs font-medium text-ink-300 mb-2">Appearance mode</div>
                <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-ink-950/70 p-1 ring-1 ring-white/7">
                  {(
                    [
                      { id: 'dark', label: 'Dark' },
                      { id: 'light', label: 'Light' },
                      { id: 'system', label: 'System' },
                    ] as Array<{ id: ThemeMode; label: string }>
                  ).map((m) => (
                    <button
                      key={m.id}
                      id={`theme-mode-${m.id}`}
                      type="button"
                      onClick={() => applyDraft({ themeMode: m.id })}
                      className={clsx(
                        'rounded-lg py-1.5 text-xs font-medium transition-colors',
                        branding.themeMode === m.id
                          ? 'bg-ink-800 text-avocado-300 ring-1 ring-white/10'
                          : 'text-ink-400 hover:text-ink-200',
                      )}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="text-xs font-medium text-ink-300 mb-2">Surface palette</div>
                <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-ink-950/70 p-1 ring-1 ring-white/7">
                  {(
                    [
                      { id: 'neutral', label: 'Neutral Slate' },
                      { id: 'tinted', label: 'Accent-tinted' },
                    ] as Array<{ id: SurfaceTint; label: string }>
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => applyDraft({ surfaceTint: opt.id })}
                      className={clsx(
                        'rounded-lg py-1.5 text-xs font-medium transition-colors',
                        branding.surfaceTint === opt.id
                          ? 'bg-ink-800 text-avocado-300 ring-1 ring-white/10'
                          : 'text-ink-400 hover:text-ink-200',
                      )}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="space-y-2.5">
              <div className="text-xs font-medium text-ink-300">Accent color</div>
              <div className="flex flex-wrap items-center gap-2">
                {ACCENT_PRESETS.map((preset) => {
                  const selected = branding.accentColor.toLowerCase() === preset.hex.toLowerCase()
                  return (
                    <button
                      key={preset.id}
                      id={`accent-${preset.id}`}
                      type="button"
                      onClick={() => applyDraft({ accentColor: preset.hex })}
                      className={clsx(
                        'inline-flex items-center gap-2 rounded-xl px-3 py-1.5 text-xs font-medium ring-1 transition-all',
                        selected
                          ? 'bg-ink-800 text-ink-50 ring-avocado-400'
                          : 'bg-ink-950/60 text-ink-300 ring-white/8 hover:bg-ink-800',
                      )}
                    >
                      <span
                        className="h-3.5 w-3.5 rounded-full ring-1 ring-black/20"
                        style={{ backgroundColor: preset.hex }}
                      />
                      <span>{preset.label}</span>
                    </button>
                  )
                })}

                <label className="inline-flex items-center gap-2 rounded-xl bg-ink-950/60 px-3 py-1.5 text-xs font-medium text-ink-300 ring-1 ring-white/8 cursor-pointer hover:bg-ink-800">
                  <input
                    id="brand-custom-color"
                    type="color"
                    value={branding.accentColor}
                    onChange={(e) => applyDraft({ accentColor: e.target.value })}
                    className="h-4 w-4 cursor-pointer rounded border-0 bg-transparent p-0"
                  />
                  <span className="font-mono uppercase">{branding.accentColor}</span>
                </label>
              </div>
            </div>
          </section>
        </fieldset>

        {/* Right col: Live Brand Preview */}
        <div className="space-y-4">
          <div className="surface p-5 space-y-4 sticky top-20">
            <h3 className="eyebrow">Live login preview</h3>
            <div className="overflow-hidden rounded-lg bg-ink-900 border hairline">
              <div className="grid grid-cols-5">
                <div className="col-span-2 bg-ink-950 border-r hairline enterprise-grid-bg p-3 flex flex-col justify-between gap-4">
                  <div className="flex items-center gap-1.5">
                    <BrandMark className="w-6 h-6" />
                    <div className="min-w-0">
                      <div className="truncate text-[0.65rem] font-semibold text-ink-50">
                        {branding.appName || 'Guacamole'}
                      </div>
                      <div className="truncate text-[0.55rem] text-ink-400">
                        {branding.tagline || 'Enterprise Gateway'}
                      </div>
                    </div>
                  </div>
                  <div className="space-y-1">
                    <div className="h-1.5 w-14 rounded-full bg-ink-700" />
                    <div className="h-1 w-10 rounded-full bg-ink-800" />
                  </div>
                </div>
                <div className="col-span-3 p-3.5 space-y-2.5 text-left">
                  <div>
                    <div className="text-[0.6875rem] font-semibold text-ink-50">Sign in</div>
                    <div className="text-[0.55rem] text-ink-400 truncate">
                      {branding.appName || 'Guacamole'} workspace
                    </div>
                  </div>
                  {branding.loginMessage && (
                    <div className="rounded bg-ink-850 px-2 py-1 text-[0.58rem] text-ink-300 border hairline line-clamp-2">
                      {branding.loginMessage}
                    </div>
                  )}
                  <div className="space-y-1.5">
                    <div className="h-5 rounded bg-ink-950/80 border hairline" />
                    <div className="h-5 rounded bg-ink-950/80 border hairline" />
                    <div className="rounded bg-avocado-500 py-1 text-center text-[0.625rem] font-semibold">
                      Sign in
                    </div>
                  </div>
                  {branding.footerText && (
                    <p className="truncate text-[0.55rem] text-ink-400">{branding.footerText}</p>
                  )}
                </div>
              </div>
            </div>

            <div className="rounded-lg bg-ink-950/60 p-3.5 border hairline text-[0.6875rem] text-ink-400 space-y-1.5">
              <div className="font-semibold text-ink-200">Storage backend</div>
              <p className="leading-relaxed">
                {meta.source === 'api'
                  ? 'Changes saved here are persisted in PostgreSQL (guac_ui_branding) via the Rust customization API and apply immediately to all users.'
                  : 'Running in standalone mode. Start the Rust custom-api service for PostgreSQL persistence, or export branding.json to deploy statically.'}
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
