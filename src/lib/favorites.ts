import { useSyncExternalStore } from 'react'
import {
  deleteServerFavorite,
  fetchServerFavorites,
  putServerFavorite,
} from '../api/customApi'
import type { ClientIdentifier } from './clientIdentifier'

export interface FavoriteConnection {
  key: string
  identifier: ClientIdentifier
  name: string
  protocol?: string
  createdAt: number
}

const STORAGE_PREFIX = 'GUAC_REACT_FAVORITES:'
const cacheByUser = new Map<string, FavoriteConnection[]>()
const listeners = new Set<() => void>()

function emit() {
  listeners.forEach((l) => l())
}

export function favoriteKey(id: ClientIdentifier): string {
  return `${id.dataSource}/${id.type}/${id.id}`
}

function readLocal(username: string): FavoriteConnection[] {
  const existing = cacheByUser.get(username)
  if (existing) return existing
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + username)
    const parsed = raw ? (JSON.parse(raw) as unknown) : []
    const list = Array.isArray(parsed) ? (parsed as FavoriteConnection[]) : []
    cacheByUser.set(username, list)
    return list
  } catch {
    return []
  }
}

function writeLocal(username: string, list: FavoriteConnection[]) {
  cacheByUser.set(username, list)
  try {
    localStorage.setItem(STORAGE_PREFIX + username, JSON.stringify(list))
  } catch {
    /* ignore */
  }
  emit()
}

export async function syncFavoritesFromServer(username: string): Promise<FavoriteConnection[]> {
  try {
    const remote = await fetchServerFavorites()
    writeLocal(username, remote)
    return remote
  } catch {
    return readLocal(username)
  }
}

export function toggleFavorite(
  username: string,
  entry: { identifier: ClientIdentifier; name: string; protocol?: string },
): boolean {
  const key = favoriteKey(entry.identifier)
  const current = readLocal(username)
  const exists = current.some((item) => item.key === key)

  if (exists) {
    writeLocal(
      username,
      current.filter((item) => item.key !== key),
    )
    void deleteServerFavorite(key).catch(() => {})
    return false
  }

  const nextItem: FavoriteConnection = {
    key,
    identifier: entry.identifier,
    name: entry.name,
    protocol: entry.protocol,
    createdAt: Date.now(),
  }
  writeLocal(username, [nextItem, ...current].slice(0, 50))
  void putServerFavorite(entry).catch(() => {})
  return true
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  const onStorage = (e: StorageEvent) => {
    if (e.key?.startsWith(STORAGE_PREFIX)) {
      cacheByUser.clear()
      listener()
    }
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function useFavorites(username: string): FavoriteConnection[] {
  return useSyncExternalStore(subscribe, () => readLocal(username))
}
