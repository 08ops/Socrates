import {
  ArrowLeft,
  BookA,
  BookmarkPlus,
  CircleHelp,
  Copy,
  GraduationCap,
  Headphones,
  Highlighter,
  Image as ImageIcon,
  Lightbulb,
  Loader2,
  MessageCircle,
  Moon,
  MoreVertical,
  NotebookPen,
  PanelLeft,
  PanelRight,
  Quote,
  Scissors,
  Settings as SettingsIcon,
  Smile,
  SquarePen,
  Sun,
  SunMoon,
  Table2,
  Trash2,
  Volume2,
  Workflow,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import AnswerPreview, { type AnswerForNotes } from '../components/AnswerPreview'
import ChapterList from '../components/ChapterList'
import FigureMarks, { type FigureHit } from '../components/FigureMarks'
import HighlightList from '../components/HighlightList'
import Menu, { MenuItem, MenuSep } from '../components/Menu'
import NotesButton from '../components/NotesButton'
import NotesPanel, { type NotesPanelHandle } from '../components/NotesPanel'
import PdfViewer, { type HighlightHit, type PdfViewerHandle, type SelectionInfo, type SnipRegion } from '../components/PdfViewer'
import QuestionMarks, { QuestionPopover, type QuestionHit } from '../components/QuestionMarks'
import SearchPanel from '../components/SearchPanel'
import { GuideButton } from '../components/Guide'
import { READER_GUIDE } from '../components/guides'
import SocratesPanel, { type AskRequest } from '../components/SocratesPanel'
import FormulaSheetDialog from '../components/FormulaSheetDialog'
import HighlightSummaryDialog from '../components/HighlightSummaryDialog'
import ProcessesDialog from '../components/ProcessesDialog'
import SummaryDialog, { type SummaryTarget } from '../components/SummaryDialog'
import { useToast } from '../components/Toast'
import {
  api,
  type Book,
  type Chapter,
  type Folder,
  type Highlight,
  type HighlightColor,
  type Mode,
  type NoteRender,
  type PageFigure,
  type PageQuestion,
  type PageTable,
  type SavedQuestion,
  type Snip,
} from '../lib/api'
import { HIGHLIGHT_COLORS, highlightsToHtml } from '../lib/highlights'
import { copyTable, tableHtml, tableText } from '../lib/tables'
import { dragToNotes, NOTE_DRAG } from '../lib/drag'
import { plural } from '../lib/library'
import { overlap, pageMarks, type MarkedQuestion } from '../lib/questions'
import { escapeHtml } from '../lib/markdown'
import { isNarrow, useNarrow } from '../lib/narrow'
import { bookPages, notePages } from '../lib/pages'
import { PANEL_WIDTH, reading, ZOOMS, type PageStyle } from '../lib/readingPrefs'
import { openFolder, openLibrary, openNotes, openSettings, openStudy, settleBookRoute, type BookOptions } from '../lib/route'
import { useUpdates } from '../lib/updates'
import { startGuide, useGuide } from '../lib/guide'
import { pdfTextToSpeech, speak, speechSupported, stopSpeaking, useSpeaking } from '../lib/speech'

// Reading aloud skips blank pages, but gives up after this many in a row (e.g. scanned pages).
const MAX_SILENT_PAGES = 5
// Progress tracking: report every 30 s while the student is active; a page counts as read after 4 s on it.
const HEARTBEAT_MS = 30_000
const IDLE_MS = 120_000
const PAGE_DWELL_MS = 4_000

interface SnipState {
  region: SnipRegion
  snip?: Snip
  error?: string
  /** Taken from a picture's mark: the picture, and the others on its page. */
  figure?: { figure: PageFigure; all: PageFigure[] }
  /** Taken from a table's mark: the table, with its cells. */
  table?: PageTable
}

/** What's done with a snip: asked about, put in notes; a table's also as a picture, or copied. */
type SnipAction = Mode | 'notes' | 'picture' | 'copy'

/**
 * The reader. `options` come from the address (see lib/route): open at a page, search for words, or ask a
 * question straight away. They are used once, when the reader opens.
 *
 * With `note`, it reads one of the book's notes laid out as pages, the same way, less what makes notes (the notes
 * panel, quotes, summaries, processes), what belongs to the book itself (marked questions and pictures, reading
 * time) and putting things in study.
 */
export default function Reader({
  bookId,
  note,
  options,
  dark,
  onToggleTheme,
  onOpenSettings,
}: {
  bookId: number
  note?: NoteRender
  options: BookOptions
  dark: boolean
  onToggleTheme: () => void
  onOpenSettings: () => void
}) {
  const toast = useToast()
  const updates = useUpdates()
  const viewer = useRef<PdfViewerHandle>(null)
  const notes = useRef<NotesPanelHandle>(null)
  const [book, setBook] = useState<Book | null>(null)
  const [folder, setFolder] = useState<Folder | null>(null)
  // A scanned book has no text to select: its guide starts at the chat.
  useGuide('reader', book?.has_text === false ? READER_GUIDE.filter((s) => typeof s.target === 'string' && s.target !== 'selection-bar') : READER_GUIDE, !!book)
  const [startPage, setStartPage] = useState(1)
  const [chapters, setChapters] = useState<Chapter[]>([])
  const [page, setPage] = useState(1)
  const [pageInput, setPageInput] = useState('1')
  const [zoom, setZoom] = useState(reading.zoom)
  const [snipMode, setSnipMode] = useState(false)
  const [snipState, setSnipState] = useState<SnipState | null>(null)
  const [selection, setSelection] = useState<SelectionInfo | null>(null)
  const [request, setRequest] = useState<AskRequest | null>(() =>
    options.ask ? { key: 1, mode: options.scope ?? 'book', page: options.page ?? 1, question: options.ask, autoSend: true } : null,
  )
  const [tab, setTab] = useState<'socrates' | 'notes'>('socrates')
  const [notesWide, setNotesWide] = useState(false)
  const [notesDot, setNotesDot] = useState(false)
  const narrow = useNarrow() // a phone: the side panels open over the page, one at a time
  const [showOutline, setShowOutline] = useState(() => !!options.q || (!isNarrow() && reading.outline()))
  const [showPanel, setShowPanel] = useState(() => !isNarrow())
  const [more, setMore] = useState<HTMLElement | null>(null) // the phone's menu of the top bar's other buttons
  const [panelWidth, setPanelWidth] = useState(reading.panelWidth)
  const [pages, setPages] = useState(reading.pages)
  const lightPages = useRef<PageStyle>(pages === 'dark' ? 'original' : pages) // what "Dark pages" switches back to
  const [summaryFor, setSummaryFor] = useState<SummaryTarget | null>(null)
  const [answerPreview, setAnswerPreview] = useState<{ answer: AnswerForNotes; noteId: number | null } | null>(null)
  const [formulaSheet, setFormulaSheet] = useState(false)
  const [highlightSummary, setHighlightSummary] = useState<{ noteId: number | null } | null>(null) // the note open when it was asked for
  const [processes, setProcesses] = useState<{ noteId: number | null; page: number } | null>(null)
  const [highlights, setHighlights] = useState<Highlight[]>([])
  const [hlHit, setHlHit] = useState<HighlightHit | null>(null)
  const [sideTab, setSideTab] = useState<'contents' | 'highlights' | 'search'>(options.q ? 'search' : 'contents')
  const [marksOn] = useState(reading.questionMarks)
  const [figuresOn] = useState(reading.figureMarks)
  const [tablesOn] = useState(reading.tableMarks)
  const [savedQs, setSavedQs] = useState<SavedQuestion[]>([])
  const [qHit, setQHit] = useState<QuestionHit | null>(null)
  const [qFound, setQFound] = useState<PageQuestion[]>([]) // the questions on the page of the one open
  const saveTimer = useRef<number | undefined>(undefined)
  // What's read: the book, or the note, as pages.
  const source = useMemo(() => (note ? notePages(note) : bookPages(bookId)), [note, bookId])

  useEffect(() => {
    api
      .book(bookId)
      .then((b) => {
        const first = note
          ? Math.max(1, Math.min(note.page_count, options.page ?? reading.notePage(note.id)))
          : Math.max(1, Math.min(b.page_count, options.page ?? b.last_page))
        setBook(b)
        setStartPage(first)
        setPage(first)
        setPageInput(String(first))
        if (b.folder_id) api.folder(b.folder_id).then(setFolder).catch(() => setFolder(null))
      })
      .catch((e: Error) => toast(e.message, 'error'))
    // The address's one-time options are in state now; drop them so a reload doesn't repeat them.
    if (options.page || options.q || options.ask) settleBookRoute(bookId, note?.id)
    if (note) setChapters(note.contents)
    else api.chapters(bookId).then(setChapters)
    source.highlights().then(setHighlights)
    if (!note)
      api
        .savedQuestions(bookId)
        .then(setSavedQs)
        .catch(() => undefined)
    // Only when the reader opens: `options` belong to the address it was opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId, source, toast])

  useEffect(() => {
    if (book) document.title = `${note?.title ?? book.title} · Socrates`
    return () => {
      document.title = 'Socrates'
    }
  }, [book, note])
  const pageCount = note?.page_count ?? book?.page_count ?? 1
  const hasText = note ? true : !!book?.has_text

  useEffect(() => reading.setZoom(zoom), [zoom])
  useEffect(() => {
    if (!isNarrow()) reading.setOutline(showOutline)
  }, [showOutline])
  useEffect(() => reading.setPages(pages), [pages])
  const toggleDarkPages = () =>
    setPages((p) => {
      if (p !== 'dark') lightPages.current = p
      return p === 'dark' ? lightPages.current : 'dark'
    })

  const onPageChange = useCallback(
    (p: number) => {
      setPage(p)
      setPageInput(String(p))
      window.clearTimeout(saveTimer.current)
      saveTimer.current = window.setTimeout(() => (note ? reading.setNotePage(note.id, p) : api.updateBook(bookId, { last_page: p })), 800)
    },
    [bookId, note],
  )

  const jump = useCallback((p: number) => viewer.current?.scrollToPage(p, false), [])
  const fromMore = (act: () => void) => () => {
    setMore(null)
    act()
  }
  // On a phone a panel covers the page: going to a page from one closes it.
  const outlineOpen = showOutline && !(narrow && showPanel)
  // The Notes tab widened over the page, which stays laid out beneath (a phone's panel already fills the screen).
  const wide = notesWide && showPanel && tab === 'notes' && !note && !narrow
  const jumpFromOutline = (p: number) => {
    jump(p)
    if (narrow) setShowOutline(false)
  }
  const jumpFromPanel = (p: number) => {
    jump(p)
    if (narrow) setShowPanel(false)
  }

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
          const { text } = await source.pageText(p)
          if (token !== readToken.current) return // stopped while loading
          const clean = pdfTextToSpeech(text)
          if (clean.length < 20) {
            if (p < pageCount && silent < MAX_SILENT_PAGES) return readPage(p + 1, silent + 1)
            stopSpeaking()
            toast(hasText ? 'Nothing more to read here.' : 'This book is scanned, so there is no text to read aloud.')
            return
          }
          jump(p)
          speak(`book-${p}`, clean, () => {
            if (p < pageCount && token === readToken.current) readPage(p + 1, 0)
          })
        } catch (e) {
          toast((e as Error).message, 'error')
        }
      }
      readPage(start, 0)
    },
    [book, source, pageCount, hasText, jump, toast],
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
    if (note) return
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
  }, [bookId, note])

  // New notes belong to this book.
  const notePlace = useMemo(() => ({ book_id: bookId, folder_id: null }), [bookId])
  /** Add to the note being written, and say which note it went to ("Quote added to “Chapter 2”"). */
  const addToNotes = useCallback(
    (html: string, message = 'Added to notes') => {
      const label = notes.current?.insertHtml(html)
      toast(label ? message.replace(/notes$/, `“${label}”`) : message)
      setNotesDot(true)
    },
    [toast],
  )
  /** The formula sheet's note was rewritten: show the new version if it's the note open. */
  const refreshNote = useCallback((id: number) => {
    notes.current?.refresh(id)
  }, [])
  const openHighlightNotes = () => setHighlightSummary({ noteId: notes.current?.currentNoteId() ?? null })
  const openProcesses = () => setProcesses({ noteId: notes.current?.currentNoteId() ?? null, page })
  const summarizeChapter = (c: Chapter) => setSummaryFor({ chapterId: c.id, title: c.title, start: c.start_page, end: c.end_page })
  /** /summarize: the pages asked for, or the chapter the page is in, or (no chapters) the pages around it. */
  const summarizeHere = (pagesAsked: string) => {
    if (!book) return
    const m = /^\s*(?:pp?\.?|pages?)?\s*(\d{1,4})\s*(?:-|–|to)\s*(\d{1,4})\s*$/i.exec(pagesAsked)
    if (m) {
      const [a, b] = [Number(m[1]), Number(m[2])].sort((x, y) => x - y)
      const start = Math.max(1, Math.min(book.page_count, a))
      const end = Math.max(start, Math.min(book.page_count, b))
      return setSummaryFor({ chapterId: null, title: `Pages ${start}–${end}`, start, end })
    }
    const around = chapters.filter((c) => c.start_page <= page && page <= c.end_page)
    const top = [...around].sort((x, y) => Number(x.manual) - Number(y.manual) || x.level - y.level || y.start_page - x.start_page)[0]
    if (top) return summarizeChapter(top)
    if (book.page_count <= 60) return setSummaryFor({ chapterId: null, title: book.title, start: 1, end: book.page_count })
    const start = Math.max(1, Math.min(page - 15, book.page_count - 29))
    const end = Math.min(book.page_count, start + 29)
    setSummaryFor({ chapterId: null, title: `Pages ${start}–${end}`, start, end })
  }
  /** Something went into a note: show that note. */
  const noteAdded = (noteId: number, title: string) => {
    setShowPanel(true)
    setTab('notes')
    notes.current?.openNote(noteId)
    toast(`Added to “${title}”`)
  }
  const flushNotes = useCallback(async () => {
    await notes.current?.flush()
  }, [])
  const noteTitle = currentChapter?.title ?? ''

  // ---- highlights
  const highlight = async (sel: SelectionInfo, color?: HighlightColor) => {
    if (color) reading.setHighlightColor(color)
    const c = color ?? reading.highlightColor()
    try {
      for (const part of sel.parts) {
        // One over highlights already there comes back joined with them; those are gone.
        const { merged, ...h } = await source.addHighlight({ page: part.page, text: part.text, color: c, rects: part.rects })
        setHighlights((hs) => [...hs.filter((x) => x.id !== h.id && !merged.includes(x.id)), h].sort((a, b) => a.page - b.page || a.id - b.id))
      }
    } catch (e) {
      toast((e as Error).message, 'error')
    }
  }
  const updateHighlight = async (h: Highlight, patch: { color?: HighlightColor; note?: string }) => {
    if (patch.color) reading.setHighlightColor(patch.color)
    const next = await source.updateHighlight(h.id, patch)
    setHighlights((hs) => hs.map((x) => (x.id === h.id ? next : x)))
    setHlHit((hit) => (hit && hit.highlight.id === h.id ? { ...hit, highlight: next } : hit))
  }
  const deleteHighlight = async (h: Highlight) => {
    await source.deleteHighlight(h.id)
    setHighlights((hs) => hs.filter((x) => x.id !== h.id))
    setHlHit(null)
  }

  // ---- questions printed in the book: saved to study, put in notes, solved
  const pageQs = useRef(new Map<number, Promise<PageQuestion[]>>())
  const loadQuestions = useCallback(
    (p: number) => {
      let qs = pageQs.current.get(p)
      if (!qs) {
        qs = api.pageQuestions(bookId, p).catch(() => {
          pageQs.current.delete(p)
          return []
        })
        pageQs.current.set(p, qs)
      }
      return qs
    },
    [bookId],
  )
  const openQuestion = useCallback(
    (hit: QuestionHit) => {
      setHlHit(null)
      setQHit(hit)
      setQFound([])
      loadQuestions(hit.question.page).then(setQFound)
    },
    [loadQuestions],
  )
  const onHighlightHit = useCallback((hit: HighlightHit | null) => {
    setHlHit(hit)
    setQHit(null) // a click anywhere else on the page closes a question's actions
  }, [])
  const onSelected = useCallback((sel: SelectionInfo | null) => {
    setSelection(sel)
    if (sel) setQHit(null)
  }, [])
  // The open question as things stand now (saved since, or taken out of study).
  const qMarks = qHit ? pageMarks(qHit.question.page, qFound, savedQs) : []
  const openQ = qHit ? (qMarks.find((m) => overlap(m.box, qHit.question.box) >= 0.5) ?? { ...qHit.question, savedId: null }) : null
  const addSaved = (s: SavedQuestion) =>
    setSavedQs((qs) => [...qs.filter((x) => x.id !== s.id), s].sort((a, b) => (a.page ?? 0) - (b.page ?? 0) || a.id - b.id))
  const questionText = (q: MarkedQuestion) => (q.lead ? `${q.lead}\n\n${q.text}` : q.text)
  const studyQuestion = async (q: MarkedQuestion) => {
    try {
      addSaved(await api.saveQuestion(bookId, { text: q.text || q.label, label: q.label, lead: q.lead, answer: q.answer, parts: q.parts, picture: q.picture }))
      toast(`${q.label || 'Question'} added to study`)
    } catch (e) {
      toast((e as Error).message, 'error')
    }
  }
  const unsaveQuestion = async (q: MarkedQuestion) => {
    if (!q.savedId) return
    try {
      await api.unsaveQuestion(bookId, q.savedId)
      setSavedQs((qs) => qs.filter((x) => x.id !== q.savedId))
    } catch (e) {
      toast((e as Error).message, 'error')
    }
  }
  const studyAllQuestions = async (p: number) => {
    try {
      const qs = await api.saveAllQuestions(bookId, p)
      pageQs.current.set(p, Promise.resolve(qs))
      setQFound(qs)
      setSavedQs(await api.savedQuestions(bookId))
      toast(`${plural(qs.length, 'question')} from p. ${p} in study`)
    } catch (e) {
      toast((e as Error).message, 'error')
    }
  }
  const noteQuestion = async (q: MarkedQuestion) => {
    if (!book) return
    const credit = `${book.title}, p. ${q.page}`
    try {
      if (q.picture) {
        // Formulas and figures come out wrong as words: the question as printed.
        const pic = await api.questionPicture(bookId, q.parts)
        addToNotes(`<img src="${pic.url}" alt="${escapeHtml(credit)}"><p><em>${q.label ? `${escapeHtml(q.label)} · ` : ''}${escapeHtml(credit)}</em></p>`, 'Question added to notes')
      } else {
        const lines = questionText(q).split(/\n+/)
        const name = q.label ? `<strong>${escapeHtml(q.label)}.</strong> ` : ''
        addToNotes(`<blockquote>${lines.map((l, i) => `<p>${i ? '' : name}${escapeHtml(l)}</p>`).join('')}</blockquote><p><em>${escapeHtml(credit)}</em></p>`, 'Question added to notes')
      }
      setQHit(null)
    } catch (e) {
      toast((e as Error).message, 'error')
    }
  }
  const solveQuestion = async (q: MarkedQuestion) => {
    try {
      const snip = q.picture ? await api.questionPicture(bookId, q.parts) : undefined
      setRequest({ key: Date.now(), mode: 'ask', page: q.page, selection: questionText(q), snip, question: 'Solve this question step by step.', autoSend: true })
      setTab('socrates')
      setShowPanel(true)
      setQHit(null)
    } catch (e) {
      toast((e as Error).message, 'error')
    }
  }

  const ask = (mode: Mode, p: number, extra: { selection?: string; snip?: Snip; question?: string }, autoSend = mode !== 'ask') => {
    setRequest({ key: Date.now(), mode, page: p, ...extra, autoSend })
    setTab('socrates')
    setShowPanel(true)
  }

  // ---- selection toolbar
  const onSelectionAction = (mode: Mode | 'quote' | 'listen' | 'highlight' | 'study', color?: HighlightColor) => {
    if (!selection || !book) return
    if (mode === 'highlight') {
      highlight(selection, color)
    } else if (mode === 'study') {
      const parts = selection.parts.slice(0, 2).map((p) => ({ page: p.page, rects: p.rects }))
      api
        .saveQuestion(bookId, { text: selection.text, parts })
        .then((s) => {
          addSaved(s)
          toast('Added to study')
        })
        .catch((e: Error) => toast(e.message, 'error'))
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
  const onSnip = async (region: SnipRegion, figure?: SnipState['figure'], table?: PageTable) => {
    setSnipState({ region, figure, table })
    try {
      const snip = await source.snip(region)
      setSnipState((s) => (s?.region === region ? { region, snip, figure, table } : s))
    } catch (e) {
      setSnipState((s) => (s?.region === region ? { region, figure, table, error: (e as Error).message } : s))
    }
  }
  const endSnip = () => {
    setSnipState(null)
    setSnipMode(false)
  }
  const highlightSnip = async (color: HighlightColor) => {
    const state = snipState
    if (!state?.snip) return
    const { page, x0, y0, x1, y1 } = state.region
    reading.setHighlightColor(color)
    try {
      const h = await source.addHighlight({ page, color, rects: [[x0, y0, x1, y1]], kind: 'area', image: state.snip.url })
      setHighlights((hs) => [...hs, h].sort((a, b) => a.page - b.page || a.id - b.id))
      endSnip()
    } catch (e) {
      toast((e as Error).message, 'error')
    }
  }
  // Clicking a picture in snip mode takes all of it: the smallest picture box around the point.
  const pictureBoxes = useRef(new Map<number, Promise<number[][]>>())
  const findPicture = useCallback(
    async (page: number, x: number, y: number) => {
      let boxes = pictureBoxes.current.get(page)
      if (!boxes) {
        boxes = source.pagePictures(page).catch(() => [])
        pictureBoxes.current.set(page, boxes)
      }
      const pad = 0.004
      const around = (await boxes).filter(([x0, y0, x1, y1]) => x >= x0 - pad && x <= x1 + pad && y >= y0 - pad && y <= y1 + pad)
      return around.sort((a, b) => (a[2] - a[0]) * (a[3] - a[1]) - (b[2] - b[0]) * (b[3] - b[1]))[0] ?? null
    },
    [source],
  )
  const onSnipAction = (action: SnipAction) => {
    const snip = snipState?.snip
    if (!snip || !book) return
    const fig = snipState.figure?.figure
    const table = snipState.table
    if (table && action === 'notes') {
      addToNotes(tableHtml(table, `${book.title}, p. ${snip.page}`), `${table.label || 'Table'} added to notes`)
    } else if (table && action === 'picture') {
      addToNotes(figureHtml(snip, table, book.title), `${table.label || 'Table'} added to notes`)
    } else if (table && action === 'copy') {
      copyTable(table).then(
        () => toast(`${table.label || 'Table'} copied`),
        () => toast("Couldn't copy the table", 'error'),
      )
    } else if (action === 'picture' || action === 'copy') {
      return
    } else if (action === 'notes' && fig) {
      addToNotes(figureHtml(snip, fig, book.title), `${fig.label || 'Picture'} added to notes`)
    } else if (action === 'notes') {
      const label = notes.current?.insertImage(snip.url, `${book.title}, p. ${snip.page}`)
      toast(label ? `Snip added to “${label}”` : 'Snip added to notes')
      setNotesDot(true)
    } else {
      // A table goes with its cells as well as its picture: Socrates reads rows and columns better as text.
      ask(action, snip.page, { snip, selection: table ? tableText(table) : fig?.caption || undefined })
    }
    endSnip()
  }

  // ---- pictures printed in the book: a mark beside each takes it whole, without snipping
  const pageFigs = useRef(new Map<number, Promise<PageFigure[]>>())
  const loadFigures = useCallback(
    (p: number) => {
      let fs = pageFigs.current.get(p)
      if (!fs) {
        fs = api.pageFigures(bookId, p).catch(() => {
          pageFigs.current.delete(p)
          return []
        })
        pageFigs.current.set(p, fs)
      }
      return fs
    },
    [bookId],
  )
  // ---- tables printed in the book: the same, with their cells to put in notes as a table
  const pageTables = useRef(new Map<number, Promise<PageTable[]>>())
  const loadTables = useCallback(
    (p: number) => {
      let ts = pageTables.current.get(p)
      if (!ts) {
        ts = api.pageTables(bookId, p).catch(() => {
          pageTables.current.delete(p)
          return []
        })
        pageTables.current.set(p, ts)
      }
      return ts
    },
    [bookId],
  )
  const openTable = (hit: FigureHit<PageTable>) => {
    setHlHit(null)
    setQHit(null)
    const [x0, y0, x1, y1] = hit.figure.box
    onSnip({ page: hit.page, x0, y0, x1, y1, box: hit.box }, undefined, hit.figure)
  }
  const openFigure = (hit: FigureHit) => {
    setHlHit(null)
    setQHit(null)
    const [x0, y0, x1, y1] = hit.figure.box
    onSnip({ page: hit.page, x0, y0, x1, y1, box: hit.box }, { figure: hit.figure, all: hit.all })
  }
  const noteAllFigures = async () => {
    const state = snipState
    if (!state?.figure || !book) return
    const { page } = state.region
    try {
      const snips = await Promise.all(state.figure.all.map((f) => api.snip(bookId, { page, x0: f.box[0], y0: f.box[1], x1: f.box[2], y1: f.box[3] })))
      addToNotes(snips.map((s, i) => figureHtml(s, state.figure!.all[i], book.title)).join(''), `${plural(snips.length, 'picture')} from p. ${page} added to notes`)
      endSnip()
    } catch (e) {
      toast((e as Error).message, 'error')
    }
  }

  // A book in a folder is studied with the rest of its folder.
  const study = () => openStudy(book?.folder_id ? { kind: 'folder', id: book.folder_id } : { kind: 'book', id: bookId })

  // ---- keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      const typing = t.closest('input, textarea, [contenteditable="true"]')
      if (e.key === 'Escape') {
        if (snipState || snipMode) endSnip()
        setHlHit(null)
        setQHit(null)
        return
      }
      if (typing || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('[role="dialog"]')) return
      if ((e.key === 'h' || e.key === 'H') && selection) {
        e.preventDefault()
        onSelectionAction('highlight')
      } else if (/^[1-4]$/.test(e.key) && selection) {
        e.preventDefault()
        onSelectionAction('highlight', HIGHLIGHT_COLORS[Number(e.key) - 1].id)
      } else if (e.key === '/') {
        e.preventDefault()
        setShowOutline(true)
        setSideTab('search')
      } else if (e.key === 's' || e.key === 'S') {
        e.preventDefault()
        setSnipState(null)
        setSnipMode((m) => !m)
      } else if ((e.key === 'n' || e.key === 'N') && !note) {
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
      if (note || !e.dataTransfer?.types.includes(NOTE_DRAG)) return
      window.setTimeout(() => {
        setShowPanel(true)
        setTab('notes')
      })
    }
    window.addEventListener('dragstart', onDragStart)
    return () => window.removeEventListener('dragstart', onDragStart)
  }, [note])

  // ---- panel resize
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

  if (!book)
    return (
      <div className="flex h-full items-center justify-center text-muted">
        <Loader2 className="animate-spin" />
      </div>
    )

  return (
    <div className={`flex h-full flex-col pages-${pages}`}>
      {/* Top bar: navigation · title · page · zoom · tools · view · panel. The line along the bottom is your place in the book. */}
      <header className="relative flex h-12 shrink-0 items-center gap-1 border-b border-line bg-surface px-2">
        <button
          className="btn-icon"
          onClick={() => (folder ? openFolder(folder.id) : openLibrary())}
          title={folder ? `Back to “${folder.name}”` : 'Back to library'}
        >
          <ArrowLeft size={17} />
        </button>
        <button
          className={`btn-icon ${outlineOpen ? 'active' : ''}`}
          onClick={() => {
            if (narrow && showPanel) {
              setShowPanel(false)
              setShowOutline(true)
            } else setShowOutline((s) => !s)
          }}
          title="Contents, highlights and search"
          data-guide="outline"
        >
          <PanelLeft size={17} />
        </button>
        {note ? (
          <h1 className="mx-2 flex min-w-0 flex-1 items-baseline font-serif text-[1.05rem]" title={`${note.title} · ${book.title}`}>
            {/* The title opens the book's other notes. */}
            <NotesButton bookId={bookId} count={0} current={note.id} title="The book's notes" className="min-w-0 truncate rounded text-left hover:underline">
              {note.title}
            </NotesButton>
            {currentChapter && !narrow && <span className="min-w-0 truncate text-[0.95rem] text-muted italic">&nbsp;· {currentChapter.title}</span>}
          </h1>
        ) : (
          <h1 className="mx-2 min-w-0 flex-1 truncate font-serif text-[1.05rem]" title={currentChapter ? `${book.title} · ${currentChapter.title}` : book.title}>
            {book.title}
            {currentChapter && !narrow && <span className="text-[0.95rem] text-muted italic"> · {currentChapter.title}</span>}
            {!book.has_text && !narrow && <span className="ml-2 rounded bg-sunken px-1.5 py-0.5 text-[0.6875rem] text-muted">scanned: snip to ask</span>}
          </h1>
        )}

        <form
          className="flex items-center gap-1 text-sm"
          data-guide="page-number"
          onSubmit={(e) => {
            e.preventDefault()
            const n = Math.max(1, Math.min(pageCount, parseInt(pageInput) || page))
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
          <span className="text-muted tabular-nums">of {pageCount}</span>
        </form>
        {!narrow && <Sep />}

        <div className={`items-center ${narrow ? 'hidden' : 'flex'}`}>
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
        {!narrow && <Sep />}

        <button
          className={`btn-icon ${snipMode ? 'active' : ''} ${narrow && !snipMode ? 'hidden' : ''}`}
          onClick={() => {
            setSnipState(null)
            setSnipMode((m) => !m)
          }}
          title="Snip or highlight a picture (S)"
          data-guide="snip"
        >
          <Scissors size={16} />
        </button>
        {narrow && (
          <button className={`btn-icon relative ${more ? 'active' : ''}`} onClick={(e) => setMore(e.currentTarget)} title="More">
            <MoreVertical size={17} />
            {updates?.available && <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-ribbon ring-2 ring-surface" />}
          </button>
        )}
        {more && (
          <Menu anchor={more} onClose={() => setMore(null)}>
            <div className="flex items-center gap-1 px-2 pb-1">
              <button className="btn-icon" onClick={() => setZoom((z) => [...ZOOMS].reverse().find((x) => x < z) ?? z)} title="Zoom out">
                <ZoomOut size={16} />
              </button>
              <button className="flex-1 text-center text-xs text-muted tabular-nums" onClick={() => setZoom(1)} title="Fit width">
                {Math.round(zoom * 100)}%
              </button>
              <button className="btn-icon" onClick={() => setZoom((z) => ZOOMS.find((x) => x > z) ?? z)} title="Zoom in">
                <ZoomIn size={16} />
              </button>
            </div>
            <MenuSep />
            <MenuItem
              icon={<Scissors size={15} />}
              onClick={fromMore(() => {
                setSnipState(null)
                setSnipMode(true)
              })}
            >
              Snip a picture
            </MenuItem>
            {speechSupported && (
              <MenuItem icon={<Headphones size={15} />} checked={readingBook} onClick={fromMore(() => toggleReadAloud())}>
                {readingBook ? 'Stop reading aloud' : 'Read aloud'}
              </MenuItem>
            )}
            {note && (
              <MenuItem
                icon={<SquarePen size={15} />}
                onClick={fromMore(() => openNotes(note.book_id ? { kind: 'book', id: note.book_id } : folder ? { kind: 'folder', id: folder.id } : { kind: 'all' }, note.id))}
              >
                Edit the note
              </MenuItem>
            )}
            <MenuItem icon={<GraduationCap size={15} />} onClick={fromMore(() => study())}>
              Study
            </MenuItem>
            <MenuItem icon={<CircleHelp size={15} />} onClick={fromMore(() => startGuide('reader'))}>
              Show me around
            </MenuItem>
            <MenuSep />
            {(dark || pages === 'dark') && (
              <MenuItem icon={<SunMoon size={15} />} checked={pages === 'dark'} onClick={fromMore(() => toggleDarkPages())}>
                Dark pages
              </MenuItem>
            )}
            <MenuItem icon={dark ? <Sun size={15} /> : <Moon size={15} />} onClick={fromMore(() => onToggleTheme())}>
              {dark ? 'Light theme' : 'Dark theme'}
            </MenuItem>
            <MenuItem icon={<SettingsIcon size={15} />} onClick={fromMore(() => updates?.available ? openSettings('updates') : onOpenSettings())}>
              {updates?.available ? 'Update available' : 'Settings'}
            </MenuItem>
          </Menu>
        )}
        {speechSupported && !narrow && (
          <button
            className={`btn-icon ${readingBook ? 'active' : ''}`}
            onClick={toggleReadAloud}
            title={readingBook ? 'Stop reading aloud' : `Read the ${note ? 'note' : 'book'} aloud from this page`}
            data-guide="read-aloud"
          >
            <Headphones size={16} />
          </button>
        )}
        {note && !narrow && (
          <button
            className="btn-icon"
            onClick={() => openNotes(note.book_id ? { kind: 'book', id: note.book_id } : folder ? { kind: 'folder', id: folder.id } : { kind: 'all' }, note.id)}
            title="Edit the note"
          >
            <SquarePen size={16} />
          </button>
        )}
        {!narrow && (
          <>
            <button className="btn ml-1 py-1 text-xs" onClick={study} title="Study this course" data-guide="study">
              Study
            </button>
            <Sep />
            <GuideButton size={16} />
            {(dark || pages === 'dark') && (
              <button className={`btn-icon ${pages === 'dark' ? 'active' : ''}`} onClick={toggleDarkPages} title="Dark pages">
                <SunMoon size={16} />
              </button>
            )}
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
          </>
        )}
        <button
          className={`btn-icon ${showPanel ? 'active' : ''}`}
          onClick={() => {
            setShowPanel((s) => !s)
            if (narrow) setShowOutline(false)
          }}
          title={note ? 'Socrates' : 'Socrates, notes and study'}
          data-guide="panel"
        >
          <PanelRight size={17} />
        </button>
        <div className="pointer-events-none absolute inset-x-0 -bottom-px h-0.5" aria-hidden>
          <div className="h-full bg-ribbon/70 transition-[width] duration-300" style={{ width: `${(100 * page) / Math.max(1, pageCount)}%` }} />
        </div>
      </header>

      <div className="relative flex min-h-0 flex-1">
        {outlineOpen && (
          <aside
            className={`flex flex-col border-r border-line bg-surface ${narrow ? 'absolute inset-y-0 left-0 z-30 w-[min(20rem,88vw)] shadow-xl' : 'w-72 shrink-0'}`}
          >
            <div className="flex shrink-0 border-b border-line px-1">
              <TabButton active={sideTab === 'contents'} onClick={() => setSideTab('contents')} label="Contents" small />
              <TabButton
                active={sideTab === 'highlights'}
                onClick={() => setSideTab('highlights')}
                label="Highlights"
                count={highlights.length}
                small
              />
              <TabButton active={sideTab === 'search'} onClick={() => setSideTab('search')} label="Search" small />
            </div>
            <div className="min-h-0 flex-1">
              {sideTab === 'contents' ? (
                note ? (
                  <ChapterList book={book} chapters={chapters} page={page} heading="Headings" onJump={jumpFromOutline} />
                ) : (
                  <ChapterList
                    book={book}
                    chapters={chapters}
                    page={page}
                    onJump={jumpFromOutline}
                    onSummarize={summarizeChapter}
                    onAddRange={async (r) => {
                      const c = await api.addChapter(bookId, r)
                      setChapters((cs) => [...cs, c])
                      summarizeChapter(c)
                    }}
                    onDeleteRange={async (c) => {
                      await api.deleteChapter(bookId, c.id)
                      setChapters((cs) => cs.filter((x) => x.id !== c.id))
                    }}
                  />
                )
              ) : sideTab === 'highlights' ? (
                <HighlightList
                  highlights={highlights}
                  bookTitle={note?.title ?? book.title}
                  chapters={chapters}
                  onJump={(h) => {
                    viewer.current?.showHighlight(h)
                    if (narrow) setShowOutline(false)
                  }}
                  onAddToNotes={
                    note ? undefined : (hs) => addToNotes(highlightsToHtml(hs, book.title), `${hs.length} highlight${hs.length === 1 ? '' : 's'} added to notes`)
                  }
                  onSummary={note ? undefined : openHighlightNotes}
                />
              ) : (
                <SearchPanel
                  bookId={bookId}
                  pages={source}
                  isNote={!!note}
                  folder={folder}
                  initialQuery={options.q}
                  onJump={jumpFromOutline}
                  // In a note, asking about the words searched for asks about the note.
                  onAsk={(scope, q) => (note && scope === 'book' ? ask('ask', page, { question: q }, true) : ask(scope, page, { question: q }))}
                />
              )}
            </div>
          </aside>
        )}

        <main className="relative min-w-0 flex-1" data-guide="page">
          {snipMode && !snipState && (
            <div className="pointer-events-none absolute top-3 left-1/2 z-20 -translate-x-1/2 rounded-full bg-ink px-3.5 py-1.5 text-xs text-paper shadow-lg">
              Click a picture, or drag over a figure, table or equation · Esc to cancel
            </div>
          )}
          <PdfViewer
            ref={viewer}
            url={source.url}
            initialPage={startPage}
            zoom={zoom}
            snipMode={snipMode}
            onPageChange={onPageChange}
            onSelection={onSelected}
            onSnip={onSnip}
            findPicture={findPicture}
            highlights={highlights}
            onHighlightClick={onHighlightHit}
            pageOverlay={
              !note && ((marksOn && book.has_text) || figuresOn || (tablesOn && book.has_text))
                ? (n) => (
                    <>
                      {marksOn && book.has_text && (
                        <QuestionMarks page={n} load={loadQuestions} saved={savedQs} open={qHit?.question ?? null} onOpen={openQuestion} />
                      )}
                      {figuresOn && <FigureMarks page={n} load={loadFigures} onOpen={openFigure} />}
                      {tablesOn && book.has_text && (
                        <FigureMarks page={n} load={loadTables} onOpen={openTable} icon={<Table2 size={11} strokeWidth={2.4} />} name="Table" guide="table-mark" />
                      )}
                    </>
                  )
                : undefined
            }
          >
            {selection && !snipMode && (
              <FloatingBar x={selection.x} y={selection.y < 56 ? selection.bottom + 8 : selection.y - 48}>
                {HIGHLIGHT_COLORS.map((c, i) => (
                  <button
                    key={c.id}
                    className="grid h-8 w-6 place-items-center rounded-md hover:bg-white/15"
                    onClick={() => onSelectionAction('highlight', c.id)}
                    title={`Highlight ${c.label.toLowerCase()} (${c.id === reading.highlightColor() ? 'H or ' : ''}${i + 1})`}
                    aria-label={`Highlight ${c.label.toLowerCase()}`}
                  >
                    <span
                      className={`h-3.5 w-3.5 rounded-full ${c.id === reading.highlightColor() ? 'ring-2 ring-white/85 ring-offset-2 ring-offset-[#1f1b16]' : ''}`}
                      style={{ background: c.css }}
                    />
                  </button>
                ))}
                <span className="mx-0.5 h-5 w-px bg-white/20" />
                <BarButton icon={<Lightbulb size={14} />} label="Explain" onClick={() => onSelectionAction('explain')} />
                <BarButton icon={<Smile size={14} />} label="Simplify" onClick={() => onSelectionAction('simplify')} />
                <BarButton icon={<GraduationCap size={14} />} label="Socratic" onClick={() => onSelectionAction('socratic')} />
                <BarButton icon={<BookA size={14} />} label="Define" onClick={() => onSelectionAction('define')} />
                {!note && <BarButton icon={<Workflow size={14} />} label="Process" onClick={() => onSelectionAction('process')} />}
                <BarButton icon={<MessageCircle size={14} />} label="Ask…" onClick={() => onSelectionAction('ask')} />
                {(!note || speechSupported) && <span className="mx-0.5 h-5 w-px bg-white/20" />}
                {!note && <BarButton icon={<BookmarkPlus size={15} />} title="Add to study as a question" onClick={() => onSelectionAction('study')} />}
                {!note && <BarButton icon={<Quote size={15} />} title="Add as a quote to your notes" onClick={() => onSelectionAction('quote')} />}
                {speechSupported && <BarButton icon={<Volume2 size={15} />} title="Read aloud" onClick={() => onSelectionAction('listen')} />}
              </FloatingBar>
            )}
            {snipState && (
              <SnipPopover
                state={snipState}
                bookTitle={book.title}
                forNotes={!note}
                onAction={onSnipAction}
                onAll={noteAllFigures}
                onHighlight={highlightSnip}
                onCancel={endSnip}
                onDropped={endSnip}
              />
            )}
            {qHit && openQ && !selection && !snipMode && (
              <QuestionPopover
                hit={{ ...qHit, question: openQ }}
                unsaved={qMarks.filter((m) => !m.savedId).length}
                onStudy={() => studyQuestion(openQ)}
                onUnsave={() => unsaveQuestion(openQ)}
                onNote={() => noteQuestion(openQ)}
                onSolve={() => solveQuestion(openQ)}
                onStudyAll={() => studyAllQuestions(openQ.page)}
                onClose={() => setQHit(null)}
              />
            )}
            {hlHit && !selection && !snipMode && (
              <HighlightPopover
                key={hlHit.highlight.id}
                hit={hlHit}
                onColor={(c) => updateHighlight(hlHit.highlight, { color: c })}
                onNote={(note) => updateHighlight(hlHit.highlight, { note })}
                onExplain={() => {
                  const h = hlHit.highlight
                  if (h.kind === 'area') ask('explain', h.page, { snip: { name: h.image.split('/').pop() ?? '', url: h.image, page: h.page } })
                  else ask('explain', h.page, { selection: h.text })
                  setHlHit(null)
                }}
                onNotes={
                  note
                    ? undefined
                    : () => {
                        addToNotes(highlightsToHtml([hlHit.highlight], book.title), 'Highlight added to notes')
                        setHlHit(null)
                      }
                }
                onDelete={() => deleteHighlight(hlHit.highlight)}
                onClose={() => setHlHit(null)}
              />
            )}
          </PdfViewer>
        </main>

        {/* Right panel: Socrates + Notebook (both stay mounted) */}
        <aside
          className={`border-l border-line bg-surface ${showPanel ? 'flex' : 'hidden'} flex-col ${narrow ? 'absolute inset-0 z-30' : wide ? 'notes-wide absolute inset-0 z-20' : 'relative shrink-0'}`}
          style={narrow || wide ? undefined : { width: panelWidth }}
        >
          {!narrow && !wide && (
            <div
              onPointerDown={startResize}
              className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize hover:bg-accent/20"
              title="Drag to resize"
            />
          )}
          <div className="flex shrink-0 border-b border-line px-2">
            <TabButton active={tab === 'socrates' || !!note} onClick={() => setTab('socrates')} label="Socrates" guide="tab-socrates" />
            {!note && <TabButton active={tab === 'notes'} onClick={() => setTab('notes')} label="Notes" dot={notesDot} guide="tab-notes" />}
          </div>
          <div className={`min-h-0 flex-1 ${tab === 'socrates' || note ? 'block' : 'hidden'}`}>
            {note ? (
              <SocratesPanel book={book} folder={folder} note={note} page={page} request={request} onJump={jumpFromPanel} onStudy={study} />
            ) : (
              <SocratesPanel
                book={book}
                folder={folder}
                page={page}
                request={request}
                onJump={jumpFromPanel}
                onAddToNotes={(answer) => setAnswerPreview({ answer, noteId: notes.current?.currentNoteId() ?? null })}
                onSummarize={summarizeHere}
                onStudy={study}
                onFormulaSheet={() => setFormulaSheet(true)}
                onHighlightSummary={openHighlightNotes}
                onProcesses={openProcesses}
              />
            )}
          </div>
          {!note && (
            <div className={`min-h-0 flex-1 ${tab === 'notes' ? 'block' : 'hidden'}`}>
              <NotesPanel
                ref={notes}
                book={book}
                folder={folder}
                place={notePlace}
                suggestedTitle={noteTitle}
                onFormulaSheet={() => setFormulaSheet(true)}
                onHighlightSummary={openHighlightNotes}
                onProcesses={openProcesses}
                wide={wide}
                onWide={narrow ? undefined : () => setNotesWide((w) => !w)}
              />
            </div>
          )}
        </aside>
        {/* The panel's place, kept while it's widened: the page doesn't change size beneath, so it stays where it was. */}
        {wide && <div className="shrink-0" style={{ width: panelWidth }} />}
      </div>

      {summaryFor && (
        <SummaryDialog
          book={book}
          target={summaryFor}
          beforeWrite={flushNotes}
          onClose={() => setSummaryFor(null)}
          onAdded={noteAdded}
          onSummarized={(id) => setChapters((cs) => cs.map((c) => (c.id === id ? { ...c, has_summary: true } : c)))}
        />
      )}

      {formulaSheet && (
        <FormulaSheetDialog
          book={book}
          onClose={() => setFormulaSheet(false)}
          onWritten={refreshNote}
          onOpen={(id) => {
            setFormulaSheet(false)
            setShowPanel(true)
            setTab('notes')
            notes.current?.openNote(id)
          }}
        />
      )}

      {highlightSummary && (
        <HighlightSummaryDialog
          book={book}
          defaultNoteId={highlightSummary.noteId}
          beforeWrite={flushNotes}
          onClose={() => setHighlightSummary(null)}
          onAdded={noteAdded}
        />
      )}

      {processes && (
        <ProcessesDialog
          book={book}
          page={processes.page}
          defaultNoteId={processes.noteId}
          beforeWrite={flushNotes}
          onClose={() => setProcesses(null)}
          onAdded={noteAdded}
        />
      )}

      {answerPreview && (
        <AnswerPreview
          book={book}
          answer={answerPreview.answer}
          defaultNoteId={answerPreview.noteId}
          beforeWrite={flushNotes}
          onClose={() => setAnswerPreview(null)}
          onAdded={noteAdded}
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
    // Inside the part of the book in view (the pages can be wider than it, and scrolled sideways), clear of its
    // scrollbar: not under the side panels. Too wide for it (both panels open), the bar's words go (data-tight).
    const view = (el.closest('main') ?? box).getBoundingClientRect()
    delete el.dataset.tight
    if (el.offsetWidth > view.width - 28) el.dataset.tight = ''
    const half = el.offsetWidth / 2
    const left = box.getBoundingClientRect().left
    const min = view.left - left + half + 8
    const max = view.right - left - half - 20
    el.style.left = `${Math.max(min, Math.min(Math.max(min, max), x))}px`
  }, [x, y])
  return ref
}

function FloatingBar({ x, y, children }: { x: number; y: number; children: ReactNode }) {
  const ref = useKeepInside<HTMLDivElement>(x, y)
  const narrow = useNarrow()
  return (
    <div
      ref={narrow ? undefined : ref}
      className={`group z-30 flex items-center gap-0.5 rounded-lg bg-[#1f1b16] p-1 text-white shadow-xl ring-1 ring-black/20 select-none ${
        narrow ? 'fixed inset-x-2 bottom-2 flex-wrap justify-center' : 'absolute -translate-x-1/2'
      }`}
      style={narrow ? undefined : { left: x, top: y }}
      onMouseDown={(e) => e.preventDefault()}
      onMouseUp={(e) => e.stopPropagation()}
      data-guide="selection-bar"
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
      {icon} {label && <span className="group-data-[tight]:hidden max-md:hidden">{label}</span>}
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
  onNotes?: () => void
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
        {onNotes && (
          <button className="btn flex-1 justify-center py-1 text-xs" onClick={onNotes}>
            <NotebookPen size={13} /> To notes
          </button>
        )}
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
  label,
  count,
  dot,
  small,
  guide,
}: {
  active: boolean
  onClick: () => void
  label: string
  count?: number
  dot?: boolean
  small?: boolean
  guide?: string
}) {
  return (
    <button
      onClick={onClick}
      data-guide={guide}
      className={`relative flex items-center gap-1.5 border-b-2 font-medium whitespace-nowrap transition ${
        small ? 'flex-1 justify-center px-1.5 py-2 text-xs' : 'px-3 py-2.5 text-sm'
      } ${active ? 'border-accent text-ink' : 'border-transparent text-muted hover:text-ink'}`}
    >
      {label}
      {!!count && <span className="text-[0.6875rem] font-normal text-muted tabular-nums">{count}</span>}
      {dot && <span className="absolute top-2 right-1 h-1.5 w-1.5 rounded-full bg-accent" />}
    </button>
  )
}

/** A picture from the book in a note: the picture, then its caption and where it's from. */
function figureHtml(snip: Snip, fig: PageFigure, bookTitle: string) {
  const credit = `${bookTitle}, p. ${snip.page}`
  return `<img src="${snip.url}" alt="${escapeHtml(fig.caption || credit)}"><p><em>${fig.caption ? `${escapeHtml(fig.caption)} · ` : ''}${escapeHtml(credit)}</em></p>`
}

function SnipPopover({
  state,
  bookTitle,
  forNotes,
  onAction,
  onAll,
  onHighlight,
  onCancel,
  onDropped,
}: {
  state: SnipState
  bookTitle: string
  forNotes: boolean // it can go into notes (not when reading a note)
  onAction: (a: SnipAction) => void
  onAll: () => Promise<void>
  onHighlight: (c: HighlightColor) => void
  onCancel: () => void
  onDropped: () => void
}) {
  const { box } = state.region
  const fig = state.figure
  const table = state.table
  const caption = fig?.figure.caption || table?.caption
  const card = useRef<HTMLDivElement>(null)
  const [all, setAll] = useState(false)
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
          <span className="text-xs font-semibold text-muted">
            {table ? table.label || 'Table' : fig ? fig.figure.label || 'Picture' : 'Snip'} · page {state.region.page}
          </span>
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
              draggable={forNotes}
              onDragStart={(e) => {
                if (!forNotes) return
                const alt = `${bookTitle}, p. ${state.region.page}`
                dragToNotes(e, `<img src="${state.snip!.url}" alt="${escapeHtml(alt)}">`, alt)
              }}
              onDragEnd={(e) => e.dataTransfer.dropEffect !== 'none' && onDropped()}
              className={`mb-2.5 max-h-40 w-full rounded border border-line bg-white object-contain ${forNotes ? 'cursor-grab active:cursor-grabbing' : ''}`}
            />
            {caption && <p className="-mt-1 mb-2.5 line-clamp-2 font-serif text-xs text-muted italic">{caption}</p>}
            <div className="mb-2.5 flex items-center gap-1.5">
              <span className="mr-auto flex items-center gap-1.5 text-xs text-muted">
                <Highlighter size={13} /> Highlight
              </span>
              {HIGHLIGHT_COLORS.map((c) => (
                <button
                  key={c.id}
                  className="h-5 w-5 rounded-full ring-1 ring-black/10 transition hover:scale-110"
                  style={{ background: c.css }}
                  onClick={() => onHighlight(c.id)}
                  title={`Highlight in ${c.label.toLowerCase()}`}
                  aria-label={`Highlight in ${c.label.toLowerCase()}`}
                />
              ))}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button className="btn justify-center" onClick={() => onAction('explain')}>
                <Lightbulb size={14} /> Explain
              </button>
              <button className="btn justify-center" onClick={() => onAction('ask')}>
                <MessageCircle size={14} /> Ask…
              </button>
              {forNotes && (
                <button className="btn-primary col-span-2 justify-center" onClick={() => onAction('notes')}>
                  {table ? <Table2 size={14} /> : <NotebookPen size={14} />} Add to notes
                </button>
              )}
              {forNotes && table && (
                <button className="btn justify-center" onClick={() => onAction('picture')}>
                  <ImageIcon size={14} /> As a picture
                </button>
              )}
              {table && (
                <button className={`btn justify-center ${forNotes ? '' : 'col-span-2'}`} onClick={() => onAction('copy')}>
                  <Copy size={14} /> Copy
                </button>
              )}
              {forNotes && fig && fig.all.length > 1 && (
                <button
                  className="btn col-span-2 justify-center"
                  disabled={all}
                  onClick={() => {
                    setAll(true)
                    onAll().finally(() => setAll(false))
                  }}
                >
                  {all ? <Loader2 size={14} className="animate-spin" /> : <NotebookPen size={14} />} Add all {fig.all.length} on this page
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </>
  )
}
