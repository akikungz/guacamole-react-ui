import { useContext } from 'react'
import { AuthContext, type AuthContextValue } from './AuthProvider'

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within <AuthProvider>')
  return ctx
}

/** Auth result for routes that are guaranteed to be authenticated. */
export function useSession() {
  const { auth } = useAuth()
  if (!auth) throw new Error('useSession used outside an authenticated route')
  return auth
}
