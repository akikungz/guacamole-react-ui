import { useState, type FormEvent } from 'react'
import clsx from 'clsx'
import { KEYSYMS } from '../guacamole/useGuacamoleClient'
import { XIcon } from './Icons'

interface TextInputBarProps {
  onSendText: (text: string) => void
  onKeyDown: (keysym: number) => void
  onKeyUp: (keysym: number) => void
  onClose: () => void
}

/**
 * Mobile / IME text-input bar (mirrors Guacamole's text input mode).
 * Lets users compose text with native OS/IME keyboards and send it cleanly
 * along with sticky Ctrl / Alt / Esc / Tab keys.
 */
export function TextInputBar({ onSendText, onKeyDown, onKeyUp, onClose }: TextInputBarProps) {
  const [draft, setDraft] = useState('')
  const [ctrlHeld, setCtrlHeld] = useState(false)
  const [altHeld, setAltHeld] = useState(false)

  const toggleModifier = (keysym: number, held: boolean, setHeld: (v: boolean) => void) => {
    const next = !held
    setHeld(next)
    if (next) onKeyDown(keysym)
    else onKeyUp(keysym)
  }

  const releaseModifiers = () => {
    if (ctrlHeld) {
      onKeyUp(KEYSYMS.CTRL_L)
      setCtrlHeld(false)
    }
    if (altHeld) {
      onKeyUp(KEYSYMS.ALT_L)
      setAltHeld(false)
    }
  }

  const tapKey = (keysym: number) => {
    onKeyDown(keysym)
    onKeyUp(keysym)
    releaseModifiers()
  }

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (draft) {
      onSendText(draft)
      setDraft('')
      releaseModifiers()
    } else {
      tapKey(KEYSYMS.RETURN)
    }
  }

  return (
    <div className="fixed inset-x-0 bottom-0 z-25 border-t hairline bg-ink-900/95 backdrop-blur-md shadow-2xl px-3 py-2.5 animate-[rise-in_150ms_ease-out]">
      <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => toggleModifier(KEYSYMS.CTRL_L, ctrlHeld, setCtrlHeld)}
            className={clsx(
              'rounded-lg px-2.5 py-1.5 font-mono text-xs font-medium ring-1 transition-colors',
              ctrlHeld
                ? 'bg-avocado-500 text-ink-950 ring-avocado-400'
                : 'bg-ink-850 text-ink-200 ring-white/10 hover:bg-ink-800',
            )}
          >
            Ctrl
          </button>
          <button
            type="button"
            onClick={() => toggleModifier(KEYSYMS.ALT_L, altHeld, setAltHeld)}
            className={clsx(
              'rounded-lg px-2.5 py-1.5 font-mono text-xs font-medium ring-1 transition-colors',
              altHeld
                ? 'bg-avocado-500 text-ink-950 ring-avocado-400'
                : 'bg-ink-850 text-ink-200 ring-white/10 hover:bg-ink-800',
            )}
          >
            Alt
          </button>
          <button
            type="button"
            onClick={() => tapKey(KEYSYMS.ESCAPE)}
            className="rounded-lg bg-ink-850 px-2.5 py-1.5 font-mono text-xs text-ink-200 ring-1 ring-white/10 hover:bg-ink-800"
          >
            Esc
          </button>
          <button
            type="button"
            onClick={() => tapKey(KEYSYMS.TAB)}
            className="rounded-lg bg-ink-850 px-2.5 py-1.5 font-mono text-xs text-ink-200 ring-1 ring-white/10 hover:bg-ink-800"
          >
            Tab
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-1 min-w-48 items-center gap-2">
          <input
            type="text"
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Backspace' && draft === '') {
                e.preventDefault()
                tapKey(KEYSYMS.BACKSPACE)
              }
            }}
            placeholder="Type text or use IME, then press Enter to send…"
            className="field py-1.5 text-sm flex-1"
          />
          <button
            type="submit"
            className="rounded-xl bg-avocado-500 px-3.5 py-1.5 text-xs font-semibold text-ink-950 hover:bg-avocado-400"
          >
            Send
          </button>
        </form>

        <button
          type="button"
          onClick={() => {
            releaseModifiers()
            onClose()
          }}
          aria-label="Close text input bar"
          className="rounded-lg p-1.5 text-ink-400 hover:bg-ink-800 hover:text-ink-100"
        >
          <XIcon className="w-4 h-4" />
        </button>
      </div>
    </div>
  )
}
