import { ArrowLeft, ArrowUpRight, BookOpen, Folder as FolderIcon, GraduationCap, FolderInput, Library as LibraryIcon, Loader2, MoreHorizontal, NotebookPen, Pencil, Plus, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { AddTile, BookCard } from '../components/BookCard'
import { AddBooksDialog, FolderNameDialog } from '../components/FolderDialogs'
import { AskRow, LibraryResults, SearchBox } from '../components/LibrarySearch'
import Menu, { MenuItem, MenuSep } from '../components/Menu'
import NotesBrowser from '../components/NotesBrowser'
import { GroupTiles, ReadingChart } from '../components/ProgressDashboard'
import { useToast } from '../components/Toast'
import { DropOverlay } from '../components/Upload'
import { api, type Book, type Folder, type NoteSummary, type Progress } from '../lib/api'
import { formatMinutes, plural, useBookUpload, useLibrarySearch, useMoveBook } from '../lib/library'
import { openBook, openLibrary, openNotes, openStudy } from '../lib/route'

type Tab = 'books' | 'notes'

/** A folder: its books, their combined progress, its notes (the folder's own and its books'), and search across them. */
export default function FolderPage({ folderId }: { folderId: number }) {
  const toast = useToast()
  const [folder, setFolder] = useState<Folder | null>(null)
  const [missing, setMissing] = useState(false)
  const [allBooks, setAllBooks] = useState<Book[]>([])
  const [folders, setFolders] = useState<Folder[]>([])
  const [progress, setProgress] = useState<Progress | null>(null)
  const [tab, setTab] = useState<Tab>('books')
  const [q, setQ] = useState('')
  const [menu, setMenu] = useState<HTMLElement | null>(null)
  const [renaming, setRenaming] = useState(false)
  const [adding, setAdding] = useState(false)
  const [notes, setNotes] = useState<NoteSummary[]>([])
  const [noteId, setNoteId] = useState<number | null>(null)
  const search = useLibrarySearch(q, folderId)

  const load = useCallback(() => {
    api
      .folder(folderId)
      .then(setFolder)
      .catch(() => setMissing(true))
    api.books().then(setAllBooks).catch((e: Error) => toast(e.message, 'error'))
    api.folders().then(setFolders).catch(() => setFolders([]))
    api.progress(folderId).then(setProgress).catch(() => setProgress(null))
    api
      .notes({ folder_id: folderId })
      .then(setNotes)
      .catch(() => setNotes([]))
  }, [folderId, toast])
  const countNotes = useCallback(() => {
    api
      .notes({ folder_id: folderId })
      .then(setNotes)
      .catch(() => undefined)
  }, [folderId])
  useEffect(load, [load])

  useEffect(() => {
    if (folder) document.title = `${folder.name} · Socrates`
    return () => {
      document.title = 'Socrates'
    }
  }, [folder])

  const showTab = (t: Tab) => {
    setTab(t)
    setQ('')
  }

  const upload = useBookUpload(folderId, load)
  const { move, dialog: moveDialog } = useMoveBook(folders, load)
  const books = useMemo(() => allBooks.filter((b) => b.folder_id === folderId), [allBooks, folderId]) // most recently opened first
  const bookProgress = useMemo(() => new Map((progress?.books ?? []).map((b) => [b.id, b])), [progress])

  const remove = async (book: Book) => {
    if (!confirm(`Remove "${book.title}" from your library? Its highlights, chat, summaries and flashcards will be deleted too. Its notes stay in Notes.`)) return
    await api.deleteBook(book.id)
    load()
  }

  const deleteFolder = async () => {
    if (!folder) return
    const books = folder.books ? ` Its ${plural(folder.books, 'book')} will stay in your library.` : ''
    if (!confirm(`Delete the folder "${folder.name}"?${books} Its notes stay in Notes.`)) return
    try {
      await api.deleteFolder(folder.id)
      toast(`Deleted “${folder.name}”`)
      openLibrary()
    } catch (e) {
      toast((e as Error).message, 'error')
    }
  }

  if (missing)
    return (
      <div className="mx-auto max-w-md px-6 py-24 text-center">
        <FolderIcon size={32} className="mx-auto text-muted" />
        <h1 className="mt-3 font-serif text-2xl">This folder isn’t here any more</h1>
        <button className="btn-primary mt-6" onClick={openLibrary}>
          <LibraryIcon size={15} /> Back to your library
        </button>
      </div>
    )
  if (!folder)
    return (
      <div className="flex justify-center py-24 text-muted">
        <Loader2 className="animate-spin" />
      </div>
    )

  const latest = books[0]
  const summary = [plural(folder.books, 'book'), folder.books ? `${folder.percent}% read` : '', folder.minutes ? `${formatMinutes(folder.minutes)} spent` : '']
    .filter(Boolean)
    .join(' · ')

  return (
    <div className="min-h-full" {...upload.dropProps}>
      {upload.fileInput}
      {upload.dragging && <DropOverlay where={`“${folder.name}”`} />}

      <div className="mx-auto max-w-6xl px-6 pt-6 pb-20">
        <button onClick={openLibrary} className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
          <ArrowLeft size={15} /> Library
        </button>

        <div className="mt-3 flex flex-wrap items-start gap-x-6 gap-y-4">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <span className="mt-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
              <FolderIcon size={22} />
            </span>
            <div className="min-w-0">
              <h1 className="font-serif text-3xl leading-tight tracking-tight break-words">{folder.name}</h1>
              <p className="mt-0.5 text-sm text-muted">{summary}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {latest && (
              <button className="btn-primary" onClick={() => openBook(latest.id)} title={`Continue “${latest.title}”`}>
                <BookOpen size={15} /> Continue reading
              </button>
            )}
            <button className="btn" onClick={() => openStudy({ kind: 'folder', id: folder.id })}>
              <GraduationCap size={15} /> Study
            </button>
            <button className="btn" onClick={() => setAdding(true)}>
              <FolderInput size={15} /> Add books
            </button>
            <button className="btn" onClick={upload.pick} disabled={upload.uploading}>
              {upload.uploading ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />} Upload PDFs
            </button>
            <button className="btn-icon" onClick={(e) => setMenu(e.currentTarget)} aria-label="Folder options" aria-haspopup="menu" title="Rename or delete">
              <MoreHorizontal size={17} />
            </button>
          </div>
        </div>

        {latest && (
          <p className="mt-4 text-sm text-muted">
            Last opened: <button className="font-serif text-ink hover:underline" onClick={() => openBook(latest.id)}>{latest.title}</button>
            {latest.last_page > 1 && `, page ${latest.last_page} of ${latest.page_count}`}
          </p>
        )}

        <div className="mt-6">
          <GroupTiles totals={folder} />
        </div>

        <div className="mt-10 flex flex-wrap items-center gap-3 border-b border-line">
          <TabButton active={tab === 'books' && !q.trim()} onClick={() => showTab('books')} icon={<BookOpen size={15} />} label="Books" count={folder.books} />
          <TabButton active={tab === 'notes' && !q.trim()} onClick={() => showTab('notes')} icon={<NotebookPen size={15} />} label="Notes" count={notes.length} />
          <SearchBox
            value={q}
            onChange={setQ}
            busy={search.busy}
            placeholder="Search this folder"
            className="mb-2 ml-auto w-full sm:w-80"
          />
        </div>

        <div className="pt-6">
          {q.trim() ? (
            <section aria-label="Search results" className="max-w-3xl">
              {search.result?.best && (
                <div className="mb-5">
                  <AskRow
                    q={q.trim()}
                    onAsk={() => openBook(search.result!.best!.book_id, { page: search.result!.best!.page, ask: q.trim(), scope: 'folder' })}
                  />
                </div>
              )}
              <LibraryResults
                result={search.result}
                where="this folder"
                onOpen={(id, page) => openBook(id, { page, q: q.trim() })}
                onMore={(id) => openBook(id, { q: q.trim() })}
              />
            </section>
          ) : tab === 'notes' ? (
            <section aria-label="Notes">
              <div className="flex h-[72vh] min-h-[28rem] overflow-hidden rounded-xl border border-line bg-surface">
                <NotesBrowser
                  place={{ kind: 'folder', id: folder.id }}
                  noteId={noteId}
                  onOpen={setNoteId}
                  books={allBooks}
                  folders={folders}
                  onChanged={countNotes}
                  className="flex-1"
                  picker={
                    <button className="flex items-center gap-1 px-1 text-xs text-muted hover:text-ink" onClick={() => openNotes({ kind: 'folder', id: folder.id }, noteId)}>
                      Open in Notes <ArrowUpRight size={12} />
                    </button>
                  }
                />
              </div>
            </section>
          ) : books.length === 0 ? (
            <EmptyFolder uploading={upload.uploading} canAdd={allBooks.length > 0} onAdd={() => setAdding(true)} onUpload={upload.pick} />
          ) : (
            <>
              <div className="grid grid-cols-2 gap-x-6 gap-y-8 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                {books.map((b) => (
                  <BookCard key={b.id} book={b} p={bookProgress.get(b.id)} folders={folders} onMove={move} onRemove={remove} />
                ))}
                <AddTile uploading={upload.uploading} onPick={upload.pick} />
              </div>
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

      {menu && (
        <Menu anchor={menu} onClose={() => setMenu(null)} width={200}>
          <MenuItem
            icon={<Pencil size={14} />}
            onClick={() => {
              setMenu(null)
              setRenaming(true)
            }}
          >
            Rename
          </MenuItem>
          <MenuSep />
          <MenuItem
            icon={<Trash2 size={14} />}
            danger
            onClick={() => {
              setMenu(null)
              deleteFolder()
            }}
          >
            Delete folder
          </MenuItem>
        </Menu>
      )}
      {renaming && (
        <FolderNameDialog
          folder={folder}
          onClose={() => setRenaming(false)}
          onSaved={(f) => {
            setRenaming(false)
            setFolder(f)
            load()
            toast('Folder renamed')
          }}
        />
      )}
      {adding && (
        <AddBooksDialog
          folder={folder}
          books={allBooks}
          folders={folders}
          onClose={() => setAdding(false)}
          onAdded={() => {
            setAdding(false)
            setTab('books')
            load()
          }}
        />
      )}
      {moveDialog}
    </div>
  )
}

