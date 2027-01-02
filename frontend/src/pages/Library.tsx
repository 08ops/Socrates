import { ArrowRight, FileUp, FolderPlus, KeyRound, Loader2, Plus, Smartphone } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState, type DragEvent } from 'react'
import { AddTile, BookCard, Cover, CoverFan, NOTES_LINK } from '../components/BookCard'
import { FolderNameDialog } from '../components/FolderDialogs'
import { AskRow, LibraryResults, SearchBox } from '../components/LibrarySearch'
import { Almanac, ReadingChart } from '../components/ProgressDashboard'
import PlanToday from '../components/PlanToday'
import NotesButton from '../components/NotesButton'
import PhoneConnect from '../components/PhoneConnect'
import { LIBRARY_GUIDE } from '../components/guides'
import { InHeader, SectionHead } from '../components/Section'
import { useToast } from '../components/Toast'
import { DropOverlay } from '../components/Upload'
import { api, ON_PHONE, type Book, type BookProgress, type Chapter, type Folder, type Progress, type Settings } from '../lib/api'
import { openConnect } from '../lib/connect'
import { useGuide } from '../lib/guide'
import { OFFLINE } from '../lib/offline'
import { BOOK_DRAG, formatMinutes, plural, position, useBookUpload, useLibrarySearch, useMoveBook } from '../lib/library'
import { isSlides, lengthLabel } from '../lib/slides'
import { openBook, openFolder, openStudy } from '../lib/route'

