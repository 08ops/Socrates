import { ArrowLeft, BookOpen, ChevronLeft, ChevronRight, Loader2, Moon, PanelLeft, PanelRight, Plus, Settings as SettingsIcon, Sun, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import AnswerPreview, { type AnswerForNotes } from '../components/AnswerPreview'
import NoteEditor, { type NoteEditorHandle } from '../components/NoteEditor'
import SocratesPanel, { type AskRequest, type NoteRef } from '../components/SocratesPanel'
import { useToast } from '../components/Toast'
import { api, type Book, type Folder, type Mode, type Note, type NoteSummary } from '../lib/api'
import { noteLabel, notePreview, noteWhen } from '../lib/notes'
import { PANEL_WIDTH, reading } from '../lib/readingPrefs'
import { openBook, openFolder, openLibrary, openSettings, openStudy, showBookNote } from '../lib/route'
import { useUpdates } from '../lib/updates'

const GAP = 24 // between two notes
const MAX_SHEET = 880 // a note is at most this wide
const WIDE = 760 // narrower than this, a note's buttons are icons
const MAX_DOTS = 24 // more notes than this: the count in the top bar is enough

/** One note in the row. `key` stays the same when a new note is first saved. */
interface Sheet {
  key: string
  summary: NoteSummary | null // null: a new note, not written in yet
}

/** A note's text once loaded; a new `v` loads its editor afresh (the note was changed elsewhere). */
interface Loaded {
  note: Note | null
  v: number
}

const sheetLabel = (s: Sheet) => (s.summary ? noteLabel(s.summary) : 'New note')

/**
 * #/book/5/notes: a book's notes, laid side by side like pages and read like the book, with Socrates beside them.
 * Scrolling sideways moves from one note to the next. Questions are about the note showing; what writes notes
 * (summaries, formula sheets, notes from highlights, processes) belongs to the book, so it isn't here.
 */
export default function BookNotes({
  bookId,
  noteId,
  dark,
  onToggleTheme,
  onOpenSettings,
}: {
  bookId: number
  noteId: number | null // open at this note (otherwise the one edited last)
  dark: boolean
  onToggleTheme: () => void
  onOpenSettings: () => void
}) {
  const toast = useToast()
  const updates = useUpdates()
  const [book, setBook] = useState<Book | null>(null)
  const [folder, setFolder] = useState<Folder | null>(null)
  const [sheets, setSheets] = useState<Sheet[] | null>(null)
  const [loaded, setLoaded] = useState<Record<string, Loaded>>({})
  const [seen, setSeen] = useState<Set<string>>(() => new Set()) // notes whose editor has been opened (they stay open)
  const [active, setActive] = useState(0)
  const [showList, setShowList] = useState(reading.notesList)
  const [showPanel, setShowPanel] = useState(true)
  const [panelWidth, setPanelWidth] = useState(reading.panelWidth)
  const [request, setRequest] = useState<AskRequest | null>(null)
  const [answerPreview, setAnswerPreview] = useState<{ answer: AnswerForNotes; noteId: number | null } | null>(null)
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(0)
  const editors = useRef(new Map<string, NoteEditorHandle>())
  const asked = useRef(new Set<string>()) // notes whose text has been asked for
  const pendingGo = useRef<number | null>(null) // a note just added: go to it once it's there
  const jumping = useRef(false) // scrolling to a note picked: the notes passed on the way don't count as shown
  const focusNext = useRef<string | null>(null) // a new note, to be given the cursor once it's showing
  const now = useRef({ sheets, active })
  useLayoutEffect(() => {
    now.current = { sheets, active }
  })

  useEffect(() => {
    api
      .book(bookId)
      .then((b) => {
        setBook(b)
        if (b.folder_id) api.folder(b.folder_id).then(setFolder, () => setFolder(null))
      })
      .catch((e: Error) => toast(e.message, 'error'))
    api
      .notes({ book_id: bookId })
      .then((list) => {
        // Left to right in the order they were written. It opens at the note asked for, or else the one edited last.
        const row: Sheet[] = [...list].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id).map((n) => ({ key: `n${n.id}`, summary: n }))
        if (!row.length) {
          row.push({ key: 'new', summary: null })
          asked.current.add('new')
          setLoaded({ new: { note: null, v: 0 } })
        }
        const open = noteId ?? list[0]?.id
        setSheets(row)
        setActive(
          Math.max(
            0,
            row.findIndex((s) => s.summary?.id === open),
          ),
        )
      })
      .catch((e: Error) => toast(e.message, 'error'))
    // Only when the page opens: `noteId` is where to start.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId, toast])

  useEffect(() => {
    if (book) document.title = `Notes · ${book.title} · Socrates`
    return () => {
      document.title = 'Socrates'
    }
  }, [book])

  useEffect(() => reading.setNotesList(showList), [showList])

  // The note showing and the ones each side of it are opened, so moving to the next shows it straight away.
  const near = sheets ? sheets.slice(Math.max(0, active - 1), active + 2) : []
  if (near.some((s) => !seen.has(s.key))) setSeen(new Set([...seen, ...near.map((s) => s.key)]))
  useEffect(() => {
    for (const s of near) {
      if (!s.summary || asked.current.has(s.key)) continue
      asked.current.add(s.key)
      api.note(s.summary.id).then(
        (note) => setLoaded((l) => ({ ...l, [s.key]: { note, v: 0 } })),
        (e: Error) => {
          asked.current.delete(s.key)
          toast(e.message, 'error')
        },
      )
    }
  })

  // ---- the row of notes: as wide as fits, with the notes each side showing at the edges
  useLayoutEffect(() => {
    if (!box) return
    const measure = () => setWidth(box.clientWidth)
    const ro = new ResizeObserver(measure)
    ro.observe(box)
    measure()
    return () => ro.disconnect()
  }, [box])
  const peek = width < 640 ? 20 : 56
  const sheetW = Math.max(280, Math.min(MAX_SHEET, width - 2 * (peek + GAP)))
  const pad = Math.max(GAP, (width - sheetW) / 2)
  const step = sheetW + GAP

  // A new note gets the cursor once it's in place: focusing it on the way there would stop the scroll short.
  const focusWanted = useCallback((at: number) => {
    const key = focusNext.current
    const ed = key ? editors.current.get(key) : undefined
    if (!ed || jumping.current || now.current.sheets?.[at]?.key !== key) return
    focusNext.current = null
    ed.focus()
  }, [])

  const go = useCallback(
    (i: number, smooth = true) => {
      const list = now.current.sheets
      if (!box || !list?.length) return
      const to = Math.max(0, Math.min(list.length - 1, i))
      jumping.current = smooth && Math.abs(box.scrollLeft - to * step) > 1
      box.scrollTo({ left: to * step, behavior: smooth ? 'smooth' : 'instant' })
      setActive(to)
      if (!jumping.current) requestAnimationFrame(() => focusWanted(to))
    },
    [box, step, focusWanted],
  )
  const settle = () => {
    const list = now.current.sheets
    if (!box || !list) return 0
    const at = Math.max(0, Math.min(list.length - 1, Math.round(box.scrollLeft / step)))
    setActive(at)
    return at
  }
  const onScroll = () => {
    if (!jumping.current) settle()
  }
  const onScrollEnd = () => {
    jumping.current = false
    focusWanted(settle())
  }

  // On opening, when the window changes size, and when notes come or go: the note showing stays in place.
  const count = sheets?.length ?? 0
  useLayoutEffect(() => {
    if (!box || !width) return
    if (pendingGo.current !== null) {
      const i = pendingGo.current
      pendingGo.current = null
      go(i)
    } else box.scrollTo({ left: now.current.active * step, behavior: 'instant' })
  }, [box, width, step, count, go])

  // The address says which note is showing, so reloading comes back to it.
  const activeId = sheets?.[active]?.summary?.id ?? null
  const ready = sheets !== null
  useEffect(() => {
    if (ready) showBookNote(bookId, activeId)
  }, [bookId, activeId, ready])

  // ← and → move between notes (when not typing).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t.closest('input, textarea, [contenteditable="true"]') || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('[role="dialog"]')) return
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        go(now.current.active + (e.key === 'ArrowLeft' ? -1 : 1))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [go])

  // A mouse wheel moves between notes too: with Shift anywhere, or over the notes at the edges. One note at a time.
  useEffect(() => {
    if (!box) return
    let total = 0
    let quietUntil = 0
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return // sideways already: the row scrolls itself
      const edge = !(e.target as Element).closest('section[aria-current]')
      if (!e.shiftKey && !edge) return
      e.preventDefault()
      if (Date.now() < quietUntil) return
      total += e.deltaY
      if (Math.abs(total) < 40) return
      go(now.current.active + Math.sign(total))
      total = 0
      quietUntil = Date.now() + 450
    }
    box.addEventListener('wheel', onWheel, { passive: false })
    return () => box.removeEventListener('wheel', onWheel)
  }, [box, go])

  // ---- notes
  const saved = useCallback((key: string, n: NoteSummary) => {
    asked.current.add(key)
    setSheets((ss) => ss && ss.map((s) => (s.key === key ? { ...s, summary: n } : s)))
  }, [])

  const blankSheet = () => {
    const key = `new${Date.now()}`
    asked.current.add(key)
    setLoaded((l) => ({ ...l, [key]: { note: null, v: 0 } }))
    return { key, summary: null }
  }
  const addNote = () => {
    if (!sheets) return
    // A new note nothing has been written in is used rather than starting another.
    const blank = sheets.findIndex((s) => !s.summary && (editors.current.get(s.key)?.isBlank() ?? true))
    if (blank >= 0) {
      focusNext.current = sheets[blank].key
      return go(blank)
    }
    const sheet = blankSheet()
    focusNext.current = sheet.key
    pendingGo.current = sheets.length
    setSheets([...sheets, sheet])
  }

  const remove = async (key: string) => {
    const list = now.current.sheets
    const i = list?.findIndex((s) => s.key === key) ?? -1
    if (!list || i < 0) return
    const ed = editors.current.get(key)
    const name = ed?.label() ?? sheetLabel(list[i])
    const empty = !list[i].summary && (ed?.isBlank() ?? true)
    if (!empty && !confirm(`Delete “${name}”? This can't be undone.`)) return
    try {
      const id = ed ? await ed.flush() : (list[i].summary?.id ?? null)
      if (id !== null) await api.deleteNote(id)
      const rest = (now.current.sheets ?? list).filter((s) => s.key !== key)
      if (!rest.length) rest.push(blankSheet())
      const at = now.current.active
      setActive(Math.min(rest.length - 1, i < at ? at - 1 : at))
      setSheets(rest)
      if (!empty) toast(`Deleted “${name}”`)
    } catch (e) {
      toast((e as Error).message, 'error')
    }
  }

  /** The note `key` as Socrates is told about it: saved first, so what was just typed counts. */
  const noteRef = useCallback(async (key: string | undefined): Promise<NoteRef | null> => {
    const sheet = now.current.sheets?.find((s) => s.key === key)
    if (!key || !sheet) return null
    const ed = editors.current.get(key)
    const id = ed ? await ed.flush() : (sheet.summary?.id ?? null)
    return id === null ? null : { id, title: ed?.label() ?? sheetLabel(sheet) }
  }, [])
  const notesContext = useMemo(() => ({ current: () => noteRef(now.current.sheets?.[now.current.active]?.key) }), [noteRef])

  const askAbout = async (key: string, mode: Mode, text: string) => {
    const note = await noteRef(key)
    setRequest({ key: Date.now(), mode, page: book?.last_page ?? 1, selection: text, note: note ?? undefined, autoSend: mode !== 'ask' })
    setShowPanel(true)
  }

  const showNote = (id: number) => {
    const i = sheets?.findIndex((s) => s.summary?.id === id) ?? -1
    if (i >= 0) go(i)
    else toast("That note isn't here any more.")
  }

  const flushCurrent = useCallback(async () => {
    const key = now.current.sheets?.[now.current.active]?.key
    if (key) await editors.current.get(key)?.flush()
  }, [])
  /** An answer went into a note: show that note as it is now. */
  const noteAdded = async (id: number, title: string) => {
    try {
      const note = await api.note(id)
      const list = now.current.sheets ?? []
      const i = list.findIndex((s) => s.summary?.id === id)
      if (i >= 0) {
        const key = list[i].key
        setLoaded((l) => ({ ...l, [key]: { note, v: (l[key]?.v ?? 0) + 1 } }))
        setSheets(list.map((s, j) => (j === i ? { ...s, summary: note } : s)))
        go(i)
      } else if (note.book_id === bookId) {
        const key = `n${id}`
        asked.current.add(key)
        setLoaded((l) => ({ ...l, [key]: { note, v: 0 } }))
        pendingGo.current = list.length
        setSheets([...list, { key, summary: note }])
      }
      toast(`Added to “${title}”`)
    } catch (e) {
      toast((e as Error).message, 'error')
    }
  }

  // A book in a folder is studied with the rest of its folder.
  const study = () => openStudy(book?.folder_id ? { kind: 'folder', id: book.folder_id } : { kind: 'book', id: bookId })

  const startResize = (e: React.PointerEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = panelWidth
    const move = (ev: PointerEvent) => setPanelWidth(Math.max(PANEL_WIDTH.min, Math.min(PANEL_WIDTH.max, startW + (startX - ev.clientX))))
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      setPanelWidth((w) => {
        reading.setPanelWidth(w)
        return w
      })
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  if (!book || !sheets)
    return (
      <div className="flex h-full items-center justify-center text-muted">
        <Loader2 className="animate-spin" />
      </div>
    )

  const current = sheets[active]
  return (
    <div className="flex h-full flex-col">
      {/* Top bar, as in the reader: navigation · title · which note · tools · view · panel. The line along the bottom is your place in the notes. */}
      <header className="relative flex h-12 shrink-0 items-center gap-1 border-b border-line bg-surface px-2">
        <button
          className="btn-icon"
          onClick={() => (folder ? openFolder(folder.id) : openLibrary())}
          title={folder ? `Back to “${folder.name}”` : 'Back to library'}
        >
          <ArrowLeft size={17} />
        </button>
        <button className={`btn-icon ${showList ? 'active' : ''}`} onClick={() => setShowList((s) => !s)} title="List of notes">
          <PanelLeft size={17} />
        </button>
        <h1 className="mx-2 min-w-0 flex-1 truncate font-serif text-[1.05rem]" title={`${book.title} · ${current ? sheetLabel(current) : ''}`}>
          {book.title}
          {current && <span className="text-[0.95rem] text-muted italic"> · {sheetLabel(current)}</span>}
        </h1>
        <div className="flex items-center text-sm">
          <button className="btn-icon" onClick={() => go(active - 1)} disabled={active === 0} title="Previous note (←)">
            <ChevronLeft size={16} />
          </button>
          <span className="px-1 text-muted tabular-nums">
            {active + 1} of {sheets.length}
          </span>
          <button className="btn-icon" onClick={() => go(active + 1)} disabled={active === sheets.length - 1} title="Next note (→)">
            <ChevronRight size={16} />
          </button>
        </div>
        <button className="btn-icon" onClick={addNote} title="New note">
          <Plus size={16} />
        </button>
        <Sep />
        <button className="btn py-1 text-xs" onClick={() => openBook(bookId)} title="Open the book">
          <BookOpen size={13} /> Book
        </button>
        <button className="btn ml-1 py-1 text-xs" onClick={study} title="Study this course">
          Study
        </button>
        <Sep />
        <button className="btn-icon" onClick={onToggleTheme} title={dark ? 'Light theme' : 'Dark theme'}>
          {dark ? <Sun size={16} /> : <Moon size={16} />}
        </button>
        <button
          className="btn-icon relative"
          onClick={() => (updates?.available ? openSettings('updates') : onOpenSettings())}
          title={updates?.available ? 'Update available' : 'Settings'}
        >
          <SettingsIcon size={16} />
          {updates?.available && <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-ribbon ring-2 ring-surface" />}
        </button>
        <button className={`btn-icon ${showPanel ? 'active' : ''}`} onClick={() => setShowPanel((s) => !s)} title="Socrates">
          <PanelRight size={17} />
        </button>
        <div className="pointer-events-none absolute inset-x-0 -bottom-px h-0.5" aria-hidden>
          <div className="h-full bg-ribbon/70 transition-[width] duration-300" style={{ width: `${(100 * (active + 1)) / sheets.length}%` }} />
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {showList && (
          <aside className="flex w-64 shrink-0 flex-col border-r border-line bg-surface" aria-label="Notes">
            <ol className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-2">
              {sheets.map((s, i) => (
                <li key={s.key}>
                  <button
                    onClick={() => go(i)}
                    aria-current={i === active ? 'true' : undefined}
                    className={`flex w-full items-baseline gap-2 rounded-md px-2 py-1.5 text-left text-sm transition ${
                      i === active ? 'bg-sunken font-medium text-ink' : 'text-muted hover:bg-sunken/70 hover:text-ink'
                    }`}
                  >
                    <span className="w-5 shrink-0 text-right text-xs text-muted tabular-nums">{i + 1}</span>
                    <span className="min-w-0 flex-1 truncate">{sheetLabel(s)}</span>
                    {s.summary && <span className="shrink-0 text-[0.6875rem] font-normal text-muted">{noteWhen(s.summary.updated_at)}</span>}
                  </button>
                </li>
              ))}
            </ol>
          </aside>
        )}

        <main className="relative min-w-0 flex-1 bg-paper">
          <div
            ref={setBox}
            onScroll={onScroll}
            onScrollEnd={onScrollEnd}
            className="h-full snap-x snap-mandatory overflow-x-auto overflow-y-hidden [scrollbar-width:thin]"
          >
            <div className="flex h-full w-max pt-5 pb-9" style={{ gap: GAP, paddingInline: pad }}>
              {sheets.map((s, i) => {
                const text = loaded[s.key]
                const open = seen.has(s.key) && text !== undefined
                return (
                  <section
                    key={s.key}
                    aria-label={sheetLabel(s)}
                    aria-current={i === active ? 'true' : undefined}
                    className={`relative flex h-full shrink-0 snap-center snap-always flex-col overflow-hidden rounded-lg border border-line bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.05),0_10px_30px_-14px_rgb(0_0_0/0.22)] transition-opacity duration-300 ${
                      i === active ? '' : 'opacity-45'
                    }`}
                    style={{ width: sheetW }}
                  >
                    {open ? (
                      <NoteEditor
                        key={`${s.key}-${text.v}`}
                        ref={(h) => {
                          if (h) editors.current.set(s.key, h)
                          else editors.current.delete(s.key)
                          if (h && focusNext.current === s.key) requestAnimationFrame(() => focusWanted(now.current.active))
                        }}
                        note={text.note}
                        place={{ book_id: bookId, folder_id: null }}
                        bookTitle={book.title}
                        onSaved={(n) => saved(s.key, n)}
                        compact={sheetW < WIDE}
                        onAsk={(mode, picked) => askAbout(s.key, mode, picked)}
                        trailing={
                          <button className="btn-icon" onClick={() => remove(s.key)} title="Delete note" aria-label="Delete note">
                            <Trash2 size={15} />
                          </button>
                        }
                      />
                    ) : (
                      <div className="px-6 py-5">
                        <div className="font-serif text-xl leading-snug">{sheetLabel(s)}</div>
                        {s.summary && <p className="mt-3 line-clamp-[14] text-sm leading-relaxed text-muted">{notePreview(s.summary)}</p>}
                      </div>
                    )}
                    {i !== active && <button className="absolute inset-0 z-10 cursor-pointer" onClick={() => go(i)} aria-label={`Show “${sheetLabel(s)}”`} />}
                  </section>
                )
              })}
            </div>
          </div>

          {active > 0 && (
            <button
              className="absolute top-1/2 left-2 z-20 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-full bg-surface text-muted shadow-md ring-1 ring-line transition hover:text-ink"
              onClick={() => go(active - 1)}
              aria-label="Previous note"
            >
              <ChevronLeft size={18} />
            </button>
          )}
          {active < sheets.length - 1 && (
            <button
              className="absolute top-1/2 right-2 z-20 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-full bg-surface text-muted shadow-md ring-1 ring-line transition hover:text-ink"
              onClick={() => go(active + 1)}
              aria-label="Next note"
            >
              <ChevronRight size={18} />
            </button>
          )}
          {sheets.length > 1 && sheets.length <= MAX_DOTS && (
            <div className="absolute inset-x-0 bottom-3 z-20 flex justify-center gap-1.5" role="tablist" aria-label="Notes">
              {sheets.map((s, i) => (
                <button
                  key={s.key}
                  role="tab"
                  aria-selected={i === active}
                  aria-label={sheetLabel(s)}
                  title={sheetLabel(s)}
                  onClick={() => go(i)}
                  className={`h-1.5 rounded-full transition-all ${i === active ? 'w-5 bg-accent' : 'w-1.5 bg-ink/20 hover:bg-ink/40'}`}
                />
              ))}
            </div>
          )}
        </main>

        <aside className={`relative shrink-0 border-l border-line bg-surface ${showPanel ? 'flex' : 'hidden'} flex-col`} style={{ width: panelWidth }}>
          <div onPointerDown={startResize} className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize hover:bg-accent/20" title="Drag to resize" />
          <div className="flex shrink-0 border-b border-line px-2">
            <span className="border-b-2 border-accent px-3 py-2.5 text-sm font-medium text-ink">Socrates</span>
          </div>
          <div className="min-h-0 flex-1">
            <SocratesPanel
              book={book}
              folder={folder}
              page={book.last_page}
              request={request}
              onJump={(p) => openBook(bookId, { page: p })}
              onAddToNotes={(answer) => setAnswerPreview({ answer, noteId: activeId })}
              onStudy={study}
              notes={notesContext}
              onNote={showNote}
            />
          </div>
        </aside>
      </div>

      {answerPreview && (
        <AnswerPreview
          book={book}
          answer={answerPreview.answer}
          defaultNoteId={answerPreview.noteId}
          beforeWrite={flushCurrent}
          onClose={() => setAnswerPreview(null)}
          onAdded={noteAdded}
        />
      )}
    </div>
  )
}

const Sep = () => <span className="mx-1 h-5 w-px shrink-0 bg-line" aria-hidden />
