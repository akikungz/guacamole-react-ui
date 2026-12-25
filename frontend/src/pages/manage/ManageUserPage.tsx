import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  fetchCustomApiCapabilities,
  fetchRoles,
  fetchSubjectRoles,
  updateSubjectRoles,
} from '../../api/customApi'
import {
  createUser,
  deleteUser,
  getConnectionTree,
  getEntityPermissions,
  getParentUserGroups,
  getUser,
  getUserAttributes,
  getUserGroups,
  patchEntityPermissions,
  patchParentUserGroups,
  updateUser,
} from '../../api/endpoints'
import { GuacamoleApiError } from '../../api/http'
import { AppShell } from '../../components/AppShell'
import { AlertTriangleIcon, ArrowLeftIcon, CopyIcon, ShieldIcon, TrashIcon } from '../../components/Icons'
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

export function ManageUserPage() {
  const { dataSource = '', id } = useParams()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const isNew = !id || id === 'new'
  const cloneUser = isNew ? searchParams.get('clone') : null
  const sourceUser = isNew ? cloneUser : id

  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [disabled, setDisabled] = useState(false)
  const [attributes, setAttributes] = useState<Record<string, string | null>>({})
  const [initialPerms, setInitialPerms] = useState<PermissionSelection>(EMPTY_PERMS)
  const [perms, setPerms] = useState<PermissionSelection>(EMPTY_PERMS)
  const [initialGroups, setInitialGroups] = useState<Set<string>>(new Set())
  const [selectedGroups, setSelectedGroups] = useState<Set<string>>(new Set())
  const [selectedRoleIds, setSelectedRoleIds] = useState<Set<string>>(new Set())
  const [rolesHydratedKey, setRolesHydratedKey] = useState<string | null>(null)
  const [hydratedKey, setHydratedKey] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const attrsQuery = useQuery({
    queryKey: ['schema-user-attrs', dataSource],
    queryFn: () => getUserAttributes(dataSource),
    staleTime: 60_000,
  })

  const treeQuery = useQuery({
    queryKey: ['admin-connection-tree', dataSource],
    queryFn: ({ signal }) => getConnectionTree(dataSource, signal),
  })

  const allGroupsQuery = useQuery({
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
    queryKey: ['subject-roles', 'user', sourceUser],
    queryFn: () => fetchSubjectRoles('user', sourceUser!),
    enabled: canManageRoles && Boolean(sourceUser),
  })

  const detailQuery = useQuery({
    queryKey: ['user-detail', dataSource, sourceUser],
    queryFn: async () => {
      if (!sourceUser) return null
      const [user, entityPerms, parentGroups] = await Promise.all([
        getUser(dataSource, sourceUser),
        getEntityPermissions(dataSource, 'users', sourceUser).catch(() => undefined),
        getParentUserGroups(dataSource, 'users', sourceUser).catch(() => [] as string[]),
      ])
      return { user, entityPerms, parentGroups }
    },
    enabled: Boolean(sourceUser),
  })

  const loadKey = `${dataSource}:${sourceUser ?? 'new'}`
  if (detailQuery.data && hydratedKey !== loadKey) {
    setHydratedKey(loadKey)
    setUsername(cloneUser ? '' : detailQuery.data.user.username)
    setDisabled(Boolean(detailQuery.data.user.disabled))
    setAttributes(detailQuery.data.user.attributes ?? {})
    const sel = permissionsToSelection(detailQuery.data.entityPerms)
    setInitialPerms(cloneUser ? EMPTY_PERMS : sel)
    setPerms(sel)
    const grpSet = new Set(detailQuery.data.parentGroups)
    setInitialGroups(cloneUser ? new Set() : grpSet)
    setSelectedGroups(grpSet)
  }

  if (canManageRoles && subjectRolesQuery.data && rolesHydratedKey !== loadKey) {
    setRolesHydratedKey(loadKey)
    setSelectedRoleIds(new Set(subjectRolesQuery.data.roleIds))
  }

  useEffect(() => {
    document.title = `${isNew ? 'New user' : username || 'Edit user'} · Guacamole`
  }, [isNew, username])

  const backHref = `/settings/${encodeURIComponent(dataSource)}/users`

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    const trimmed = username.trim()
    if (!trimmed) {
      setError('Username is required.')
      return
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const payload = {
        username: trimmed,
        ...(password ? { password } : {}),
        disabled,
        attributes,
      }
      if (isNew) {
        await createUser(dataSource, payload)
      } else {
        await updateUser(dataSource, payload)
      }

      const permDelta = diffPermissions(
        canManageRoles
          ? { ...(isNew ? EMPTY_PERMS : initialPerms), system: new Set() }
          : isNew
            ? EMPTY_PERMS
            : initialPerms,
        canManageRoles ? { ...perms, system: new Set() } : perms,
      )
      const groupDelta = diffStringSet(isNew ? new Set() : initialGroups, selectedGroups)
      await Promise.all([
        patchEntityPermissions(dataSource, 'users', trimmed, permDelta.add, permDelta.remove),
        patchParentUserGroups(dataSource, 'users', trimmed, groupDelta.add, groupDelta.remove),
        ...(canManageRoles
          ? [updateSubjectRoles('user', trimmed, Array.from(selectedRoleIds))]
          : []),
      ])

      await queryClient.invalidateQueries({ queryKey: ['admin-users'] })
      await queryClient.invalidateQueries({ queryKey: ['user-detail'] })
      await queryClient.invalidateQueries({ queryKey: ['bastion-roles'] })
      await queryClient.invalidateQueries({ queryKey: ['subject-roles'] })
      await queryClient.invalidateQueries({ queryKey: ['custom-api-capabilities'] })
      await queryClient.invalidateQueries({ queryKey: ['effective-permissions'] })
      navigate(backHref)
    } catch (err) {
      setError(err instanceof GuacamoleApiError ? err.message : 'Unable to save user.')
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async () => {
    if (isNew || !id) return
    setDeleting(true)
    setError(null)
    try {
      await deleteUser(dataSource, id)
      await queryClient.invalidateQueries({ queryKey: ['admin-users'] })
      navigate(backHref)
    } catch (err) {
      setError(err instanceof GuacamoleApiError ? err.message : 'Unable to delete user.')
      setDeleting(false)
    }
  }

  const allGroups = Object.values(allGroupsQuery.data ?? {}).sort((a, b) =>
    a.identifier.localeCompare(b.identifier),
  )

  const ds = encodeURIComponent(dataSource)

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
                {isNew ? (cloneUser ? `Clone ${cloneUser}` : 'New user') : `Edit ${username || id}`}
              </h1>
              <p className="text-xs text-ink-400 font-mono">{dataSource}</p>
            </div>
          </div>

          {!isNew && id && (
            <div className="flex items-center gap-2">
              <Link
                to={`/manage/${ds}/users/new?clone=${encodeURIComponent(id)}`}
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
                    className="rounded-lg px-2 py-1 text-xs text-ink-300"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        <form onSubmit={handleSubmit} className="space-y-6">
          {/* Account & Credentials */}
          <section className="surface p-5 ring-1 ring-white/7 space-y-4">
            <h2 className="eyebrow">Account</h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div>
                <label htmlFor="user-name" className="block text-xs font-medium text-ink-300 mb-1.5">
                  Username
                </label>
                <input
                  id="user-name"
                  type="text"
                  required
                  disabled={!isNew}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="field py-2 text-sm font-mono disabled:opacity-60"
                />
              </div>
              <div>
                <label htmlFor="user-password" className="block text-xs font-medium text-ink-300 mb-1.5">
                  {isNew ? 'Password' : 'New password (leave blank to keep)'}
                </label>
                <input
                  id="user-password"
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="field py-2 text-sm"
                />
              </div>
              <div>
                <label htmlFor="user-password-confirm" className="block text-xs font-medium text-ink-300 mb-1.5">
                  Confirm password
                </label>
                <input
                  id="user-password-confirm"
                  type="password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="field py-2 text-sm"
                />
              </div>
            </div>

            <label className="inline-flex items-center gap-2.5 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={disabled}
                onChange={(e) => setDisabled(e.target.checked)}
                className="h-4 w-4 rounded accent-avocado-500"
              />
              <span className="text-xs font-medium text-ink-200">Login disabled</span>
            </label>
          </section>

          {/* Profile & Restrictions attributes */}
          {attrsQuery.data && attrsQuery.data.length > 0 && (
            <section className="surface p-5 ring-1 ring-white/7 space-y-4">
              <h2 className="eyebrow">Profile &amp; Restrictions</h2>
              <SchemaForm
                forms={attrsQuery.data}
                namespace="USER_ATTRIBUTES"
                values={attributes}
                onChange={(k, v) => setAttributes((prev) => ({ ...prev, [k]: v }))}
              />
            </section>
          )}

          {/* User Group memberships */}
          {allGroups.length > 0 && (
            <section className="surface p-5 ring-1 ring-white/7 space-y-3">
              <h2 className="eyebrow">Group memberships</h2>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {allGroups.map((g) => {
                  const checked = selectedGroups.has(g.identifier)
                  return (
                    <label
                      key={g.identifier}
                      className="flex items-center gap-2.5 rounded-xl bg-ink-950/60 px-3 py-2 ring-1 ring-white/7 cursor-pointer hover:ring-white/14"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {
                          setSelectedGroups((prev) => {
                            const next = new Set(prev)
                            if (next.has(g.identifier)) next.delete(g.identifier)
                            else next.add(g.identifier)
                            return next
                          })
                        }}
                        className="h-4 w-4 rounded accent-avocado-500"
                      />
                      <span className="truncate font-mono text-xs text-ink-100">{g.identifier}</span>
                    </label>
                  )
                })}
              </div>
            </section>
          )}

          {/* Unified Roles & System Permissions */}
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
                    <h2 className="eyebrow">Roles &amp; System Permissions (Direct Assignment)</h2>
                  </div>
                  <Link
                    to={`/settings/${ds}/roles`}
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
                    <span className="text-ink-500">None (standard user)</span>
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

          {/* Connection Access Permissions (System Permissions managed via Roles above) */}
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
              id="save-user-btn"
              type="submit"
              disabled={saving}
              className="rounded-xl bg-avocado-500 px-5 py-2 text-xs font-semibold text-ink-950 hover:bg-avocado-400 disabled:opacity-50"
            >
              {saving ? 'Saving…' : isNew ? 'Create user' : 'Save changes'}
            </button>
          </div>
        </form>
      </div>
    </AppShell>
  )
}
