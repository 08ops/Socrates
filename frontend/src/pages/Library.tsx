import { ArrowRight, BookOpen, FileUp, Folder as FolderIcon, FolderPlus, Highlighter, KeyRound, Layers, Library as LibraryIcon, Loader2, Plus, Sparkles } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState, type DragEvent } from 'react'
import { AddTile, BookCard, Cover, CoverFan } from '../components/BookCard'
import { FolderNameDialog } from '../components/FolderDialogs'
import { AskRow, LibraryResults, SearchBox } from '../components/LibrarySearch'
import { ReadingChart, StatTiles } from '../components/ProgressDashboard'
import { useToast } from '../components/Toast'
import { DropOverlay } from '../components/Upload'
import { api, type Book, type BookProgress, type Folder, type Progress, type Settings } from '../lib/api'
import { BOOK_DRAG, formatMinutes, plural, position, useBookUpload, useLibrarySearch, useMoveBook } from '../lib/library'
import { openBook, openFolder } from '../lib/route'

function greeting() {
  const h = new Date().getHours()
  return h < 5 ? 'Studying late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
}

export default function Library({ settings, onOpenSettings }: { settings: Settings | null; onOpenSettings: () => void }) {
  const toast = useToast()
  const [books, setBooks] = useState<Book[] | null>(null)
  const [folders, setFolders] = useState<Folder[]>([])
  const [progress, setProgress] = useState<Progress | null>(null)
  const [creating, setCreating] = useState(false)
  const [q, setQ] = useState('')
  const search = useLibrarySearch(q, null)

  const load = useCallback(() => {
    api.books().then(setBooks).catch((e: Error) => toast(e.message, 'error'))
    api.folders().then(setFolders).catch(() => setFolders([]))
    api.progress().then(setProgress).catch(() => setProgress(null))
  }, [toast])
  useEffect(load, [load])

  const upload = useBookUpload(null, load)
  const { move, dialog: moveDialog } = useMoveBook(folders, load)
  const bookProgress = useMemo(() => new Map((progress?.books ?? []).map((b) => [b.id, b])), [progress])
  const titles = useMemo(() => new Map((books ?? []).map((b) => [b.id, b.title])), [books])

  const remove = async (book: Book) => {
    if (!confirm(`Remove "${book.title}" from your library? Its notes, highlights, chat, summaries and flashcards will be deleted too.`)) return
    await api.deleteBook(book.id)
    load()
  }

  const loose = books?.filter((b) => !b.folder_id || !folders.some((f) => f.id === b.folder_id)) ?? []
  const latest = books?.[0]
  const latestFolder = folders.find((f) => f.id === latest?.folder_id)

  return (
    <div className="min-h-full" {...upload.dropProps}>
      {upload.fileInput}
      {upload.dragging && <DropOverlay where="your library" />}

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
        ) : books.length === 0 && folders.length === 0 ? (
          <Welcome uploading={upload.uploading} onPick={upload.pick} />
        ) : (
          <>
            <div className="mb-5 flex flex-wrap items-center gap-x-6 gap-y-3">
              <h1 className="font-serif text-3xl tracking-tight">{greeting()}</h1>
              <SearchBox value={q} onChange={setQ} busy={search.busy} placeholder="Search all your books" className="ml-auto w-full sm:w-80" />
            </div>

            {q.trim() ? (
              <section aria-label="Search results" className="max-w-3xl">
                {search.result?.best && (
                  <div className="mb-5">
                    <AskRow
                      q={q.trim()}
                      where="all your books"
                      onAsk={() => openBook(search.result!.best!.book_id, { page: search.result!.best!.page, ask: q.trim(), scope: 'library' })}
                    />
                  </div>
                )}
                <LibraryResults
                  result={search.result}
                  where="your books"
                  onOpen={(id, page) => openBook(id, { page, q: q.trim() })}
                  onMore={(id) => openBook(id, { q: q.trim() })}
                />
              </section>
            ) : (
              <>
                {latest && (
                  <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_26rem]">
                    <ContinueCard book={latest} p={bookProgress.get(latest.id)} folder={latestFolder} />
                    {progress && <StatTiles progress={progress} />}
                  </div>
                )}

                {folders.length > 0 && (
                  <section className="mt-12">
                    <div className="mb-5 flex items-center gap-3">
                      <h2 className="font-serif text-2xl tracking-tight">Folders</h2>
                      <span className="text-sm text-muted">{folders.length}</span>
                      <button className="btn ml-auto" onClick={() => setCreating(true)}>
                        <FolderPlus size={15} /> New folder
                      </button>
                    </div>
                    <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                      {folders.map((f) => (
                        <FolderCard
                          key={f.id}
                          folder={f}
                          titles={titles}
                          onDropBook={(id) => {
                            const b = books.find((x) => x.id === id)
                            if (b && b.folder_id !== f.id) move(b, f.id)
                          }}
                        />
                      ))}
                    </div>
                  </section>
                )}

                <section className="mt-12">
                  <div className="mb-5 flex flex-wrap items-center gap-3">
                    <h2 className="font-serif text-2xl tracking-tight">{folders.length ? 'Not in a folder' : 'Your library'}</h2>
                    <span className="text-sm text-muted">
                      {plural(loose.length, 'book')}
                    </span>
                    <div className="ml-auto flex gap-2">
                      {folders.length === 0 && (
                        <button className="btn" onClick={() => setCreating(true)} title="Group books for one course or topic">
                          <FolderPlus size={15} /> New folder
                        </button>
                      )}
                      <button className="btn-primary" onClick={upload.pick} disabled={upload.uploading}>
                        {upload.uploading ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />} Add a book
                      </button>
                    </div>
                  </div>
                  {folders.length > 0 && loose.length > 0 && (
                    <p className="-mt-3 mb-5 text-sm text-muted">Drag a book onto a folder to file it, or use its ⋯ menu.</p>
                  )}
                  <div className="grid grid-cols-2 gap-x-6 gap-y-8 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                    {loose.map((b) => (
                      <BookCard key={b.id} book={b} p={bookProgress.get(b.id)} folders={folders} onMove={move} onRemove={remove} />
                    ))}
                    <AddTile uploading={upload.uploading} onPick={upload.pick} />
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
          </>
        )}
      </div>
      {creating && (
        <FolderNameDialog
          onClose={() => setCreating(false)}
          onSaved={(f) => {
            setCreating(false)
            openFolder(f.id)
          }}
        />
      )}
      {moveDialog}
    </div>
  )
}

