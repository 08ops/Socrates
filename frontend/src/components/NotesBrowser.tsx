import { ArrowLeft, BookOpen, ChevronDown, Folder as FolderIcon, Inbox, Loader2, NotebookPen, Plus, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { api, type Book, type Folder, type Note, type NotePlace, type NoteQuery, type NoteSummary } from '../lib/api'
import { useNarrow } from '../lib/narrow'
import { editedWhen, noteLabel, upsert } from '../lib/notes'
import { openBook, type NotesPlace } from '../lib/route'
import { SearchBox } from './LibrarySearch'
import Menu, { MenuItem, MenuLabel, MenuSep } from './Menu'
import NoteEditor, { type NoteEditorHandle } from './NoteEditor'
import NoteList, { type ChipMode } from './NoteList'
import { useToast } from './Toast'

const queryFor = (place: NotesPlace): NoteQuery =>
  place.kind === 'book' ? { book_id: place.id } : place.kind === 'folder' ? { folder_id: place.id } : place.kind === 'unfiled' ? { unfiled: true } : {}

/** Where a new note made here goes. */
const newNotePlace = (place: NotesPlace): NotePlace => ({
  book_id: place.kind === 'book' ? place.id : null,
  folder_id: place.kind === 'folder' ? place.id : null,
})

/** Whether a note still belongs in a list of `place` (after it was moved). */
function belongs(n: NoteSummary, place: NotesPlace) {
  if (place.kind === 'book') return n.book_id === place.id
  if (place.kind === 'folder') return n.in_folder_id === place.id
  if (place.kind === 'unfiled') return n.book_id === null && n.folder_id === null
  return true
}

interface Open {
  key: string // a new key remounts the editor
  note: Note | null // null: a new note, not stored until written in
  place: NotePlace // where it is (or will be) filed
}

/**
 * A list of notes beside the open one: the Notes page and a folder's Notes tab. The owner keeps which note is
 * open (`noteId`, e.g. in the address); `refresh` changes when notes were moved from outside (a drop on the sidebar).
 */
export default function NotesBrowser({
  place,
  noteId,
  onOpen,
  books,
  folders,
  onChanged,
  refresh = 0,
  picker,
  className = '',
}: {
  place: NotesPlace
  noteId: number | null
  onOpen: (id: number | null) => void
  books: Book[]
  folders: Folder[]
  onChanged?: () => void
  refresh?: number
  picker?: ReactNode
  className?: string
}) {
  const toast = useToast()
  const [list, setList] = useState<NoteSummary[] | null>(null)
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState<Open | null>(null)
  const [moveMenu, setMoveMenu] = useState<HTMLElement | null>(null)
  const editor = useRef<NoteEditorHandle>(null)
  const openId = useRef<number | null>(null) // the note in the editor, including a new one once it is stored
  const placeKey = JSON.stringify(place)
  const narrow = useNarrow() // a phone: the list or a note, one at a time

  // The list for this place (and search). After notes were moved from outside (`refresh`), a note that has left
  // this place is closed.
  const seenRefresh = useRef(refresh)
  const onOpenNow = useRef(onOpen)
  useEffect(() => {
    onOpenNow.current = onOpen
  })
  useEffect(() => {
    const ctrl = new AbortController()
    const moved = seenRefresh.current !== refresh
    seenRefresh.current = refresh
    const t = window.setTimeout(
      () => {
        setBusy(true)
        api
          .notes({ ...queryFor(place), q: q.trim() }, ctrl.signal)
          .then((l) => {
            setList(l)
            if (moved && openId.current !== null && !l.some((n) => n.id === openId.current)) {
              openId.current = null
              setOpen(null)
              onOpenNow.current(l[0]?.id ?? null)
            }
          })
          .catch((e: Error) => e.name !== 'AbortError' && toast(e.message, 'error'))
          .finally(() => setBusy(false))
      },
      q ? 200 : 0,
    )
    return () => {
      window.clearTimeout(t)
      ctrl.abort()
    }
    // placeKey stands for place
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placeKey, q, refresh, toast])

  // A different place starts with nothing open.
  const [shownPlace, setShownPlace] = useState(placeKey)
  if (shownPlace !== placeKey) {
    setShownPlace(placeKey)
    setOpen(null)
    setList(null)
    setQ('')
  }
  useEffect(() => {
    openId.current = null
  }, [placeKey])

  const show = useCallback(
    async (id: number) => {
      openId.current = id // first, so a new note stored by the flush below doesn't take over
      await editor.current?.flush()
      try {
        const note = await api.note(id)
        if (openId.current !== id) return // another note was picked meanwhile
        setOpen({ key: `n${id}`, note, place: { book_id: note.book_id, folder_id: note.folder_id } })
      } catch (e) {
        toast((e as Error).message, 'error')
        openId.current = null
        onOpen(null)
      }
    },
    [onOpen, toast],
  )

  // Follow the owner's choice; with nothing chosen, open the newest note (on a phone, show the list).
  useEffect(() => {
    if (noteId !== null && noteId !== openId.current) show(noteId)
    else if (noteId === null && !open && list?.length && !q && !narrow) onOpen(list[0].id)
  }, [noteId, list, open, q, show, onOpen, narrow])

  const back = async () => {
    await editor.current?.flush()
    openId.current = null
    setOpen(null)
    onOpen(null)
  }

  const newNote = async () => {
    await editor.current?.flush()
    openId.current = null
    setOpen({ key: `new${Date.now()}`, note: null, place: newNotePlace(place) })
    onOpen(null)
  }

  const onSaved = useCallback(
    (n: NoteSummary, created: boolean) => {
      if (belongs(n, place)) setList((l) => (l ? upsert(l, n) : l))
      if (created) {
        if (openId.current === null) {
          // still the note on screen: it now has an id (the editor stays as it is)
          openId.current = n.id
          setOpen((o) => (o && o.note === null ? { ...o, note: { ...n, content: '' } } : o))
          onOpen(n.id)
        }
        onChanged?.()
      }
    },
    // placeKey stands for place
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [placeKey, onOpen, onChanged],
  )

  const current = open?.note ? (list?.find((n) => n.id === open.note!.id) ?? open.note) : null

  const move = async (to: NotePlace, name: string) => {
    setMoveMenu(null)
    if (!open) return
    if (!current) {
      setOpen({ ...open, place: to }) // a new note: it will be stored there
      return
    }
    try {
      await editor.current?.flush()
      const n = await api.moveNote(current.id, to)
      setOpen({ ...open, place: to, note: open.note && { ...open.note, ...n } })
      setList((l) => (l ? (belongs(n, place) ? l.map((x) => (x.id === n.id ? n : x)) : l.filter((x) => x.id !== n.id)) : l))
      toast(`Moved to ${name}`)
      onChanged?.()
    } catch (e) {
      toast((e as Error).message, 'error')
    }
  }

  const remove = async () => {
    if (!current) {
      setOpen(null)
      return
    }
    const label = noteLabel(current)
    if (!confirm(`Delete “${label}”? This can't be undone.`)) return
    try {
      await api.deleteNote(current.id)
      const rest = (list ?? []).filter((x) => x.id !== current.id)
      setList(rest)
      openId.current = null
      setOpen(null)
      onOpen(rest[0]?.id ?? null)
      toast(`Deleted “${label}”`)
      onChanged?.()
    } catch (e) {
      toast((e as Error).message, 'error')
    }
  }

  const book = open?.place.book_id != null ? books.find((b) => b.id === open.place.book_id) : undefined
  const folder = open?.place.folder_id != null ? folders.find((f) => f.id === open.place.folder_id) : undefined
  const chips: ChipMode = place.kind === 'book' ? 'none' : place.kind === 'folder' ? 'folder' : 'all'
  const sortedBooks = useMemo(() => [...books].sort((a, b) => a.title.localeCompare(b.title)), [books])
  const draft = open && open.note === null

  return (
    <div className={`flex min-h-0 ${className}`}>
      <div className={`flex shrink-0 flex-col border-line ${narrow ? (open ? 'hidden' : 'w-full') : 'w-80 border-r'}`}>
        <div className="space-y-2 border-b border-line p-3">
          {picker}
          <div className="flex gap-2">
            <SearchBox value={q} onChange={setQ} busy={busy && !!q} placeholder="Search notes" className="min-w-0 flex-1" guide="notes-search" />
            <button className="btn-primary shrink-0" onClick={newNote} title="New note" data-guide="notes-new">
              <Plus size={15} /> New
            </button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {list === null ? (
            <div className="flex justify-center py-10 text-muted">
              <Loader2 size={18} className="animate-spin" />
            </div>
          ) : list.length === 0 && !draft ? (
            <p className="px-3 py-8 text-center text-sm text-muted">{q.trim() ? `No notes match “${q.trim()}”` : 'No notes yet'}</p>
          ) : (
            <NoteList
              notes={list}
              active={draft ? null : (open?.note?.id ?? null)}
              onOpen={(n) => onOpen(n.id)}
              chips={chips}
              q={q}
              top={
                draft && (
                  <div className="rounded-lg bg-accent-soft px-3 py-2 text-sm font-semibold text-accent">
                    <NotebookPen size={13} className="mr-1.5 inline -translate-y-px" />
                    New note
                  </div>
                )
              }
            />
          )}
        </div>
      </div>

      <div className={`min-w-0 flex-1 flex-col ${narrow && !open ? 'hidden' : 'flex'}`}>
        {open ? (
          <>
            <div className="flex items-center gap-2 border-b border-line px-4 py-2 text-xs text-muted max-md:px-2">
              {narrow && (
                <button className="btn-icon h-7 w-7 shrink-0" onClick={back} title="Back">
                  <ArrowLeft size={15} />
                </button>
              )}
              <button
                className="inline-flex max-w-[60%] min-w-0 items-center gap-1.5 rounded-full border border-line px-2.5 py-1 font-medium text-ink transition hover:border-accent"
                onClick={(e) => setMoveMenu(e.currentTarget)}
                aria-haspopup="menu"
                title="Move to another folder or book"
              >
                {book ? <BookOpen size={12} className="shrink-0 text-accent" /> : folder ? <FolderIcon size={12} className="shrink-0 text-accent" /> : <Inbox size={12} className="shrink-0 text-muted" />}
                <span className="truncate">{book ? book.title : folder ? folder.name : 'No folder'}</span>
                <ChevronDown size={12} className="shrink-0 text-muted" />
              </button>
              <span className="truncate max-md:hidden">{current ? editedWhen(current.updated_at) : 'New note'}</span>
              <div className="ml-auto flex items-center gap-1">
                {book && (
                  <button className="btn py-1 text-xs" onClick={() => openBook(book.id)} title="Open book">
                    <BookOpen size={13} /> <span className="max-md:hidden">Open book</span>
                  </button>
                )}
                <button className="btn-icon h-7 w-7" onClick={remove} title={current ? 'Delete note' : 'Discard'}>
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
            <div className="min-h-0 flex-1">
              <NoteEditor
                key={open.key}
                ref={editor}
                note={open.note}
                place={open.place}
                bookTitle={book?.title ?? folder?.name ?? ''}
                onSaved={onSaved}
                autoFocus={draft ?? false}
              />
            </div>
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-muted">
            <NotebookPen size={30} strokeWidth={1.5} />
            <button className="btn-primary" onClick={newNote}>
              <Plus size={15} /> New note
            </button>
          </div>
        )}
      </div>

      {moveMenu && open && (
        <Menu anchor={moveMenu} onClose={() => setMoveMenu(null)} width={260}>
          <MenuItem icon={<Inbox size={14} />} checked={!book && !folder} onClick={() => move({ book_id: null, folder_id: null }, 'no folder')}>
            No folder
          </MenuItem>
          {folders.length > 0 && (
            <>
              <MenuSep />
              <MenuLabel>Folder</MenuLabel>
              {folders.map((f) => (
                <MenuItem key={f.id} icon={<FolderIcon size={14} />} checked={!book && folder?.id === f.id} onClick={() => move({ book_id: null, folder_id: f.id }, `“${f.name}”`)}>
                  {f.name}
                </MenuItem>
              ))}
            </>
          )}
          {sortedBooks.length > 0 && (
            <>
              <MenuSep />
              <MenuLabel>Book</MenuLabel>
              {sortedBooks.map((b) => (
                <MenuItem key={b.id} icon={<BookOpen size={14} />} checked={book?.id === b.id} onClick={() => move({ book_id: b.id, folder_id: null }, `“${b.title}”`)}>
                  {b.title}
                </MenuItem>
              ))}
            </>
          )}
        </Menu>
      )}
    </div>
  )
}
