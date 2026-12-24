import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import {
  CREDENTIAL_SENTINEL_PARAM,
  fetchCredentialBindings,
  fetchSharedCredentials,
  formatCredentialSummary,
  isCredentialCompatibleWithProtocol,
} from '../../api/customApi'
import {
  createConnection,
  deleteConnection,
  getConnection,
  getConnectionHistory,
  getConnectionParameters,
  getConnectionTree,
  getEffectivePermissions,
  getProtocols,
  updateConnection,
} from '../../api/endpoints'
import { GuacamoleApiError } from '../../api/http'
import { AppShell } from '../../components/AppShell'
import { CredentialEditorModal } from '../../components/CredentialEditorModal'
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  FilmIcon,
  KeyIcon,
  LayersIcon,
  LockIcon,
  PlusIcon,
  ShareIcon,
  ShieldIcon,
  TrashIcon,
} from '../../components/Icons'
import { ProtocolIcon } from '../../components/ProtocolBadge'
import { SaveAsTemplateModal } from '../../components/SaveAsTemplateModal'
import { SchemaForm } from '../../components/SchemaForm'
import { flattenGroupOptions } from '../../lib/adminHelpers'
import { useBranding } from '../../lib/branding'
import {
  enforceDefaultRecording,
  ESSENTIAL_FIELD_KEYS,
  filterSchemaForms,
  isAllowedProtocol,
  PROTOCOL_DEFAULT_PARAMS,
  sanitizeProtocolParams,
  stripRecordingParams,
} from '../../lib/connectionPolicy'
import { useSecurityPolicy } from '../../lib/securityPolicy'
import { getTemplateById } from '../../lib/connectionTemplates'
import { formatDateTime, formatDuration, protocolLabel } from '../../lib/format'

const DEFAULT_PORTS: Record<string, string> = {
  ssh: '22',
  rdp: '3389',
  vnc: '5900',
  telnet: '23',
  kubernetes: '6443',
}

