import { CheckCircle2, Plus, Sparkles, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { Book, Chapter } from '../lib/api'

/** A book's chapters (or a note's headings): jump to one, and for a book, summarize one or add a page range. */
export default function ChapterList({
  book,
  chapters,
  page,
  heading = 'Chapters',
  onJump,
  onSummarize,
  onAddRange,
  onDeleteRange,
}: {
  book: Book
  chapters: Chapter[]
  page: number
  heading?: string
  onJump: (page: number) => void
  onSummarize?: (c: Chapter) => void
  onAddRange?: (r: { title: string; start_page: number; end_page: number }) => Promise<void>
  onDeleteRange?: (c: Chapter) => void
}) {
  const [adding, setAdding] = useState(false)
  const [title, setTitle] = useState('')
  const [from, setFrom] = useState(1)
  const [to, setTo] = useState(1)

  // The deepest outline entry that contains the current page.
  const currentId = useMemo(() => {
    let best: Chapter | null = null
    for (const c of chapters) {
      if (!c.manual && c.start_page <= page && c.end_page >= page && (!best || c.level >= best.level)) best = c
    }
    return best?.id
  }, [chapters, page])

  const outline = chapters.filter((c) => !c.manual)
  const ranges = chapters.filter((c) => c.manual)
  const minLevel = outline.reduce((m, c) => Math.min(m, c.level), 9)

  const openForm = () => {
    setFrom(page)
    setTo(Math.min(book.page_count, page + 9))
    setTitle('')
    setAdding(true)
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between px-3 pt-3 pb-2">
        <h2 className="font-serif text-[0.9rem] italic text-muted">{heading}</h2>
        {onAddRange && (
          <button className="btn-icon h-7 w-7" onClick={openForm} title="Add a page range to summarize">
            <Plus size={15} />
          </button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {adding && onAddRange && (
          <form
            className="mb-3 space-y-2 rounded-lg border border-line bg-paper p-2.5"
            onSubmit={async (e) => {
              e.preventDefault()
              await onAddRange({ title, start_page: from, end_page: to })
              setAdding(false)
            }}
          >
            <input className="input py-1.5" placeholder="Name" value={title} onChange={(e) => setTitle(e.target.value)} />
            <div className="flex items-center gap-2 text-sm">
              <span className="text-muted">Pages</span>
              <input className="input w-16 px-2 py-1" type="number" min={1} max={book.page_count} value={from} onChange={(e) => setFrom(+e.target.value)} />
              <span className="text-muted">to</span>
              <input className="input w-16 px-2 py-1" type="number" min={1} max={book.page_count} value={to} onChange={(e) => setTo(+e.target.value)} />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" className="btn py-1 text-xs" onClick={() => setAdding(false)}>
                Cancel
              </button>
              <button className="btn-primary py-1 text-xs">Add</button>
            </div>
          </form>
        )}

        {outline.length === 0 && ranges.length === 0 && !adding && (
          <div className="px-2 py-3 text-sm text-muted">
            {onAddRange ? 'No table of contents.' : 'No headings.'}{' '}
            {onAddRange && (
              <button className="text-accent underline" onClick={openForm}>
                Add a page range
              </button>
            )}
          </div>
        )}

        {ranges.length > 0 && (
          <>
            <div className="px-2 pt-1 pb-1 font-serif text-[0.9rem] italic text-muted">Your ranges</div>
            <ul className="mb-3">
              {ranges.map((c) => (
                <Row key={c.id} c={c} currentId={currentId} minLevel={minLevel} onJump={onJump} onSummarize={onSummarize} onDeleteRange={onDeleteRange} />
              ))}
            </ul>
          </>
        )}
        <ul>
          {outline.map((c) => (
            <Row key={c.id} c={c} currentId={currentId} minLevel={minLevel} onJump={onJump} onSummarize={onSummarize} onDeleteRange={onDeleteRange} />
          ))}
        </ul>
      </div>
    </div>
  )
}

function Row({
  c,
  currentId,
  minLevel,
  onJump,
  onSummarize,
  onDeleteRange,
}: {
  c: Chapter
  currentId: number | undefined
  minLevel: number
  onJump: (page: number) => void
  onSummarize?: (c: Chapter) => void
  onDeleteRange?: (c: Chapter) => void
}) {
  return (
    <li className="group relative">
      <button
        onClick={() => onJump(c.start_page)}
        className={`flex w-full items-baseline gap-2 rounded-md py-1.5 pr-14 text-left text-sm transition ${
          c.id === currentId ? 'bg-sunken font-medium text-ink shadow-[inset_2px_0_0_var(--ribbon)]' : 'hover:bg-sunken/70'
        }`}
        style={{ paddingLeft: 8 + (c.manual ? 0 : (c.level - minLevel) * 12), paddingRight: onSummarize ? undefined : 8 }}
        title={`${c.title} (pages ${c.start_page}–${c.end_page})`}
      >
        <span className={`line-clamp-2 min-w-0 flex-1 ${c.level - minLevel > 0 && !c.manual ? 'text-[0.8125rem]' : ''}`}>{c.title}</span>
        <span className="shrink-0 text-[0.6875rem] text-muted tabular-nums">{c.start_page}</span>
      </button>
      <div className="absolute top-1 right-1 flex items-center">
        {c.manual && onDeleteRange && (
          <button className="btn-icon h-6 w-6 opacity-0 group-hover:opacity-100" onClick={() => onDeleteRange(c)} title="Remove range">
            <Trash2 size={12} />
          </button>
        )}
        {onSummarize && (
          <button
            className={`btn-icon h-6 w-6 ${c.has_summary ? 'text-accent' : 'opacity-0 group-hover:opacity-100 focus:opacity-100'}`}
            onClick={() => onSummarize(c)}
            title={c.has_summary ? 'View summary' : `Summarize pages ${c.start_page}–${c.end_page}`}
          >
            {c.has_summary ? <CheckCircle2 size={13} /> : <Sparkles size={13} />}
          </button>
        )}
      </div>
    </li>
  )
}
