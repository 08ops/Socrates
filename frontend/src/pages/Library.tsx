import { ArrowRight, BookOpen, FileUp, Highlighter, KeyRound, Layers, Library as LibraryIcon, Loader2, Plus, ScanLine, Sparkles, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ReadingChart, StatTiles } from '../components/ProgressDashboard'
import { useToast } from '../components/Toast'
import { api, type Book, type BookProgress, type Progress, type Settings } from '../lib/api'

const COVER_COLORS = ['#2f4b7c', '#6b3f5c', '#3f6b4f', '#7c4f2f', '#3f5f6b', '#5c4f7c', '#6b5a2f', '#2f6b6b']

function coverColor(title: string) {
  let h = 0
  for (const ch of title) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return COVER_COLORS[h % COVER_COLORS.length]
}

const position = (b: Book) => (b.page_count > 1 ? Math.round(((b.last_page - 1) / (b.page_count - 1)) * 100) : 0)

function greeting() {
  const h = new Date().getHours()
  return h < 5 ? 'Studying late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
}

export default function Library({
  settings,
  onOpen,
  onOpenSettings,
}: {
  settings: Settings | null
  onOpen: (id: number, tab?: 'study') => void
  onOpenSettings: () => void
}) {
  const toast = useToast()
  const [books, setBooks] = useState<Book[] | null>(null)
  const [progress, setProgress] = useState<Progress | null>(null)
  const [uploading, setUploading] = useState(false)
  const [dragging, setDragging] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const dragDepth = useRef(0)

  useEffect(() => {
    api.books().then(setBooks).catch((e: Error) => toast(e.message, 'error'))
    api.progress().then(setProgress).catch(() => setProgress(null))
  }, [toast])

  const bookProgress = useMemo(() => new Map((progress?.books ?? []).map((b) => [b.id, b])), [progress])

  const upload = async (files: FileList | null) => {
    const file = files?.[0]
    if (!file) return
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      toast('Socrates reads PDF files. Pick a .pdf.', 'error')
      return
    }
    setUploading(true)
    try {
      const book = await api.upload(file)
      onOpen(book.id)
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      setUploading(false)
      if (input.current) input.current.value = ''
    }
  }

  const remove = async (book: Book) => {
    if (!confirm(`Remove "${book.title}" from your library? Its notes, highlights, chat, summaries and flashcards will be deleted too.`)) return
    await api.deleteBook(book.id)
    setBooks((bs) => bs?.filter((b) => b.id !== book.id) ?? null)
  }

  const pick = () => input.current?.click()
  const latest = books?.[0]

  return (
    // Drop a PDF anywhere on the page.
    <div
      className="min-h-full"
      onDragEnter={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        dragDepth.current++
        setDragging(true)
      }}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1)
        if (!dragDepth.current) setDragging(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        dragDepth.current = 0
        setDragging(false)
        upload(e.dataTransfer.files)
      }}
    >
      <input ref={input} type="file" accept="application/pdf,.pdf" className="hidden" onChange={(e) => upload(e.target.files)} />
      {dragging && (
        <div className="pointer-events-none fixed inset-3 z-40 flex items-center justify-center rounded-2xl border-2 border-dashed border-accent bg-accent-soft/85 backdrop-blur-sm">
          <div className="text-center">
            <FileUp size={32} className="mx-auto mb-2 text-accent" />
            <div className="font-serif text-2xl">Drop to add it to your library</div>
          </div>
        </div>
      )}

      <div className="mx-auto max-w-6xl px-6 pt-8 pb-20">
        {settings && !settings.has_key && (
          <button
            onClick={onOpenSettings}
            className="mb-8 flex w-full items-center gap-3 rounded-xl border border-accent/40 bg-accent-soft px-4 py-3 text-left text-sm transition hover:border-accent"
          >
            <KeyRound size={18} className="shrink-0 text-accent" />
            <span>
              <strong>Add your free Gemini API key</strong> so Socrates can answer questions, summarize and make flashcards. You can read,
              highlight and take notes without one.
            </span>
            <ArrowRight size={16} className="ml-auto shrink-0 text-accent" />
          </button>
        )}

        {books === null ? (
          <div className="flex justify-center py-24 text-muted">
            <Loader2 className="animate-spin" />
          </div>
        ) : books.length === 0 || !latest ? (
          <Welcome uploading={uploading} onPick={pick} />
        ) : (
          <>
            <h1 className="mb-5 font-serif text-3xl tracking-tight">{greeting()}</h1>
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_26rem]">
              <ContinueCard book={latest} p={bookProgress.get(latest.id)} onOpen={onOpen} />
              {progress && <StatTiles progress={progress} />}
            </div>

            <section className="mt-12">
              <div className="mb-5 flex items-center gap-3">
                <h2 className="font-serif text-2xl tracking-tight">Your library</h2>
                <span className="text-sm text-muted">
                  {books.length} book{books.length === 1 ? '' : 's'}
                </span>
                <button className="btn-primary ml-auto" onClick={pick} disabled={uploading}>
                  {uploading ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />} Add a book
                </button>
              </div>
              <div className="grid grid-cols-2 gap-x-6 gap-y-8 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                {books.map((b) => (
                  <BookCard key={b.id} book={b} p={bookProgress.get(b.id)} onOpen={onOpen} onRemove={remove} />
                ))}
                <AddTile uploading={uploading} onPick={pick} />
              </div>
            </section>

            {progress && (
              <section className="mt-14">
                <h2 className="mb-4 font-serif text-2xl tracking-tight">Reading activity</h2>
                <ReadingChart days={progress.days} />
              </section>
            )}
          </>
        )}
      </div>
    </div>
  )
}