export function ManageConnectionPage() {
  const { dataSource = '', id } = useParams()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const branding = useBranding()
  const securityPolicy = useSecurityPolicy()

  const isNew = !id || id === 'new'
  const cloneId = isNew ? searchParams.get('clone') : null
  const templateId = isNew ? searchParams.get('template') : null
  const presetCredentialId = isNew ? searchParams.get('credential') : null
  const defaultParent = searchParams.get('parent') || 'ROOT'
  const sourceId = isNew ? cloneId : id

  const initialTemplate = useMemo(
    () => (templateId ? getTemplateById(templateId) : undefined),
    [templateId],
  )

  const initialProto = initialTemplate?.protocol ?? securityPolicy.allowedProtocols[0] ?? 'ssh'

  const [name, setName] = useState(() => (initialTemplate ? `${initialTemplate.name} 1` : ''))
  const [parentIdentifier, setParentIdentifier] = useState(defaultParent)
  const [protocol, setProtocol] = useState(initialProto)
  const [parameters, setParameters] = useState<Record<string, string>>(() => ({
    ...(isNew && !cloneId ? (PROTOCOL_DEFAULT_PARAMS[initialProto] ?? {}) : {}),
    ...(initialTemplate?.parameters ?? {}),
  }))
  const [attributes, setAttributes] = useState<Record<string, string | null>>(
    () => ({ ...(initialTemplate?.attributes ?? {}) }),
  )
  const [sshAuthMode, setSshAuthMode] = useState<'password' | 'key'>(() =>
    initialTemplate?.parameters?.['private-key'] ? 'key' : 'password',
  )
  const [credMode, setCredMode] = useState<'shared' | 'custom'>(() =>
    presetCredentialId ? 'shared' : 'custom',
  )
  const [selectedCredentialId, setSelectedCredentialId] = useState<string>(
    () => presetCredentialId ?? '',
  )
  const [newCredentialModalOpen, setNewCredentialModalOpen] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [hydratedKey, setHydratedKey] = useState<string | null>(null)
  const [hydratedBindingKey, setHydratedBindingKey] = useState<string | null>(null)
  const [saveTemplateOpen, setSaveTemplateOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const protocolsQuery = useQuery({
    queryKey: ['schema-protocols', dataSource],
    queryFn: () => getProtocols(dataSource),
    staleTime: 60_000,
  })

  const treeQuery = useQuery({
    queryKey: ['admin-connection-tree', dataSource],
    queryFn: ({ signal }) => getConnectionTree(dataSource, signal),
  })

  const connQuery = useQuery({
    queryKey: ['connection-detail', dataSource, sourceId],
    queryFn: async () => {
      if (!sourceId) return null
      const [conn, params] = await Promise.all([
        getConnection(dataSource, sourceId),
        getConnectionParameters(dataSource, sourceId).catch((): Record<string, string> => ({})),
      ])
      return { conn, params }
    },
    enabled: Boolean(sourceId),
  })

  const historyQuery = useQuery({
    queryKey: ['connection-history', dataSource, id],
    queryFn: () => getConnectionHistory(dataSource, id!),
    enabled: !isNew && Boolean(id),
  })

  const permsQuery = useQuery({
    queryKey: ['effective-permissions', dataSource],
    queryFn: () => getEffectivePermissions(dataSource),
    enabled: Boolean(dataSource),
    staleTime: 30_000,
  })
  const canManageCredentials = Boolean(
    permsQuery.data?.systemPermissions?.some(
      (p) => p === 'ADMINISTER' || p === 'CREATE_CONNECTION',
    ),
  )

  const sharedCredsQuery = useQuery({
    queryKey: ['shared-credentials'],
    queryFn: fetchSharedCredentials,
    enabled: canManageCredentials,
    retry: false,
  })

  const bindingsQuery = useQuery({
    queryKey: ['credential-bindings', dataSource],
    queryFn: () => fetchCredentialBindings(dataSource),
    enabled: Boolean(canManageCredentials && dataSource && sourceId),
    retry: false,
  })

  const loadKey = `${dataSource}:${sourceId ?? 'new'}`
  if (connQuery.data && hydratedKey !== loadKey) {
    setHydratedKey(loadKey)
    setName(cloneId ? `${connQuery.data.conn.name} (Copy)` : connQuery.data.conn.name)
    setParentIdentifier(connQuery.data.conn.parentIdentifier || 'ROOT')
    setProtocol(connQuery.data.conn.protocol)
    setParameters(connQuery.data.params)
    setAttributes(connQuery.data.conn.attributes ?? {})
    if (connQuery.data.params['private-key']) setSshAuthMode('key')
  }

  if (sourceId && bindingsQuery.data && hydratedBindingKey !== loadKey) {
    setHydratedBindingKey(loadKey)
    const boundId = bindingsQuery.data[sourceId]
    if (boundId) {
      setCredMode('shared')
      setSelectedCredentialId(boundId)
    } else if (!presetCredentialId) {
      setCredMode('custom')
      setSelectedCredentialId('')
    }
  }

  useEffect(() => {
    document.title = `${isNew ? 'New Connection' : name || 'Edit Connection'} · ${branding.appName || 'Guacamole'}`
  }, [isNew, name, branding.appName])

  const groupOptions = useMemo(
    () => (treeQuery.data ? flattenGroupOptions(treeQuery.data) : [{ id: 'ROOT', label: 'Top level (ROOT)' }]),
    [treeQuery.data],
  )

  const protocols = useMemo(() => protocolsQuery.data ?? {}, [protocolsQuery.data])
  const activeProtocolInfo = protocols[protocol]
  const protocolKeys = useMemo(() => {
    const keys = Object.keys(protocols)
    const allowed = [...securityPolicy.allowedProtocols]
    if (keys.length === 0) return allowed
    const filtered = allowed.filter((p) => keys.includes(p))
    return filtered.length > 0 ? filtered : allowed
  }, [protocols, securityPolicy.allowedProtocols])

  // Optional advanced schema forms (strictly excluding recording, typescript, WoL, and already-shown basic fields).
  const advancedForms = useMemo(() => {
    if (!activeProtocolInfo) return []
    return filterSchemaForms(activeProtocolInfo.connectionForms, {
      excludeKeys: ESSENTIAL_FIELD_KEYS[protocol],
    })
  }, [activeProtocolInfo, protocol])

  const treeData = treeQuery.data
  const sharingProfiles = useMemo(() => {
    if (isNew || !id || !treeData) return []
    const found: NonNullable<typeof treeData.childConnections>[number]['sharingProfiles'] = []
    const walk = (g: typeof treeData) => {
      for (const c of g.childConnections ?? []) {
        if (c.identifier === id && c.sharingProfiles) found.push(...c.sharingProfiles)
      }
      for (const cg of g.childConnectionGroups ?? []) walk(cg)
    }
    walk(treeData)
    return found
  }, [isNew, id, treeData])

  const allCredentials = useMemo(() => sharedCredsQuery.data ?? [], [sharedCredsQuery.data])
  const compatibleCredentials = useMemo(
    () => allCredentials.filter((c) => isCredentialCompatibleWithProtocol(c, protocol)),
    [allCredentials, protocol],
  )
  const selectedCredential = useMemo(
    () => compatibleCredentials.find((c) => c.id === selectedCredentialId) ?? null,
    [compatibleCredentials, selectedCredentialId],
  )

  const setParam = (key: string, value: string | null) => {
    setParameters((prev) => {
      const next = { ...prev }
      if (value === null || value === '') delete next[key]
      else next[key] = value
      return next
    })
  }

  const handleCredModeChange = (nextMode: 'shared' | 'custom') => {
    if (nextMode === credMode) return
    setCredMode(nextMode)
    if (nextMode === 'shared') {
      if (!selectedCredentialId && compatibleCredentials.length > 0) {
        setSelectedCredentialId(compatibleCredentials[0].id)
      }
    } else {
      // Clear vault-managed secret slots when switching back to custom one-off credentials.
      setParameters((prev) => {
        const next = { ...prev }
        delete next.password
        delete next['private-key']
        delete next.passphrase
        delete next[CREDENTIAL_SENTINEL_PARAM]
        return next
      })
    }
  }

  const handleProtocolChange = (nextProto: string) => {
    if (!isAllowedProtocol(nextProto, securityPolicy.allowedProtocols)) return
    const prevDefaultPort = DEFAULT_PORTS[protocol]
    setProtocol(nextProto)
    if (credMode === 'shared' && selectedCredentialId) {
      const current = allCredentials.find((c) => c.id === selectedCredentialId)
      if (current && !isCredentialCompatibleWithProtocol(current, nextProto)) {
        const fallback = allCredentials.find((c) => isCredentialCompatibleWithProtocol(c, nextProto))
        setSelectedCredentialId(fallback?.id ?? '')
      }
    }
    setParameters((prev) => {
      const next = { ...prev }
      // Update port automatically if it was empty or still the previous protocol's default port.
      if (!next.port || next.port === prevDefaultPort) {
        if (DEFAULT_PORTS[nextProto]) next.port = DEFAULT_PORTS[nextProto]
      }
      if (isNew) {
        for (const [k, v] of Object.entries(PROTOCOL_DEFAULT_PARAMS[nextProto] ?? {})) {
          if (k !== 'port' && next[k] === undefined) next[k] = v
        }
      }
      return sanitizeProtocolParams(nextProto, next)
    })
  }

  const backHref = `/settings/${encodeURIComponent(dataSource)}/connections`

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim()) {
      setError('Connection name is required.')
      return
    }
    if (!parameters.hostname?.trim()) {
      setError('Hostname or IP address is required.')
      return
    }
    if (credMode === 'shared' && !selectedCredential) {
      setError('Select a shared account or switch to custom credentials.')
      return
    }

    setSaving(true)
    setError(null)
    try {
      const mergedParams: Record<string, string | null | undefined> = { ...parameters }
      if (!mergedParams.port && DEFAULT_PORTS[protocol]) {
        mergedParams.port = DEFAULT_PORTS[protocol]
      }
      if (credMode === 'shared' && selectedCredential) {
        delete mergedParams.username
        delete mergedParams.password
        delete mergedParams['private-key']
        delete mergedParams.passphrase
        if (protocol === 'rdp') delete mergedParams.domain
        mergedParams[CREDENTIAL_SENTINEL_PARAM] = selectedCredential.id
      } else {
        delete mergedParams[CREDENTIAL_SENTINEL_PARAM]
      }
      // Enforce mandatory session recording and RDP SFTP hygiene automatically.
      const finalParams = enforceDefaultRecording(mergedParams, protocol)

      if (isNew) {
        await createConnection(dataSource, {
          name: name.trim(),
          parentIdentifier,
          protocol,
          parameters: finalParams,
          attributes,
        })
      } else {
        await updateConnection(dataSource, {
          identifier: id!,
          name: name.trim(),
          parentIdentifier,
          protocol,
          parameters: finalParams,
          attributes,
        })
      }
      await queryClient.invalidateQueries({ queryKey: ['admin-connection-tree'] })
      await queryClient.invalidateQueries({ queryKey: ['connection-trees'] })
      await queryClient.invalidateQueries({ queryKey: ['connection-detail'] })
      await queryClient.invalidateQueries({ queryKey: ['shared-credentials'] })
      await queryClient.invalidateQueries({ queryKey: ['credential-bindings'] })
      navigate(backHref)
    } catch (err) {
      setError(err instanceof GuacamoleApiError ? err.message : 'Unable to save connection.')
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async () => {
    if (!id || isNew) return
    setDeleting(true)
    setError(null)
    try {
      await deleteConnection(dataSource, id)
      await queryClient.invalidateQueries({ queryKey: ['admin-connection-tree'] })
      await queryClient.invalidateQueries({ queryKey: ['connection-trees'] })
      navigate(backHref)
    } catch (err) {
      setError(err instanceof GuacamoleApiError ? err.message : 'Unable to delete connection.')
      setDeleting(false)
    }
  }

  const ds = encodeURIComponent(dataSource)
  const clipboardDisabled =
    parameters['disable-copy'] === 'true' && parameters['disable-paste'] === 'true'

  return (
    <AppShell>
      <div className="max-w-4xl space-y-6 animate-[fade-in_180ms_ease-out]">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-b hairline pb-4">
          <div className="flex items-center gap-3">
            <Link
              to={backHref}
              className="rounded-lg bg-ink-850 p-2 text-ink-300 border hairline hover:bg-ink-800 hover:text-ink-50"
              aria-label="Back to connections"
            >
              <ArrowLeftIcon className="w-4 h-4" />
            </Link>
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-ink-50">
                {isNew
                  ? cloneId
                    ? 'Clone Connection'
                    : initialTemplate
                      ? `New from template: ${initialTemplate.name}`
                      : 'New Connection'
                  : `Edit ${name || 'Connection'}`}
              </h1>
              <p className="text-xs text-ink-400">
                Quick enterprise setup — only essential target details are required.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canManageCredentials && (
              <button
                id="save-as-template-btn"
                type="button"
                onClick={() => setSaveTemplateOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-ink-850 px-3 py-1.5 text-xs font-medium text-avocado-300 ring-1 ring-inset ring-avocado-500/30 hover:bg-ink-800"
              >
                <LayersIcon className="w-3.5 h-3.5" />
                Save as template
              </button>
            )}
            {!isNew && id && (
              <>
                <Link
                  to={`/manage/${ds}/connections/new?clone=${encodeURIComponent(id)}`}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-ink-850 px-3 py-1.5 text-xs font-medium text-ink-200 border hairline hover:bg-ink-800"
                >
                  <CopyIcon className="w-3.5 h-3.5" />
                  Clone
                </Link>
                {!confirmDelete ? (
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-danger-900/70 px-3 py-1.5 text-xs font-medium text-danger-400 ring-1 ring-danger-500/30 hover:bg-danger-900"
                  >
                    <TrashIcon className="w-3.5 h-3.5" />
                    Delete
                  </button>
                ) : (
                  <div className="inline-flex items-center gap-1.5 rounded-lg bg-danger-900/90 px-2.5 py-1 ring-1 ring-danger-500/40">
                    <span className="text-xs text-danger-400">Delete permanently?</span>
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => void handleDelete()}
                      className="rounded bg-danger-500 px-2 py-0.5 text-xs font-semibold text-white"
                    >
                      {deleting ? 'Deleting…' : 'Confirm'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(false)}
                      className="rounded px-2 py-0.5 text-xs text-ink-300 hover:text-ink-100"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5">
          {/* 1. Protocol & Identity */}
          <section className="surface p-5 space-y-5">
            <div className="space-y-2.5">
              <div className="eyebrow">1. Protocol</div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                {protocolKeys.map((p) => {
                  const selected = protocol === p
                  return (
                    <button
                      key={p}
                      type="button"
                      onClick={() => handleProtocolChange(p)}
                      className={clsx(
                        'flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-left transition-colors border',
                        selected
                          ? 'bg-avocado-500/12 border-avocado-500/50 text-ink-50'
                          : 'bg-ink-900/50 hairline text-ink-300 hover:bg-ink-800 hover:text-ink-100',
                      )}
                    >
                      <ProtocolIcon
                        protocol={p}
                        className={clsx('w-4 h-4 shrink-0', selected ? 'text-avocado-400' : 'text-ink-400')}
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold truncate">{protocolLabel(p)}</div>
                        <div className="font-mono text-[0.625rem] text-ink-500">
                          :{DEFAULT_PORTS[p] ?? '—'}
                        </div>
                      </div>
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 border-t hairline pt-4">
              <div>
                <label htmlFor="conn-name" className="block text-xs font-medium text-ink-300 mb-1.5">
                  Connection name <span className="text-danger-400">*</span>
                </label>
                <input
                  id="conn-name"
                  type="text"
                  required
                  autoFocus={isNew}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Prod API Server 01"
                  className="field"
                />
              </div>

              <div>
                <label htmlFor="conn-parent" className="block text-xs font-medium text-ink-300 mb-1.5">
                  Folder / Group
                </label>
                <select
                  id="conn-parent"
                  value={parentIdentifier}
                  onChange={(e) => setParentIdentifier(e.target.value)}
                  className="field"
                >
                  {groupOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </section>

          {/* 2. Target & Credentials (Streamlined per protocol) */}
          <section className="surface p-5 space-y-4">
            <div className="eyebrow">2. Target &amp; Credentials</div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-12">
              <div className="sm:col-span-9">
                <label htmlFor="param-hostname" className="block text-xs font-medium text-ink-300 mb-1.5">
                  Hostname / IP address <span className="text-danger-400">*</span>
                </label>
                <input
                  id="param-hostname"
                  type="text"
                  required
                  value={parameters.hostname ?? ''}
                  onChange={(e) => setParam('hostname', e.target.value)}
                  placeholder="10.0.1.25 or server.internal"
                  className="field font-mono"
                />
              </div>
              <div className="sm:col-span-3">
                <label htmlFor="param-port" className="block text-xs font-medium text-ink-300 mb-1.5">
                  Port
                </label>
                <input
                  id="param-port"
                  type="number"
                  min={1}
                  max={65535}
                  value={parameters.port ?? ''}
                  onChange={(e) => setParam('port', e.target.value)}
                  placeholder={DEFAULT_PORTS[protocol] ?? ''}
                  className="field font-mono"
                />
              </div>
            </div>

            {/* Credential source selector: Shared Account (central vault) vs Custom one-off */}
            {canManageCredentials && (
              <div className="space-y-3 border-t hairline pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-medium text-ink-300">Login account</div>
                  <div className="flex items-center gap-2">
                    <button
                      id="inline-new-shared-account-btn"
                      type="button"
                      onClick={() => setNewCredentialModalOpen(true)}
                      className="inline-flex items-center gap-1 rounded-lg bg-ink-900/90 px-2.5 py-1 text-[0.6875rem] font-medium text-avocado-300 ring-1 ring-inset ring-avocado-500/30 hover:bg-ink-800"
                    >
                      <PlusIcon className="w-3 h-3" />
                      New shared account
                    </button>
                    <Link
                      to={`/settings/${ds}/credentials`}
                      className="text-[0.6875rem] text-ink-400 hover:text-ink-200"
                    >
                      Manage vault →
                    </Link>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-1 rounded-lg bg-ink-950/70 p-1 border hairline">
                  <button
                    id="cred-mode-custom-btn"
                    type="button"
                    onClick={() => handleCredModeChange('custom')}
                    className={clsx(
                      'rounded-md py-1.5 px-3 text-xs font-medium transition-colors',
                      credMode === 'custom'
                        ? 'bg-ink-800 text-avocado-300 ring-1 ring-white/10'
                        : 'text-ink-400 hover:text-ink-200',
                    )}
                  >
                    Custom credentials
                  </button>
                  <button
                    id="cred-mode-shared-btn"
                    type="button"
                    onClick={() => handleCredModeChange('shared')}
                    className={clsx(
                      'inline-flex items-center justify-center gap-1.5 rounded-md py-1.5 px-3 text-xs font-medium transition-colors',
                      credMode === 'shared'
                        ? 'bg-ink-800 text-avocado-300 ring-1 ring-white/10'
                        : 'text-ink-400 hover:text-ink-200',
                    )}
                  >
                    <KeyIcon className="w-3.5 h-3.5" />
                    <span>Shared account ({compatibleCredentials.length})</span>
                  </button>
                </div>

                {credMode === 'shared' && (
                  <div className="space-y-3 rounded-xl bg-ink-950/60 p-3.5 border hairline">
                    {compatibleCredentials.length === 0 ? (
                      <div className="flex flex-wrap items-center justify-between gap-3 py-1">
                        <div className="text-xs text-ink-300">
                          No {protocolLabel(protocol)}-compatible shared accounts exist yet.
                        </div>
                        <button
                          type="button"
                          onClick={() => setNewCredentialModalOpen(true)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-avocado-500 px-3 py-1.5 text-xs font-semibold hover:bg-avocado-400"
                        >
                          <PlusIcon className="w-3.5 h-3.5" />
                          Create shared account
                        </button>
                      </div>
                    ) : (
                      <>
                        <div>
                          <label
                            htmlFor="conn-shared-credential"
                            className="block text-xs font-medium text-ink-300 mb-1.5"
                          >
                            Select shared account <span className="text-danger-400">*</span>
                          </label>
                          <select
                            id="conn-shared-credential"
                            value={selectedCredential?.id ?? ''}
                            onChange={(e) => setSelectedCredentialId(e.target.value)}
                            className="field"
                          >
                            <option value="">— Choose a shared account —</option>
                            {compatibleCredentials.map((cred) => (
                              <option key={cred.id} value={cred.id}>
                                {cred.name} ({formatCredentialSummary(cred)})
                              </option>
                            ))}
                          </select>
                        </div>

                        {selectedCredential && (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-ink-900/90 px-3 py-2 text-xs border hairline">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="inline-flex items-center gap-1 font-mono text-ink-100">
                                <KeyIcon className="w-3.5 h-3.5 text-avocado-400" />
                                {selectedCredential.domain && protocol === 'rdp'
                                  ? `${selectedCredential.domain}\\${selectedCredential.username}`
                                  : selectedCredential.username}
                              </span>
                              <span className="inline-flex items-center gap-1 rounded bg-ink-800 px-1.5 py-0.5 text-[0.6875rem] text-ink-300">
                                <LockIcon className="w-3 h-3 text-avocado-400" />
                                {selectedCredential.authType === 'ssh-key'
                                  ? 'SSH Private Key'
                                  : 'Password'}
                              </span>
                            </div>
                            <span className="text-[0.6875rem] text-ink-400">
                              Live-synced — updates to this account apply automatically
                            </span>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* SSH credentials & options */}
            {protocol === 'ssh' && (
              <div className="space-y-4 pt-1">
                {credMode === 'custom' && (
                  <>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div>
                        <label htmlFor="param-username" className="block text-xs font-medium text-ink-300 mb-1.5">
                          Username
                        </label>
                        <input
                          id="param-username"
                          type="text"
                          value={parameters.username ?? ''}
                          onChange={(e) => setParam('username', e.target.value)}
                          placeholder="Leave blank to prompt at login"
                          className="field"
                        />
                      </div>
                      <div>
                        <div className="text-xs font-medium text-ink-300 mb-1.5">Authentication method</div>
                        <div className="grid grid-cols-2 gap-1 rounded-lg bg-ink-950/70 p-1 border hairline">
                          <button
                            type="button"
                            onClick={() => setSshAuthMode('password')}
                            className={clsx(
                              'rounded-md py-1.5 text-xs font-medium transition-colors',
                              sshAuthMode === 'password'
                                ? 'bg-ink-800 text-avocado-300 ring-1 ring-white/10'
                                : 'text-ink-400 hover:text-ink-200',
                            )}
                          >
                            Password
                          </button>
                          <button
                            type="button"
                            onClick={() => setSshAuthMode('key')}
                            className={clsx(
                              'rounded-md py-1.5 text-xs font-medium transition-colors',
                              sshAuthMode === 'key'
                                ? 'bg-ink-800 text-avocado-300 ring-1 ring-white/10'
                                : 'text-ink-400 hover:text-ink-200',
                            )}
                          >
                            SSH Private Key
                          </button>
                        </div>
                      </div>
                    </div>

                    {sshAuthMode === 'password' ? (
                      <PasswordField
                        id="param-password"
                        label="Password"
                        value={parameters.password ?? ''}
                        placeholder="Leave blank to prompt at login"
                        shown={showPassword}
                        onToggle={() => setShowPassword((s) => !s)}
                        onChange={(v) => setParam('password', v)}
                      />
                    ) : (
                      <div className="space-y-3">
                        <div>
                          <label htmlFor="param-private-key" className="block text-xs font-medium text-ink-300 mb-1.5">
                            Private key (OpenSSH / PEM)
                          </label>
                          <textarea
                            id="param-private-key"
                            rows={4}
                            value={parameters['private-key'] ?? ''}
                            onChange={(e) => setParam('private-key', e.target.value)}
                            placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                            className="field font-mono text-xs resize-y"
                          />
                        </div>
                        <PasswordField
                          id="param-passphrase"
                          label="Key passphrase (optional)"
                          value={parameters.passphrase ?? ''}
                          placeholder="Only if key is encrypted"
                          shown={showPassword}
                          onToggle={() => setShowPassword((s) => !s)}
                          onChange={(v) => setParam('passphrase', v)}
                        />
                      </div>
                    )}
                  </>
                )}

                <label className="inline-flex items-center gap-2.5 text-xs text-ink-200 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={parameters['enable-sftp'] === 'true'}
                    onChange={(e) => setParam('enable-sftp', e.target.checked ? 'true' : null)}
                    className="h-4 w-4 rounded accent-avocado-500"
                  />
                  <span>Enable SFTP file browser &amp; drag-and-drop transfer</span>
                </label>
              </div>
            )}

            {/* RDP credentials & options */}
            {protocol === 'rdp' && (
              <div className="space-y-4 pt-1">
                {credMode === 'custom' && (
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <div>
                      <label htmlFor="param-username" className="block text-xs font-medium text-ink-300 mb-1.5">
                        Username
                      </label>
                      <input
                        id="param-username"
                        type="text"
                        value={parameters.username ?? ''}
                        onChange={(e) => setParam('username', e.target.value)}
                        placeholder="Administrator"
                        className="field"
                      />
                    </div>
                    <PasswordField
                      id="param-password"
                      label="Password"
                      value={parameters.password ?? ''}
                      placeholder="Leave blank to prompt"
                      shown={showPassword}
                      onToggle={() => setShowPassword((s) => !s)}
                      onChange={(v) => setParam('password', v)}
                    />
                    <div>
                      <label htmlFor="param-domain" className="block text-xs font-medium text-ink-300 mb-1.5">
                        Domain (optional)
                      </label>
                      <input
                        id="param-domain"
                        type="text"
                        value={parameters.domain ?? ''}
                        onChange={(e) => setParam('domain', e.target.value)}
                        placeholder="CORP"
                        className="field"
                      />
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 items-end">
                  <div>
                    <label htmlFor="param-security" className="block text-xs font-medium text-ink-300 mb-1.5">
                      Security mode
                    </label>
                    <select
                      id="param-security"
                      value={parameters.security ?? ''}
                      onChange={(e) => setParam('security', e.target.value || null)}
                      className="field"
                    >
                      <option value="">Any (Recommended)</option>
                      <option value="nla">NLA (Network Level Authentication)</option>
                      <option value="tls">TLS encryption</option>
                      <option value="rdp">Standard RDP encryption</option>
                    </select>
                  </div>
                  <label className="flex items-center gap-2.5 rounded-lg bg-ink-950/60 px-3 py-2 border hairline text-xs text-ink-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={parameters['ignore-cert'] === 'true'}
                      onChange={(e) => setParam('ignore-cert', e.target.checked ? 'true' : null)}
                      className="h-4 w-4 rounded accent-avocado-500"
                    />
                    <span>Ignore self-signed server certificate</span>
                  </label>
                </div>

                <label className="flex items-center gap-2.5 rounded-lg bg-ink-950/60 px-3 py-2 border hairline text-xs text-ink-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={parameters['enable-drive'] === 'true'}
                    onChange={(e) => {
                      if (e.target.checked) {
                        setParameters((prev) => ({
                          ...prev,
                          'enable-drive': 'true',
                          'create-drive-path': 'true',
                          'drive-name': prev['drive-name'] || 'Guacamole Drive',
                          'drive-path': prev['drive-path'] || '/tmp/guac-drive/${GUAC_USERNAME}',
                        }))
                      } else {
                        setParameters((prev) => {
                          const next = { ...prev }
                          delete next['enable-drive']
                          delete next['create-drive-path']
                          delete next['drive-name']
                          delete next['drive-path']
                          return next
                        })
                      }
                    }}
                    className="h-4 w-4 rounded accent-avocado-500"
                  />
                  <span>Enable RDP shared drive (drag-and-drop file transfer without SFTP)</span>
                </label>
              </div>
            )}

            {/* VNC / Telnet credentials */}
            {(protocol === 'vnc' || protocol === 'telnet') && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 pt-1">
                <div>
                  <label htmlFor="param-username" className="block text-xs font-medium text-ink-300 mb-1.5">
                    Username {protocol === 'vnc' ? '(optional)' : ''}
                  </label>
                  <input
                    id="param-username"
                    type="text"
                    value={parameters.username ?? ''}
                    onChange={(e) => setParam('username', e.target.value)}
                    placeholder="Leave blank if not required"
                    className="field"
                  />
                </div>
                <PasswordField
                  id="param-password"
                  label="Password"
                  value={parameters.password ?? ''}
                  placeholder="Leave blank to prompt at login"
                  shown={showPassword}
                  onToggle={() => setShowPassword((s) => !s)}
                  onChange={(v) => setParam('password', v)}
                />
              </div>
            )}

            {/* Kubernetes target */}
            {protocol === 'kubernetes' && (
              <div className="space-y-4 pt-1">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div>
                    <label htmlFor="param-namespace" className="block text-xs font-medium text-ink-300 mb-1.5">
                      Namespace
                    </label>
                    <input
                      id="param-namespace"
                      type="text"
                      value={parameters.namespace ?? ''}
                      onChange={(e) => setParam('namespace', e.target.value)}
                      placeholder="default"
                      className="field font-mono"
                    />
                  </div>
                  <div>
                    <label htmlFor="param-pod" className="block text-xs font-medium text-ink-300 mb-1.5">
                      Pod name
                    </label>
                    <input
                      id="param-pod"
                      type="text"
                      value={parameters.pod ?? ''}
                      onChange={(e) => setParam('pod', e.target.value)}
                      placeholder="app-0"
                      className="field font-mono"
                    />
                  </div>
                  <div>
                    <label htmlFor="param-container" className="block text-xs font-medium text-ink-300 mb-1.5">
                      Container (optional)
                    </label>
                    <input
                      id="param-container"
                      type="text"
                      value={parameters.container ?? ''}
                      onChange={(e) => setParam('container', e.target.value)}
                      placeholder="main"
                      className="field font-mono"
                    />
                  </div>
                </div>
                <div className="flex flex-wrap gap-4">
                  <label className="inline-flex items-center gap-2 text-xs text-ink-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={parameters['use-ssl'] === 'true'}
                      onChange={(e) => setParam('use-ssl', e.target.checked ? 'true' : null)}
                      className="h-4 w-4 rounded accent-avocado-500"
                    />
                    <span>Use SSL / TLS</span>
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs text-ink-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={parameters['ignore-cert'] === 'true'}
                      onChange={(e) => setParam('ignore-cert', e.target.checked ? 'true' : null)}
                      className="h-4 w-4 rounded accent-avocado-500"
                    />
                    <span>Ignore self-signed certificate</span>
                  </label>
                </div>
              </div>
            )}
          </section>

          {/* 3. Access Controls & DLP */}
          <section className="surface p-5 space-y-4">
            <div className="eyebrow">3. Access Controls</div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <label className="flex items-center gap-2.5 rounded-lg bg-ink-950/60 px-3 py-2.5 border hairline text-xs text-ink-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={parameters['read-only'] === 'true'}
                  onChange={(e) => setParam('read-only', e.target.checked ? 'true' : null)}
                  className="h-4 w-4 rounded accent-avocado-500"
                />
                <span>Read-only session</span>
              </label>

              {protocol !== 'kubernetes' && (
                <label className="flex items-center gap-2.5 rounded-lg bg-ink-950/60 px-3 py-2.5 border hairline text-xs text-ink-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={clipboardDisabled}
                    onChange={(e) => {
                      const val = e.target.checked ? 'true' : null
                      setParam('disable-copy', val)
                      setParam('disable-paste', val)
                    }}
                    className="h-4 w-4 rounded accent-avocado-500"
                  />
                  <span>Block clipboard copy/paste</span>
                </label>
              )}

              <div>
                <input
                  type="number"
                  min={1}
                  aria-label="Max concurrent connections"
                  value={attributes['max-connections'] ?? ''}
                  onChange={(e) =>
                    setAttributes((prev) => ({
                      ...prev,
                      'max-connections': e.target.value || null,
                    }))
                  }
                  placeholder="Max concurrent users (unlimited)"
                  className="field py-2 text-xs"
                />
              </div>
            </div>

            {/* Mandatory recording compliance notice (informational — not configurable) */}
            <div className="flex items-center gap-2.5 rounded-lg bg-ink-900/70 px-3.5 py-2.5 text-xs text-ink-400 border hairline">
              <ShieldIcon className="w-4 h-4 shrink-0 text-avocado-400" />
              <span>
                <strong className="font-medium text-ink-200">Automatic Session Recording &amp; Watermark:</strong>{' '}
                Enabled automatically by organization security policy.
              </span>
            </div>
          </section>

          {/* Optional Advanced Parameters (collapsed by default; recording/WoL/clutter hidden) */}
          {advancedForms.length > 0 && (
            <details className="surface overflow-hidden group">
              <summary className="cursor-pointer select-none flex items-center justify-between px-5 py-3.5 text-xs font-semibold text-ink-300 hover:bg-ink-800/50 hover:text-ink-100 transition-colors">
                <span className="inline-flex items-center gap-2">
                  <ChevronRightIcon className="w-3.5 h-3.5 text-ink-400 transition-transform group-open:rotate-90" />
                  Advanced {protocolLabel(protocol)} options (optional)
                </span>
                <span className="text-[0.6875rem] font-normal text-ink-500">
                  SFTP paths, drive redirection, display tuning
                </span>
              </summary>
              <div className="border-t hairline p-5">
                <SchemaForm
                  forms={advancedForms}
                  namespace={`PROTOCOL_${protocol.toUpperCase()}`}
                  values={parameters}
                  collapsible
                  onChange={setParam}
                />
              </div>
            </details>
          )}

          {error && (
            <div className="flex items-center gap-2 rounded-lg bg-danger-900/70 px-4 py-3 text-xs text-danger-400 ring-1 ring-danger-500/30">
              <AlertTriangleIcon className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2">
            <Link
              to={backHref}
              className="rounded-lg px-4 py-2 text-xs font-medium text-ink-300 hover:bg-ink-800 hover:text-ink-100"
            >
              Cancel
            </Link>
            <button
              id="save-connection-btn"
              type="submit"
              disabled={saving}
              className="rounded-lg bg-avocado-500 px-5 py-2 text-xs font-semibold hover:bg-avocado-400 disabled:opacity-50"
            >
              {saving ? 'Saving…' : isNew ? 'Create connection' : 'Save changes'}
            </button>
          </div>
        </form>

        {/* Sharing profiles & History (existing connections only) */}
        {!isNew && id && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <section className="surface p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="eyebrow">Sharing Profiles</h2>
                <Link
                  to={`/manage/${ds}/sharingProfiles/new?parent=${encodeURIComponent(id)}`}
                  className="inline-flex items-center gap-1 rounded-md bg-ink-800 px-2.5 py-1 text-xs font-medium text-avocado-300 hover:bg-ink-700"
                >
                  <PlusIcon className="w-3.5 h-3.5" />
                  New profile
                </Link>
              </div>
              {sharingProfiles.length === 0 ? (
                <p className="text-xs text-ink-500 py-2">
                  No sharing profiles configured. Create one to allow temporary session sharing links.
                </p>
              ) : (
                <div className="divide-y hairline rounded-lg bg-ink-950/60 border hairline">
                  {sharingProfiles.map((sp) => (
                    <Link
                      key={sp.identifier}
                      to={`/manage/${ds}/sharingProfiles/${encodeURIComponent(sp.identifier)}`}
                      className="flex items-center justify-between px-3.5 py-2.5 text-xs text-ink-100 hover:bg-ink-800/50 hover:text-avocado-300"
                    >
                      <span className="inline-flex items-center gap-2">
                        <ShareIcon className="w-3.5 h-3.5 text-avocado-400" />
                        {sp.name}
                      </span>
                      <span className="text-ink-500">Edit →</span>
                    </Link>
                  ))}
                </div>
              )}
            </section>

            <section className="surface p-5 space-y-3">
              <h2 className="eyebrow">Recent Session History</h2>
              {historyQuery.isLoading ? (
                <p className="text-xs text-ink-400">Loading history…</p>
              ) : !historyQuery.data?.length ? (
                <p className="text-xs text-ink-500 py-2">No session history recorded yet.</p>
              ) : (
                <div className="divide-y hairline rounded-lg bg-ink-950/60 border hairline max-h-60 overflow-y-auto">
                  {historyQuery.data.slice(0, 15).map((h, i) => {
                    const recLogs = Object.entries(h.logs ?? {}).filter(
                      ([, l]) => l.type === 'GUACAMOLE_SESSION_RECORDING',
                    )
                    return (
                      <div key={h.uuid ?? i} className="flex items-center justify-between gap-2 px-3.5 py-2 text-xs">
                        <div>
                          <span className="font-mono text-ink-100">{h.username}</span>
                          <span className="ml-2 text-ink-400 tabular-nums">{formatDateTime(h.startDate)}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-ink-400 tabular-nums">
                            {h.endDate ? formatDuration(h.endDate - h.startDate) : h.active ? 'Active' : '—'}
                          </span>
                          {recLogs.map(([logName]) =>
                            h.identifier ? (
                              <Link
                                key={logName}
                                to={`/settings/${ds}/recording/${encodeURIComponent(h.identifier)}/${encodeURIComponent(logName)}`}
                                className="inline-flex items-center gap-1 rounded bg-avocado-500/15 px-1.5 py-0.5 text-[0.65rem] text-avocado-300"
                              >
                                <FilmIcon className="w-3 h-3" />
                                View
                              </Link>
                            ) : null,
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </section>
          </div>
        )}
      </div>

      {saveTemplateOpen && (
        <SaveAsTemplateModal
          defaultName={name || `${protocolLabel(protocol)} Connection`}
          protocol={protocol}
          parameters={stripRecordingParams(parameters)}
          attributes={attributes}
          onClose={() => setSaveTemplateOpen(false)}
        />
      )}

      {newCredentialModalOpen && (
        <CredentialEditorModal
          credential={null}
          defaultAuthType={protocol === 'ssh' && sshAuthMode === 'key' ? 'ssh-key' : 'password'}
          restrictProtocol={protocol}
          onClose={() => setNewCredentialModalOpen(false)}
          onSaved={(created) => {
            setCredMode('shared')
            setSelectedCredentialId(created.id)
          }}
        />
      )}
    </AppShell>
  )
}

function PasswordField({
  id,
  label,
  value,
  placeholder,
  shown,
  onToggle,
  onChange,
}: {
  id: string
  label: string
  value: string
  placeholder: string
  shown: boolean
  onToggle: () => void
  onChange: (v: string) => void
}) {
  return (
    <div>
      <label htmlFor={id} className="block text-xs font-medium text-ink-300 mb-1.5">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          type={shown ? 'text' : 'password'}
          autoComplete="new-password"
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          className="field pr-10"
        />
        <button
          type="button"
          tabIndex={-1}
          onClick={onToggle}
          aria-label={shown ? 'Hide password' : 'Show password'}
          className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-ink-400 hover:text-ink-100"
        >
          {shown ? <EyeOffIcon className="w-4 h-4" /> : <EyeIcon className="w-4 h-4" />}
        </button>
      </div>
    </div>
  )
}
