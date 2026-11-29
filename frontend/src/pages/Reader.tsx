import {
  ArrowLeft,
  BookA,
  GraduationCap,
  Headphones,
  Lightbulb,
  Loader2,
  MessageCircle,
  Moon,
  NotebookPen,
  PanelLeft,
  PanelRight,
  Quote,
  Scissors,
  Settings as SettingsIcon,
  Smile,
  Sun,
  SunMoon,
  Volume2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import ChapterList from '../components/ChapterList'
import Notebook, { type NotebookHandle } from '../components/Notebook'
import PdfViewer, { type PdfViewerHandle, type SelectionInfo, type SnipRegion } from '../components/PdfViewer'
import SocratesPanel, { type AskRequest } from '../components/SocratesPanel'
import SummaryDialog from '../components/SummaryDialog'
import { useToast } from '../components/Toast'
import { api, type Book, type Chapter, type Mode, type Snip } from '../lib/api'
import { escapeHtml } from '../lib/markdown'
import { pdfTextToSpeech, speak, speechSupported, stopSpeaking, useSpeaking } from '../lib/speech'

// Reading aloud skips blank pages, but gives up after this many in a row (e.g. scanned pages).
const MAX_SILENT_PAGES = 5

const ZOOMS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5]

interface SnipState {
  region: SnipRegion
  snip?: Snip
  error?: string
}

