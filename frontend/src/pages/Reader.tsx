import {
  ArrowLeft,
  BookA,
  Folder as FolderIcon,
  GraduationCap,
  Headphones,
  Highlighter,
  Layers,
  Lightbulb,
  ListTree,
  Loader2,
  MessageCircle,
  Moon,
  NotebookPen,
  PanelLeft,
  PanelRight,
  Quote,
  Scissors,
  Search,
  Settings as SettingsIcon,
  Smile,
  Sun,
  SunMoon,
  Trash2,
  Volume2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import ChapterList from '../components/ChapterList'
import HighlightList from '../components/HighlightList'
import Notebook, { type NotebookHandle } from '../components/Notebook'
import PdfViewer, { type HighlightHit, type PdfViewerHandle, type SelectionInfo, type SnipRegion } from '../components/PdfViewer'
import SearchPanel from '../components/SearchPanel'
import SocratesPanel, { type AskRequest } from '../components/SocratesPanel'
import StudyPanel from '../components/StudyPanel'
import SummaryDialog from '../components/SummaryDialog'
import { useToast } from '../components/Toast'
import { api, type Book, type Chapter, type Folder, type Highlight, type HighlightColor, type Mode, type Snip } from '../lib/api'
import { colorCss, HIGHLIGHT_COLORS, highlightsToHtml } from '../lib/highlights'
import { dragToNotes, NOTE_DRAG } from '../lib/drag'
import { escapeHtml } from '../lib/markdown'
import { openFolder, openLibrary, settleBookRoute, type BookOptions } from '../lib/route'
import { pdfTextToSpeech, speak, speechSupported, stopSpeaking, useSpeaking } from '../lib/speech'

// Reading aloud skips blank pages, but gives up after this many in a row (e.g. scanned pages).
const MAX_SILENT_PAGES = 5
// Progress tracking: report every 30 s while the student is active; a page counts as read after 4 s on it.
const HEARTBEAT_MS = 30_000
const IDLE_MS = 120_000
const PAGE_DWELL_MS = 4_000

const ZOOMS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5]

interface SnipState {
  region: SnipRegion
  snip?: Snip
  error?: string
}

/**
 * The reader. `options` come from the address (see lib/route): open at a page, search for words, or ask a
 * question straight away. They are used once, when the reader opens.
 */
