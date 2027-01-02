import { Check, Loader2, NotebookPen, Plus, Sparkles, Trash2, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import type { PageQuestion, SavedQuestion } from '../lib/api'
import { overlap, pageMarks, type MarkedQuestion } from '../lib/questions'

/** A clicked mark, placed in the viewer's content coordinates. */
export interface QuestionHit {
  question: MarkedQuestion
  x: number
  y: number
  bottom: number
}

/** A mark beside each question on a page, filled in once it's saved to study. */
export default function QuestionMarks({
  page,
  load,
  saved,
  open,
  onOpen,
}: {
  page: number
  load: (page: number) => Promise<PageQuestion[]>
  saved: SavedQuestion[]
  open: MarkedQuestion | null // the one whose actions are showing
  onOpen: (hit: QuestionHit) => void
}) {
  const [found, setFound] = useState<PageQuestion[]>([])
  const [hover, setHover] = useState<number | null>(null)
  useEffect(() => {
    let live = true
    load(page)
      .then((qs) => live && setFound(qs))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [page, load])

  const marks = pageMarks(page, found, saved)
  if (!marks.length) return null
  const shown = marks.findIndex((m, i) => i === hover || (open && open.page === page && overlap(open.box, m.box) >= 0.5))

  const click = (e: MouseEvent<HTMLButtonElement>, m: MarkedQuestion) => {
    e.stopPropagation()
    const slot = e.currentTarget.closest<HTMLElement>('[data-page]')
    if (!slot) return
    const [x0, y0, x1, y1] = m.box
    onOpen({
      question: m,
      x: slot.offsetLeft + ((x0 + x1) / 2) * slot.offsetWidth,
      y: slot.offsetTop + y0 * slot.offsetHeight,
      bottom: slot.offsetTop + y1 * slot.offsetHeight,
    })
  }

  return (
    <div className="pointer-events-none absolute inset-0 z-[4]">
      {shown >= 0 && (
        <div
          className="absolute rounded-[3px] bg-ribbon/[0.06] ring-1 ring-ribbon/45"
          style={{
            left: `${marks[shown].box[0] * 100}%`,
            top: `${marks[shown].box[1] * 100}%`,
            width: `${(marks[shown].box[2] - marks[shown].box[0]) * 100}%`,
            height: `${(marks[shown].box[3] - marks[shown].box[1]) * 100}%`,
          }}
        />
      )}
      {marks.map((m, i) => {
        const first = m.parts[0]?.rects[0] ?? m.box
        return (
          <button
            key={i}
            className={`pointer-events-auto absolute grid h-[18px] w-[18px] place-items-center rounded-full text-[11px] leading-none font-semibold shadow-sm transition ${
              m.savedId ? 'bg-ribbon text-white' : 'bg-surface/90 text-ribbon ring-1 ring-ribbon/60 hover:bg-ribbon hover:text-white'
            } ${m.savedId || shown === i ? 'opacity-100' : 'opacity-60 hover:opacity-100'}`}
            style={{ left: `max(2px, calc(${m.box[0] * 100}% - 22px))`, top: `calc(${((first[1] + first[3]) / 2) * 100}% - 9px)` }}
            onClick={(e) => click(e, m)}
            data-guide="question-mark"
            onMouseDown={(e) => e.stopPropagation()}
            onMouseUp={(e) => e.stopPropagation()}
            onMouseEnter={() => setHover(i)}
            onMouseLeave={() => setHover(null)}
            title={m.label || 'Question'}
            aria-label={m.savedId ? `${m.label || 'Question'}, in study` : m.label || 'Question'}
          >
            {m.savedId ? <Check size={11} strokeWidth={3} /> : '?'}
          </button>
        )
      })}
    </div>
  )
}

/** What can be done with a question: study it, put it in notes, have Socrates solve it. */
export function QuestionPopover({
  hit,
  unsaved,
  onStudy,
  onUnsave,
  onNote,
  onSolve,
  onStudyAll,
  onClose,
}: {
  hit: QuestionHit
  unsaved: number // questions on its page not saved yet
  onStudy: () => Promise<void>
  onUnsave: () => Promise<void>
  onNote: () => Promise<void>
  onSolve: () => Promise<void>
  onStudyAll: () => Promise<void>
  onClose: () => void
}) {
  const q = hit.question
  const ref = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState<string | null>(null)
  // Keep it inside the viewer, sideways.
  useLayoutEffect(() => {
    const el = ref.current
    const box = el?.offsetParent as HTMLElement | null
    if (!el || !box) return
    const half = el.offsetWidth / 2
    const min = box.scrollLeft + half + 8
    const max = box.scrollLeft + box.clientWidth - half - 8
    el.style.left = `${Math.max(min, Math.min(Math.max(min, max), hit.x))}px`
  }, [hit.x, hit.bottom])
  const run = (name: string, f: () => Promise<void>) => async () => {
    if (busy) return
    setBusy(name)
    try {
      await f()
    } finally {
      setBusy(null)
    }
  }
  const spin = (name: string, icon: ReactNode) => (busy === name ? <Loader2 size={13} className="animate-spin" /> : icon)

  return (
    <div
      ref={ref}
      className="absolute z-30 w-72 -translate-x-1/2 rounded-lg border border-line bg-surface p-2.5 shadow-2xl"
      style={{ left: hit.x, top: hit.bottom + 8 }}
      onMouseUp={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="mb-2 flex items-center gap-1.5">
        <span className="min-w-0 truncate font-serif text-[0.95rem] italic">{q.label || 'Question'}</span>
        <span className="ml-auto shrink-0 text-xs text-muted">p. {q.page}</span>
        <button className="btn-icon h-6 w-6" onClick={onClose} aria-label="Close">
          <X size={13} />
        </button>
      </div>
      <div className="flex gap-1.5">
        {q.savedId ? (
          <span className="flex flex-1 items-center justify-center gap-1 rounded-md bg-accent-soft py-1 text-xs font-medium whitespace-nowrap text-accent">
            <Check size={13} /> In study
          </span>
        ) : (
          <button className="btn-primary flex-1 justify-center py-1 text-xs" onClick={run('study', onStudy)} disabled={!!busy}>
            {spin('study', <Plus size={13} />)} Study
          </button>
        )}
        <button className="btn flex-1 justify-center py-1 text-xs" onClick={run('note', onNote)} disabled={!!busy}>
          {spin('note', <NotebookPen size={13} />)} Note
        </button>
        <button className="btn flex-1 justify-center py-1 text-xs" onClick={run('solve', onSolve)} disabled={!!busy}>
          {spin('solve', <Sparkles size={13} />)} Solve
        </button>
        {q.savedId && (
          <button className="btn-icon h-7 w-7" onClick={run('unsave', onUnsave)} disabled={!!busy} title="Take out of study" aria-label="Take out of study">
            {spin('unsave', <Trash2 size={13} />)}
          </button>
        )}
      </div>
      {unsaved > 1 && (
        <button
          className="mt-2 flex w-full items-center justify-center gap-1 rounded-md py-1 text-xs text-muted hover:bg-sunken hover:text-ink disabled:opacity-50"
          onClick={run('all', onStudyAll)}
          disabled={!!busy}
        >
          {spin('all', <Plus size={12} />)} Study all {unsaved} on this page
        </button>
      )}
    </div>
  )
}
