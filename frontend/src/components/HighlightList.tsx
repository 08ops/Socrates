import { NotebookPen, ScrollText } from 'lucide-react'
import { useState } from 'react'
import type { Highlight, HighlightColor } from '../lib/api'
import { dragToNotes } from '../lib/drag'
import { colorCss, HIGHLIGHT_COLORS, highlightsToHtml } from '../lib/highlights'

/** Every highlight in the book, by page. Click one to go to it, or drag it into the notes. */
export default function HighlightList({
  highlights,
  bookTitle,
  onJump,
  onAddToNotes,
  onSummary,
}: {
  highlights: Highlight[]
  bookTitle: string
  onJump: (h: Highlight) => void
  onAddToNotes: (hs: Highlight[]) => void
  /** Write all the book's highlights up as a summary note. */
  onSummary?: () => void
}) {
  const [color, setColor] = useState<HighlightColor | null>(null)
  const shown = color ? highlights.filter((h) => h.color === color) : highlights

  if (!highlights.length)
    return (
      <div className="px-4 py-4 text-sm text-muted">
        No highlights yet.
      </div>
    )

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-1 px-3 pt-1 pb-2">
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
          </button>
        ))}
        <button className="btn-icon ml-auto h-7 w-7" onClick={() => onAddToNotes(shown)} title="Add these highlights to your notes">
          <NotebookPen size={14} />
        </button>
        {onSummary && (
          <button className="btn-icon h-7 w-7" onClick={onSummary} title="Summarize all highlights into a note">
            <ScrollText size={14} />
          </button>
        )}
      </div>
      <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-4">
        {shown.map((h) => (
          <li key={h.id} draggable onDragStart={(e) => dragToNotes(e, highlightsToHtml([h], bookTitle), h.text)}>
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
    </div>
  )
}
