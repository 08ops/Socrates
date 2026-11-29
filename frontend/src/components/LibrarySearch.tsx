import { ArrowRight, Loader2, Search, Sparkles, X } from 'lucide-react'
import { Fragment, useEffect, useRef } from 'react'
import type { LibrarySearch } from '../lib/api'
import { Cover } from './BookCard'

export function SearchBox({
  value,
  onChange,
  placeholder,
  busy,
  autoFocus,
  className = '',
}: {
  value: string
  onChange: (v: string) => void
  placeholder: string
  busy?: boolean
  autoFocus?: boolean
  className?: string
}) {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (autoFocus) input.current?.focus()
  }, [autoFocus])
  return (
    <div className={`relative ${className}`}>
      <Search size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
      <input
        ref={input}
        type="search"
        className="input py-2 pr-9 pl-9 [&::-webkit-search-cancel-button]:hidden"
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => e.key === 'Escape' && onChange('')}
        aria-label={placeholder}
      />
      {busy ? (
        <Loader2 size={14} className="absolute top-1/2 right-3 -translate-y-1/2 animate-spin text-muted" />
      ) : (
        value && (
          <button className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-muted hover:text-ink" onClick={() => onChange('')} aria-label="Clear search">
            <X size={14} />
          </button>
        )
      )}
    </div>
  )
}

/** A search snippet with the matched words marked. */
export function Snippet({ text, lines = 3 }: { text: string; lines?: 2 | 3 }) {
  const parts = text.replace(/\s+/g, ' ').split(/\[\[|\]\]/)
  return (
    <span className={`${lines === 2 ? 'line-clamp-2' : 'line-clamp-3'} font-serif text-[13px] leading-snug`}>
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

/** A big "ask Socrates" row on top of search results. */
export function AskRow({ q, where, onAsk, compact }: { q: string; where: string; onAsk: () => void; compact?: boolean }) {
  const oneBook = where === 'the whole book'
  return (
    <button
      className={`group flex w-full items-start gap-2.5 rounded-lg border border-accent/30 bg-accent-soft/60 text-left transition hover:border-accent/60 hover:bg-accent-soft ${compact ? 'p-2 text-xs' : 'p-3 text-sm'}`}
      onClick={onAsk}
    >
      <Sparkles size={compact ? 14 : 16} className="mt-0.5 shrink-0 text-accent" />
      <span className="min-w-0 flex-1">
        <strong className="text-accent">Ask Socrates: “{q}”</strong>
        <span className="block text-muted">
          Answers from the best-matching pages of {where}, {oneBook ? 'with page references' : 'citing each book and page'}.
        </span>
      </span>
      {!compact && <ArrowRight size={16} className="mt-0.5 shrink-0 text-accent transition group-hover:translate-x-0.5" />}
    </button>
  )
}

/** Search results grouped by book. */
export function LibraryResults({
  result,
  where,
  currentBookId,
  compact,
  onOpen,
  onMore,
}: {
  result: LibrarySearch | null
  where: string
  currentBookId?: number
  compact?: boolean
  onOpen: (bookId: number, page: number) => void
  onMore: (bookId: number) => void
}) {
  if (!result) return null
  const pages = result.books.reduce((n, b) => n + b.total, 0)
  // The book being read comes first in the sidebar.
  const books = currentBookId ? [...result.books].sort((a, b) => Number(b.id === currentBookId) - Number(a.id === currentBookId)) : result.books

  return (
    <div>
      <div className={`text-muted ${compact ? 'px-1 pb-1 text-[11px]' : 'mb-3 text-sm'}`}>
        {result.books.length
          ? `${pages} page${pages === 1 ? '' : 's'} in ${result.books.length} book${result.books.length === 1 ? '' : 's'}`
          : result.best
            ? 'No page has all of these words. Socrates can still look for the closest matches.'
            : result.searched
              ? `None of these words appear in ${where}.`
              : `There's nothing to search in ${where} yet.`}
        {result.scanned > 0 && ` · ${result.scanned} scanned book${result.scanned === 1 ? '' : 's'} can't be searched`}
      </div>
      <ul className={compact ? 'space-y-3' : 'space-y-4'}>
        {books.map((b) => (
          <li key={b.id} className={compact ? '' : 'overflow-hidden rounded-xl border border-line bg-surface'}>
            <div className={`flex items-center gap-3 ${compact ? 'px-1 pb-1' : 'border-b border-line px-4 py-2.5'}`}>
              {!compact && <Cover book={b} className="h-10 w-[30px] shrink-0 rounded-[3px] ring-1 ring-black/10" />}
              <span className={`min-w-0 flex-1 truncate font-serif ${compact ? 'text-[13px] font-medium' : 'text-base'}`} title={b.title}>
                {b.id === currentBookId ? `This book · ${b.title}` : b.title}
              </span>
              <span className="shrink-0 text-xs text-muted">
                {b.total} page{b.total === 1 ? '' : 's'}
              </span>
            </div>
            <ul className={compact ? 'space-y-0.5' : 'divide-y divide-line'}>
              {b.hits.map((h) => (
                <li key={h.page}>
                  <button onClick={() => onOpen(b.id, h.page)} className={`flex w-full gap-3 text-left hover:bg-sunken ${compact ? 'rounded-md p-2' : 'px-4 py-2.5'}`}>
                    <span className={`shrink-0 font-semibold text-muted tabular-nums ${compact ? 'w-9 text-[11px]' : 'w-12 pt-px text-xs'}`}>p. {h.page}</span>
                    <Snippet text={h.snippet} lines={compact ? 3 : 2} />
                  </button>
                </li>
              ))}
            </ul>
            {b.total > b.hits.length && (
              <button
                onClick={() => onMore(b.id)}
                className={`flex w-full items-center gap-1 text-left font-medium text-accent hover:underline ${compact ? 'px-2 pt-0.5 text-xs' : 'border-t border-line px-4 py-2 text-sm'}`}
              >
                {b.total - b.hits.length} more page{b.total - b.hits.length === 1 ? '' : 's'} in this book <ArrowRight size={13} />
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
