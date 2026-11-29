import { ArrowLeft, BookA, Check, CircleHelp, Layers, Loader2, MoreHorizontal, NotebookPen, RotateCcw, Search, Sparkles, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { api, type Book, type Chapter, type GlossaryTerm, type QuizQuestion, type StudyCard, type StudyChapter, type StudyOverview } from '../lib/api'
import { escapeHtml, markdownToHtml } from '../lib/markdown'
import Markdown from './Markdown'
import { useToast } from './Toast'

type View = { name: 'home' } | { name: 'review' } | { name: 'quiz'; chapter: Chapter } | { name: 'glossary' }

/**
 * Flashcards (spaced repetition), quizzes and a glossary. Making a chapter's set is one AI request;
 * everything else is free and works offline.
 */
export default function StudyPanel({
  book,
  chapters,
  active,
  onJump,
  onAddToNotes,
  onNeedKey,
  onDueChange,
}: {
  book: Book
  chapters: Chapter[]
  active: boolean
  onJump: (page: number) => void
  onAddToNotes: (html: string, message?: string) => void
  onNeedKey: () => void
  onDueChange: (due: number) => void
}) {
  const [view, setView] = useState<View>({ name: 'home' })
  const [overview, setOverview] = useState<StudyOverview | null>(null)

  const refresh = useCallback(() => {
    api.study(book.id).then((o) => {
      setOverview(o)
      onDueChange(o.due)
    })
  }, [book.id, onDueChange])

  useEffect(refresh, [refresh])
  useEffect(() => {
    if (active && view.name === 'home') refresh()
  }, [active, view.name, refresh])

  const home = () => setView({ name: 'home' })
  if (view.name === 'review') return <Review bookId={book.id} active={active} onJump={onJump} onExit={home} />
  if (view.name === 'quiz') return <Quiz bookId={book.id} chapter={view.chapter} onJump={onJump} onExit={home} />
  if (view.name === 'glossary') return <Glossary book={book} onJump={onJump} onAddToNotes={onAddToNotes} onExit={home} />
  return <Home book={book} chapters={chapters} overview={overview} onRefresh={refresh} onView={setView} onNeedKey={onNeedKey} />
}

// --------------------------------------------------------------------------- home
/** Chapters worth making sets for: the outline's top two levels, plus the student's own ranges. */
function studyChapters(chapters: Chapter[]) {
  const outline = chapters.filter((c) => !c.manual)
  const min = outline.reduce((m, c) => Math.min(m, c.level), 9)
  return [...chapters.filter((c) => c.manual), ...outline.filter((c) => c.level <= min + 1)].map((c) => ({ c, indent: !c.manual && c.level > min }))
}

function Home({
  book,
  chapters,
  overview,
  onRefresh,
  onView,
  onNeedKey,
}: {
  book: Book
  chapters: Chapter[]
  overview: StudyOverview | null
  onRefresh: () => void
  onView: (v: View) => void
  onNeedKey: () => void
}) {
  const toast = useToast()
  const [making, setMaking] = useState<number | null>(null)
  const byChapter = useMemo(() => new Map((overview?.chapters ?? []).map((s) => [s.chapter_id, s])), [overview])
  const list = useMemo(() => studyChapters(chapters), [chapters])
  const terms = overview?.chapters.reduce((n, s) => n + s.terms, 0) ?? 0

  const make = async (c: Chapter, existing?: StudyChapter) => {
    if (existing && (existing.cards || existing.questions) && !confirm(`Make a new study set for “${c.title}”? The current cards and their review history will be replaced.`)) return
    setMaking(c.id)
    try {
      const r = await api.makeStudySet(book.id, c.id)
      if (r.note) toast(r.note)
      toast(`Made ${r.cards} flashcards, ${r.questions} quiz questions and ${r.terms} glossary terms`)
      onRefresh()
    } catch (e) {
      const msg = (e as Error).message
      toast(msg, 'error')
      if (msg.includes('API key')) onNeedKey()
    } finally {
      setMaking(null)
    }
  }

  const remove = async (c: Chapter) => {
    if (!confirm(`Delete the study set for “${c.title}”?`)) return
    await api.deleteStudySet(book.id, c.id)
    onRefresh()
  }

  return (
    <div className="h-full overflow-y-auto px-4 py-4">
      <div className="grid grid-cols-2 gap-2">
        <button
          className="rounded-lg border border-line bg-paper p-3 text-left transition hover:border-accent disabled:cursor-not-allowed disabled:opacity-60"
          onClick={() => onView({ name: 'review' })}
          disabled={!overview?.due}
        >
          <Layers size={16} className="mb-1.5 text-accent" />
          <div className="text-2xl font-semibold tabular-nums">{overview?.due ?? '–'}</div>
          <div className="text-xs text-muted">{overview?.due ? 'cards to review now' : overview?.cards ? 'all caught up' : 'flashcards'}</div>
        </button>
        <button
          className="rounded-lg border border-line bg-paper p-3 text-left transition hover:border-accent disabled:cursor-not-allowed disabled:opacity-60"
          onClick={() => onView({ name: 'glossary' })}
          disabled={!terms}
        >
          <BookA size={16} className="mb-1.5 text-accent" />
          <div className="text-2xl font-semibold tabular-nums">{overview ? terms : '–'}</div>
          <div className="text-xs text-muted">glossary terms</div>
        </button>
      </div>

      <h3 className="mt-5 mb-1 text-xs font-semibold tracking-wider text-muted uppercase">Study sets by chapter</h3>
      <p className="mb-2 text-xs text-muted">
        One AI request per chapter makes flashcards, a quiz and its key terms. Reviewing and quizzing are free.
      </p>
      {list.length === 0 && (
        <p className="rounded-md border border-line p-3 text-sm text-muted">
          This book has no chapters. Add a page range under <strong className="text-ink">Contents → ＋</strong>, then make a set for it here.
        </p>
      )}
      <ul className="space-y-1">
        {list.map(({ c, indent }) => {
          const s = byChapter.get(c.id)
          const has = !!s && (s.cards > 0 || s.questions > 0 || s.terms > 0)
          return (
            <li key={c.id} className={`rounded-md border border-line p-2.5 ${indent ? 'ml-4' : ''}`}>
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <div className="line-clamp-2 text-sm font-medium">{c.title}</div>
                  <div className="text-[11px] text-muted">
                    pp. {c.start_page}–{c.end_page}
                    {has && ` · ${s.cards} cards · ${s.questions} questions · ${s.terms} terms`}
                    {s?.best != null && ` · best ${s.best}%`}
                  </div>
                </div>
                {has && <ChapterMenu onRemake={() => make(c, s)} onDelete={() => remove(c)} />}
              </div>
              <div className="mt-2 flex gap-1.5">
                {has ? (
                  <>
                    <button className="btn flex-1 justify-center py-1 text-xs" onClick={() => onView({ name: 'quiz', chapter: c })} disabled={!s.questions}>
                      <CircleHelp size={13} /> Take the quiz
                    </button>
                    {s.due > 0 && (
                      <button className="btn flex-1 justify-center py-1 text-xs" onClick={() => onView({ name: 'review' })}>
                        <Layers size={13} /> {s.due} due
                      </button>
                    )}
                  </>
                ) : (
                  <button className="btn flex-1 justify-center py-1 text-xs" onClick={() => make(c)} disabled={making !== null}>
                    {making === c.id ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
                    {making === c.id ? 'Reading the chapter…' : 'Make study set'}
                  </button>
                )}
              </div>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function ChapterMenu({ onRemake, onDelete }: { onRemake: () => void; onDelete: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="relative">
      <button className="btn-icon h-6 w-6" onClick={() => setOpen((o) => !o)} aria-label="More">
        <MoreHorizontal size={14} />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-20" onClick={() => setOpen(false)} />
          <div className="absolute right-0 z-30 mt-1 w-44 overflow-hidden rounded-lg border border-line bg-surface py-1 shadow-xl">
            <MenuItem
              onClick={() => {
                setOpen(false)
                onRemake()
              }}
            >
              Make a new set
            </MenuItem>
            <MenuItem
              onClick={() => {
                setOpen(false)
                onDelete()
              }}
            >
              Delete this set
            </MenuItem>
          </div>
        </>
      )}
    </div>
  )
}

const MenuItem = ({ onClick, children }: { onClick: () => void; children: ReactNode }) => (
  <button className="block w-full px-3 py-1.5 text-left text-sm hover:bg-sunken" onClick={onClick}>
    {children}
  </button>
)

function Header({ title, onExit, right }: { title: string; onExit: () => void; right?: ReactNode }) {
  return (
    <div className="flex items-center gap-2 border-b border-line px-3 py-2">
      <button className="btn-icon h-7 w-7" onClick={onExit} aria-label="Back">
        <ArrowLeft size={15} />
      </button>
      <span className="min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
      {right}
    </div>
  )
}

const PageLink = ({ page, onJump }: { page: number | null; onJump: (p: number) => void }) =>
  page ? (
    <button className="text-xs text-accent underline-offset-2 hover:underline" onClick={() => onJump(page)}>
      p. {page}
    </button>
  ) : null

// --------------------------------------------------------------------------- flashcard review
const GRADES = [
  { label: 'Again', key: '1', cls: 'text-danger' },
  { label: 'Hard', key: '2', cls: '' },
  { label: 'Good', key: '3', cls: 'text-accent' },
  { label: 'Easy', key: '4', cls: '' },
]

function Review({ bookId, active, onJump, onExit }: { bookId: number; active: boolean; onJump: (p: number) => void; onExit: () => void }) {
  const toast = useToast()
  const [queue, setQueue] = useState<StudyCard[] | null>(null)
  const [shown, setShown] = useState(false)
  const [done, setDone] = useState(0)

  useEffect(() => {
    api.dueCards(bookId).then(setQueue)
  }, [bookId])

  const card = queue?.[0]
  const grade = useCallback(
    async (g: number) => {
      if (!card) return
      try {
        await api.reviewCard(card.id, g)
      } catch (e) {
        toast((e as Error).message, 'error')
        return
      }
      setShown(false)
      setDone((n) => n + 1)
      // "Again" comes back at the end of this session too.
      setQueue((q) => (q ? [...q.slice(1), ...(g === 0 ? [card] : [])] : q))
    },
    [card, toast],
  )

  useEffect(() => {
    if (!active || !card) return
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest?.('input, textarea, [contenteditable="true"]')) return
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault()
        setShown(true)
      } else if (shown && ['1', '2', '3', '4'].includes(e.key)) {
        e.preventDefault()
        grade(Number(e.key) - 1)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, card, shown, grade])

  if (!queue)
    return (
      <div className="flex h-full items-center justify-center text-muted">
        <Loader2 className="animate-spin" size={18} />
      </div>
    )

  return (
    <div className="flex h-full flex-col">
      <Header title="Flashcards" onExit={onExit} right={<span className="text-xs text-muted tabular-nums">{queue.length} left</span>} />
      {!card ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
          <Check size={28} className="text-accent" />
          <div className="font-serif text-lg">All done for now</div>
          <p className="text-sm text-muted">
            You reviewed {done} card{done === 1 ? '' : 's'}. Each one comes back just before you'd forget it.
          </p>
          <button className="btn mt-2" onClick={onExit}>
            Back to study
          </button>
        </div>
      ) : (
        <>
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            <div className="mb-2 flex items-center gap-2 text-[11px] font-semibold tracking-wider text-muted uppercase">
              {card.kind === 'term' ? 'Term: what does it mean?' : 'Question'}
              <span className="ml-auto font-normal tracking-normal normal-case">
                <PageLink page={card.page} onJump={onJump} />
              </span>
            </div>
            <div className="rounded-lg border border-line bg-paper p-4 text-[15px]">
              <Markdown text={card.front} />
            </div>
            {shown && (
              <div className="mt-3 rounded-lg border border-accent/30 bg-accent-soft/50 p-4 text-[15px]">
                <Markdown text={card.back} />
              </div>
            )}
          </div>
          <div className="border-t border-line p-3">
            {!shown ? (
              <button className="btn-primary w-full justify-center py-2" onClick={() => setShown(true)}>
                Show answer <kbd className="ml-1 rounded bg-white/20 px-1 text-[10px]">Space</kbd>
              </button>
            ) : (
              <div className="grid grid-cols-4 gap-1.5">
                {GRADES.map((g, i) => (
                  <button key={g.label} className={`btn flex-col gap-0 py-1.5 ${g.cls}`} onClick={() => grade(i)} title={`Press ${g.key}`}>
                    <span className="text-sm">{g.label}</span>
                    <span className="text-[11px] font-normal text-muted">{card.previews[i]}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}

// --------------------------------------------------------------------------- quiz
function shuffled<T>(items: T[]): T[] {
  const a = [...items]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

interface Shown {
  q: QuizQuestion
  order: number[] // options in display order (indexes into q.options)
}

function Quiz({ bookId, chapter, onJump, onExit }: { bookId: number; chapter: Chapter; onJump: (p: number) => void; onExit: () => void }) {
  const [items, setItems] = useState<Shown[] | null>(null)
  const [i, setI] = useState(0)
  const [picked, setPicked] = useState<number | null>(null)
  const [score, setScore] = useState(0)
  const [wrong, setWrong] = useState<QuizQuestion[]>([])

  const start = useCallback((qs: QuizQuestion[]) => {
    setItems(shuffled(qs).map((q) => ({ q, order: shuffled(q.options.map((_o, k) => k)) })))
    setI(0)
    setPicked(null)
    setScore(0)
    setWrong([])
  }, [])

  useEffect(() => {
    api.quiz(bookId, chapter.id).then(start)
  }, [bookId, chapter.id, start])

  if (!items)
    return (
      <div className="flex h-full items-center justify-center text-muted">
        <Loader2 className="animate-spin" size={18} />
      </div>
    )

  const finished = i >= items.length
  const cur = items[i]

  const pick = (k: number) => {
    if (picked !== null || !cur) return
    setPicked(k)
    if (k === cur.q.answer) setScore((s) => s + 1)
    else setWrong((w) => [...w, cur.q])
  }
  const next = () => {
    setPicked(null)
    const n = i + 1
    setI(n)
    if (n >= items.length) api.saveQuizAttempt(bookId, { chapter_id: chapter.id, score, total: items.length }).catch(() => {})
  }

  return (
    <div className="flex h-full flex-col">
      <Header
        title={`Quiz: ${chapter.title}`}
        onExit={onExit}
        right={!finished && <span className="text-xs text-muted tabular-nums">{i + 1} / {items.length}</span>}
      />
      {finished ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
          <div className="font-serif text-4xl tabular-nums">{Math.round((100 * score) / items.length)}%</div>
          <p className="text-sm text-muted">
            {score} of {items.length} right.{' '}
            {score === items.length ? 'Perfect.' : wrong.length ? 'Go over the ones you missed, then try again.' : ''}
          </p>
          <div className="mt-2 flex gap-2">
            {wrong.length > 0 && (
              <button className="btn" onClick={() => start(wrong)}>
                <RotateCcw size={14} /> Retry the {wrong.length} I missed
              </button>
            )}
            <button className="btn" onClick={onExit}>
              Back to study
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            <div className="mb-3 text-[15px] font-medium">
              <Markdown text={cur.q.question} />
            </div>
            <div className="space-y-1.5">
              {cur.order.map((k) => {
                const isAnswer = k === cur.q.answer
                const state = picked === null ? '' : isAnswer ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-950/40' : k === picked ? 'border-danger bg-danger/10' : 'opacity-60'
                return (
                  <button
                    key={k}
                    className={`flex w-full items-start gap-2 rounded-md border border-line p-2.5 text-left text-sm transition ${picked === null ? 'hover:border-accent hover:bg-sunken' : ''} ${state}`}
                    onClick={() => pick(k)}
                    disabled={picked !== null}
                  >
                    <span className="min-w-0 flex-1">
                      <Markdown text={cur.q.options[k]} />
                    </span>
                    {picked !== null && isAnswer && <Check size={15} className="mt-0.5 shrink-0 text-emerald-600" />}
                    {picked === k && !isAnswer && <X size={15} className="mt-0.5 shrink-0 text-danger" />}
                  </button>
                )
              })}
            </div>
            {picked !== null && (cur.q.explanation || cur.q.page) && (
              <div className="mt-3 rounded-md bg-sunken p-3 text-sm">
                {cur.q.explanation && <Markdown text={cur.q.explanation} />}
                <PageLink page={cur.q.page} onJump={onJump} />
              </div>
            )}
          </div>
          <div className="border-t border-line p-3">
            <button className="btn-primary w-full justify-center py-2" onClick={next} disabled={picked === null}>
              {i + 1 < items.length ? 'Next question' : 'See my score'}
            </button>
          </div>
        </>
      )}
    </div>
  )
}

// --------------------------------------------------------------------------- glossary
function Glossary({
  book,
  onJump,
  onAddToNotes,
  onExit,
}: {
  book: Book
  onJump: (p: number) => void
  onAddToNotes: (html: string, message?: string) => void
  onExit: () => void
}) {
  const [terms, setTerms] = useState<GlossaryTerm[] | null>(null)
  const [q, setQ] = useState('')
  useEffect(() => {
    api.glossary(book.id).then(setTerms)
  }, [book.id])

  const shown = (terms ?? []).filter((t) => !q.trim() || `${t.term} ${t.definition}`.toLowerCase().includes(q.trim().toLowerCase()))
  const toNotes = () =>
    onAddToNotes(
      `<h2>Glossary: ${escapeHtml(book.title)}</h2>` +
        shown.map((t) => markdownToHtml(`**${t.term}**: ${t.definition}${t.page ? ` (p. ${t.page})` : ''}`)).join(''),
      `${shown.length} terms added to notes`,
    )

  return (
    <div className="flex h-full flex-col">
      <Header
        title="Glossary"
        onExit={onExit}
        right={
          <button className="btn-icon h-7 w-7" onClick={toNotes} disabled={!shown.length} title="Add these terms to your notes">
            <NotebookPen size={14} />
          </button>
        }
      />
      <div className="px-3 pt-3 pb-2">
        <div className="relative">
          <Search size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted" />
          <input className="input py-1.5 pl-8" placeholder="Find a term" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>
      <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto px-4 pb-4">
        {terms === null && <Loader2 className="mx-auto animate-spin text-muted" size={18} />}
        {shown.map((t) => (
          <li key={t.id} className="border-b border-line pb-2 last:border-0">
            <div className="flex items-baseline gap-2">
              <span className="font-serif text-[15px] font-semibold">{t.term}</span>
              <span className="ml-auto">
                <PageLink page={t.page} onJump={onJump} />
              </span>
            </div>
            <div className="text-sm text-ink/85">
              <Markdown text={t.definition} />
            </div>
          </li>
        ))}
        {terms && !shown.length && <p className="text-sm text-muted">No terms match.</p>}
      </ul>
    </div>
  )
}
