import { useEffect, useState, type FormEvent } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { fetchAuthProviders, oidcLoginUrl, samlLoginUrl } from '../api/customApi'
import { GuacamoleApiError } from '../api/http'
import type { ExpectedField } from '../api/types'
import { useAuth } from '../auth/useAuth'
import { BrandMark } from '../components/Brand'
import {
  AlertTriangleIcon,
  ExternalLinkIcon,
  EyeIcon,
  EyeOffIcon,
  HistoryIcon,
  LockIcon,
  ShieldIcon,
} from '../components/Icons'
import { ProtocolBadge } from '../components/ProtocolBadge'
import { useBranding } from '../lib/branding'

const DEFAULT_FIELDS: ExpectedField[] = [
  { name: 'username', type: 'USERNAME' },
  { name: 'password', type: 'PASSWORD' },
]

function fieldLabel(field: ExpectedField): string {
  if (field.name === 'username') return 'Username'
  if (field.name === 'password') return 'Password'
  if (field.name === 'guac-totp') return 'Authentication code'
  return field.name
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
}

function inputTypeFor(field: ExpectedField): string {
  const t = field.type.toUpperCase()
  if (t === 'PASSWORD') return 'password'
  if (t === 'EMAIL') return 'email'
  if (t === 'NUMERIC') return 'number'
  return 'text'
}

