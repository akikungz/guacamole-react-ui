import { createContext, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { authenticate, revalidateToken, revokeSession } from '../api/endpoints'
import { configureHttp, GuacamoleApiError } from '../api/http'
import type { AuthResult } from '../api/types'
import { syncTemplatesFromServer } from '../lib/connectionTemplates'
import { syncFavoritesFromServer } from '../lib/favorites'
import { syncPreferencesFromServer } from '../lib/preferences'
import { syncRecentsFromServer } from '../lib/recentConnections'
import { syncSecurityPolicyFromServer } from '../lib/securityPolicy'

/** Same key as the legacy AngularJS UI so existing sessions carry over. */
const TOKEN_KEY = 'GUAC_AUTH_TOKEN'

export type AuthStatus = 'checking' | 'authenticated' | 'anonymous'

export interface AuthContextValue {
  status: AuthStatus
  auth: AuthResult | null
  /** Why the user was last signed out, if not by their own choice. */
  signOutReason: 'expired' | null
  login: (fields: Record<string, string>) => Promise<AuthResult>
  logout: () => Promise<void>
}

// eslint-disable-next-line react-refresh/only-export-components
export const AuthContext = createContext<AuthContextValue | null>(null)

function readToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY)
  } catch {
    return null
  }
}

function writeToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token)
    else localStorage.removeItem(TOKEN_KEY)
  } catch {
    /* storage unavailable (private mode) — token lives in memory only */
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const [auth, setAuth] = useState<AuthResult | null>(null)
  const [status, setStatus] = useState<AuthStatus>(() =>
    readToken() || new URLSearchParams(window.location.search).has('key') ? 'checking' : 'anonymous',
  )
  const [signOutReason, setSignOutReason] = useState<'expired' | null>(null)
  const tokenRef = useRef<string | null>(readToken())

  const applyAuth = useCallback((result: AuthResult | null) => {
    tokenRef.current = result?.authToken ?? null
    writeToken(tokenRef.current)
    setAuth(result)
    setStatus(result ? 'authenticated' : 'anonymous')
    if (result) {
      void syncTemplatesFromServer()
      void syncPreferencesFromServer()
      void syncRecentsFromServer(result.username)
      void syncFavoritesFromServer(result.username)
      void syncSecurityPolicyFromServer()
    }
  }, [])

  // Connect the HTTP layer to this store.
  useEffect(() => {
    configureHttp({
      getToken: () => tokenRef.current,
      onAuthLost: () => {
        applyAuth(null)
        setSignOutReason('expired')
        queryClient.clear()
      },
    })
  }, [applyAuth, queryClient])

  // Restore an existing session on first load.
  useEffect(() => {
    const token = readToken()
    if (!token) return
    let cancelled = false
    revalidateToken(token)
      .then((result) => !cancelled && applyAuth(result))
      .catch((err: unknown) => {
        if (cancelled) return
        // Keep the token if the server is merely unreachable.
        if (err instanceof GuacamoleApiError && err.httpStatus === 0) {
          setStatus('anonymous')
          return
        }
        applyAuth(null)
      })
    return () => {
      cancelled = true
    }
  }, [applyAuth])

  // Keep multiple tabs in sync: logging out in one tab logs out all.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== TOKEN_KEY) return
      if (!e.newValue) {
        tokenRef.current = null
        setAuth(null)
        setStatus('anonymous')
        queryClient.clear()
      } else if (e.newValue !== tokenRef.current) {
        tokenRef.current = e.newValue
        revalidateToken(e.newValue).then(applyAuth, () => applyAuth(null))
      }
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [applyAuth, queryClient])

  const login = useCallback(
    async (fields: Record<string, string>) => {
      const previous = tokenRef.current
      const result = await authenticate(fields)
      if (previous && previous !== result.authToken) revokeSession(previous).catch(() => {})
      setSignOutReason(null)
      queryClient.clear()
      applyAuth(result)
      return result
    },
    [applyAuth, queryClient],
  )

  const logout = useCallback(async () => {
    const token = tokenRef.current
    applyAuth(null)
    setSignOutReason(null)
    queryClient.clear()
    if (token) await revokeSession(token).catch(() => {})
  }, [applyAuth, queryClient])

  const value = useMemo<AuthContextValue>(
    () => ({ status, auth, signOutReason, login, logout }),
    [status, auth, signOutReason, login, logout],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