export default function Reader({
  bookId,
  options,
  dark,
  onToggleTheme,
  onOpenSettings,
}: {
  bookId: number
  options: BookOptions
  dark: boolean
  onToggleTheme: () => void
  onOpenSettings: () => void
}) {
  const toast = useToast()
  const viewer = useRef<PdfViewerHandle>(null)
  const bookNotes = useRef<NotebookHandle>(null)
  const folderNotes = useRef<NotebookHandle>(null)
  const [book, setBook] = useState<Book | null>(null)
  const [folder, setFolder] = useState<Folder | null>(null)
  const [startPage, setStartPage] = useState(1)
  const [chapters, setChapters] = useState<Chapter[]>([])
  const [page, setPage] = useState(1)
  const [pageInput, setPageInput] = useState('1')
  const [zoom, setZoom] = useState(() => Number(localStorage.getItem('socrates-zoom')) || 1)
  const [snipMode, setSnipMode] = useState(false)
  const [snipState, setSnipState] = useState<SnipState | null>(null)
  const [selection, setSelection] = useState<SelectionInfo | null>(null)
  const [request, setRequest] = useState<AskRequest | null>(() =>
    options.ask ? { key: 1, mode: options.scope ?? 'book', page: options.page ?? 1, question: options.ask, autoSend: true } : null,
  )
  const [tab, setTab] = useState<'socrates' | 'notes' | 'study'>(options.tab === 'study' && !options.ask ? 'study' : 'socrates')
  const [notesOn, setNotesOn] = useState<'book' | 'folder'>(() => (localStorage.getItem('socrates-notes-target') === 'folder' ? 'folder' : 'book'))
  const [due, setDue] = useState(0)
  const [notesDot, setNotesDot] = useState(false)
  const [showOutline, setShowOutline] = useState(() => !!options.q || localStorage.getItem('socrates-outline') !== '0')
  const [showPanel, setShowPanel] = useState(true)
  const [panelWidth, setPanelWidth] = useState(() => Number(localStorage.getItem('socrates-panel-width')) || 440)
  const [invert, setInvert] = useState(() => localStorage.getItem('socrates-invert') === '1')
  const [summaryFor, setSummaryFor] = useState<Chapter | null>(null)
  const [highlights, setHighlights] = useState<Highlight[]>([])
  const [hlHit, setHlHit] = useState<HighlightHit | null>(null)
  const [sideTab, setSideTab] = useState<'contents' | 'highlights' | 'search'>(options.q ? 'search' : 'contents')
  const saveTimer = useRef<number | undefined>(undefined)

  useEffect(() => {
    api
      .book(bookId)
      .then((b) => {
        const first = Math.max(1, Math.min(b.page_count, options.page ?? b.last_page))
        setBook(b)
        setStartPage(first)
        setPage(first)
        setPageInput(String(first))
        if (b.folder_id) api.folder(b.folder_id).then(setFolder).catch(() => setFolder(null))
      })
      .catch((e: Error) => toast(e.message, 'error'))
    // The address's one-time options are in state now; drop them so a reload doesn't repeat them.
    if (options.page || options.q || options.ask) settleBookRoute(bookId)
    api.chapters(bookId).then(setChapters)
    api.highlights(bookId).then(setHighlights)
    // Only when the reader opens: `options` belong to the address it was opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId, toast])

  useEffect(() => {
    if (book) document.title = `${book.title} · Socrates`
    return () => {
      document.title = 'Socrates'
    }
  }, [book])

  useEffect(() => localStorage.setItem('socrates-zoom', String(zoom)), [zoom])
  useEffect(() => localStorage.setItem('socrates-outline', showOutline ? '1' : '0'), [showOutline])
  useEffect(() => localStorage.setItem('socrates-invert', invert ? '1' : '0'), [invert])

  const onPageChange = useCallback(
    (p: number) => {
      setPage(p)
      setPageInput(String(p))
      window.clearTimeout(saveTimer.current)
      saveTimer.current = window.setTimeout(() => api.updateBook(bookId, { last_page: p }), 800)
    },
    [bookId],
  )

  const jump = useCallback((p: number) => viewer.current?.scrollToPage(p, false), [])

  // The deepest outline entry that contains the current page (shown beside the title).
  const currentChapter = useMemo(() => {
    let best: Chapter | null = null
    for (const c of chapters) if (!c.manual && c.start_page <= page && c.end_page >= page && (!best || c.level >= best.level)) best = c
    return best
  }, [chapters, page])

  // ---- read the book aloud, page after page, turning pages as it goes
  const speaking = useSpeaking()
  const readingBook = speaking?.startsWith('book-') ?? false
  const readToken = useRef(0)
  const readFrom = useCallback(
    (start: number) => {
      if (!book) return
      const token = ++readToken.current // any stop or new reading changes this
      const readPage = async (p: number, silent: number): Promise<void> => {
        try {
          const { text } = await api.pageText(bookId, p)
          if (token !== readToken.current) return // stopped while loading
          const clean = pdfTextToSpeech(text)
          if (clean.length < 20) {
            if (p < book.page_count && silent < MAX_SILENT_PAGES) return readPage(p + 1, silent + 1)
            stopSpeaking()
            toast(book.has_text ? 'Nothing more to read here.' : 'This book is scanned, so there is no text to read aloud.')
            return
          }
          jump(p)
          speak(`book-${p}`, clean, () => {
            if (p < book.page_count && token === readToken.current) readPage(p + 1, 0)
          })
        } catch (e) {
          toast((e as Error).message, 'error')
        }
      }
      readPage(start, 0)
    },
    [book, bookId, jump, toast],
  )
  const toggleReadAloud = () => {
    if (readingBook) {
      readToken.current++
      stopSpeaking()
    } else readFrom(page)
  }
  useEffect(
    () => () => {
      readToken.current++
      stopSpeaking()
    },
    [],
  )

  // ---- reading time and pages read, for the progress dashboard
  const seenPages = useRef(new Set<number>())
  const listening = useRef(false)
  useEffect(() => {
    listening.current = readingBook
  }, [readingBook])
  useEffect(() => {
    const t = window.setTimeout(() => seenPages.current.add(page), PAGE_DWELL_MS)
    return () => window.clearTimeout(t)
  }, [page])
  useEffect(() => {
    let lastActive = Date.now()
    let lastBeat = Date.now()
    const bump = () => {
      lastActive = Date.now()
    }
    const events = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'scroll'] as const
    events.forEach((ev) => window.addEventListener(ev, bump, { passive: true, capture: true }))
    const report = () => {
      const now = Date.now()
      const active = document.visibilityState === 'visible' && (now - lastActive < IDLE_MS || listening.current)
      const seconds = active ? Math.round(Math.min(now - lastBeat, HEARTBEAT_MS * 2) / 1000) : 0
      lastBeat = now
      const pages = [...seenPages.current]
      seenPages.current.clear()
      if (seconds > 0 || pages.length) api.activity(bookId, { seconds, pages })
    }
    const timer = window.setInterval(report, HEARTBEAT_MS)
    window.addEventListener('pagehide', report)
    return () => {
      report()
      window.clearInterval(timer)
      window.removeEventListener('pagehide', report)
      events.forEach((ev) => window.removeEventListener(ev, bump, { capture: true }))
    }
  }, [bookId])

  // Notes go to this book's notebook, or to the folder's shared one when that is the one picked.
  const notesTarget = folder ? notesOn : 'book'
  const notebook = notesTarget === 'folder' ? folderNotes : bookNotes
  const pickNotes = (t: 'book' | 'folder') => {
    setNotesOn(t)
    localStorage.setItem('socrates-notes-target', t)
  }
  const addToNotes = useCallback(
    (html: string, message = 'Added to notes') => {
      notebook.current?.insertHtml(html)
      toast(notesTarget === 'folder' && folder ? message.replace(/notes$/, `“${folder.name}” notes`) : message)
      setNotesDot(true)
    },
    [toast, notebook, notesTarget, folder],
  )

  // ---- highlights
  const highlight = async (sel: SelectionInfo, color?: HighlightColor) => {
    const c = color ?? ((localStorage.getItem('socrates-highlight-color') as HighlightColor | null) || 'yellow')
    try {
      const h = await api.addHighlight(bookId, { page: sel.page, text: sel.text, color: c, rects: sel.rects })
      setHighlights((hs) => [...hs, h].sort((a, b) => a.page - b.page || a.id - b.id))
    } catch (e) {
      toast((e as Error).message, 'error')
    }
  }
  const updateHighlight = async (h: Highlight, patch: { color?: HighlightColor; note?: string }) => {
    if (patch.color) localStorage.setItem('socrates-highlight-color', patch.color)
    const next = await api.updateHighlight(bookId, h.id, patch)
    setHighlights((hs) => hs.map((x) => (x.id === h.id ? next : x)))
    setHlHit((hit) => (hit && hit.highlight.id === h.id ? { ...hit, highlight: next } : hit))
  }
  const deleteHighlight = async (h: Highlight) => {
    await api.deleteHighlight(bookId, h.id)
    setHighlights((hs) => hs.filter((x) => x.id !== h.id))
    setHlHit(null)
  }

  const ask = (mode: Mode, p: number, extra: { selection?: string; snip?: Snip; question?: string }) => {
    setRequest({ key: Date.now(), mode, page: p, ...extra, autoSend: mode !== 'ask' })
    setTab('socrates')
    setShowPanel(true)
  }

  // ---- selection toolbar
  const onSelectionAction = (mode: Mode | 'quote' | 'listen' | 'highlight') => {
    if (!selection || !book) return
    if (mode === 'highlight') {
      highlight(selection)
    } else if (mode === 'listen') {
      readToken.current++
      speak('selection', selection.text)
    } else if (mode === 'quote') {
      addToNotes(`<blockquote><p>${escapeHtml(selection.text)}</p></blockquote><p><em>${escapeHtml(book.title)}, p. ${selection.page}</em></p>`, 'Quote added to notes')
    } else {
      ask(mode, selection.page, { selection: selection.text })
    }
    window.getSelection()?.removeAllRanges()
    setSelection(null)
  }

  // ---- snipping
  const onSnip = async (region: SnipRegion) => {
    setSnipState({ region })
    try {
      const snip = await api.snip(bookId, region)
      setSnipState({ region, snip })
    } catch (e) {
      setSnipState({ region, error: (e as Error).message })
    }
  }
  const endSnip = () => {
    setSnipState(null)
    setSnipMode(false)
  }
  const onSnipAction = (action: Mode | 'notes') => {
    const snip = snipState?.snip
    if (!snip || !book) return
    if (action === 'notes') {
      notebook.current?.insertImage(snip.url, `${book.title}, p. ${snip.page}`)
      toast(notesTarget === 'folder' && folder ? `Snip added to “${folder.name}” notes` : 'Snip added to notes')
      setNotesDot(true)
    } else {
      ask(action, snip.page, { snip })
    }
    endSnip()
  }

  // ---- keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      const typing = t.closest('input, textarea, [contenteditable="true"]')
      if (e.key === 'Escape') {
        if (snipState || snipMode) endSnip()
        setHlHit(null)
        return
      }
      if (typing || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('[role="dialog"]')) return
      if ((e.key === 'h' || e.key === 'H') && selection) {
        e.preventDefault()
        onSelectionAction('highlight')
      } else if (e.key === '/') {
        e.preventDefault()
        setShowOutline(true)
        setSideTab('search')
      } else if (e.key === 's' || e.key === 'S') {
        e.preventDefault()
        setSnipState(null)
        setSnipMode((m) => !m)
      } else if (e.key === 'n' || e.key === 'N') {
        setShowPanel(true)
        setTab((t) => (t === 'notes' ? 'socrates' : 'notes'))
      } else if (e.key === '+' || e.key === '=') {
        setZoom((z) => ZOOMS.find((x) => x > z) ?? z)
      } else if (e.key === '-') {
        setZoom((z) => [...ZOOMS].reverse().find((x) => x < z) ?? z)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  useEffect(() => {
    if (tab === 'notes') setNotesDot(false)
  }, [tab])

  // Dragging a highlight or a snip opens the notes, so there is somewhere to drop it.
  useEffect(() => {
    const onDragStart = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes(NOTE_DRAG)) return
      window.setTimeout(() => {
        setShowPanel(true)
        setTab('notes')
      })
    }
    window.addEventListener('dragstart', onDragStart)
    return () => window.removeEventListener('dragstart', onDragStart)
  }, [])

  // ---- panel resize
  const startResize = (e: React.PointerEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = panelWidth
    const move = (ev: PointerEvent) => setPanelWidth(Math.max(320, Math.min(820, startW + (startX - ev.clientX))))
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      setPanelWidth((w) => {
        localStorage.setItem('socrates-panel-width', String(w))
        return w
      })
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  if (!book)
    return (
      <div className="flex h-full items-center justify-center text-muted">
        <Loader2 className="animate-spin" />
      </div>
    )

  return (
    <div className={`flex h-full flex-col ${invert ? 'invert-pages' : ''}`}>
      {/* Top bar: navigation · title · page · zoom · tools · view · panel. The line along the bottom is your place in the book. */}
      <header className="relative flex h-12 shrink-0 items-center gap-1 border-b border-line bg-surface px-2">
        <button
          className="btn-icon"
          onClick={() => (folder ? openFolder(folder.id) : openLibrary())}
          title={folder ? `Back to “${folder.name}”` : 'Back to library'}
        >
          <ArrowLeft size={17} />
        </button>
        <button className={`btn-icon ${showOutline ? 'active' : ''}`} onClick={() => setShowOutline((s) => !s)} title="Contents, highlights and search">
          <PanelLeft size={17} />
        </button>
        <h1 className="mx-2 min-w-0 flex-1 truncate text-[15px]" title={currentChapter ? `${book.title} · ${currentChapter.title}` : book.title}>
          <span className="font-serif">{book.title}</span>
          {currentChapter && <span className="text-[13px] text-muted"> · {currentChapter.title}</span>}
          {!book.has_text && <span className="ml-2 rounded bg-sunken px-1.5 py-0.5 text-[11px] text-muted">scanned: snip to ask</span>}
        </h1>

        <form
          className="flex items-center gap-1 text-sm"
          onSubmit={(e) => {
            e.preventDefault()
            const n = Math.max(1, Math.min(book.page_count, parseInt(pageInput) || page))
            jump(n)
            setPageInput(String(n))
            // Hand the keyboard back to the reader so shortcuts like S work right away.
            ;(document.activeElement as HTMLElement | null)?.blur()
          }}
        >
          <input
            className="input w-14 px-1.5 py-1 text-center tabular-nums"
            value={pageInput}
            onChange={(e) => setPageInput(e.target.value.replace(/\D/g, ''))}
            onBlur={() => setPageInput(String(page))}
            aria-label="Page number"
          />
          <span className="text-muted tabular-nums">of {book.page_count}</span>
        </form>
        <Sep />

        <div className="flex items-center">
          <button className="btn-icon" onClick={() => setZoom((z) => [...ZOOMS].reverse().find((x) => x < z) ?? z)} title="Zoom out (-)">
            <ZoomOut size={16} />
          </button>
          <button className="w-12 text-center text-xs text-muted tabular-nums hover:text-ink" onClick={() => setZoom(1)} title="Fit width">
            {Math.round(zoom * 100)}%
          </button>
          <button className="btn-icon" onClick={() => setZoom((z) => ZOOMS.find((x) => x > z) ?? z)} title="Zoom in (+)">
            <ZoomIn size={16} />
          </button>
        </div>
        <Sep />

        <button
          className={`btn-icon ${snipMode ? 'active' : ''}`}
          onClick={() => {
            setSnipState(null)
            setSnipMode((m) => !m)
          }}
          title="Snip a region of the page (S)"
        >
          <Scissors size={16} />
        </button>
        {speechSupported && (
          <button
            className={`btn-icon ${readingBook ? 'active' : ''}`}
            onClick={toggleReadAloud}
            title={readingBook ? 'Stop reading aloud' : 'Read the book aloud from this page'}
          >
            <Headphones size={16} />
          </button>
        )}
        <Sep />
        {dark && (
          <button className={`btn-icon ${invert ? 'active' : ''}`} onClick={() => setInvert((v) => !v)} title="Dark pages">
            <SunMoon size={16} />
          </button>
        )}
        <button className="btn-icon" onClick={onToggleTheme} title={dark ? 'Light theme' : 'Dark theme'}>
          {dark ? <Sun size={16} /> : <Moon size={16} />}
        </button>
        <button className="btn-icon" onClick={onOpenSettings} title="Settings">
          <SettingsIcon size={16} />
        </button>
        <button className={`btn-icon ${showPanel ? 'active' : ''}`} onClick={() => setShowPanel((s) => !s)} title="Socrates, notes and study">
          <PanelRight size={17} />
        </button>
        <div className="pointer-events-none absolute inset-x-0 -bottom-px h-0.5" aria-hidden>
          <div className="h-full bg-accent/60 transition-[width] duration-300" style={{ width: `${(100 * page) / Math.max(1, book.page_count)}%` }} />
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {showOutline && (
          <aside className="flex w-72 shrink-0 flex-col border-r border-line bg-surface">
            <div className="flex shrink-0 border-b border-line px-1">
              <TabButton active={sideTab === 'contents'} onClick={() => setSideTab('contents')} icon={<ListTree size={14} />} label="Contents" small />
              <TabButton
                active={sideTab === 'highlights'}
                onClick={() => setSideTab('highlights')}
                icon={<Highlighter size={14} />}
                label="Highlights"
                count={highlights.length}
                small
              />
              <TabButton active={sideTab === 'search'} onClick={() => setSideTab('search')} icon={<Search size={14} />} label="Search" small />
            </div>
            <div className="min-h-0 flex-1">
              {sideTab === 'contents' ? (
                <ChapterList
                  book={book}
                  chapters={chapters}
                  page={page}
                  onJump={jump}
                  onSummarize={setSummaryFor}
                  onAddRange={async (r) => {
                    const c = await api.addChapter(bookId, r)
                    setChapters((cs) => [...cs, c])
                    setSummaryFor(c)
                  }}
                  onDeleteRange={async (c) => {
                    await api.deleteChapter(bookId, c.id)
                    setChapters((cs) => cs.filter((x) => x.id !== c.id))
                  }}
                />
              ) : sideTab === 'highlights' ? (
                <HighlightList
                  highlights={highlights}
                  bookTitle={book.title}
                  onJump={(h) => viewer.current?.scrollToPage(h.page, true)}
                  onAddToNotes={(hs) => addToNotes(highlightsToHtml(hs, book.title), `${hs.length} highlight${hs.length === 1 ? '' : 's'} added to notes`)}
                />
              ) : (
                <SearchPanel bookId={bookId} folder={folder} initialQuery={options.q} onJump={jump} onAsk={(scope, q) => ask(scope, page, { question: q })} />
              )}
            </div>
          </aside>
        )}

        <main className="relative min-w-0 flex-1">
          {snipMode && !snipState && (
            <div className="pointer-events-none absolute top-3 left-1/2 z-20 -translate-x-1/2 rounded-full bg-ink px-3.5 py-1.5 text-xs text-paper shadow-lg">
              Drag over a figure, table or equation · Esc to cancel
            </div>
          )}
          <PdfViewer
            ref={viewer}
            url={api.fileUrl(bookId)}
            initialPage={startPage}
            zoom={zoom}
            snipMode={snipMode}
            onPageChange={onPageChange}
            onSelection={setSelection}
            onSnip={onSnip}
            highlights={highlights}
            onHighlightClick={setHlHit}
          >
            {selection && !snipMode && (
              <FloatingBar x={selection.x} y={selection.y < 56 ? selection.bottom + 8 : selection.y - 48}>
                <BarButton
                  icon={
                    <span className="relative">
                      <Highlighter size={15} />
                      <span
                        className="absolute -right-1 -bottom-0.5 h-2 w-2 rounded-full ring-2 ring-[#1f1b16]"
                        style={{ background: colorCss((localStorage.getItem('socrates-highlight-color') as HighlightColor | null) || 'yellow') }}
                      />
                    </span>
                  }
                  title="Highlight (H)"
                  onClick={() => onSelectionAction('highlight')}
                />
                <span className="mx-0.5 h-5 w-px bg-white/20" />
                <BarButton icon={<Lightbulb size={14} />} label="Explain" onClick={() => onSelectionAction('explain')} />
                <BarButton icon={<Smile size={14} />} label="Simplify" onClick={() => onSelectionAction('simplify')} />
                <BarButton icon={<GraduationCap size={14} />} label="Socratic" onClick={() => onSelectionAction('socratic')} />
                <BarButton icon={<BookA size={14} />} label="Define" onClick={() => onSelectionAction('define')} />
                <BarButton icon={<MessageCircle size={14} />} label="Ask…" onClick={() => onSelectionAction('ask')} />
                <span className="mx-0.5 h-5 w-px bg-white/20" />
                <BarButton icon={<Quote size={15} />} title="Add as a quote to your notes" onClick={() => onSelectionAction('quote')} />
                {speechSupported && <BarButton icon={<Volume2 size={15} />} title="Read aloud" onClick={() => onSelectionAction('listen')} />}
              </FloatingBar>
            )}
            {snipState && <SnipPopover state={snipState} bookTitle={book.title} onAction={onSnipAction} onCancel={endSnip} onDropped={endSnip} />}
            {hlHit && !selection && !snipMode && (
              <HighlightPopover
                key={hlHit.highlight.id}
                hit={hlHit}
                onColor={(c) => updateHighlight(hlHit.highlight, { color: c })}
                onNote={(note) => updateHighlight(hlHit.highlight, { note })}
                onExplain={() => {
                  ask('explain', hlHit.highlight.page, { selection: hlHit.highlight.text })
                  setHlHit(null)
                }}
                onNotes={() => {
                  addToNotes(highlightsToHtml([hlHit.highlight], book.title), 'Highlight added to notes')
                  setHlHit(null)
                }}
                onDelete={() => deleteHighlight(hlHit.highlight)}
                onClose={() => setHlHit(null)}
              />
            )}
          </PdfViewer>
        </main>

        {/* Right panel: Socrates + Notebook (both stay mounted) */}
        <aside className={`relative shrink-0 border-l border-line bg-surface ${showPanel ? 'flex' : 'hidden'} flex-col`} style={{ width: panelWidth }}>
          <div
            onPointerDown={startResize}
            className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize hover:bg-accent/20"
            title="Drag to resize"
          />
          <div className="flex shrink-0 border-b border-line px-2">
            <TabButton active={tab === 'socrates'} onClick={() => setTab('socrates')} icon={<GraduationCap size={15} />} label="Socrates" />
            <TabButton active={tab === 'notes'} onClick={() => setTab('notes')} icon={<NotebookPen size={15} />} label="Notes" dot={notesDot} />
            <TabButton active={tab === 'study'} onClick={() => setTab('study')} icon={<Layers size={15} />} label="Study" count={due} />
          </div>
          <div className={`min-h-0 flex-1 ${tab === 'socrates' ? 'block' : 'hidden'}`}>
            <SocratesPanel book={book} folder={folder} page={page} request={request} onJump={jump} onAddToNotes={addToNotes} onNeedKey={onOpenSettings} />
          </div>
          <div className={`min-h-0 flex-1 flex-col ${tab === 'notes' ? 'flex' : 'hidden'}`}>
            {folder && (
              <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
                <div className="flex min-w-0 flex-1 rounded-md bg-sunken p-0.5" role="radiogroup" aria-label="Which notes">
                  <button
                    role="radio"
                    aria-checked={notesTarget === 'book'}
                    onClick={() => pickNotes('book')}
                    className={`min-w-0 flex-1 truncate rounded px-2 py-1 text-xs font-medium transition ${
                      notesTarget === 'book' ? 'bg-surface text-accent shadow-sm ring-1 ring-line' : 'text-muted hover:text-ink'
                    }`}
                  >
                    This book
                  </button>
                  <button
                    role="radio"
                    aria-checked={notesTarget === 'folder'}
                    onClick={() => pickNotes('folder')}
                    className={`flex min-w-0 flex-1 items-center justify-center gap-1 rounded px-2 py-1 text-xs font-medium transition ${
                      notesTarget === 'folder' ? 'bg-surface text-accent shadow-sm ring-1 ring-line' : 'text-muted hover:text-ink'
                    }`}
                  >
                    <FolderIcon size={12} className="shrink-0" /> <span className="truncate">{folder.name}</span>
                    <span className="shrink-0 font-normal text-muted">· shared</span>
                  </button>
                </div>
              </div>
            )}
            <div className={`min-h-0 flex-1 ${notesTarget === 'book' ? 'block' : 'hidden'}`}>
              <Notebook ref={bookNotes} bookId={bookId} bookTitle={book.title} />
            </div>
            {folder && (
              <div className={`min-h-0 flex-1 ${notesTarget === 'folder' ? 'block' : 'hidden'}`}>
                <Notebook ref={folderNotes} folderId={folder.id} bookTitle={book.title} />
              </div>
            )}
          </div>
          <div className={`min-h-0 flex-1 ${tab === 'study' ? 'block' : 'hidden'}`}>
            <StudyPanel
              book={book}
              chapters={chapters}
              active={tab === 'study' && showPanel}
              onJump={jump}
              onAddToNotes={addToNotes}
              onNeedKey={onOpenSettings}
              onDueChange={setDue}
            />
          </div>
        </aside>
      </div>

      {summaryFor && (
        <SummaryDialog
          book={book}
          chapter={summaryFor}
          onClose={() => setSummaryFor(null)}
          onInsert={(html) => {
            notebook.current?.insertHtml(html)
            setNotesDot(true)
          }}
          onSummarized={(id) => setChapters((cs) => cs.map((c) => (c.id === id ? { ...c, has_summary: true } : c)))}
          onNeedKey={onOpenSettings}
        />
      )}
    </div>
  )
}

const Sep = () => <span className="mx-1 h-5 w-px shrink-0 bg-line" aria-hidden />

/** Keep a centred popup inside its container: returns a ref that nudges it sideways after layout. */
function useKeepInside<T extends HTMLElement>(x: number, y: number) {
  const ref = useRef<T>(null)
  useLayoutEffect(() => {
    const el = ref.current
    const box = el?.offsetParent as HTMLElement | null
    if (!el || !box) return
    const half = el.offsetWidth / 2
    const min = box.scrollLeft + half + 8
    const max = box.scrollLeft + box.clientWidth - half - 8
    el.style.left = `${Math.max(min, Math.min(Math.max(min, max), x))}px`
  }, [x, y])
  return ref
}

function FloatingBar({ x, y, children }: { x: number; y: number; children: ReactNode }) {
  const ref = useKeepInside<HTMLDivElement>(x, y)
  return (
    <div
      ref={ref}
      className="absolute z-30 flex -translate-x-1/2 items-center gap-0.5 rounded-lg bg-[#1f1b16] p-1 text-white shadow-xl ring-1 ring-black/20"
      style={{ left: x, top: y }}
      onMouseDown={(e) => e.preventDefault()}
      onMouseUp={(e) => e.stopPropagation()}
    >
      {children}
    </div>
  )
}

function BarButton({ icon, label, title, onClick }: { icon: ReactNode; label?: string; title?: string; onClick: () => void }) {
  return (
    <button
      className={`flex items-center gap-1 rounded-md py-1.5 text-xs font-medium whitespace-nowrap hover:bg-white/15 ${label ? 'px-2' : 'px-2.5'}`}
      onClick={onClick}
      title={title ?? label}
      aria-label={title ?? label}
    >
      {icon} {label}
    </button>
  )
}

function HighlightPopover({
  hit,
  onColor,
  onNote,
  onExplain,
  onNotes,
  onDelete,
  onClose,
}: {
  hit: HighlightHit
  onColor: (c: HighlightColor) => void
  onNote: (note: string) => void
  onExplain: () => void
  onNotes: () => void
  onDelete: () => void
  onClose: () => void
}) {
  const h = hit.highlight
  const [note, setNote] = useState(h.note)
  const ref = useKeepInside<HTMLDivElement>(hit.x, hit.bottom)
  const saveNote = () => {
    if (note.trim() !== h.note) onNote(note)
  }
  return (
    <div
      ref={ref}
      className="absolute z-30 w-72 -translate-x-1/2 rounded-lg border border-line bg-surface p-2.5 shadow-2xl"
      style={{ left: hit.x, top: hit.bottom + 8 }}
      onMouseUp={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="mb-2 flex items-center gap-1.5">
        {HIGHLIGHT_COLORS.map((c) => (
          <button
            key={c.id}
            className={`h-5 w-5 rounded-full ring-1 ring-black/10 transition ${h.color === c.id ? 'ring-2 ring-ink' : 'hover:scale-110'}`}
            style={{ background: c.css }}
            onClick={() => onColor(c.id)}
            title={c.label}
            aria-label={c.label}
          />
        ))}
        <span className="ml-auto text-xs text-muted">p. {h.page}</span>
        <button className="btn-icon h-6 w-6" onClick={onClose} aria-label="Close">
          <X size={13} />
        </button>
      </div>
      <input
        className="input mb-2 py-1.5 text-xs"
        placeholder="Add a note…"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        onBlur={saveNote}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            saveNote()
            ;(e.target as HTMLInputElement).blur()
          }
        }}
      />
      <div className="flex gap-1.5">
        <button className="btn flex-1 justify-center py-1 text-xs" onClick={onExplain}>
          <Lightbulb size={13} /> Explain
        </button>
        <button className="btn flex-1 justify-center py-1 text-xs" onClick={onNotes}>
          <NotebookPen size={13} /> To notes
        </button>
        <button className="btn-icon h-7 w-7" onClick={onDelete} title="Remove highlight">
          <Trash2 size={13} />
        </button>
      </div>
    </div>
  )
}

