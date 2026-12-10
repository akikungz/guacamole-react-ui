import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  createConnection,
  deleteConnection,
  getConnection,
  getConnectionAttributes,
  getConnectionHistory,
  getConnectionParameters,
  getConnectionTree,
  getProtocols,
  updateConnection,
} from '../../api/endpoints'
import { GuacamoleApiError } from '../../api/http'
import { AppShell } from '../../components/AppShell'
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CopyIcon,
  FilmIcon,
  LayersIcon,
  PlusIcon,
  ShareIcon,
  TrashIcon,
} from '../../components/Icons'
import { SaveAsTemplateModal } from '../../components/SaveAsTemplateModal'
import { SchemaForm } from '../../components/SchemaForm'
import { flattenGroupOptions } from '../../lib/adminHelpers'
import { getTemplateById } from '../../lib/connectionTemplates'
import { formatDateTime, formatDuration, protocolLabel } from '../../lib/format'

export function ManageConnectionPage() {
  const { dataSource = '', id } = useParams()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const isNew = !id || id === 'new'
  const cloneId = isNew ? searchParams.get('clone') : null
  const templateId = isNew ? searchParams.get('template') : null
  const defaultParent = searchParams.get('parent') || 'ROOT'
  const sourceId = isNew ? cloneId : id

  const initialTemplate = useMemo(
    () => (templateId ? getTemplateById(templateId) : undefined),
    [templateId],
  )

  const [name, setName] = useState(() => (initialTemplate ? `${initialTemplate.name} 1` : ''))
  const [parentIdentifier, setParentIdentifier] = useState(defaultParent)
  const [protocol, setProtocol] = useState(() => initialTemplate?.protocol ?? 'ssh')
  const [parameters, setParameters] = useState<Record<string, string>>(
    () => ({ ...(initialTemplate?.parameters ?? {}) }),
  )
  const [attributes, setAttributes] = useState<Record<string, string | null>>(
    () => ({ ...(initialTemplate?.attributes ?? {}) }),
  )
  const [hydratedKey, setHydratedKey] = useState<string | null>(null)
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

  const attrsQuery = useQuery({
    queryKey: ['schema-connection-attrs', dataSource],
    queryFn: () => getConnectionAttributes(dataSource),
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
        getConnectionParameters(dataSource, sourceId).catch(() => ({})),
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

  const loadKey = `${dataSource}:${sourceId ?? 'new'}`
  if (connQuery.data && hydratedKey !== loadKey) {
    setHydratedKey(loadKey)
    setName(cloneId ? `${connQuery.data.conn.name} (Copy)` : connQuery.data.conn.name)
    setParentIdentifier(connQuery.data.conn.parentIdentifier || 'ROOT')
    setProtocol(connQuery.data.conn.protocol)
    setParameters(connQuery.data.params)
    setAttributes(connQuery.data.conn.attributes ?? {})
  }

  useEffect(() => {
    document.title = `${isNew ? 'New connection' : name || 'Edit connection'} · Guacamole`
  }, [isNew, name])

  const groupOptions = useMemo(
    () => (treeQuery.data ? flattenGroupOptions(treeQuery.data) : [{ id: 'ROOT', label: 'ROOT (Top level)' }]),
    [treeQuery.data],
  )

  const protocols = protocolsQuery.data ?? {}
  const activeProtocolInfo = protocols[protocol]
  const protocolKeys = Object.keys(protocols).sort()

  const treeData = treeQuery.data
  // Find sharing profiles belonging to this connection from the tree.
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

  const backHref = `/settings/${encodeURIComponent(dataSource)}/connections`

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim()) {
      setError('Connection name is required.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const cleanParams: Record<string, string> = {}
      for (const [k, v] of Object.entries(parameters)) {
        if (v !== '' && v != null) cleanParams[k] = v
      }
      if (isNew) {
        await createConnection(dataSource, {
          name: name.trim(),
          parentIdentifier,
          protocol,
          parameters: cleanParams,
          attributes,
        })
      } else {
        await updateConnection(dataSource, {
          identifier: id!,
          name: name.trim(),
          parentIdentifier,
          protocol,
          parameters: cleanParams,
          attributes,
        })
      }
      await queryClient.invalidateQueries({ queryKey: ['admin-connection-tree'] })
      await queryClient.invalidateQueries({ queryKey: ['connection-trees'] })
      await queryClient.invalidateQueries({ queryKey: ['connection-detail'] })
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

  return (
    <AppShell>
      <div className="space-y-6 animate-[fade-in_200ms_ease-out]">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Link
              to={backHref}
              className="rounded-xl bg-ink-850 p-2 text-ink-300 ring-1 ring-white/8 hover:bg-ink-800 hover:text-ink-50"
              aria-label="Back to connections"
            >
              <ArrowLeftIcon className="w-4 h-4" />
            </Link>
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-ink-50">
                {isNew
                  ? cloneId
                    ? 'Clone connection'
                    : initialTemplate
                      ? `New from template: ${initialTemplate.name}`
                      : 'New connection'
                  : `Edit ${name || 'connection'}`}
              </h1>
              <p className="text-xs text-ink-400 font-mono">{dataSource}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              id="save-as-template-btn"
              type="button"
              onClick={() => setSaveTemplateOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-ink-850 px-3 py-2 text-xs font-medium text-avocado-300 ring-1 ring-avocado-500/30 hover:bg-ink-800"
            >
              <LayersIcon className="w-3.5 h-3.5" />
              Save as template
            </button>
            {!isNew && id && (
              <>
                <Link
                  to={`/manage/${ds}/connections/new?clone=${encodeURIComponent(id)}`}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-ink-850 px-3 py-2 text-xs font-medium text-ink-200 ring-1 ring-white/8 hover:bg-ink-800"
                >
                  <CopyIcon className="w-3.5 h-3.5" />
                  Clone
                </Link>
              {!confirmDelete ? (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-danger-900/70 px-3 py-2 text-xs font-medium text-danger-400 ring-1 ring-danger-500/30 hover:bg-danger-900"
                >
                  <TrashIcon className="w-3.5 h-3.5" />
                  Delete
                </button>
              ) : (
                <div className="inline-flex items-center gap-1.5 rounded-xl bg-danger-900/90 px-2.5 py-1.5 ring-1 ring-danger-500/40">
                  <span className="text-xs text-danger-400">Delete permanently?</span>
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={() => void handleDelete()}
                    className="rounded-lg bg-danger-500 px-2.5 py-1 text-xs font-semibold text-ink-950"
                  >
                    {deleting ? 'Deleting…' : 'Confirm'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="rounded-lg px-2 py-1 text-xs text-ink-300 hover:text-ink-100"
                  >
                    Cancel
                  </button>
                </div>
              )}
              </>
            )}
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-6">
          {/* Core details */}
          <section className="surface p-5 ring-1 ring-white/7 space-y-4">
            <h2 className="eyebrow">General</h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div>
                <label htmlFor="conn-name" className="block text-xs font-medium text-ink-300 mb-1.5">
                  Name
                </label>
                <input
                  id="conn-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Production Bastion"
                  className="field py-2 text-sm"
                />
              </div>

              <div>
                <label htmlFor="conn-parent" className="block text-xs font-medium text-ink-300 mb-1.5">
                  Location (Group)
                </label>
                <select
                  id="conn-parent"
                  value={parentIdentifier}
                  onChange={(e) => setParentIdentifier(e.target.value)}
                  className="field py-2 text-sm"
                >
                  {groupOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="conn-protocol" className="block text-xs font-medium text-ink-300 mb-1.5">
                  Protocol
                </label>
                <select
                  id="conn-protocol"
                  value={protocol}
                  onChange={(e) => setProtocol(e.target.value)}
                  className="field py-2 text-sm"
                >
                  {(protocolKeys.length ? protocolKeys : ['ssh', 'vnc', 'rdp', 'telnet', 'kubernetes']).map((p) => (
                    <option key={p} value={p}>
                      {protocolLabel(p)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </section>

          {/* Connection attributes (concurrency, load balancing, guacd proxy) */}
          {attrsQuery.data && attrsQuery.data.length > 0 && (
            <section className="surface p-5 ring-1 ring-white/7 space-y-4">
              <h2 className="eyebrow">Attributes</h2>
              <SchemaForm
                forms={attrsQuery.data}
                namespace="CONNECTION_ATTRIBUTES"
                values={attributes}
                onChange={(k, v) => setAttributes((prev) => ({ ...prev, [k]: v }))}
              />
            </section>
          )}

          {/* Protocol parameters */}
          {activeProtocolInfo && (
            <section className="surface p-5 ring-1 ring-white/7 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="eyebrow">{protocolLabel(protocol)} parameters</h2>
                <span className="text-xs text-ink-500">Click any section to expand or collapse</span>
              </div>
              <SchemaForm
                forms={activeProtocolInfo.connectionForms}
                namespace={`PROTOCOL_${protocol.toUpperCase()}`}
                values={parameters}
                collapsible
                onChange={(k, v) =>
                  setParameters((prev) => {
                    const next = { ...prev }
                    if (v === null || v === '') delete next[k]
                    else next[k] = v
                    return next
                  })
                }
              />
            </section>
          )}

          {error && (
            <div className="flex items-center gap-2 rounded-xl bg-danger-900/70 px-4 py-3 text-sm text-danger-400 ring-1 ring-danger-500/30">
              <AlertTriangleIcon className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2">
            <Link
              to={backHref}
              className="rounded-xl px-4 py-2 text-xs font-medium text-ink-300 hover:bg-ink-800 hover:text-ink-100"
            >
              Cancel
            </Link>
            <button
              id="save-connection-btn"
              type="submit"
              disabled={saving}
              className="rounded-xl bg-avocado-500 px-5 py-2 text-xs font-semibold text-ink-950 hover:bg-avocado-400 disabled:opacity-50"
            >
              {saving ? 'Saving…' : isNew ? 'Create connection' : 'Save changes'}
            </button>
          </div>
        </form>

        {/* Sharing profiles & History (existing connections only) */}
        {!isNew && id && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <section className="surface p-5 ring-1 ring-white/7 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="eyebrow">Sharing profiles</h2>
                <Link
                  to={`/manage/${ds}/sharingProfiles/new?parent=${encodeURIComponent(id)}`}
                  className="inline-flex items-center gap-1 rounded-lg bg-ink-800 px-2.5 py-1 text-xs font-medium text-avocado-300 hover:bg-ink-700"
                >
                  <PlusIcon className="w-3.5 h-3.5" />
                  New profile
                </Link>
              </div>
              {sharingProfiles.length === 0 ? (
                <p className="text-xs text-ink-500 py-2">
                  No sharing profiles configured. Create one to allow users to generate share links for active sessions.
                </p>
              ) : (
                <div className="divide-y hairline rounded-xl bg-ink-950/60 ring-1 ring-white/7">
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

            <section className="surface p-5 ring-1 ring-white/7 space-y-3">
              <h2 className="eyebrow">Recent connection history</h2>
              {historyQuery.isLoading ? (
                <p className="text-xs text-ink-400">Loading history…</p>
              ) : !historyQuery.data?.length ? (
                <p className="text-xs text-ink-500 py-2">No session history recorded yet.</p>
              ) : (
                <div className="divide-y hairline rounded-xl bg-ink-950/60 ring-1 ring-white/7 max-h-60 overflow-y-auto">
                  {historyQuery.data.slice(0, 15).map((h, i) => {
                    const recLogs = Object.entries(h.logs ?? {}).filter(
                      ([, l]) => l.type === 'GUACAMOLE_SESSION_RECORDING',
                    )
                    return (
                      <div key={h.uuid ?? i} className="flex items-center justify-between gap-2 px-3.5 py-2 text-xs">
                        <div>
                          <span className="font-mono text-ink-100">{h.username}</span>
                          <span className="ml-2 text-ink-400">{formatDateTime(h.startDate)}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-ink-400">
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
          parameters={parameters}
          attributes={attributes}
          onClose={() => setSaveTemplateOpen(false)}
        />
      )}
    </AppShell>
  )
}
