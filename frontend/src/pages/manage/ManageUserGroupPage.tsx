import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  fetchCustomApiCapabilities,
  fetchRoles,
  fetchSubjectRoles,
  updateSubjectRoles,
} from '../../api/customApi'
import {
  createUserGroup,
  deleteUserGroup,
  getConnectionTree,
  getEntityPermissions,
  getMemberUserGroups,
  getMemberUsers,
  getParentUserGroups,
  getUserGroup,
  getUserGroupAttributes,
  getUserGroups,
  getUsers,
  patchEntityPermissions,
  patchMemberUserGroups,
  patchMemberUsers,
  patchParentUserGroups,
  updateUserGroup,
} from '../../api/endpoints'
import { GuacamoleApiError } from '../../api/http'
import { AppShell } from '../../components/AppShell'
import { AlertTriangleIcon, ArrowLeftIcon, ShieldIcon, TrashIcon } from '../../components/Icons'
import { PermissionsEditor, type PermissionSelection } from '../../components/PermissionsEditor'
import { SchemaForm } from '../../components/SchemaForm'
import { diffPermissions, diffStringSet, permissionsToSelection } from '../../lib/adminHelpers'
import {
  BASTION_PERMISSIONS,
  extractGuacSystemPermissions,
  hasPermission,
  isSystemPermissionId,
} from '../../lib/rbac'

const EMPTY_PERMS: PermissionSelection = {
  system: new Set(),
  connections: new Set(),
  connectionGroups: new Set(),
  sharingProfiles: new Set(),
}

