import { useEffect, useState } from 'react'
import { api, type Folder, type Scope, type SearchHit } from '../lib/api'
import { useLibrarySearch } from '../lib/library'
import { openBook } from '../lib/route'
import { AskRow, LibraryResults, SearchBox, Snippet } from './LibrarySearch'

/** Find words in this book, its folder, or every book (runs on this computer, no AI). */
export default function SearchPanel({
  bookId,
  folder,
  initialQuery = '',
  onJump,
  onAsk,
}: {
  bookId: number
  folder: Folder | null
  initialQuery?: string
  onJump: (page: number) => void
  onAsk: (scope: Scope, question: string) => void
}) {
  const [q, setQ] = useState(initialQuery)
  const [picked, setScope] = useState<Scope>('book')
  const scope: Scope = picked === 'folder' && !folder ? 'book' : picked
  const words = q.trim()

  const scopes: { id: Scope; label: string; title: string }[] = [
    { id: 'book', label: 'This book', title: 'Search this book' },
    ...(folder ? [{ id: 'folder' as const, label: folder.name, title: `Search the ${folder.books} books in “${folder.name}”` }] : []),
    { id: 'library', label: 'All books', title: 'Search every book in your library' },
  ]
  const where = scope === 'folder' && folder ? `the books in “${folder.name}”` : 'all your books'

  return (
    <div className="flex h-full flex-col">
      <div className="space-y-2 px-3 pt-3 pb-2">
        <SearchBox
          value={q}
          onChange={setQ}
          autoFocus
          placeholder={scope === 'book' ? 'Search this book' : scope === 'folder' ? 'Search this folder' : 'Search all your books'}
        />
        <div className="flex rounded-md bg-sunken p-0.5" role="radiogroup" aria-label="Where to search">
          {scopes.map((s) => (
            <button
              key={s.id}
              role="radio"
              aria-checked={scope === s.id}
              onClick={() => setScope(s.id)}
              title={s.title}
              className={`min-w-0 flex-1 truncate rounded px-1.5 py-1 text-[11px] font-medium transition ${
                scope === s.id ? 'bg-surface text-accent shadow-sm ring-1 ring-line' : 'text-muted hover:text-ink'
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {scope === 'book' ? (
          <BookResults bookId={bookId} q={words} onJump={onJump} onAsk={() => onAsk('book', words)} />
        ) : (
          <ManyResults
            key={scope}
            bookId={bookId}
            folderId={scope === 'folder' ? (folder?.id ?? null) : null}
            q={words}
            where={where}
            onJump={onJump}
            onAsk={() => onAsk(scope, words)}
            onThisBook={() => setScope('book')}
          />
        )}
      </div>
    </div>
  )
}

function BookResults({ bookId, q, onJump, onAsk }: { bookId: number; q: string; onJump: (page: number) => void; onAsk: () => void }) {
  const [result, setResult] = useState<{ q: string; hits: SearchHit[]; searchable: number } | null>(null)

  // Search as the student types (after a short pause). An empty search still says whether the book has text.
  useEffect(() => {
    const ctrl = new AbortController()
    const t = setTimeout(async () => {
      try {
        const r = await api.search(bookId, q, ctrl.signal)
        setResult({ q, hits: r.results, searchable: r.searchable_pages })
      } catch (e) {
        if ((e as Error).name !== 'AbortError') setResult({ q, hits: [], searchable: -1 })
      }
    }, 250)
    return () => {
      clearTimeout(t)
      ctrl.abort()
    }
  }, [bookId, q])

  if (result?.searchable === 0)
    return <p className="px-2 pt-1 text-xs text-muted">This book is scanned (no text layer), so it can't be searched. You can still snip pages to ask about them.</p>
  if (!q || !result || result.q !== q) return null
  const hits = result.hits
  return (
    <>
      <div className="mb-2">
        <AskRow q={q} where="the whole book" onAsk={onAsk} compact />
      </div>
      <div className="px-1 pb-1 text-[11px] text-muted">
        {hits.length ? `${hits.length} page${hits.length === 1 ? '' : 's'}${hits.length === 50 ? ' (first 50)' : ''}` : 'No matches.'}
      </div>
      <ul className="space-y-0.5">
        {hits.map((h) => (
          <li key={h.page}>
            <button onClick={() => onJump(h.page)} className="w-full rounded-md p-2 text-left hover:bg-sunken">
              <span className="block text-[11px] font-semibold text-muted">p. {h.page}</span>
              <Snippet text={h.snippet} />
            </button>
          </li>
        ))}
      </ul>
    </>
  )
}

function ManyResults({
  bookId,
  folderId,
  q,
  where,
  onJump,
  onAsk,
  onThisBook,
}: {
  bookId: number
  folderId: number | null
  q: string
  where: string
  onJump: (page: number) => void
  onAsk: () => void
  onThisBook: () => void
}) {
  const { result } = useLibrarySearch(q, folderId)
  if (!q) return <p className="px-2 pt-1 text-xs text-muted">Type a word or a question to search {where} at once.</p>
  return (
    <>
      {result && (result.books.length > 0 || result.best) && (
        <div className="mb-3">
          <AskRow q={q} where={where} onAsk={onAsk} compact />
        </div>
      )}
      <LibraryResults
        result={result}
        where={where}
        currentBookId={bookId}
        compact
        onOpen={(id, page) => (id === bookId ? onJump(page) : openBook(id, { page, q }))}
        onMore={(id) => (id === bookId ? onThisBook() : openBook(id, { q }))}
      />
    </>
  )
}
