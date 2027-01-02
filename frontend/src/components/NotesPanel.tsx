import { ArrowLeft, BookOpen, ExternalLink, Folder as FolderIcon, List, Loader2, Maximize2, Minimize2, NotebookPen, Plus } from 'lucide-react'
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { api, type Book, type Folder, type Note, type NotePlace, type NoteQuery, type NoteSummary } from '../lib/api'
import { upsert } from '../lib/notes'
import { openNotes } from '../lib/route'
import { SearchBox } from './LibrarySearch'
import NoteEditor, { type NoteEditorHandle } from './NoteEditor'
import NoteList from './NoteList'
import { useToast } from './Toast'

/** A note edited this recently is carried on when the book is opened again; otherwise a new note starts. */
const SESSION_MS = 3 * 60 * 60 * 1000

export interface NotesPanelHandle {
  /** Add to the note being written. Returns what that note is called (for "Added to …"). */
  insertHtml: (html: string) => string
  insertImage: (url: string, alt?: string) => string
  /** Show this note (e.g. the formula sheet just made). */
  openNote: (id: number) => Promise<void>
  /** Load this note again if it's the one showing (it was rewritten elsewhere). */
  refresh: (id: number) => Promise<void>
  /** The note showing, once it has been saved (null for a new one not written in yet). */
  currentNoteId: () => number | null
  /** Save what's been typed and not saved yet. */
  flush: () => Promise<void>
}

type Scope = 'book' | 'folder' | 'all'

interface Open {
  key: string
  note: Note | null // null: a new note, stored once something is written in it
}

/**
 * The reader's Notes tab. Each reading session gets its own note: opening a book continues the note from the
 * last few hours, or starts a new one. The list shows this book's notes, its folder's, or all of them.
 */
