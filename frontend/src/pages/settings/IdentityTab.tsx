import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import {
  CustomApiError,
  deleteIdentityProvider,
  fetchIdentityProviders,
  fetchIdentityStatus,
  postIdentityProvider,
  putIdentityProvider,
  syncIdentityProvider,
  testIdentityProvider,
  type IdentityProvider,
  type IdentityProviderConfig,
  type IdentityProviderType,
  type UpsertIdentityProviderInput,
} from '../../api/customApi'
import {
  AlertTriangleIcon,
  CheckIcon,
  DatabaseIcon,
  EditIcon,
  PlusIcon,
  RefreshIcon,
  ShieldIcon,
  TrashIcon,
  UsersIcon,
  XIcon,
} from '../../components/Icons'

const TYPE_META: Record<IdentityProviderType, { label: string; badge: string; hint: string }> = {
  authentik: {
    label: 'Authentik API',
    badge: 'bg-avocado-500/15 text-avocado-300 ring-avocado-500/30',
    hint: 'Connect via Authentik REST API v3 to pre-sync users, groups, and memberships into PostgreSQL.',
  },
  ldap: {
    label: 'LDAP / AD',
    badge: 'bg-sky-500/15 text-sky-300 ring-sky-500/30',
    hint: 'Connect directly to Active Directory or OpenLDAP to test bind and sync users & groups.',
  },
  oidc: {
    label: 'OpenID Connect',
    badge: 'bg-amber-500/15 text-amber-300 ring-amber-500/30',
    hint: 'Enable real SSO sign-in buttons on the login page via Authorization Code + PKCE (S256) and Just-in-Time user/group provisioning.',
  },
}

const SYNC_INTERVAL_OPTIONS = [
  { value: 0, label: 'Manual only' },
  { value: 15, label: 'Every 15 minutes' },
  { value: 60, label: 'Hourly (60 min)' },
  { value: 360, label: 'Every 6 hours' },
  { value: 1440, label: 'Daily (24 hours)' },
]

function oidcCallbackUrl(providerId?: string): string {
  return `${window.location.origin}/custom-api/auth/oidc/${providerId ?? '<provider-id>'}/callback`
}

function emptyConfig(type: IdentityProviderType): IdentityProviderConfig {
  if (type === 'authentik') {
    return { baseUrl: 'http://authentik-server:9000' }
  }
  if (type === 'oidc') {
    return {
      issuerUrl: 'http://localhost:9000/application/o/guacamole-bastion/',
      clientId: 'guacamole-bastion',
      usernameClaim: 'preferred_username',
      groupsClaim: 'groups',
    }
  }
  return {
    hostname: 'ldap.corp.local',
    port: 636,
    encryptionMethod: 'ssl',
    userBaseDn: 'ou=users,dc=corp,dc=local',
    groupBaseDn: 'ou=groups,dc=corp,dc=local',
    bindDn: 'cn=svc-guacamole,ou=service-accounts,dc=corp,dc=local',
    usernameAttribute: 'sAMAccountName',
    groupNameAttribute: 'cn',
    memberAttribute: 'member',
    userSearchFilter: '(objectClass=person)',
    groupSearchFilter: '(|(objectClass=group)(objectClass=groupOfNames)(objectClass=posixGroup))',
  }
}

