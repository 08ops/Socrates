import { Check, Minus, Plus, RotateCcw } from 'lucide-react'
import { useState, type ReactNode } from 'react'

/** A section's title, with a Reset button and a "Saved" mark when there is one, and any other button. */
export function Heading({ title, onReset, saved, action }: { title: string; onReset?: () => void; saved?: boolean; action?: ReactNode }) {
  return (
    <div className="mb-6 flex min-h-9 items-center gap-3">
      <h2 className="font-serif text-[1.75rem] leading-tight tracking-tight">{title}</h2>
      {saved && (
        <span className="flex items-center gap-1 text-xs text-muted" role="status">
          <Check size={13} className="text-accent" /> Saved
        </span>
      )}
      {action && <div className="ml-auto">{action}</div>}
      {onReset && (
        <button className={`btn py-1 text-xs ${action ? '' : 'ml-auto'}`} onClick={onReset}>
          <RotateCcw size={13} /> Reset
        </button>
      )}
    </div>
  )
}

/** A card of setting rows, with an optional small title above it. */
export function Group({ title, action, children }: { title?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section>
      {(title || action) && (
        <div className="mb-2 flex items-center gap-2 px-1">
          {title && <h3 className="font-serif text-[0.9rem] italic text-muted">{title}</h3>}
          {action && <div className="ml-auto">{action}</div>}
        </div>
      )}
      <div className="divide-y divide-line rounded-lg border border-line bg-surface">{children}</div>
    </section>
  )
}

/** One setting: its label, and the control beside it (or below it, for wide controls). */
export function Row({ label, children, stack, htmlFor }: { label: ReactNode; children: ReactNode; stack?: boolean; htmlFor?: string }) {
  const Label = htmlFor ? 'label' : 'div'
  return (
    <div className={`px-5 py-3.5 ${stack ? '' : 'flex flex-wrap items-center justify-between gap-x-6 gap-y-2'}`}>
      <Label htmlFor={htmlFor} className={`text-sm font-medium ${stack ? 'mb-3 flex items-center gap-2' : 'flex min-w-0 items-center gap-2'}`}>
        {label}
      </Label>
      {children}
    </div>
  )
}

export interface Option<T extends string> {
  id: T
  label: string
  icon?: ReactNode
}

/** Pick one of a few options. */
export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: Option<T>[]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex max-w-full flex-wrap rounded-lg bg-sunken p-0.5">
      {options.map((o) => (
        <button
          key={o.id}
          role="radio"
          aria-checked={value === o.id}
          onClick={() => onChange(o.id)}
          className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium whitespace-nowrap transition ${
            value === o.id ? 'bg-surface text-ink shadow-sm ring-1 ring-line' : 'text-muted hover:text-ink'
          }`}
        >
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition ${checked ? 'bg-accent' : 'bg-line'}`}
    >
      <span className={`inline-block h-5 w-5 rounded-full bg-white shadow-sm ring-1 ring-black/5 transition ${checked ? 'translate-x-5.5' : 'translate-x-0.5'}`} />
    </button>
  )
}

/**
 * A slider with its value beside it. With `onRelease`, the value is only applied when the slider is let go:
 * for settings that move the slider itself while it changes (like text size).
 */
export function Slider({
  value,
  min,
  max,
  step,
  format,
  label,
  onChange,
  onRelease,
}: {
  value: number
  min: number
  max: number
  step: number
  format: (v: number) => string
  label: string
  onChange?: (v: number) => void
  onRelease?: (v: number) => void
}) {
  const [live, setLive] = useState(value)
  const [shown, setShown] = useState(value)
  if (shown !== value) {
    // Changed from outside (e.g. Reset): show the new value.
    setShown(value)
    setLive(value)
  }
  const commit = () => {
    if (onRelease && live !== value) onRelease(live)
  }
  return (
    <div className="flex w-full max-w-72 items-center gap-3">
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={live}
        aria-label={label}
        aria-valuetext={format(live)}
        onChange={(e) => {
          const v = Number(e.target.value)
          setLive(v)
          onChange?.(v)
        }}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
        className="min-w-0 flex-1 accent-[var(--accent)]"
      />
      <span className="w-14 shrink-0 text-right text-sm text-muted tabular-nums">{format(live)}</span>
    </div>
  )
}

/** A number with − and + buttons. `onStep` gets -1 or +1; the owner keeps the value within min and max. */
export function Stepper({ value, min, max, onStep, label }: { value: number; min: number; max: number; onStep: (delta: number) => void; label: string }) {
  return (
    <div className="inline-flex items-center rounded-md border border-line bg-paper" role="group" aria-label={label}>
      <button className="btn-icon h-8 w-8 rounded-r-none" onClick={() => onStep(-1)} disabled={value <= min} aria-label={`Fewer ${label.toLowerCase()}`}>
        <Minus size={14} />
      </button>
      <span className="w-10 text-center text-sm font-medium tabular-nums" aria-live="polite">
        {value}
      </span>
      <button className="btn-icon h-8 w-8 rounded-l-none" onClick={() => onStep(1)} disabled={value >= max} aria-label={`More ${label.toLowerCase()}`}>
        <Plus size={14} />
      </button>
    </div>
  )
}

/** Choices shown as small pictures (backgrounds, page styles, fonts), each with its name below. */
export function Tiles<T extends string>({
  value,
  options,
  onChange,
  label,
  render,
  columns = 'grid-cols-2 sm:grid-cols-4',
}: {
  value: T
  options: Option<T>[]
  onChange: (v: T) => void
  label: string
  render: (id: T) => ReactNode
  columns?: string
}) {
  return (
    <div role="radiogroup" aria-label={label} className={`grid gap-3 ${columns}`}>
      {options.map((o) => (
        <button
          key={o.id}
          role="radio"
          aria-checked={value === o.id}
          onClick={() => onChange(o.id)}
          className={`rounded-xl p-1 text-left transition ${value === o.id ? 'ring-2 ring-accent' : 'ring-1 ring-line hover:ring-muted'}`}
        >
          {render(o.id)}
          <div className="flex items-center gap-1.5 px-1.5 pt-1.5 pb-1 text-sm font-medium">
            {o.label}
            {value === o.id && <Check size={14} className="ml-auto text-accent" />}
          </div>
        </button>
      ))}
    </div>
  )
}
