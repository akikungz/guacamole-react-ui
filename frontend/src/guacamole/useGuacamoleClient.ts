import { useCallback, useEffect, useRef, useState } from 'react'
import Guacamole from 'guacamole-common-js'
import {
  buildShareLink,
  getTunnelSharingCredentials,
  getTunnelSharingProfiles,
} from '../api/endpoints'
import type { SharingProfile } from '../api/types'
import { httpTunnelUrl, RECONNECT_COUNTDOWN_SECONDS, websocketTunnelUrl } from '../config'
import type { ClientIdentifier } from '../lib/clientIdentifier'
import { installGuacamoleCanvasPatch } from './canvasPatch'
import { buildConnectString } from './capabilities'
import {
  downloadGuacamoleStream,
  uploadFileToGuacamole,
  type FileUploadEntry,
  type RemoteFilesystem,
} from './fileTransfer'
import {
  CLIENT_AUTO_RECONNECT_CODES,
  describeClientError,
  describeTunnelError,
  TUNNEL_AUTO_RECONNECT_CODES,
} from './statusMessages'

export type ConnectionPhase =
  | 'connecting'
  | 'waiting'
  | 'connected'
  | 'disconnected'
  | 'client_error'
  | 'tunnel_error'

export type TouchInputMode = 'touchpad' | 'touchscreen'

export interface ClientErrorInfo {
  source: 'client' | 'tunnel'
  code: number | null
  message: string
  canAutoReconnect: boolean
}

export interface UseGuacamoleClientOptions {
  identifier: ClientIdentifier
  token: string
  /** Optional server-issued access justification grant token. */
  accessGrant?: string
  /** Element into which Guacamole's display DOM node is mounted. */
  displayHostRef: React.RefObject<HTMLDivElement | null>
  /** Outer viewport container used for sizing and fit-to-screen calculations. */
  viewportRef: React.RefObject<HTMLDivElement | null>
  /** When true (e.g. drawer or modal open, or unfocused tile), remote keyboard capture is paused. */
  inputPaused: boolean
  touchMode: TouchInputMode
  /** Callback fired on Ctrl+Alt+Shift to toggle the control drawer. */
  onToggleMenu: () => void
  /** Callback fired when the user clicks/focuses this display tile. */
  onFocus?: () => void
  /** Callback fired periodically with a JPEG data-URL thumbnail of the display. */
  onThumbnail?: (dataUrl: string) => void
  /** Callback fired when remote server sends a window/session title. */
  onRemoteTitle?: (title: string) => void
}

const THUMBNAIL_INTERVAL_MS = 10_000
const AUDIO_INPUT_MIMETYPE = 'audio/L16;rate=44100,channels=2'

export const KEYSYMS = {
  BACKSPACE: 0xff08,
  TAB: 0xff09,
  RETURN: 0xff0d,
  ESCAPE: 0xff1b,
  DELETE: 0xffff,
  CTRL_L: 0xffe3,
  ALT_L: 0xffe9,
  SHIFT_L: 0xffe1,
  SUPER_L: 0xffeb,
  C: 0x0063,
  V: 0x0076,
  L: 0x006c,
} as const

function captureThumbnail(display: Guacamole.Display): string | null {
  try {
    const w = display.getWidth()
    const h = display.getHeight()
    if (!w || !h) return null
    const flat = display.flatten()
    const targetW = 360
    const targetH = Math.max(1, Math.round((h / w) * targetW))
    const canvas = document.createElement('canvas')
    canvas.width = targetW
    canvas.height = targetH
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(flat, 0, 0, targetW, targetH)
    return canvas.toDataURL('image/jpeg', 0.72)
  } catch {
    return null
  }
}

function isEditableElement(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false
  const tag = el.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable
}