function TabButton({ active, onClick, icon, label, count }: { active: boolean; onClick: () => void; icon: ReactNode; label: string; count?: number }) {
  return (
    <button
      onClick={onClick}
      className={`-mb-px flex items-center gap-1.5 border-b-2 px-1 pt-1 pb-2.5 text-sm font-medium transition ${
        active ? 'border-accent text-ink' : 'border-transparent text-muted hover:text-ink'
      }`}
    >
      {icon} {label}
      {count !== undefined && (
        <span className={`rounded-full px-1.5 text-[0.6875rem] leading-4 font-semibold tabular-nums ${active ? 'bg-accent text-accent-ink' : 'bg-sunken text-muted'}`}>{count}</span>
      )}
    </button>
  )
}

function EmptyFolder({ uploading, canAdd, onAdd, onUpload }: { uploading: boolean; canAdd: boolean; onAdd: () => void; onUpload: () => void }) {
  return (
    <div className="rounded-2xl border-2 border-dashed border-line bg-surface/60 px-6 py-14 text-center">
      <FolderIcon size={30} className="mx-auto text-accent" strokeWidth={1.5} />
      <h2 className="mt-3 font-serif text-2xl">This folder is empty</h2>
      <div className="mt-6 flex flex-wrap justify-center gap-2">
        {canAdd && (
          <button className="btn-primary" onClick={onAdd}>
            <FolderInput size={15} /> Add books from your library
          </button>
        )}
        <button className={canAdd ? 'btn' : 'btn-primary'} onClick={onUpload} disabled={uploading}>
          {uploading ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />} Upload PDFs
        </button>
      </div>
    </div>
  )
}
