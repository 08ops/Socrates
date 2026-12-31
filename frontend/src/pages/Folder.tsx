import { ArrowUpRight, Folder as FolderIcon, Library as LibraryIcon, ListOrdered, Loader2, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AddTile, BookCard } from '../components/BookCard'
import { AddBooksDialog, FolderNameDialog } from '../components/FolderDialogs'
import { AskRow, LibraryResults, SearchBox } from '../components/LibrarySearch'
import Menu, { MenuItem, MenuSep } from '../components/Menu'
import NotesBrowser from '../components/NotesBrowser'
import ReadingOrderList from '../components/ReadingOrderList'
import { GroupTiles, ReadingChart } from '../components/ProgressDashboard'
import { InHeader, SectionHead } from '../components/Section'
import { useToast } from '../components/Toast'
import { DropOverlay } from '../components/Upload'
import { api, type Book, type Folder, type NoteSummary, type Progress, type ReadingOrder } from '../lib/api'
import { formatMinutes, plural, useBookUpload, useLibrarySearch, useMoveBook } from '../lib/library'
import { reading, type FolderView } from '../lib/readingPrefs'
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
  const [order, setOrder] = useState<ReadingOrder | null>(null)
  const [arranging, setArranging] = useState(false)
  const [view, setView] = useState<FolderView>(reading.folderView)
  const tried = useRef<string | null>(null) // what was last arranged automatically, so a failure isn't retried on every load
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
    api
      .readingOrder(folderId)
      .then(setOrder)
      .catch(() => setOrder(null))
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

  const arrange = useCallback(async () => {
    setArranging(true)
    try {
      setOrder(await api.arrangeFolder(folderId))
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      setArranging(false)
    }
  }, [folderId, toast])

  // Books put in since the last arranging (or never arranged): arrange them, unless the student set the order.
  useEffect(() => {
    if (!order?.stale || order.manual || arranging) return
    const key = JSON.stringify([order.order, order.new])
    if (tried.current === key) return
    tried.current = key
    arrange()
  }, [order, arranging, arrange])

  const moveInOrder = async (ids: number[]) => {
    setOrder((o) => (o ? { ...o, order: ids } : o))
    try {
      setOrder(await api.setReadingOrder(folderId, ids))
    } catch (e) {
      toast((e as Error).message, 'error')
    }
  }

  const showView = (v: FolderView) => {
    setView(v)
    reading.setFolderView(v)
  }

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
        <InHeader>
          <SearchBox value={q} onChange={setQ} busy={search.busy} placeholder="Search this folder" className="w-72 max-w-full" />
        </InHeader>

        <div className="flex flex-wrap items-end gap-x-8 gap-y-5">
          <div className="min-w-0 flex-1">
            <button onClick={openLibrary} className="eyebrow hover:text-ink">
              Library ›
            </button>
            <h1 className="mt-1 font-serif text-[2.6rem] leading-[1.05] tracking-tight break-words">{folder.name}</h1>
            <p className="mt-2 text-sm text-muted">
              {summary}
              {latest && (
                <>
                  {' · last opened '}
                  <button className="font-serif text-[0.95rem] text-ink italic hover:underline" onClick={() => openBook(latest.id)}>
                    {latest.title}
                  </button>
                  {latest.last_page > 1 && `, page ${latest.last_page}`}
                </>
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {latest && (
              <button className="btn-primary" onClick={() => openBook(latest.id)} title={`Continue “${latest.title}”`}>
                Continue reading
              </button>
            )}
            <button className="btn" onClick={() => openStudy({ kind: 'folder', id: folder.id })}>
              Study
            </button>
            <button className="btn" onClick={() => setAdding(true)}>
              Add books
            </button>
            <button className="btn" onClick={upload.pick} disabled={upload.uploading}>
              {upload.uploading ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />} Add PDFs or slides
            </button>
            <button className="btn-icon" onClick={(e) => setMenu(e.currentTarget)} aria-label="Folder options" aria-haspopup="menu" title="Rename or delete">
              <MoreHorizontal size={17} />
            </button>
          </div>
        </div>

        <div className="mt-8">
          <GroupTiles totals={folder} />
        </div>

        <div className="mt-12 flex items-center gap-7 border-b border-line text-sm">
          <TabButton active={tab === 'books' && !q.trim()} onClick={() => showTab('books')} label="Books" count={folder.books} />
          <TabButton active={tab === 'notes' && !q.trim()} onClick={() => showTab('notes')} label="Notes" count={notes.length} />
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
              <div className="flex h-[72vh] min-h-[28rem] overflow-hidden rounded-lg border border-line bg-surface">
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
              {books.length > 1 && (
                <div className="mb-6 flex flex-wrap items-center gap-2">
                  <button className={`chip ${view === 'order' ? 'active' : ''}`} onClick={() => showView('order')}>
                    Reading order
                  </button>
                  <button className={`chip ${view === 'recent' ? 'active' : ''}`} onClick={() => showView('recent')}>
                    Recently opened
                  </button>
                  {view === 'order' && (
                    <span className="ml-auto flex items-center gap-2 text-sm text-muted">
                      {arranging ? (
                        <>
                          <Loader2 size={15} className="animate-spin" /> Arranging…
                        </>
                      ) : (
                        <button className="btn" onClick={arrange} title={order?.provider ? `Arranged by ${order.provider}` : undefined}>
                          <ListOrdered size={15} /> {order?.order ? 'Arrange again' : 'Arrange'}
                        </button>
                      )}
                    </span>
                  )}
                </div>
              )}
              {books.length > 1 && view === 'order' ? (
                <ReadingOrderList
                  books={books}
                  order={order}
                  current={latest && latest.last_page > 1 ? latest.id : null}
                  busy={arranging}
                  onMove={moveInOrder}
                  notes={new Map([...bookProgress].map(([id, b]) => [id, b.notes]))}
                />
              ) : (
                <div className="grid grid-cols-2 gap-x-8 gap-y-10 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                  {books.map((b) => (
                    <BookCard key={b.id} book={b} p={bookProgress.get(b.id)} folders={folders} onMove={move} onRemove={remove} />
                  ))}
                  <AddTile uploading={upload.uploading} onPick={upload.pick} />
                </div>
              )}
              {progress && (
                <section className="mt-16">
                  <SectionHead title="Reading activity" />
                  <ReadingChart days={progress.days} year={progress.year} />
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

function TabButton({ active, onClick, label, count }: { active: boolean; onClick: () => void; label: string; count?: number }) {
  return (
    <button onClick={onClick} className={`tab pb-2.5 ${active ? 'active' : ''}`}>
      {label}
      {count !== undefined && <span className="text-xs font-normal text-muted tabular-nums">{count}</span>}
    </button>
  )
}

function EmptyFolder({ uploading, canAdd, onAdd, onUpload }: { uploading: boolean; canAdd: boolean; onAdd: () => void; onUpload: () => void }) {
  return (
    <div className="rounded-lg border border-dashed border-ink/20 px-6 py-14 text-center">
      <h2 className="font-serif text-2xl">This folder is empty</h2>
      <div className="mt-6 flex flex-wrap justify-center gap-2">
        {canAdd && (
          <button className="btn-primary" onClick={onAdd}>
            Add books from your library
          </button>
        )}
        <button className={canAdd ? 'btn' : 'btn-primary'} onClick={onUpload} disabled={uploading}>
          {uploading ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />} Add PDFs or slides
        </button>
      </div>
    </div>
  )
}
