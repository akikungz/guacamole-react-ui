import { useSyncExternalStore } from 'react'
import type { ClientIdentifier } from './clientIdentifier'

/**
 * Recently used connections, kept per-user in localStorage together with a
 * small thumbnail of the last frame seen.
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
    // Quota exceeded — retry without thumbnails.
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

export function recordRecent(username: string, entry: Omit<RecentConnection, 'key' | 'lastUsed'> & { lastUsed?: number }) {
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
}

export function removeRecent(username: string, key: string) {
  write(username, read(username).filter((r) => r.key !== key))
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
