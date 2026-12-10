import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  createSharingProfile,
  deleteSharingProfile,
  getConnection,
  getProtocols,
  getSharingProfile,
  getSharingProfileAttributes,
  getSharingProfileParameters,
  updateSharingProfile,
} from '../../api/endpoints'
import { GuacamoleApiError } from '../../api/http'
import { AppShell } from '../../components/AppShell'
import { AlertTriangleIcon, ArrowLeftIcon, TrashIcon } from '../../components/Icons'
import { SchemaForm } from '../../components/SchemaForm'

export function ManageSharingProfilePage() {
  const { dataSource = '', id } = useParams()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const isNew = !id || id === 'new'
  const parentParam = searchParams.get('parent') ?? ''

  const [name, setName] = useState('')
  const [primaryConnectionId, setPrimaryConnectionId] = useState(parentParam)
  const [parameters, setParameters] = useState<Record<string, string>>({})
  const [attributes, setAttributes] = useState<Record<string, string | null>>({})
  const [hydratedId, setHydratedId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const profileQuery = useQuery({
    queryKey: ['sharing-profile-detail', dataSource, id],
    queryFn: async () => {
      const [profile, params] = await Promise.all([
        getSharingProfile(dataSource, id!),
        getSharingProfileParameters(dataSource, id!).catch(() => ({})),
      ])
      return { profile, params }
    },
    enabled: !isNew && Boolean(id),
  })

  if (profileQuery.data && hydratedId !== id) {
    setHydratedId(id ?? null)
    setName(profileQuery.data.profile.name)
    setPrimaryConnectionId(profileQuery.data.profile.primaryConnectionIdentifier)
    setParameters(profileQuery.data.params)
    setAttributes(profileQuery.data.profile.attributes ?? {})
  }

  const primaryConnQuery = useQuery({
    queryKey: ['connection-basic', dataSource, primaryConnectionId],
    queryFn: () => getConnection(dataSource, primaryConnectionId),
    enabled: Boolean(primaryConnectionId),
  })

  const protocolsQuery = useQuery({
    queryKey: ['schema-protocols', dataSource],
    queryFn: () => getProtocols(dataSource),
    staleTime: 60_000,
  })

  const attrsQuery = useQuery({
    queryKey: ['schema-sharing-attrs', dataSource],
    queryFn: () => getSharingProfileAttributes(dataSource),
    staleTime: 60_000,
  })

  useEffect(() => {
    document.title = `${isNew ? 'New sharing profile' : name || 'Edit sharing profile'} · Guacamole`
  }, [isNew, name])

  const protocolName = primaryConnQuery.data?.protocol
  const sharingForms = protocolName
    ? protocolsQuery.data?.[protocolName]?.sharingProfileForms ?? [
        {
          name: 'restrictions',
          fields: [{ name: 'read-only', type: 'BOOLEAN', options: ['true'] }],
        },
      ]
    : []

  const backHref = `/settings/${encodeURIComponent(dataSource)}/connections`

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim() || !primaryConnectionId) {
      setError('Name and primary connection are required.')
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
        await createSharingProfile(dataSource, {
          name: name.trim(),
          primaryConnectionIdentifier: primaryConnectionId,
          parameters: cleanParams,
          attributes,
        })
      } else {
        await updateSharingProfile(dataSource, {
          identifier: id!,
          name: name.trim(),
          primaryConnectionIdentifier: primaryConnectionId,
          parameters: cleanParams,
          attributes,
        })
      }
      await queryClient.invalidateQueries({ queryKey: ['admin-connection-tree'] })
      navigate(backHref)
    } catch (err) {
      setError(err instanceof GuacamoleApiError ? err.message : 'Unable to save sharing profile.')
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async () => {
    if (isNew || !id) return
    setDeleting(true)
    setError(null)
    try {
      await deleteSharingProfile(dataSource, id)
      await queryClient.invalidateQueries({ queryKey: ['admin-connection-tree'] })
      navigate(backHref)
    } catch (err) {
      setError(err instanceof GuacamoleApiError ? err.message : 'Unable to delete sharing profile.')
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
            >
              <ArrowLeftIcon className="w-4 h-4" />
            </Link>
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-ink-50">
                {isNew ? 'New sharing profile' : `Edit ${name || 'sharing profile'}`}
              </h1>
              <p className="text-xs text-ink-400">
                {primaryConnQuery.data ? `Primary connection: ${primaryConnQuery.data.name}` : dataSource}
              </p>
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
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="sp-name" className="block text-xs font-medium text-ink-300 mb-1.5">
                  Profile name
                </label>
                <input
                  id="sp-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Read-only view"
                  className="field py-2 text-sm"
                />
              </div>
              <div>
                <label htmlFor="sp-primary" className="block text-xs font-medium text-ink-300 mb-1.5">
                  Primary connection ID
                </label>
                <input
                  id="sp-primary"
                  type="text"
                  required
                  disabled={!isNew && Boolean(primaryConnectionId)}
                  value={primaryConnectionId}
                  onChange={(e) => setPrimaryConnectionId(e.target.value)}
                  className="field py-2 text-sm font-mono disabled:opacity-60"
                />
              </div>
            </div>
          </section>

          {sharingForms.length > 0 && (
            <section className="surface p-5 ring-1 ring-white/7 space-y-4">
              <h2 className="eyebrow">Sharing parameters</h2>
              <SchemaForm
                forms={sharingForms}
                namespace={`PROTOCOL_${(protocolName ?? 'SSH').toUpperCase()}`}
                values={parameters}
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

          {attrsQuery.data && attrsQuery.data.length > 0 && (
            <section className="surface p-5 ring-1 ring-white/7 space-y-4">
              <h2 className="eyebrow">Attributes</h2>
              <SchemaForm
                forms={attrsQuery.data}
                namespace="SHARING_PROFILE_ATTRIBUTES"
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
              {saving ? 'Saving…' : isNew ? 'Create sharing profile' : 'Save changes'}
            </button>
          </div>
        </form>
      </div>
    </AppShell>
  )
}