export function LoginPage() {
  const { login, completeSsoLogin, signOutReason } = useAuth()
  const branding = useBranding()
  const navigate = useNavigate()
  const location = useLocation()

  const [fields, setFields] = useState<ExpectedField[]>(DEFAULT_FIELDS)
  const [accepted, setAccepted] = useState<Record<string, string>>({})
  const [values, setValues] = useState<Record<string, string>>({ username: '', password: '' })
  const [revealed, setRevealed] = useState<Record<string, boolean>>({})
  const [error, setError] = useState<string | null>(null)
  const [hint, setHint] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const providersQuery = useQuery({
    queryKey: ['public-auth-providers'],
    queryFn: fetchAuthProviders,
    staleTime: 30_000,
    retry: false,
  })
  const authProviders = providersQuery.data

  useEffect(() => {
    document.title = `Sign in · ${branding.appName || 'Guacamole'}`
  }, [branding.appName])

  const destination = (location.state as { from?: string } | null)?.from || '/'

  // Handle OIDC SSO callback handoff (?sso_ticket=... or ?sso_error=...) and scrub URL.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const ticket = params.get('sso_ticket')
    const ssoError = params.get('sso_error')
    const fromParam = params.get('from')
    if (!ticket && !ssoError) return

    const url = new URL(window.location.href)
    url.searchParams.delete('sso_ticket')
    url.searchParams.delete('sso_error')
    url.searchParams.delete('from')
    const cleaned = url.pathname + (url.searchParams.toString() ? `?${url.searchParams.toString()}` : '') + url.hash
    window.history.replaceState(null, '', cleaned || '/login')

    if (ssoError) {
      setError(ssoError)
      return
    }
    if (ticket) {
      setSubmitting(true)
      setError(null)
      setHint('Completing Single Sign-On…')
      completeSsoLogin(ticket)
        .then(() => {
          const target = fromParam && fromParam.startsWith('/') && !fromParam.startsWith('//') ? fromParam : '/'
          navigate(target, { replace: true })
        })
        .catch((err) => {
          setHint(null)
          setError(err instanceof Error ? err.message : 'Unable to complete SSO sign-in.')
        })
        .finally(() => setSubmitting(false))
    }
  }, [completeSsoLogin, navigate])

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    setSubmitting(true)
    setError(null)
    const payload = { ...accepted, ...values }

    try {
      await login(payload)
      navigate(destination, { replace: true })
    } catch (err) {
      if (err instanceof GuacamoleApiError) {
        if (err.type === 'INSUFFICIENT_CREDENTIALS' && err.expected.length > 0) {
          setAccepted(payload)
          setFields(err.expected)
          setValues(Object.fromEntries(err.expected.map((f) => [f.name, ''])))
          setHint(err.message || 'Additional verification is required.')
          setError(null)
        } else {
          if (err.expected.length > 0) {
            setFields(err.expected)
            setAccepted({})
            setValues((prev) =>
              Object.fromEntries(
                err.expected.map((f) => [
                  f.name,
                  f.type.toUpperCase() === 'PASSWORD' ? '' : (prev[f.name] ?? ''),
                ]),
              ),
            )
          }
          setHint(null)
          setError(err.message || 'Invalid username or password.')
        }
      } else {
        setError('Unable to sign in. Please try again.')
      }
    } finally {
      setSubmitting(false)
    }
  }

  const resetToInitial = () => {
    setAccepted({})
    setFields(DEFAULT_FIELDS)
    setValues({ username: '', password: '' })
    setRevealed({})
    setHint(null)
    setError(null)
  }

  const redirectFields = fields.filter((f) => f.type.toUpperCase() === 'REDIRECT' && f.redirectUrl)
  const formFields = fields.filter((f) => f.type.toUpperCase() !== 'REDIRECT')
  const isMfaStep = Object.keys(accepted).length > 0

  return (
    <div className="min-h-full grid grid-cols-1 lg:grid-cols-12 bg-ink-900">
      {/* Left Enterprise Brand & Security Panel */}
      <aside className="hidden lg:flex lg:col-span-5 xl:col-span-5 flex-col justify-between bg-ink-950 border-r hairline enterprise-grid-bg p-10 xl:p-12">
        <div className="flex items-center gap-3">
          <BrandMark className="w-9 h-9" />
          <div className="leading-tight">
            <div className="text-base font-semibold tracking-tight text-ink-50">
              {branding.appName || 'Guacamole'}
            </div>
            <div className="text-xs text-ink-400">
              {branding.tagline || 'Enterprise Remote Access Gateway'}
            </div>
          </div>
        </div>

        <div className="space-y-8 max-w-md">
          <div className="space-y-3">
            <div className="inline-flex items-center gap-2 rounded-md bg-ink-900 px-2.5 py-1 text-[0.6875rem] font-medium text-ink-300 border hairline">
              <span className="h-1.5 w-1.5 rounded-full bg-avocado-400" />
              Privileged Remote Access Portal
            </div>
            <h2 className="text-2xl xl:text-[1.75rem] font-semibold tracking-tight text-ink-50 leading-snug">
              Secure, clientless access to enterprise infrastructure.
            </h2>
            <p className="text-sm text-ink-400 leading-relaxed">
              Connect to servers, workstations, and clusters directly from your browser with centralized identity, audit trails, and session controls.
            </p>
          </div>

          <div className="space-y-4 border-t hairline pt-6">
            <div className="flex items-start gap-3">
              <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-ink-900 text-avocado-400 border hairline">
                <ShieldIcon className="w-3.5 h-3.5" />
              </span>
              <div>
                <div className="text-xs font-semibold text-ink-100">Zero-Client Protocol Gateway</div>
                <p className="mt-0.5 text-xs text-ink-400 leading-relaxed">
                  Unified browser access over WebSocket &amp; HTTP tunnels without local VPN agents.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3">
              <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-ink-900 text-avocado-400 border hairline">
                <HistoryIcon className="w-3.5 h-3.5" />
              </span>
              <div>
                <div className="text-xs font-semibold text-ink-100">Session Auditing &amp; Playback</div>
                <p className="mt-0.5 text-xs text-ink-400 leading-relaxed">
                  Comprehensive connection logs, live session monitoring, and full session recordings.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3">
              <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-ink-900 text-avocado-400 border hairline">
                <LockIcon className="w-3.5 h-3.5" />
              </span>
              <div>
                <div className="text-xs font-semibold text-ink-100">Granular Access Governance</div>
                <p className="mt-0.5 text-xs text-ink-400 leading-relaxed">
                  Role-based permissions, group policies, multi-factor verification, and SSO integration.
                </p>
              </div>
            </div>
          </div>
        </div>

        <div className="space-y-3 border-t hairline pt-6">
          <div className="eyebrow">Supported protocols</div>
          <div className="flex flex-wrap items-center gap-1.5">
            <ProtocolBadge protocol="ssh" />
            <ProtocolBadge protocol="rdp" />
          </div>
        </div>
      </aside>

      {/* Right Authentication Panel */}
      <main className="lg:col-span-7 xl:col-span-7 flex flex-col justify-between px-4 py-8 sm:px-8 lg:px-12">
        <div className="lg:hidden flex items-center justify-center gap-2.5 pt-2">
          <BrandMark className="w-8 h-8" />
          <div className="leading-tight">
            <div className="text-sm font-semibold tracking-tight text-ink-50">
              {branding.appName || 'Guacamole'}
            </div>
            <div className="text-[0.6875rem] text-ink-400">
              {branding.tagline || 'Enterprise Remote Access Gateway'}
            </div>
          </div>
        </div>

        <div className="my-auto mx-auto w-full max-w-[400px] py-8 animate-[rise-in_200ms_ease-out]">
          <div className="mb-6">
            <h1 className="text-xl font-semibold tracking-tight text-ink-50">
              {isMfaStep ? 'Additional verification' : 'Sign in to workspace'}
            </h1>
            <p className="mt-1 text-xs text-ink-400">
              {isMfaStep
                ? 'Complete the second authentication factor to access your remote targets.'
                : `Enter your credentials to access ${branding.appName || 'Guacamole'}.`}
            </p>
          </div>

          <div className="surface p-6">
            {branding.loginMessage && (
              <div className="mb-5 flex items-start gap-2.5 rounded-lg bg-ink-900/80 px-3.5 py-2.5 text-xs text-ink-300 border hairline leading-relaxed">
                <ShieldIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-avocado-400" />
                <span>{branding.loginMessage}</span>
              </div>
            )}

            {signOutReason === 'expired' && !error && !hint && (
              <div className="mb-5 flex items-start gap-2.5 rounded-lg bg-warn-900/70 px-3.5 py-2.5 text-xs text-warn-400 ring-1 ring-warn-400/25">
                <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                <span>Your session has expired. Sign in again to continue.</span>
              </div>
            )}

            {signOutReason === 'invalid_share_key' && !error && !hint && (
              <div className="mb-5 flex items-start gap-2.5 rounded-lg bg-warn-900/70 px-3.5 py-2.5 text-xs text-warn-400 ring-1 ring-warn-400/25">
                <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  This shared session link is invalid or has expired. Sign in below or request a new link.
                </span>
              </div>
            )}

            {hint && (
              <div className="mb-5 rounded-lg bg-ink-800 px-3.5 py-2.5 text-xs text-ink-200 border hairline">
                {hint}
              </div>
            )}

            {formFields.length > 0 && (
              <form onSubmit={handleSubmit} className="space-y-4">
                {authProviders?.hasLdap && !isMfaStep && (
                  <div className="inline-flex items-center gap-1.5 rounded-md bg-sky-500/10 px-2 py-1 text-[0.6875rem] font-medium text-sky-300 ring-1 ring-inset ring-sky-500/25">
                    <ShieldIcon className="w-3 h-3" />
                    <span>LDAP / Active Directory sign-in enabled</span>
                  </div>
                )}
                {authProviders?.enforceSsoForNonAdmins && !isMfaStep && (
                  <div className="rounded-md bg-ink-900/70 px-2.5 py-1.5 text-[0.6875rem] text-ink-400 border hairline">
                    Local password login is restricted to system administrators. Standard users must sign in via SSO.
                  </div>
                )}
                {formFields.map((field, index) => {
                  const isPassword = field.type.toUpperCase() === 'PASSWORD'
                  const isShown = Boolean(revealed[field.name])
                  return (
                    <div key={field.name}>
                      <label
                        htmlFor={`auth-${field.name}`}
                        className="block text-xs font-medium text-ink-300 mb-1.5"
                      >
                        {fieldLabel(field)}
                      </label>
                      {field.options && field.options.length > 0 ? (
                        <select
                          id={`auth-${field.name}`}
                          name={field.name}
                          value={values[field.name] ?? ''}
                          onChange={(e) => setValues((v) => ({ ...v, [field.name]: e.target.value }))}
                          required
                          className="field"
                        >
                          <option value="">Select…</option>
                          {field.options.map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <div className="relative">
                          <input
                            id={`auth-${field.name}`}
                            name={field.name}
                            type={isPassword && isShown ? 'text' : inputTypeFor(field)}
                            autoFocus={index === 0}
                            autoComplete={
                              field.name === 'username'
                                ? 'username'
                                : field.name === 'password'
                                  ? 'current-password'
                                  : field.name === 'guac-totp'
                                    ? 'one-time-code'
                                    : 'off'
                            }
                            value={values[field.name] ?? ''}
                            onChange={(e) => setValues((v) => ({ ...v, [field.name]: e.target.value }))}
                            required
                            className={isPassword ? 'field pr-10' : 'field'}
                          />
                          {isPassword && (
                            <button
                              type="button"
                              tabIndex={-1}
                              onClick={() =>
                                setRevealed((prev) => ({ ...prev, [field.name]: !prev[field.name] }))
                              }
                              aria-label={isShown ? 'Hide password' : 'Show password'}
                              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-ink-400 hover:text-ink-100"
                            >
                              {isShown ? (
                                <EyeOffIcon className="w-4 h-4" />
                              ) : (
                                <EyeIcon className="w-4 h-4" />
                              )}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}

                {error && (
                  <div
                    role="alert"
                    className="flex items-start gap-2.5 rounded-lg bg-danger-900/70 px-3.5 py-2.5 text-xs text-danger-400 ring-1 ring-danger-500/30"
                  >
                    <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{error}</span>
                  </div>
                )}

                <button
                  id="login-submit"
                  type="submit"
                  disabled={submitting}
                  className="w-full rounded-lg bg-avocado-500 px-4 py-2.5 text-sm font-semibold transition-colors hover:bg-avocado-400 disabled:opacity-50"
                >
                  {submitting
                    ? 'Authenticating…'
                    : isMfaStep
                      ? 'Verify & continue'
                      : 'Sign in'}
                </button>

                {isMfaStep && (
                  <button
                    type="button"
                    onClick={resetToInitial}
                    className="w-full rounded-lg py-2 text-xs font-medium text-ink-400 hover:text-ink-200 transition-colors"
                  >
                    Start over with a different account
                  </button>
                )}
              </form>
            )}

            {(redirectFields.length > 0 ||
              (authProviders?.oidcProviders.length ?? 0) > 0 ||
              (authProviders?.samlProviders.length ?? 0) > 0) && (
              <div className={formFields.length ? 'mt-5 pt-5 border-t hairline space-y-2.5' : 'space-y-2.5'}>
                {formFields.length > 0 && (
                  <div className="text-center text-[0.6875rem] uppercase tracking-wider text-ink-500">
                    Single Sign-On
                  </div>
                )}
                {(authProviders?.oidcProviders ?? []).map((provider) => (
                  <a
                    key={`oidc-${provider.id}`}
                    href={oidcLoginUrl(provider.id, destination)}
                    className="flex w-full items-center justify-center gap-2 rounded-lg bg-ink-800 px-4 py-2.5 text-xs font-medium text-ink-100 border hairline transition-colors hover:bg-ink-700"
                  >
                    <ShieldIcon className="w-3.5 h-3.5 text-avocado-400" />
                    <span>Sign in with {provider.name}</span>
                    <span className="rounded bg-ink-900 px-1.5 py-0.5 font-mono text-[0.6rem] text-ink-400 border hairline">
                      OIDC
                    </span>
                    <ExternalLinkIcon className="w-3.5 h-3.5 text-ink-400" />
                  </a>
                ))}
                {(authProviders?.samlProviders ?? []).map((provider) => (
                  <a
                    key={`saml-${provider.id}`}
                    href={samlLoginUrl(provider.id, destination)}
                    className="flex w-full items-center justify-center gap-2 rounded-lg bg-ink-800 px-4 py-2.5 text-xs font-medium text-ink-100 border hairline transition-colors hover:bg-ink-700"
                  >
                    <ShieldIcon className="w-3.5 h-3.5 text-amber-400" />
                    <span>Sign in with {provider.name}</span>
                    <span className="rounded bg-ink-900 px-1.5 py-0.5 font-mono text-[0.6rem] text-ink-400 border hairline">
                      SAML
                    </span>
                    <ExternalLinkIcon className="w-3.5 h-3.5 text-ink-400" />
                  </a>
                ))}
                {redirectFields.map((field) => (
                  <a
                    key={field.name}
                    href={field.redirectUrl}
                    className="flex w-full items-center justify-center gap-2 rounded-lg bg-ink-800 px-4 py-2.5 text-xs font-medium text-ink-100 border hairline transition-colors hover:bg-ink-700"
                  >
                    <span>Continue with {fieldLabel(field)}</span>
                    <ExternalLinkIcon className="w-3.5 h-3.5 text-ink-400" />
                  </a>
                ))}
              </div>
            )}
          </div>
        </div>

        <footer className="text-center text-xs text-ink-500">
          {branding.footerText || `${branding.appName || 'Guacamole'} · Encrypted Remote Gateway`}
        </footer>
      </main>
    </div>
  )
}
