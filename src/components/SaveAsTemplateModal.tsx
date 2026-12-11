import { useState, type FormEvent } from 'react'
import { createTemplate, stripSecretParams } from '../lib/connectionTemplates'
import { AlertTriangleIcon, CheckIcon, XIcon } from './Icons'
import { ProtocolBadge } from './ProtocolBadge'

interface SaveAsTemplateModalProps {
  defaultName: string
  protocol: string
  parameters: Record<string, string>
  attributes?: Record<string, string | null>
  onClose: () => void
  onSaved?: (templateName: string) => void
}

export function SaveAsTemplateModal({
  defaultName,
  protocol,
  parameters,
  attributes,
  onClose,
  onSaved,
}: SaveAsTemplateModalProps) {
  const [name, setName] = useState(`${defaultName} Template`)
  const [description, setDescription] = useState('')
  const [stripSecrets, setStripSecrets] = useState(true)
  const [stripHostname, setStripHostname] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return
    const nextParams = stripSecrets ? stripSecretParams(parameters) : { ...parameters }
    if (stripHostname) delete nextParams.hostname

    setSaving(true)
    setError(null)
    try {
      const created = await createTemplate({
        name: name.trim(),
        description: description.trim() || `Saved from ${defaultName}`,
        protocol,
        parameters: nextParams,
        attributes,
      })
      setSaved(true)
      onSaved?.(created.name)
      window.setTimeout(onClose, 850)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save template.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm animate-[fade-in_150ms_ease-out]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="surface-float w-full max-w-md p-6 ring-1 ring-white/10 animate-[rise-in_180ms_ease-out]">
        <div className="flex items-center justify-between gap-2 mb-4">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold text-ink-50">Save as template</h2>
            <ProtocolBadge protocol={protocol} />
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

        {saved ? (
          <div className="flex items-center gap-2.5 rounded-xl bg-avocado-900/70 px-4 py-3 text-sm text-avocado-300 ring-1 ring-avocado-600/40">
            <CheckIcon className="w-4 h-4 shrink-0" />
            Template saved to your library.
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="tpl-save-name" className="block text-xs font-medium text-ink-300 mb-1.5">
                Template name
              </label>
              <input
                id="tpl-save-name"
                type="text"
                required
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="field py-2 text-sm"
              />
            </div>

            <div>
              <label htmlFor="tpl-save-desc" className="block text-xs font-medium text-ink-300 mb-1.5">
                Description
              </label>
              <input
                id="tpl-save-desc"
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Optional notes on when to use this template…"
                className="field py-2 text-sm"
              />
            </div>

            <div className="space-y-2 pt-1">
              <label className="flex items-center gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={stripSecrets}
                  onChange={(e) => setStripSecrets(e.target.checked)}
                  className="h-4 w-4 rounded accent-avocado-500"
                />
                <span className="text-xs text-ink-200">
                  Exclude passwords, private keys, and tokens (recommended)
                </span>
              </label>
              <label className="flex items-center gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={stripHostname}
                  onChange={(e) => setStripHostname(e.target.checked)}
                  className="h-4 w-4 rounded accent-avocado-500"
                />
                <span className="text-xs text-ink-200">Clear hostname so each clone sets its own</span>
              </label>
            </div>

            {error && (
              <div className="flex items-center gap-2 rounded-xl bg-danger-900/70 px-3.5 py-2.5 text-xs text-danger-400 ring-1 ring-danger-500/30">
                <AlertTriangleIcon className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl px-4 py-2 text-xs font-medium text-ink-300 hover:bg-ink-700/70"
              >
                Cancel
              </button>
              <button
                id="confirm-save-template"
                type="submit"
                disabled={saving}
                className="rounded-xl bg-avocado-500 px-4 py-2 text-xs font-semibold text-ink-950 hover:bg-avocado-400 disabled:opacity-50"
              >
                {saving ? 'Saving…' : 'Save template'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
