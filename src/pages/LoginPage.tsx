import { useEffect, useState, type FormEvent } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { GuacamoleApiError } from '../api/http'
import type { ExpectedField } from '../api/types'
import { useAuth } from '../auth/useAuth'
import { BrandMark } from '../components/Brand'
import { AlertTriangleIcon, ExternalLinkIcon } from '../components/Icons'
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
  const { login, signOutReason } = useAuth()
  const branding = useBranding()
  const navigate = useNavigate()
  const location = useLocation()

  const [fields, setFields] = useState<ExpectedField[]>(DEFAULT_FIELDS)
  const [accepted, setAccepted] = useState<Record<string, string>>({})
  const [values, setValues] = useState<Record<string, string>>({ username: '', password: '' })
  const [error, setError] = useState<string | null>(null)
  const [hint, setHint] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    document.title = `Sign in · ${branding.appName || 'Guacamole'}`
  }, [branding.appName])

  const destination = (location.state as { from?: string } | null)?.from || '/'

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
          // Multi-step authentication (e.g. TOTP / MFA): preserve accepted fields.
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
    setHint(null)
    setError(null)
  }

  const redirectFields = fields.filter((f) => f.type.toUpperCase() === 'REDIRECT' && f.redirectUrl)
  const formFields = fields.filter((f) => f.type.toUpperCase() !== 'REDIRECT')

  return (
    <div className="min-h-full flex items-center justify-center bg-ink-900 grain px-4 py-12">
      <div className="w-full max-w-sm animate-[rise-in_260ms_ease-out]">
        <div className="mb-8 flex flex-col items-center text-center">
          <div className="relative mb-4">
            <div
              className="absolute -inset-6 rounded-full opacity-30 blur-2xl pointer-events-none"
              style={{
                background:
                  'radial-gradient(circle, color-mix(in srgb, var(--color-avocado-500) 55%, transparent), transparent 70%)',
              }}
            />
            <BrandMark className="relative w-13 h-13" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink-50">
            {branding.appName || 'Guacamole'}
          </h1>
          <p className="mt-1 text-sm text-ink-400">
            {branding.tagline || 'Sign in to access your remote desktops'}
          </p>
        </div>

        <div className="surface p-6 sm:p-7 ring-1 ring-white/8">
          {branding.loginMessage && (
            <div className="mb-5 rounded-xl bg-ink-800/80 px-3.5 py-2.5 text-xs text-ink-200 ring-1 ring-white/8 leading-relaxed">
              {branding.loginMessage}
            </div>
          )}
          {signOutReason === 'expired' && !error && !hint && (
            <div className="mb-5 flex items-start gap-2.5 rounded-xl bg-warn-900/70 px-3.5 py-2.5 text-sm text-warn-400 ring-1 ring-warn-400/20">
              <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
              <span>Your session has expired. Sign in again to continue.</span>
            </div>
          )}

          {hint && (
            <div className="mb-5 rounded-xl bg-ink-800 px-3.5 py-2.5 text-sm text-ink-200 ring-1 ring-white/10">
              {hint}
            </div>
          )}

          {formFields.length > 0 && (
            <form onSubmit={handleSubmit} className="space-y-4">
              {formFields.map((field, index) => (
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
                    <input
                      id={`auth-${field.name}`}
                      name={field.name}
                      type={inputTypeFor(field)}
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
                      className="field"
                    />
                  )}
                </div>
              ))}

              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl bg-danger-900/70 px-3.5 py-2.5 text-sm text-danger-400 ring-1 ring-danger-500/30"
                >
                  <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <button
                id="login-submit"
                type="submit"
                disabled={submitting}
                className="w-full rounded-xl bg-avocado-500 px-4 py-2.5 text-sm font-semibold text-ink-950 transition-all hover:bg-avocado-400 active:scale-[0.99] disabled:opacity-50"
              >
                {submitting ? 'Signing in…' : Object.keys(accepted).length ? 'Verify & continue' : 'Sign in'}
              </button>

              {Object.keys(accepted).length > 0 && (
                <button
                  type="button"
                  onClick={resetToInitial}
                  className="w-full rounded-xl py-2 text-xs font-medium text-ink-400 hover:text-ink-200 transition-colors"
                >
                  Start over with a different account
                </button>
              )}
            </form>
          )}

          {redirectFields.length > 0 && (
            <div className={formFields.length ? 'mt-5 border-t hairline pt-5 space-y-2' : 'space-y-2'}>
              {redirectFields.map((field) => (
                <a
                  key={field.name}
                  href={field.redirectUrl}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-ink-800 px-4 py-2.5 text-sm font-medium text-ink-100 ring-1 ring-white/10 transition-colors hover:bg-ink-700"
                >
                  <span>Continue with {fieldLabel(field)}</span>
                  <ExternalLinkIcon className="w-4 h-4 text-ink-400" />
                </a>
              ))}
            </div>
          )}
        </div>

        {branding.footerText && (
          <p className="mt-5 text-center text-xs text-ink-400">{branding.footerText}</p>
        )}
      </div>
    </div>
  )
}