export default function Library({ settings }: { settings: Settings | null }) {
  const toast = useToast()
  const [books, setBooks] = useState<Book[] | null>(null)
  const [folders, setFolders] = useState<Folder[]>([])
  const [progress, setProgress] = useState<Progress | null>(null)
  const [creating, setCreating] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [q, setQ] = useState('')
  const search = useLibrarySearch(q, null)
  useGuide('library', LIBRARY_GUIDE, books !== null)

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
    if (!confirm(`Remove "${book.title}" from your library? Its highlights, chat, summaries and flashcards will be deleted too. Its notes stay in Notes.`)) return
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

      <InHeader>
        {!!books && (books.length > 0 || folders.length > 0) && (
          <SearchBox value={q} onChange={setQ} busy={search.busy} placeholder="Search all your books" className="w-72 max-w-full" guide="search" />
        )}
        {!ON_PHONE && (
          <button className="btn ml-2 shrink-0" onClick={() => setConnecting(true)} title="Connect a phone" data-guide="connect-phone">
            <Smartphone size={15} />
            <span className="max-md:hidden">Connect a phone</span>
          </button>
        )}
      </InHeader>

      <div className="mx-auto max-w-6xl px-6 pt-10 pb-24">
        {settings && !settings.has_key && !OFFLINE && (
          <button
            onClick={() => openConnect()}
            data-guide="connect-gemini"
            className="mb-10 flex w-full items-center gap-3 rounded-lg border border-accent/30 bg-accent-soft/60 px-4 py-3 text-left text-sm transition hover:border-accent"
          >
            <KeyRound size={17} className="shrink-0 text-accent" />
            <span>
              <strong className="font-semibold">Connect Gemini</strong> to ask Socrates questions.
            </span>
            <ArrowRight size={16} className="ml-auto shrink-0 text-accent" />
          </button>
        )}

        {books === null ? (
          <div className="flex justify-center py-24 text-muted">
            <Loader2 className="animate-spin" />
          </div>
        ) : books.length === 0 && folders.length === 0 ? (
          OFFLINE ? (
            <div className="py-24 text-center text-muted">No books kept on this phone</div>
          ) : (
            <Welcome uploading={upload.uploading} onPick={upload.pick} />
          )
        ) : (
          <>
            {q.trim() ? (
              <section aria-label="Search results" className="max-w-3xl">
                {search.result?.best && (
                  <div className="mb-5">
                    <AskRow
                      q={q.trim()}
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
                  <div className="grid grid-cols-[minmax(0,1fr)] gap-x-14 gap-y-10 lg:grid-cols-[minmax(0,1fr)_18rem]">
                    <ReadingNow book={latest} p={bookProgress.get(latest.id)} folder={latestFolder} />
                    {progress && <Almanac progress={progress} />}
                  </div>
                )}

                <PlanToday />

                {folders.length > 0 && (
                  <section className="mt-16">
                    <SectionHead title="Folders" count={folders.length}>
                      <button className="btn" onClick={() => setCreating(true)} data-guide="new-folder">
                        <FolderPlus size={15} /> New folder
                      </button>
                    </SectionHead>
                    <div className="grid gap-x-8 gap-y-10 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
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

                <section className="mt-16">
                  <SectionHead title={folders.length ? 'Not in a folder' : 'Books'} count={loose.length}>
                    {folders.length === 0 && !OFFLINE && (
                      <button className="btn" onClick={() => setCreating(true)} data-guide="new-folder">
                        <FolderPlus size={15} /> New folder
                      </button>
                    )}
                    {!OFFLINE && (
                      <button className="btn-primary" onClick={upload.pick} disabled={upload.uploading} data-guide="add-book">
                        {upload.uploading ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />} Add a book
                      </button>
                    )}
                  </SectionHead>
                  <div className="grid grid-cols-2 gap-x-8 gap-y-10 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                    {loose.map((b) => (
                      <BookCard key={b.id} book={b} p={bookProgress.get(b.id)} folders={folders} onMove={move} onRemove={remove} />
                    ))}
                    {!OFFLINE && <AddTile uploading={upload.uploading} onPick={upload.pick} />}
                  </div>
                </section>

                {progress && (
                  <section className="mt-16">
                    <SectionHead title="Reading activity" />
                    <ReadingChart days={progress.days} year={progress.year} />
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
      {connecting && <PhoneConnect onClose={() => setConnecting(false)} />}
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
      data-guide="folder"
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
      className="group text-left"
    >
      <div
        className={`relative h-40 rounded-lg px-6 pt-6 transition-colors ${
          over ? 'bg-accent-soft ring-2 ring-accent/50' : 'bg-sunken/70 group-hover:bg-sunken'
        }`}
      >
        <CoverFan ids={f.book_ids} titles={titles} />
        <span className="absolute inset-x-0 bottom-0 h-px bg-ink/10" aria-hidden />
      </div>
      <div className="mt-3.5 flex items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate font-serif text-xl leading-tight" title={f.name}>
          {f.name}
        </span>
        {f.due > 0 && <span className="shrink-0 text-xs font-semibold text-ribbon tabular-nums">{f.due} due</span>}
      </div>
      <div className="mt-1 text-sm text-muted">
        {over
          ? 'Drop to move the book here'
          : [plural(f.books, 'book'), f.books ? `${f.percent}% read` : '', f.minutes ? formatMinutes(f.minutes) : ''].filter(Boolean).join(' · ')}
      </div>
    </button>
  )
}

/** The book last opened: its cover, its title, the chapter, how far along it is and the way back in. */
function ReadingNow({ book, p, folder }: { book: Book; p?: BookProgress; folder?: Folder }) {
  const pct = position(book)
  const started = book.last_page > 1
  const [chapters, setChapters] = useState<Chapter[]>([])
  useEffect(() => {
    api.chapters(book.id).then(setChapters).catch(() => setChapters([]))
  }, [book.id])
  // The deepest chapter the bookmark is in.
  const chapter = started
    ? chapters.reduce<Chapter | null>((best, c) => (!c.manual && c.start_page <= book.last_page && c.end_page >= book.last_page && (!best || c.level >= best.level) ? c : best), null)
    : null
  return (
    <div className="flex gap-8 max-sm:gap-5" data-guide="reading-now">
      <button
        onClick={() => openBook(book.id)}
        className="relative w-36 shrink-0 self-start transition hover:-translate-y-0.5 max-sm:w-24"
        aria-label={`Open ${book.title}`}
      >
        <span className="relative block overflow-hidden rounded-[3px] shadow-[0_1px_2px_rgb(0_0_0/0.2),0_8px_24px_-6px_rgb(0_0_0/0.3)] ring-1 ring-black/10">
          <Cover book={book} className="aspect-[3/4] w-full" />
          <span className="absolute inset-y-0 left-0 w-2 bg-gradient-to-r from-black/25 to-transparent" />
        </span>
      </button>
      <div className="flex min-w-0 flex-1 flex-col pt-1">
        <div className="eyebrow flex min-w-0 items-baseline gap-1.5">
          {started ? 'Continue reading' : 'Start reading'}
          {folder && (
            <>
              <span aria-hidden>·</span>
              <button onClick={() => openFolder(folder.id)} className="min-w-0 truncate text-accent not-italic hover:underline">
                {folder.name}
              </button>
            </>
          )}
        </div>
        <h1 className="mt-1.5 line-clamp-2 font-serif text-[2.6rem] leading-[1.05] tracking-tight [overflow-wrap:anywhere] max-sm:text-[1.8rem]" title={book.title}>
          {book.title}
        </h1>
        {chapter && (
          <p className="mt-1.5 truncate font-serif text-lg text-ink/75 italic" title={chapter.title}>
            {chapter.title}
          </p>
        )}
        <div className="mt-3 text-sm text-muted">
          {[lengthLabel(book), p && p.pages_read > 0 ? `${p.percent}% read` : ''].filter(Boolean).join(' · ')}
          {!!p?.notes && (
            <>
              {' · '}
              <NotesButton bookId={book.id} count={p.notes} className={NOTES_LINK} guide="book-notes" />
            </>
          )}
          {[p && p.minutes > 0 ? `${formatMinutes(p.minutes)} so far` : '', p?.quiz_average != null ? `quiz average ${p.quiz_average}%` : '']
            .filter(Boolean)
            .map((s) => ` · ${s}`)
            .join('')}
        </div>
        {started && (
          <div className="mt-4 h-0.5 max-w-md overflow-hidden rounded-full bg-line">
            <div className="h-full bg-accent transition-[width]" style={{ width: `${pct}%` }} />
          </div>
        )}
        <div className="mt-6 flex flex-wrap gap-2">
          <button className="btn-primary" onClick={() => openBook(book.id)}>
            {started ? `Continue on ${isSlides(book.original_name) ? 'slide' : 'page'} ${book.last_page}` : 'Open the book'}
          </button>
          {p && p.due > 0 && (
            <button className="btn" onClick={() => openStudy({ kind: 'book', id: book.id })}>
              Review {plural(p.due, 'card')}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function Welcome({ uploading, onPick }: { uploading: boolean; onPick: () => void }) {
  return (
    <div className="mx-auto max-w-3xl pt-6">
      <h1 className="font-serif text-[2.6rem] leading-tight tracking-tight">Your library</h1>
      <button
        onClick={onPick}
        disabled={uploading}
        data-guide="add-book"
        className="mt-8 flex w-full flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-ink/15 px-6 py-16 transition hover:border-accent hover:bg-surface"
      >
        {uploading ? <Loader2 className="animate-spin text-accent" size={28} /> : <FileUp className="text-accent" size={28} />}
        <span className="text-base font-medium">{uploading ? 'Adding…' : 'Drop PDFs or slides here, or click to choose'}</span>
      </button>
    </div>
  )
}