function TabButton({
  active,
  onClick,
  icon,
  label,
  count,
  dot,
  small,
}: {
  active: boolean
  onClick: () => void
  icon: ReactNode
  label: string
  count?: number
  dot?: boolean
  small?: boolean
}) {
  return (
    <button
      onClick={onClick}
      className={`relative flex items-center gap-1.5 border-b-2 font-medium whitespace-nowrap transition ${
        small ? 'flex-1 justify-center px-1.5 py-2 text-xs' : 'px-3 py-2.5 text-sm'
      } ${active ? 'border-accent text-ink' : 'border-transparent text-muted hover:text-ink'}`}
    >
      {icon} {label}
      {!!count && (
        <span className={`rounded-full px-1.5 text-[10px] leading-4 font-semibold tabular-nums ${active ? 'bg-accent text-accent-ink' : 'bg-sunken text-muted'}`}>
          {count}
        </span>
      )}
      {dot && <span className="absolute top-2 right-1 h-1.5 w-1.5 rounded-full bg-accent" />}
    </button>
  )
}

function SnipPopover({
  state,
  bookTitle,
  onAction,
  onCancel,
  onDropped,
}: {
  state: SnipState
  bookTitle: string
  onAction: (a: Mode | 'notes') => void
  onCancel: () => void
  onDropped: () => void
}) {
  const { box } = state.region
  const card = useRef<HTMLDivElement>(null)
  // Make sure the actions are visible even when the snip was near the bottom of the screen.
  useEffect(() => {
    card.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [state.snip, state.error])
  return (
    <>
      <div className="pointer-events-none absolute z-20 border-2 border-accent bg-accent/10" style={{ left: box.left, top: box.top, width: box.width, height: box.height }} />
      <div
        ref={card}
        className="absolute z-30 w-72 rounded-lg border border-line bg-surface p-2.5 shadow-2xl"
        style={{ left: Math.max(8, box.left + box.width / 2 - 144), top: box.top + box.height + 8 }}
        onMouseUp={(e) => e.stopPropagation()}
      >
        <div className="mb-2 flex items-center justify-between">
          <span className="text-xs font-semibold text-muted">Snip · page {state.region.page}</span>
          <button className="btn-icon h-6 w-6" onClick={onCancel} aria-label="Cancel">
            <X size={13} />
          </button>
        </div>
        {state.error ? (
          <p className="text-sm text-danger">{state.error}</p>
        ) : !state.snip ? (
          <div className="flex items-center gap-2 py-3 text-sm text-muted">
            <Loader2 size={14} className="animate-spin" /> Capturing…
          </div>
        ) : (
          <>
            <img
              src={state.snip.url}
              alt=""
              draggable
              onDragStart={(e) => {
                const alt = `${bookTitle}, p. ${state.region.page}`
                dragToNotes(e, `<img src="${state.snip!.url}" alt="${escapeHtml(alt)}">`, alt)
              }}
              onDragEnd={(e) => e.dataTransfer.dropEffect !== 'none' && onDropped()}
              className="mb-2.5 max-h-40 w-full cursor-grab rounded border border-line bg-white object-contain active:cursor-grabbing"
            />
            <div className="grid grid-cols-2 gap-1.5">
              <button className="btn justify-center" onClick={() => onAction('explain')}>
                <Lightbulb size={14} /> Explain
              </button>
              <button className="btn justify-center" onClick={() => onAction('ask')}>
                <MessageCircle size={14} /> Ask…
              </button>
              <button className="btn-primary col-span-2 justify-center" onClick={() => onAction('notes')}>
                <NotebookPen size={14} /> Add to notes
              </button>
            </div>
          </>
        )}
      </div>
    </>
  )
}