export default function Reader({
  bookId,
  dark,
  onToggleTheme,
  onBack,
  onOpenSettings,
}: {
  bookId: number
  dark: boolean
  onToggleTheme: () => void
  onBack: () => void
  onOpenSettings: () => void
}) {
  const toast = useToast()
  const viewer = useRef<PdfViewerHandle>(null)
  const notebook = useRef<NotebookHandle>(null)
  const [book, setBook] = useState<Book | null>(null)
  const [chapters, setChapters] = useState<Chapter[]>([])
  const [page, setPage] = useState(1)
  const [pageInput, setPageInput] = useState('1')
  const [zoom, setZoom] = useState(() => Number(localStorage.getItem('socrates-zoom')) || 1)
  const [snipMode, setSnipMode] = useState(false)
  const [snipState, setSnipState] = useState<SnipState | null>(null)
  const [selection, setSelection] = useState<SelectionInfo | null>(null)
  const [request, setRequest] = useState<AskRequest | null>(null)
  const [tab, setTab] = useState<'socrates' | 'notes'>('socrates')
  const [notesDot, setNotesDot] = useState(false)
  const [showOutline, setShowOutline] = useState(() => localStorage.getItem('socrates-outline') !== '0')
  const [showPanel, setShowPanel] = useState(true)
  const [panelWidth, setPanelWidth] = useState(() => Number(localStorage.getItem('socrates-panel-width')) || 440)
  const [invert, setInvert] = useState(() => localStorage.getItem('socrates-invert') === '1')
  const [summaryFor, setSummaryFor] = useState<Chapter | null>(null)
  const saveTimer = useRef<number | undefined>(undefined)

  useEffect(() => {
    api
      .book(bookId)
      .then((b) => {
        setBook(b)
        setPage(b.last_page)
        setPageInput(String(b.last_page))
      })
      .catch((e: Error) => toast(e.message, 'error'))
    api.chapters(bookId).then(setChapters)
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

  // ---- read the book aloud, page after page, turning pages as it goes
  const speaking = useSpeaking()
  const readingBook = speaking?.startsWith('book-') ?? false
  const readToken = useRef(0)
  const readFrom = useCallback(
    async (p: number, silent = 0) => {
      if (!book) return
      const token = ++readToken.current
      try {
        const { text } = await api.pageText(bookId, p)
        if (token !== readToken.current) return // stopped while loading
        const clean = pdfTextToSpeech(text)
        if (clean.length < 20) {
          if (p < book.page_count && silent < MAX_SILENT_PAGES) return readFrom(p + 1, silent + 1)
          stopSpeaking()
          toast(book.has_text ? 'Nothing more to read here.' : 'This book is scanned, so there is no text to read aloud.')
          return
        }
        jump(p)
        speak(`book-${p}`, clean, () => {
          if (p < book.page_count) readFrom(p + 1)
        })
      } catch (e) {
        toast((e as Error).message, 'error')
      }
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

  const addToNotes = useCallback(
    (html: string, message = 'Added to notes') => {
      notebook.current?.insertHtml(html)
      toast(message)
      setNotesDot(true)
    },
    [toast],
  )

  const ask = (mode: Mode, p: number, extra: { selection?: string; snip?: Snip }) => {
    setRequest({ key: Date.now(), mode, page: p, ...extra, autoSend: mode !== 'ask' })
    setTab('socrates')
    setShowPanel(true)
  }

  // ---- selection toolbar
  const onSelectionAction = (mode: Mode | 'quote' | 'listen') => {
    if (!selection || !book) return
    if (mode === 'listen') {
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
      toast('Snip added to notes')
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
        return
      }
      if (typing || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('[role="dialog"]')) return
      if (e.key === 's' || e.key === 'S') {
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
      {/* Top bar */}
      <header className="flex h-12 shrink-0 items-center gap-1 border-b border-line bg-surface px-2">
        <button className="btn-icon" onClick={onBack} title="Back to library">
          <ArrowLeft size={17} />
        </button>
        <button className={`btn-icon ${showOutline ? 'active' : ''}`} onClick={() => setShowOutline((s) => !s)} title="Contents">
          <PanelLeft size={17} />
        </button>
        <h1 className="mx-2 min-w-0 flex-1 truncate font-serif text-[15px]" title={book.title}>
          {book.title}
          {!book.has_text && <span className="ml-2 rounded bg-sunken px-1.5 py-0.5 font-sans text-[11px] text-muted">scanned: snip to ask</span>}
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
          <span className="text-muted tabular-nums">/ {book.page_count}</span>
        </form>

        <div className="mx-2 flex items-center">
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
        <button className={`btn-icon ${showPanel ? 'active' : ''}`} onClick={() => setShowPanel((s) => !s)} title="Socrates & notes">
          <PanelRight size={17} />
        </button>
      </header>

      <div className="flex min-h-0 flex-1">
        {showOutline && (
          <aside className="w-64 shrink-0 border-r border-line bg-surface">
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
            initialPage={book.last_page}
            zoom={zoom}
            snipMode={snipMode}
            onPageChange={onPageChange}
            onSelection={setSelection}
            onSnip={onSnip}
          >
            {selection && !snipMode && (
              <FloatingBar x={selection.x} y={selection.y < 56 ? selection.bottom + 8 : selection.y - 48}>
                <BarButton icon={<Lightbulb size={14} />} label="Explain" onClick={() => onSelectionAction('explain')} />
                <BarButton icon={<Smile size={14} />} label="Simplify" onClick={() => onSelectionAction('simplify')} />
                <BarButton icon={<GraduationCap size={14} />} label="Socratic" onClick={() => onSelectionAction('socratic')} />
                <BarButton icon={<BookA size={14} />} label="Define" onClick={() => onSelectionAction('define')} />
                <BarButton icon={<MessageCircle size={14} />} label="Ask…" onClick={() => onSelectionAction('ask')} />
                <span className="mx-0.5 h-5 w-px bg-white/20" />
                <BarButton icon={<Quote size={14} />} label="Quote" title="Add as a quote to your notes" onClick={() => onSelectionAction('quote')} />
                {speechSupported && (
                  <BarButton icon={<Volume2 size={14} />} label="Listen" title="Read the selection aloud" onClick={() => onSelectionAction('listen')} />
                )}
              </FloatingBar>
            )}
            {snipState && (
              <SnipPopover state={snipState} onAction={onSnipAction} onCancel={endSnip} />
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
          </div>
          <div className={`min-h-0 flex-1 ${tab === 'socrates' ? 'block' : 'hidden'}`}>
            <SocratesPanel book={book} page={page} request={request} onJump={jump} onAddToNotes={addToNotes} onNeedKey={onOpenSettings} />
          </div>
          <div className={`min-h-0 flex-1 ${tab === 'notes' ? 'block' : 'hidden'}`}>
            <Notebook ref={notebook} bookId={bookId} bookTitle={book.title} />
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

function FloatingBar({ x, y, children }: { x: number; y: number; children: ReactNode }) {
  return (
    <div
      className="absolute z-30 flex -translate-x-1/2 items-center gap-0.5 rounded-lg bg-[#1f1b16] p-1 text-white shadow-xl ring-1 ring-black/20"
      style={{ left: x, top: y }}
      onMouseDown={(e) => e.preventDefault()}
      onMouseUp={(e) => e.stopPropagation()}
    >
      {children}
    </div>
  )
}

function BarButton({ icon, label, title, onClick }: { icon: ReactNode; label: string; title?: string; onClick: () => void }) {
  return (
    <button className="flex items-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium whitespace-nowrap hover:bg-white/15" onClick={onClick} title={title ?? label}>
      {icon} {label}
    </button>
  )
}

function TabButton({ active, onClick, icon, label, dot }: { active: boolean; onClick: () => void; icon: ReactNode; label: string; dot?: boolean }) {
  return (
    <button
      onClick={onClick}
      className={`relative flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-sm font-medium transition ${
        active ? 'border-accent text-ink' : 'border-transparent text-muted hover:text-ink'
      }`}
    >
      {icon} {label}
      {dot && <span className="absolute top-2 right-1 h-1.5 w-1.5 rounded-full bg-accent" />}
    </button>
  )
}

function SnipPopover({ state, onAction, onCancel }: { state: SnipState; onAction: (a: Mode | 'notes') => void; onCancel: () => void }) {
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
            <img src={state.snip.url} alt="" className="mb-2.5 max-h-40 w-full rounded border border-line bg-white object-contain" />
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
