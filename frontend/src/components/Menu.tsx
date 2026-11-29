import { Check } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

/** A pop-up menu under (or above) a button, kept inside the window. Closes on Escape, scroll or a click outside. */
export default function Menu({ anchor, onClose, children, width = 232 }: { anchor: HTMLElement; onClose: () => void; children: ReactNode; width?: number }) {
  const box = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)

  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect()
    const h = box.current?.offsetHeight ?? 0
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, r.right - width))
    const below = r.bottom + 4
    setPos({ left, top: below + h > window.innerHeight - 8 ? Math.max(8, r.top - h - 4) : below })
  }, [anchor, width])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    const onScroll = (e: Event) => !box.current?.contains(e.target as Node) && onClose()
    window.addEventListener('keydown', onKey)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onClose)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onClose)
    }
  }, [onClose])

  return (
    <>
      <div className="fixed inset-0 z-40" onMouseDown={onClose} />
      <div
        ref={box}
        role="menu"
        className="fixed z-50 max-h-[70vh] overflow-y-auto rounded-lg border border-line bg-surface py-1 shadow-xl"
        style={{ width, left: pos?.left ?? -9999, top: pos?.top ?? 0 }}
      >
        {children}
      </div>
    </>
  )
}

export function MenuItem({
  icon,
  children,
  onClick,
  checked,
  danger,
  disabled,
}: {
  icon?: ReactNode
  children: ReactNode
  onClick: () => void
  checked?: boolean
  danger?: boolean
  disabled?: boolean
}) {
  return (
    <button
      role="menuitem"
      className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-sunken disabled:opacity-60 disabled:hover:bg-transparent ${danger ? 'text-danger' : ''}`}
      onClick={onClick}
      disabled={disabled}
    >
      <span className={`flex w-4 shrink-0 justify-center ${danger ? '' : 'text-muted'}`}>{icon}</span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {checked && <Check size={14} className="shrink-0 text-accent" />}
    </button>
  )
}

export const MenuLabel = ({ children }: { children: ReactNode }) => <div className="px-3 pt-1.5 pb-1 text-xs font-semibold text-muted">{children}</div>
export const MenuSep = () => <div className="my-1 h-px bg-line" />
