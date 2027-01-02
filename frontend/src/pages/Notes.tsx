import { BookOpen, ChevronDown, Folder as FolderIcon, Inbox, NotebookPen } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState, type DragEvent, type ReactNode } from 'react'
import Menu, { MenuItem, MenuLabel, MenuSep } from '../components/Menu'
import NotesBrowser from '../components/NotesBrowser'
import { NOTES_GUIDE } from '../components/guides'
import { useToast } from '../components/Toast'
import { api, type Book, type Folder, type NotePlace, type NoteSummary } from '../lib/api'
import { useGuide } from '../lib/guide'
import { useNarrow } from '../lib/narrow'
import { NOTE_ITEM_DRAG } from '../lib/notes'
import { openNotes, showNote, type NotesPlace } from '../lib/route'

const same = (a: NotesPlace, b: NotesPlace) => a.kind === b.kind && ('id' in a ? a.id : 0) === ('id' in b ? b.id : 0)

/** #/notes: every note, by folder and book. Notes can be dragged onto a folder or book to file them there. */
export default function NotesPage({ place, note }: { place: NotesPlace; note: number | null }) {
  const toast = useToast()
  const [books, setBooks] = useState<Book[]>([])
  const [folders, setFolders] = useState<Folder[]>([])
  const [all, setAll] = useState<NoteSummary[]>([]) // for the counts
  const [refresh, setRefresh] = useState(0)
  const narrow = useNarrow() // a phone: the places are in a menu on the title
  const [placeMenu, setPlaceMenu] = useState<HTMLElement | null>(null)
  useGuide('notes', NOTES_GUIDE)
  const go = (p: NotesPlace) => {
    setPlaceMenu(null)
    openNotes(p)
  }
  const placeKey = JSON.stringify(place)
  // placeKey stands for place
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const onOpen = useCallback((id: number | null) => showNote(place, id), [placeKey])

  const loadCounts = useCallback(() => {
    api
      .notes()
      .then(setAll)
      .catch(() => setAll([]))
  }, [])
  useEffect(() => {
    api.books().then(setBooks).catch((e: Error) => toast(e.message, 'error'))
    api.folders().then(setFolders).catch(() => setFolders([]))
    loadCounts()
  }, [loadCounts, toast])

  useEffect(() => {
    document.title = 'Notes · Socrates'
    return () => {
      document.title = 'Socrates'
    }
  }, [])

  const counts = useMemo(() => {
    const c = { all: all.length, unfiled: 0, folder: new Map<number, number>(), book: new Map<number, number>() }
    for (const n of all) {
      if (n.book_id === null && n.folder_id === null) c.unfiled++
      if (n.in_folder_id !== null) c.folder.set(n.in_folder_id, (c.folder.get(n.in_folder_id) ?? 0) + 1)
      if (n.book_id !== null) c.book.set(n.book_id, (c.book.get(n.book_id) ?? 0) + 1)
    }
    return c
  }, [all])

  const fileNote = async (id: number, to: NotePlace, name: string) => {
    try {
      await api.moveNote(id, to)
      toast(`Moved to ${name}`)
      setRefresh((r) => r + 1)
      loadCounts()
    } catch (e) {
      toast((e as Error).message, 'error')
    }
  }

  const loose = books.filter((b) => !b.folder_id && counts.book.get(b.id))
  const title =
    place.kind === 'all'
      ? 'All notes'
      : place.kind === 'unfiled'
        ? 'No folder'
        : place.kind === 'folder'
          ? (folders.find((f) => f.id === place.id)?.name ?? 'Folder')
          : (books.find((b) => b.id === place.id)?.title ?? 'Book')

  const item = (p: NotesPlace, icon: ReactNode, label: string, count: number, drop?: NotePlace, indent = false) => (
    <PlaceItem
      key={JSON.stringify(p)}
      active={same(p, place)}
      icon={icon}
      label={label}
      count={count}
      indent={indent}
      onClick={() => openNotes(p)}
      onDropNote={drop ? (id) => fileNote(id, drop, p.kind === 'unfiled' ? 'no folder' : `“${label}”`) : undefined}
    />
  )

  return (
    <div className="mx-auto flex h-[calc(100vh-3.5rem-1px)] max-w-7xl gap-6 px-6 pt-6 pb-6 max-sm:h-[calc(100dvh-7.5rem-1px)] max-sm:p-2">
      <nav className="flex w-60 shrink-0 flex-col overflow-y-auto max-md:hidden" aria-label="Notes by place" data-guide="notes-places">
        <h1 className="mb-5 px-2 font-serif text-[2.2rem] leading-tight tracking-tight">Notes</h1>
        <div className="space-y-0.5">
          {item({ kind: 'all' }, <NotebookPen size={15} />, 'All notes', counts.all)}
          {item({ kind: 'unfiled' }, <Inbox size={15} />, 'No folder', counts.unfiled, { book_id: null, folder_id: null })}
        </div>
        {folders.length > 0 && (
          <>
            <h2 className="mt-5 mb-1 px-2 font-serif text-[0.9rem] italic text-muted">Folders</h2>
            <div className="space-y-0.5">
              {folders.map((f) => (
                <div key={f.id}>
                  {item({ kind: 'folder', id: f.id }, <FolderIcon size={15} />, f.name, counts.folder.get(f.id) ?? 0, { book_id: null, folder_id: f.id })}
                  {books
                    .filter((b) => b.folder_id === f.id && counts.book.get(b.id))
                    .map((b) => item({ kind: 'book', id: b.id }, <BookOpen size={14} />, b.title, counts.book.get(b.id) ?? 0, { book_id: b.id, folder_id: null }, true))}
                </div>
              ))}
            </div>
          </>
        )}
        {loose.length > 0 && (
          <>
            <h2 className="mt-5 mb-1 px-2 font-serif text-[0.9rem] italic text-muted">Books</h2>
            <div className="space-y-0.5">
              {loose.map((b) => item({ kind: 'book', id: b.id }, <BookOpen size={14} />, b.title, counts.book.get(b.id) ?? 0, { book_id: b.id, folder_id: null }))}
            </div>
          </>
        )}
      </nav>

      <section aria-label={title} className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-line bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.04)]">
        <NotesBrowser
          place={place}
          noteId={note}
          onOpen={onOpen}
          books={books}
          folders={folders}
          onChanged={loadCounts}
          refresh={refresh}
          className="flex-1"
          picker={
            narrow ? (
              <button className="flex max-w-full min-w-0 items-center gap-1 px-1 font-serif text-lg leading-tight" onClick={(e) => setPlaceMenu(e.currentTarget)} aria-haspopup="menu">
                <span className="truncate">{title}</span>
                <ChevronDown size={16} className="shrink-0 text-muted" />
              </button>
            ) : (
              <h2 className="truncate px-1 font-serif text-lg leading-tight">{title}</h2>
            )
          }
        />
      </section>

      {placeMenu && (
        <Menu anchor={placeMenu} onClose={() => setPlaceMenu(null)} width={260}>
          {(
            [
              [{ kind: 'all' }, <NotebookPen key="a" size={14} />, 'All notes', counts.all],
              [{ kind: 'unfiled' }, <Inbox key="u" size={14} />, 'No folder', counts.unfiled],
            ] as const
          ).map(([p, icon, label, count]) => (
            <MenuItem key={label} icon={icon} checked={same(p, place)} onClick={() => go(p)}>
              {label} <span className="text-xs text-muted tabular-nums">{count}</span>
            </MenuItem>
          ))}
          {folders.map((f) => (
            <div key={f.id}>
              <MenuSep />
              <MenuItem icon={<FolderIcon size={14} />} checked={same({ kind: 'folder', id: f.id }, place)} onClick={() => go({ kind: 'folder', id: f.id })}>
                {f.name} <span className="text-xs text-muted tabular-nums">{counts.folder.get(f.id) ?? 0}</span>
              </MenuItem>
              {books
                .filter((b) => b.folder_id === f.id && counts.book.get(b.id))
                .map((b) => (
                  <MenuItem key={b.id} icon={<BookOpen size={13} />} checked={same({ kind: 'book', id: b.id }, place)} onClick={() => go({ kind: 'book', id: b.id })}>
                    <span className="pl-3">{b.title}</span> <span className="text-xs text-muted tabular-nums">{counts.book.get(b.id)}</span>
                  </MenuItem>
                ))}
            </div>
          ))}
          {loose.length > 0 && (
            <>
              <MenuSep />
              <MenuLabel>Books</MenuLabel>
              {loose.map((b) => (
                <MenuItem key={b.id} icon={<BookOpen size={13} />} checked={same({ kind: 'book', id: b.id }, place)} onClick={() => go({ kind: 'book', id: b.id })}>
                  {b.title} <span className="text-xs text-muted tabular-nums">{counts.book.get(b.id)}</span>
                </MenuItem>
              ))}
            </>
          )}
        </Menu>
      )}
    </div>
  )
}

function PlaceItem({
  active,
  icon,
  label,
  count,
  indent,
  onClick,
  onDropNote,
}: {
  active: boolean
  icon: ReactNode
  label: string
  count: number
  indent?: boolean
  onClick: () => void
  onDropNote?: (noteId: number) => void
}) {
  const [over, setOver] = useState(false)
  const isNote = (e: DragEvent) => !!onDropNote && e.dataTransfer.types.includes(NOTE_ITEM_DRAG)
  return (
    <button
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      onDragOver={(e) => {
        if (!isNote(e)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        if (!isNote(e)) return
        e.preventDefault()
        setOver(false)
        onDropNote?.(Number(e.dataTransfer.getData(NOTE_ITEM_DRAG)))
      }}
      className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition ${indent ? 'pl-7' : ''} ${
        over ? 'bg-accent-soft ring-2 ring-accent/40' : active ? 'bg-sunken font-medium text-ink' : 'text-muted hover:bg-sunken/70 hover:text-ink'
      }`}
    >
      <span className={`shrink-0 ${active || over ? 'text-accent' : ''}`}>{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count > 0 && <span className="shrink-0 text-xs text-muted tabular-nums">{count}</span>}
    </button>
  )
}
