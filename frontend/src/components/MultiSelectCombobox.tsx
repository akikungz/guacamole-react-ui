import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import clsx from 'clsx'
import { CheckIcon, ChevronDownIcon, PlusIcon, XIcon } from './Icons'

export interface MultiSelectOption {
  value: string
  label?: string
  meta?: string
}

interface MultiSelectComboboxProps {
  id?: string
  value: string[]
  onChange: (next: string[]) => void
  options: MultiSelectOption[]
  placeholder?: string
  allowCustom?: boolean
  lowercaseValues?: boolean
  disabled?: boolean
  emptyMessage?: string
  unknownTagHint?: string
}

export function MultiSelectCombobox({
  id,
  value,
  onChange,
  options,
  placeholder = 'Select or type…',
  allowCustom = true,
  lowercaseValues = false,
  disabled = false,
  emptyMessage = 'No matching options found.',
  unknownTagHint = 'Custom value (not yet in directory)',
}: MultiSelectComboboxProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [open])

  const normalize = (raw: string) => {
    const trimmed = raw.trim()
    return lowercaseValues ? trimmed.toLowerCase() : trimmed
  }

  const optionKeySet = useMemo(
    () => new Set(options.map((o) => o.value.toLowerCase())),
    [options],
  )

  const selectedKeySet = useMemo(
    () => new Set(value.map((v) => v.toLowerCase())),
    [value],
  )

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return options
    return options.filter(
      (o) =>
        o.value.toLowerCase().includes(q) ||
        (o.label ?? '').toLowerCase().includes(q) ||
        (o.meta ?? '').toLowerCase().includes(q),
    )
  }, [options, query])

  const trimmedQuery = normalize(query)
  const canAddCustom =
    allowCustom &&
    trimmedQuery.length > 0 &&
    !selectedKeySet.has(trimmedQuery.toLowerCase()) &&
    !options.some((o) => o.value.toLowerCase() === trimmedQuery.toLowerCase())

  const toggleItem = (raw: string) => {
    if (disabled) return
    const norm = normalize(raw)
    if (!norm) return
    const lower = norm.toLowerCase()
    if (selectedKeySet.has(lower)) {
      onChange(value.filter((v) => v.toLowerCase() !== lower))
    } else {
      onChange([...value, norm])
    }
  }

  const addCustom = (raw: string) => {
    if (disabled || !allowCustom) return
    const parts = raw
      .split(',')
      .map(normalize)
      .filter(Boolean)
    if (parts.length === 0) return
    const next = [...value]
    const seen = new Set(value.map((v) => v.toLowerCase()))
    for (const part of parts) {
      const k = part.toLowerCase()
      if (!seen.has(k)) {
        seen.add(k)
        next.push(part)
      }
    }
    onChange(next)
    setQuery('')
  }

  const removeLast = () => {
    if (disabled || value.length === 0) return
    onChange(value.slice(0, -1))
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault()
      if (canAddCustom) {
        addCustom(query)
      } else if (filteredOptions.length === 1) {
        toggleItem(filteredOptions[0].value)
        setQuery('')
      } else if (query.trim() && allowCustom) {
        addCustom(query)
      }
    } else if (e.key === 'Backspace' && !query && value.length > 0) {
      removeLast()
    } else if (e.key === 'Escape') {
      setOpen(false)
    }
  }

  return (
    <div ref={containerRef} className="relative">
      <div
        onClick={() => {
          if (disabled) return
          setOpen(true)
          inputRef.current?.focus()
        }}
        className={clsx(
          'field min-h-[38px] py-1.5 px-2.5 flex flex-wrap items-center gap-1.5 cursor-text transition-colors',
          open && 'ring-2 ring-avocado-500/40 border-avocado-500/50',
          disabled && 'opacity-60 cursor-not-allowed',
        )}
      >
        {value.map((item) => {
          const isKnown = options.length === 0 || optionKeySet.has(item.toLowerCase())
          return (
            <span
              key={item}
              title={isKnown ? item : unknownTagHint}
              className={clsx(
                'inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-mono text-[0.6875rem]',
                isKnown
                  ? 'bg-avocado-500/15 text-avocado-200 ring-1 ring-inset ring-avocado-500/35'
                  : 'bg-ink-850 text-ink-200 border border-dashed border-ink-500/70',
              )}
            >
              <span>{item}</span>
              {!disabled && (
                <button
                  type="button"
                  aria-label={`Remove ${item}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    onChange(value.filter((v) => v !== item))
                  }}
                  className="rounded-sm text-ink-400 hover:text-ink-50 transition-colors"
                >
                  <XIcon className="w-3 h-3" />
                </button>
              )}
            </span>
          )
        })}

        <input
          ref={inputRef}
          id={id}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-autocomplete="list"
          disabled={disabled}
          value={query}
          onFocus={() => !disabled && setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value)
            if (!open) setOpen(true)
          }}
          onKeyDown={handleKeyDown}
          placeholder={value.length === 0 ? placeholder : ''}
          className="flex-1 min-w-[110px] bg-transparent text-xs font-mono text-ink-100 placeholder:text-ink-500 focus:outline-none"
        />

        <button
          type="button"
          tabIndex={-1}
          disabled={disabled}
          aria-label="Toggle options"
          onClick={(e) => {
            e.stopPropagation()
            if (!disabled) setOpen((prev) => !prev)
          }}
          className="ml-auto shrink-0 rounded p-0.5 text-ink-400 hover:text-ink-100"
        >
          <ChevronDownIcon className={clsx('w-3.5 h-3.5 transition-transform', open && 'rotate-180')} />
        </button>
      </div>

      {open && !disabled && (
        <div
          role="listbox"
          aria-multiselectable="true"
          className="surface-float absolute left-0 right-0 z-40 mt-1 max-h-48 overflow-y-auto rounded-lg border hairline p-1 shadow-xl"
        >
          {filteredOptions.map((opt) => {
            const selected = selectedKeySet.has(opt.value.toLowerCase())
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={selected}
                onMouseDown={(e) => {
                  e.preventDefault()
                  toggleItem(opt.value)
                  setQuery('')
                }}
                className={clsx(
                  'w-full flex items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors',
                  selected
                    ? 'bg-avocado-500/15 text-avocado-200'
                    : 'text-ink-200 hover:bg-ink-800 hover:text-ink-50',
                )}
              >
                <div className="min-w-0">
                  <span className="font-mono">{opt.label ?? opt.value}</span>
                  {opt.meta && (
                    <span className="ml-1.5 text-[0.65rem] text-ink-400">{opt.meta}</span>
                  )}
                </div>
                {selected && <CheckIcon className="w-3.5 h-3.5 shrink-0 text-avocado-400" />}
              </button>
            )
          })}

          {canAddCustom && (
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault()
                addCustom(query)
              }}
              className="w-full flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-left text-xs text-avocado-300 hover:bg-ink-800 transition-colors"
            >
              <PlusIcon className="w-3.5 h-3.5 shrink-0" />
              <span>
                Add <span className="font-mono font-semibold">&ldquo;{trimmedQuery}&rdquo;</span>
              </span>
            </button>
          )}

          {filteredOptions.length === 0 && !canAddCustom && (
            <div className="px-2.5 py-2 text-center text-[0.6875rem] text-ink-400">
              {emptyMessage}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
