import { GripVertical } from 'lucide-react'
import { useState, type DragEvent } from 'react'
import type { Book, ReadingOrder } from '../lib/api'
import { position } from '../lib/library'
import { openBook } from '../lib/route'
import { Cover, NOTES_LINK } from './BookCard'
import NotesButton from './NotesButton'

const ORDER_DRAG = 'application/x-socrates-order'

/** A folder's books in the order to read them, numbered, each with why it sits there. Drag a book to move it. */
export default function ReadingOrderList({
  books,
  order,
  current,
  busy,
  onMove,
  notes,
}: {
  books: Book[]
  order: ReadingOrder | null
  current: number | null // the book being read, marked in ribbon red
  busy: boolean
  onMove: (ids: number[]) => void
  notes?: Map<number, number> // how many notes each book has
}) {
  const [dragging, setDragging] = useState<number | null>(null)
  const [gap, setGap] = useState<number | null>(null) // where it would go: before the book at this index
  const byId = new Map(books.map((b) => [b.id, b]))
  const fallback = [...books].sort((a, b) => a.created_at.localeCompare(b.created_at)).map((b) => b.id)
  const ids = (order?.order ?? fallback).filter((id) => byId.has(id))

  const over = (e: DragEvent<HTMLLIElement>, i: number) => {
    if (!e.dataTransfer.types.includes(ORDER_DRAG)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    const r = e.currentTarget.getBoundingClientRect()
    setGap(e.clientY < r.top + r.height / 2 ? i : i + 1)
  }
  const drop = (e: DragEvent) => {
    e.preventDefault()
    const id = Number(e.dataTransfer.getData(ORDER_DRAG))
    const at = gap
    setGap(null)
    setDragging(null)
    if (!id || at === null) return
    const from = ids.indexOf(id)
    const next = ids.filter((x) => x !== id)
    next.splice(at > from ? at - 1 : at, 0, id)
    if (next.some((x, i) => x !== ids[i])) onMove(next)
  }

  return (
    <ol className={`divide-y divide-line border-y border-line transition-opacity ${busy ? 'opacity-55' : ''}`} onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setGap(null)}>
      {ids.map((id, i) => {
        const b = byId.get(id)!
        const why = order?.why[String(id)]
        const builds = (order?.builds_on[String(id)] ?? []).map((x) => byId.get(x)?.title).filter(Boolean)
        const pct = position(b)
        return (
          <li
            key={id}
            draggable={!busy}
            onDragStart={(e) => {
              e.dataTransfer.setData(ORDER_DRAG, String(id))
              e.dataTransfer.effectAllowed = 'move'
              setDragging(id)
            }}
            onDragEnd={() => {
              setDragging(null)
              setGap(null)
            }}
            onDragOver={(e) => over(e, i)}
            onDrop={drop}
            className={`group relative flex items-start gap-5 py-4 ${dragging === id ? 'opacity-40' : ''}`}
          >
            {gap === i && <span className="absolute inset-x-0 -top-px z-10 h-0.5 bg-accent" />}
            {gap === i + 1 && i === ids.length - 1 && <span className="absolute inset-x-0 -bottom-px z-10 h-0.5 bg-accent" />}
            <span className={`w-9 shrink-0 pt-0.5 text-right font-serif text-[2rem] leading-none tabular-nums ${current === id ? 'text-ribbon' : 'text-ink/30'}`}>{i + 1}</span>
            <button onClick={() => openBook(id)} className="w-12 shrink-0 transition hover:-translate-y-0.5" aria-label={`Open ${b.title}`} tabIndex={-1}>
              <span className="block overflow-hidden rounded-[2px] shadow-[0_1px_2px_rgb(0_0_0/0.2),0_4px_10px_-4px_rgb(0_0_0/0.3)] ring-1 ring-black/10">
                <Cover book={b} className="aspect-[3/4] w-full" />
              </span>
            </button>
            <div className="min-w-0 flex-1 pt-0.5">
              <button onClick={() => openBook(id)} className="max-w-full truncate text-left font-serif text-xl leading-tight hover:underline" title={b.title}>
                {b.title}
              </button>
              {why && <p className="mt-1 max-w-3xl text-sm leading-relaxed text-ink/80">{why}</p>}
              {builds.length > 0 && <p className="mt-1 text-xs text-muted">Builds on {builds.join(' · ')}</p>}
            </div>
            {!!notes?.get(id) && <NotesButton bookId={id} count={notes.get(id)!} className={`shrink-0 pt-1 text-xs ${NOTES_LINK}`} />}
            {pct > 0 && (
              <div className="flex shrink-0 items-center gap-2 pt-1.5">
                <div className="h-1 w-16 overflow-hidden rounded-full bg-sunken">
                  <div className="h-full bg-accent" style={{ width: `${pct}%` }} />
                </div>
                <span className="w-9 text-xs text-muted tabular-nums">{pct}%</span>
              </div>
            )}
            <GripVertical size={16} className="mt-1.5 shrink-0 cursor-grab text-muted opacity-0 transition group-hover:opacity-100" aria-hidden />
          </li>
        )
      })}
    </ol>
  )
}
