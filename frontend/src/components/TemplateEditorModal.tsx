import { useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getProtocols } from '../api/endpoints'
import {
  createTemplate,
  updateTemplate,
  type ConnectionTemplate,
} from '../lib/connectionTemplates'
import {
  filterSchemaForms,
  isAllowedProtocol,
  sanitizeProtocolParams,
  stripRecordingParams,
} from '../lib/connectionPolicy'
import { useSecurityPolicy } from '../lib/securityPolicy'
import { protocolLabel } from '../lib/format'
import { AlertTriangleIcon, XIcon } from './Icons'
import { SchemaForm } from './SchemaForm'

interface TemplateEditorModalProps {
  dataSource: string
  /** Existing custom template to edit, or null to create a brand-new template. */
  template: ConnectionTemplate | null
  onClose: () => void
}

export function TemplateEditorModal({ dataSource, template, onClose }: TemplateEditorModalProps) {
  const securityPolicy = useSecurityPolicy()
  const isEdit = Boolean(template && !template.builtIn)
  const [name, setName] = useState(template?.name ?? '')
  const [description, setDescription] = useState(template?.description ?? '')
  const [protocol, setProtocol] = useState(
    template?.protocol ?? securityPolicy.allowedProtocols[0] ?? 'ssh',
  )
  const [parameters, setParameters] = useState<Record<string, string>>(template?.parameters ?? {})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const protocolsQuery = useQuery({
    queryKey: ['schema-protocols', dataSource],
    queryFn: () => getProtocols(dataSource),
    staleTime: 60_000,
  })

  const protocols = protocolsQuery.data ?? {}
  const protocolKeys = Object.keys(protocols)
    .filter((p) => isAllowedProtocol(p, securityPolicy.allowedProtocols))
    .sort()
  const activeProto = protocols[protocol]

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return
    const cleanParams = sanitizeProtocolParams(protocol, stripRecordingParams(parameters))
    setSaving(true)
    setError(null)
    try {
      if (isEdit && template) {
        await updateTemplate(template.id, {
          name: name.trim(),
          description: description.trim(),
          protocol,
          parameters: cleanParams,
          attributes: template.attributes,
        })
      } else {
        await createTemplate({
          name: name.trim(),
          description: description.trim(),
          protocol,
          parameters: cleanParams,
        })
      }
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save template.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm animate-[fade-in_150ms_ease-out]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="surface-float w-full max-w-2xl max-h-[90vh] flex flex-col ring-1 ring-white/10 animate-[rise-in_180ms_ease-out]">
        <div className="flex items-center justify-between gap-2 border-b hairline px-6 py-4">
          <h2 className="text-base font-semibold text-ink-50">
            {isEdit ? `Edit template: ${template?.name}` : 'New connection template'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-700 hover:text-ink-100"
          >
            <XIcon className="w-4 h-4" />
          </button>
        </div>

        <form
          id="template-editor-form"
          onSubmit={handleSubmit}
          className="flex-1 overflow-y-auto p-6 space-y-5"
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label htmlFor="te-name" className="block text-xs font-medium text-ink-300 mb-1.5">
                Template name
              </label>
              <input
                id="te-name"
                type="text"
                required
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Ubuntu Dev Box (SSH)"
                className="field py-2 text-sm"
              />
            </div>

            <div>
              <label htmlFor="te-protocol" className="block text-xs font-medium text-ink-300 mb-1.5">
                Protocol
              </label>
              <select
                id="te-protocol"
                value={protocol}
                onChange={(e) => setProtocol(e.target.value)}
                className="field py-2 text-sm"
              >
                {(protocolKeys.length ? protocolKeys : [...securityPolicy.allowedProtocols]).map((p) => (
                  <option key={p} value={p}>
                    {protocolLabel(p)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="te-desc" className="block text-xs font-medium text-ink-300 mb-1.5">
              Description
            </label>
            <input
              id="te-desc"
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Short summary of what this template configures…"
              className="field py-2 text-sm"
            />
          </div>

          {activeProto && (
            <div className="space-y-3">
              <div className="eyebrow">{protocolLabel(protocol)} default parameters</div>
              <SchemaForm
                forms={filterSchemaForms(activeProto.connectionForms)}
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
            </div>
          )}

          {error && (
            <div className="flex items-center gap-2 rounded-xl bg-danger-900/70 px-3.5 py-2.5 text-xs text-danger-400 ring-1 ring-danger-500/30">
              <AlertTriangleIcon className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </form>

        <div className="flex justify-end gap-2 border-t hairline bg-ink-950/50 px-6 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl px-4 py-2 text-xs font-medium text-ink-300 hover:bg-ink-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            form="template-editor-form"
            disabled={saving}
            className="rounded-xl bg-avocado-500 px-5 py-2 text-xs font-semibold text-ink-950 hover:bg-avocado-400 disabled:opacity-50"
          >
            {saving ? 'Saving…' : isEdit ? 'Save template' : 'Create template'}
          </button>
        </div>
      </div>
    </div>
  )
}
