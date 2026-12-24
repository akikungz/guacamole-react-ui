import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { getUsers } from '../../api/endpoints'
import type { Permissions } from '../../api/types'
import { CopyIcon, EditIcon, PlusIcon, SearchIcon, UserIcon } from '../../components/Icons'
import { formatRelative } from '../../lib/format'

export function UsersAdminTab({
  dataSource,
  permissions,
}: {
  dataSource: string
  permissions?: Permissions
}) {
  const [search, setSearch] = useState('')
  const query = useQuery({
    queryKey: ['admin-users', dataSource],
    queryFn: () => getUsers(dataSource),
  })

  const sys = new Set(permissions?.systemPermissions ?? [])
  const canCreate = sys.has('ADMINISTER') || sys.has('CREATE_USER')

  const users = useMemo(() => {
    const q = search.trim().toLowerCase()
    return Object.values(query.data ?? {})
      .filter((u) => {
        if (!q) return true
        return (
          u.username.toLowerCase().includes(q) ||
          (u.attributes?.['guac-full-name'] ?? '').toLowerCase().includes(q) ||
          (u.attributes?.['guac-organization'] ?? '').toLowerCase().includes(q)
        )
      })
      .sort((a, b) => a.username.localeCompare(b.username))
  }, [query.data, search])

  const ds = encodeURIComponent(dataSource)

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 max-w-md">
          <SearchIcon className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter users by username, name, organization…"
            className="field pl-9 py-2 text-sm"
          />
        </div>
        {canCreate && (
          <Link
            to={`/manage/${ds}/users/new`}
            className="inline-flex items-center gap-1.5 self-start sm:self-auto rounded-xl bg-avocado-500 px-3.5 py-2 text-xs font-semibold text-ink-950 hover:bg-avocado-400 transition-colors"
          >
            <PlusIcon className="w-3.5 h-3.5" />
            New user
          </Link>
        )}
      </div>

      {query.isLoading ? (
        <div className="surface p-6 ring-1 ring-white/7 space-y-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-10 rounded-lg bg-ink-800 animate-[pulse-soft_1.5s_ease-in-out_infinite]" />
          ))}
        </div>
      ) : users.length === 0 ? (
        <div className="surface px-6 py-12 text-center ring-1 ring-white/7">
          <UserIcon className="mx-auto mb-3 w-7 h-7 text-ink-500" />
          <p className="text-sm font-medium text-ink-200">No users match your filter</p>
        </div>
      ) : (
        <div className="surface overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b hairline bg-ink-900/45 text-[0.6875rem] uppercase tracking-wider text-ink-500">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Username</th>
                  <th className="px-4 py-2.5 font-semibold">Full Name</th>
                  <th className="px-4 py-2.5 font-semibold">Organization</th>
                  <th className="px-4 py-2.5 font-semibold">Last Active</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y hairline">
                {users.map((u) => (
                  <tr key={u.username} className="hover:bg-ink-800/45 transition-colors">
                    <td className="px-4 py-3">
                      <Link
                        to={`/manage/${ds}/users/${encodeURIComponent(u.username)}`}
                        className="inline-flex items-center gap-2 font-mono font-medium text-ink-100 hover:text-avocado-300"
                      >
                        <span>{u.username}</span>
                        {u.disabled && (
                          <span className="rounded bg-danger-900/80 px-1.5 py-0.5 font-sans text-[0.65rem] text-danger-400 ring-1 ring-danger-500/30">
                            Disabled
                          </span>
                        )}
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-ink-200">{u.attributes?.['guac-full-name'] || '—'}</td>
                    <td className="px-4 py-3 text-ink-400">{u.attributes?.['guac-organization'] || '—'}</td>
                    <td className="px-4 py-3 text-ink-400">
                      {u.lastActive ? formatRelative(u.lastActive) : 'Never'}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        {canCreate && (
                          <Link
                            to={`/manage/${ds}/users/new?clone=${encodeURIComponent(u.username)}`}
                            title="Clone user"
                            className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-100"
                          >
                            <CopyIcon className="w-3.5 h-3.5" />
                          </Link>
                        )}
                        <Link
                          to={`/manage/${ds}/users/${encodeURIComponent(u.username)}`}
                          title="Edit user"
                          className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-800 hover:text-avocado-300"
                        >
                          <EditIcon className="w-3.5 h-3.5" />
                        </Link>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}
