import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { getUserGroups } from '../../api/endpoints'
import type { Permissions } from '../../api/types'
import { EditIcon, PlusIcon, SearchIcon, UsersIcon } from '../../components/Icons'

export function UserGroupsAdminTab({
  dataSource,
  permissions,
}: {
  dataSource: string
  permissions?: Permissions
}) {
  const [search, setSearch] = useState('')
  const query = useQuery({
    queryKey: ['admin-user-groups', dataSource],
    queryFn: () => getUserGroups(dataSource),
  })

  const sys = new Set(permissions?.systemPermissions ?? [])
  const canCreate = sys.has('ADMINISTER') || sys.has('CREATE_USER_GROUP')

  const groups = useMemo(() => {
    const q = search.trim().toLowerCase()
    return Object.values(query.data ?? {})
      .filter((g) => !q || g.identifier.toLowerCase().includes(q))
      .sort((a, b) => a.identifier.localeCompare(b.identifier))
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
            placeholder="Filter user groups…"
            className="field pl-9 py-2 text-sm"
          />
        </div>
        {canCreate && (
          <Link
            to={`/manage/${ds}/userGroups/new`}
            className="inline-flex items-center gap-1.5 self-start sm:self-auto rounded-xl bg-avocado-500 px-3.5 py-2 text-xs font-semibold text-ink-950 hover:bg-avocado-400 transition-colors"
          >
            <PlusIcon className="w-3.5 h-3.5" />
            New group
          </Link>
        )}
      </div>

      {query.isLoading ? (
        <div className="surface p-6 ring-1 ring-white/7 space-y-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-10 rounded-lg bg-ink-800 animate-[pulse-soft_1.5s_ease-in-out_infinite]" />
          ))}
        </div>
      ) : groups.length === 0 ? (
        <div className="surface px-6 py-12 text-center ring-1 ring-white/7">
          <UsersIcon className="mx-auto mb-3 w-7 h-7 text-ink-500" />
          <p className="text-sm font-medium text-ink-200">
            {search ? 'No user groups match your filter' : 'No user groups created yet'}
          </p>
        </div>
      ) : (
        <div className="surface overflow-hidden ring-1 ring-white/7 divide-y hairline">
          {groups.map((g) => (
            <div
              key={g.identifier}
              className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-ink-800/45 transition-colors"
            >
              <Link
                to={`/manage/${ds}/userGroups/${encodeURIComponent(g.identifier)}`}
                className="flex min-w-0 flex-1 items-center gap-2.5 text-sm font-medium text-ink-100 hover:text-avocado-300"
              >
                <UsersIcon className="w-4 h-4 shrink-0 text-ink-400" />
                <span className="truncate font-mono">{g.identifier}</span>
                {g.disabled && (
                  <span className="rounded bg-danger-900/80 px-1.5 py-0.5 font-sans text-[0.65rem] text-danger-400 ring-1 ring-danger-500/30">
                    Disabled
                  </span>
                )}
              </Link>
              <Link
                to={`/manage/${ds}/userGroups/${encodeURIComponent(g.identifier)}`}
                title="Edit user group"
                className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-800 hover:text-avocado-300"
              >
                <EditIcon className="w-3.5 h-3.5" />
              </Link>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
