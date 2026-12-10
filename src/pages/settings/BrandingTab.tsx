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
  updateBranding,
  useBranding,
  type SurfaceTint,
  type ThemeMode,
} from '../../lib/branding'

const MAX_LOGO_BYTES = 512 * 1024 // 512 KB

export function BrandingTab() {
  const branding = useBranding()
  const logoInputRef = useRef<HTMLInputElement>(null)
  const importInputRef = useRef<HTMLInputElement>(null)
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)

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
        updateBranding({ logoUrl: reader.result })
        setNotice({ type: 'ok', text: `Logo updated from "${file.name}".` })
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
      setNotice({ type: 'ok', text: `Applied branding from "${file.name}".` })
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
          <h2 className="text-sm font-semibold text-ink-50">Organization Branding &amp; Theme</h2>
          <p className="mt-0.5 text-xs text-ink-400">
            Customize identity, logo, colors, and theme mode. Export <code className="font-mono text-ink-200">branding.json</code> to deploy org-wide in nginx.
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
          <button
            type="button"
            onClick={() => importInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-ink-850 px-3 py-2 text-xs font-medium text-ink-200 ring-1 ring-white/8 hover:bg-ink-800"
          >
            <UploadIcon className="w-3.5 h-3.5 text-ink-400" />
            Import JSON
          </button>
          <button
            id="export-branding-btn"
            type="button"
            onClick={handleExport}
            className="inline-flex items-center gap-1.5 rounded-xl bg-ink-850 px-3 py-2 text-xs font-medium text-ink-200 ring-1 ring-white/8 hover:bg-ink-800"
          >
            <DownloadIcon className="w-3.5 h-3.5 text-ink-400" />
            Export branding.json
          </button>
          <button
            id="reset-branding-btn"
            type="button"
            onClick={() => {
              resetBranding()
              setNotice({ type: 'ok', text: 'Restored default Guacamole branding.' })
            }}
            className="inline-flex items-center gap-1.5 rounded-xl bg-ink-850 px-3 py-2 text-xs font-medium text-ink-300 ring-1 ring-white/8 hover:bg-ink-800 hover:text-ink-50"
          >
            <RefreshIcon className="w-3.5 h-3.5" />
            Reset
          </button>
        </div>
      </div>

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
        <div className="space-y-6 lg:col-span-2">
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
                  onChange={(e) => updateBranding({ appName: e.target.value })}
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
                  onChange={(e) => updateBranding({ tagline: e.target.value })}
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
                onChange={(e) => updateBranding({ loginMessage: e.target.value })}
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
                onChange={(e) => updateBranding({ footerText: e.target.value })}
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
                      onClick={() => updateBranding({ logoUrl: '' })}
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
                    onChange={(e) => updateBranding({ logoUrl: e.target.value.trim() })}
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
                      onClick={() => updateBranding({ themeMode: m.id })}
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
                      { id: 'tinted', label: 'Accent-tinted' },
                      { id: 'neutral', label: 'Pure neutral' },
                    ] as Array<{ id: SurfaceTint; label: string }>
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => updateBranding({ surfaceTint: opt.id })}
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
                      onClick={() => updateBranding({ accentColor: preset.hex })}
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
                    onChange={(e) => updateBranding({ accentColor: e.target.value })}
                    className="h-4 w-4 cursor-pointer rounded border-0 bg-transparent p-0"
                  />
                  <span className="font-mono uppercase">{branding.accentColor}</span>
                </label>
              </div>
            </div>
          </section>
        </div>

        {/* Right col: Live Brand Preview */}
        <div className="space-y-4">
          <div className="surface p-5 ring-1 ring-white/7 space-y-4 sticky top-20">
            <h3 className="eyebrow">Live login preview</h3>
            <div className="rounded-xl bg-ink-900 p-5 ring-1 ring-white/8 text-center space-y-3">
              <div className="flex justify-center">
                <BrandMark className="w-11 h-11" />
              </div>
              <div>
                <div className="text-base font-semibold text-ink-50">
                  {branding.appName || 'Guacamole'}
                </div>
                <div className="text-xs text-ink-400">
                  {branding.tagline || 'Remote Desktop Gateway'}
                </div>
              </div>
              {branding.loginMessage && (
                <div className="rounded-lg bg-ink-850 px-3 py-2 text-[0.6875rem] text-ink-300 ring-1 ring-white/8 text-left">
                  {branding.loginMessage}
                </div>
              )}
              <div className="space-y-2 pt-1 text-left">
                <div className="h-7 rounded-lg bg-ink-950/80 ring-1 ring-white/8" />
                <div className="h-7 rounded-lg bg-ink-950/80 ring-1 ring-white/8" />
                <div className="rounded-lg bg-avocado-500 py-1.5 text-center text-xs font-semibold text-ink-950">
                  Sign in
                </div>
              </div>
              {branding.footerText && (
                <p className="pt-1 text-[0.6875rem] text-ink-400">{branding.footerText}</p>
              )}
            </div>

            <div className="rounded-xl bg-ink-950/60 p-3.5 ring-1 ring-white/7 text-[0.6875rem] text-ink-400 space-y-1.5">
              <div className="font-semibold text-ink-200">Org-wide deployment tip</div>
              <p className="leading-relaxed">
                Click <span className="text-ink-200 font-medium">Export branding.json</span> and mount it at{' '}
                <code className="font-mono text-ink-300">/usr/share/nginx/html/branding.json</code> in the UI container
                so every user sees your organization’s branding automatically on first visit.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
