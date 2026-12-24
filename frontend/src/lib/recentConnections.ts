import { useSyncExternalStore } from 'react'
import {
  deleteServerRecent,
  fetchServerRecents,
  putServerRecent,
} from '../api/customApi'
import type { ClientIdentifier } from './clientIdentifier'

/**
 * Recently used connections, synced per-user with PostgreSQL via the Rust
 * customization API and cached in localStorage for instant rendering.
 */
export interface RecentConnection {
  key: string
  identifier: ClientIdentifier
  name: string
  protocol?: string
  lastUsed: number
  thumbnail?: string
}

const MAX_RECENT = 20
const listeners = new Set<() => void>()
const cache = new Map<string, RecentConnection[]>()
let apiSyncEnabled = false

const storageKey = (username: string) => `guac-react.recent.${username}`

function read(username: string): RecentConnection[] {
  const cached = cache.get(username)
  if (cached) return cached
  let list: RecentConnection[]
  try {
    list = JSON.parse(localStorage.getItem(storageKey(username)) ?? '[]')
  } catch {
    list = []
  }
  cache.set(username, list)
  return list
}

function write(username: string, list: RecentConnection[]) {
  cache.set(username, list)
  try {
    localStorage.setItem(storageKey(username), JSON.stringify(list))
  } catch {
    try {
      const compact = list.map((item) => ({
        key: item.key,
        identifier: item.identifier,
        name: item.name,
        protocol: item.protocol,
        lastUsed: item.lastUsed,
      }))
      localStorage.setItem(storageKey(username), JSON.stringify(compact))
    } catch {
      /* ignore */
    }
  }
  listeners.forEach((l) => l())
}

export const recentKey = (id: ClientIdentifier) => `${id.dataSource}/${id.type}/${id.id}`

export async function syncRecentsFromServer(username: string): Promise<void> {
  try {
    const remote = await fetchServerRecents()
    apiSyncEnabled = true
    write(username, remote.slice(0, MAX_RECENT))
  } catch {
    /* standalone mode — keep local recents */
  }
}

export function recordRecent(
  username: string,
  entry: Omit<RecentConnection, 'key' | 'lastUsed'> & { lastUsed?: number },
) {
  const key = recentKey(entry.identifier)
  const list = read(username)
  const existing = list.find((r) => r.key === key)
  const updated: RecentConnection = {
    ...existing,
    ...entry,
    thumbnail: entry.thumbnail ?? existing?.thumbnail,
    key,
    lastUsed: entry.lastUsed ?? Date.now(),
  }
  write(username, [updated, ...list.filter((r) => r.key !== key)].slice(0, MAX_RECENT))

  if (apiSyncEnabled) {
    putServerRecent({
      identifier: entry.identifier,
      name: entry.name,
      protocol: entry.protocol,
      thumbnail: entry.thumbnail,
    }).catch(() => {
      /* best-effort background sync */
    })
  }
}

export function removeRecent(username: string, key: string) {
  write(username, read(username).filter((r) => r.key !== key))
  if (apiSyncEnabled) {
    deleteServerRecent(key).catch(() => {
      /* best-effort background sync */
    })
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  const onStorage = (e: StorageEvent) => {
    if (e.key?.startsWith('guac-react.recent.')) {
      cache.clear()
      listener()
    }
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function useRecentConnections(username: string): RecentConnection[] {
  return useSyncExternalStore(subscribe, () => read(username))
}