function FolderCard({ folder: f, titles, onDropBook }: { folder: Folder; titles: Map<number, string>; onDropBook: (bookId: number) => void }) {
  const [over, setOver] = useState(false)
  const isBook = (e: DragEvent) => e.dataTransfer.types.includes(BOOK_DRAG)
  return (
    <button
      onClick={() => openFolder(f.id)}
      onDragOver={(e) => {
        if (!isBook(e)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        if (!isBook(e)) return
        e.preventDefault()
        setOver(false)
        onDropBook(Number(e.dataTransfer.getData(BOOK_DRAG)))
      }}
      className={`group overflow-hidden rounded-xl border bg-surface text-left transition duration-200 hover:-translate-y-0.5 hover:shadow-lg ${
        over ? 'border-accent ring-2 ring-accent/40' : 'border-line'
      }`}
    >
      <div className={`h-36 px-6 pt-5 transition-colors ${over ? 'bg-accent-soft' : 'bg-sunken/70'}`}>
        <CoverFan ids={f.book_ids} titles={titles} />
      </div>
      <div className="border-t border-line px-4 pt-3 pb-4">
        <div className="flex items-center gap-2">
          <FolderIcon size={15} className="shrink-0 text-accent" />
          <span className="min-w-0 flex-1 truncate font-serif text-lg leading-tight" title={f.name}>
            {f.name}
          </span>
          {f.due > 0 && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-[11px] font-semibold text-accent-ink">
              <Layers size={11} /> {f.due}
            </span>
          )}
        </div>
        <div className="mt-1 text-xs text-muted">
          {over
            ? 'Drop to move the book here'
            : [plural(f.books, 'book'), f.books ? `${f.percent}% read` : '', f.minutes ? formatMinutes(f.minutes) : ''].filter(Boolean).join(' · ')}
        </div>
        <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-sunken">
          <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${f.percent}%` }} />
        </div>
      </div>
    </button>
  )
}

function ContinueCard({ book, p, folder }: { book: Book; p?: BookProgress; folder?: Folder }) {
  const pct = position(book)
  const started = book.last_page > 1
  return (
    <div className="flex gap-5 rounded-xl border border-line bg-surface p-5">
      <button
        onClick={() => openBook(book.id)}
        className="relative w-28 shrink-0 self-start overflow-hidden rounded-md shadow-md ring-1 ring-black/10 transition hover:-translate-y-0.5 hover:shadow-lg"
        aria-label={`Open ${book.title}`}
      >
        <Cover book={book} className="aspect-[3/4] w-full" />
        <span className="absolute inset-y-0 left-0 w-1.5 bg-gradient-to-r from-black/25 to-transparent" />
      </button>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 text-xs font-semibold tracking-wider text-muted uppercase">
          {started ? 'Continue reading' : 'Start reading'}
          {folder && (
            <button
              onClick={() => openFolder(folder.id)}
              className="inline-flex min-w-0 items-center gap-1 rounded-full bg-sunken px-2 py-0.5 font-medium tracking-normal normal-case hover:text-ink"
            >
              <FolderIcon size={11} /> <span className="truncate">{folder.name}</span>
            </button>
          )}
        </div>
        <h2 className="mt-1 line-clamp-2 font-serif text-2xl leading-tight" title={book.title}>
          {book.title}
        </h2>
        <div className="mt-2 text-sm text-muted">
          {[
            started ? `Page ${book.last_page} of ${book.page_count}` : `${book.page_count} pages`,
            p && p.pages_read > 0 ? `${p.percent}% read` : '',
            p && p.minutes > 0 ? `${formatMinutes(p.minutes)} so far` : '',
            p?.quiz_average != null ? `quiz average ${p.quiz_average}%` : '',
          ]
            .filter(Boolean)
            .join(' · ')}
        </div>
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-sunken">
          <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${pct}%` }} />
        </div>
        <div className="mt-auto flex flex-wrap gap-2 pt-4">
          <button className="btn-primary" onClick={() => openBook(book.id)}>
            <BookOpen size={15} /> {started ? `Continue on page ${book.last_page}` : 'Open the book'}
          </button>
          {p && p.due > 0 && (
            <button className="btn" onClick={() => openBook(book.id, { tab: 'study' })}>
              <Layers size={15} /> Review {plural(p.due, 'card')}
            </button>
          )}
        </div>
      </div>
    </div>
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
        <span className="text-lg font-medium">{uploading ? 'Reading your book…' : 'Drop PDFs here, or click to choose'}</span>
        <span className="text-sm text-muted">They stay on this computer.</span>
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
