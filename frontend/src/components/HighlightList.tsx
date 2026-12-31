import { NotebookPen, ScrollText, Search, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { Chapter, Highlight, HighlightColor } from '../lib/api'
import { dragToNotes } from '../lib/drag'
import { colorCss, HIGHLIGHT_COLORS, highlightsToHtml } from '../lib/highlights'

/** Every highlight in the book, by chapter. Click one to go to it and open it, or drag it into the notes. */
export default function HighlightList({
  highlights,
  chapters = [],
  bookTitle,
  onJump,
  onAddToNotes,
  onSummary,
}: {
  highlights: Highlight[]
  /** The book's chapters: the top-level ones head the list's groups. */
  chapters?: Chapter[]
  bookTitle: string
  onJump: (h: Highlight) => void
  onAddToNotes?: (hs: Highlight[]) => void
  /** Write the book's highlights up as study notes in a note. */
  onSummary?: () => void
}) {
  const [color, setColor] = useState<HighlightColor | null>(null)
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const shown = highlights.filter(
    (h) => (!color || h.color === color) && (!q || h.text.toLowerCase().includes(q) || h.note.toLowerCase().includes(q)),
  )

  const top = useMemo(() => {
    const auto = chapters.filter((c) => !c.manual)
    const list = auto.length ? auto : chapters
    const level = Math.min(...list.map((c) => c.level))
    return list.filter((c) => c.level === level).sort((a, b) => a.start_page - b.start_page)
  }, [chapters])
  const groups = useMemo(() => {
    const out: { chapter: Chapter | null; items: Highlight[] }[] = []
    for (const h of shown) {
      const chapter = top.find((c) => c.start_page <= h.page && h.page <= c.end_page) ?? null
      const last = out[out.length - 1]
      if (last && last.chapter?.id === chapter?.id) last.items.push(h)
      else out.push({ chapter, items: [h] })
    }
    return out
  }, [shown, top])

  if (!highlights.length) return <div className="px-4 py-4 text-sm text-muted">No highlights yet.</div>

  return (
    <div className="flex h-full flex-col">
      <div className="px-3 pt-1 pb-2">
        <div className="relative mb-2">
          <Search size={13} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted" />
          <input className="input h-8 py-1 pr-7 pl-8 text-sm" placeholder="Search highlights" value={query} onChange={(e) => setQuery(e.target.value)} />
          {query && (
            <button className="btn-icon absolute top-1/2 right-1 h-6 w-6 -translate-y-1/2" onClick={() => setQuery('')} aria-label="Clear">
              <X size={12} />
            </button>
          )}
        </div>
        <div className="flex items-center gap-1">
          <button className={`chip ${color === null ? 'active' : ''}`} onClick={() => setColor(null)}>
            All {highlights.length}
          </button>
          {HIGHLIGHT_COLORS.filter((c) => highlights.some((h) => h.color === c.id)).map((c) => (
            <button
              key={c.id}
              className={`chip px-1.5 ${color === c.id ? 'active' : ''}`}
              onClick={() => setColor(color === c.id ? null : c.id)}
              title={`Only ${c.label.toLowerCase()}`}
            >
              <span className="h-3 w-3 rounded-full ring-1 ring-black/10" style={{ background: c.css }} />
              <span className="text-[0.6875rem] tabular-nums">{highlights.filter((h) => h.color === c.id).length}</span>
            </button>
          ))}
          {onAddToNotes ? (
            <button className="btn-icon ml-auto h-7 w-7" onClick={() => onAddToNotes(shown)} title="Copy these into your notes" disabled={!shown.length}>
              <NotebookPen size={14} />
            </button>
          ) : (
            <span className="ml-auto" />
          )}
          {onSummary && (
            <button className="btn-icon h-7 w-7" onClick={onSummary} title="Write notes from your highlights">
              <ScrollText size={14} />
            </button>
          )}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {!shown.length && <div className="px-2 py-3 text-sm text-muted">No highlights match</div>}
        {groups.map((g, gi) => (
          <section key={`${g.chapter?.id ?? 'none'}-${gi}`}>
            {top.length > 0 && (
              <div className="flex items-baseline gap-2 px-2 pt-3 pb-1">
                <span className="min-w-0 flex-1 truncate font-serif text-[0.8125rem] italic">{g.chapter?.title ?? 'Other pages'}</span>
                <span className="shrink-0 text-[0.6875rem] text-muted tabular-nums">{g.items.length}</span>
              </div>
            )}
            <ul className="space-y-1">
              {g.items.map((h) => (
                <li key={h.id} draggable={!!onAddToNotes} onDragStart={(e) => onAddToNotes && dragToNotes(e, highlightsToHtml([h], bookTitle), h.text)}>
                  <button onClick={() => onJump(h)} className="flex w-full cursor-grab gap-2 rounded-md p-2 text-left hover:bg-sunken active:cursor-grabbing">
                    <span className="w-1 shrink-0 self-stretch rounded-full" style={{ background: colorCss(h.color) }} />
                    <span className="min-w-0 flex-1">
                      {h.kind === 'area' ? (
                        <img src={h.image} alt="" draggable={false} className="max-h-28 max-w-full rounded-[3px] border border-line bg-white object-contain" />
                      ) : (
                        <span className="line-clamp-3 font-serif text-[0.8125rem] leading-snug">{h.text}</span>
                      )}
                      {h.note && <span className="mt-1 block text-xs text-accent">{h.note}</span>}
                      <span className="mt-0.5 block text-[0.6875rem] text-muted">p. {h.page}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  )
}
