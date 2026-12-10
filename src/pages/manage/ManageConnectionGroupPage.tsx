import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  createConnectionGroup,
  deleteConnectionGroup,
  getConnectionGroup,
  getConnectionGroupAttributes,
  getConnectionTree,
  updateConnectionGroup,
} from '../../api/endpoints'
import { GuacamoleApiError } from '../../api/http'
import type { ConnectionGroupType } from '../../api/types'
import { AppShell } from '../../components/AppShell'
import { AlertTriangleIcon, ArrowLeftIcon, TrashIcon } from '../../components/Icons'
import { SchemaForm } from '../../components/SchemaForm'
import { flattenGroupOptions } from '../../lib/adminHelpers'

export function ManageConnectionGroupPage() {
  const { dataSource = '', id } = useParams()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const isNew = !id || id === 'new'

  const [name, setName] = useState('')
  const [parentIdentifier, setParentIdentifier] = useState('ROOT')
  const [type, setType] = useState<ConnectionGroupType>('ORGANIZATIONAL')
  const [attributes, setAttributes] = useState<Record<string, string | null>>({})
  const [hydratedId, setHydratedId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const attrsQuery = useQuery({
    queryKey: ['schema-conn-group-attrs', dataSource],
    queryFn: () => getConnectionGroupAttributes(dataSource),
    staleTime: 60_000,
  })

  const treeQuery = useQuery({
    queryKey: ['admin-connection-tree', dataSource],
    queryFn: ({ signal }) => getConnectionTree(dataSource, signal),
  })

  const groupQuery = useQuery({
    queryKey: ['conn-group-detail', dataSource, id],
    queryFn: () => getConnectionGroup(dataSource, id!),
    enabled: !isNew && Boolean(id),
  })

  if (groupQuery.data && hydratedId !== id) {
    setHydratedId(id ?? null)
    setName(groupQuery.data.name)
    setParentIdentifier(groupQuery.data.parentIdentifier || 'ROOT')
    setType(groupQuery.data.type)
    setAttributes(groupQuery.data.attributes ?? {})
  }

  useEffect(() => {
    document.title = `${isNew ? 'New connection group' : name || 'Edit connection group'} · Guacamole`
  }, [isNew, name])

  const groupOptions = useMemo(
    () =>
      treeQuery.data
        ? flattenGroupOptions(treeQuery.data, isNew ? undefined : id)
        : [{ id: 'ROOT', label: 'ROOT (Top level)' }],
    [treeQuery.data, isNew, id],
  )

  const backHref = `/settings/${encodeURIComponent(dataSource)}/connections`

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim()) {
      setError('Group name is required.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      if (isNew) {
        await createConnectionGroup(dataSource, {
          name: name.trim(),
          parentIdentifier,
          type,
          attributes,
        })
      } else {
        await updateConnectionGroup(dataSource, {
          identifier: id!,
          name: name.trim(),
          parentIdentifier,
          type,
          attributes,
        })
      }
      await queryClient.invalidateQueries({ queryKey: ['admin-connection-tree'] })
      await queryClient.invalidateQueries({ queryKey: ['connection-trees'] })
      navigate(backHref)
    } catch (err) {
      setError(err instanceof GuacamoleApiError ? err.message : 'Unable to save connection group.')
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async () => {
    if (isNew || !id) return
    setDeleting(true)
    setError(null)
    try {
      await deleteConnectionGroup(dataSource, id)
      await queryClient.invalidateQueries({ queryKey: ['admin-connection-tree'] })
      await queryClient.invalidateQueries({ queryKey: ['connection-trees'] })
      navigate(backHref)
    } catch (err) {
      setError(err instanceof GuacamoleApiError ? err.message : 'Unable to delete connection group.')
      setDeleting(false)
    }
  }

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
                {isNew ? 'New connection group' : `Edit ${name || 'group'}`}
              </h1>
              <p className="text-xs text-ink-400 font-mono">{dataSource}</p>
            </div>
          </div>

          {!isNew && id && (
            !confirmDelete ? (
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
                  className="rounded-lg px-2 py-1 text-xs text-ink-300"
                >
                  Cancel
                </button>
              </div>
            )
          )}
        </div>

        <form onSubmit={handleSubmit} className="space-y-6">
          <section className="surface p-5 ring-1 ring-white/7 space-y-4">
            <h2 className="eyebrow">General</h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div>
                <label htmlFor="grp-name" className="block text-xs font-medium text-ink-300 mb-1.5">
                  Group name
                </label>
                <input
                  id="grp-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="field py-2 text-sm"
                />
              </div>

              <div>
                <label htmlFor="grp-parent" className="block text-xs font-medium text-ink-300 mb-1.5">
                  Parent group
                </label>
                <select
                  id="grp-parent"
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
                <label htmlFor="grp-type" className="block text-xs font-medium text-ink-300 mb-1.5">
                  Type
                </label>
                <select
                  id="grp-type"
                  value={type}
                  onChange={(e) => setType(e.target.value as ConnectionGroupType)}
                  className="field py-2 text-sm"
                >
                  <option value="ORGANIZATIONAL">Organizational (folder)</option>
                  <option value="BALANCING">Balancing (load-balanced pool)</option>
                </select>
              </div>
            </div>
          </section>

          {attrsQuery.data && attrsQuery.data.length > 0 && (
            <section className="surface p-5 ring-1 ring-white/7 space-y-4">
              <h2 className="eyebrow">Attributes</h2>
              <SchemaForm
                forms={attrsQuery.data}
                namespace="CONNECTION_GROUP_ATTRIBUTES"
                values={attributes}
                onChange={(k, v) => setAttributes((prev) => ({ ...prev, [k]: v }))}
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
              className="rounded-xl px-4 py-2 text-xs font-medium text-ink-300 hover:bg-ink-800"
            >
              Cancel
            </Link>
            <button
              type="submit"
              disabled={saving}
              className="rounded-xl bg-avocado-500 px-5 py-2 text-xs font-semibold text-ink-950 hover:bg-avocado-400 disabled:opacity-50"
            >
              {saving ? 'Saving…' : isNew ? 'Create group' : 'Save changes'}
            </button>
          </div>
        </form>
      </div>
    </AppShell>
  )
}
