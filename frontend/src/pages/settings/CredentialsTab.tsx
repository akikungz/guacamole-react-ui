import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import {
  CustomApiError,
  deleteSharedCredential,
  fetchCustomApiCapabilities,
  fetchSharedCredentials,
  type SharedCredential,
  type SharedCredentialAuthType,
} from '../../api/customApi'
import type { Permissions } from '../../api/types'
import { CredentialEditorModal } from '../../components/CredentialEditorModal'
import {
  AlertTriangleIcon,
  CheckIcon,
  EditIcon,
  KeyIcon,
  LockIcon,
  PlusIcon,
  SearchIcon,
  ServerIcon,
  ShieldIcon,
  TrashIcon,
} from '../../components/Icons'
import { ProtocolBadge } from '../../components/ProtocolBadge'
import { formatDateTime } from '../../lib/format'

export function CredentialsTab({
  dataSource,
  permissions,
  currentUsername = '',
  canManageVault,
}: {
  dataSource: string
  permissions?: Permissions
  currentUsername?: string
  canManageVault?: boolean
}) {
  const queryClient = useQueryClient()
  const [search, setSearch] = useState('')
  const [typeFilter, setTypeFilter] = useState<SharedCredentialAuthType | null>(null)
  const [editing, setEditing] = useState<{ open: boolean; credential: SharedCredential | null }>({
    open: false,
    credential: null,
  })
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)

  const sys = new Set(permissions?.systemPermissions ?? [])
  const isSystemAdmin = sys.has('ADMINISTER')
  const canCreateConn = isSystemAdmin || sys.has('CREATE_CONNECTION')
  const canEdit = canManageVault ?? canCreateConn

  const credsQuery = useQuery({
    queryKey: ['shared-credentials'],
    queryFn: fetchSharedCredentials,
  })

  const capsQuery = useQuery({
    queryKey: ['custom-api-capabilities'],
    queryFn: fetchCustomApiCapabilities,
    enabled: isSystemAdmin,
    staleTime: 30_000,
    retry: false,
  })

  const credentials = useMemo(() => credsQuery.data ?? [], [credsQuery.data])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return credentials.filter((c) => {
      if (typeFilter && c.authType !== typeFilter) return false
      if (!q) return true
      return (
        c.name.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q) ||
        c.username.toLowerCase().includes(q) ||
        c.domain.toLowerCase().includes(q)
      )
    })
  }, [credentials, search, typeFilter])

  const passwordCount = useMemo(
    () => credentials.filter((c) => c.authType === 'password').length,
    [credentials],
  )
  const keyCount = useMemo(
    () => credentials.filter((c) => c.authType === 'ssh-key').length,
    [credentials],
  )

  const handleDelete = async (cred: SharedCredential) => {
    setDeletingId(cred.id)
    setNotice(null)
    try {
      await deleteSharedCredential(cred.id)
      await queryClient.invalidateQueries({ queryKey: ['shared-credentials'] })
      await queryClient.invalidateQueries({ queryKey: ['credential-bindings'] })
      setConfirmDeleteId(null)
      setNotice({
        type: 'ok',
        text: `Deleted shared account "${cred.name}".`,
      })
    } catch (err) {
      setNotice({
        type: 'err',
        text:
          err instanceof CustomApiError
            ? err.message
            : err instanceof Error
              ? err.message
              : 'Unable to delete shared account.',
      })
    } finally {
      setDeletingId(null)
    }
  }

  const ds = encodeURIComponent(dataSource)

  return (
    <div className="space-y-4">
      {isSystemAdmin && capsQuery.data?.vaultKeyExplicit === false && (
        <div className="flex items-start gap-2.5 rounded-lg bg-amber-950/60 px-4 py-3 text-xs text-amber-200 ring-1 ring-inset ring-amber-500/35">
          <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
          <div>
            <strong className="font-semibold">CREDENTIAL_VAULT_KEY is not explicitly configured.</strong>{' '}
            Secrets in this vault are currently encrypted with a key derived from <code className="font-mono">DATABASE_URL</code>. Set a dedicated <code className="font-mono">CREDENTIAL_VAULT_KEY</code> before rotating <code className="font-mono">POSTGRES_PASSWORD</code> so stored passwords and keys remain decryptable.
          </div>
        </div>
      )}

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <search className="flex flex-1 items-center gap-3 max-w-xl">
          <div className="relative flex-1">
            <SearchIcon className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-400" />
            <input
              type="search"
              aria-label="Filter shared accounts"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter shared accounts by name, username, domain…"
              className="field pl-9 py-2 text-sm"
            />
          </div>
          <span className="hidden sm:inline-flex items-center gap-1.5 shrink-0 rounded-full bg-avocado-900/70 px-2.5 py-1 text-[0.6875rem] font-medium text-avocado-300 ring-1 ring-avocado-600/40">
            <ShieldIcon className="w-3 h-3 text-avocado-400" />
            AES-256-GCM Vault
          </span>
        </search>

        {canEdit && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              id="new-shared-account-btn"
              type="button"
              onClick={() => setEditing({ open: true, credential: null })}
              className="inline-flex items-center gap-1.5 rounded-xl bg-avocado-500 px-3.5 py-2 text-xs font-semibold hover:bg-avocado-400 transition-colors"
            >
              <PlusIcon className="w-3.5 h-3.5" />
              New shared account
            </button>
          </div>
        )}
      </div>

      {/* Type filter chips */}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => setTypeFilter(null)}
          className={clsx(
            'rounded-lg px-2.5 py-1 text-xs font-medium transition-colors',
            typeFilter === null
              ? 'bg-avocado-500/20 text-avocado-300 ring-1 ring-avocado-500/40'
              : 'bg-ink-850 text-ink-300 ring-1 ring-white/7 hover:bg-ink-800',
          )}
        >
          All ({credentials.length})
        </button>
        <button
          type="button"
          onClick={() => setTypeFilter((cur) => (cur === 'password' ? null : 'password'))}
          className={clsx(
            'rounded-lg px-2.5 py-1 text-xs font-medium transition-colors',
            typeFilter === 'password'
              ? 'bg-avocado-500/20 text-avocado-300 ring-1 ring-avocado-500/40'
              : 'bg-ink-850 text-ink-300 ring-1 ring-white/7 hover:bg-ink-800',
          )}
        >
          Password · SSH &amp; RDP ({passwordCount})
        </button>
        <button
          type="button"
          onClick={() => setTypeFilter((cur) => (cur === 'ssh-key' ? null : 'ssh-key'))}
          className={clsx(
            'rounded-lg px-2.5 py-1 text-xs font-medium transition-colors',
            typeFilter === 'ssh-key'
              ? 'bg-avocado-500/20 text-avocado-300 ring-1 ring-avocado-500/40'
              : 'bg-ink-850 text-ink-300 ring-1 ring-white/7 hover:bg-ink-800',
          )}
        >
          SSH Private Key ({keyCount})
        </button>
      </div>

      {notice && (
        <div
          role="status"
          className={clsx(
            'flex items-center justify-between gap-2 rounded-xl px-4 py-2.5 text-xs ring-1',
            notice.type === 'ok'
              ? 'bg-avocado-900/70 text-avocado-300 ring-avocado-600/40'
              : 'bg-danger-900/70 text-danger-400 ring-danger-500/30',
          )}
        >
          <span className="inline-flex items-center gap-2">
            {notice.type === 'ok' ? (
              <CheckIcon className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangleIcon className="w-4 h-4 shrink-0" />
            )}
            {notice.text}
          </span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-ink-400 hover:text-ink-100"
          >
            Dismiss
          </button>
        </div>
      )}

      {credsQuery.isError && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-xl bg-danger-900/70 px-4 py-3 text-xs text-danger-400 ring-1 ring-danger-500/30"
        >
          <AlertTriangleIcon className="w-4 h-4 shrink-0" />
          <span>
            {credsQuery.error instanceof Error
              ? credsQuery.error.message
              : 'Unable to load shared accounts.'}
          </span>
        </div>
      )}

      {credsQuery.isLoading ? (
        <div className="surface p-6 space-y-3">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="h-16 rounded-lg bg-ink-800 animate-[pulse-soft_1.5s_ease-in-out_infinite]"
            />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="surface px-6 py-12 text-center ring-1 ring-white/7">
          <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-ink-800 text-avocado-300 border hairline">
            <KeyIcon className="w-5 h-5" />
          </div>
          <p className="text-sm font-medium text-ink-100">
            {credentials.length === 0
              ? 'No shared accounts configured yet'
              : 'No shared accounts match your filter'}
          </p>
          <p className="mt-1 text-xs text-ink-400 max-w-md mx-auto">
            {credentials.length === 0
              ? 'Save central SSH keys or Linux/Windows passwords once and select them whenever creating connections.'
              : 'Try clearing the search query or authentication type filter.'}
          </p>
          {credentials.length === 0 && canEdit && (
            <button
              type="button"
              onClick={() => setEditing({ open: true, credential: null })}
              className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-avocado-500 px-4 py-2 text-xs font-semibold hover:bg-avocado-400"
            >
              <PlusIcon className="w-3.5 h-3.5" />
              Create first shared account
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {filtered.map((cred) => {
            const confirming = confirmDeleteId === cred.id
            const identity = cred.domain ? `${cred.domain}\\${cred.username}` : cred.username
            return (
              <div
                key={cred.id}
                className="surface flex flex-col justify-between p-5 ring-1 ring-white/7 hover:ring-white/14 transition-all"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-ink-800 text-avocado-300 ring-1 ring-white/8">
                        <KeyIcon className="w-4 h-4" />
                      </span>
                      <div className="min-w-0">
                        <h3 className="truncate text-sm font-semibold text-ink-50">{cred.name}</h3>
                        <p className="mt-0.5 text-xs text-ink-400 line-clamp-2">
                          {cred.description || 'Reusable central login account.'}
                        </p>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <ProtocolBadge protocol="ssh" />
                      {cred.authType === 'password' && <ProtocolBadge protocol="rdp" />}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <span className="inline-flex items-center gap-1.5 rounded-md bg-ink-950/80 px-2.5 py-1 font-mono text-[0.6875rem] text-ink-100 ring-1 ring-white/8">
                      {identity}
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-md bg-ink-950/70 px-2 py-1 text-[0.6875rem] text-ink-300 ring-1 ring-white/6">
                      <LockIcon className="w-3 h-3 text-avocado-400" />
                      {cred.authType === 'ssh-key'
                        ? cred.hasPassphrase
                          ? 'SSH Key + Passphrase'
                          : 'SSH Private Key'
                        : 'Password'}
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-md bg-ink-950/70 px-2 py-1 text-[0.6875rem] text-ink-300 ring-1 ring-white/6">
                      <ServerIcon className="w-3 h-3 text-ink-400" />
                      {cred.linkedConnections}{' '}
                      {cred.linkedConnections === 1 ? 'connection' : 'connections'}
                    </span>
                    {cred.visibility === 'restricted' && (
                      <span
                        title={`Restricted ACL · Users: ${cred.allowedUsers.join(', ') || 'none'} · Groups: ${cred.allowedGroups.join(', ') || 'none'}`}
                        className="inline-flex items-center gap-1 rounded-md bg-warn-900/70 px-2 py-1 text-[0.6875rem] font-medium text-warn-400 ring-1 ring-inset ring-warn-400/25"
                      >
                        <ShieldIcon className="w-3 h-3" />
                        Restricted ACL
                      </span>
                    )}
                  </div>

                  <div className="text-[0.6875rem] text-ink-500">
                    Updated {formatDateTime(cred.updatedAt)}
                    {cred.updatedBy ? ` by ${cred.updatedBy}` : ''}
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t hairline pt-3.5">
                  <div>
                    {canCreateConn && (
                      <Link
                        to={`/manage/${ds}/connections/new?credential=${encodeURIComponent(cred.id)}`}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-avocado-500/14 px-3 py-1.5 text-xs font-medium text-avocado-300 ring-1 ring-inset ring-avocado-500/30 hover:bg-avocado-500/22 transition-colors"
                      >
                        <PlusIcon className="w-3.5 h-3.5" />
                        New connection
                      </Link>
                    )}
                  </div>

                  {canEdit &&
                    (isSystemAdmin ||
                      cred.visibility !== 'restricted' ||
                      (Boolean(currentUsername) &&
                        cred.createdBy?.toLowerCase() === currentUsername.toLowerCase())) && (
                    <div className="flex items-center gap-1">
                      {!confirming ? (
                        <>
                          <button
                            type="button"
                            title="Edit shared account"
                            onClick={() => setEditing({ open: true, credential: cred })}
                            className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-800 hover:text-avocado-300"
                          >
                            <EditIcon className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            title="Delete shared account"
                            onClick={() => setConfirmDeleteId(cred.id)}
                            className="rounded-lg p-1.5 text-ink-400 hover:bg-danger-900/70 hover:text-danger-400"
                          >
                            <TrashIcon className="w-3.5 h-3.5" />
                          </button>
                        </>
                      ) : (
                        <div className="inline-flex items-center gap-1.5 rounded-lg bg-danger-900/90 px-2.5 py-1 ring-1 ring-danger-500/40">
                          <span className="text-[0.6875rem] text-danger-400">
                            {cred.linkedConnections > 0
                              ? `Unlink ${cred.linkedConnections} & delete?`
                              : 'Delete account?'}
                          </span>
                          <button
                            type="button"
                            disabled={deletingId === cred.id}
                            onClick={() => void handleDelete(cred)}
                            className="rounded bg-danger-500 px-2 py-0.5 text-[0.6875rem] font-semibold text-white"
                          >
                            {deletingId === cred.id ? 'Deleting…' : 'Confirm'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded px-1.5 py-0.5 text-[0.6875rem] text-ink-300 hover:text-ink-100"
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {editing.open && (
        <CredentialEditorModal
          credential={editing.credential}
          onClose={() => setEditing({ open: false, credential: null })}
          onSaved={(saved) =>
            setNotice({
              type: 'ok',
              text: editing.credential
                ? `Updated shared account "${saved.name}".`
                : `Created shared account "${saved.name}".`,
            })
          }
        />
      )}
    </div>
  )
}
