import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type PointerEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import {
  CustomApiError,
  postSharedCredential,
  putSharedCredential,
  type SharedCredential,
  type SharedCredentialAuthType,
  type SharedCredentialVisibility,
} from '../api/customApi'
import { getUserGroups, getUsers } from '../api/endpoints'
import { useSession } from '../auth/useAuth'
import { AlertTriangleIcon, EyeIcon, EyeOffIcon, KeyIcon, ShieldIcon, XIcon } from './Icons'
import { MultiSelectCombobox } from './MultiSelectCombobox'

interface CredentialEditorModalProps {
  /** Existing shared account to edit, or null to create a new shared account. */
  credential: SharedCredential | null
  /** Optional default authentication type when creating from an RDP/SSH context. */
  defaultAuthType?: SharedCredentialAuthType
  /** If set (e.g. 'rdp'), locks incompatible auth types like SSH Private Key. */
  restrictProtocol?: string
  onClose: () => void
  onSaved?: (saved: SharedCredential) => void
}

export function CredentialEditorModal({
  credential,
  defaultAuthType = 'password',
  restrictProtocol,
  onClose,
  onSaved,
}: CredentialEditorModalProps) {
  const queryClient = useQueryClient()
  const session = useSession()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const pressedOutsideRef = useRef(false)
  const titleId = useId()
  const isEdit = Boolean(credential)
  const isRdpOnly = restrictProtocol?.trim().toLowerCase() === 'rdp'

  const [name, setName] = useState(credential?.name ?? '')
  const [description, setDescription] = useState(credential?.description ?? '')
  const [authType, setAuthType] = useState<SharedCredentialAuthType>(() => {
    if (credential) return credential.authType
    return isRdpOnly ? 'password' : defaultAuthType
  })
  const [username, setUsername] = useState(credential?.username ?? '')
  const [domain, setDomain] = useState(credential?.domain ?? '')
  const [password, setPassword] = useState('')
  const [privateKey, setPrivateKey] = useState('')
  const [passphrase, setPassphrase] = useState('')
  const [clearPassphrase, setClearPassphrase] = useState(false)
  const [visibility, setVisibility] = useState<SharedCredentialVisibility>(
    credential?.visibility ?? 'all',
  )
  const [allowedUsers, setAllowedUsers] = useState<string[]>(
    () => credential?.allowedUsers ?? [],
  )
  const [allowedGroups, setAllowedGroups] = useState<string[]>(
    () => credential?.allowedGroups ?? [],
  )
  const defaultDs =
    session.availableDataSources.find((d) => !d.endsWith('-shared')) ?? session.dataSource

  const usersQuery = useQuery({
    queryKey: ['users-options', defaultDs],
    queryFn: () => getUsers(defaultDs),
    enabled: visibility === 'restricted' && Boolean(defaultDs),
    staleTime: 30_000,
    retry: false,
  })
  const groupsQuery = useQuery({
    queryKey: ['user-groups-options', defaultDs],
    queryFn: () => getUserGroups(defaultDs),
    enabled: visibility === 'restricted' && Boolean(defaultDs),
    staleTime: 30_000,
    retry: false,
  })

  const userOptions = useMemo(
    () =>
      Object.values(usersQuery.data ?? {})
        .map((u) => ({
          value: u.username,
          label: u.username,
          meta: u.attributes?.['guac-full-name'] || undefined,
        }))
        .sort((a, b) => a.value.localeCompare(b.value)),
    [usersQuery.data],
  )
  const groupOptions = useMemo(
    () =>
      Object.values(groupsQuery.data ?? {})
        .map((g) => ({
          value: g.identifier,
          label: g.identifier,
        }))
        .sort((a, b) => a.value.localeCompare(b.value)),
    [groupsQuery.data],
  )
  const [showSecret, setShowSecret] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (dialog && !dialog.open) {
      dialog.showModal()
    }
  }, [])

  const isOutsideDialog = (e: PointerEvent<HTMLDialogElement>, dialog: HTMLDialogElement) => {
    const r = dialog.getBoundingClientRect()
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom
  }

  const handlePointerDown = (e: PointerEvent<HTMLDialogElement>) => {
    const dialog = dialogRef.current
    if (!dialog) return
    pressedOutsideRef.current = isOutsideDialog(e, dialog)
  }

  const handlePointerUp = (e: PointerEvent<HTMLDialogElement>) => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (pressedOutsideRef.current && isOutsideDialog(e, dialog)) {
      dialog.close()
    }
    pressedOutsideRef.current = false
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim()) {
      setError('Account name is required.')
      return
    }
    if (!username.trim()) {
      setError('Username is required.')
      return
    }
    if (authType === 'password') {
      const needsPassword = !isEdit || credential?.authType !== 'password'
      if (needsPassword && !password) {
        setError('Password is required.')
        return
      }
    } else {
      const needsKey = !isEdit || credential?.authType !== 'ssh-key'
      if (needsKey && !privateKey.trim()) {
        setError('SSH private key is required.')
        return
      }
    }

    setSaving(true)
    setError(null)
    try {
      const payload = {
        name: name.trim(),
        description: description.trim(),
        authType,
        username: username.trim(),
        domain: authType === 'password' ? domain.trim() : '',
        password: authType === 'password' && password ? password : undefined,
        privateKey: authType === 'ssh-key' && privateKey.trim() ? privateKey : undefined,
        passphrase: authType === 'ssh-key' && passphrase ? passphrase : undefined,
        clearPassphrase: authType === 'ssh-key' ? clearPassphrase : false,
        visibility,
        allowedUsers: visibility === 'restricted' ? allowedUsers : [],
        allowedGroups: visibility === 'restricted' ? allowedGroups : [],
      }

      const saved =
        isEdit && credential
          ? await putSharedCredential(credential.id, payload)
          : await postSharedCredential(payload)

      await queryClient.invalidateQueries({ queryKey: ['shared-credentials'] })
      await queryClient.invalidateQueries({ queryKey: ['credential-bindings'] })
      onSaved?.(saved)
      dialogRef.current?.close()
    } catch (err) {
      setError(
        err instanceof CustomApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Unable to save shared account.',
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onClose={onClose}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      {...({ closedby: 'any' } as Record<string, string>)}
      className="surface-float m-auto w-full max-w-xl max-h-[90vh] p-0 text-ink-100 open:flex open:flex-col animate-[rise-in_180ms_ease-out]"
    >
      <div className="flex items-center justify-between gap-3 border-b hairline px-6 py-4">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-avocado-500/15 text-avocado-300 ring-1 ring-inset ring-avocado-500/30">
            <KeyIcon className="w-4 h-4" />
          </span>
          <div className="min-w-0">
            <h1 id={titleId} className="truncate text-base font-semibold text-ink-50">
              {isEdit ? `Edit shared account: ${credential?.name}` : 'New shared account'}
            </h1>
            <p className="text-xs text-ink-400">
              Encrypted at rest — select across multiple connections without re-entering secrets.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => dialogRef.current?.close()}
          aria-label="Close dialog"
          className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-700 hover:text-ink-100"
        >
          <XIcon className="w-4 h-4" />
        </button>
      </div>

      <form
        id="credential-editor-form"
        method="post"
        onSubmit={handleSubmit}
        className="flex-1 overflow-y-auto p-6 space-y-4"
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="cred-name" className="block text-xs font-medium text-ink-300 mb-1.5">
              Account label <span className="text-danger-400" aria-hidden="true">*</span>
            </label>
            <input
              id="cred-name"
              name="name"
              type="text"
              required
              autoFocus
              maxLength={160}
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                if (error) setError(null)
              }}
              placeholder="e.g. Prod Linux Admin or CORP Domain Admin"
              className="field"
            />
          </div>

          <div>
            <label htmlFor="cred-desc" className="block text-xs font-medium text-ink-300 mb-1.5">
              Description (optional)
            </label>
            <input
              id="cred-desc"
              name="description"
              type="text"
              maxLength={1000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="e.g. Shared Bastion login for Ubuntu fleet"
              className="field"
            />
          </div>
        </div>

        <fieldset className="space-y-1.5">
          <legend className="block text-xs font-medium text-ink-300 mb-1.5">
            Authentication method
          </legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label
              className={clsx(
                'flex items-center gap-2.5 rounded-lg px-3.5 py-2.5 text-xs font-medium cursor-pointer border transition-colors',
                authType === 'password'
                  ? 'bg-avocado-500/12 border-avocado-500/50 text-ink-50'
                  : 'bg-ink-900/60 hairline text-ink-300 hover:bg-ink-800',
              )}
            >
              <input
                type="radio"
                name="authType"
                value="password"
                checked={authType === 'password'}
                onChange={() => {
                  setAuthType('password')
                  if (error) setError(null)
                }}
                className="accent-avocado-500"
              />
              <div>
                <div className="font-semibold">Username &amp; Password</div>
                <div className="text-[0.6875rem] text-ink-400">Works with SSH and RDP</div>
              </div>
            </label>

            <label
              className={clsx(
                'flex items-center gap-2.5 rounded-lg px-3.5 py-2.5 text-xs font-medium border transition-colors',
                isRdpOnly
                  ? 'opacity-45 cursor-not-allowed bg-ink-900/40 hairline text-ink-500'
                  : authType === 'ssh-key'
                    ? 'cursor-pointer bg-avocado-500/12 border-avocado-500/50 text-ink-50'
                    : 'cursor-pointer bg-ink-900/60 hairline text-ink-300 hover:bg-ink-800',
              )}
            >
              <input
                type="radio"
                name="authType"
                value="ssh-key"
                disabled={isRdpOnly}
                checked={authType === 'ssh-key'}
                onChange={() => {
                  if (!isRdpOnly) {
                    setAuthType('ssh-key')
                    if (error) setError(null)
                  }
                }}
                className="accent-avocado-500"
              />
              <div>
                <div className="font-semibold">SSH Private Key</div>
                <div className="text-[0.6875rem] text-ink-400">Works with SSH only</div>
              </div>
            </label>
          </div>
        </fieldset>

        <div className={clsx('grid grid-cols-1 gap-4', authType === 'password' && 'sm:grid-cols-2')}>
          <div>
            <label htmlFor="cred-username" className="block text-xs font-medium text-ink-300 mb-1.5">
              Username <span className="text-danger-400" aria-hidden="true">*</span>
            </label>
            <input
              id="cred-username"
              name="username"
              type="text"
              required
              maxLength={255}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={username}
              onChange={(e) => {
                setUsername(e.target.value)
                if (error) setError(null)
              }}
              placeholder={authType === 'password' ? 'ubuntu or Administrator' : 'ubuntu'}
              className="field font-mono"
            />
          </div>

          {authType === 'password' && (
            <div>
              <label htmlFor="cred-domain" className="block text-xs font-medium text-ink-300 mb-1.5">
                Windows Domain (optional, RDP)
              </label>
              <input
                id="cred-domain"
                name="domain"
                type="text"
                maxLength={255}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={domain}
                onChange={(e) => setDomain(e.target.value)}
                placeholder="CORP"
                className="field font-mono"
              />
            </div>
          )}
        </div>

        {authType === 'password' ? (
          <div>
            <label htmlFor="cred-password" className="block text-xs font-medium text-ink-300 mb-1.5">
              Password{' '}
              {(!isEdit || credential?.authType !== 'password') && (
                <span className="text-danger-400" aria-hidden="true">*</span>
              )}
            </label>
            <div className="relative">
              <input
                id="cred-password"
                name="password"
                type={showSecret ? 'text' : 'password'}
                required={!isEdit || credential?.authType !== 'password'}
                autoComplete="new-password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value)
                  if (error) setError(null)
                }}
                placeholder={
                  isEdit && credential?.authType === 'password'
                    ? 'Leave blank to keep existing encrypted password'
                    : 'Enter shared login password'
                }
                className="field pr-10"
              />
              <button
                type="button"
                aria-pressed={showSecret}
                aria-label={showSecret ? 'Hide password' : 'Show password'}
                onClick={() => setShowSecret((s) => !s)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-ink-400 hover:text-ink-100"
              >
                {showSecret ? <EyeOffIcon className="w-4 h-4" /> : <EyeIcon className="w-4 h-4" />}
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div>
              <label htmlFor="cred-privkey" className="block text-xs font-medium text-ink-300 mb-1.5">
                Private key (OpenSSH / PEM){' '}
                {(!isEdit || credential?.authType !== 'ssh-key') && (
                  <span className="text-danger-400" aria-hidden="true">*</span>
                )}
              </label>
              <textarea
                id="cred-privkey"
                name="privateKey"
                rows={5}
                required={!isEdit || credential?.authType !== 'ssh-key'}
                spellCheck={false}
                value={privateKey}
                onChange={(e) => {
                  setPrivateKey(e.target.value)
                  if (error) setError(null)
                }}
                placeholder={
                  isEdit && credential?.authType === 'ssh-key'
                    ? 'Leave blank to keep existing encrypted private key'
                    : '-----BEGIN OPENSSH PRIVATE KEY-----'
                }
                className="field font-mono text-xs resize-y"
              />
            </div>

            <div>
              <label htmlFor="cred-passphrase" className="block text-xs font-medium text-ink-300 mb-1.5">
                Key passphrase (optional)
              </label>
              <div className="relative">
                <input
                  id="cred-passphrase"
                  name="passphrase"
                  type={showSecret ? 'text' : 'password'}
                  autoComplete="new-password"
                  disabled={clearPassphrase}
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  placeholder={
                    isEdit && credential?.hasPassphrase
                      ? 'Leave blank to keep existing passphrase'
                      : 'Only if private key is encrypted'
                  }
                  className="field pr-10 disabled:opacity-50"
                />
                <button
                  type="button"
                  aria-pressed={showSecret}
                  aria-label={showSecret ? 'Hide passphrase' : 'Show passphrase'}
                  onClick={() => setShowSecret((s) => !s)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-ink-400 hover:text-ink-100"
                >
                  {showSecret ? <EyeOffIcon className="w-4 h-4" /> : <EyeIcon className="w-4 h-4" />}
                </button>
              </div>
              {isEdit && credential?.hasPassphrase && (
                <label className="mt-2 inline-flex items-center gap-2 text-xs text-ink-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={clearPassphrase}
                    onChange={(e) => {
                      setClearPassphrase(e.target.checked)
                      if (e.target.checked) setPassphrase('')
                    }}
                    className="h-3.5 w-3.5 rounded accent-avocado-500"
                  />
                  <span>Remove stored key passphrase</span>
                </label>
              )}
            </div>
          </div>
        )}

        {/* Per-credential Access Control (ACL) */}
        <fieldset className="space-y-2.5 border-t hairline pt-4">
          <legend className="block text-xs font-medium text-ink-300">
            Access control (who can use this account)
          </legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label
              className={clsx(
                'flex items-center gap-2 rounded-lg px-3 py-2 text-xs cursor-pointer border transition-colors',
                visibility === 'all'
                  ? 'bg-avocado-500/12 border-avocado-500/50 text-ink-50'
                  : 'bg-ink-900/60 hairline text-ink-300 hover:bg-ink-800',
              )}
            >
              <input
                type="radio"
                name="credVisibility"
                value="all"
                checked={visibility === 'all'}
                onChange={() => setVisibility('all')}
                className="accent-avocado-500"
              />
              <span>All connection managers</span>
            </label>
            <label
              className={clsx(
                'flex items-center gap-2 rounded-lg px-3 py-2 text-xs cursor-pointer border transition-colors',
                visibility === 'restricted'
                  ? 'bg-avocado-500/12 border-avocado-500/50 text-ink-50'
                  : 'bg-ink-900/60 hairline text-ink-300 hover:bg-ink-800',
              )}
            >
              <input
                type="radio"
                name="credVisibility"
                value="restricted"
                checked={visibility === 'restricted'}
                onChange={() => setVisibility('restricted')}
                className="accent-avocado-500"
              />
              <span>Restricted (ACL)</span>
            </label>
          </div>

          {visibility === 'restricted' && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 rounded-lg bg-ink-950/60 p-3 border hairline">
              <div>
                <label
                  htmlFor="cred-allowed-users"
                  className="block text-[0.6875rem] font-medium text-ink-300 mb-1"
                >
                  Allowed users
                </label>
                <MultiSelectCombobox
                  id="cred-allowed-users"
                  value={allowedUsers}
                  onChange={setAllowedUsers}
                  options={userOptions}
                  allowCustom
                  placeholder="Select or type user…"
                  emptyMessage="No users found — type username and press Enter."
                />
              </div>
              <div>
                <label
                  htmlFor="cred-allowed-groups"
                  className="block text-[0.6875rem] font-medium text-ink-300 mb-1"
                >
                  Allowed groups
                </label>
                <MultiSelectCombobox
                  id="cred-allowed-groups"
                  value={allowedGroups}
                  onChange={setAllowedGroups}
                  options={groupOptions}
                  allowCustom
                  placeholder="Select or type group…"
                  emptyMessage="No groups found — type group name and press Enter."
                />
              </div>
              <p className="sm:col-span-2 text-[0.6875rem] text-ink-400">
                System admins and the account creator always retain full access. Allowed users/groups
                can bind this account to connections but cannot modify or delete it.
              </p>
            </div>
          )}
        </fieldset>

        <div className="flex items-start gap-2.5 rounded-lg bg-ink-900/80 px-3.5 py-2.5 text-xs text-ink-400 border hairline">
          <ShieldIcon className="w-4 h-4 shrink-0 text-avocado-400 mt-0.5" />
          <span>
            {isEdit && (credential?.linkedConnections ?? 0) > 0 ? (
              <>
                Saving updates will immediately synchronize credentials across{' '}
                <strong className="text-ink-100">
                  {credential?.linkedConnections} linked{' '}
                  {credential?.linkedConnections === 1 ? 'connection' : 'connections'}
                </strong>
                .
              </>
            ) : (
              'Secrets are encrypted with AES-256-GCM in the vault and never returned to the browser.'
            )}
          </span>
        </div>

        {error && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-lg bg-danger-900/70 px-3.5 py-2.5 text-xs text-danger-400 ring-1 ring-danger-500/30"
          >
            <AlertTriangleIcon className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </form>

      <div className="flex items-center justify-end gap-2 border-t hairline bg-ink-950/50 px-6 py-3.5">
        <button
          type="button"
          onClick={() => dialogRef.current?.close()}
          className="rounded-xl px-4 py-2 text-xs font-medium text-ink-300 hover:bg-ink-700 hover:text-ink-100"
        >
          Cancel
        </button>
        <button
          id="save-credential-btn"
          type="submit"
          form="credential-editor-form"
          disabled={saving}
          className="rounded-xl bg-avocado-500 px-5 py-2 text-xs font-semibold hover:bg-avocado-400 disabled:opacity-50"
        >
          {saving ? 'Saving…' : isEdit ? 'Save account' : 'Create account'}
        </button>
      </div>
    </dialog>
  )
}
