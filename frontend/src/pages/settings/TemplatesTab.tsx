import { useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import clsx from 'clsx'
import type { Permissions } from '../../api/types'
import {
  AlertTriangleIcon,
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  EditIcon,
  LayersIcon,
  PlusIcon,
  SearchIcon,
  TrashIcon,
  UploadIcon,
} from '../../components/Icons'
import { InstantiateTemplateModal } from '../../components/InstantiateTemplateModal'
import { ProtocolBadge, ProtocolIcon } from '../../components/ProtocolBadge'
import { TemplateEditorModal } from '../../components/TemplateEditorModal'
import {
  deleteTemplate,
  duplicateTemplate,
  exportCustomTemplatesJson,
  importTemplatesJson,
  useConnectionTemplates,
  useTemplatesApiStatus,
  type ConnectionTemplate,
} from '../../lib/connectionTemplates'
import { protocolLabel } from '../../lib/format'

export function TemplatesTab({
  dataSource,
  permissions,
  canEditTemplates,
}: {
  dataSource: string
  permissions?: Permissions
  canEditTemplates?: boolean
}) {
  const templates = useConnectionTemplates()
  const apiConnected = useTemplatesApiStatus()
  const [search, setSearch] = useState('')
  const [protocolFilter, setProtocolFilter] = useState<string | null>(null)
  const [instantiating, setInstantiating] = useState<ConnectionTemplate | null>(null)
  const [editing, setEditing] = useState<{ open: boolean; template: ConnectionTemplate | null }>({
    open: false,
    template: null,
  })
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)
  const importInputRef = useRef<HTMLInputElement>(null)

  const sys = new Set(permissions?.systemPermissions ?? [])
  const canCreateConn = sys.has('ADMINISTER') || sys.has('CREATE_CONNECTION')
  const canEdit = canEditTemplates ?? canCreateConn

  const protocols = useMemo(
    () => Array.from(new Set(templates.map((t) => t.protocol.toLowerCase()))).sort(),
    [templates],
  )

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return templates.filter((t) => {
      if (protocolFilter && t.protocol.toLowerCase() !== protocolFilter) return false
      if (!q) return true
      return (
        t.name.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        t.protocol.toLowerCase().includes(q)
      )
    })
  }, [templates, search, protocolFilter])

  const customCount = templates.filter((t) => !t.builtIn).length

  const handleExport = () => {
    const json = exportCustomTemplatesJson()
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `guacamole-templates-${new Date().toISOString().slice(0, 10)}.json`
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
  }

  const handleImport = async (file: File) => {
    try {
      const text = await file.text()
      const count = await importTemplatesJson(text)
      setNotice({ type: 'ok', text: `Imported ${count} ${count === 1 ? 'template' : 'templates'}.` })
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to import templates.',
      })
    }
  }

  const ds = encodeURIComponent(dataSource)

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-1 items-center gap-3 max-w-xl">
          <div className="relative flex-1">
            <SearchIcon className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter templates…"
              className="field pl-9 py-2 text-sm"
            />
          </div>
          {apiConnected && (
            <span className="hidden sm:inline-flex items-center gap-1.5 shrink-0 rounded-full bg-avocado-900/70 px-2.5 py-1 text-[0.6875rem] font-medium text-avocado-300 ring-1 ring-avocado-600/40">
              <span className="h-1.5 w-1.5 rounded-full bg-avocado-400" />
              Shared (PostgreSQL)
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={importInputRef}
            type="file"
            accept=".json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) void handleImport(file)
              e.target.value = ''
            }}
          />
          {canEdit && (
            <>
              <button
                type="button"
                onClick={() => setEditing({ open: true, template: null })}
                className="inline-flex items-center gap-1.5 rounded-xl bg-avocado-500 px-3.5 py-2 text-xs font-semibold text-ink-950 hover:bg-avocado-400 transition-colors"
              >
                <PlusIcon className="w-3.5 h-3.5" />
                New template
              </button>
              <button
                type="button"
                onClick={() => importInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-ink-850 px-3 py-2 text-xs font-medium text-ink-200 ring-1 ring-white/8 hover:bg-ink-800"
              >
                <UploadIcon className="w-3.5 h-3.5 text-ink-400" />
                Import JSON
              </button>
            </>
          )}
          <button
            type="button"
            disabled={customCount === 0}
            onClick={handleExport}
            className="inline-flex items-center gap-1.5 rounded-xl bg-ink-850 px-3 py-2 text-xs font-medium text-ink-200 ring-1 ring-white/8 hover:bg-ink-800 disabled:opacity-40"
          >
            <DownloadIcon className="w-3.5 h-3.5 text-ink-400" />
            Export ({customCount})
          </button>
        </div>
      </div>

      {/* Protocol filter chips */}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => setProtocolFilter(null)}
          className={clsx(
            'rounded-lg px-2.5 py-1 text-xs font-medium transition-colors',
            protocolFilter === null
              ? 'bg-avocado-500/20 text-avocado-300 ring-1 ring-avocado-500/40'
              : 'bg-ink-850 text-ink-300 ring-1 ring-white/7 hover:bg-ink-800',
          )}
        >
          All ({templates.length})
        </button>
        {protocols.map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => setProtocolFilter((cur) => (cur === p ? null : p))}
            className={clsx(
              'rounded-lg px-2.5 py-1 text-xs font-medium transition-colors',
              protocolFilter === p
                ? 'bg-avocado-500/20 text-avocado-300 ring-1 ring-avocado-500/40'
                : 'bg-ink-850 text-ink-300 ring-1 ring-white/7 hover:bg-ink-800',
            )}
          >
            {protocolLabel(p)}
          </button>
        ))}
      </div>

      {notice && (
        <div
          className={clsx(
            'flex items-center justify-between gap-2 rounded-xl px-4 py-2.5 text-xs ring-1',
            notice.type === 'ok'
              ? 'bg-avocado-900/70 text-avocado-300 ring-avocado-600/40'
              : 'bg-danger-900/70 text-danger-400 ring-danger-500/30',
          )}
        >
          <span className="inline-flex items-center gap-2">
            {notice.type === 'ok' ? <CheckIcon className="w-4 h-4" /> : <AlertTriangleIcon className="w-4 h-4" />}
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

      {/* Template cards grid */}
      {filtered.length === 0 ? (
        <div className="surface px-6 py-12 text-center ring-1 ring-white/7">
          <LayersIcon className="mx-auto mb-3 w-7 h-7 text-ink-500" />
          <p className="text-sm font-medium text-ink-200">No templates match your filter</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {filtered.map((tpl) => {
            const paramSummary = Object.entries(tpl.parameters)
              .filter(([k]) => !/pass|secret|key|token/i.test(k))
              .slice(0, 5)
            return (
              <div
                key={tpl.id}
                className="surface flex flex-col justify-between p-5 ring-1 ring-white/7 hover:ring-white/14 transition-all"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-ink-800 text-avocado-300 ring-1 ring-white/8">
                        <ProtocolIcon protocol={tpl.protocol} className="w-4 h-4" />
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h3 className="truncate text-sm font-semibold text-ink-50">{tpl.name}</h3>
                          {tpl.builtIn && (
                            <span className="rounded bg-ink-800 px-1.5 py-0.5 text-[0.625rem] font-medium uppercase tracking-wider text-ink-400 ring-1 ring-white/8">
                              Preset
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-xs text-ink-400 line-clamp-2">
                          {tpl.description || 'Reusable connection template.'}
                        </p>
                      </div>
                    </div>
                    <ProtocolBadge protocol={tpl.protocol} />
                  </div>

                  {paramSummary.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {paramSummary.map(([k, v]) => (
                        <span
                          key={k}
                          className="rounded-md bg-ink-950/80 px-2 py-0.5 font-mono text-[0.6875rem] text-ink-300 ring-1 ring-white/6"
                        >
                          {k}={v}
                        </span>
                      ))}
                      {Object.keys(tpl.parameters).length > paramSummary.length && (
                        <span className="rounded-md bg-ink-950/60 px-2 py-0.5 text-[0.6875rem] text-ink-500">
                          +{Object.keys(tpl.parameters).length - paramSummary.length} more
                        </span>
                      )}
                    </div>
                  )}
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t hairline pt-3.5">
                  <div className="flex items-center gap-2">
                    {canCreateConn && (
                      <>
                        <button
                          type="button"
                          onClick={() => setInstantiating(tpl)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-avocado-500 px-3 py-1.5 text-xs font-semibold text-ink-950 hover:bg-avocado-400 transition-colors"
                        >
                          <CopyIcon className="w-3.5 h-3.5" />
                          Clone from template
                        </button>
                        <Link
                          to={`/manage/${ds}/connections/new?template=${encodeURIComponent(tpl.id)}`}
                          className="rounded-xl bg-ink-800 px-2.5 py-1.5 text-xs font-medium text-ink-200 ring-1 ring-white/8 hover:bg-ink-700"
                        >
                          Customize
                        </Link>
                      </>
                    )}
                  </div>

                  {canEdit && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        title="Duplicate template"
                        onClick={async () => {
                          try {
                            const copy = await duplicateTemplate(tpl)
                            setNotice({ type: 'ok', text: `Duplicated template as "${copy.name}".` })
                          } catch (err) {
                            setNotice({
                              type: 'err',
                              text: err instanceof Error ? err.message : 'Unable to duplicate template.',
                            })
                          }
                        }}
                        className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-100"
                      >
                        <CopyIcon className="w-3.5 h-3.5" />
                      </button>
                      {!tpl.builtIn && (
                        <>
                          <button
                            type="button"
                            title="Edit template"
                            onClick={() => setEditing({ open: true, template: tpl })}
                            className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-800 hover:text-avocado-300"
                          >
                            <EditIcon className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            title="Delete template"
                            onClick={async () => {
                              try {
                                await deleteTemplate(tpl.id)
                                setNotice({ type: 'ok', text: `Deleted template "${tpl.name}".` })
                              } catch (err) {
                                setNotice({
                                  type: 'err',
                                  text: err instanceof Error ? err.message : 'Unable to delete template.',
                                })
                              }
                            }}
                            className="rounded-lg p-1.5 text-ink-400 hover:bg-danger-900/70 hover:text-danger-400"
                          >
                            <TrashIcon className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {instantiating && (
        <InstantiateTemplateModal
          dataSource={dataSource}
          template={instantiating}
          onClose={() => setInstantiating(null)}
        />
      )}

      {editing.open && (
        <TemplateEditorModal
          dataSource={dataSource}
          template={editing.template}
          onClose={() => setEditing({ open: false, template: null })}
        />
      )}
    </div>
  )
}
