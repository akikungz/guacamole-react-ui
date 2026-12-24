import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import Guacamole from 'guacamole-common-js'
import { auditorRecordingLogUrl } from '../api/customApi'
import { recordingLogUrl } from '../api/endpoints'
import { currentToken } from '../api/http'
import { useSession } from '../auth/useAuth'
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  MaximizeIcon,
  MinimizeIcon,
  PauseIcon,
  PlayIcon,
  ShieldIcon,
} from '../components/Icons'
import { SessionWatermark } from '../components/SessionWatermark'
import { installGuacamoleCanvasPatch } from '../guacamole/canvasPatch'
import { formatDuration } from '../lib/format'

export function RecordingPlayerPage() {
  const { dataSource = '', identifier = '', name = '' } = useParams()
  const [searchParams] = useSearchParams()
  const isAuditorMode = searchParams.get('mode') === 'auditor'
  const session = useSession()
  const viewportRef = useRef<HTMLDivElement>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  const recordingRef = useRef<Guacamole.SessionRecording | null>(null)
  const seekingRef = useRef(false)
  const queuedSeekRef = useRef<number | null>(null)

  const [playing, setPlaying] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [position, setPosition] = useState(0)
  const [duration, setDuration] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [isFullscreen, setIsFullscreen] = useState(false)

  useEffect(() => {
    document.title = `Recording · ${name} · Guacamole`
  }, [name])

  const fitDisplay = useCallback(() => {
    const rec = recordingRef.current
    const viewport = viewportRef.current
    if (!rec || !viewport) return
    const display = rec.getDisplay()
    const dw = display.getWidth()
    const dh = display.getHeight()
    if (!dw || !dh) return
    const scale = Math.min(viewport.clientWidth / dw, viewport.clientHeight / dh)
    display.scale(scale)
  }, [])

  useEffect(() => {
    installGuacamoleCanvasPatch()
    const host = hostRef.current
    const viewport = viewportRef.current
    if (!host || !viewport) return

    let disposed = false
    seekingRef.current = false
    queuedSeekRef.current = null
    const url = isAuditorMode
      ? auditorRecordingLogUrl(identifier, name)
      : recordingLogUrl(dataSource, identifier, name)
    const token = currentToken() ?? ''
    const tunnel = new Guacamole.StaticHTTPTunnel(url, false, { 'Guacamole-Token': token })
    const recording = new Guacamole.SessionRecording(tunnel)
    recordingRef.current = recording

    const display = recording.getDisplay()
    host.innerHTML = ''
    host.appendChild(display.getElement())

    display.onresize = () => fitDisplay()

    recording.onload = () => {
      if (disposed) return
      setLoaded(true)
      setDuration(recording.getDuration())
      fitDisplay()
    }
    recording.onprogress = (dur) => {
      if (!disposed) setDuration(dur)
    }
    recording.onplay = () => {
      if (!disposed) setPlaying(true)
    }
    recording.onpause = () => {
      if (!disposed) setPlaying(false)
    }
    recording.onseek = (millis) => {
      if (!disposed) setPosition(millis)
    }
    recording.onerror = (msg) => {
      if (!disposed) setError(msg || 'Unable to load session recording.')
    }

    recording.connect()

    const ro = new ResizeObserver(() => fitDisplay())
    ro.observe(viewport)

    return () => {
      disposed = true
      ro.disconnect()
      try {
        recording.pause()
        recording.disconnect()
      } catch {
        /* ignore */
      }
      recordingRef.current = null
      seekingRef.current = false
      queuedSeekRef.current = null
      host.innerHTML = ''
    }
  }, [dataSource, identifier, name, isAuditorMode, fitDisplay])

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', onFs)
    return () => document.removeEventListener('fullscreenchange', onFs)
  }, [])

  const togglePlay = () => {
    const rec = recordingRef.current
    if (!rec) return
    if (rec.isPlaying()) rec.pause()
    else rec.play()
  }

  const handleSeek = (millis: number) => {
    const rec = recordingRef.current
    if (!rec) return
    setPosition(millis)
    if (seekingRef.current) {
      queuedSeekRef.current = millis
      return
    }
    const step = (targetMs: number) => {
      if (recordingRef.current !== rec) {
        seekingRef.current = false
        queuedSeekRef.current = null
        return
      }
      seekingRef.current = true
      rec.seek(targetMs, () => {
        if (recordingRef.current !== rec) {
          seekingRef.current = false
          queuedSeekRef.current = null
          return
        }
        const next = queuedSeekRef.current
        if (next !== null) {
          queuedSeekRef.current = null
          step(next)
        } else {
          seekingRef.current = false
        }
      })
    }
    step(millis)
  }

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {})
    else document.exitFullscreen?.().catch(() => {})
  }

  return (
    <div className="h-full flex flex-col bg-ink-950 select-none">
      {/* Top bar */}
      <header className="flex items-center justify-between gap-4 border-b hairline bg-ink-900/90 px-4 py-2.5">
        <div className="flex items-center gap-3 min-w-0">
          <Link
            to={`/settings/${encodeURIComponent(dataSource)}/history`}
            className="inline-flex items-center gap-1.5 rounded-lg bg-ink-850 px-2.5 py-1.5 text-xs font-medium text-ink-200 ring-1 ring-white/8 hover:bg-ink-800"
          >
            <ArrowLeftIcon className="w-3.5 h-3.5" />
            History
          </Link>
          <span className="truncate font-mono text-xs text-ink-200">{name}</span>
          <span className="hidden sm:inline-flex items-center gap-1 rounded bg-avocado-500/15 px-2 py-0.5 text-[0.65rem] font-semibold uppercase tracking-wider text-avocado-300 ring-1 ring-avocado-500/30">
            <ShieldIcon className="w-3 h-3" />
            Audit Playback
          </span>
          {!loaded && !error && <span className="text-xs text-ink-400">Loading recording…</span>}
        </div>

        <button
          type="button"
          onClick={toggleFullscreen}
          className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-100"
          aria-label="Toggle fullscreen"
        >
          {isFullscreen ? <MinimizeIcon className="w-4 h-4" /> : <MaximizeIcon className="w-4 h-4" />}
        </button>
      </header>

      {/* Canvas stage */}
      <div ref={viewportRef} className="relative flex-1 flex items-center justify-center overflow-hidden p-3">
        <div ref={hostRef} className="guac-display" />
        <SessionWatermark
          username={session.username}
          connectionName={name}
          subtextOverride="AUDIT PLAYBACK"
          guard
        />
        {error && (
          <div className="absolute inset-0 flex items-center justify-center bg-ink-950/90 p-4">
            <div className="surface-float max-w-md w-full p-6 text-center ring-1 ring-danger-500/30">
              <AlertTriangleIcon className="mx-auto mb-3 w-7 h-7 text-danger-400" />
              <h1 className="text-sm font-semibold text-ink-100">Recording unavailable</h1>
              <p className="mt-1.5 text-xs text-ink-400">{error}</p>
            </div>
          </div>
        )}
      </div>

      {/* Transport bar */}
      <footer className="border-t hairline bg-ink-900/95 px-4 py-3">
        <div className="mx-auto flex max-w-4xl items-center gap-3">
          <button
            type="button"
            disabled={Boolean(error)}
            onClick={togglePlay}
            aria-label={playing ? 'Pause' : 'Play'}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-avocado-500 text-ink-950 hover:bg-avocado-400 disabled:opacity-40"
          >
            {playing ? <PauseIcon className="w-4 h-4" /> : <PlayIcon className="w-4 h-4" />}
          </button>

          <span className="font-mono text-xs text-ink-300 w-16 text-right">
            {formatDuration(position)}
          </span>

          <input
            type="range"
            min={0}
            max={Math.max(1, duration)}
            value={position}
            onChange={(e) => handleSeek(Number(e.target.value))}
            aria-label="Playback position"
            className="flex-1 accent-avocado-500 cursor-pointer"
          />

          <span className="font-mono text-xs text-ink-400 w-16">
            {formatDuration(duration)}
          </span>
        </div>
      </footer>
    </div>
  )
}
