import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import {
  CustomApiError,
  createScimToken,
  deleteScimToken,
  fetchScimTokens,
  updateScimToken,
  type ScimToken,
} from '../api/customApi'
import {
  AlertTriangleIcon,
  CheckIcon,
  CopyIcon,
  KeyIcon,
  PlusIcon,
  RefreshIcon,
  TrashIcon,
  XIcon,
} from './Icons'

export function ScimProvisioningSection() {
  const qc = useQueryClient()
  const [createOpen, setCreateOpen] = useState(false)
  const [revealedSecret, setRevealedSecret] = useState<{ name: string; token: string } | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  const scimBaseUrl = `${window.location.origin}/custom-api/scim/v2`

  const tokensQuery = useQuery({
    queryKey: ['scim-tokens'],
    queryFn: fetchScimTokens,
  })

  const toggleMut = useMutation({
    mutationFn: (t: ScimToken) =>
      updateScimToken(t.id, {
        name: t.name,
        description: t.description,
        enabled: !t.enabled,
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['scim-tokens'] }),
  })

  const deleteMut = useMutation({
    mutationFn: (id: string) => deleteScimToken(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['scim-tokens'] }),
  })

  const copyText = (key: string, text: string) => {
    void navigator.clipboard?.writeText(text)
    setCopiedKey(key)
    window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1800)
  }

  const tokens = tokensQuery.data ?? []

  return (
    <div className="space-y-4">
      <div className="surface p-5 space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-sm font-semibold text-ink-50">
              SCIM 2.0 User &amp; Group Provisioning
            </h2>
            <p className="mt-0.5 text-xs text-ink-400">
              Standard RFC 7643 / RFC 7644 endpoint allowing any enterprise Identity Provider to pre-provision users, sync group memberships, and instantly disable accounts on offboarding.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void tokensQuery.refetch()}
              disabled={tokensQuery.isFetching}
              className="inline-flex items-center gap-1.5 rounded-lg bg-ink-850 px-3 py-2 text-xs font-medium text-ink-200 border hairline hover:bg-ink-800 disabled:opacity-40"
            >
              <RefreshIcon className={clsx('w-3.5 h-3.5', tokensQuery.isFetching && 'animate-spin')} />
              Refresh
            </button>
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-avocado-500 px-3.5 py-2 text-xs font-semibold hover:bg-avocado-400 transition-colors"
            >
              <PlusIcon className="w-3.5 h-3.5" />
              Generate Token
            </button>
          </div>
        </div>

        <div className="rounded-lg bg-ink-950/70 p-3.5 border hairline flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <div className="text-[0.6875rem] uppercase tracking-wider text-ink-400">
              SCIM 2.0 Tenant Base URL
            </div>
            <code className="mt-0.5 block font-mono text-xs text-avocado-300 break-all">
              {scimBaseUrl}
            </code>
          </div>
          <button
            type="button"
            onClick={() => copyText('base', scimBaseUrl)}
            className="inline-flex items-center gap-1.5 self-start sm:self-auto rounded-lg bg-ink-800 px-3 py-1.5 text-xs font-medium text-ink-100 border hairline hover:bg-ink-700 shrink-0"
          >
            {copiedKey === 'base' ? <CheckIcon className="w-3.5 h-3.5 text-avocado-400" /> : <CopyIcon className="w-3.5 h-3.5" />}
            {copiedKey === 'base' ? 'Copied' : 'Copy URL'}
          </button>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-3 text-[0.7rem] text-ink-400">
          <div className="rounded-lg bg-ink-850/70 border hairline px-3 py-2">
            <span className="font-mono text-ink-200">/Users</span>
            <p className="mt-0.5">GET, POST, PUT, PATCH (active/profile), DELETE</p>
          </div>
          <div className="rounded-lg bg-ink-850/70 border hairline px-3 py-2">
            <span className="font-mono text-ink-200">/Groups</span>
            <p className="mt-0.5">GET, POST, PUT, PATCH (members add/remove), DELETE</p>
          </div>
          <div className="rounded-lg bg-ink-850/70 border hairline px-3 py-2">
            <span className="font-mono text-ink-200">/ServiceProviderConfig</span>
            <p className="mt-0.5">RFC 7644 discovery with Bearer token auth</p>
          </div>
        </div>
      </div>

      {revealedSecret && (
        <div className="rounded-lg bg-amber-950/60 p-4 ring-1 ring-inset ring-amber-500/40 space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-2 text-xs text-amber-200">
              <AlertTriangleIcon className="w-4 h-4 mt-0.5 shrink-0 text-amber-300" />
              <div>
                <strong className="font-semibold">
                  Copy your new SCIM bearer token for &ldquo;{revealedSecret.name}&rdquo; now.
                </strong>{' '}
                For security, only its SHA-256 hash is stored and it cannot be shown again.
              </div>
            </div>
            <button
              type="button"
              onClick={() => setRevealedSecret(null)}
              aria-label="Dismiss secret"
              className="rounded p-1 text-amber-300 hover:bg-amber-900/50"
            >
              <XIcon className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <code className="flex-1 rounded bg-ink-950/90 px-3 py-2 font-mono text-xs text-ink-100 border hairline break-all">
              {revealedSecret.token}
            </code>
            <button
              type="button"
              onClick={() => copyText('secret', revealedSecret.token)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500/20 px-3 py-2 text-xs font-semibold text-amber-200 ring-1 ring-inset ring-amber-400/40 hover:bg-amber-500/30 shrink-0"
            >
              {copiedKey === 'secret' ? <CheckIcon className="w-3.5 h-3.5" /> : <CopyIcon className="w-3.5 h-3.5" />}
              {copiedKey === 'secret' ? 'Copied' : 'Copy Token'}
            </button>
          </div>
        </div>
      )}

      {tokensQuery.isLoading ? (
        <div className="surface p-6 space-y-3">
          {[0, 1].map((i) => (
            <div key={i} className="h-16 rounded-lg bg-ink-800 animate-[pulse-soft_1.5s_ease-in-out_infinite]" />
          ))}
        </div>
      ) : tokens.length === 0 ? (
        <div className="surface px-6 py-12 text-center space-y-2">
          <KeyIcon className="mx-auto w-7 h-7 text-ink-500" />
          <p className="text-sm font-medium text-ink-100">No SCIM bearer tokens created yet</p>
          <p className="text-xs text-ink-400">
            Generate a bearer token and paste it alongside the SCIM Base URL into your Identity Provider&apos;s provisioning settings.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {tokens.map((t) => (
            <div key={t.id} className="surface p-5 space-y-3">
              <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-ink-50">{t.name}</span>
                    <code className="rounded bg-ink-950/70 px-2 py-0.5 font-mono text-[0.6875rem] text-ink-300 border hairline">
                      {t.tokenPrefix}…
                    </code>
                    <span
                      className={clsx(
                        'inline-flex items-center rounded px-2 py-0.5 text-[0.6875rem] font-medium',
                        t.enabled
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-ink-700/70 text-ink-400',
                      )}
                    >
                      {t.enabled ? 'Active' : 'Disabled'}
                    </span>
                  </div>
                  {t.description && <p className="text-xs text-ink-400">{t.description}</p>}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={toggleMut.isPending}
                    onClick={() => toggleMut.mutate(t)}
                    className="rounded-lg bg-ink-800 px-3 py-1.5 text-xs font-medium text-ink-100 border hairline hover:bg-ink-700 disabled:opacity-50"
                  >
                    {t.enabled ? 'Disable' : 'Enable'}
                  </button>
                  <button
                    type="button"
                    disabled={deleteMut.isPending}
                    onClick={() => {
                      if (window.confirm(`Revoke SCIM token "${t.name}"? Provisioning calls using it will immediately fail.`)) {
                        deleteMut.mutate(t.id)
                      }
                    }}
                    className="inline-flex items-center justify-center rounded-lg bg-ink-800 p-1.5 text-danger-400 border hairline hover:bg-danger-900/60"
                    title="Revoke token"
                  >
                    <TrashIcon className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t hairline pt-2.5 text-[0.75rem] text-ink-400">
                <span>
                  Requests: <strong className="font-mono text-ink-200">{t.requestCount}</strong>
                </span>
                <span>
                  Last used: {t.lastUsedAt ? new Date(t.lastUsedAt).toLocaleString() : 'Never'}
                  {t.lastUsedIp ? ` (${t.lastUsedIp})` : ''}
                </span>
                <span>
                  Expires: {t.expiresAt ? new Date(t.expiresAt).toLocaleDateString() : 'Never'}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      {createOpen && (
        <CreateScimTokenModal
          onClose={() => setCreateOpen(false)}
          onCreated={(res) => {
            setCreateOpen(false)
            setRevealedSecret({ name: res.token.name, token: res.secretToken })
            void qc.invalidateQueries({ queryKey: ['scim-tokens'] })
          }}
        />
      )}
    </div>
  )
}

function CreateScimTokenModal({
  onClose,
  onCreated,
}: {
  onClose: () => void
  onCreated: (res: { token: ScimToken; secretToken: string }) => void
}) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [expiresInDays, setExpiresInDays] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setSaving(true)
    setError(null)
    try {
      const days = expiresInDays.trim() ? Number(expiresInDays) : undefined
      const res = await createScimToken({
        name: name.trim(),
        description: description.trim(),
        ...(days && days > 0 ? { expiresInDays: days } : {}),
      })
      onCreated(res)
    } catch (err) {
      setError(err instanceof CustomApiError ? err.message : 'Unable to create SCIM token.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="surface-float w-full max-w-md p-6 space-y-5">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-ink-50">Generate SCIM 2.0 Token</h2>
            <p className="mt-0.5 text-xs text-ink-400">
              Used by your Identity Provider as an HTTP Bearer token.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-700 hover:text-ink-100"
          >
            <XIcon className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-ink-300 mb-1">Token Name</label>
            <input
              type="text"
              required
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Corporate IdP Provisioning"
              className="field text-xs"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-ink-300 mb-1">Description</label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional notes"
              className="field text-xs"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-ink-300 mb-1">
              Expiration (days, blank = never)
            </label>
            <input
              type="number"
              min={1}
              max={3650}
              value={expiresInDays}
              onChange={(e) => setExpiresInDays(e.target.value)}
              placeholder="365"
              className="field font-mono text-xs"
            />
          </div>

          {error && (
            <div className="rounded-lg bg-danger-950/70 px-3 py-2 text-xs text-danger-200 ring-1 ring-inset ring-danger-500/35">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 border-t hairline pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg bg-ink-800 px-3.5 py-2 text-xs font-medium text-ink-200 border hairline hover:bg-ink-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-avocado-500 px-4 py-2 text-xs font-semibold hover:bg-avocado-400 disabled:opacity-50"
            >
              {saving ? 'Generating…' : 'Generate Token'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
