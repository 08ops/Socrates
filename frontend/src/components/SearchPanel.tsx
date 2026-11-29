import { Library, Loader2, Search } from 'lucide-react'
import { Fragment, useEffect, useRef, useState } from 'react'
import { api, type SearchHit } from '../lib/api'

/** Find words anywhere in the book (runs on this computer, no AI). */
export default function SearchPanel({
  bookId,
  onJump,
  onAskBook,
}: {
  bookId: number
  onJump: (page: number) => void
  onAskBook: (question: string) => void
}) {
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<SearchHit[] | null>(null)
  const [searchable, setSearchable] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => input.current?.focus(), [])

  // Search as the student types (after a short pause).
  useEffect(() => {
    const ctrl = new AbortController()
    const t = setTimeout(async () => {
      setBusy(true)
      try {
        const r = await api.search(bookId, q.trim(), ctrl.signal)
        setHits(q.trim() ? r.results : null)
        setSearchable(r.searchable_pages)
      } catch (e) {
        if ((e as Error).name !== 'AbortError') setHits([])
      } finally {
        if (!ctrl.signal.aborted) setBusy(false)
      }
    }, 250)
    return () => {
      clearTimeout(t)
      ctrl.abort()
    }
  }, [bookId, q])

  return (
    <div className="flex h-full flex-col">
      <div className="px-3 pt-3 pb-2">
        <div className="relative">
          <Search size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted" />
          <input ref={input} className="input py-1.5 pr-8 pl-8" placeholder="Search this book" value={q} onChange={(e) => setQ(e.target.value)} />
          {busy && <Loader2 size={13} className="absolute top-1/2 right-2.5 -translate-y-1/2 animate-spin text-muted" />}
        </div>
        {searchable === 0 && (
          <p className="mt-2 text-xs text-muted">This book is scanned (no text layer), so it can't be searched. You can still snip pages to ask about them.</p>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {hits && q.trim() && (
          <button
            className="mb-2 flex w-full items-start gap-2 rounded-md border border-accent/30 bg-accent-soft/60 p-2 text-left text-xs hover:bg-accent-soft"
            onClick={() => onAskBook(q.trim())}
          >
            <Library size={14} className="mt-0.5 shrink-0 text-accent" />
            <span>
              <strong className="text-accent">Ask Socrates about “{q.trim()}”</strong>
              <span className="block text-muted">Answers from the best-matching pages of the whole book, with page references.</span>
            </span>
          </button>
        )}
        {hits && (
          <div className="px-1 pb-1 text-[11px] text-muted">
            {hits.length ? `${hits.length} page${hits.length === 1 ? '' : 's'}${hits.length === 50 ? ' (first 50)' : ''}` : 'No matches.'}
          </div>
        )}
        <ul className="space-y-0.5">
          {hits?.map((h) => (
            <li key={h.page}>
              <button onClick={() => onJump(h.page)} className="w-full rounded-md p-2 text-left hover:bg-sunken">
                <span className="block text-[11px] font-semibold text-muted">p. {h.page}</span>
                <Snippet text={h.snippet} />
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

function Snippet({ text }: { text: string }) {
  const parts = text.replace(/\s+/g, ' ').split(/\[\[|\]\]/)
  return (
    <span className="line-clamp-3 font-serif text-[13px] leading-snug">
      {parts.map((p, i) =>
        i % 2 ? (
          <mark key={i} className="rounded-sm bg-[#ffe066] px-0.5 text-ink dark:bg-[#7a6a1f]">
            {p}
          </mark>
        ) : (
          <Fragment key={i}>{p}</Fragment>
        ),
      )}
    </span>
  )
}
