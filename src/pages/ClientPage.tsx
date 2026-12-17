import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { postSessionAccessAudit, postSessionKeepalive } from '../api/customApi'
import { getAllConnectionTrees, getConnection, getConnectionGroup } from '../api/endpoints'
import type { Connection, ConnectionGroup } from '../api/types'
import { useAuth, useSession } from '../auth/useAuth'
import { FileBrowser } from '../components/FileBrowser'
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CheckIcon,
  ClipboardIcon,
  ClockIcon,
  CopyIcon,
  FolderIcon,
  GridIcon,
  KeyboardIcon,
  LogOutIcon,
  MaximizeIcon,
  MinimizeIcon,
  MinusIcon,
  PlusIcon,
  PowerIcon,
  RefreshIcon,
  ShareIcon,
  ShieldIcon,
  SlidersIcon,
  TrashIcon,
  UploadIcon,
  UsersIcon,
  XIcon,
} from '../components/Icons'
import { OnScreenKeyboard } from '../components/OnScreenKeyboard'
import { ProtocolBadge } from '../components/ProtocolBadge'
import { SessionWatermark } from '../components/SessionWatermark'
import { TextInputBar } from '../components/TextInputBar'
import { formatStatusCode } from '../guacamole/statusMessages'
import { KEYSYMS, useGuacamoleClient, type TouchInputMode } from '../guacamole/useGuacamoleClient'
import { useBranding } from '../lib/branding'
import {
  ClientTypes,
  decodeClientId,
  encodeClientId,
  type ClientIdentifier,
} from '../lib/clientIdentifier'
import { formatBytes, formatDuration } from '../lib/format'
import {
  getPreferences,
  type InputMethod,
  type OskLayoutId,
} from '../lib/preferences'
import { recordRecent } from '../lib/recentConnections'
import {
  syncSecurityPolicyFromServer,
  useSecurityPolicy,
  useSecurityPolicyMeta,
} from '../lib/securityPolicy'

type DrawerTab = 'session' | 'clipboard' | 'input' | 'files'

const SHORTCUTS: Array<{ label: string; keys: number[] }> = [
  { label: 'Ctrl + Alt + Del', keys: [KEYSYMS.CTRL_L, KEYSYMS.ALT_L, KEYSYMS.DELETE] },
  { label: 'Esc', keys: [KEYSYMS.ESCAPE] },
  { label: 'Tab', keys: [KEYSYMS.TAB] },
  { label: 'Alt + Tab', keys: [KEYSYMS.ALT_L, KEYSYMS.TAB] },
  { label: 'Ctrl + C', keys: [KEYSYMS.CTRL_L, KEYSYMS.C] },
  { label: 'Ctrl + V', keys: [KEYSYMS.CTRL_L, KEYSYMS.V] },
  { label: 'Ctrl + L', keys: [KEYSYMS.CTRL_L, KEYSYMS.L] },
  { label: 'Super / Win', keys: [KEYSYMS.SUPER_L] },
]

function flattenConnections(group: ConnectionGroup, dataSource: string): Array<{ conn: Connection; dataSource: string }> {
  const out: Array<{ conn: Connection; dataSource: string }> = []
  for (const c of group.childConnections ?? []) out.push({ conn: c, dataSource })
  for (const g of group.childConnectionGroups ?? []) out.push(...flattenConnections(g, dataSource))
  return out
}

