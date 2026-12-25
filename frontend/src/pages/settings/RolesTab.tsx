import { useMemo, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import {
  CustomApiError,
  createRole,
  deleteRole,
  fetchCustomApiCapabilities,
  fetchRoles,
  updateRole,
  updateRoleAssignments,
  type BastionRole,
} from '../../api/customApi'
import { getUserGroups, getUsers } from '../../api/endpoints'
import {
  AlertTriangleIcon,
  CheckIcon,
  CopyIcon,
  EditIcon,
  PlusIcon,
  RefreshIcon,
  ShieldIcon,
  TrashIcon,
  UsersIcon,
  XIcon,
} from '../../components/Icons'
import { MultiSelectCombobox } from '../../components/MultiSelectCombobox'
import {
  PERMISSION_CATALOG,
  groupPermissionsByCategory,
  hasPermission,
  isSystemPermissionId,
  permissionLabel,
} from '../../lib/rbac'

function slugifyName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
}

export function RolesTab({ dataSource }: { dataSource: string }) {
  const qc = useQueryClient()
  const [editorState, setEditorState] = useState<{
    mode: 'create' | 'edit' | 'clone'
    role?: BastionRole
  } | null>(null)
  const [assignRole, setAssignRole] = useState<BastionRole | null>(null)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  const rolesQuery = useQuery({
    queryKey: ['bastion-roles'],
    queryFn: fetchRoles,
  })

  const capsQuery = useQuery({
    queryKey: ['custom-api-capabilities'],
    queryFn: fetchCustomApiCapabilities,
    staleTime: 30_000,
    retry: false,
  })
  const callerCaps = capsQuery.data

  const deleteMut = useMutation({
    mutationFn: (id: string) => deleteRole(id),
    onSuccess: () => {
      setNotice({ ok: true, text: 'Custom role deleted.' })
      void qc.invalidateQueries({ queryKey: ['bastion-roles'] })
      void qc.invalidateQueries({ queryKey: ['custom-api-capabilities'] })
    },
    onError: (err) => {
      setNotice({
        ok: false,
        text: err instanceof CustomApiError ? err.message : 'Failed to delete role.',
      })
    },
  })

  const roles = rolesQuery.data ?? []
  const builtInCount = roles.filter((r) => r.isSystem).length
  const customCount = roles.filter((r) => !r.isSystem).length
  const totalAssignments = roles.reduce(
    (sum, r) => sum + r.assignedUsers.length + r.assignedGroups.length,
    0,
  )

  const handleDelete = (role: BastionRole) => {
    if (
      !window.confirm(
        `Delete custom role "${role.name}"? All assigned users and groups will immediately lose its permissions.`,
      )
    ) {
      return
    }
    deleteMut.mutate(role.id)
  }

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="surface p-4">
          <div className="text-[0.6875rem] font-semibold uppercase tracking-wider text-ink-500">
            Built-in System Roles
          </div>
          <div className="mt-1 text-2xl font-semibold text-ink-50">{builtInCount}</div>
          <p className="mt-0.5 text-xs text-ink-400">
            System Admin, Connection Admin, Auditor, SOC L1/L2, Vault, Security, Identity
          </p>
        </div>
        <div className="surface p-4">
          <div className="text-[0.6875rem] font-semibold uppercase tracking-wider text-ink-500">
            Custom Roles
          </div>
          <div className="mt-1 text-2xl font-semibold text-ink-50">{customCount}</div>
          <p className="mt-0.5 text-xs text-ink-400">
            Unified policies across {PERMISSION_CATALOG.length} system &amp; bastion permissions
          </p>
        </div>
        <div className="surface p-4">
          <div className="text-[0.6875rem] font-semibold uppercase tracking-wider text-ink-500">
            Total Assignments
          </div>
          <div className="mt-1 text-2xl font-semibold text-ink-50">{totalAssignments}</div>
          <p className="mt-0.5 text-xs text-ink-400">Users &amp; groups mapped across all roles</p>
        </div>
      </div>

      <div className="surface p-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-sm font-semibold text-ink-50">Enterprise Bastion Roles (RBAC)</h2>
          <p className="mt-0.5 text-xs text-ink-400">
            Create granular least-privilege roles independently of Apache Guacamole&apos;s built-in{' '}
            <code className="font-mono text-ink-300">ADMINISTER</code> flag, and assign them to users or IdP-synced groups.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void rolesQuery.refetch()}
            disabled={rolesQuery.isFetching}
            className="inline-flex items-center gap-1.5 rounded-lg bg-ink-850 px-3 py-2 text-xs font-medium text-ink-200 border hairline hover:bg-ink-800 disabled:opacity-40"
          >
            <RefreshIcon className={clsx('w-3.5 h-3.5', rolesQuery.isFetching && 'animate-spin')} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setEditorState({ mode: 'create' })}
            className="inline-flex items-center gap-1.5 rounded-lg bg-avocado-500 px-3.5 py-2 text-xs font-semibold text-ink-950 hover:bg-avocado-400 transition-colors"
          >
            <PlusIcon className="w-3.5 h-3.5" />
            Create Role
          </button>
        </div>
      </div>

      {notice && (
        <div
          role={notice.ok ? 'status' : 'alert'}
          className={clsx(
            'flex items-center justify-between gap-2 rounded-lg px-4 py-2.5 text-xs border',
            notice.ok
              ? 'bg-avocado-500/10 text-avocado-300 border-avocado-500/30'
              : 'bg-danger-900/40 text-danger-400 border-danger-500/30',
          )}
        >
          <div className="flex items-center gap-2">
            {notice.ok ? (
              <CheckIcon className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangleIcon className="w-4 h-4 shrink-0" />
            )}
            <span>{notice.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-ink-400 hover:text-ink-100"
          >
            <XIcon className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {rolesQuery.isError ? (
        <div role="alert" className="surface p-6 text-center border-danger-500/30">
          <AlertTriangleIcon className="mx-auto mb-2 w-6 h-6 text-danger-400" />
          <p className="text-sm font-medium text-danger-400">Failed to load Bastion roles</p>
          <p className="mt-1 text-xs text-ink-400">
            {rolesQuery.error instanceof Error ? rolesQuery.error.message : 'Unexpected error'}
          </p>
        </div>
      ) : rolesQuery.isLoading ? (
        <div className="surface p-6 space-y-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-16 rounded-md bg-ink-800 animate-[pulse-soft_1.5s_ease-in-out_infinite]" />
          ))}
        </div>
      ) : (
        <div className="space-y-3">
          {roles.map((role) => (
            <div key={role.id} className="surface p-5 space-y-3">
              <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <ShieldIcon className="w-4 h-4 text-avocado-400 shrink-0" />
                    <h3 className="text-sm font-semibold text-ink-50">{role.name}</h3>
                    <code className="rounded bg-ink-800 px-1.5 py-0.5 text-[0.6875rem] font-mono text-ink-300 border hairline">
                      {role.slug}
                    </code>
                    <span
                      className={clsx(
                        'rounded-full px-2 py-0.5 text-[0.625rem] font-semibold uppercase tracking-wide ring-1 ring-inset',
                        role.isSystem
                          ? 'bg-sky-500/15 text-sky-300 ring-sky-500/30'
                          : 'bg-avocado-500/15 text-avocado-300 ring-avocado-500/30',
                      )}
                    >
                      {role.isSystem ? 'Built-in' : 'Custom'}
                    </span>
                  </div>
                  {role.description && <p className="text-xs text-ink-400">{role.description}</p>}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setAssignRole(role)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-ink-850 px-3 py-1.5 text-xs font-medium text-ink-100 border hairline hover:bg-ink-800"
                  >
                    <UsersIcon className="w-3.5 h-3.5 text-ink-400" />
                    Assign ({role.assignedGroups.length}G / {role.assignedUsers.length}U)
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditorState({ mode: 'clone', role })}
                    title="Clone into a new custom role"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-ink-850 px-2.5 py-1.5 text-xs font-medium text-ink-200 border hairline hover:bg-ink-800"
                  >
                    <CopyIcon className="w-3.5 h-3.5 text-ink-400" />
                    Clone
                  </button>
                  {!role.isSystem && (
                    <>
                      <button
                        type="button"
                        onClick={() => setEditorState({ mode: 'edit', role })}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-ink-850 px-2.5 py-1.5 text-xs font-medium text-ink-200 border hairline hover:bg-ink-800"
                      >
                        <EditIcon className="w-3.5 h-3.5 text-ink-400" />
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(role)}
                        disabled={deleteMut.isPending}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-ink-850 px-2.5 py-1.5 text-xs font-medium text-danger-400 border hairline hover:bg-danger-900/40 disabled:opacity-40"
                      >
                        <TrashIcon className="w-3.5 h-3.5" />
                        Delete
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {role.permissions.map((perm) => (
                  <span
                    key={perm}
                    title={permissionLabel(perm)}
                    className={clsx(
                      'rounded-md px-2 py-0.5 text-[0.6875rem] font-mono border',
                      isSystemPermissionId(perm)
                        ? 'bg-amber-500/12 text-amber-300 border-amber-500/30'
                        : 'bg-ink-800/80 text-ink-300 hairline',
                    )}
                  >
                    {perm}
                  </span>
                ))}
              </div>

              {(role.assignedGroups.length > 0 || role.assignedUsers.length > 0) && (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-2 border-t hairline text-[0.6875rem] text-ink-400">
                  {role.assignedGroups.length > 0 && (
                    <span>
                      <strong className="text-ink-300">Groups:</strong>{' '}
                      {role.assignedGroups.join(', ')}
                    </span>
                  )}
                  {role.assignedUsers.length > 0 && (
                    <span>
                      <strong className="text-ink-300">Users:</strong>{' '}
                      {role.assignedUsers.join(', ')}
                    </span>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {editorState && (
        <RoleEditorModal
          mode={editorState.mode}
          role={editorState.role}
          callerCaps={callerCaps}
          onClose={() => setEditorState(null)}
          onSaved={(msg) => {
            setEditorState(null)
            setNotice({ ok: true, text: msg })
            void qc.invalidateQueries({ queryKey: ['bastion-roles'] })
            void qc.invalidateQueries({ queryKey: ['custom-api-capabilities'] })
            void qc.invalidateQueries({ queryKey: ['effective-permissions'] })
          }}
        />
      )}

      {assignRole && (
        <RoleAssignmentsModal
          dataSource={dataSource}
          role={assignRole}
          onClose={() => setAssignRole(null)}
          onSaved={(msg) => {
            setAssignRole(null)
            setNotice({ ok: true, text: msg })
            void qc.invalidateQueries({ queryKey: ['bastion-roles'] })
            void qc.invalidateQueries({ queryKey: ['custom-api-capabilities'] })
          }}
        />
      )}
    </div>
  )
}

function RoleEditorModal({
  mode,
  role,
  callerCaps,
  onClose,
  onSaved,
}: {
  mode: 'create' | 'edit' | 'clone'
  role?: BastionRole
  callerCaps?: import('../../api/customApi').CustomApiCapabilities
  onClose: () => void
  onSaved: (msg: string) => void
}) {
  const [name, setName] = useState(
    mode === 'clone' ? `${role?.name ?? ''} Copy` : role?.name ?? '',
  )
  const [slug, setSlug] = useState(
    mode === 'clone' ? `${role?.slug ?? ''}-copy` : role?.slug ?? '',
  )
  const [slugTouched, setSlugTouched] = useState(mode === 'edit')
  const [description, setDescription] = useState(role?.description ?? '')
  const [selectedPerms, setSelectedPerms] = useState<Set<string>>(
    () => new Set(role?.permissions ?? ['audit.read']),
  )
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const grouped = useMemo(() => groupPermissionsByCategory(PERMISSION_CATALOG), [])

  const togglePerm = (id: string) => {
    setSelectedPerms((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleCategory = (ids: string[], selectAll: boolean) => {
    setSelectedPerms((prev) => {
      const next = new Set(prev)
      for (const id of ids) {
        if (selectAll) next.add(id)
        else next.delete(id)
      }
      return next
    })
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (selectedPerms.size === 0) {
      setError('Select at least one permission.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const payload = {
        name: name.trim(),
        slug: slug.trim() || slugifyName(name),
        description: description.trim(),
        permissions: Array.from(selectedPerms),
      }
      if (mode === 'edit' && role) {
        await updateRole(role.id, payload)
        onSaved(`Updated role "${payload.name}".`)
      } else {
        await createRole(payload)
        onSaved(`Created role "${payload.name}".`)
      }
    } catch (err) {
      setError(err instanceof CustomApiError ? err.message : 'Failed to save role.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs">
      <div className="surface w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden shadow-2xl">
        <div className="flex items-center justify-between border-b hairline px-5 py-4">
          <div>
            <h3 className="text-base font-semibold text-ink-50">
              {mode === 'edit'
                ? `Edit Role: ${role?.name}`
                : mode === 'clone'
                  ? `Clone Role: ${role?.name}`
                  : 'Create Custom Role'}
            </h3>
            <p className="text-xs text-ink-400">
              Define a least-privilege permission bundle enforced server-side by the Bastion API.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-100"
          >
            <XIcon className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="overflow-y-auto px-5 py-4 space-y-4">
          {error && (
            <div role="alert" className="rounded-lg bg-danger-900/50 border border-danger-500/30 px-3 py-2 text-xs text-danger-400">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-ink-300 mb-1">Display Name</label>
              <input
                required
                value={name}
                onChange={(e) => {
                  const val = e.target.value
                  setName(val)
                  if (!slugTouched) setSlug(slugifyName(val))
                }}
                placeholder="Compliance Reviewer"
                className="field text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-ink-300 mb-1">Slug</label>
              <input
                required
                value={slug}
                onChange={(e) => {
                  setSlugTouched(true)
                  setSlug(e.target.value)
                }}
                placeholder="compliance-reviewer"
                className="field font-mono text-sm"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-ink-300 mb-1">Description</label>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Read-only audit access without CSV export rights."
              className="field text-sm"
            />
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-ink-400">
                Permissions ({selectedPerms.size} / {PERMISSION_CATALOG.length})
              </span>
            </div>

            {grouped.map(({ category, items }) => {
              const grantableIds = items
                .filter((i) => !callerCaps || hasPermission(callerCaps, i.id))
                .map((i) => i.id)
              const allChecked =
                grantableIds.length > 0 && grantableIds.every((id) => selectedPerms.has(id))
              return (
                <div key={category} className="rounded-lg border hairline bg-ink-900/50 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-ink-200">{category}</span>
                    {grantableIds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => toggleCategory(grantableIds, !allChecked)}
                        className="text-[0.6875rem] font-medium text-avocado-400 hover:text-avocado-300"
                      >
                        {allChecked ? 'Clear' : 'Select all'}
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {items.map((perm) => {
                      const canGrant = !callerCaps || hasPermission(callerCaps, perm.id)
                      const isSys = isSystemPermissionId(perm.id)
                      return (
                        <label
                          key={perm.id}
                          title={!canGrant ? 'You cannot grant a permission you do not hold.' : undefined}
                          className={clsx(
                            'flex items-start gap-2.5 rounded-lg border p-2.5 transition-colors',
                            !canGrant && 'opacity-50 cursor-not-allowed',
                            canGrant && 'cursor-pointer',
                            selectedPerms.has(perm.id)
                              ? isSys
                                ? 'border-amber-500/40 bg-amber-500/10'
                                : 'border-avocado-500/40 bg-avocado-500/10'
                              : 'hairline bg-ink-850/60 hover:bg-ink-800/70',
                          )}
                        >
                          <input
                            type="checkbox"
                            disabled={!canGrant}
                            checked={selectedPerms.has(perm.id)}
                            onChange={() => togglePerm(perm.id)}
                            className="mt-0.5 rounded border-ink-600 bg-ink-900 text-avocado-500 focus:ring-avocado-500 disabled:opacity-50"
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-ink-100">{perm.label}</div>
                            <div
                              className={clsx(
                                'font-mono text-[0.625rem]',
                                isSys ? 'text-amber-300/90' : 'text-avocado-400/90',
                              )}
                            >
                              {perm.id}
                            </div>
                            <div className="mt-0.5 text-[0.6875rem] leading-snug text-ink-400">
                              {perm.description}
                            </div>
                          </div>
                        </label>
                      )
                    })}
                  </div>
                </div>
              )
            })}
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t hairline">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg bg-ink-850 px-3.5 py-2 text-xs font-medium text-ink-200 border hairline hover:bg-ink-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-avocado-500 px-4 py-2 text-xs font-semibold text-ink-950 hover:bg-avocado-400 disabled:opacity-50"
            >
              {saving ? 'Saving…' : mode === 'edit' ? 'Save Changes' : 'Create Role'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

function RoleAssignmentsModal({
  dataSource,
  role,
  onClose,
  onSaved,
}: {
  dataSource: string
  role: BastionRole
  onClose: () => void
  onSaved: (msg: string) => void
}) {
  const [users, setUsers] = useState<string[]>(role.assignedUsers)
  const [groups, setGroups] = useState<string[]>(role.assignedGroups)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const usersQuery = useQuery({
    queryKey: ['role-assign-users', dataSource],
    queryFn: () => getUsers(dataSource),
    enabled: Boolean(dataSource),
    staleTime: 30_000,
  })

  const groupsQuery = useQuery({
    queryKey: ['role-assign-groups', dataSource],
    queryFn: () => getUserGroups(dataSource),
    enabled: Boolean(dataSource),
    staleTime: 30_000,
  })

  const userOptions = useMemo(
    () =>
      Object.values(usersQuery.data ?? {})
        .map((u) => ({
          value: u.username,
          label: u.username,
          meta: u.attributes?.disabled === 'true' ? 'disabled' : undefined,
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
          meta: g.attributes?.disabled === 'true' ? 'disabled' : undefined,
        }))
        .sort((a, b) => a.value.localeCompare(b.value)),
    [groupsQuery.data],
  )

  const handleSave = async (e: FormEvent) => {
    e.preventDefault()
    setSaving(true)
    setError(null)
    try {
      await updateRoleAssignments(role.id, { users, groups })
      onSaved(`Updated assignments for "${role.name}".`)
    } catch (err) {
      setError(err instanceof CustomApiError ? err.message : 'Failed to update role assignments.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs">
      <div className="surface w-full max-w-lg overflow-visible shadow-2xl">
        <div className="flex items-center justify-between border-b hairline px-5 py-4">
          <div>
            <h3 className="text-base font-semibold text-ink-50">Assign Role: {role.name}</h3>
            <p className="text-xs text-ink-400">
              Members of assigned groups (including nested &amp; IdP-synced groups) inherit these permissions automatically.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-100"
          >
            <XIcon className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="px-5 py-4 space-y-4">
          {error && (
            <div role="alert" className="rounded-lg bg-danger-900/50 border border-danger-500/30 px-3 py-2 text-xs text-danger-400">
              {error}
            </div>
          )}

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-ink-300">Assigned User Groups</label>
            <MultiSelectCombobox
              value={groups}
              onChange={setGroups}
              options={groupOptions}
              allowCustom
              placeholder={groupsQuery.isLoading ? 'Loading groups…' : 'Select or type user groups…'}
              emptyMessage="No groups found — type a group name and press Enter."
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-ink-300">Assigned Users (Direct)</label>
            <MultiSelectCombobox
              value={users}
              onChange={setUsers}
              options={userOptions}
              allowCustom
              placeholder={usersQuery.isLoading ? 'Loading users…' : 'Select or type usernames…'}
              emptyMessage="No users found — type a username and press Enter."
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t hairline">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg bg-ink-850 px-3.5 py-2 text-xs font-medium text-ink-200 border hairline hover:bg-ink-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-avocado-500 px-4 py-2 text-xs font-semibold text-ink-950 hover:bg-avocado-400 disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save Assignments'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