export function ManageUserGroupPage() {
  const { dataSource = '', id } = useParams()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const isNew = !id || id === 'new'

  const [identifier, setIdentifier] = useState('')
  const [disabled, setDisabled] = useState(false)
  const [attributes, setAttributes] = useState<Record<string, string | null>>({})
  const [initialPerms, setInitialPerms] = useState<PermissionSelection>(EMPTY_PERMS)
  const [perms, setPerms] = useState<PermissionSelection>(EMPTY_PERMS)
  const [initialParentGroups, setInitialParentGroups] = useState<Set<string>>(new Set())
  const [parentGroups, setParentGroups] = useState<Set<string>>(new Set())
  const [initialMemberUsers, setInitialMemberUsers] = useState<Set<string>>(new Set())
  const [memberUsers, setMemberUsers] = useState<Set<string>>(new Set())
  const [initialMemberGroups, setInitialMemberGroups] = useState<Set<string>>(new Set())
  const [memberGroups, setMemberGroups] = useState<Set<string>>(new Set())
  const [selectedRoleIds, setSelectedRoleIds] = useState<Set<string>>(new Set())
  const [rolesHydratedId, setRolesHydratedId] = useState<string | null>(null)
  const [hydratedId, setHydratedId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const attrsQuery = useQuery({
    queryKey: ['schema-user-group-attrs', dataSource],
    queryFn: () => getUserGroupAttributes(dataSource),
    staleTime: 60_000,
  })

  const treeQuery = useQuery({
    queryKey: ['admin-connection-tree', dataSource],
    queryFn: ({ signal }) => getConnectionTree(dataSource, signal),
  })

  const usersQuery = useQuery({
    queryKey: ['admin-users', dataSource],
    queryFn: () => getUsers(dataSource),
  })

  const groupsQuery = useQuery({
    queryKey: ['admin-user-groups', dataSource],
    queryFn: () => getUserGroups(dataSource),
  })

  const capsQuery = useQuery({
    queryKey: ['custom-api-capabilities'],
    queryFn: fetchCustomApiCapabilities,
    staleTime: 30_000,
    retry: false,
  })
  const canManageRoles = hasPermission(capsQuery.data, BASTION_PERMISSIONS.ROLES_MANAGE)

  const rolesListQuery = useQuery({
    queryKey: ['bastion-roles'],
    queryFn: fetchRoles,
    enabled: canManageRoles,
    staleTime: 30_000,
  })

  const subjectRolesQuery = useQuery({
    queryKey: ['subject-roles', 'group', id],
    queryFn: () => fetchSubjectRoles('group', id!),
    enabled: canManageRoles && !isNew && Boolean(id),
  })

  const detailQuery = useQuery({
    queryKey: ['user-group-detail', dataSource, id],
    queryFn: async () => {
      const [group, entityPerms, parents, mUsers, mGroups] = await Promise.all([
        getUserGroup(dataSource, id!),
        getEntityPermissions(dataSource, 'userGroups', id!).catch(() => undefined),
        getParentUserGroups(dataSource, 'userGroups', id!).catch(() => [] as string[]),
        getMemberUsers(dataSource, id!).catch(() => [] as string[]),
        getMemberUserGroups(dataSource, id!).catch(() => [] as string[]),
      ])
      return { group, entityPerms, parents, mUsers, mGroups }
    },
    enabled: !isNew && Boolean(id),
  })

  if (detailQuery.data && hydratedId !== id) {
    setHydratedId(id ?? null)
    setIdentifier(detailQuery.data.group.identifier)
    setDisabled(Boolean(detailQuery.data.group.disabled))
    setAttributes(detailQuery.data.group.attributes ?? {})
    const sel = permissionsToSelection(detailQuery.data.entityPerms)
    setInitialPerms(sel)
    setPerms(sel)
    setInitialParentGroups(new Set(detailQuery.data.parents))
    setParentGroups(new Set(detailQuery.data.parents))
    setInitialMemberUsers(new Set(detailQuery.data.mUsers))
    setMemberUsers(new Set(detailQuery.data.mUsers))
    setInitialMemberGroups(new Set(detailQuery.data.mGroups))
    setMemberGroups(new Set(detailQuery.data.mGroups))
  }

  if (canManageRoles && subjectRolesQuery.data && id && rolesHydratedId !== id) {
    setRolesHydratedId(id)
    setSelectedRoleIds(new Set(subjectRolesQuery.data.roleIds))
  }

  useEffect(() => {
    document.title = `${isNew ? 'New user group' : identifier || 'Edit user group'} · Guacamole`
  }, [isNew, identifier])

  const backHref = `/settings/${encodeURIComponent(dataSource)}/userGroups`

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    const trimmed = identifier.trim()
    if (!trimmed) {
      setError('Group name is required.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const payload = { identifier: trimmed, disabled, attributes }
      if (isNew) await createUserGroup(dataSource, payload)
      else await updateUserGroup(dataSource, payload)

      const permDelta = diffPermissions(
        canManageRoles
          ? { ...(isNew ? EMPTY_PERMS : initialPerms), system: new Set() }
          : isNew
            ? EMPTY_PERMS
            : initialPerms,
        canManageRoles ? { ...perms, system: new Set() } : perms,
      )
      const parentDelta = diffStringSet(isNew ? new Set() : initialParentGroups, parentGroups)
      const userDelta = diffStringSet(isNew ? new Set() : initialMemberUsers, memberUsers)
      const childGrpDelta = diffStringSet(isNew ? new Set() : initialMemberGroups, memberGroups)

      await Promise.all([
        patchEntityPermissions(dataSource, 'userGroups', trimmed, permDelta.add, permDelta.remove),
        patchParentUserGroups(dataSource, 'userGroups', trimmed, parentDelta.add, parentDelta.remove),
        patchMemberUsers(dataSource, trimmed, userDelta.add, userDelta.remove),
        patchMemberUserGroups(dataSource, trimmed, childGrpDelta.add, childGrpDelta.remove),
        ...(canManageRoles
          ? [updateSubjectRoles('group', trimmed, Array.from(selectedRoleIds))]
          : []),
      ])

      await queryClient.invalidateQueries({ queryKey: ['admin-user-groups'] })
      await queryClient.invalidateQueries({ queryKey: ['user-group-detail'] })
      await queryClient.invalidateQueries({ queryKey: ['bastion-roles'] })
      await queryClient.invalidateQueries({ queryKey: ['subject-roles'] })
      await queryClient.invalidateQueries({ queryKey: ['custom-api-capabilities'] })
      await queryClient.invalidateQueries({ queryKey: ['effective-permissions'] })
      navigate(backHref)
    } catch (err) {
      setError(err instanceof GuacamoleApiError ? err.message : 'Unable to save user group.')
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async () => {
    if (isNew || !id) return
    setDeleting(true)
    setError(null)
    try {
      await deleteUserGroup(dataSource, id)
      await queryClient.invalidateQueries({ queryKey: ['admin-user-groups'] })
      navigate(backHref)
    } catch (err) {
      setError(err instanceof GuacamoleApiError ? err.message : 'Unable to delete user group.')
      setDeleting(false)
    }
  }

  const allUsers = Object.keys(usersQuery.data ?? {}).sort()
  const otherGroups = Object.keys(groupsQuery.data ?? {})
    .filter((g) => g !== identifier)
    .sort()

  const toggleItem = (
    setter: React.Dispatch<React.SetStateAction<Set<string>>>,
    value: string,
  ) => {
    setter((prev) => {
      const next = new Set(prev)
      if (next.has(value)) next.delete(value)
      else next.add(value)
      return next
    })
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
                {isNew ? 'New user group' : `Edit ${identifier || id}`}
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
            <h2 className="eyebrow">Group</h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 items-center">
              <div>
                <label htmlFor="ug-name" className="block text-xs font-medium text-ink-300 mb-1.5">
                  Group name
                </label>
                <input
                  id="ug-name"
                  type="text"
                  required
                  disabled={!isNew}
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  className="field py-2 text-sm font-mono disabled:opacity-60"
                />
              </div>
              <label className="inline-flex items-center gap-2.5 cursor-pointer pt-4 sm:pt-5">
                <input
                  type="checkbox"
                  checked={disabled}
                  onChange={(e) => setDisabled(e.target.checked)}
                  className="h-4 w-4 rounded accent-avocado-500"
                />
                <span className="text-xs font-medium text-ink-200">Group disabled</span>
              </label>
            </div>
          </section>

          {attrsQuery.data && attrsQuery.data.length > 0 && (
            <section className="surface p-5 ring-1 ring-white/7 space-y-4">
              <h2 className="eyebrow">Attributes</h2>
              <SchemaForm
                forms={attrsQuery.data}
                namespace="USER_GROUP_ATTRIBUTES"
                values={attributes}
                onChange={(k, v) => setAttributes((prev) => ({ ...prev, [k]: v }))}
              />
            </section>
          )}

          {/* Member users */}
          {allUsers.length > 0 && (
            <section className="surface p-5 ring-1 ring-white/7 space-y-3">
              <h2 className="eyebrow">Member users</h2>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {allUsers.map((u) => (
                  <label
                    key={u}
                    className="flex items-center gap-2.5 rounded-xl bg-ink-950/60 px-3 py-2 ring-1 ring-white/7 cursor-pointer hover:ring-white/14"
                  >
                    <input
                      type="checkbox"
                      checked={memberUsers.has(u)}
                      onChange={() => toggleItem(setMemberUsers, u)}
                      className="h-4 w-4 rounded accent-avocado-500"
                    />
                    <span className="truncate font-mono text-xs text-ink-100">{u}</span>
                  </label>
                ))}
              </div>
            </section>
          )}

          {/* Parent & Member user groups */}
          {otherGroups.length > 0 && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              <section className="surface p-5 ring-1 ring-white/7 space-y-3">
                <h2 className="eyebrow">Member groups</h2>
                <div className="space-y-1.5">
                  {otherGroups.map((g) => (
                    <label
                      key={g}
                      className="flex items-center gap-2.5 rounded-xl bg-ink-950/60 px-3 py-2 ring-1 ring-white/7 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={memberGroups.has(g)}
                        onChange={() => toggleItem(setMemberGroups, g)}
                        className="h-4 w-4 rounded accent-avocado-500"
                      />
                      <span className="truncate font-mono text-xs text-ink-100">{g}</span>
                    </label>
                  ))}
                </div>
              </section>

              <section className="surface p-5 ring-1 ring-white/7 space-y-3">
                <h2 className="eyebrow">Parent groups (inherits from)</h2>
                <div className="space-y-1.5">
                  {otherGroups.map((g) => (
                    <label
                      key={g}
                      className="flex items-center gap-2.5 rounded-xl bg-ink-950/60 px-3 py-2 ring-1 ring-white/7 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={parentGroups.has(g)}
                        onChange={() => toggleItem(setParentGroups, g)}
                        className="h-4 w-4 rounded accent-avocado-500"
                      />
                      <span className="truncate font-mono text-xs text-ink-100">{g}</span>
                    </label>
                  ))}
                </div>
              </section>
            </div>
          )}

          {canManageRoles && (rolesListQuery.data?.length ?? 0) > 0 && (() => {
            const allRoles = rolesListQuery.data ?? []
            const effectiveSysPerms = extractGuacSystemPermissions(
              allRoles
                .filter((r) => selectedRoleIds.has(r.id))
                .flatMap((r) => r.permissions),
            )
            const legacyDirectSys = Array.from(initialPerms.system).filter(
              (sp) => !effectiveSysPerms.includes(sp),
            )
            return (
              <section className="surface p-5 ring-1 ring-white/7 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ShieldIcon className="w-4 h-4 text-avocado-400" />
                    <h2 className="eyebrow">
                      Roles &amp; System Permissions (Inherited by Group Members)
                    </h2>
                  </div>
                  <Link
                    to={`/settings/${encodeURIComponent(dataSource)}/roles`}
                    className="text-[0.6875rem] font-medium text-avocado-400 hover:text-avocado-300"
                  >
                    Manage roles →
                  </Link>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {allRoles.map((role) => {
                    const checked = selectedRoleIds.has(role.id)
                    const hasSysPerm = role.permissions.some(isSystemPermissionId)
                    const canToggleRole =
                      Boolean(capsQuery.data?.isAdmin) ||
                      role.permissions.every((p) => hasPermission(capsQuery.data, p))
                    return (
                      <label
                        key={role.id}
                        title={
                          !canToggleRole
                            ? 'Contains permissions you do not hold.'
                            : undefined
                        }
                        className={`flex items-start gap-2.5 rounded-xl bg-ink-950/60 px-3 py-2.5 ring-1 ring-white/7 ${
                          canToggleRole
                            ? 'cursor-pointer hover:ring-white/14'
                            : 'opacity-50 cursor-not-allowed'
                        }`}
                      >
                        <input
                          type="checkbox"
                          disabled={!canToggleRole}
                          checked={checked}
                          onChange={() => {
                            setSelectedRoleIds((prev) => {
                              const next = new Set(prev)
                              if (next.has(role.id)) next.delete(role.id)
                              else next.add(role.id)
                              return next
                            })
                          }}
                          className="mt-0.5 h-4 w-4 rounded accent-avocado-500 disabled:opacity-50"
                        />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-xs font-medium text-ink-100">
                              {role.name}
                            </span>
                            {role.isSystem && (
                              <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[0.5625rem] font-semibold uppercase text-sky-300">
                                Built-in
                              </span>
                            )}
                            {hasSysPerm && (
                              <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[0.5625rem] font-semibold uppercase text-amber-300">
                                System
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 text-[0.65rem] text-ink-500">
                            {role.permissions.length} permission(s)
                          </div>
                        </div>
                      </label>
                    )
                  })}
                </div>
                <div className="flex flex-wrap items-center gap-1.5 border-t hairline pt-2.5 text-[0.6875rem]">
                  <span className="font-medium text-ink-400">Projected Guacamole system permissions:</span>
                  {effectiveSysPerms.length === 0 && legacyDirectSys.length === 0 ? (
                    <span className="text-ink-500">None</span>
                  ) : (
                    <>
                      {effectiveSysPerms.map((sp) => (
                        <code
                          key={sp}
                          className="rounded bg-amber-500/12 px-1.5 py-0.5 font-mono text-[0.625rem] text-amber-300 border border-amber-500/30"
                        >
                          {sp}
                        </code>
                      ))}
                      {legacyDirectSys.map((sp) => (
                        <code
                          key={`legacy-${sp}`}
                          title="Direct grant managed outside Custom RBAC"
                          className="rounded bg-ink-800 px-1.5 py-0.5 font-mono text-[0.625rem] text-ink-300 border border-dashed hairline"
                        >
                          {sp} (direct)
                        </code>
                      ))}
                    </>
                  )}
                </div>
              </section>
            )
          })()}

          <section className="surface p-5 ring-1 ring-white/7">
            <PermissionsEditor
              selection={perms}
              onChange={setPerms}
              connectionTree={treeQuery.data}
              hideSystemPermissions={canManageRoles}
            />
          </section>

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
