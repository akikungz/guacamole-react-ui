import { useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import {
  CREDENTIAL_SENTINEL_PARAM,
  fetchSharedCredentials,
  formatCredentialSummary,
  isCredentialCompatibleWithProtocol,
} from '../api/customApi'
import { getConnectionTree, patchConnections } from '../api/endpoints'
import { GuacamoleApiError } from '../api/http'
import type { PatchOperation } from '../api/types'
import { flattenGroupOptions } from '../lib/adminHelpers'
import { enforceDefaultRecording } from '../lib/connectionPolicy'
import type { ConnectionTemplate } from '../lib/connectionTemplates'
import { CredentialEditorModal } from './CredentialEditorModal'
import { AlertTriangleIcon, CheckIcon, ExternalLinkIcon, KeyIcon, PlusIcon, XIcon } from './Icons'
import { ProtocolBadge } from './ProtocolBadge'

type CloneMode = 'single' | 'sequence' | 'list'

interface GeneratedItem {
  name: string
  hostname: string
  port: string
  username: string
}

interface InstantiateTemplateModalProps {
  dataSource: string
  template: ConnectionTemplate
  onClose: () => void
  onCreated?: (count: number) => void
}

function applyPattern(pattern: string, num: number, padWidth: number): string {
  const padded = padWidth > 0 ? String(num).padStart(padWidth, '0') : String(num)
  return pattern.replace(/\{\{\s*n\s*\}\}/gi, padded).replace(/\{\{\s*index\s*\}\}/gi, String(num))
}

export function InstantiateTemplateModal({
  dataSource,
  template,
  onClose,
  onCreated,
}: InstantiateTemplateModalProps) {
  const queryClient = useQueryClient()
  const [mode, setMode] = useState<CloneMode>('single')
  const [parentId, setParentId] = useState('ROOT')

  // Shared optional overrides
  const [port, setPort] = useState(template.parameters.port ?? '')
  const [selectedCredentialId, setSelectedCredentialId] = useState('')
  const [newCredentialOpen, setNewCredentialOpen] = useState(false)
  const [username, setUsername] = useState(template.parameters.username ?? '')
  const [password, setPassword] = useState(template.parameters.password ?? '')

  // Single mode
  const [singleName, setSingleName] = useState(`${template.name} 1`)
  const [singleHost, setSingleHost] = useState(template.parameters.hostname ?? '')

  // Sequence mode
  const [namePattern, setNamePattern] = useState(`${template.name} {{n}}`)
  const [hostPattern, setHostPattern] = useState(
    template.parameters.hostname ? `${template.parameters.hostname}-{{n}}` : '10.0.0.{{n}}',
  )
  const [startNum, setStartNum] = useState(1)
  const [count, setCount] = useState(3)
  const [zeroPad, setZeroPad] = useState(true)

  // Host list mode
  const [hostListText, setHostListText] = useState('')

  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [createdCount, setCreatedCount] = useState<number | null>(null)

  const treeQuery = useQuery({
    queryKey: ['admin-connection-tree', dataSource],
    queryFn: ({ signal }) => getConnectionTree(dataSource, signal),
  })

  const sharedCredsQuery = useQuery({
    queryKey: ['shared-credentials'],
    queryFn: fetchSharedCredentials,
    retry: false,
  })

  const compatibleCredentials = useMemo(
    () =>
      (sharedCredsQuery.data ?? []).filter((c) =>
        isCredentialCompatibleWithProtocol(c, template.protocol),
      ),
    [sharedCredsQuery.data, template.protocol],
  )

  const groupOptions = useMemo(
    () => (treeQuery.data ? flattenGroupOptions(treeQuery.data) : [{ id: 'ROOT', label: 'ROOT (Top level)' }]),
    [treeQuery.data],
  )

  const previewItems: GeneratedItem[] = useMemo(() => {
    if (mode === 'single') {
      return singleName.trim()
        ? [{ name: singleName.trim(), hostname: singleHost.trim(), port: port.trim(), username: username.trim() }]
        : []
    }
    if (mode === 'sequence') {
      const safeCount = Math.max(1, Math.min(50, Math.floor(count || 1)))
      const pad = zeroPad ? Math.max(2, String(startNum + safeCount - 1).length) : 0
      const list: GeneratedItem[] = []
      for (let i = 0; i < safeCount; i++) {
        const n = startNum + i
        list.push({
          name: applyPattern(namePattern, n, pad).trim() || `${template.name} ${n}`,
          hostname: applyPattern(hostPattern, n, pad).trim(),
          port: port.trim(),
          username: username.trim(),
        })
      }
      return list
    }
    // Host list mode: each line is either "hostname" or "Connection Name, hostname"
    return hostListText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 100)
      .map((line) => {
        const comma = line.indexOf(',')
        if (comma > 0) {
          return {
            name: line.slice(0, comma).trim(),
            hostname: line.slice(comma + 1).trim(),
            port: port.trim(),
            username: username.trim(),
          }
        }
        return {
          name: `${template.name} (${line})`,
          hostname: line,
          port: port.trim(),
          username: username.trim(),
        }
      })
  }, [mode, singleName, singleHost, namePattern, hostPattern, startNum, count, zeroPad, hostListText, port, username, template.name])

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault()
    if (!previewItems.length) {
      setError('Specify at least one connection to create.')
      return
    }
    setCreating(true)
    setError(null)
    try {
      const patches: PatchOperation[] = previewItems.map((item) => {
        const params: Record<string, string> = { ...template.parameters }
        if (item.hostname) params.hostname = item.hostname
        if (item.port) params.port = item.port
        if (selectedCredentialId) {
          delete params.username
          delete params.password
          delete params['private-key']
          delete params.passphrase
          if (template.protocol.trim().toLowerCase() === 'rdp') delete params.domain
          params[CREDENTIAL_SENTINEL_PARAM] = selectedCredentialId
        } else {
          if (item.username) params.username = item.username
          if (password) params.password = password
        }
        return {
          op: 'add',
          path: '/',
          value: {
            name: item.name,
            parentIdentifier: parentId,
            protocol: template.protocol,
            parameters: enforceDefaultRecording(params, template.protocol),
            attributes: template.attributes,
          },
        }
      })

      await patchConnections(dataSource, patches)
      await queryClient.invalidateQueries({ queryKey: ['admin-connection-tree'] })
      await queryClient.invalidateQueries({ queryKey: ['connection-trees'] })
      await queryClient.invalidateQueries({ queryKey: ['shared-credentials'] })
      await queryClient.invalidateQueries({ queryKey: ['credential-bindings'] })
      setCreatedCount(patches.length)
      onCreated?.(patches.length)
    } catch (err) {
      setError(err instanceof GuacamoleApiError ? err.message : 'Unable to create connections from template.')
    } finally {
      setCreating(false)
    }
  }

  const ds = encodeURIComponent(dataSource)

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm animate-[fade-in_150ms_ease-out]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="surface-float w-full max-w-2xl max-h-[90vh] flex flex-col ring-1 ring-white/10 animate-[rise-in_180ms_ease-out]">
        <div className="flex items-center justify-between gap-3 border-b hairline px-6 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-base font-semibold text-ink-50 truncate">
                Clone from “{template.name}”
              </h2>
              <ProtocolBadge protocol={template.protocol} />
            </div>
            <p className="mt-0.5 text-xs text-ink-400">
              Create one or multiple connections pre-configured with this template’s parameters.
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

        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {createdCount !== null ? (
            <div className="space-y-4 py-4 text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-avocado-900/80 text-avocado-300 ring-1 ring-avocado-500/40">
                <CheckIcon className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-base font-semibold text-ink-50">
                  Created {createdCount} {createdCount === 1 ? 'connection' : 'connections'}
                </h3>
                <p className="mt-1 text-xs text-ink-400">
                  All new connections are ready to use on the Home page and in Settings → Connections.
                </p>
              </div>
              <div className="flex items-center justify-center gap-2 pt-2">
                <Link
                  to={`/settings/${ds}/connections`}
                  onClick={onClose}
                  className="rounded-xl bg-avocado-500 px-4 py-2 text-xs font-semibold text-ink-950 hover:bg-avocado-400"
                >
                  View in Connections
                </Link>
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-xl bg-ink-800 px-4 py-2 text-xs font-medium text-ink-200 hover:bg-ink-700"
                >
                  Done
                </button>
              </div>
            </div>
          ) : (
            <form id="instantiate-template-form" onSubmit={handleCreate} className="space-y-5">
              {/* Mode selector */}
              <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-ink-950/70 p-1 ring-1 ring-white/7">
                {(
                  [
                    { id: 'single', label: 'Single connection' },
                    { id: 'sequence', label: 'Batch (numbered)' },
                    { id: 'list', label: 'Batch (host list)' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setMode(tab.id)}
                    className={clsx(
                      'rounded-lg px-3 py-1.5 text-xs font-medium transition-colors',
                      mode === tab.id
                        ? 'bg-ink-800 text-avocado-300 ring-1 ring-white/10'
                        : 'text-ink-400 hover:text-ink-200',
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {/* Target group */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="inst-group" className="block text-xs font-medium text-ink-300 mb-1.5">
                    Target location (group)
                  </label>
                  <select
                    id="inst-group"
                    value={parentId}
                    onChange={(e) => setParentId(e.target.value)}
                    className="field py-2 text-sm"
                  >
                    {groupOptions.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="inst-port" className="block text-xs font-medium text-ink-300 mb-1.5">
                    Port override
                  </label>
                  <input
                    id="inst-port"
                    type="text"
                    value={port}
                    onChange={(e) => setPort(e.target.value)}
                    placeholder="Default from template"
                    className="field py-2 text-sm font-mono"
                  />
                </div>
              </div>

              {mode === 'single' && (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="inst-name" className="block text-xs font-medium text-ink-300 mb-1.5">
                      Connection name
                    </label>
                    <input
                      id="inst-name"
                      type="text"
                      required
                      value={singleName}
                      onChange={(e) => setSingleName(e.target.value)}
                      className="field py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label htmlFor="inst-host" className="block text-xs font-medium text-ink-300 mb-1.5">
                      Hostname / IP
                    </label>
                    <input
                      id="inst-host"
                      type="text"
                      value={singleHost}
                      onChange={(e) => setSingleHost(e.target.value)}
                      placeholder="e.g. 10.0.1.20 or host.local"
                      className="field py-2 text-sm font-mono"
                    />
                  </div>
                </div>
              )}

              {mode === 'sequence' && (
                <div className="space-y-4 rounded-xl bg-ink-950/50 p-4 ring-1 ring-white/7">
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label htmlFor="seq-name" className="block text-xs font-medium text-ink-300 mb-1.5">
                        Name pattern (<code className="font-mono text-avocado-300">{'{{n}}'}</code>)
                      </label>
                      <input
                        id="seq-name"
                        type="text"
                        required
                        value={namePattern}
                        onChange={(e) => setNamePattern(e.target.value)}
                        className="field py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label htmlFor="seq-host" className="block text-xs font-medium text-ink-300 mb-1.5">
                        Hostname pattern (<code className="font-mono text-avocado-300">{'{{n}}'}</code>)
                      </label>
                      <input
                        id="seq-host"
                        type="text"
                        value={hostPattern}
                        onChange={(e) => setHostPattern(e.target.value)}
                        className="field py-2 text-sm font-mono"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-3 items-end">
                    <div>
                      <label htmlFor="seq-start" className="block text-xs font-medium text-ink-300 mb-1.5">
                        Start at
                      </label>
                      <input
                        id="seq-start"
                        type="number"
                        min={0}
                        value={startNum}
                        onChange={(e) => setStartNum(Number(e.target.value))}
                        className="field py-2 text-sm font-mono"
                      />
                    </div>
                    <div>
                      <label htmlFor="seq-count" className="block text-xs font-medium text-ink-300 mb-1.5">
                        Count (1–50)
                      </label>
                      <input
                        id="seq-count"
                        type="number"
                        min={1}
                        max={50}
                        value={count}
                        onChange={(e) => setCount(Number(e.target.value))}
                        className="field py-2 text-sm font-mono"
                      />
                    </div>
                    <label className="flex items-center gap-2 pb-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={zeroPad}
                        onChange={(e) => setZeroPad(e.target.checked)}
                        className="h-4 w-4 rounded accent-avocado-500"
                      />
                      <span className="text-xs text-ink-200">Zero-pad (01, 02…)</span>
                    </label>
                  </div>
                </div>
              )}

              {mode === 'list' && (
                <div>
                  <label htmlFor="list-hosts" className="block text-xs font-medium text-ink-300 mb-1.5">
                    Hosts (one per line — either <code className="font-mono text-ink-200">hostname</code> or{' '}
                    <code className="font-mono text-ink-200">Connection Name, hostname</code>)
                  </label>
                  <textarea
                    id="list-hosts"
                    rows={5}
                    value={hostListText}
                    onChange={(e) => setHostListText(e.target.value)}
                    placeholder={'Web 01, 10.0.1.11\nWeb 02, 10.0.1.12\n10.0.1.13'}
                    className="field font-mono text-xs resize-y"
                  />
                </div>
              )}

              {/* Shared credentials override */}
              <div className="space-y-3 rounded-xl bg-ink-950/50 p-4 ring-1 ring-white/7">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor="inst-shared-cred" className="text-xs font-medium text-ink-300 inline-flex items-center gap-1.5">
                    <KeyIcon className="w-3.5 h-3.5 text-avocado-400" />
                    Shared login account
                  </label>
                  <button
                    type="button"
                    onClick={() => setNewCredentialOpen(true)}
                    className="inline-flex items-center gap-1 rounded-lg bg-ink-900 px-2.5 py-1 text-[0.6875rem] font-medium text-avocado-300 ring-1 ring-inset ring-avocado-500/30 hover:bg-ink-800"
                  >
                    <PlusIcon className="w-3 h-3" />
                    New shared account
                  </button>
                </div>

                <select
                  id="inst-shared-cred"
                  value={selectedCredentialId}
                  onChange={(e) => setSelectedCredentialId(e.target.value)}
                  className="field py-2 text-sm"
                >
                  <option value="">None — use template or custom override below</option>
                  {compatibleCredentials.map((cred) => (
                    <option key={cred.id} value={cred.id}>
                      {cred.name} ({formatCredentialSummary(cred)})
                    </option>
                  ))}
                </select>

                {!selectedCredentialId && (
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 pt-1">
                    <div>
                      <label htmlFor="inst-user" className="block text-xs font-medium text-ink-300 mb-1.5">
                        Username (optional)
                      </label>
                      <input
                        id="inst-user"
                        type="text"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        placeholder="Inherited from template or prompt"
                        className="field py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label htmlFor="inst-pass" className="block text-xs font-medium text-ink-300 mb-1.5">
                        Password (optional)
                      </label>
                      <input
                        id="inst-pass"
                        type="password"
                        autoComplete="new-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Leave blank to prompt or inherit"
                        className="field py-2 text-sm"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Preview table for batch modes */}
              {mode !== 'single' && previewItems.length > 0 && (
                <div className="space-y-1.5">
                  <div className="eyebrow">Preview ({previewItems.length} connections)</div>
                  <div className="max-h-40 overflow-y-auto rounded-xl bg-ink-950/60 ring-1 ring-white/7">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b hairline bg-ink-900/60 text-ink-400">
                        <tr>
                          <th className="px-3 py-2 font-medium">Name</th>
                          <th className="px-3 py-2 font-medium">Hostname</th>
                          <th className="px-3 py-2 font-medium">Port</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y hairline">
                        {previewItems.slice(0, 10).map((item, idx) => (
                          <tr key={idx}>
                            <td className="px-3 py-1.5 text-ink-100">{item.name}</td>
                            <td className="px-3 py-1.5 font-mono text-ink-300">{item.hostname || '—'}</td>
                            <td className="px-3 py-1.5 font-mono text-ink-400">{item.port || 'default'}</td>
                          </tr>
                        ))}
                        {previewItems.length > 10 && (
                          <tr>
                            <td colSpan={3} className="px-3 py-1.5 text-center text-ink-500">
                              … and {previewItems.length - 10} more
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {error && (
                <div className="flex items-center gap-2 rounded-xl bg-danger-900/70 px-3.5 py-2.5 text-xs text-danger-400 ring-1 ring-danger-500/30">
                  <AlertTriangleIcon className="w-4 h-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}
            </form>
          )}
        </div>

        {createdCount === null && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t hairline bg-ink-950/50 px-6 py-3.5">
            <Link
              to={`/manage/${ds}/connections/new?template=${encodeURIComponent(template.id)}`}
              onClick={onClose}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-avocado-300 hover:text-avocado-200"
            >
              <ExternalLinkIcon className="w-3.5 h-3.5" />
              Open in full connection editor
            </Link>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl px-4 py-2 text-xs font-medium text-ink-300 hover:bg-ink-800"
              >
                Cancel
              </button>
              <button
                id="instantiate-submit-btn"
                type="submit"
                form="instantiate-template-form"
                disabled={creating || previewItems.length === 0}
                className="rounded-xl bg-avocado-500 px-5 py-2 text-xs font-semibold text-ink-950 hover:bg-avocado-400 disabled:opacity-40"
              >
                {creating
                  ? 'Creating…'
                  : `Create ${previewItems.length} ${previewItems.length === 1 ? 'connection' : 'connections'}`}
              </button>
            </div>
          </div>
        )}
      </div>

      {newCredentialOpen && (
        <CredentialEditorModal
          credential={null}
          restrictProtocol={template.protocol}
          onClose={() => setNewCredentialOpen(false)}
          onSaved={(saved) => setSelectedCredentialId(saved.id)}
        />
      )}
    </div>
  )
}
