import { useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  CREDENTIAL_SENTINEL_PARAM,
  fetchSharedCredentials,
  formatCredentialSummary,
  isCredentialCompatibleWithProtocol,
} from '../api/customApi'
import { getConnectionTree, patchConnections } from '../api/endpoints'
import { GuacamoleApiError } from '../api/http'
import type { Connection, ConnectionGroup, PatchOperation } from '../api/types'
import { AppShell } from '../components/AppShell'
import { enforceDefaultRecording, isAllowedProtocol } from '../lib/connectionPolicy'
import { useSecurityPolicy } from '../lib/securityPolicy'
import { AlertTriangleIcon, ArrowLeftIcon, CheckIcon, KeyIcon, UploadIcon } from '../components/Icons'
import { ProtocolBadge } from '../components/ProtocolBadge'

interface ImportedConnectionRow {
  name: string
  protocol: string
  group: string
  parameters: Record<string, string>
  attributes: Record<string, string | null>
  error?: string
}

type DuplicateMode = 'reject' | 'replace' | 'ignore'

/** RFC-4180 CSV parser supporting quoted commas & escaped quotes. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"'
        i++
      } else if (ch === '"') {
        inQuotes = false
      } else {
        field += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(field)
      field = ''
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(field)
      if (row.some((cell) => cell.trim() !== '')) rows.push(row)
      row = []
      field = ''
    } else {
      field += ch
    }
  }
  row.push(field)
  if (row.some((cell) => cell.trim() !== '')) rows.push(row)
  return rows
}

function parseImportFile(
  filename: string,
  content: string,
  allowedProtocols: readonly string[],
): ImportedConnectionRow[] {
  const allowedLabel = allowedProtocols.map((p) => p.toLowerCase()).join(', ')
  const lower = filename.toLowerCase()
  if (lower.endsWith('.json')) {
    const raw = JSON.parse(content) as unknown
    if (!Array.isArray(raw)) throw new Error('JSON file must contain an array of connection objects.')
    return raw.map((item: Record<string, unknown>) => ({
      name: String(item.name ?? '').trim(),
      protocol: String(item.protocol ?? '').trim().toLowerCase(),
      group: String(item.group ?? 'ROOT').trim() || 'ROOT',
      parameters: Object.fromEntries(
        Object.entries((item.parameters as Record<string, unknown>) ?? {}).map(([k, v]) => [k, String(v ?? '')]),
      ),
      attributes: Object.fromEntries(
        Object.entries((item.attributes as Record<string, unknown>) ?? {}).map(([k, v]) => [
          k,
          v == null ? null : String(v),
        ]),
      ),
      error: !item.name || !item.protocol
        ? 'Missing required name or protocol.'
        : !isAllowedProtocol(String(item.protocol), allowedProtocols)
          ? `Protocol "${String(item.protocol)}" is disabled. Allowed: ${allowedLabel}.`
          : undefined,
    }))
  }

  // CSV format matching official Guacamole import:
  // name,protocol,group,<param1>,<param2>,...  (attributes prefixed with "attributes." or parameter names directly)
  const rows = parseCsv(content)
  if (rows.length < 2) throw new Error('CSV file must include a header row and at least one connection row.')
  const headers = rows[0].map((h) => h.trim())
  const nameIdx = headers.findIndex((h) => h.toLowerCase() === 'name')
  const protoIdx = headers.findIndex((h) => h.toLowerCase() === 'protocol')
  const groupIdx = headers.findIndex((h) => h.toLowerCase() === 'group')
  if (nameIdx === -1 || protoIdx === -1) {
    throw new Error('CSV header must include at least "name" and "protocol" columns.')
  }

  return rows.slice(1).map((cols) => {
    const name = (cols[nameIdx] ?? '').trim()
    const protocol = (cols[protoIdx] ?? '').trim().toLowerCase()
    const group = (groupIdx >= 0 ? cols[groupIdx] : 'ROOT')?.trim() || 'ROOT'
    const parameters: Record<string, string> = {}
    const attributes: Record<string, string | null> = {}

    headers.forEach((h, i) => {
      if (i === nameIdx || i === protoIdx || i === groupIdx) return
      const val = (cols[i] ?? '').trim()
      if (!val) return
      if (h.startsWith('attributes.')) attributes[h.slice('attributes.'.length)] = val
      else if (h.startsWith('parameters.')) parameters[h.slice('parameters.'.length)] = val
      else parameters[h] = val
    })

    return {
      name,
      protocol,
      group,
      parameters,
      attributes,
      error: !name || !protocol
        ? 'Missing required name or protocol.'
        : !isAllowedProtocol(protocol, allowedProtocols)
          ? `Protocol "${protocol}" is disabled. Allowed: ${allowedLabel}.`
          : undefined,
    }
  })
}

function indexTree(root: ConnectionGroup) {
  const groupPathToId = new Map<string, string>([
    ['ROOT', 'ROOT'],
    ['/', 'ROOT'],
    ['', 'ROOT'],
  ])
  const existingByGroupAndName = new Map<string, Connection>()

  const walk = (g: ConnectionGroup, pathPrefix: string) => {
    const currentPath = pathPrefix ? `${pathPrefix}/${g.name}` : g.identifier === 'ROOT' ? '' : g.name
    if (g.identifier !== 'ROOT') {
      groupPathToId.set(currentPath, g.identifier)
      groupPathToId.set(`/${currentPath}`, g.identifier)
      groupPathToId.set(g.identifier, g.identifier)
    }
    for (const c of g.childConnections ?? []) {
      existingByGroupAndName.set(`${g.identifier}\0${c.name}`, c)
    }
    for (const child of g.childConnectionGroups ?? []) walk(child, currentPath)
  }
  walk(root, '')
  return { groupPathToId, existingByGroupAndName }
}

export function ImportConnectionsPage() {
  const { dataSource = '' } = useParams()
  const queryClient = useQueryClient()
  const securityPolicy = useSecurityPolicy()
  const inputRef = useRef<HTMLInputElement>(null)

  const [filename, setFilename] = useState<string | null>(null)
  const [rows, setRows] = useState<ImportedConnectionRow[]>([])
  const [duplicateMode, setDuplicateMode] = useState<DuplicateMode>('reject')
  const [selectedCredentialId, setSelectedCredentialId] = useState('')
  const [parseError, setParseError] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)
  const [resultMsg, setResultMsg] = useState<string | null>(null)
  const [importError, setImportError] = useState<string | null>(null)

  const treeQuery = useQuery({
    queryKey: ['admin-connection-tree', dataSource],
    queryFn: ({ signal }) => getConnectionTree(dataSource, signal),
  })

  const sharedCredsQuery = useQuery({
    queryKey: ['shared-credentials'],
    queryFn: fetchSharedCredentials,
    retry: false,
  })
  const sharedCredentials = sharedCredsQuery.data ?? []

  useEffect(() => {
    document.title = 'Import connections · Guacamole'
  }, [])

  const handleFile = async (file: File) => {
    setFilename(file.name)
    setParseError(null)
    setResultMsg(null)
    setImportError(null)
    try {
      const text = await file.text()
      setRows(parseImportFile(file.name, text, securityPolicy.allowedProtocols))
    } catch (err) {
      setRows([])
      setParseError(err instanceof Error ? err.message : 'Unable to parse file.')
    }
  }

  const handleImport = async () => {
    if (!rows.length || !treeQuery.data) return
    setImporting(true)
    setImportError(null)
    setResultMsg(null)
    try {
      const { groupPathToId, existingByGroupAndName } = indexTree(treeQuery.data)
      const patches: PatchOperation[] = []
      let skipped = 0

      const selectedCred = selectedCredentialId
        ? sharedCredentials.find((c) => c.id === selectedCredentialId) ?? null
        : null

      for (const row of rows) {
        if (row.error) throw new Error(`Row "${row.name || '(unnamed)'}": ${row.error}`)
        const parentId = groupPathToId.get(row.group) ?? 'ROOT'
        const existing = existingByGroupAndName.get(`${parentId}\0${row.name}`)

        const rowParams: Record<string, string> = { ...row.parameters }
        if (row.protocol === 'ssh' && !rowParams['terminal-type']) {
          rowParams['terminal-type'] = 'xterm-256color'
        }
        if (
          selectedCred &&
          isCredentialCompatibleWithProtocol(selectedCred, row.protocol) &&
          !rowParams.password &&
          !rowParams['private-key'] &&
          !rowParams[CREDENTIAL_SENTINEL_PARAM]
        ) {
          delete rowParams.username
          if (row.protocol === 'rdp') delete rowParams.domain
          rowParams[CREDENTIAL_SENTINEL_PARAM] = selectedCred.id
        }

        if (existing) {
          if (duplicateMode === 'ignore') {
            skipped += 1
            continue
          }
          if (duplicateMode === 'reject') {
            throw new Error(`Connection "${row.name}" already exists in group "${row.group}".`)
          }
          patches.push({
            op: 'replace',
            path: `/${existing.identifier}`,
            value: {
              identifier: existing.identifier,
              name: row.name,
              parentIdentifier: parentId,
              protocol: row.protocol,
              parameters: enforceDefaultRecording(rowParams, row.protocol),
              attributes: row.attributes,
            },
          })
        } else {
          patches.push({
            op: 'add',
            path: '/',
            value: {
              name: row.name,
              parentIdentifier: parentId,
              protocol: row.protocol,
              parameters: enforceDefaultRecording(rowParams, row.protocol),
              attributes: row.attributes,
            },
          })
        }
      }

      if (patches.length > 0) {
        await patchConnections(dataSource, patches)
      }
      await queryClient.invalidateQueries({ queryKey: ['admin-connection-tree'] })
      await queryClient.invalidateQueries({ queryKey: ['connection-trees'] })
      await queryClient.invalidateQueries({ queryKey: ['shared-credentials'] })
      await queryClient.invalidateQueries({ queryKey: ['credential-bindings'] })
      setResultMsg(
        `Imported ${patches.length} ${patches.length === 1 ? 'connection' : 'connections'}` +
          (skipped ? ` (${skipped} skipped)` : '') +
          '.',
      )
    } catch (err) {
      setImportError(err instanceof GuacamoleApiError ? err.message : (err as Error).message)
    } finally {
      setImporting(false)
    }
  }

  const backHref = `/settings/${encodeURIComponent(dataSource)}/connections`

  return (
    <AppShell>
      <div className="space-y-6 animate-[fade-in_200ms_ease-out]">
        <div className="flex items-center gap-3">
          <Link
            to={backHref}
            className="rounded-xl bg-ink-850 p-2 text-ink-300 ring-1 ring-white/8 hover:bg-ink-800 hover:text-ink-50"
          >
            <ArrowLeftIcon className="w-4 h-4" />
          </Link>
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-ink-50">Import connections</h1>
            <p className="text-xs text-ink-400">
              Bulk-create or update connections in <span className="font-mono text-ink-200">{dataSource}</span> from CSV or JSON.
            </p>
          </div>
        </div>

        <div className="surface p-6 ring-1 ring-white/7 space-y-5">
          <input
            ref={inputRef}
            type="file"
            accept=".csv,.json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) void handleFile(file)
              e.target.value = ''
            }}
          />

          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault()
              const file = e.dataTransfer.files?.[0]
              if (file) void handleFile(file)
            }}
            className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-ink-600 bg-ink-950/60 px-6 py-10 text-center"
          >
            <UploadIcon className="w-8 h-8 text-avocado-400 mb-3" />
            <p className="text-sm font-medium text-ink-100">
              {filename ? `Selected: ${filename}` : 'Drop a CSV or JSON file here'}
            </p>
            <p className="mt-1 text-xs text-ink-400">
              CSV columns: <code className="font-mono text-ink-300">name,protocol,group,hostname,port,username,...</code>
            </p>
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              className="mt-4 rounded-xl bg-ink-800 px-4 py-2 text-xs font-medium text-ink-100 ring-1 ring-white/10 hover:bg-ink-700"
            >
              Browse files
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-4 text-xs">
              <div className="flex items-center gap-2">
                <label htmlFor="import-dup-mode" className="text-ink-400">
                  If connection already exists:
                </label>
                <select
                  id="import-dup-mode"
                  value={duplicateMode}
                  onChange={(e) => setDuplicateMode(e.target.value as DuplicateMode)}
                  className="field py-1.5 text-xs w-auto"
                >
                  <option value="reject">Reject import</option>
                  <option value="replace">Replace existing</option>
                  <option value="ignore">Skip duplicates</option>
                </select>
              </div>

              {sharedCredentials.length > 0 && (
                <div className="flex items-center gap-2">
                  <label htmlFor="import-shared-cred" className="text-ink-400 inline-flex items-center gap-1">
                    <KeyIcon className="w-3.5 h-3.5 text-avocado-400" />
                    Shared account:
                  </label>
                  <select
                    id="import-shared-cred"
                    value={selectedCredentialId}
                    onChange={(e) => setSelectedCredentialId(e.target.value)}
                    className="field py-1.5 text-xs w-auto"
                  >
                    <option value="">None (use file credentials)</option>
                    {sharedCredentials.map((cred) => (
                      <option key={cred.id} value={cred.id}>
                        {cred.name} ({formatCredentialSummary(cred)})
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <button
              type="button"
              disabled={!rows.length || importing || rows.some((r) => Boolean(r.error))}
              onClick={() => void handleImport()}
              className="rounded-xl bg-avocado-500 px-5 py-2 text-xs font-semibold text-ink-950 hover:bg-avocado-400 disabled:opacity-40"
            >
              {importing ? 'Importing…' : `Import ${rows.length} connections`}
            </button>
          </div>

          {parseError && (
            <div className="flex items-center gap-2 rounded-xl bg-danger-900/70 px-4 py-3 text-xs text-danger-400 ring-1 ring-danger-500/30">
              <AlertTriangleIcon className="w-4 h-4 shrink-0" />
              <span>{parseError}</span>
            </div>
          )}

          {importError && (
            <div className="flex items-center gap-2 rounded-xl bg-danger-900/70 px-4 py-3 text-xs text-danger-400 ring-1 ring-danger-500/30">
              <AlertTriangleIcon className="w-4 h-4 shrink-0" />
              <span>{importError}</span>
            </div>
          )}

          {resultMsg && (
            <div className="flex items-center justify-between rounded-xl bg-avocado-900/70 px-4 py-3 text-xs text-avocado-300 ring-1 ring-avocado-600/40">
              <span className="inline-flex items-center gap-2">
                <CheckIcon className="w-4 h-4" />
                {resultMsg}
              </span>
              <Link to={backHref} className="font-semibold underline">
                View connections →
              </Link>
            </div>
          )}

          {rows.length > 0 && (
            <div className="overflow-x-auto rounded-xl bg-ink-950/60 ring-1 ring-white/7">
              <table className="w-full text-left text-xs">
                <thead className="border-b hairline bg-ink-900/60 text-ink-400">
                  <tr>
                    <th className="px-3.5 py-2.5 font-medium">Name</th>
                    <th className="px-3.5 py-2.5 font-medium">Protocol</th>
                    <th className="px-3.5 py-2.5 font-medium">Group</th>
                    <th className="px-3.5 py-2.5 font-medium">Parameters</th>
                    <th className="px-3.5 py-2.5 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y hairline">
                  {rows.map((r, i) => (
                    <tr key={i}>
                      <td className="px-3.5 py-2 font-medium text-ink-100">{r.name || '—'}</td>
                      <td className="px-3.5 py-2">
                        <ProtocolBadge protocol={r.protocol} />
                      </td>
                      <td className="px-3.5 py-2 font-mono text-ink-300">{r.group}</td>
                      <td className="px-3.5 py-2 font-mono text-ink-400 max-w-xs truncate">
                        {Object.entries(r.parameters)
                          .map(([k, v]) => `${k}=${/pass|key|secret/i.test(k) ? '••••' : v}`)
                          .join(', ') || '—'}
                      </td>
                      <td className="px-3.5 py-2">
                        {r.error ? (
                          <span className="text-danger-400">{r.error}</span>
                        ) : (
                          <span className="text-avocado-300">Ready</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </AppShell>
  )
}
