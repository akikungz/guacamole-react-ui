import { createContext, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { exchangeOidcTicket } from '../api/customApi'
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
export type SignOutReason = 'expired' | 'invalid_share_key' | null

export interface AuthContextValue {
  status: AuthStatus
  auth: AuthResult | null
  /** Why the user was last signed out, if not by their own choice. */
  signOutReason: SignOutReason
  sharedSessionPendingRedirect: boolean
  clearSharedSessionRedirect: () => void
  login: (fields: Record<string, string>) => Promise<AuthResult>
  completeSsoLogin: (ticket: string) => Promise<AuthResult>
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
  const [signOutReason, setSignOutReason] = useState<SignOutReason>(null)
  const [sharedSessionPendingRedirect, setSharedSessionPendingRedirect] = useState(false)
  const tokenRef = useRef<string | null>(readToken())

  const clearSharedSessionRedirect = useCallback(() => {
    setSharedSessionPendingRedirect(false)
  }, [])

  const applyAuth = useCallback((result: AuthResult | null) => {
    tokenRef.current = result?.authToken ?? null
    writeToken(tokenRef.current)
    setAuth(result)
    setStatus(result ? 'authenticated' : 'anonymous')
    if (result) {
      void syncSecurityPolicyFromServer()
      if (result.username) {
        void syncTemplatesFromServer()
        void syncPreferencesFromServer()
        void syncRecentsFromServer(result.username)
        void syncFavoritesFromServer(result.username)
      }
    }
  }, [])

  // Connect the HTTP layer to this store.
  useEffect(() => {
    configureHttp({
      getToken: () => tokenRef.current,
      onAuthLost: () => {
        applyAuth(null)
        setSharedSessionPendingRedirect(false)
        setSignOutReason('expired')
        queryClient.clear()
      },
    })
  }, [applyAuth, queryClient])

  // Restore an existing session OR authenticate using a Guacamole share link (?key=...).
  useEffect(() => {
    let cancelled = false
    const url = new URL(window.location.href)
    const shareKey = url.searchParams.get('key')
    const existingToken = readToken()

    if (shareKey) {
      // Scrub the secret share key from the address bar immediately.
      url.searchParams.delete('key')
      const cleaned = url.pathname + (url.searchParams.toString() ? `?${url.searchParams.toString()}` : '') + url.hash
      window.history.replaceState(null, '', cleaned || '/')

      const authenticateWithShareKey = async (): Promise<AuthResult> => {
        if (existingToken) {
          try {
            return await authenticate({ token: existingToken, key: shareKey })
          } catch {
            // Existing token expired or incompatible — fall back to anonymous share-key login.
          }
        }
        return authenticate({ key: shareKey })
      }

      authenticateWithShareKey()
        .then((result) => {
          if (cancelled) return
          setSignOutReason(null)
          setSharedSessionPendingRedirect(true)
          queryClient.clear()
          applyAuth(result)
        })
        .catch(() => {
          if (cancelled) return
          applyAuth(null)
          setSharedSessionPendingRedirect(false)
          setSignOutReason('invalid_share_key')
        })

      return () => {
        cancelled = true
      }
    }

    if (!existingToken) return
    revalidateToken(existingToken)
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
  }, [applyAuth, queryClient])

  // Keep multiple tabs in sync: logging out in one tab logs out all.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== TOKEN_KEY) return
      if (!e.newValue) {
        tokenRef.current = null
        setAuth(null)
        setStatus('anonymous')
        setSharedSessionPendingRedirect(false)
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
      setSharedSessionPendingRedirect(false)
      queryClient.clear()
      applyAuth(result)
      return result
    },
    [applyAuth, queryClient],
  )

  const completeSsoLogin = useCallback(
    async (ticket: string) => {
      const previous = tokenRef.current
      const result = await exchangeOidcTicket(ticket)
      if (previous && previous !== result.authToken) revokeSession(previous).catch(() => {})
      setSignOutReason(null)
      setSharedSessionPendingRedirect(false)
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
    setSharedSessionPendingRedirect(false)
    queryClient.clear()
    if (token) await revokeSession(token).catch(() => {})
  }, [applyAuth, queryClient])

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      auth,
      signOutReason,
      sharedSessionPendingRedirect,
      clearSharedSessionRedirect,
      login,
      completeSsoLogin,
      logout,
    }),
    [status, auth, signOutReason, sharedSessionPendingRedirect, clearSharedSessionRedirect, login, completeSsoLogin, logout],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
