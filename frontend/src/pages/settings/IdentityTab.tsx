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
import { ScimProvisioningSection } from '../../components/ScimProvisioningSection'

const TYPE_META: Record<IdentityProviderType, { label: string; badge: string; hint: string }> = {
  oidc: {
    label: 'OpenID Connect',
    badge: 'bg-avocado-500/15 text-avocado-300 ring-avocado-500/30',
    hint: 'Modern open-standard SSO login using Authorization Code + PKCE (S256), JWKS verification, and Just-in-Time provisioning.',
  },
  saml: {
    label: 'SAML 2.0',
    badge: 'bg-amber-500/15 text-amber-300 ring-amber-500/30',
    hint: 'Enterprise SSO Service Provider with cryptographic XML-DSig verification, SP Metadata XML export, and Just-in-Time provisioning.',
  },
  ldap: {
    label: 'LDAP / AD',
    badge: 'bg-sky-500/15 text-sky-300 ring-sky-500/30',
    hint: 'Connect directly to Active Directory, OpenLDAP, or FreeIPA for live sign-in and scheduled user/group directory pull sync.',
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

function samlMetadataUrl(providerId?: string): string {
  return `${window.location.origin}/custom-api/auth/saml/${providerId ?? '<provider-id>'}/metadata`
}

function samlAcsUrl(providerId?: string): string {
  return `${window.location.origin}/custom-api/auth/saml/${providerId ?? '<provider-id>'}/acs`
}

function emptyConfig(type: IdentityProviderType): IdentityProviderConfig {
  if (type === 'oidc') {
    return {
      issuerUrl: 'https://idp.example.com/oauth2',
      clientId: 'guacamole-bastion',
      usernameClaim: 'preferred_username',
      groupsClaim: 'groups',
      reconcileGroups: true,
      caCertPem: '',
    }
  }
  if (type === 'saml') {
    return {
      idpMetadataUrl: '',
      idpEntityId: '',
      idpSsoUrl: '',
      idpCertificatePem: '',
      usernameAttribute: '',
      groupsAttribute: 'groups',
      reconcileGroups: true,
      caCertPem: '',
    }
  }
  return {
    hostname: 'ldap.example.com',
    port: 636,
    encryptionMethod: 'ssl',
    userBaseDn: 'ou=users,dc=example,dc=com',
    groupBaseDn: 'ou=groups,dc=example,dc=com',
    bindDn: 'cn=svc-bastion,ou=service-accounts,dc=example,dc=com',
    usernameAttribute: 'sAMAccountName',
    groupNameAttribute: 'cn',
    memberAttribute: 'member',
    userSearchFilter: '(objectClass=person)',
    groupSearchFilter: '(|(objectClass=group)(objectClass=groupOfNames)(objectClass=posixGroup))',
    reconcileGroups: true,
    caCertPem: '',
  }
}

export function IdentityTab({ isAdmin }: { isAdmin: boolean }) {
  const qc = useQueryClient()
  const [subTab, setSubTab] = useState<'providers' | 'scim'>('providers')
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
    if (!window.confirm(`Delete identity provider "${p.name}"? Existing provisioned users will remain.`)) {
      return
    }
    deleteMut.mutate(p.id)
  }

  const providers = providersQuery.data ?? []
  const status = statusQuery.data

  return (
    <div className="space-y-4">
      {/* Sub-tab bar */}
      <div
        role="tablist"
        aria-label="Identity and provisioning sections"
        className="inline-flex rounded-lg bg-ink-950/70 p-1 border hairline text-xs"
      >
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'providers'}
          onClick={() => setSubTab('providers')}
          className={clsx(
            'rounded-md px-3 py-1.5 font-medium transition-colors',
            subTab === 'providers'
              ? 'bg-ink-800 text-ink-50 ring-1 ring-white/10'
              : 'text-ink-400 hover:text-ink-200',
          )}
        >
          SSO &amp; Directory Providers
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'scim'}
          onClick={() => setSubTab('scim')}
          className={clsx(
            'rounded-md px-3 py-1.5 font-medium transition-colors',
            subTab === 'scim'
              ? 'bg-ink-800 text-ink-50 ring-1 ring-white/10'
              : 'text-ink-400 hover:text-ink-200',
          )}
        >
          SCIM 2.0 Provisioning
        </button>
      </div>

      {subTab === 'scim' ? (
        <ScimProvisioningSection />
      ) : (
        <div className="space-y-6">
          {/* RBAC mapping & runtime info */}
          <div className="surface p-5 space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-avocado-500/15 text-avocado-300 ring-1 ring-inset ring-avocado-500/30">
                  <ShieldIcon className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-ink-50">
                    Open-Standard Identity &amp; SSO Integration
                  </h2>
                  <p className="mt-0.5 text-xs text-ink-400">
                    Configure vendor-neutral OpenID Connect (OIDC), SAML 2.0, or LDAP / Active Directory providers right from the UI — no container env vars or restarts required. Use the SCIM 2.0 Provisioning tab for universal push sync and offboarding.
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  setEditing(null)
                  setModalOpen(true)
                }}
                className="inline-flex items-center gap-1.5 self-start sm:self-auto rounded-lg bg-avocado-500 px-3.5 py-2 text-xs font-semibold hover:bg-avocado-400 transition-colors"
              >
                <PlusIcon className="w-3.5 h-3.5" />
                Add Provider
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-3 border-t hairline pt-4 text-xs">
              <div className="rounded-lg bg-ink-850/80 border hairline px-3.5 py-2.5">
                <div className="text-[0.6875rem] uppercase tracking-wider text-ink-400">
                  Configured Providers
                </div>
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
              SSO &amp; LDAP login is enforced live by <code className="font-mono">custom-api</code> via Just-in-Time provisioning and internal header exchange. Provisioned accounts receive random unguessable local password hashes.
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
                Add an OpenID Connect (OIDC), SAML 2.0, or LDAP / Active Directory provider to enable enterprise sign-in.
              </p>
              <button
                type="button"
                onClick={() => {
                  setEditing(null)
                  setModalOpen(true)
                }}
                className="mt-5 inline-flex items-center gap-1.5 rounded-lg bg-avocado-500 px-4 py-2 text-xs font-semibold hover:bg-avocado-400 transition-colors"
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
                          {p.providerType === 'oidc' && p.config.issuerUrl}
                          {p.providerType === 'saml' &&
                            (p.config.idpMetadataUrl || p.config.idpSsoUrl || p.config.idpEntityId)}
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
                        {p.providerType === 'saml' && (
                          <div className="space-y-1 pt-0.5 text-[0.6875rem] text-ink-400">
                            <div className="flex flex-wrap items-center gap-2">
                              <span>SP Metadata XML:</span>
                              <code className="rounded bg-ink-950/70 px-1.5 py-0.5 font-mono text-ink-200 border hairline break-all">
                                {samlMetadataUrl(p.id)}
                              </code>
                              <button
                                type="button"
                                onClick={() => void navigator.clipboard?.writeText(samlMetadataUrl(p.id))}
                                className="rounded bg-ink-800 px-2 py-0.5 text-ink-200 border hairline hover:bg-ink-700"
                              >
                                Copy
                              </button>
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span>ACS URL:</span>
                              <code className="rounded bg-ink-950/70 px-1.5 py-0.5 font-mono text-ink-200 border hairline break-all">
                                {samlAcsUrl(p.id)}
                              </code>
                              <button
                                type="button"
                                onClick={() => void navigator.clipboard?.writeText(samlAcsUrl(p.id))}
                                className="rounded bg-ink-800 px-2 py-0.5 text-ink-200 border hairline hover:bg-ink-700"
                              >
                                Copy
                              </button>
                            </div>
                          </div>
                        )}
                        {p.providerType === 'ldap' && p.syncIntervalMinutes > 0 && (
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
                        {p.providerType === 'ldap' && (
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

                    {p.providerType === 'ldap' && (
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
                    )}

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
    initial?.providerType ?? 'oidc',
  )
  const [name, setName] = useState(initial?.name ?? '')
  const [description, setDescription] = useState(initial?.description ?? '')
  const [enabled, setEnabled] = useState(initial?.enabled ?? true)
  const [config, setConfig] = useState<IdentityProviderConfig>(
    initial?.config ?? emptyConfig('oidc'),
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
      syncIntervalMinutes: providerType === 'ldap' ? syncIntervalMinutes : 0,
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
                <option value="oidc">OpenID Connect (OIDC)</option>
                <option value="saml">SAML 2.0 (Service Provider)</option>
                <option value="ldap">LDAP / Active Directory (Login &amp; Sync)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-ink-300 mb-1">Display Name</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Corporate SSO"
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

          {providerType === 'oidc' && (
            <>
              <div>
                <label className="block text-xs font-medium text-ink-300 mb-1">Issuer URL</label>
                <input
                  type="url"
                  required
                  value={config.issuerUrl ?? ''}
                  onChange={(e) => updateCfg('issuerUrl', e.target.value)}
                  placeholder="https://idp.example.com/oauth2"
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
              </div>
            </>
          )}

          {providerType === 'saml' && (
            <>
              <div>
                <label className="block text-xs font-medium text-ink-300 mb-1">
                  IdP Metadata XML URL (optional — auto-discovers Entity ID, SSO URL &amp; Certs)
                </label>
                <input
                  type="url"
                  value={config.idpMetadataUrl ?? ''}
                  onChange={(e) => updateCfg('idpMetadataUrl', e.target.value)}
                  placeholder="https://idp.example.com/saml/metadata"
                  className="field font-mono text-xs"
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-ink-300 mb-1">
                    IdP Entity ID (manual)
                  </label>
                  <input
                    type="text"
                    value={config.idpEntityId ?? ''}
                    onChange={(e) => updateCfg('idpEntityId', e.target.value)}
                    placeholder="https://idp.example.com"
                    className="field font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-ink-300 mb-1">
                    IdP SSO URL (manual)
                  </label>
                  <input
                    type="url"
                    value={config.idpSsoUrl ?? ''}
                    onChange={(e) => updateCfg('idpSsoUrl', e.target.value)}
                    placeholder="https://idp.example.com/saml/sso"
                    className="field font-mono text-xs"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-ink-300 mb-1">
                  IdP X.509 Signing Certificate PEM (required if Metadata URL is empty)
                </label>
                <textarea
                  rows={4}
                  value={config.idpCertificatePem ?? ''}
                  onChange={(e) => updateCfg('idpCertificatePem', e.target.value)}
                  placeholder="-----BEGIN CERTIFICATE-----&#10;...&#10;-----END CERTIFICATE-----"
                  className="field font-mono text-[0.6875rem]"
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-ink-300 mb-1">
                    Username Attribute (opt.)
                  </label>
                  <input
                    type="text"
                    value={config.usernameAttribute ?? ''}
                    onChange={(e) => updateCfg('usernameAttribute', e.target.value)}
                    placeholder="Fallback: NameID"
                    className="field font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-ink-300 mb-1">
                    Groups Attribute (opt.)
                  </label>
                  <input
                    type="text"
                    value={config.groupsAttribute ?? 'groups'}
                    onChange={(e) => updateCfg('groupsAttribute', e.target.value)}
                    placeholder="groups"
                    className="field font-mono text-xs"
                  />
                </div>
              </div>
              <div className="rounded-lg bg-ink-950/70 p-3 border hairline space-y-2 text-[0.7rem] text-ink-300">
                <div>
                  <span className="font-medium text-ink-200">SP Metadata XML URL</span>
                  <code className="mt-0.5 block font-mono text-[0.6875rem] text-avocado-300 break-all">
                    {samlMetadataUrl(initial?.id)}
                  </code>
                </div>
                <div>
                  <span className="font-medium text-ink-200">ACS URL (HTTP-POST Binding)</span>
                  <code className="mt-0.5 block font-mono text-[0.6875rem] text-avocado-300 break-all">
                    {samlAcsUrl(initial?.id)}
                  </code>
                </div>
                {!initial && (
                  <p className="text-ink-500">
                    Save this provider first to get the exact SP Metadata &amp; ACS URLs to paste into your IdP.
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
                    placeholder="ldap.example.com"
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
                    placeholder="ou=users,dc=example,dc=com"
                    className="field font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-ink-300 mb-1">Group Base DN</label>
                  <input
                    type="text"
                    value={config.groupBaseDn ?? ''}
                    onChange={(e) => updateCfg('groupBaseDn', e.target.value)}
                    placeholder="ou=groups,dc=example,dc=com"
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
                  placeholder="cn=svc-bastion,ou=service-accounts,dc=example,dc=com"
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
            </>
          )}

          <div className="space-y-3 border-t hairline pt-3">
            <div>
              <label className="block text-xs font-medium text-ink-300 mb-1">
                Custom CA Certificate (PEM, optional)
              </label>
              <textarea
                rows={3}
                value={config.caCertPem ?? ''}
                onChange={(e) => updateCfg('caCertPem', e.target.value)}
                placeholder={'-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----'}
                className="field font-mono text-[0.6875rem]"
              />
              <p className="mt-1 text-[0.65rem] text-ink-500">
                Trust an internal corporate Root CA for LDAPS / StartTLS, OIDC discovery/JWKS, or SAML metadata fetches.
              </p>
            </div>
            <label className="flex items-start gap-2 text-xs text-ink-200 cursor-pointer">
              <input
                type="checkbox"
                checked={config.reconcileGroups ?? true}
                onChange={(e) => updateCfg('reconcileGroups', e.target.checked)}
                className="mt-0.5 rounded border-ink-600 bg-ink-900 text-avocado-500"
              />
              <div>
                <div className="font-medium">Reconcile group memberships on login / sync</div>
                <div className="text-[0.6875rem] text-ink-400">
                  Revokes IdP/AD-managed groups when a user is removed upstream, without touching manually assigned local groups.
                </div>
              </div>
            </label>
          </div>

          {initial?.hasSecret && providerType !== 'saml' && (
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
              className="rounded-lg bg-avocado-500 px-4 py-2 text-xs font-semibold hover:bg-avocado-400 disabled:opacity-50"
            >
              {saving ? 'Saving…' : initial ? 'Save Changes' : 'Add Provider'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