export default function NotesPanel({
  ref,
  book,
  folder,
  place,
  suggestedTitle,
  onFormulaSheet,
  onHighlightSummary,
  onProcesses,
  wide = false,
  onWide,
}: {
  ref?: Ref<NotesPanelHandle>
  book: Book
  folder: Folder | null
  place: NotePlace // where new notes go
  suggestedTitle: string
  onFormulaSheet?: () => void
  onHighlightSummary?: () => void
  onProcesses?: () => void
  /** The notes widened over the reader (the reader's choice); onWide switches it. */
  wide?: boolean
  onWide?: () => void
}) {
  const toast = useToast()
  const [open, setOpen] = useState<Open | null>(null)
  const [view, setView] = useState<'note' | 'list'>('note')
  const [scope, setScope] = useState<Scope>('book')
  const [list, setList] = useState<NoteSummary[] | null>(null)
  const [bookCount, setBookCount] = useState(0)
  const [q, setQ] = useState('')
  const editor = useRef<NoteEditorHandle>(null)
  const queued = useRef<((e: NoteEditorHandle) => void)[]>([]) // additions made before the first note is ready

  // On opening the book: carry on with a recent note, or start a new one.
  useEffect(() => {
    let live = true
    api
      .notes({ book_id: book.id })
      .then(async (notes) => {
        if (!live) return
        setBookCount(notes.length)
        const recent = notes[0] && Date.now() - new Date(notes[0].updated_at).getTime() < SESSION_MS ? notes[0] : null
        const note = recent ? await api.note(recent.id) : null
        if (live) setOpen({ key: note ? `n${note.id}` : 'new', note })
      })
      .catch(() => live && setOpen({ key: 'new', note: null }))
    return () => {
      live = false
    }
  }, [book.id])

  // Run additions that came in before the editor was there.
  useEffect(() => {
    if (!open || !editor.current) return
    for (const add of queued.current.splice(0)) add(editor.current)
  }, [open])

  const query = useCallback((): NoteQuery => (scope === 'book' ? { book_id: book.id } : scope === 'folder' && folder ? { folder_id: folder.id } : {}), [scope, book.id, folder])

  useEffect(() => {
    if (view !== 'list') return
    const ctrl = new AbortController()
    const t = window.setTimeout(
      () =>
        api
          .notes({ ...query(), q: q.trim() }, ctrl.signal)
          .then(setList)
          .catch((e: Error) => e.name !== 'AbortError' && toast(e.message, 'error')),
      q ? 200 : 0,
    )
    return () => {
      window.clearTimeout(t)
      ctrl.abort()
    }
  }, [view, query, q, toast])

  const insert = (add: (e: NoteEditorHandle) => void): string => {
    if (editor.current) {
      add(editor.current)
      return editor.current.label()
    }
    queued.current.push(add)
    return suggestedTitle || 'your note'
  }
  const show = async (id: number) => {
    await editor.current?.flush()
    try {
      const note = await api.note(id)
      setOpen({ key: `n${note.id}-${Date.now()}`, note }) // a new key: the editor loads it afresh
      setView('note')
      api.notes({ book_id: book.id }).then((ns) => setBookCount(ns.length), () => {})
    } catch (e) {
      toast((e as Error).message, 'error')
    }
  }
  useImperativeHandle(ref, () => ({
    insertHtml: (html) => insert((e) => e.insertHtml(html)),
    insertImage: (url, alt) => insert((e) => e.insertImage(url, alt)),
    openNote: show,
    refresh: async (id) => {
      if (open?.note?.id === id) await show(id)
    },
    currentNoteId: () => open?.note?.id ?? null,
    flush: async () => {
      await editor.current?.flush()
    },
  }))

  const newNote = async () => {
    if (editor.current?.isBlank()) {
      setView('note')
      return
    }
    await editor.current?.flush()
    setOpen({ key: `new${Date.now()}`, note: null })
    setView('note')
  }

  const pick = async (n: NoteSummary) => {
    await editor.current?.flush()
    try {
      const note = await api.note(n.id)
      setOpen({ key: `n${note.id}`, note })
      setView('note')
    } catch (e) {
      toast((e as Error).message, 'error')
    }
  }

  const onSaved = useCallback(
    (n: NoteSummary, created: boolean) => {
      setList((l) => (l ? upsert(l, n) : l))
      if (created) {
        if (n.book_id === book.id) setBookCount((c) => c + 1)
        setOpen((o) => (o && o.note === null ? { ...o, note: { ...n, content: '' } } : o))
      }
    },
    [book.id],
  )

  if (!open)
    return (
      <div className="flex h-full items-center justify-center text-muted">
        <Loader2 className="animate-spin" size={18} />
      </div>
    )

  const notesPage = () => openNotes(folder && scope !== 'book' ? (scope === 'folder' ? { kind: 'folder', id: folder.id } : { kind: 'all' }) : { kind: 'book', id: book.id }, open.note?.id)

  return (
    <div className="relative h-full">
      {/* The note stays mounted under the list, so additions still reach it. */}
      <div className={`h-full ${view === 'note' ? '' : 'invisible'}`}>
        <NoteEditor
          key={open.key}
          ref={editor}
          note={open.note}
          place={place}
          suggestedTitle={suggestedTitle}
          bookTitle={book.title}
          onSaved={onSaved}
          compact={!wide}
          autoFocus={open.key.startsWith('new') && open.key !== 'new'}
          onFormulaSheet={onFormulaSheet}
          onHighlightSummary={onHighlightSummary}
          onProcesses={onProcesses}
          leading={
            <button className="btn-icon relative" onClick={() => setView('list')} title="All notes">
              <List size={16} />
              {bookCount > 0 && (
                <span className="absolute -top-0.5 -right-0.5 min-w-4 rounded-full bg-accent px-1 text-[0.625rem] leading-4 font-semibold text-accent-ink tabular-nums">
                  {bookCount}
                </span>
              )}
            </button>
          }
          trailing={
            <>
              <button className="btn-icon" onClick={newNote} title="New note">
                <Plus size={16} />
              </button>
              {onWide && (
                <button className="btn-icon" onClick={onWide} title={wide ? 'Shrink notes' : 'Expand notes'} aria-pressed={wide} data-guide="notes-expand">
                  {wide ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
                </button>
              )}
            </>
          }
        />
      </div>

      {view === 'list' && (
        <div className="absolute inset-0 flex flex-col bg-surface">
          <div className="flex items-center gap-1.5 border-b border-line px-3 py-2">
            <button className="btn-icon" onClick={() => setView('note')} title="Back to the note">
              <ArrowLeft size={16} />
            </button>
            <h2 className="min-w-0 flex-1 truncate px-1 font-serif text-base">Notes</h2>
            <button className="btn-icon" onClick={notesPage} title="Open the Notes page">
              <ExternalLink size={15} />
            </button>
            <button className="btn-primary py-1" onClick={newNote}>
              <Plus size={14} /> New
            </button>
          </div>
          <div className="space-y-2 border-b border-line px-3 py-2.5">
            <div className="flex rounded-md bg-sunken p-0.5" role="radiogroup" aria-label="Which notes">
              <ScopeButton active={scope === 'book'} onClick={() => setScope('book')} icon={<BookOpen size={12} />} label="This book" />
              {folder && <ScopeButton active={scope === 'folder'} onClick={() => setScope('folder')} icon={<FolderIcon size={12} />} label={folder.name} />}
              <ScopeButton active={scope === 'all'} onClick={() => setScope('all')} icon={<NotebookPen size={12} />} label="All" />
            </div>
            <SearchBox value={q} onChange={setQ} placeholder="Search notes" />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {list === null ? (
              <div className="flex justify-center py-10 text-muted">
                <Loader2 size={18} className="animate-spin" />
              </div>
            ) : list.length === 0 ? (
              <p className="px-3 py-8 text-center text-sm text-muted">{q.trim() ? `No notes match “${q.trim()}”` : 'No notes yet'}</p>
            ) : (
              <NoteList notes={list} active={open.note?.id ?? null} onOpen={pick} chips={scope === 'book' ? 'none' : scope === 'folder' ? 'folder' : 'all'} q={q} dense />
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function ScopeButton({ active, onClick, icon, label }: { active: boolean; onClick: () => void; icon: React.ReactNode; label: string }) {
  return (
    <button
      role="radio"
      aria-checked={active}
      onClick={onClick}
      className={`flex min-w-0 flex-1 items-center justify-center gap-1 rounded px-2 py-1 text-xs font-medium transition ${
        active ? 'bg-surface text-accent shadow-sm ring-1 ring-line' : 'text-muted hover:text-ink'
      }`}
    >
      <span className="shrink-0">{icon}</span>
      <span className="truncate">{label}</span>
    </button>
  )
}