export function IdentityTab({ isAdmin }: { isAdmin: boolean }) {
  const qc = useQueryClient()
  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<IdentityProvider | null>(null)
  const [feedback, setFeedback] = useState<Record<string, { ok: boolean; text: string }>>({})
  const [busyId, setBusyId] = useState<string | null>(null)

  const statusQuery = useQuery({
    queryKey: ['identity-status'],
    queryFn: fetchIdentityStatus,
    enabled: isAdmin,
    staleTime: 15_000,
  })

  const providersQuery = useQuery({
    queryKey: ['identity-providers'],
    queryFn: fetchIdentityProviders,
    enabled: isAdmin,
  })

  const deleteMut = useMutation({
    mutationFn: (id: string) => deleteIdentityProvider(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['identity-providers'] })
      void qc.invalidateQueries({ queryKey: ['identity-status'] })
    },
  })

  const handleTest = async (p: IdentityProvider) => {
    setBusyId(p.id)
    try {
      const res = await testIdentityProvider(p.id)
      setFeedback((prev) => ({ ...prev, [p.id]: { ok: res.ok, text: res.message } }))
    } catch (err) {
      setFeedback((prev) => ({
        ...prev,
        [p.id]: { ok: false, text: err instanceof CustomApiError ? err.message : 'Test failed.' },
      }))
    } finally {
      setBusyId(null)
    }
  }

  const handleSync = async (p: IdentityProvider) => {
    setBusyId(p.id)
    try {
      const res = await syncIdentityProvider(p.id)
      setFeedback((prev) => ({ ...prev, [p.id]: { ok: res.ok, text: res.message } }))
      void qc.invalidateQueries({ queryKey: ['identity-providers'] })
      void qc.invalidateQueries({ queryKey: ['users'] })
      void qc.invalidateQueries({ queryKey: ['userGroups'] })
    } catch (err) {
      setFeedback((prev) => ({
        ...prev,
        [p.id]: { ok: false, text: err instanceof CustomApiError ? err.message : 'Sync failed.' },
      }))
    } finally {
      setBusyId(null)
    }
  }

  const handleDelete = (p: IdentityProvider) => {
    if (!window.confirm(`Delete identity provider "${p.name}"? Existing synced users will remain.`)) {
      return
    }
    deleteMut.mutate(p.id)
  }

  const providers = providersQuery.data ?? []
  const status = statusQuery.data

  return (
    <div className="space-y-6">
      {/* RBAC mapping & runtime info */}
      <div className="surface p-5 space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-avocado-500/15 text-avocado-300 ring-1 ring-inset ring-avocado-500/30">
              <ShieldIcon className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-ink-50">Directory &amp; SSO Integration</h2>
              <p className="mt-0.5 text-xs text-ink-400">
                Configure Authentik API, LDAP / Active Directory, and OpenID Connect right here — no container env vars or restarts required. Enabled LDAP &amp; OIDC providers authenticate users live on the login page.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              setEditing(null)
              setModalOpen(true)
            }}
            className="inline-flex items-center gap-1.5 self-start sm:self-auto rounded-lg bg-avocado-500 px-3.5 py-2 text-xs font-semibold text-white hover:bg-avocado-400 transition-colors"
          >
            <PlusIcon className="w-3.5 h-3.5" />
            Add Provider
          </button>
        </div>

        <div className="grid gap-3 sm:grid-cols-3 border-t hairline pt-4 text-xs">
          <div className="rounded-lg bg-ink-850/80 border hairline px-3.5 py-2.5">
            <div className="text-[0.6875rem] uppercase tracking-wider text-ink-400">Configured Providers</div>
            <div className="mt-1 font-mono text-sm font-semibold text-ink-50">
              {status ? `${status.enabledProvidersCount} active / ${status.providersCount} total` : '—'}
            </div>
          </div>
          <Link
            to="/settings/security"
            className="rounded-lg bg-ink-850/80 border hairline hover:border-avocado-500/40 px-3.5 py-2.5 transition-colors block"
          >
            <div className="flex items-center justify-between text-[0.6875rem] uppercase tracking-wider text-ink-400">
              <span>Auditor Role Groups</span>
              <span className="text-avocado-400 normal-case tracking-normal">Edit →</span>
            </div>
            <div className="mt-1 font-mono text-[0.75rem] text-ink-200 truncate">
              {status?.auditorGroups.length ? status.auditorGroups.join(', ') : 'bastion-auditors'}
            </div>
          </Link>
          <Link
            to="/settings/security"
            className="rounded-lg bg-ink-850/80 border hairline hover:border-avocado-500/40 px-3.5 py-2.5 transition-colors block"
          >
            <div className="flex items-center justify-between text-[0.6875rem] uppercase tracking-wider text-ink-400">
              <span>SOC Operator Groups</span>
              <span className="text-avocado-400 normal-case tracking-normal">Edit →</span>
            </div>
            <div className="mt-1 font-mono text-[0.75rem] text-ink-200 truncate">
              {status?.socOperatorGroups.length ? status.socOperatorGroups.join(', ') : 'bastion-soc'}
            </div>
          </Link>
        </div>

        <p className="text-[0.75rem] text-ink-400">
          SSO &amp; LDAP login is handled live by <code className="font-mono">custom-api</code> using internal header exchange and Just-in-Time provisioning. Accounts receive random unguessable local password hashes so they cannot be signed into with blank local passwords.
        </p>
      </div>

      {/* Providers list */}
      {providersQuery.isLoading ? (
        <div className="surface p-6 space-y-3">
          {[0, 1].map((i) => (
            <div key={i} className="h-20 rounded-lg bg-ink-800 animate-[pulse-soft_1.5s_ease-in-out_infinite]" />
          ))}
        </div>
      ) : providersQuery.isError ? (
        <div className="surface p-6 text-xs text-danger-300 flex items-center gap-2">
          <AlertTriangleIcon className="w-4 h-4 shrink-0" />
          Failed to load identity providers.
        </div>
      ) : providers.length === 0 ? (
        <div className="surface px-6 py-14 text-center">
          <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-lg bg-ink-800 text-ink-400 border hairline">
            <DatabaseIcon className="w-5 h-5" />
          </div>
          <p className="text-sm font-semibold text-ink-100">No identity providers configured</p>
          <p className="mt-1 text-xs text-ink-400">
            Add an Authentik API, LDAP / Active Directory, or OpenID Connect connection to test and sync users &amp; groups.
          </p>
          <button
            type="button"
            onClick={() => {
              setEditing(null)
              setModalOpen(true)
            }}
            className="mt-5 inline-flex items-center gap-1.5 rounded-lg bg-avocado-500 px-4 py-2 text-xs font-semibold text-white hover:bg-avocado-400 transition-colors"
          >
            <PlusIcon className="w-3.5 h-3.5" />
            Add First Provider
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {providers.map((p) => {
            const meta = TYPE_META[p.providerType]
            const fb = feedback[p.id]
            const isBusy = busyId === p.id
            return (
              <div key={p.id} className="surface p-5 space-y-3">
                <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-ink-50">{p.name}</span>
                      <span
                        className={clsx(
                          'inline-flex items-center rounded px-2 py-0.5 text-[0.6875rem] font-medium ring-1 ring-inset',
                          meta.badge,
                        )}
                      >
                        {meta.label}
                      </span>
                      <span
                        className={clsx(
                          'inline-flex items-center rounded px-2 py-0.5 text-[0.6875rem] font-medium',
                          p.enabled
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-ink-700/70 text-ink-400',
                        )}
                      >
                        {p.enabled ? 'Enabled' : 'Disabled'}
                      </span>
                      {p.hasSecret && (
                        <span className="inline-flex items-center rounded bg-ink-800 px-2 py-0.5 text-[0.6875rem] text-ink-300 border hairline">
                          Secret stored (AES-256-GCM)
                        </span>
                      )}
                    </div>
                    {p.description && <p className="text-xs text-ink-400">{p.description}</p>}
                    <p className="font-mono text-[0.75rem] text-ink-300 break-all">
                      {p.providerType === 'authentik' && p.config.baseUrl}
                      {p.providerType === 'oidc' && p.config.issuerUrl}
                      {p.providerType === 'ldap' &&
                        `${p.config.encryptionMethod === 'ssl' ? 'ldaps' : 'ldap'}://${p.config.hostname}:${p.config.port ?? 636} · ${p.config.userBaseDn}`}
                    </p>
                    {p.providerType === 'oidc' && (
                      <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[0.6875rem] text-ink-400">
                        <span>Callback URL:</span>
                        <code className="rounded bg-ink-950/70 px-1.5 py-0.5 font-mono text-ink-200 border hairline break-all">
                          {oidcCallbackUrl(p.id)}
                        </code>
                        <button
                          type="button"
                          onClick={() => void navigator.clipboard?.writeText(oidcCallbackUrl(p.id))}
                          className="rounded bg-ink-800 px-2 py-0.5 text-ink-200 border hairline hover:bg-ink-700"
                        >
                          Copy
                        </button>
                      </div>
                    )}
                    {p.providerType !== 'oidc' && p.syncIntervalMinutes > 0 && (
                      <p className="text-[0.6875rem] text-avocado-300">
                        Auto-sync: every {p.syncIntervalMinutes} min
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleTest(p)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-ink-800 px-3 py-1.5 text-xs font-medium text-ink-100 border hairline hover:bg-ink-700 disabled:opacity-50 transition-colors"
                    >
                      <CheckIcon className="w-3.5 h-3.5" />
                      Test
                    </button>
                    {p.providerType !== 'oidc' && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleSync(p)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-avocado-500/20 px-3 py-1.5 text-xs font-medium text-avocado-200 ring-1 ring-inset ring-avocado-500/35 hover:bg-avocado-500/30 disabled:opacity-50 transition-colors"
                      >
                        <RefreshIcon className={clsx('w-3.5 h-3.5', isBusy && 'animate-spin')} />
                        Sync Users &amp; Groups
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setEditing(p)
                        setModalOpen(true)
                      }}
                      className="inline-flex items-center justify-center rounded-lg bg-ink-800 p-1.5 text-ink-300 border hairline hover:bg-ink-700 hover:text-ink-50 transition-colors"
                      title="Edit provider"
                    >
                      <EditIcon className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(p)}
                      className="inline-flex items-center justify-center rounded-lg bg-ink-800 p-1.5 text-danger-400 border hairline hover:bg-danger-900/60 transition-colors"
                      title="Delete provider"
                    >
                      <TrashIcon className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Sync stats */}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t hairline pt-2.5 text-[0.75rem] text-ink-400">
                  <span className="inline-flex items-center gap-1">
                    <UsersIcon className="w-3.5 h-3.5" />
                    Last sync: {p.lastSyncAt ? new Date(p.lastSyncAt).toLocaleString() : 'Never'}
                  </span>
                  {p.lastSyncStatus && (
                    <span
                      className={clsx(
                        'font-medium',
                        p.lastSyncStatus === 'ok' ? 'text-emerald-300' : 'text-danger-300',
                      )}
                    >
                      {p.lastSyncStatus.toUpperCase()}
                    </span>
                  )}
                  {p.lastSyncSummary && <span className="text-ink-300">{p.lastSyncSummary}</span>}
                </div>

                {fb && (
                  <div
                    className={clsx(
                      'rounded-lg px-3 py-2 text-xs flex items-start gap-2',
                      fb.ok
                        ? 'bg-emerald-950/60 text-emerald-200 ring-1 ring-inset ring-emerald-500/30'
                        : 'bg-danger-950/60 text-danger-200 ring-1 ring-inset ring-danger-500/30',
                    )}
                  >
                    {fb.ok ? (
                      <CheckIcon className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                    ) : (
                      <AlertTriangleIcon className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                    )}
                    <span>{fb.text}</span>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {modalOpen && (
        <ProviderModal
          initial={editing}
          onClose={() => {
            setModalOpen(false)
            setEditing(null)
          }}
          onSaved={() => {
            setModalOpen(false)
            setEditing(null)
            void qc.invalidateQueries({ queryKey: ['identity-providers'] })
            void qc.invalidateQueries({ queryKey: ['identity-status'] })
          }}
        />
      )}
    </div>
  )
}

function ProviderModal({
  initial,
  onClose,
  onSaved,
}: {
  initial: IdentityProvider | null
  onClose: () => void
  onSaved: () => void
}) {
  const [providerType, setProviderType] = useState<IdentityProviderType>(
    initial?.providerType ?? 'authentik',
  )
  const [name, setName] = useState(initial?.name ?? '')
  const [description, setDescription] = useState(initial?.description ?? '')
  const [enabled, setEnabled] = useState(initial?.enabled ?? true)
  const [config, setConfig] = useState<IdentityProviderConfig>(
    initial?.config ?? emptyConfig('authentik'),
  )
  const [secret, setSecret] = useState('')
  const [clearSecret, setClearSecret] = useState(false)
  const [syncIntervalMinutes, setSyncIntervalMinutes] = useState<number>(
    initial?.syncIntervalMinutes ?? 0,
  )
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const handleTypeChange = (next: IdentityProviderType) => {
    setProviderType(next)
    if (!initial) {
      setConfig(emptyConfig(next))
    }
  }

  const updateCfg = <K extends keyof IdentityProviderConfig>(
    key: K,
    value: IdentityProviderConfig[K],
  ) => {
    setConfig((prev) => ({ ...prev, [key]: value }))
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setSaving(true)
    setError(null)
    const payload: UpsertIdentityProviderInput = {
      name: name.trim(),
      providerType,
      enabled,
      description: description.trim(),
      config,
      syncIntervalMinutes: providerType === 'oidc' ? 0 : syncIntervalMinutes,
      ...(secret.trim() ? { secret: secret.trim() } : {}),
      ...(clearSecret ? { clearSecret: true } : {}),
    }
    try {
      if (initial) {
        await putIdentityProvider(initial.id, payload)
      } else {
        await postIdentityProvider(payload)
      }
      onSaved()
    } catch (err) {
      setError(err instanceof CustomApiError ? err.message : 'Unable to save provider.')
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
      <div className="surface-float w-full max-w-xl max-h-[90vh] overflow-y-auto p-6 space-y-5">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-ink-50">
              {initial ? 'Edit Identity Provider' : 'Add Identity Provider'}
            </h2>
            <p className="mt-0.5 text-xs text-ink-400">{TYPE_META[providerType].hint}</p>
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
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-ink-300 mb-1">Provider Type</label>
              <select
                value={providerType}
                onChange={(e) => handleTypeChange(e.target.value as IdentityProviderType)}
                disabled={Boolean(initial)}
                className="field text-xs"
              >
                <option value="authentik">Authentik API (Directory Sync)</option>
                <option value="ldap">LDAP / Active Directory (Login &amp; Sync)</option>
                <option value="oidc">OpenID Connect (SSO Login Button)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-ink-300 mb-1">Display Name</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Corp Authentik / Corp AD"
                className="field text-xs"
              />
            </div>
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

          {providerType === 'authentik' && (
            <>
              <div>
                <label className="block text-xs font-medium text-ink-300 mb-1">
                  Authentik Base URL
                </label>
                <input
                  type="url"
                  required
                  value={config.baseUrl ?? ''}
                  onChange={(e) => updateCfg('baseUrl', e.target.value)}
                  placeholder="http://authentik-server:9000"
                  className="field font-mono text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-ink-300 mb-1">
                  Authentik API Token {initial?.hasSecret ? '(leave blank to keep stored)' : ''}
                </label>
                <input
                  type="password"
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                  placeholder="Paste API token from Authentik → Tokens"
                  className="field font-mono text-xs"
                />
              </div>
            </>
          )}

          {providerType === 'oidc' && (
            <>
              <div>
                <label className="block text-xs font-medium text-ink-300 mb-1">Issuer URL</label>
                <input
                  type="url"
                  required
                  value={config.issuerUrl ?? ''}
                  onChange={(e) => updateCfg('issuerUrl', e.target.value)}
                  placeholder="https://auth.corp.local/application/o/guacamole-bastion/"
                  className="field font-mono text-xs"
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-ink-300 mb-1">Client ID</label>
                  <input
                    type="text"
                    required
                    value={config.clientId ?? ''}
                    onChange={(e) => updateCfg('clientId', e.target.value)}
                    placeholder="guacamole-bastion"
                    className="field font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-ink-300 mb-1">
                    Client Secret {initial?.hasSecret ? '(leave blank to keep)' : '(opt. for public PKCE)'}
                  </label>
                  <input
                    type="password"
                    value={secret}
                    onChange={(e) => setSecret(e.target.value)}
                    placeholder="Encrypted at rest with AES-256-GCM"
                    className="field font-mono text-xs"
                  />
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-ink-300 mb-1">Username Claim</label>
                  <input
                    type="text"
                    value={config.usernameClaim ?? 'preferred_username'}
                    onChange={(e) => updateCfg('usernameClaim', e.target.value)}
                    placeholder="preferred_username"
                    className="field font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-ink-300 mb-1">Groups Claim</label>
                  <input
                    type="text"
                    value={config.groupsClaim ?? 'groups'}
                    onChange={(e) => updateCfg('groupsClaim', e.target.value)}
                    placeholder="groups"
                    className="field font-mono text-xs"
                  />
                </div>
              </div>
              <div className="rounded-lg bg-ink-950/70 p-3 border hairline space-y-1.5 text-[0.7rem] text-ink-300">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-ink-200">Redirect / Callback URL</span>
                  {initial && (
                    <button
                      type="button"
                      onClick={() => void navigator.clipboard?.writeText(oidcCallbackUrl(initial.id))}
                      className="rounded bg-ink-800 px-2 py-0.5 text-ink-200 border hairline hover:bg-ink-700"
                    >
                      Copy URL
                    </button>
                  )}
                </div>
                <code className="block font-mono text-[0.6875rem] text-avocado-300 break-all">
                  {oidcCallbackUrl(initial?.id)}
                </code>
                {!initial && (
                  <p className="text-ink-500">
                    Save this provider first to get the exact generated Callback URL to register in your IdP.
                  </p>
                )}
              </div>
            </>
          )}

          {providerType === 'ldap' && (
            <>
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-ink-300 mb-1">LDAP Hostname</label>
                  <input
                    type="text"
                    required
                    value={config.hostname ?? ''}
                    onChange={(e) => updateCfg('hostname', e.target.value)}
                    placeholder="ldap.corp.local"
                    className="field font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-ink-300 mb-1">Port</label>
                  <input
                    type="number"
                    value={config.port ?? 636}
                    onChange={(e) => updateCfg('port', Number(e.target.value) || 636)}
                    className="field font-mono text-xs"
                  />
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-ink-300 mb-1">Encryption</label>
                  <select
                    value={config.encryptionMethod ?? 'ssl'}
                    onChange={(e) => updateCfg('encryptionMethod', e.target.value)}
                    className="field text-xs"
                  >
                    <option value="ssl">LDAPS (SSL/TLS)</option>
                    <option value="starttls">StartTLS</option>
                    <option value="none">Plain LDAP (lab only)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-ink-300 mb-1">Username Attribute</label>
                  <input
                    type="text"
                    value={config.usernameAttribute ?? 'sAMAccountName'}
                    onChange={(e) => updateCfg('usernameAttribute', e.target.value)}
                    placeholder="sAMAccountName or uid"
                    className="field font-mono text-xs"
                  />
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-ink-300 mb-1">User Base DN</label>
                  <input
                    type="text"
                    required
                    value={config.userBaseDn ?? ''}
                    onChange={(e) => updateCfg('userBaseDn', e.target.value)}
                    placeholder="ou=users,dc=corp,dc=local"
                    className="field font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-ink-300 mb-1">Group Base DN</label>
                  <input
                    type="text"
                    value={config.groupBaseDn ?? ''}
                    onChange={(e) => updateCfg('groupBaseDn', e.target.value)}
                    placeholder="ou=groups,dc=corp,dc=local"
                    className="field font-mono text-xs"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-ink-300 mb-1">Bind DN (Service Account)</label>
                <input
                  type="text"
                  value={config.bindDn ?? ''}
                  onChange={(e) => updateCfg('bindDn', e.target.value)}
                  placeholder="cn=svc-guacamole,ou=service-accounts,dc=corp,dc=local"
                  className="field font-mono text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-ink-300 mb-1">
                  Bind Password {initial?.hasSecret ? '(leave blank to keep stored)' : ''}
                </label>
                <input
                  type="password"
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                  placeholder="Encrypted at rest with AES-256-GCM"
                  className="field font-mono text-xs"
                />
              </div>
            </>
          )}

          {providerType !== 'oidc' && (
            <div>
              <label className="block text-xs font-medium text-ink-300 mb-1">
                Scheduled Auto-Sync
              </label>
              <select
                value={syncIntervalMinutes}
                onChange={(e) => setSyncIntervalMinutes(Number(e.target.value) || 0)}
                className="field text-xs"
              >
                {SYNC_INTERVAL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          {initial?.hasSecret && (
            <label className="flex items-center gap-2 text-xs text-ink-300">
              <input
                type="checkbox"
                checked={clearSecret}
                onChange={(e) => setClearSecret(e.target.checked)}
              />
              Clear stored secret on save
            </label>
          )}

          <label className="flex items-center gap-2 text-xs text-ink-200">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
            />
            Provider enabled
          </label>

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
              className="rounded-lg bg-avocado-500 px-4 py-2 text-xs font-semibold text-white hover:bg-avocado-400 disabled:opacity-50"
            >
              {saving ? 'Saving…' : initial ? 'Save Changes' : 'Add Provider'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