export function useGuacamoleClient(options: UseGuacamoleClientOptions) {
  const {
    identifier,
    token,
    accessGrant,
    displayHostRef,
    viewportRef,
    inputPaused,
    touchMode,
    onToggleMenu,
    onFocus,
    onThumbnail,
    onRemoteTitle,
  } = options

  const [phase, setPhase] = useState<ConnectionPhase>('connecting')
  const [unstable, setUnstable] = useState(false)
  const [error, setError] = useState<ClientErrorInfo | null>(null)
  const [reconnectIn, setReconnectIn] = useState<number | null>(null)
  const [attempt, setAttempt] = useState(0)

  const [clipboard, setClipboardState] = useState('')
  const [uploads, setUploads] = useState<FileUploadEntry[]>([])
  const [filesystems, setFilesystems] = useState<RemoteFilesystem[]>([])
  const [requiredParams, setRequiredParams] = useState<string[] | null>(null)
  const [editableArgs, setEditableArgs] = useState<Record<string, string>>({})
  const [sharingProfiles, setSharingProfiles] = useState<SharingProfile[]>([])
  const [joinedUsers, setJoinedUsers] = useState<string[]>([])
  const [displaySize, setDisplaySize] = useState<{ width: number; height: number }>({ width: 0, height: 0 })
  const [autoFit, setAutoFit] = useState(true)
  const [scale, setScale] = useState(1)
  const [tunnelUuid, setTunnelUuid] = useState<string | null>(null)

  const clientRef = useRef<Guacamole.Client | null>(null)
  const tunnelRef = useRef<Guacamole.Tunnel | null>(null)
  const keyboardRef = useRef<Guacamole.Keyboard | null>(null)
  const inputPausedRef = useRef(inputPaused)
  const touchModeRef = useRef(touchMode)
  const autoFitRef = useRef(autoFit)
  const scaleRef = useRef(scale)
  const multiTouchRef = useRef(0)
  const onToggleMenuRef = useRef(onToggleMenu)
  const onFocusRef = useRef(onFocus)
  const onThumbnailRef = useRef(onThumbnail)
  const onRemoteTitleRef = useRef(onRemoteTitle)
  const lastThumbRef = useRef(0)
  const lastRemoteClipboardRef = useRef<string | null>(null)
  const accessGrantRef = useRef(accessGrant)

  useEffect(() => {
    accessGrantRef.current = accessGrant
  }, [accessGrant])

  useEffect(() => {
    inputPausedRef.current = inputPaused
    if (inputPaused) keyboardRef.current?.reset()
  }, [inputPaused])

  useEffect(() => {
    touchModeRef.current = touchMode
  }, [touchMode])

  useEffect(() => {
    autoFitRef.current = autoFit
  }, [autoFit])

  useEffect(() => {
    scaleRef.current = scale
  }, [scale])

  useEffect(() => {
    onToggleMenuRef.current = onToggleMenu
    onFocusRef.current = onFocus
    onThumbnailRef.current = onThumbnail
    onRemoteTitleRef.current = onRemoteTitle
  }, [onToggleMenu, onFocus, onThumbnail, onRemoteTitle])

  // Apply display scaling whenever scale, autoFit, displaySize, or viewport size changes.
  const applyScale = useCallback(() => {
    const client = clientRef.current
    const viewport = viewportRef.current
    if (!client || !viewport) return
    const display = client.getDisplay()
    const dw = display.getWidth()
    const dh = display.getHeight()
    if (!dw || !dh) return

    const vw = viewport.clientWidth
    const vh = viewport.clientHeight
    if (!vw || !vh) return

    if (autoFitRef.current) {
      const fit = Math.min(vw / dw, vh / dh)
      display.scale(fit)
      setScale(fit)
    } else {
      display.scale(scaleRef.current)
    }
  }, [viewportRef])

  useEffect(() => {
    applyScale()
  }, [autoFit, scale, displaySize, applyScale])

  const sendClipboardToRemote = useCallback((text: string) => {
    const client = clientRef.current
    if (!client) return
    setClipboardState(text)
    if (text === lastRemoteClipboardRef.current) return
    try {
      const stream = client.createClipboardStream('text/plain')
      const writer = new Guacamole.StringWriter(stream)
      writer.sendText(text)
      writer.sendEnd()
    } catch {
      /* ignore if disconnected */
    }
  }, [])

  // Pull browser clipboard into remote session (if user granted permission).
  const syncBrowserClipboardToRemote = useCallback(async () => {
    if (!navigator.clipboard?.readText) return
    try {
      const text = await navigator.clipboard.readText()
      if (text && text !== lastRemoteClipboardRef.current) {
        sendClipboardToRemote(text)
      }
    } catch {
      /* clipboard permission denied or unfocused — silent */
    }
  }, [sendClipboardToRemote])

  // Main connection lifecycle effect.
  useEffect(() => {
    installGuacamoleCanvasPatch()
    const host = displayHostRef.current
    const viewport = viewportRef.current
    if (!host || !viewport) return

    let disposed = false
    let isClientConnected = false
    let localCursor = false
    let fsCounter = 0
    const userConnections = new Map<string, Set<string>>()

    const initialDpr = window.devicePixelRatio || 1
    const initialCssW = viewport.clientWidth || window.innerWidth
    const initialCssH = viewport.clientHeight || window.innerHeight
    let lastSentWidth = Math.max(1, Math.floor(initialCssW * initialDpr))
    let lastSentHeight = Math.max(1, Math.floor(initialCssH * initialDpr))

    const sendViewportSizeIfChanged = () => {
      if (disposed || !isClientConnected || !viewportRef.current) return
      const dpr = window.devicePixelRatio || 1
      const w = Math.floor(viewportRef.current.clientWidth * dpr)
      const h = Math.floor(viewportRef.current.clientHeight * dpr)
      if (w > 0 && h > 0 && (w !== lastSentWidth || h !== lastSentHeight)) {
        lastSentWidth = w
        lastSentHeight = h
        client.sendSize(w, h)
      }
    }

    setPhase('connecting')
    setUnstable(false)
    setError(null)
    setReconnectIn(null)
    setFilesystems([])
    setRequiredParams(null)
    setEditableArgs({})
    setSharingProfiles([])
    setJoinedUsers([])
    setDisplaySize({ width: 0, height: 0 })
    setTunnelUuid(null)
    multiTouchRef.current = 0

    const tunnel: Guacamole.Tunnel =
      typeof WebSocket !== 'undefined'
        ? new Guacamole.ChainedTunnel(
            new Guacamole.WebSocketTunnel(websocketTunnelUrl()),
            new Guacamole.HTTPTunnel(httpTunnelUrl()),
          )
        : new Guacamole.HTTPTunnel(httpTunnelUrl())

    const client = new Guacamole.Client(tunnel)
    clientRef.current = client
    tunnelRef.current = tunnel

    const display = client.getDisplay()
    const displayEl = display.getElement()
    host.innerHTML = ''
    host.appendChild(displayEl)

    // --- Tunnel events ---
    tunnel.onuuid = (uuid) => {
      if (disposed) return
      setTunnelUuid(uuid)
      getTunnelSharingProfiles(uuid)
        .then((map) => {
          if (!disposed) setSharingProfiles(Object.values(map ?? {}))
        })
        .catch(() => {
          /* sharing not enabled or no sharing profiles for this connection */
        })
    }

    tunnel.onstatechange = (state) => {
      if (disposed) return
      switch (state) {
        case Guacamole.Tunnel.State.CONNECTING:
          setPhase('connecting')
          break
        case Guacamole.Tunnel.State.OPEN:
          setUnstable(false)
          break
        case Guacamole.Tunnel.State.UNSTABLE:
          setUnstable(true)
          break
        case Guacamole.Tunnel.State.CLOSED:
          setPhase((prev) =>
            prev === 'client_error' || prev === 'tunnel_error' ? prev : 'disconnected',
          )
          break
      }
    }

    tunnel.onerror = (status) => {
      if (disposed) return
      const code = status.code ?? null
      const canAutoReconnect = code != null && TUNNEL_AUTO_RECONNECT_CODES.has(code)
      setError({
        source: 'tunnel',
        code,
        message: describeTunnelError(code),
        canAutoReconnect,
      })
      setReconnectIn(canAutoReconnect ? RECONNECT_COUNTDOWN_SECONDS : null)
      setPhase('tunnel_error')
    }

    // --- Audio input helper (best-effort microphone redirection) ---
    const requestAudioStream = () => {
      if (disposed) return
      try {
        const stream = client.createAudioStream(AUDIO_INPUT_MIMETYPE)
        const recorder = Guacamole.AudioRecorder.getInstance(stream, AUDIO_INPUT_MIMETYPE)
        if (!recorder) {
          stream.sendEnd()
        } else {
          recorder.onclose = () => requestAudioStream()
        }
      } catch {
        /* browser lacks Web Audio / mic support */
      }
    }

    // --- Client events ---
    client.onstatechange = (state) => {
      if (disposed) return
      switch (state) {
        case Guacamole.Client.State.CONNECTING:
          isClientConnected = false
          setPhase('connecting')
          break
        case Guacamole.Client.State.WAITING:
          isClientConnected = false
          setPhase('waiting')
          break
        case Guacamole.Client.State.CONNECTED:
          isClientConnected = true
          setPhase('connected')
          setError(null)
          setReconnectIn(null)
          sendViewportSizeIfChanged()
          syncBrowserClipboardToRemote()
          requestAudioStream()
          break
        case Guacamole.Client.State.DISCONNECTED: {
          isClientConnected = false
          const thumb = captureThumbnail(display)
          if (thumb) onThumbnailRef.current?.(thumb)
          setPhase((prev) =>
            prev === 'client_error' || prev === 'tunnel_error' ? prev : 'disconnected',
          )
          break
        }
      }
    }

    client.onerror = (status) => {
      if (disposed) return
      const code = status.code ?? null
      const canAutoReconnect = code != null && CLIENT_AUTO_RECONNECT_CODES.has(code)
      client.disconnect()
      setError({
        source: 'client',
        code,
        message: describeClientError(code),
        canAutoReconnect,
      })
      setReconnectIn(canAutoReconnect ? RECONNECT_COUNTDOWN_SECONDS : null)
      setPhase('client_error')
    }

    client.onname = (name) => {
      if (!disposed && name) onRemoteTitleRef.current?.(name)
    }

    client.onrequired = (params) => {
      if (!disposed) setRequiredParams(params)
    }

    client.onmultitouch = (_layer, touches) => {
      if (!disposed) multiTouchRef.current = touches
    }

    client.onjoin = (id, username) => {
      if (disposed) return
      let set = userConnections.get(username)
      if (!set) {
        set = new Set()
        userConnections.set(username, set)
      }
      set.add(id)
      setJoinedUsers(Array.from(userConnections.keys()))
    }

    client.onleave = (id, username) => {
      if (disposed) return
      const set = userConnections.get(username)
      if (set) {
        set.delete(id)
        if (set.size === 0) userConnections.delete(username)
      }
      setJoinedUsers(Array.from(userConnections.keys()))
    }

    client.onsync = () => {
      if (disposed) return
      const now = Date.now()
      if (now - lastThumbRef.current >= THUMBNAIL_INTERVAL_MS) {
        lastThumbRef.current = now
        const thumb = captureThumbnail(display)
        if (thumb) onThumbnailRef.current?.(thumb)
      }
    }

    client.onclipboard = (stream, mimetype) => {
      if (disposed) return
      if (!/^text\//.test(mimetype)) return
      const reader = new Guacamole.StringReader(stream)
      let text = ''
      reader.ontext = (chunk) => {
        text += chunk
      }
      reader.onend = () => {
        if (disposed) return
        lastRemoteClipboardRef.current = text
        setClipboardState(text)
        if (navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(text).catch(() => {})
        }
      }
    }

    client.onfile = (stream, _mimetype, filename) => {
      if (disposed || !tunnel.uuid) return
      downloadGuacamoleStream(tunnel.uuid, stream, filename)
    }

    client.onfilesystem = (object, name) => {
      if (disposed) return
      fsCounter += 1
      const fsId = `${fsCounter}-${name}`
      setFilesystems((prev) => [...prev, { id: fsId, name: name || 'Filesystem', object }])
    }

    client.onargv = (stream, mimetype, name) => {
      if (disposed || mimetype !== 'text/plain') return
      const reader = new Guacamole.StringReader(stream)
      let val = ''
      reader.ontext = (chunk) => {
        val += chunk
      }
      reader.onend = () => {
        if (!disposed) {
          setEditableArgs((prev) => ({ ...prev, [name]: val }))
        }
      }
    }

    // --- Display events ---
    display.onresize = (width, height) => {
      if (disposed) return
      setDisplaySize({ width, height })
      applyScale()
    }

    // --- Mouse & Touch ---
    const mouse = new Guacamole.Mouse(displayEl)
    const touchScreen = new Guacamole.Mouse.Touchscreen(displayEl)
    const touchPad = new Guacamole.Mouse.Touchpad(displayEl)
    const multiTouch = new Guacamole.Touch(displayEl)

    display.oncursor = (canvas, x, y) => {
      localCursor = mouse.setCursor(canvas, x, y)
    }

    const handleMouse = (e: Guacamole.Event) => {
      const me = e as Guacamole.Mouse.Event
      if (me.type === 'mousedown') {
        onFocusRef.current?.()
        if (document.activeElement instanceof HTMLElement && isEditableElement(document.activeElement)) {
          document.activeElement.blur()
        }
        window.focus()
      }
      display.showCursor(!localCursor)
      client.sendMouseState(me.state, true)
    }

    mouse.onEach(['mousedown', 'mousemove', 'mouseup'], handleMouse)
    mouse.on('mouseout', () => display.showCursor(false))

    const handleEmulatedMouse = (e: Guacamole.Event) => {
      const me = e as Guacamole.Mouse.Event
      display.showCursor(true)
      client.sendMouseState(me.state, true)
    }

    const handleTouch = (e: Guacamole.Event) => {
      const te = e as Guacamole.Touch.Event
      display.showCursor(false)
      client.sendTouchState(te.state, true)
    }

    // Attach touch handlers dynamically via wrapper so switching mode works seamlessly.
    const onTouchScreenEvent = (e: Guacamole.Event) => {
      if (multiTouchRef.current === 0 && touchModeRef.current === 'touchscreen') handleEmulatedMouse(e)
    }
    const onTouchPadEvent = (e: Guacamole.Event) => {
      if (multiTouchRef.current === 0 && touchModeRef.current === 'touchpad') handleEmulatedMouse(e)
    }
    touchScreen.onEach(['mousedown', 'mousemove', 'mouseup'], onTouchScreenEvent)
    touchPad.onEach(['mousedown', 'mousemove', 'mouseup'], onTouchPadEvent)
    multiTouch.onEach(['touchstart', 'touchmove', 'touchend'], (e) => {
      if (multiTouchRef.current > 0) handleTouch(e)
    })

    // --- Keyboard ---
    const keyboard = new Guacamole.Keyboard(document)
    keyboardRef.current = keyboard

    const onMenuHotkey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.altKey && e.shiftKey && !e.metaKey) {
        e.preventDefault()
        e.stopPropagation()
        keyboard.reset()
        onToggleMenuRef.current()
      }
    }
    window.addEventListener('keydown', onMenuHotkey, true)

    keyboard.onkeydown = (keysym) => {
      if (inputPausedRef.current || isEditableElement(document.activeElement)) return true
      client.sendKeyEvent(1, keysym)
      return false
    }

    keyboard.onkeyup = (keysym) => {
      if (inputPausedRef.current || isEditableElement(document.activeElement)) return
      client.sendKeyEvent(0, keysym)
    }

    const onWindowBlur = () => keyboard.reset()
    const onWindowFocus = () => {
      if (!inputPausedRef.current) syncBrowserClipboardToRemote()
    }
    window.addEventListener('blur', onWindowBlur)
    window.addEventListener('focus', onWindowFocus)

    // --- Resize observer: fit display + sendSize to remote (debounced, post-CONNECTED) ---
    let resizeTimer: number | null = null
    const resizeObserver = new ResizeObserver(() => {
      applyScale()
      if (resizeTimer) window.clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(() => {
        sendViewportSizeIfChanged()
      }, 220)
    })
    resizeObserver.observe(viewport)

    // --- Kick off connection ---
    buildConnectString({
      token,
      dataSource: identifier.dataSource,
      id: identifier.id,
      type: identifier.type,
      width: initialCssW,
      height: initialCssH,
      accessGrant: accessGrantRef.current,
    }).then((connectString) => {
      if (disposed) return
      client.connect(connectString)
    })

    return () => {
      disposed = true
      if (resizeTimer) window.clearTimeout(resizeTimer)
      resizeObserver.disconnect()
      window.removeEventListener('keydown', onMenuHotkey, true)
      window.removeEventListener('blur', onWindowBlur)
      window.removeEventListener('focus', onWindowFocus)
      keyboard.reset()
      keyboard.onkeydown = null
      keyboard.onkeyup = null
      keyboardRef.current = null
      try {
        client.disconnect()
      } catch {
        /* ignore */
      }
      clientRef.current = null
      tunnelRef.current = null
      host.innerHTML = ''
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identifier.dataSource, identifier.id, identifier.type, token, attempt])

  // Auto-reconnect countdown when an auto-reconnectable error occurs.
  const canAutoReconnect = Boolean(error?.canAutoReconnect)
  useEffect(() => {
    if (!canAutoReconnect) return
    let remaining = RECONNECT_COUNTDOWN_SECONDS
    const id = window.setInterval(() => {
      remaining -= 1
      if (remaining <= 0) {
        window.clearInterval(id)
        setReconnectIn(null)
        setAttempt((n) => n + 1)
      } else {
        setReconnectIn(remaining)
      }
    }, 1000)
    return () => {
      window.clearInterval(id)
    }
  }, [canAutoReconnect, error])

  const reconnect = useCallback(() => {
    setReconnectIn(null)
    setError(null)
    setAttempt((n) => n + 1)
  }, [])

  const disconnect = useCallback(() => {
    setReconnectIn(null)
    try {
      clientRef.current?.disconnect()
    } catch {
      /* ignore */
    }
    setPhase('disconnected')
  }, [])

  const sendKeyEvent = useCallback((pressed: 0 | 1, keysym: number) => {
    clientRef.current?.sendKeyEvent(pressed, keysym)
  }, [])

  const sendKeyCombo = useCallback((keysyms: number[]) => {
    const client = clientRef.current
    if (!client) return
    keysyms.forEach((k) => client.sendKeyEvent(1, k))
    ;[...keysyms].reverse().forEach((k) => client.sendKeyEvent(0, k))
  }, [])

  const sendText = useCallback((text: string) => {
    const client = clientRef.current
    if (!client) return
    for (const ch of text) {
      const cp = ch.codePointAt(0)
      if (cp == null) continue
      const keysym =
        ch === '\n' || ch === '\r'
          ? KEYSYMS.RETURN
          : ch === '\t'
            ? KEYSYMS.TAB
            : cp >= 0x20 && cp <= 0xff
              ? cp
              : 0x01000000 | cp
      client.sendKeyEvent(1, keysym)
      client.sendKeyEvent(0, keysym)
    }
  }, [])

  const setEditableArg = useCallback((name: string, value: string) => {
    const client = clientRef.current
    if (!client) return
    const stream = client.createArgumentValueStream('text/plain', name)
    const writer = new Guacamole.StringWriter(stream)
    writer.sendText(value)
    writer.sendEnd()
    setEditableArgs((prev) => ({ ...prev, [name]: value }))
  }, [])

  const generateShareLink = useCallback(async (profileId: string): Promise<string> => {
    const uuid = tunnelRef.current?.uuid
    if (!uuid) throw new Error('Tunnel is not connected.')
    const creds = await getTunnelSharingCredentials(uuid, profileId)
    return buildShareLink(creds)
  }, [])

  const submitRequiredParams = useCallback((values: Record<string, string>) => {
    const client = clientRef.current
    if (!client) return
    for (const [name, value] of Object.entries(values)) {
      const stream = client.createArgumentValueStream('text/plain', name)
      const writer = new Guacamole.StringWriter(stream)
      writer.sendText(value)
      writer.sendEnd()
    }
    setRequiredParams(null)
  }, [])

  const uploadFiles = useCallback(
    (files: FileList | File[], target?: { filesystem: RemoteFilesystem; directory: string }) => {
      const client = clientRef.current
      const tunnel = tunnelRef.current
      if (!client || !tunnel?.uuid) return
      const uuid = tunnel.uuid

      Array.from(files).forEach((file) => {
        const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
        const entry: FileUploadEntry = {
          id,
          filename: file.name,
          mimetype: file.type || 'application/octet-stream',
          size: file.size,
          uploaded: 0,
          state: 'uploading',
        }
        setUploads((prev) => [entry, ...prev])

        const dir = target?.directory.replace(/\/+$/, '') ?? ''
        const streamName = target ? `${dir}/${file.name}` : undefined

        uploadFileToGuacamole({
          client,
          tunnelUuid: uuid,
          file,
          object: target?.filesystem.object,
          streamName,
          onProgress: (uploaded) => {
            setUploads((prev) => prev.map((u) => (u.id === id ? { ...u, uploaded } : u)))
          },
          onComplete: () => {
            setUploads((prev) =>
              prev.map((u) => (u.id === id ? { ...u, uploaded: u.size, state: 'done' } : u)),
            )
          },
          onError: (msg) => {
            setUploads((prev) =>
              prev.map((u) => (u.id === id ? { ...u, state: 'error', error: msg } : u)),
            )
          },
        })
      })
    },
    [],
  )

  const clearCompletedUploads = useCallback(() => {
    setUploads((prev) => prev.filter((u) => u.state === 'uploading'))
  }, [])

  const zoomIn = useCallback(() => {
    setAutoFit(false)
    setScale((s) => Math.min(3, Math.round((s + 0.15) * 100) / 100))
  }, [])

  const zoomOut = useCallback(() => {
    setAutoFit(false)
    setScale((s) => Math.max(0.25, Math.round((s - 0.15) * 100) / 100))
  }, [])

  const resetZoom100 = useCallback(() => {
    setAutoFit(false)
    setScale(1)
  }, [])

  return {
    phase,
    unstable,
    error,
    reconnectIn,
    clipboard,
    uploads,
    filesystems,
    requiredParams,
    editableArgs,
    sharingProfiles,
    joinedUsers,
    displaySize,
    autoFit,
    scale,
    tunnelUuid,
    reconnect,
    disconnect,
    sendClipboardToRemote,
    syncBrowserClipboardToRemote,
    sendKeyEvent,
    sendKeyCombo,
    sendText,
    setEditableArg,
    generateShareLink,
    submitRequiredParams,
    uploadFiles,
    clearCompletedUploads,
    setAutoFit,
    zoomIn,
    zoomOut,
    resetZoom100,
  }
}
