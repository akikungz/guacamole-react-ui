import type { ReactNode } from 'react'
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AuthProvider } from './auth/AuthProvider'
import { useAuth } from './auth/useAuth'
import { BrandMark } from './components/Brand'
import { useBrandingBootstrap } from './lib/branding'
import { I18nProvider } from './lib/i18n'
import { ActiveSessionsPage } from './pages/ActiveSessionsPage'
import { ClientPage } from './pages/ClientPage'
import { HomePage } from './pages/HomePage'
import { ImportConnectionsPage } from './pages/ImportConnectionsPage'
import { LoginPage } from './pages/LoginPage'
import { ManageConnectionGroupPage } from './pages/manage/ManageConnectionGroupPage'
import { ManageConnectionPage } from './pages/manage/ManageConnectionPage'
import { ManageSharingProfilePage } from './pages/manage/ManageSharingProfilePage'
import { ManageUserGroupPage } from './pages/manage/ManageUserGroupPage'
import { ManageUserPage } from './pages/manage/ManageUserPage'
import { RecordingPlayerPage } from './pages/RecordingPlayerPage'
import { SettingsPage } from './pages/SettingsPage'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
})

function SessionSplash() {
  return (
    <div className="min-h-full flex flex-col items-center justify-center gap-3 bg-ink-900">
      <BrandMark className="w-11 h-11 animate-[pulse-soft_1.4s_ease-in-out_infinite]" />
      <p className="text-xs text-ink-400">Checking session…</p>
    </div>
  )
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { status } = useAuth()
  const location = useLocation()

  if (status === 'checking') return <SessionSplash />
  if (status === 'anonymous') {
    const from = location.pathname + location.search
    return <Navigate to="/login" replace state={{ from }} />
  }
  return <>{children}</>
}

function PublicOnly({ children }: { children: ReactNode }) {
  const { status } = useAuth()
  if (status === 'checking') return <SessionSplash />
  if (status === 'authenticated') return <Navigate to="/" replace />
  return <>{children}</>
}

export function App() {
  useBrandingBootstrap()
  return (
    <QueryClientProvider client={queryClient}>
      <I18nProvider>
        <AuthProvider>
          <BrowserRouter>
            <Routes>
              <Route
                path="/login"
                element={
                  <PublicOnly>
                    <LoginPage />
                  </PublicOnly>
                }
              />
              <Route
                path="/"
                element={
                  <RequireAuth>
                    <HomePage />
                  </RequireAuth>
                }
              />
              <Route
                path="/sessions"
                element={
                  <RequireAuth>
                    <ActiveSessionsPage />
                  </RequireAuth>
                }
              />

              {/* Settings & History Recording Player */}
              <Route
                path="/settings"
                element={<Navigate to="/settings/preferences" replace />}
              />
              <Route
                path="/settings/:tab"
                element={
                  <RequireAuth>
                    <SettingsPage />
                  </RequireAuth>
                }
              />
              <Route
                path="/settings/:dataSource/:tab"
                element={
                  <RequireAuth>
                    <SettingsPage />
                  </RequireAuth>
                }
              />
              <Route
                path="/settings/:dataSource/recording/:identifier/:name"
                element={
                  <RequireAuth>
                    <RecordingPlayerPage />
                  </RequireAuth>
                }
              />

              {/* Admin CRUD Editors */}
              <Route
                path="/manage/:dataSource/connections/:id"
                element={
                  <RequireAuth>
                    <ManageConnectionPage />
                  </RequireAuth>
                }
              />
              <Route
                path="/manage/:dataSource/connectionGroups/:id"
                element={
                  <RequireAuth>
                    <ManageConnectionGroupPage />
                  </RequireAuth>
                }
              />
              <Route
                path="/manage/:dataSource/sharingProfiles/:id"
                element={
                  <RequireAuth>
                    <ManageSharingProfilePage />
                  </RequireAuth>
                }
              />
              <Route
                path="/manage/:dataSource/users/:id"
                element={
                  <RequireAuth>
                    <ManageUserPage />
                  </RequireAuth>
                }
              />
              <Route
                path="/manage/:dataSource/userGroups/:id"
                element={
                  <RequireAuth>
                    <ManageUserGroupPage />
                  </RequireAuth>
                }
              />

              {/* Bulk Connection Import */}
              <Route
                path="/import/:dataSource/connection"
                element={
                  <RequireAuth>
                    <ImportConnectionsPage />
                  </RequireAuth>
                }
              />

              {/* Remote Desktop / Terminal Client (single or tiled "."-separated IDs) */}
              <Route
                path="/client/:id"
                element={
                  <RequireAuth>
                    <ClientPage />
                  </RequireAuth>
                }
              />

              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </BrowserRouter>
        </AuthProvider>
      </I18nProvider>
    </QueryClientProvider>
  )
}

export default App
