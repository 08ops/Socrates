import { useContext, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { HeaderSlot } from '../lib/headerSlot'

/** A section's title in Newsreader, its count, a hairline to the right edge, then its buttons. */
export function SectionHead({ title, count, children, className = '' }: { title: ReactNode; count?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div className={`mb-6 flex flex-wrap items-center gap-x-4 gap-y-3 ${className}`}>
      <h2 className="font-serif text-[1.65rem] leading-none tracking-tight">{title}</h2>
      {count != null && <span className="text-sm text-muted tabular-nums">{count}</span>}
      <span className="h-px min-w-8 flex-1 bg-line" aria-hidden />
      {children && <div className="flex items-center gap-2">{children}</div>}
    </div>
  )
}

/** Shows its children in the top bar (a page's search box). */
export function InHeader({ children }: { children: ReactNode }) {
  const slot = useContext(HeaderSlot)
  return slot ? createPortal(children, slot) : null
}

/** The bookmark ribbon of the logo, in the ribbon red. */
export function Ribbon({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 10 28" preserveAspectRatio="none" className={className} aria-hidden>
      <path d="M0 0H10V28L5 23L0 28Z" fill="var(--ribbon)" />
    </svg>
  )
}
