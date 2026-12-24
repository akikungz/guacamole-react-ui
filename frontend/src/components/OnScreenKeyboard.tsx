import { useEffect, useRef, useState } from 'react'
import Guacamole from 'guacamole-common-js'
import { GUACAMOLE_BASE } from '../config'
import { OSK_LAYOUTS, type OskLayoutId } from '../lib/preferences'
import { XIcon } from './Icons'

interface OnScreenKeyboardProps {
  layoutId: OskLayoutId
  onChangeLayout: (id: OskLayoutId) => void
  onKeyDown: (keysym: number) => void
  onKeyUp: (keysym: number) => void
  onClose: () => void
}

export function OnScreenKeyboard({
  layoutId,
  onChangeLayout,
  onKeyDown,
  onKeyUp,
  onClose,
}: OnScreenKeyboardProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const downRef = useRef(onKeyDown)
  const upRef = useRef(onKeyUp)

  useEffect(() => {
    downRef.current = onKeyDown
    upRef.current = onKeyUp
  }, [onKeyDown, onKeyUp])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    let disposed = false
    let osk: Guacamole.OnScreenKeyboard | null = null
    let ro: ResizeObserver | null = null

    fetch(`${GUACAMOLE_BASE}layouts/${encodeURIComponent(layoutId)}.json`)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return res.json()
      })
      .then((layoutJson) => {
        if (disposed || !host) return
        osk = new Guacamole.OnScreenKeyboard(layoutJson)
        osk.onkeydown = (keysym) => downRef.current(keysym)
        osk.onkeyup = (keysym) => upRef.current(keysym)
        host.innerHTML = ''
        host.appendChild(osk.getElement())
        const resize = () => {
          if (osk && host.clientWidth > 0) osk.resize(host.clientWidth)
        }
        resize()
        ro = new ResizeObserver(resize)
        ro.observe(host)
        setError(null)
        setLoading(false)
      })
      .catch(() => {
        if (!disposed) {
          setError('Unable to load keyboard layout.')
          setLoading(false)
        }
      })

    return () => {
      disposed = true
      ro?.disconnect()
      if (osk) {
        osk.onkeydown = null
        osk.onkeyup = null
      }
      host.innerHTML = ''
    }
  }, [layoutId])

  return (
    <div className="fixed inset-x-0 bottom-0 z-25 border-t hairline bg-ink-900/95 backdrop-blur-md shadow-2xl px-3 pb-3 pt-2 animate-[rise-in_160ms_ease-out]">
      <div className="mx-auto max-w-4xl">
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="eyebrow">On-screen keyboard</span>
            <select
              value={layoutId}
              onChange={(e) => {
                setLoading(true)
                onChangeLayout(e.target.value as OskLayoutId)
              }}
              aria-label="Keyboard layout"
              className="rounded-lg bg-ink-850 px-2 py-1 text-xs text-ink-200 ring-1 ring-white/10 outline-none"
            >
              {OSK_LAYOUTS.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.label}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Hide on-screen keyboard"
            className="rounded-lg p-1 text-ink-400 hover:bg-ink-800 hover:text-ink-100"
          >
            <XIcon className="w-4 h-4" />
          </button>
        </div>

        {loading && <div className="py-8 text-center text-xs text-ink-400">Loading layout…</div>}
        {error && <div className="py-4 text-center text-xs text-danger-400">{error}</div>}
        <div ref={hostRef} className="guac-osk-host w-full overflow-hidden" />
      </div>
    </div>
  )
}
