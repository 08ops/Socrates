import { Check, Loader2, Maximize2, Minus, X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

/** Where dialogs wait while Socrates works in them, one above another in the corner. */
function dock(): HTMLElement {
  let el = document.getElementById('dock')
  if (!el) {
    el = document.createElement('div')
    el.id = 'dock'
    el.className = 'pointer-events-none fixed bottom-4 left-4 z-40 flex w-72 flex-col gap-2'
    document.body.append(el)
  }
  return el
}

/**
 * A dialog. One Socrates writes in (`working` given) steps aside into a small card in the corner while it works,
 * so reading carries on; the card says when it's done, and opens the dialog again when clicked.
 */
export default function Modal({
  title,
  subtitle,
  onClose,
  children,
  footer,
  wide,
  working,
  status,
}: {
  title: ReactNode
  subtitle?: ReactNode
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  wide?: boolean
  /** Socrates is writing. */
  working?: boolean
  /** How it's going, for the card: "Pages 12–18", "Ready". */
  status?: string
}) {
  const [tucked, setTucked] = useState(false)
  const [wasWorking, setWasWorking] = useState(false)
  if (!!working !== wasWorking) {
    setWasWorking(!!working)
    if (working) setTucked(true)
  }

  useEffect(() => {
    if (tucked) return
    // Escape while Socrates works steps aside rather than stopping it.
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && (working ? setTucked(true) : onClose())
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, tucked, working])

  return (
    <>
      <div
        className={`fixed inset-0 z-50 items-center justify-center bg-black/40 p-4 backdrop-blur-[2px] ${tucked ? 'hidden' : 'flex'}`}
        onMouseDown={() => (working ? setTucked(true) : onClose())}
      >
        <div
          role="dialog"
          aria-modal="true"
          className={`flex max-h-[88vh] w-full flex-col rounded-xl border border-line bg-surface shadow-2xl ${wide ? 'max-w-3xl' : 'max-w-lg'}`}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
            <div className="min-w-0">
              <h2 className="font-serif text-lg leading-snug">{title}</h2>
              {subtitle && <div className="mt-0.5 text-sm text-muted">{subtitle}</div>}
            </div>
            <div className="-mr-1 flex shrink-0 items-center gap-0.5">
              {working !== undefined && (
                <button onClick={() => setTucked(true)} className="btn-icon" title="Minimise" aria-label="Minimise">
                  <Minus size={18} />
                </button>
              )}
              <button onClick={onClose} className="btn-icon" aria-label="Close">
                <X size={18} />
              </button>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
          {footer && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
        </div>
      </div>
      {tucked &&
        createPortal(
          <div
            role="status"
            className={`pointer-events-auto flex items-start gap-2.5 rounded-xl border bg-surface p-3 shadow-xl ${working ? 'border-line' : 'border-accent/60 ring-1 ring-accent/25'}`}
          >
            <span className="mt-0.5 shrink-0">{working ? <Loader2 size={15} className="animate-spin text-muted" /> : <Check size={15} className="text-accent" />}</span>
            <button className="min-w-0 flex-1 text-left" onClick={() => setTucked(false)}>
              <div className="truncate text-sm font-medium">{title}</div>
              <div className="truncate text-xs text-muted">{status ?? (working ? 'Writing…' : 'Ready')}</div>
            </button>
            <button className="btn-icon h-6 w-6" onClick={() => setTucked(false)} title="Open" aria-label="Open">
              <Maximize2 size={13} />
            </button>
            <button className="btn-icon h-6 w-6" onClick={onClose} title="Close" aria-label="Close">
              <X size={13} />
            </button>
          </div>,
          dock(),
        )}
    </>
  )
}