export function ClientPage() {
  const { id: rawId = '' } = useParams()
  const navigate = useNavigate()
  const { logout } = useAuth()
  const session = useSession()
  const securityPolicy = useSecurityPolicy()
  const policyMeta = useSecurityPolicyMeta()
  const [approvedReasons, setApprovedReasons] = useState<
    Record<string, { ticketId?: string; reason: string; grantToken: string; expiresAt: number }>
  >({})

  useEffect(() => {
    if (policyMeta.status === 'idle') {
      void syncSecurityPolicyFromServer()
    }
  }, [policyMeta.status])

  // Support multi-connection tiling via "."-separated encoded IDs (matching official Guacamole).
  const rawSegments = useMemo(() => rawId.split('.').filter(Boolean), [rawId])
  const identifiers = useMemo(
    () =>
      rawSegments
        .map((seg) => ({ raw: seg, id: decodeClientId(seg) }))
        .filter((x): x is { raw: string; id: ClientIdentifier } => x.id !== null),
    [rawSegments],
  )

  const [focusedRaw, setFocusedRaw] = useState<string>(() => rawSegments[0] ?? '')
  const activeRaw = identifiers.some((x) => x.raw === focusedRaw)
    ? focusedRaw
    : (identifiers[0]?.raw ?? '')

  const addTile = useCallback(
    (target: ClientIdentifier) => {
      const encoded = encodeClientId(target)
      if (rawSegments.includes(encoded)) {
        setFocusedRaw(encoded)
        return
      }
      setFocusedRaw(encoded)
      navigate(`/client/${[...rawSegments, encoded].join('.')}`)
    },
    [rawSegments, navigate],
  )

  const closeTile = useCallback(
    (encoded: string) => {
      const remaining = rawSegments.filter((s) => s !== encoded)
      if (remaining.length === 0) navigate('/')
      else navigate(`/client/${remaining.join('.')}`, { replace: true })
    },
    [rawSegments, navigate],
  )

  if (identifiers.length === 0) {
    return (
      <div className="min-h-full flex items-center justify-center bg-ink-950 p-6">
        <div className="surface-float max-w-md w-full p-7 text-center ring-1 ring-white/10">
          <AlertTriangleIcon className="mx-auto mb-3 w-8 h-8 text-danger-400" />
          <h1 className="text-lg font-semibold text-ink-50">Invalid connection link</h1>
          <p className="mt-1.5 text-sm text-ink-400">
            The connection identifier in this URL could not be decoded.
          </p>
          <Link
            to="/"
            className="mt-5 inline-flex items-center gap-2 rounded-xl bg-avocado-500 px-4 py-2 text-sm font-semibold text-ink-950 hover:bg-avocado-400"
          >
            <ArrowLeftIcon className="w-4 h-4" />
            Back to connections
          </Link>
        </div>
      </div>
    )
  }

  if (policyMeta.status === 'idle' || policyMeta.status === 'loading') {
    return (
      <div className="min-h-full flex items-center justify-center bg-ink-950 p-6">
        <div className="surface-float max-w-md w-full p-7 text-center ring-1 ring-white/10 space-y-3">
          <div className="mx-auto h-8 w-8 rounded-full border-2 border-avocado-500/30 border-t-avocado-400 animate-spin" />
          <h1 className="text-base font-semibold text-ink-50">Verifying security policy…</h1>
          <p className="text-xs text-ink-400">
            Confirming organization session controls with the bastion gateway before connecting.
          </p>
        </div>
      </div>
    )
  }

  if (policyMeta.status === 'error') {
    return (
      <div className="min-h-full flex items-center justify-center bg-ink-950 p-6">
        <div className="surface-float max-w-md w-full p-7 text-center ring-1 ring-danger-500/30 space-y-4">
          <AlertTriangleIcon className="mx-auto w-8 h-8 text-danger-400" />
          <div>
            <h1 className="text-base font-semibold text-ink-50">Unable to Verify Security Policy</h1>
            <p className="mt-1.5 text-xs text-ink-300 leading-relaxed">
              Sessions cannot be opened until organization security controls are verified with the gateway.
            </p>
            {policyMeta.errorMessage && (
              <p className="mt-2 font-mono text-[0.6875rem] text-danger-400">
                {policyMeta.errorMessage}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => void syncSecurityPolicyFromServer()}
              className="inline-flex items-center gap-2 rounded-xl bg-avocado-500 px-4 py-2 text-xs font-semibold text-ink-950 hover:bg-avocado-400"
            >
              <RefreshIcon className="w-3.5 h-3.5" />
              Retry Verification
            </button>
            <Link
              to="/"
              className="inline-flex items-center gap-2 rounded-xl bg-ink-800 px-4 py-2 text-xs font-medium text-ink-100 ring-1 ring-white/10 hover:bg-ink-700"
            >
              <ArrowLeftIcon className="w-3.5 h-3.5" />
              Back to Connections
            </Link>
          </div>
        </div>
      </div>
    )
  }

  const tiled = identifiers.length > 1
  const gridCols = identifiers.length === 1 ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-2'

  return (
    <div className={clsx('h-full w-full bg-ink-950 grid gap-px', gridCols)}>
      {identifiers.map(({ raw, id }) => {
        const needsReason = securityPolicy.requireAccessReason && !approvedReasons[raw]

        if (needsReason) {
          return (
            <AccessReasonGate
              key={`gate-${raw}`}
              identifier={id}
              username={session.username}
              onApprove={(entry) =>
                setApprovedReasons((prev) => ({ ...prev, [raw]: entry }))
              }
              onCancel={() => (tiled ? closeTile(raw) : navigate('/'))}
            />
          )
        }

        return (
          <ClientTile
            key={raw}
            rawId={raw}
            identifier={id}
            token={session.authToken}
            username={session.username}
            availableDataSources={session.availableDataSources}
            accessJustification={approvedReasons[raw]}
            onRequireNewJustification={() =>
              setApprovedReasons((prev) => {
                const next = { ...prev }
                delete next[raw]
                return next
              })
            }
            tiled={tiled}
            isFocused={raw === activeRaw}
            onFocus={() => setFocusedRaw(raw)}
            onAddTile={addTile}
            onCloseTile={() => closeTile(raw)}
            onBackHome={() => navigate('/')}
            onLogout={() => void logout()}
          />
        )
      })}
    </div>
  )
}

function AccessReasonGate({
  identifier,
  username,
  onApprove,
  onCancel,
}: {
  identifier: ClientIdentifier
  username: string
  onApprove: (entry: { ticketId?: string; reason: string; grantToken: string; expiresAt: number }) => void
  onCancel: () => void
}) {
  const [ticketId, setTicketId] = useState('')
  const [reason, setReason] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const metaQuery = useQuery({
    queryKey: ['client-meta', identifier.dataSource, identifier.type, identifier.id],
    queryFn: async () => {
      if (identifier.type === ClientTypes.CONNECTION) {
        const c = await getConnection(identifier.dataSource, identifier.id)
        return { name: c.name, protocol: c.protocol }
      }
      if (identifier.type === ClientTypes.CONNECTION_GROUP) {
        const g = await getConnectionGroup(identifier.dataSource, identifier.id)
        return { name: g.name, protocol: 'balancing' }
      }
      return { name: `Session ${identifier.id}`, protocol: undefined }
    },
    staleTime: 60_000,
    retry: false,
  })

  const targetName = metaQuery.data?.name || `Target ${identifier.id}`

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!reason.trim()) return
    setSubmitting(true)
    setSubmitError(null)
    try {
      const grant = await postSessionAccessAudit({
        dataSource: identifier.dataSource,
        targetType: identifier.type,
        targetId: identifier.id,
        connectionName: targetName,
        protocol: metaQuery.data?.protocol,
        ticketId: ticketId.trim() || undefined,
        reason: reason.trim(),
      })
      onApprove({
        ticketId: ticketId.trim() || undefined,
        reason: reason.trim(),
        grantToken: grant.grantToken,
        expiresAt: grant.expiresAt,
      })
    } catch (err) {
      setSubmitError(
        err instanceof Error
          ? err.message
          : 'Unable to record access justification in the audit log. Connection blocked.',
      )
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="h-full w-full flex items-center justify-center bg-ink-950 p-6">
      <div className="surface-float w-full max-w-md p-6 space-y-5 animate-[rise-in_180ms_ease-out]">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-avocado-500/15 text-avocado-400 ring-1 ring-avocado-500/30">
            <ShieldIcon className="w-4 h-4" />
          </span>
          <div className="min-w-0">
            <h1 className="text-base font-semibold text-ink-50">Access Justification Required</h1>
            <p className="mt-0.5 text-xs text-ink-400">
              Connecting as <span className="font-mono text-ink-200">{username || 'Shared Guest'}</span> to{' '}
              <span className="font-medium text-ink-100">{targetName}</span>
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="access-ticket" className="block text-xs font-medium text-ink-300 mb-1.5">
              Ticket / Change ID (optional)
            </label>
            <input
              id="access-ticket"
              type="text"
              maxLength={80}
              value={ticketId}
              onChange={(e) => setTicketId(e.target.value)}
              placeholder="e.g. INC-4821 or CHG-109"
              className="field font-mono"
            />
          </div>

          <div>
            <label htmlFor="access-reason" className="block text-xs font-medium text-ink-300 mb-1.5">
              Reason for access <span className="text-danger-400">*</span>
            </label>
            <textarea
              id="access-reason"
              rows={3}
              required
              autoFocus
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Briefly describe the maintenance or troubleshooting task…"
              className="field resize-none"
            />
          </div>

          <p className="text-[0.6875rem] text-ink-500 leading-relaxed">
            This justification is verified server-side and recorded in the organization audit log alongside your session video recording.
          </p>

          {submitError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg bg-danger-900/70 px-3 py-2 text-xs text-danger-400 ring-1 ring-danger-500/30"
            >
              <AlertTriangleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{submitError}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-lg px-4 py-2 text-xs font-medium text-ink-300 hover:bg-ink-800 hover:text-ink-100"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || !reason.trim()}
              className="rounded-lg bg-avocado-500 px-4 py-2 text-xs font-semibold hover:bg-avocado-400 disabled:opacity-50"
            >
              {submitting ? 'Logging…' : 'Continue & Connect'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

function ClientTile({
  rawId,
  identifier,
  token,
  username,
  availableDataSources,
  accessJustification,
  onRequireNewJustification,
  tiled,
  isFocused,
  onFocus,
  onAddTile,
  onCloseTile,
  onBackHome,
  onLogout,
}: {
  rawId: string
  identifier: ClientIdentifier
  token: string
  username: string
  availableDataSources: string[]
  accessJustification?: { ticketId?: string; reason: string; grantToken: string; expiresAt: number }
  onRequireNewJustification: () => void
  tiled: boolean
  isFocused: boolean
  onFocus: () => void
  onAddTile: (target: ClientIdentifier) => void
  onCloseTile: () => void
  onBackHome: () => void
  onLogout: () => void
}) {
  const initialPrefs = useMemo(() => getPreferences(), [])
  const branding = useBranding()
  const securityPolicy = useSecurityPolicy()
  const viewportRef = useRef<HTMLDivElement>(null)
  const displayHostRef = useRef<HTMLDivElement>(null)
  const uploadInputRef = useRef<HTMLInputElement>(null)

  const [drawerOpen, setDrawerOpen] = useState(false)
  const [activeTab, setActiveTab] = useState<DrawerTab>('session')
  const [touchMode, setTouchMode] = useState<TouchInputMode>(initialPrefs.touchMode)
  const [inputMethod, setInputMethod] = useState<InputMethod>(initialPrefs.inputMethod)
  const [oskLayout, setOskLayout] = useState<OskLayoutId>(initialPrefs.oskLayout)
  const [remoteTitle, setRemoteTitle] = useState<string | null>(null)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [draggingFiles, setDraggingFiles] = useState(false)
  const [clipboardCopiedFeedback, setClipboardCopiedFeedback] = useState(false)
  const [connectedAt, setConnectedAt] = useState<number | null>(null)
  const [nowTick, setNowTick] = useState(() => Date.now())
  const [idleWarningSec, setIdleWarningSec] = useState<number | null>(null)
  const [idleDisconnected, setIdleDisconnected] = useState(false)
  const [watermarkTampered, setWatermarkTampered] = useState(false)
  const lastActivityRef = useRef(0)

  // Share link state
  const [shareLinks, setShareLinks] = useState<Record<string, string>>({})
  const [sharingBusy, setSharingBusy] = useState<string | null>(null)
  const [shareCopied, setShareCopied] = useState<string | null>(null)
  const [shareError, setShareError] = useState<string | null>(null)

  // Tile picker state
  const [tilePickerOpen, setTilePickerOpen] = useState(false)
  const allTreesQuery = useQuery({
    queryKey: ['connection-trees', availableDataSources],
    queryFn: ({ signal }) => getAllConnectionTrees(availableDataSources, signal),
    enabled: tilePickerOpen,
    staleTime: 30_000,
  })
  const tileableConnections = useMemo(
    () => (allTreesQuery.data ?? []).flatMap((t) => flattenConnections(t.root, t.dataSource)),
    [allTreesQuery.data],
  )

  // Fetch metadata (name & protocol) for the connection or group.
  const metaQuery = useQuery({
    queryKey: ['client-meta', identifier.dataSource, identifier.type, identifier.id],
    queryFn: async () => {
      if (identifier.type === ClientTypes.CONNECTION) {
        const c = await getConnection(identifier.dataSource, identifier.id)
        return { name: c.name, protocol: c.protocol }
      }
      if (identifier.type === ClientTypes.CONNECTION_GROUP) {
        const g = await getConnectionGroup(identifier.dataSource, identifier.id)
        return { name: g.name, protocol: 'balancing' }
      }
      return { name: `Session ${identifier.id}`, protocol: undefined }
    },
    staleTime: 60_000,
    retry: false,
  })

  const displayName = remoteTitle || metaQuery.data?.name || 'Remote session'
  const protocol = metaQuery.data?.protocol

  useEffect(() => {
    if (isFocused) document.title = `${displayName} · ${branding.appName || 'Guacamole'}`
  }, [displayName, isFocused, branding.appName])

  // Record in local recent connections whenever metadata resolves.
  useEffect(() => {
    if (!username || identifier.type === ClientTypes.ACTIVE_CONNECTION) return
    if (!metaQuery.data?.name) return
    recordRecent(username, {
      identifier,
      name: metaQuery.data.name,
      protocol: metaQuery.data.protocol,
    })
  }, [username, identifier, metaQuery.data])

  const handleThumbnail = useCallback(
    (thumbnail: string) => {
      if (!username || identifier.type === ClientTypes.ACTIVE_CONNECTION) return
      recordRecent(username, {
        identifier,
        name: metaQuery.data?.name || remoteTitle || 'Remote session',
        protocol: metaQuery.data?.protocol,
        thumbnail,
      })
    },
    [username, identifier, metaQuery.data, remoteTitle],
  )

  const toggleMenu = useCallback(() => {
    if (isFocused) setDrawerOpen((o) => !o)
  }, [isFocused])

  const guac = useGuacamoleClient({
    identifier,
    token,
    accessGrant: accessJustification?.grantToken,
    displayHostRef,
    viewportRef,
    inputPaused: drawerOpen || !isFocused,
    touchMode,
    onToggleMenu: toggleMenu,
    onFocus,
    onThumbnail: handleThumbnail,
    onRemoteTitle: setRemoteTitle,
  })

  const { disconnect: guacDisconnect } = guac
  const isIdleClosed = idleDisconnected || guac.error?.code === 0x020a

  const handleWatermarkTamper = useCallback(() => {
    setWatermarkTampered(true)
    guacDisconnect()
  }, [guacDisconnect])

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', onFs)
    return () => document.removeEventListener('fullscreenchange', onFs)
  }, [])

  const resetIdleActivity = useCallback(() => {
    lastActivityRef.current = Date.now()
    setIdleWarningSec(null)
    void postSessionKeepalive().catch(() => {})
  }, [])

  // Session elapsed clock + Enterprise Idle Session Timeout enforcement.
  useEffect(() => {
    if (guac.phase !== 'connected') return
    const started = Date.now()
    lastActivityRef.current = started

    const timeoutMs =
      securityPolicy.idleTimeoutMinutes > 0
        ? securityPolicy.idleTimeoutMinutes * 60_000
        : 0

    const interval = window.setInterval(() => {
      const current = Date.now()
      setConnectedAt((prev) => prev ?? started)
      setNowTick(current)

      if (timeoutMs > 0) {
        const remainingSec = Math.ceil((timeoutMs - (current - lastActivityRef.current)) / 1000)
        if (remainingSec <= 0) {
          setIdleWarningSec(null)
          setIdleDisconnected(true)
          guac.disconnect()
        } else if (remainingSec <= 60) {
          setIdleWarningSec(remainingSec)
        } else {
          setIdleWarningSec(null)
        }
      }
    }, 1000)

    const onActivity = () => {
      lastActivityRef.current = Date.now()
    }
    window.addEventListener('keydown', onActivity, { passive: true })
    window.addEventListener('mousemove', onActivity, { passive: true })
    window.addEventListener('mousedown', onActivity, { passive: true })
    window.addEventListener('touchstart', onActivity, { passive: true })

    return () => {
      window.clearInterval(interval)
      window.removeEventListener('keydown', onActivity)
      window.removeEventListener('mousemove', onActivity)
      window.removeEventListener('mousedown', onActivity)
      window.removeEventListener('touchstart', onActivity)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guac.phase, securityPolicy.idleTimeoutMinutes])

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {})
    } else {
      document.exitFullscreen?.().catch(() => {})
    }
  }

  const handleGenerateShare = async (profileId: string) => {
    setSharingBusy(profileId)
    setShareError(null)
    try {
      const link = await guac.generateShareLink(profileId)
      setShareLinks((prev) => ({ ...prev, [profileId]: link }))
    } catch (err) {
      setShareError(err instanceof Error ? err.message : 'Unable to generate share link.')
    } finally {
      setSharingBusy(null)
    }
  }

  const handleDragOver = (e: DragEvent) => {
    if (e.dataTransfer.types.includes('Files')) {
      e.preventDefault()
      setDraggingFiles(true)
    }
  }
  const handleDragLeave = (e: DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
    setDraggingFiles(false)
  }
  const handleDrop = (e: DragEvent) => {
    e.preventDefault()
    setDraggingFiles(false)
    if (e.dataTransfer.files?.length && guac.phase === 'connected') {
      guac.uploadFiles(e.dataTransfer.files)
      setActiveTab('files')
      setDrawerOpen(true)
    }
  }

  const handleReconnect = () => {
    setDrawerOpen(false)
    const wasIdleOrTampered = isIdleClosed || watermarkTampered
    setIdleDisconnected(false)
    setWatermarkTampered(false)
    setConnectedAt(null)
    const grantExpired =
      !accessJustification?.expiresAt || Date.now() >= accessJustification.expiresAt - 5_000
    if (
      securityPolicy.requireAccessReason &&
      (wasIdleOrTampered || guac.error?.code === 0x0303 || grantExpired)
    ) {
      onRequireNewJustification()
      return
    }
    if (metaQuery.isError) void metaQuery.refetch()
    guac.reconnect()
  }

  const activeUploads = guac.uploads.filter((u) => u.state === 'uploading').length
  const showOverlay = guac.phase !== 'connected'
  const editableArgEntries = Object.entries(guac.editableArgs)

  return (
    <div
      onMouseDown={onFocus}
      className={clsx(
        'relative h-full w-full overflow-hidden bg-ink-950 select-none',
        tiled && (isFocused ? 'ring-1 ring-inset ring-avocado-500/60' : 'ring-1 ring-inset ring-white/10'),
      )}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Remote display viewport */}
      <div
        ref={viewportRef}
        className={clsx(
          'h-full w-full flex items-center justify-center',
          guac.autoFit ? 'overflow-hidden' : 'overflow-auto',
        )}
      >
        <div
          ref={displayHostRef}
          className="guac-display cursor-none outline-none"
          aria-label={`Remote session display for ${displayName}`}
        />
      </div>

      {/* Organization Session Watermark (non-interactive, tamper-guarded) */}
      <SessionWatermark
        username={username}
        connectionName={displayName}
        protocol={protocol}
        guard
        onTamperDetected={handleWatermarkTamper}
      />

      {/* Unobtrusive top floating control pill */}
      <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex justify-center pt-2.5 px-3">
        <div className="pointer-events-auto flex items-center gap-1.5 rounded-full bg-ink-900/90 px-2.5 py-1 text-xs text-ink-200 shadow-lg ring-1 ring-white/10 backdrop-blur-md transition-opacity duration-200 opacity-80 hover:opacity-100 focus-within:opacity-100">
          <span
            className={clsx(
              'h-2 w-2 rounded-full',
              guac.phase === 'connected' && !guac.unstable && 'bg-avocado-400',
              guac.phase === 'connected' && guac.unstable && 'bg-warn-400 animate-pulse',
              (guac.phase === 'connecting' || guac.phase === 'waiting') && 'bg-info-400 animate-pulse',
              (guac.phase === 'disconnected' ||
                guac.phase === 'client_error' ||
                guac.phase === 'tunnel_error') &&
                'bg-danger-400',
            )}
          />
          <span className="max-w-44 truncate font-medium text-ink-100">{displayName}</span>
          {guac.phase === 'connected' && securityPolicy.showRecordingIndicator && (
            <span
              title="This session is recorded and audited per organization security policy."
              className="inline-flex items-center gap-1 rounded-full bg-danger-900/90 px-1.5 py-0.5 font-mono text-[0.625rem] font-semibold tracking-wider text-danger-400 ring-1 ring-danger-500/35"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-danger-400 animate-pulse" />
              REC
            </span>
          )}
          {guac.phase === 'connected' && connectedAt && (
            <span
              title="Session duration"
              className="hidden sm:inline-flex items-center gap-1 font-mono text-[0.6875rem] tabular-nums text-ink-400 px-1"
            >
              <ClockIcon className="w-3 h-3 text-ink-500" />
              {formatDuration(Math.max(0, nowTick - connectedAt))}
            </span>
          )}
          {guac.unstable && (
            <span className="rounded-full bg-warn-900/90 px-2 py-0.5 text-[0.65rem] font-medium text-warn-400">
              Unstable
            </span>
          )}
          {guac.joinedUsers.length > 0 && (
            <span
              title={`Connected users: ${guac.joinedUsers.join(', ')}`}
              className="inline-flex items-center gap-1 rounded-full bg-ink-800 px-2 py-0.5 text-[0.6875rem] text-ink-300"
            >
              <UsersIcon className="w-3 h-3 text-avocado-400" />
              {guac.joinedUsers.length}
            </span>
          )}
          {activeUploads > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-avocado-900/80 px-2 py-0.5 text-[0.6875rem] text-avocado-300">
              <UploadIcon className="w-3 h-3 animate-bounce" />
              {activeUploads}
            </span>
          )}
          <span className="mx-0.5 h-3.5 w-px bg-white/10" />
          <button
            id={isFocused ? 'client-menu-toggle' : `client-menu-toggle-${rawId}`}
            type="button"
            onClick={() => {
              onFocus()
              setDrawerOpen((o) => !o)
            }}
            title="Open session menu (Ctrl+Alt+Shift)"
            className="inline-flex items-center gap-1.5 rounded-full bg-ink-800 px-2.5 py-0.5 font-medium text-ink-100 hover:bg-avocado-500 hover:text-ink-950 transition-colors"
          >
            <SlidersIcon className="w-3 h-3" />
            <span>Menu</span>
          </button>
          <button
            type="button"
            onClick={toggleFullscreen}
            title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            className="rounded-full p-1 text-ink-400 hover:bg-ink-800 hover:text-ink-100 transition-colors"
          >
            {isFullscreen ? <MinimizeIcon className="w-3.5 h-3.5" /> : <MaximizeIcon className="w-3.5 h-3.5" />}
          </button>
          {tiled && (
            <button
              type="button"
              onClick={() => {
                guac.disconnect()
                onCloseTile()
              }}
              title="Close this tile"
              aria-label={`Close ${displayName}`}
              className="rounded-full p-1 text-ink-400 hover:bg-danger-900 hover:text-danger-400 transition-colors"
            >
              <XIcon className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Idle session timeout 60s countdown warning banner */}
      {guac.phase === 'connected' && idleWarningSec !== null && (
        <div className="pointer-events-none absolute inset-x-0 bottom-4 z-30 flex justify-center px-4">
          <div className="pointer-events-auto surface-float flex items-center gap-3 px-4 py-2.5 ring-1 ring-warn-400/40 animate-[rise-in_150ms_ease-out]">
            <ClockIcon className="w-4 h-4 shrink-0 text-warn-400" />
            <span className="text-xs text-ink-100">
              Session idle — disconnecting in{' '}
              <strong className="font-mono tabular-nums text-warn-400">{idleWarningSec}s</strong>
            </span>
            <button
              type="button"
              onClick={resetIdleActivity}
              className="rounded-md bg-avocado-500 px-2.5 py-1 text-xs font-semibold hover:bg-avocado-400 transition-colors"
            >
              Stay connected
            </button>
          </div>
        </div>
      )}

      {/* Drag-and-drop overlay */}
      {draggingFiles && (
        <div className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center bg-ink-950/80 backdrop-blur-sm">
          <div className="surface-float flex flex-col items-center gap-3 px-10 py-8 ring-2 ring-avocado-500/60">
            <UploadIcon className="w-10 h-10 text-avocado-400" />
            <div className="text-base font-semibold text-ink-50">Drop files to upload</div>
            <p className="text-xs text-ink-400">Files will be streamed directly to {displayName}.</p>
          </div>
        </div>
      )}

      {/* Docked On-Screen Keyboard or Mobile/IME Text Input bar (focused tile only) */}
      {isFocused && guac.phase === 'connected' && !drawerOpen && inputMethod === 'osk' && (
        <OnScreenKeyboard
          layoutId={oskLayout}
          onChangeLayout={setOskLayout}
          onKeyDown={(k) => guac.sendKeyEvent(1, k)}
          onKeyUp={(k) => guac.sendKeyEvent(0, k)}
          onClose={() => setInputMethod('none')}
        />
      )}
      {isFocused && guac.phase === 'connected' && !drawerOpen && inputMethod === 'text' && (
        <TextInputBar
          onSendText={guac.sendText}
          onKeyDown={(k) => guac.sendKeyEvent(1, k)}
          onKeyUp={(k) => guac.sendKeyEvent(0, k)}
          onClose={() => setInputMethod('none')}
        />
      )}

      {/* Control Drawer (Ctrl+Alt+Shift) */}
      {drawerOpen && (
        <div
          className="fixed inset-0 z-30 flex bg-black/50 backdrop-blur-[2px] animate-[fade-in_140ms_ease-out]"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDrawerOpen(false)
          }}
        >
          <aside
            aria-label="Session controls"
            className="flex h-full w-full max-w-sm flex-col bg-ink-900 border-r hairline shadow-2xl animate-[slide-in-left_200ms_ease-out]"
          >
            {/* Drawer header */}
            <div className="flex items-center justify-between gap-3 border-b hairline px-4 py-3.5">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="truncate text-sm font-semibold text-ink-50">{displayName}</h2>
                  {protocol && <ProtocolBadge protocol={protocol} />}
                </div>
                <p className="mt-0.5 text-[0.6875rem] text-ink-400 font-mono">
                  Toggle with Ctrl+Alt+Shift
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close session menu"
                className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-100"
              >
                <XIcon className="w-4 h-4" />
              </button>
            </div>

            {/* Drawer tabs */}
            <div className="grid grid-cols-4 gap-1 border-b hairline bg-ink-950/40 p-1.5" role="tablist">
              {(
                [
                  { id: 'session', label: 'Session', icon: SlidersIcon },
                  { id: 'clipboard', label: 'Clipboard', icon: ClipboardIcon },
                  { id: 'input', label: 'Input', icon: KeyboardIcon },
                  { id: 'files', label: 'Files', icon: FolderIcon },
                ] as const
              ).map(({ id, label, icon: TabIcon }) => (
                <button
                  key={id}
                  role="tab"
                  type="button"
                  aria-selected={activeTab === id}
                  onClick={() => setActiveTab(id)}
                  className={clsx(
                    'flex flex-col items-center gap-1 rounded-lg py-1.5 text-[0.6875rem] font-medium transition-colors',
                    activeTab === id
                      ? 'bg-ink-800 text-avocado-300 ring-1 ring-white/10'
                      : 'text-ink-400 hover:bg-ink-850 hover:text-ink-200',
                  )}
                >
                  <TabIcon className="w-4 h-4" />
                  <span>{label}</span>
                </button>
              ))}
            </div>

            {/* Drawer body */}
            <div role="tabpanel" className="flex-1 overflow-y-auto p-4 space-y-5 select-text">
              {activeTab === 'session' && (
                <>
                  {/* Session Security & Audit Status (transparent for client users) */}
                  <section className="rounded-lg bg-ink-950/75 p-3 border hairline space-y-2">
                    <div className="flex items-center justify-between text-[0.6875rem]">
                      <span className="inline-flex items-center gap-1.5 font-semibold uppercase tracking-wider text-ink-400">
                        <ShieldIcon className="w-3.5 h-3.5 text-avocado-400" />
                        Session Governance
                      </span>
                      <span className="font-mono text-ink-300">{username}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[0.6875rem]">
                      <span className="inline-flex items-center gap-1 rounded bg-danger-900/70 px-2 py-0.5 text-danger-400 ring-1 ring-danger-500/25">
                        <span className="h-1.5 w-1.5 rounded-full bg-danger-400" />
                        Recording active
                      </span>
                      {securityPolicy.watermarkEnabled && (
                        <span className="inline-flex items-center gap-1 rounded bg-avocado-500/12 px-2 py-0.5 text-avocado-300 ring-1 ring-avocado-500/25">
                          Watermark protected
                        </span>
                      )}
                      {securityPolicy.idleTimeoutMinutes > 0 && (
                        <span className="inline-flex items-center gap-1 rounded bg-ink-900 px-2 py-0.5 text-ink-400 border hairline">
                          Idle timeout: {securityPolicy.idleTimeoutMinutes}m
                        </span>
                      )}
                    </div>
                    {accessJustification && (
                      <div className="pt-1 border-t hairline text-[0.6875rem] text-ink-400">
                        {accessJustification.ticketId && (
                          <span className="font-mono text-ink-200 mr-1.5">
                            [{accessJustification.ticketId}]
                          </span>
                        )}
                        <span>{accessJustification.reason}</span>
                      </div>
                    )}
                  </section>

                  <section className="space-y-2.5">
                    <h3 className="eyebrow">Display</h3>
                    <div className="rounded-xl bg-ink-950/70 p-3 ring-1 ring-white/7 space-y-3">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-ink-400">Resolution</span>
                        <span className="font-mono text-ink-200">
                          {guac.displaySize.width && guac.displaySize.height
                            ? `${guac.displaySize.width} × ${guac.displaySize.height}`
                            : 'Negotiating…'}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-ink-400">Zoom</span>
                        <span className="font-mono text-ink-200">{Math.round(guac.scale * 100)}%</span>
                      </div>
                      <div className="flex items-center gap-1.5 pt-1">
                        <button
                          type="button"
                          onClick={guac.zoomOut}
                          aria-label="Zoom out"
                          className="rounded-lg bg-ink-800 p-2 text-ink-200 hover:bg-ink-700"
                        >
                          <MinusIcon className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => guac.setAutoFit(true)}
                          className={clsx(
                            'flex-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors',
                            guac.autoFit
                              ? 'bg-avocado-500/20 text-avocado-300 ring-1 ring-avocado-500/40'
                              : 'bg-ink-800 text-ink-300 hover:bg-ink-700',
                          )}
                        >
                          Auto-fit
                        </button>
                        <button
                          type="button"
                          onClick={guac.resetZoom100}
                          className={clsx(
                            'rounded-lg px-2.5 py-1.5 text-xs font-mono font-medium transition-colors',
                            !guac.autoFit && Math.abs(guac.scale - 1) < 0.01
                              ? 'bg-avocado-500/20 text-avocado-300 ring-1 ring-avocado-500/40'
                              : 'bg-ink-800 text-ink-300 hover:bg-ink-700',
                          )}
                        >
                          100%
                        </button>
                        <button
                          type="button"
                          onClick={guac.zoomIn}
                          aria-label="Zoom in"
                          className="rounded-lg bg-ink-800 p-2 text-ink-200 hover:bg-ink-700"
                        >
                          <PlusIcon className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </section>

                  {/* Session Sharing */}
                  {guac.sharingProfiles.length > 0 && (
                    <section className="space-y-2.5">
                      <h3 className="eyebrow">Share session</h3>
                      <div className="space-y-2">
                        {guac.sharingProfiles.map((sp) => {
                          const link = shareLinks[sp.identifier]
                          return (
                            <div
                              key={sp.identifier}
                              className="rounded-xl bg-ink-950/70 p-3 ring-1 ring-white/7 space-y-2"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-100">
                                  <ShareIcon className="w-3.5 h-3.5 text-avocado-400" />
                                  {sp.name}
                                </span>
                                {!link && (
                                  <button
                                    type="button"
                                    disabled={sharingBusy === sp.identifier}
                                    onClick={() => void handleGenerateShare(sp.identifier)}
                                    className="rounded-lg bg-avocado-500/15 px-2.5 py-1 text-[0.6875rem] font-medium text-avocado-300 ring-1 ring-avocado-500/30 hover:bg-avocado-500/25 disabled:opacity-40"
                                  >
                                    {sharingBusy === sp.identifier ? 'Creating…' : 'Get link'}
                                  </button>
                                )}
                              </div>
                              {link && (
                                <div className="flex items-center gap-1.5">
                                  <input
                                    type="text"
                                    readOnly
                                    value={link}
                                    onFocus={(e) => e.currentTarget.select()}
                                    className="field py-1 px-2 text-[0.6875rem] font-mono"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => {
                                      navigator.clipboard?.writeText(link).catch(() => {})
                                      setShareCopied(sp.identifier)
                                      window.setTimeout(() => setShareCopied(null), 1500)
                                    }}
                                    className="shrink-0 rounded-lg bg-ink-800 p-1.5 text-ink-200 hover:bg-ink-700"
                                    title="Copy share link"
                                  >
                                    {shareCopied === sp.identifier ? (
                                      <CheckIcon className="w-3.5 h-3.5 text-avocado-400" />
                                    ) : (
                                      <CopyIcon className="w-3.5 h-3.5" />
                                    )}
                                  </button>
                                </div>
                              )}
                            </div>
                          )
                        })}
                        {shareError && <p className="text-xs text-danger-400">{shareError}</p>}
                      </div>
                    </section>
                  )}

                  {/* Multi-connection tiling */}
                  <section className="space-y-2">
                    <div className="flex items-center justify-between">
                      <h3 className="eyebrow">Multi-session tiling</h3>
                      <button
                        type="button"
                        onClick={() => setTilePickerOpen((o) => !o)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-avocado-300 hover:text-avocado-200"
                      >
                        <GridIcon className="w-3.5 h-3.5" />
                        {tilePickerOpen ? 'Hide list' : 'Tile another…'}
                      </button>
                    </div>
                    {tilePickerOpen && (
                      <div className="rounded-xl bg-ink-950/70 ring-1 ring-white/7 max-h-44 overflow-y-auto divide-y hairline">
                        {allTreesQuery.isLoading ? (
                          <div className="p-3 text-xs text-ink-400">Loading connections…</div>
                        ) : tileableConnections.length === 0 ? (
                          <div className="p-3 text-xs text-ink-500">No connections available.</div>
                        ) : (
                          tileableConnections.map(({ conn, dataSource: ds }) => (
                            <button
                              key={`${ds}:${conn.identifier}`}
                              type="button"
                              onClick={() => {
                                setTilePickerOpen(false)
                                setDrawerOpen(false)
                                onAddTile({
                                  id: conn.identifier,
                                  type: ClientTypes.CONNECTION,
                                  dataSource: ds,
                                })
                              }}
                              className="flex w-full items-center justify-between px-3 py-2 text-left text-xs text-ink-200 hover:bg-ink-800/60 hover:text-avocado-300"
                            >
                              <span className="truncate">{conn.name}</span>
                              <ProtocolBadge protocol={conn.protocol} />
                            </button>
                          ))
                        )}
                      </div>
                    )}
                  </section>

                  {/* Live editable connection parameters (onargv) */}
                  {editableArgEntries.length > 0 && (
                    <section className="space-y-2.5">
                      <h3 className="eyebrow">Live parameters</h3>
                      <div className="rounded-xl bg-ink-950/70 p-3 ring-1 ring-white/7 space-y-2.5">
                        {editableArgEntries.map(([name, val]) => (
                          <div key={name}>
                            <label className="block text-[0.6875rem] font-medium text-ink-400 mb-1 capitalize">
                              {name.replace(/[-_]+/g, ' ')}
                            </label>
                            <input
                              type="text"
                              value={val}
                              onChange={(e) => guac.setEditableArg(name, e.target.value)}
                              className="field py-1.5 text-xs font-mono"
                            />
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  <section className="space-y-2">
                    <h3 className="eyebrow">Session actions</h3>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          guac.sendKeyCombo([KEYSYMS.CTRL_L, KEYSYMS.ALT_L, KEYSYMS.DELETE])
                          setDrawerOpen(false)
                        }}
                        className="col-span-2 flex items-center justify-center gap-2 rounded-lg bg-ink-850 px-3 py-2 text-xs font-mono font-medium text-ink-200 border hairline hover:bg-ink-800 hover:text-avocado-300"
                      >
                        <KeyboardIcon className="w-3.5 h-3.5 text-ink-400" />
                        Send Ctrl + Alt + Del
                      </button>
                      <button
                        type="button"
                        onClick={toggleFullscreen}
                        className="flex items-center justify-center gap-2 rounded-lg bg-ink-850 px-3 py-2 text-xs font-medium text-ink-100 border hairline hover:bg-ink-800"
                      >
                        {isFullscreen ? (
                          <MinimizeIcon className="w-4 h-4 text-ink-400" />
                        ) : (
                          <MaximizeIcon className="w-4 h-4 text-ink-400" />
                        )}
                        {isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
                      </button>
                      <button
                        type="button"
                        onClick={handleReconnect}
                        className="flex items-center justify-center gap-2 rounded-lg bg-ink-850 px-3 py-2 text-xs font-medium text-ink-100 border hairline hover:bg-ink-800"
                      >
                        <RefreshIcon className="w-4 h-4 text-ink-400" />
                        Reconnect
                      </button>
                    </div>
                  </section>

                  {guac.joinedUsers.length > 0 && (
                    <section className="space-y-2">
                      <h3 className="eyebrow">Joined users</h3>
                      <div className="rounded-xl bg-ink-950/70 px-3 py-2.5 ring-1 ring-white/7 text-xs font-mono text-ink-200 space-y-1">
                        {guac.joinedUsers.map((u) => (
                          <div key={u}>{u}</div>
                        ))}
                      </div>
                    </section>
                  )}
                </>
              )}

              {activeTab === 'clipboard' && (
                <section className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="eyebrow">Remote clipboard</h3>
                    <button
                      type="button"
                      onClick={() => void guac.syncBrowserClipboardToRemote()}
                      className="text-xs font-medium text-avocado-300 hover:text-avocado-200"
                    >
                      Sync from browser
                    </button>
                  </div>
                  <p className="text-xs text-ink-400">
                    Text copied inside the remote session appears below. Editing or pasting here sends it
                    immediately to the remote clipboard.
                  </p>
                  <textarea
                    id="remote-clipboard-input"
                    rows={10}
                    value={guac.clipboard}
                    onChange={(e) => guac.sendClipboardToRemote(e.target.value)}
                    placeholder="Clipboard is empty…"
                    className="field font-mono text-xs resize-y"
                  />
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(guac.clipboard)
                          setClipboardCopiedFeedback(true)
                          window.setTimeout(() => setClipboardCopiedFeedback(false), 1500)
                        } catch {
                          /* clipboard unavailable */
                        }
                      }}
                      disabled={!guac.clipboard}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-ink-800 px-3 py-1.5 text-xs font-medium text-ink-100 hover:bg-ink-700 disabled:opacity-40"
                    >
                      {clipboardCopiedFeedback ? (
                        <>
                          <CheckIcon className="w-3.5 h-3.5 text-avocado-400" />
                          Copied
                        </>
                      ) : (
                        <>
                          <ClipboardIcon className="w-3.5 h-3.5" />
                          Copy to local clipboard
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => guac.sendClipboardToRemote('')}
                      disabled={!guac.clipboard}
                      className="text-xs text-ink-400 hover:text-ink-200 disabled:opacity-40"
                    >
                      Clear
                    </button>
                  </div>
                </section>
              )}

              {activeTab === 'input' && (
                <>
                  <section className="space-y-2.5">
                    <h3 className="eyebrow">Input method</h3>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(
                        [
                          { id: 'none', label: 'Hardware' },
                          { id: 'osk', label: 'On-screen' },
                          { id: 'text', label: 'Text / IME' },
                        ] as const
                      ).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => {
                            setInputMethod(m.id)
                            if (m.id !== 'none') setDrawerOpen(false)
                          }}
                          className={clsx(
                            'rounded-xl px-2.5 py-2 text-xs font-medium ring-1 transition-colors',
                            inputMethod === m.id
                              ? 'bg-avocado-900/60 ring-avocado-500/50 text-avocado-300'
                              : 'bg-ink-850 ring-white/7 text-ink-300 hover:bg-ink-800',
                          )}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                  </section>

                  <section className="space-y-2.5">
                    <h3 className="eyebrow">Key shortcuts</h3>
                    <p className="text-xs text-ink-400">
                      Send combinations that your browser or OS would otherwise intercept.
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      {SHORTCUTS.map((s) => (
                        <button
                          key={s.label}
                          type="button"
                          onClick={() => {
                            guac.sendKeyCombo(s.keys)
                            setDrawerOpen(false)
                          }}
                          className="rounded-xl bg-ink-850 px-3 py-2 text-xs font-mono font-medium text-ink-100 ring-1 ring-white/8 hover:bg-ink-800 hover:ring-avocado-500/40 transition-colors"
                        >
                          {s.label}
                        </button>
                      ))}
                    </div>
                  </section>

                  <section className="space-y-2.5">
                    <h3 className="eyebrow">Touch emulation</h3>
                    <div className="grid grid-cols-2 gap-2">
                      {(
                        [
                          {
                            id: 'touchpad',
                            title: 'Touchpad',
                            desc: 'Drag to move pointer, tap to click',
                          },
                          {
                            id: 'touchscreen',
                            title: 'Touchscreen',
                            desc: 'Tap directly where you want to click',
                          },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setTouchMode(opt.id)}
                          className={clsx(
                            'rounded-xl p-3 text-left ring-1 transition-colors',
                            touchMode === opt.id
                              ? 'bg-avocado-900/60 ring-avocado-500/50 text-ink-50'
                              : 'bg-ink-850 ring-white/7 text-ink-300 hover:bg-ink-800',
                          )}
                        >
                          <div className="text-xs font-semibold">{opt.title}</div>
                          <div className="mt-0.5 text-[0.6875rem] text-ink-400 leading-snug">
                            {opt.desc}
                          </div>
                        </button>
                      ))}
                    </div>
                  </section>
                </>
              )}

              {activeTab === 'files' && (
                <>
                  <section className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <h3 className="eyebrow">Upload files</h3>
                      {guac.uploads.some((u) => u.state !== 'uploading') && (
                        <button
                          type="button"
                          onClick={guac.clearCompletedUploads}
                          className="inline-flex items-center gap-1 text-xs text-ink-400 hover:text-ink-200"
                        >
                          <TrashIcon className="w-3 h-3" />
                          Clear finished
                        </button>
                      )}
                    </div>
                    <input
                      ref={uploadInputRef}
                      type="file"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files?.length) {
                          guac.uploadFiles(e.target.files)
                          e.target.value = ''
                        }
                      }}
                    />
                    <button
                      type="button"
                      disabled={guac.phase !== 'connected'}
                      onClick={() => uploadInputRef.current?.click()}
                      className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-ink-600 bg-ink-950/60 px-4 py-4 text-xs font-medium text-ink-200 transition-colors hover:border-avocado-500/60 hover:text-avocado-300 disabled:opacity-40"
                    >
                      <UploadIcon className="w-4 h-4" />
                      Choose files or drop anywhere on screen
                    </button>

                    {guac.uploads.length > 0 && (
                      <div className="space-y-2">
                        {guac.uploads.map((u) => {
                          const pct = u.size > 0 ? Math.min(100, Math.round((u.uploaded / u.size) * 100)) : 100
                          return (
                            <div
                              key={u.id}
                              className="rounded-xl bg-ink-950/70 px-3 py-2.5 ring-1 ring-white/7 text-xs space-y-1.5"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="truncate font-mono text-ink-100">{u.filename}</span>
                                <span className="shrink-0 text-[0.6875rem] text-ink-400">
                                  {u.state === 'done'
                                    ? formatBytes(u.size)
                                    : u.state === 'error'
                                      ? 'Failed'
                                      : `${pct}%`}
                                </span>
                              </div>
                              {u.state === 'uploading' && (
                                <div className="h-1 w-full overflow-hidden rounded-full bg-ink-800">
                                  <div
                                    className="h-full bg-avocado-400 transition-[width] duration-150"
                                    style={{ width: `${pct}%` }}
                                  />
                                </div>
                              )}
                              {u.state === 'done' && (
                                <div className="flex items-center gap-1 text-[0.6875rem] text-avocado-300">
                                  <CheckIcon className="w-3 h-3" />
                                  Uploaded
                                </div>
                              )}
                              {u.state === 'error' && (
                                <div className="text-[0.6875rem] text-danger-400">{u.error}</div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </section>

                  <section className="space-y-2.5">
                    <h3 className="eyebrow">Remote filesystems</h3>
                    {guac.filesystems.length === 0 ? (
                      <div className="rounded-xl bg-ink-950/60 px-3.5 py-5 text-center text-xs text-ink-400 ring-1 ring-white/7">
                        No remote filesystem exposed by this connection. Enable SFTP or RDP drive
                        redirection in the connection settings to browse files.
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {guac.filesystems.map((fs) => (
                          <FileBrowser
                            key={fs.id}
                            filesystem={fs}
                            tunnelUuid={guac.tunnelUuid}
                            onUploadToDirectory={(files, filesystem, directory) =>
                              guac.uploadFiles(files, { filesystem, directory })
                            }
                          />
                        ))}
                      </div>
                    )}
                  </section>
                </>
              )}
            </div>

            {/* Drawer footer */}
            <div className="border-t hairline bg-ink-950/50 p-3 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  guac.disconnect()
                  onBackHome()
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-ink-850 px-3 py-2 text-xs font-medium text-ink-200 ring-1 ring-white/8 hover:bg-ink-800 hover:text-ink-50"
              >
                <ArrowLeftIcon className="w-3.5 h-3.5" />
                Connections
              </button>
              <button
                type="button"
                onClick={() => {
                  setDrawerOpen(false)
                  guac.disconnect()
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-danger-900/80 px-3 py-2 text-xs font-semibold text-danger-400 ring-1 ring-danger-500/30 hover:bg-danger-900"
              >
                <PowerIcon className="w-3.5 h-3.5" />
                Disconnect
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Interactive required parameters prompt */}
      {guac.requiredParams && guac.requiredParams.length > 0 && (
        <RequiredParamsModal
          params={guac.requiredParams}
          onSubmit={guac.submitRequiredParams}
          onCancel={onBackHome}
        />
      )}

      {/* Connection status / error overlay */}
      {showOverlay && (
        <div className="absolute inset-0 z-25 flex items-center justify-center bg-ink-950/85 p-4 backdrop-blur-sm animate-[fade-in_160ms_ease-out]">
          <div className="surface-float w-full max-w-md p-7 ring-1 ring-white/10 text-center animate-[rise-in_200ms_ease-out]">
            {guac.phase === 'connecting' || guac.phase === 'waiting' ? (
              <>
                <div className="mx-auto mb-4 h-10 w-10 rounded-full border-2 border-ink-700 border-t-avocado-400 animate-spin" />
                <h1 className="text-base font-semibold text-ink-50">
                  {guac.phase === 'connecting' ? 'Connecting to Guacamole…' : 'Waiting for remote desktop…'}
                </h1>
                <p className="mt-1.5 text-sm text-ink-400">{displayName}</p>
                <button
                  type="button"
                  onClick={tiled ? onCloseTile : onBackHome}
                  className="mt-6 rounded-xl bg-ink-800 px-4 py-2 text-xs font-medium text-ink-200 ring-1 ring-white/10 hover:bg-ink-700"
                >
                  Cancel
                </button>
              </>
            ) : (
              <>
                <div
                  className={clsx(
                    'mx-auto mb-4 flex h-11 w-11 items-center justify-center rounded-2xl ring-1',
                    guac.error
                      ? 'bg-danger-900/80 text-danger-400 ring-danger-500/30'
                      : 'bg-ink-800 text-ink-300 ring-white/10',
                  )}
                >
                  {guac.error ? <AlertTriangleIcon className="w-5 h-5" /> : <PowerIcon className="w-5 h-5" />}
                </div>
                <h1 className="text-base font-semibold text-ink-50">
                  {watermarkTampered
                    ? 'Session closed: security watermark tampered'
                    : isIdleClosed
                      ? 'Session closed due to inactivity'
                      : guac.error
                        ? 'Connection error'
                        : 'Disconnected'}
                </h1>
                <p className="mt-2 text-sm text-ink-300 leading-relaxed">
                  {watermarkTampered
                    ? 'The organization session watermark was hidden or modified. Reconnect to restore a compliant session.'
                    : isIdleClosed
                      ? `Disconnected from ${displayName} after ${securityPolicy.idleTimeoutMinutes} minutes of inactivity per organization security policy.`
                      : (guac.error?.message ?? `You have been disconnected from ${displayName}.`)}
                </p>
                {guac.error?.code != null && (
                  <p className="mt-2 font-mono text-xs text-ink-500">
                    Status {formatStatusCode(guac.error.code)}
                  </p>
                )}
                {guac.reconnectIn !== null && (
                  <p className="mt-3 text-xs text-avocado-300">
                    Reconnecting automatically in {guac.reconnectIn}s…
                  </p>
                )}

                <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={handleReconnect}
                    className="inline-flex items-center gap-2 rounded-xl bg-avocado-500 px-4 py-2 text-xs font-semibold text-ink-950 hover:bg-avocado-400 transition-colors"
                  >
                    <RefreshIcon className="w-3.5 h-3.5" />
                    Reconnect
                  </button>
                  <button
                    type="button"
                    onClick={tiled ? onCloseTile : onBackHome}
                    className="inline-flex items-center gap-2 rounded-xl bg-ink-800 px-4 py-2 text-xs font-medium text-ink-100 ring-1 ring-white/10 hover:bg-ink-700 transition-colors"
                  >
                    <ArrowLeftIcon className="w-3.5 h-3.5" />
                    {tiled ? 'Close tile' : 'Connections'}
                  </button>
                  <button
                    type="button"
                    onClick={onLogout}
                    className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium text-ink-400 hover:bg-ink-800 hover:text-ink-100 transition-colors"
                  >
                    <LogOutIcon className="w-3.5 h-3.5" />
                    Sign out
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function RequiredParamsModal({
  params,
  onSubmit,
  onCancel,
}: {
  params: string[]
  onSubmit: (values: Record<string, string>) => void
  onCancel: () => void
}) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(params.map((p) => [p, ''])),
  )

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    onSubmit(values)
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="surface-float w-full max-w-sm p-6 ring-1 ring-white/10 animate-[rise-in_180ms_ease-out]">
        <h2 className="text-base font-semibold text-ink-50">Credentials required</h2>
        <p className="mt-1 text-xs text-ink-400">
          The remote host requested additional parameters to continue connecting.
        </p>
        <form onSubmit={handleSubmit} className="mt-4 space-y-3.5">
          {params.map((name, i) => {
            const isSecret = /pass|secret|key|pin|token/i.test(name)
            return (
              <div key={name}>
                <label
                  htmlFor={`param-${name}`}
                  className="block text-xs font-medium text-ink-300 mb-1 capitalize"
                >
                  {name.replace(/[-_]+/g, ' ')}
                </label>
                <input
                  id={`param-${name}`}
                  type={isSecret ? 'password' : 'text'}
                  autoFocus={i === 0}
                  value={values[name] ?? ''}
                  onChange={(e) => setValues((v) => ({ ...v, [name]: e.target.value }))}
                  required
                  className="field"
                />
              </div>
            )
          })}
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-xl px-3.5 py-2 text-xs font-medium text-ink-300 hover:bg-ink-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-xl bg-avocado-500 px-4 py-2 text-xs font-semibold text-ink-950 hover:bg-avocado-400"
            >
              Continue
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
