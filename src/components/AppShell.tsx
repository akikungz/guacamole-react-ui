import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, NavLink } from 'react-router-dom'
import clsx from 'clsx'
import { changePassword } from '../api/endpoints'
import { GuacamoleApiError } from '../api/http'
import { useAuth, useSession } from '../auth/useAuth'
import { useBranding } from '../lib/branding'
import { initials } from '../lib/format'
import { BrandMark } from './Brand'
import {
  ActivityIcon,
  CheckIcon,
  ChevronDownIcon,
  KeyIcon,
  LogOutIcon,
  MonitorIcon,
  SettingsIcon,
  XIcon,
} from './Icons'

export function AppShell({ children }: { children: ReactNode }) {
  const { logout } = useAuth()
  const session = useSession()
  const branding = useBranding()
  const [menuOpen, setMenuOpen] = useState(false)
  const [passwordModalOpen, setPasswordModalOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  const navLinkClass = ({ isActive }: { isActive: boolean }) =>
    clsx(
      'inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors',
      isActive
        ? 'bg-ink-700/90 text-ink-50 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]'
        : 'text-ink-300 hover:bg-ink-800 hover:text-ink-100',
    )

  return (
    <div className="min-h-full flex flex-col bg-ink-900 grain">
      <header className="sticky top-0 z-30 border-b hairline bg-ink-900/85 backdrop-blur-md">
        <div className="mx-auto flex h-15 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex items-center gap-6">
            <Link to="/" className="flex items-center gap-2.5 group focus-visible:rounded-lg">
              <BrandMark className="w-8 h-8 transition-transform duration-200 group-hover:scale-[1.04]" />
              <div className="leading-tight">
                <span className="block text-[0.9375rem] font-semibold tracking-tight text-ink-50">
                  {branding.appName || 'Guacamole'}
                </span>
                <span className="hidden sm:block text-[0.6875rem] text-ink-400">
                  {branding.tagline || 'Remote Desktop Gateway'}
                </span>
              </div>
            </Link>

            <nav aria-label="Primary" className="flex items-center gap-1">
              <NavLink to="/" end className={navLinkClass}>
                <MonitorIcon className="w-4 h-4" />
                <span>Connections</span>
              </NavLink>
              <NavLink to="/sessions" className={navLinkClass}>
                <ActivityIcon className="w-4 h-4" />
                <span className="hidden sm:inline">Active sessions</span>
                <span className="sm:hidden">Sessions</span>
              </NavLink>
              <NavLink to="/settings/preferences" className={navLinkClass}>
                <SettingsIcon className="w-4 h-4" />
                <span>Settings</span>
              </NavLink>
            </nav>
          </div>

          <div className="relative" ref={menuRef}>
            <button
              id="user-menu-button"
              type="button"
              onClick={() => setMenuOpen((o) => !o)}
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              className="flex items-center gap-2.5 rounded-xl bg-ink-850 px-2.5 py-1.5 text-sm text-ink-100 ring-1 ring-white/8 transition-colors hover:bg-ink-800"
            >
              <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-avocado-900 font-mono text-xs font-semibold text-avocado-300 ring-1 ring-avocado-600/40">
                {initials(session.username)}
              </span>
              <span className="hidden sm:inline font-medium max-w-36 truncate">{session.username}</span>
              <ChevronDownIcon className={clsx('w-3.5 h-3.5 text-ink-400 transition-transform', menuOpen && 'rotate-180')} />
            </button>

            {menuOpen && (
              <div
                role="menu"
                className="surface-float absolute right-0 mt-2 w-60 p-1.5 ring-1 ring-white/10 animate-[rise-in_160ms_ease-out_both]"
              >
                <div className="px-3 py-2 border-b hairline mb-1">
                  <div className="text-sm font-medium text-ink-50 truncate">{session.username}</div>
                  <div className="text-xs text-ink-400 font-mono truncate">{session.dataSource}</div>
                </div>
                <Link
                  to="/settings/preferences"
                  role="menuitem"
                  onClick={() => setMenuOpen(false)}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm text-ink-200 hover:bg-ink-700/70 hover:text-ink-50 transition-colors"
                >
                  <SettingsIcon className="w-4 h-4 text-ink-400" />
                  Settings
                </Link>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false)
                    setPasswordModalOpen(true)
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm text-ink-200 hover:bg-ink-700/70 hover:text-ink-50 transition-colors"
                >
                  <KeyIcon className="w-4 h-4 text-ink-400" />
                  Change password
                </button>
                <button
                  id="sign-out-button"
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false)
                    void logout()
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm text-danger-400 hover:bg-danger-900/60 transition-colors"
                >
                  <LogOutIcon className="w-4 h-4" />
                  Sign out
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-7 sm:px-6 sm:py-9">{children}</main>

      {branding.footerText && (
        <footer className="border-t hairline bg-ink-900/60 py-3 px-4 text-center text-xs text-ink-400">
          {branding.footerText}
        </footer>
      )}

      {passwordModalOpen && (
        <ChangePasswordModal
          dataSource={session.dataSource}
          username={session.username}
          onClose={() => setPasswordModalOpen(false)}
        />
      )}
    </div>
  )
}

function ChangePasswordModal({
  dataSource,
  username,
  onClose,
}: {
  dataSource: string
  username: string
  onClose: () => void
}) {
  const [oldPassword, setOldPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (newPassword !== confirm) {
      setError('New passwords do not match.')
      return
    }
    if (!newPassword) {
      setError('Enter a new password.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      await changePassword(dataSource, username, oldPassword, newPassword)
      setDone(true)
      window.setTimeout(onClose, 900)
    } catch (err) {
      setError(err instanceof GuacamoleApiError ? err.message : 'Unable to update password.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm animate-[fade-in_150ms_ease-out]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="surface-float w-full max-w-md p-6 ring-1 ring-white/10 animate-[rise-in_200ms_ease-out]">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-base font-semibold text-ink-50">Change password</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-700 hover:text-ink-100"
          >
            <XIcon className="w-4 h-4" />
          </button>
        </div>

        {done ? (
          <div className="flex items-center gap-2.5 rounded-xl bg-avocado-900/70 px-4 py-3 text-sm text-avocado-300 ring-1 ring-avocado-600/40">
            <CheckIcon className="w-4 h-4 shrink-0" />
            Password updated.
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <div>
              <label htmlFor="old-password" className="block text-xs font-medium text-ink-300 mb-1.5">
                Current password
              </label>
              <input
                id="old-password"
                type="password"
                autoComplete="current-password"
                required
                value={oldPassword}
                onChange={(e) => setOldPassword(e.target.value)}
                className="field"
              />
            </div>
            <div>
              <label htmlFor="new-password" className="block text-xs font-medium text-ink-300 mb-1.5">
                New password
              </label>
              <input
                id="new-password"
                type="password"
                autoComplete="new-password"
                required
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="field"
              />
            </div>
            <div>
              <label htmlFor="confirm-password" className="block text-xs font-medium text-ink-300 mb-1.5">
                Confirm new password
              </label>
              <input
                id="confirm-password"
                type="password"
                autoComplete="new-password"
                required
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                className="field"
              />
            </div>

            {error && (
              <div className="rounded-xl bg-danger-900/70 px-3.5 py-2.5 text-sm text-danger-400 ring-1 ring-danger-500/30">
                {error}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl px-4 py-2 text-sm font-medium text-ink-300 hover:bg-ink-700/70 hover:text-ink-100"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-xl bg-avocado-500 px-4 py-2 text-sm font-semibold text-ink-950 transition-colors hover:bg-avocado-400 disabled:opacity-50"
              >
                {saving ? 'Updating…' : 'Update password'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