/** A thumbnail of the first page, or a coloured cover with the title if there isn't one. */
function Cover({ book, className = '' }: { book: Book; className?: string }) {
  const [failed, setFailed] = useState(false)
  if (failed)
    return (
      <div className={`flex flex-col justify-between p-4 text-white ${className}`} style={{ background: coverColor(book.title) }}>
        <div className="line-clamp-5 pl-1 font-serif text-lg leading-snug">{book.title}</div>
      </div>
    )
  return <img src={`/api/books/${book.id}/cover`} alt="" loading="lazy" onError={() => setFailed(true)} className={`bg-white object-cover object-top ${className}`} />
}

function ContinueCard({ book, p, onOpen }: { book: Book; p?: BookProgress; onOpen: (id: number, tab?: 'study') => void }) {
  const pct = position(book)
  const started = book.last_page > 1
  return (
    <div className="flex gap-5 rounded-xl border border-line bg-surface p-5">
      <button onClick={() => onOpen(book.id)} className="relative w-28 shrink-0 self-start overflow-hidden rounded-md shadow-md ring-1 ring-black/10 transition hover:-translate-y-0.5 hover:shadow-lg" aria-label={`Open ${book.title}`}>
        <Cover book={book} className="aspect-[3/4] w-full" />
        <span className="absolute inset-y-0 left-0 w-1.5 bg-gradient-to-r from-black/25 to-transparent" />
      </button>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="text-xs font-semibold tracking-wider text-muted uppercase">{started ? 'Continue reading' : 'Start reading'}</div>
        <h2 className="mt-1 line-clamp-2 font-serif text-2xl leading-tight" title={book.title}>
          {book.title}
        </h2>
        <div className="mt-2 text-sm text-muted">
          {[
            started ? `Page ${book.last_page} of ${book.page_count}` : `${book.page_count} pages`,
            p && p.pages_read > 0 ? `${p.percent}% read` : '',
            p && p.minutes > 0 ? `${p.minutes >= 90 ? `${Math.round(p.minutes / 60)} h` : `${p.minutes} min`} so far` : '',
            p?.quiz_average != null ? `quiz average ${p.quiz_average}%` : '',
          ]
            .filter(Boolean)
            .join(' · ')}
        </div>
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-sunken">
          <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${pct}%` }} />
        </div>
        <div className="mt-auto flex flex-wrap gap-2 pt-4">
          <button className="btn-primary" onClick={() => onOpen(book.id)}>
            <BookOpen size={15} /> {started ? `Continue on page ${book.last_page}` : 'Open the book'}
          </button>
          {p && p.due > 0 && (
            <button className="btn" onClick={() => onOpen(book.id, 'study')}>
              <Layers size={15} /> Review {p.due} card{p.due === 1 ? '' : 's'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function BookCard({ book: b, p, onOpen, onRemove }: { book: Book; p?: BookProgress; onOpen: (id: number, tab?: 'study') => void; onRemove: (b: Book) => void }) {
  const pct = position(b)
  return (
    <div className="group relative">
      <button onClick={() => onOpen(b.id)} className="block w-full text-left">
        <div className="relative overflow-hidden rounded-md shadow-md ring-1 ring-black/10 transition duration-200 group-hover:-translate-y-1 group-hover:shadow-xl">
          <Cover book={b} className="aspect-[3/4] w-full" />
          <span className="absolute inset-y-0 left-0 w-1.5 bg-gradient-to-r from-black/25 to-transparent" />
          <div className="absolute top-2 left-2 flex flex-col items-start gap-1">
            {p && p.due > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-[11px] font-semibold text-accent-ink shadow">
                <Layers size={11} /> {p.due} due
              </span>
            )}
            {!b.has_text && (
              <span className="inline-flex items-center gap-1 rounded-full bg-black/55 px-2 py-0.5 text-[11px] text-white">
                <ScanLine size={11} /> scanned
              </span>
            )}
          </div>
          {pct > 0 && (
            <div className="absolute inset-x-0 bottom-0 h-1 bg-black/10">
              <div className="h-full bg-accent" style={{ width: `${pct}%` }} />
            </div>
          )}
        </div>
        <div className="mt-2.5 line-clamp-2 font-serif text-[15px] leading-snug" title={b.title}>
          {b.title}
        </div>
        <div className="mt-0.5 text-xs text-muted">
          {b.last_page > 1 ? `Page ${b.last_page} of ${b.page_count}` : `${b.page_count} pages · not started`}
        </div>
      </button>
      <button
        onClick={() => onRemove(b)}
        className="absolute top-2 right-2 rounded-md bg-black/45 p-1.5 text-white opacity-0 transition group-hover:opacity-100 hover:bg-black/65 focus:opacity-100"
        aria-label={`Remove ${b.title}`}
        title="Remove from library"
      >
        <Trash2 size={14} />
      </button>
    </div>
  )
}

function AddTile({ uploading, onPick }: { uploading: boolean; onPick: () => void }) {
  return (
    <button
      onClick={onPick}
      disabled={uploading}
      className="flex aspect-[3/4] flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed border-line text-muted transition hover:border-accent hover:bg-surface hover:text-accent"
    >
      {uploading ? <Loader2 size={24} className="animate-spin" /> : <Plus size={24} />}
      <span className="text-sm font-medium">{uploading ? 'Reading…' : 'Add a book'}</span>
      <span className="text-xs">or drop a PDF anywhere</span>
    </button>
  )
}

function Welcome({ uploading, onPick }: { uploading: boolean; onPick: () => void }) {
  const points: { Icon: typeof Highlighter; title: string; body: string }[] = [
    { Icon: Highlighter, title: 'Read and highlight', body: 'Your highlights and notes stay with the book.' },
    { Icon: Sparkles, title: 'Ask about any passage', body: 'Explain, simplify, define, or let Socrates question you.' },
    { Icon: LibraryIcon, title: 'Study what you read', body: 'Flashcards, quizzes and a glossary for each chapter.' },
  ]
  return (
    <div className="mx-auto max-w-3xl pt-6 text-center">
      <h1 className="font-serif text-4xl tracking-tight">Read, ask, understand</h1>
      <p className="mx-auto mt-3 max-w-xl text-muted">Add a PDF and study it with a patient tutor beside the page. Textbooks, papers and novels all work, scanned ones too.</p>
      <button
        onClick={onPick}
        disabled={uploading}
        className="mt-8 flex w-full flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-line bg-surface/60 px-6 py-14 transition hover:border-accent hover:bg-surface"
      >
        {uploading ? <Loader2 className="animate-spin text-accent" size={30} /> : <FileUp className="text-accent" size={30} />}
        <span className="text-lg font-medium">{uploading ? 'Reading your book…' : 'Drop a PDF here, or click to choose one'}</span>
        <span className="text-sm text-muted">It stays on this computer.</span>
      </button>
      <ul className="mt-10 grid gap-4 text-left sm:grid-cols-3">
        {points.map(({ Icon, title, body }) => (
          <li key={title} className="flex gap-3">
            <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
              <Icon size={16} />
            </span>
            <span className="text-sm">
              <strong className="block font-medium">{title}</strong>
              <span className="text-muted">{body}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}
