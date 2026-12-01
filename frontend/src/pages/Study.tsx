import {
  ArrowLeft,
  BookA,
  BookOpen,
  Brain,
  Check,
  ChevronDown,
  Folder as FolderIcon,
  GraduationCap,
  Layers,
  ListChecks,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import Menu, { MenuItem } from '../components/Menu'
import Markdown from '../components/Markdown'
import StudySession from '../components/StudySession'
import { useToast } from '../components/Toast'
import { api, type CourseDetail, type CourseRef, type CourseSummary, type CourseType, type GlossaryTerm, type Mastery, type SessionKind, type StudyChapter } from '../lib/api'
import { plural } from '../lib/library'
import { openBook, openFolder, openLibrary, openStudy } from '../lib/route'

/** #/study lists every course; #/study/folder/3 or #/study/book/5 is one course. */
export default function StudyPage({ course }: { course: CourseRef | null }) {
  return course ? <Course key={`${course.kind}-${course.id}`} course={course} /> : <Courses />
}

// --------------------------------------------------------------------------- every course
function Courses() {
  const [courses, setCourses] = useState<CourseSummary[] | null>(null)
  const [types, setTypes] = useState<CourseType[]>([])
  useEffect(() => {
    api.studyCourses().then(setCourses).catch(() => setCourses([]))
    fetch('/api/study/types')
      .then((r) => r.json())
      .then(setTypes)
      .catch(() => undefined)
  }, [])
  useEffect(() => {
    document.title = 'Study · Socrates'
    return () => {
      document.title = 'Socrates'
    }
  }, [])

  return (
    <div className="mx-auto max-w-6xl px-6 pt-8 pb-20">
      <h1 className="font-serif text-3xl tracking-tight">Study</h1>
      {!courses ? (
        <div className="flex justify-center py-24 text-muted">
          <Loader2 className="animate-spin" />
        </div>
      ) : courses.length === 0 ? (
        <div className="mt-8 rounded-2xl border-2 border-dashed border-line px-6 py-14 text-center">
          <div className="font-serif text-2xl">No books yet</div>
          <button className="btn-primary mt-5" onClick={openLibrary}>
            <Plus size={15} /> Add a book
          </button>
        </div>
      ) : (
        <div className="mt-6 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {courses.map((c) => (
            <CourseCard key={`${c.kind}-${c.id}`} c={c} type={types.find((t) => t.id === c.course_type)} />
          ))}
        </div>
      )}
    </div>
  )
}

function CourseCard({ c, type }: { c: CourseSummary; type?: CourseType }) {
  const waiting = c.due + c.practice_due
  const made = c.cards + c.terms + c.questions + c.practice
  return (
    <button
      onClick={() => openStudy(c)}
      className="flex flex-col rounded-2xl border border-line bg-surface p-5 text-left transition duration-200 hover:-translate-y-0.5 hover:shadow-lg"
    >
      <div className="flex items-center gap-2 text-xs text-muted">
        {c.kind === 'folder' ? <FolderIcon size={13} /> : <BookOpen size={13} />}
        {c.kind === 'folder' ? plural(c.books, 'book') : 'Book'}
        {c.chosen && type && <span className="ml-auto rounded-full bg-sunken px-2 py-0.5">{type.label}</span>}
      </div>
      <div className="mt-2 line-clamp-2 font-serif text-xl leading-snug">{c.name}</div>
      <div className="mt-4 flex items-baseline gap-2">
        {made ? (
          waiting ? (
            <>
              <span className="text-3xl font-semibold tabular-nums">{waiting}</span>
              <span className="text-sm text-muted">to review</span>
            </>
          ) : (
            <span className="flex items-center gap-1.5 text-sm text-muted">
              <Check size={15} className="text-accent" /> All caught up
            </span>
          )
        ) : (
          <span className="text-sm text-muted">No study sets yet</span>
        )}
      </div>
      <MasteryBar m={c.mastery} className="mt-4" />
    </button>
  )
}

function MasteryBar({ m, className = '', legend }: { m: Mastery; className?: string; legend?: boolean }) {
  const total = m.new + m.learning + m.mastered
  const parts = [
    { key: 'mastered', n: m.mastered, cls: 'bg-accent', label: 'Mastered' },
    { key: 'learning', n: m.learning, cls: 'bg-accent/45', label: 'Learning' },
    { key: 'new', n: m.new, cls: 'bg-line', label: 'New' },
  ]
  return (
    <div className={className}>
      <div className="flex h-2 gap-0.5 overflow-hidden rounded-full bg-sunken" role="img" aria-label={parts.map((p) => `${p.label} ${p.n}`).join(', ')}>
        {total > 0 && parts.map((p) => p.n > 0 && <div key={p.key} className={p.cls} style={{ width: `${(100 * p.n) / total}%` }} />)}
      </div>
      {legend && (
        <div className="mt-2 flex gap-4 text-xs text-muted">
          {parts.map((p) => (
            <span key={p.key} className="flex items-center gap-1.5">
              <span className={`h-2 w-2 rounded-full ${p.cls}`} /> {p.label} <span className="text-ink tabular-nums">{p.n}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

// --------------------------------------------------------------------------- one course
interface Running {
  kind: SessionKind
  chapterId?: number
  title: string
}

function Course({ course }: { course: CourseRef }) {
  const toast = useToast()
  const [c, setC] = useState<CourseDetail | null>(null)
  const [running, setRunning] = useState<Running | null>(null)
  const [glossary, setGlossary] = useState(false)
  const [typeMenu, setTypeMenu] = useState<HTMLElement | null>(null)

  const load = useCallback(() => {
    api
      .studyCourse(course)
      .then(setC)
      .catch((e: Error) => toast(e.message, 'error'))
  }, [course, toast])
  useEffect(load, [load])

  // A book in a folder is studied with its folder: show the folder's address.
  useEffect(() => {
    if (c && (c.kind !== course.kind || c.id !== course.id)) window.history.replaceState(null, '', `#/study/${c.kind}/${c.id}`)
  }, [c, course])

  useEffect(() => {
    if (c) document.title = `Study · ${c.name} · Socrates`
    return () => {
      document.title = 'Socrates'
    }
  }, [c])

  const setType = async (id: string) => {
    setTypeMenu(null)
    try {
      setC(await api.setCourseType(course, id))
    } catch (e) {
      toast((e as Error).message, 'error')
    }
  }

  if (!c)
    return (
      <div className="flex justify-center py-24 text-muted">
        <Loader2 className="animate-spin" />
      </div>
    )

  const type = c.types.find((t) => t.id === c.course_type) ?? c.types[0]
  const ref: CourseRef = { kind: c.kind, id: c.id }
  const sessionCards = Math.min(c.due, 15)
  const sessionPractice = Math.min(c.practice_due, 2)
  const sessionQuiz = Math.min(c.questions, 4)
  const sessionSize = sessionCards + sessionPractice + sessionQuiz
  const made = c.cards + c.terms + c.questions + c.practice > 0

  return (
    <div className="mx-auto max-w-5xl px-6 pt-6 pb-20">
      <div className="flex items-center gap-4 text-sm text-muted">
        <button onClick={() => openStudy()} className="inline-flex items-center gap-1.5 hover:text-ink">
          <ArrowLeft size={15} /> Study
        </button>
        <button onClick={() => (c.kind === 'folder' ? openFolder(c.id) : openBook(c.id))} className="inline-flex items-center gap-1.5 hover:text-ink">
          {c.kind === 'folder' ? <FolderIcon size={14} /> : <BookOpen size={14} />} {c.kind === 'folder' ? 'Open folder' : 'Open book'}
        </button>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className="min-w-0 font-serif text-3xl leading-tight tracking-tight break-words">{c.name}</h1>
        {c.chosen && (
          <button className="chip gap-1" onClick={(e) => setTypeMenu(e.currentTarget)} aria-haspopup="menu">
            <GraduationCap size={13} /> {type.label} <ChevronDown size={13} />
          </button>
        )}
      </div>

      {!c.chosen && <TypePicker types={c.types} onPick={setType} />}

      {/* Today */}
      <section className="mt-6 grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex flex-col justify-between gap-6 rounded-2xl bg-ink p-7 text-paper">
          <div>
            <div className="text-xs font-semibold tracking-wider uppercase opacity-70">Today</div>
            {sessionSize > 0 ? (
              <div className="mt-2 font-serif text-3xl leading-tight">
                {[
                  sessionCards ? plural(sessionCards, 'card') : '',
                  sessionQuiz ? plural(sessionQuiz, 'question') : '',
                  sessionPractice ? `${sessionPractice} ${type.practice.toLowerCase()}` : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            ) : (
              <div className="mt-2 font-serif text-3xl leading-tight">{made ? 'All caught up' : 'No study sets yet'}</div>
            )}
          </div>
          <div>
            <button
              className="inline-flex items-center gap-2 rounded-xl bg-paper px-5 py-3 font-medium text-ink transition hover:opacity-90 disabled:opacity-50"
              onClick={() => setRunning({ kind: 'mixed', title: `${c.name} · Session` })}
              disabled={sessionSize === 0}
            >
              <Play size={16} /> Start session
            </button>
          </div>
        </div>
        <div className="rounded-2xl border border-line bg-surface p-5">
          <div className="text-xs font-semibold tracking-wider text-muted uppercase">Mastery</div>
          <div className="mt-2 flex items-baseline gap-1.5">
            <span className="text-3xl font-semibold tabular-nums">{c.cards + c.terms ? Math.round((100 * c.mastery.mastered) / (c.cards + c.terms)) : 0}</span>
            <span className="text-muted">%</span>
          </div>
          <MasteryBar m={c.mastery} legend className="mt-3" />
          <div className="mt-4 border-t border-line pt-3 text-sm text-muted">
            Quiz average <span className="font-medium text-ink">{c.quiz_average != null ? `${c.quiz_average}%` : '–'}</span>
          </div>
        </div>
      </section>

      {/* Ways to study */}
      <section className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <ModeTile icon={<Layers size={18} />} label="Flashcards" value={c.due} sub={`${plural(c.cards + c.terms, 'card')}`} disabled={!c.due} onClick={() => setRunning({ kind: 'cards', title: `${c.name} · Flashcards` })} />
        <ModeTile icon={<ListChecks size={18} />} label="Quiz" value={c.questions} sub="questions" disabled={!c.questions} onClick={() => setRunning({ kind: 'quiz', title: `${c.name} · Quiz` })} />
        <ModeTile icon={<Brain size={18} />} label={type.practice} value={c.practice} sub={c.practice_due ? `${c.practice_due} due` : 'tasks'} disabled={!c.practice} onClick={() => setRunning({ kind: 'practice', title: `${c.name} · ${type.practice}` })} />
        <ModeTile icon={<BookA size={18} />} label="Glossary" value={c.terms} sub="terms" disabled={!c.terms} onClick={() => setGlossary(true)} />
      </section>

      {/* What's been made */}
      <section className="mt-12">
        <h2 className="font-serif text-2xl tracking-tight">Chapters</h2>
        <div className="mt-4 space-y-6">
          {c.materials.map((b) => (
            <BookMaterials key={b.id} book={b} practiceLabel={type.practice} single={c.materials.length === 1} onChanged={load} onQuiz={(ch) => setRunning({ kind: 'quiz', chapterId: ch.id, title: `${ch.title} · Quiz` })} />
          ))}
        </div>
      </section>

      {typeMenu && (
        <Menu anchor={typeMenu} onClose={() => setTypeMenu(null)} width={260}>
          {c.types.map((t) => (
            <MenuItem key={t.id} checked={t.id === c.course_type} onClick={() => setType(t.id)}>
              {t.label}
            </MenuItem>
          ))}
        </Menu>
      )}
      {running && (
        <StudySession
          course={ref}
          kind={running.kind}
          chapterId={running.chapterId}
          title={running.title}
          onClose={(changed) => {
            setRunning(null)
            if (changed) load()
          }}
        />
      )}
      {glossary && <Glossary books={c.materials} onClose={() => setGlossary(false)} />}
    </div>
  )
}

function TypePicker({ types, onPick }: { types: CourseType[]; onPick: (id: string) => void }) {
  return (
    <section className="mt-5 rounded-2xl border border-accent/30 bg-accent-soft/40 p-5">
      <h2 className="font-medium">What kind of course is this?</h2>
      <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {types.map((t) => (
          <button key={t.id} onClick={() => onPick(t.id)} className="rounded-xl border border-line bg-surface px-4 py-3 text-left transition hover:border-accent">
            <span className="block font-medium">{t.label}</span>
            <span className="block text-xs text-muted">{t.practice}</span>
          </button>
        ))}
      </div>
    </section>
  )
}

function ModeTile({ icon, label, value, sub, disabled, onClick }: { icon: ReactNode; label: string; value: number; sub: string; disabled: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className="group rounded-2xl border border-line bg-surface p-4 text-left transition hover:-translate-y-0.5 hover:border-accent hover:shadow-md disabled:pointer-events-none disabled:opacity-55"
    >
      <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent-soft text-accent">{icon}</span>
      <div className="mt-3 truncate text-sm font-medium">{label}</div>
      <div className="flex items-baseline gap-1.5">
        <span className="text-2xl font-semibold tabular-nums">{value}</span>
        <span className="truncate text-xs text-muted">{sub}</span>
      </div>
    </button>
  )
}

function BookMaterials({
  book,
  practiceLabel,
  single,
  onChanged,
  onQuiz,
}: {
  book: CourseDetail['materials'][number]
  practiceLabel: string
  single: boolean
  onChanged: () => void
  onQuiz: (ch: StudyChapter) => void
}) {
  const toast = useToast()
  const [busy, setBusy] = useState<number | null>(null)
  const [adding, setAdding] = useState(false)

  const make = async (ch: StudyChapter) => {
    const has = ch.cards + ch.terms + ch.questions + ch.practice > 0
    if (has && !confirm(`Make a new study set for “${ch.title}”? Its cards start over.`)) return
    setBusy(ch.id)
    try {
      const r = await api.makeStudySet(book.id, ch.id)
      if (r.note) toast(r.note)
      onChanged()
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-surface">
      {!single && (
        <div className="flex items-center gap-2 border-b border-line px-5 py-3">
          <BookOpen size={15} className="text-muted" />
          <button className="min-w-0 truncate font-serif text-lg hover:underline" onClick={() => openBook(book.id)}>
            {book.title}
          </button>
        </div>
      )}
      <ul className="divide-y divide-line">
        {book.chapters.map((ch) => {
          const has = ch.cards + ch.terms + ch.questions + ch.practice > 0
          return (
            <li key={ch.id} className="flex items-center gap-3 px-5 py-3">
              <div className="min-w-0 flex-1" style={{ paddingLeft: !ch.manual && ch.level > 1 ? 16 : 0 }}>
                <div className="truncate text-sm font-medium">{ch.title}</div>
                <div className="truncate text-xs text-muted">
                  {[
                    `pp. ${ch.start_page}–${ch.end_page}`,
                    has ? `${plural(ch.cards + ch.terms, 'card')} · ${plural(ch.questions, 'question')} · ${ch.practice} ${practiceLabel.toLowerCase()}` : '',
                    ch.best != null ? `best ${ch.best}%` : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </div>
              {ch.due > 0 && <span className="shrink-0 rounded-full bg-accent px-2 py-0.5 text-[0.6875rem] font-semibold text-accent-ink">{ch.due} due</span>}
              {ch.questions > 0 && (
                <button className="btn shrink-0 py-1 text-xs" onClick={() => onQuiz(ch)}>
                  Quiz
                </button>
              )}
              <button className={`${has ? 'btn' : 'btn-primary'} shrink-0 py-1 text-xs`} onClick={() => make(ch)} disabled={busy !== null}>
                {busy === ch.id ? <Loader2 size={13} className="animate-spin" /> : has ? <RefreshCw size={13} /> : <Plus size={13} />}
                {busy === ch.id ? 'Making…' : has ? 'Remake' : 'Make set'}
              </button>
            </li>
          )
        })}
        {book.chapters.length === 0 && !adding && (
          <li className="flex items-center gap-3 px-5 py-3 text-sm text-muted">
            No chapters
            <button className="btn ml-auto py-1 text-xs" onClick={() => setAdding(true)}>
              <Plus size={13} /> Add pages
            </button>
          </li>
        )}
        {adding ? (
          <AddRange
            book={book}
            onDone={() => {
              setAdding(false)
              onChanged()
            }}
            onCancel={() => setAdding(false)}
          />
        ) : (
          book.chapters.length > 0 && (
            <li className="px-5 py-2">
              <button className="inline-flex items-center gap-1 text-xs text-muted hover:text-ink" onClick={() => setAdding(true)}>
                <Plus size={12} /> Add pages
              </button>
            </li>
          )
        )}
      </ul>
    </div>
  )
}

function AddRange({ book, onDone, onCancel }: { book: { id: number; page_count: number }; onDone: () => void; onCancel: () => void }) {
  const toast = useToast()
  const [title, setTitle] = useState('')
  const [from, setFrom] = useState(1)
  const [to, setTo] = useState(Math.min(book.page_count, 10))
  return (
    <li className="px-5 py-3">
      <form
        className="flex flex-wrap items-center gap-2 text-sm"
        onSubmit={async (e) => {
          e.preventDefault()
          try {
            await api.addChapter(book.id, { title: title.trim() || `Pages ${from}–${to}`, start_page: Math.min(from, to), end_page: Math.max(from, to) })
            onDone()
          } catch (err) {
            toast((err as Error).message, 'error')
          }
        }}
      >
        <input className="input w-48 py-1.5" placeholder="Name" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
        <span className="text-muted">pp.</span>
        <input className="input w-16 px-2 py-1.5" type="number" min={1} max={book.page_count} value={from} onChange={(e) => setFrom(+e.target.value)} />
        <span className="text-muted">to</span>
        <input className="input w-16 px-2 py-1.5" type="number" min={1} max={book.page_count} value={to} onChange={(e) => setTo(+e.target.value)} />
        <button className="btn-primary py-1.5 text-xs" type="submit">
          Add
        </button>
        <button className="btn-icon h-8 w-8" type="button" onClick={onCancel} aria-label="Cancel">
          <X size={14} />
        </button>
      </form>
    </li>
  )
}

function Glossary({ books, onClose }: { books: { id: number; title: string }[]; onClose: () => void }) {
  const [terms, setTerms] = useState<(GlossaryTerm & { book_id: number; book: string })[] | null>(null)
  const [q, setQ] = useState('')
  useEffect(() => {
    Promise.all(books.map((b) => api.glossary(b.id).then((ts) => ts.map((t) => ({ ...t, book_id: b.id, book: b.title })))))
      .then((all) => setTerms(all.flat().sort((a, b) => a.term.localeCompare(b.term))))
      .catch(() => setTerms([]))
  }, [books])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase()
    return (terms ?? []).filter((t) => !s || t.term.toLowerCase().includes(s) || t.definition.toLowerCase().includes(s))
  }, [terms, q])

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-paper" role="dialog" aria-label="Glossary">
      <header className="flex h-14 shrink-0 items-center gap-4 border-b border-line bg-surface px-4">
        <button className="btn-icon" onClick={onClose} title="Close (Esc)" aria-label="Close">
          <X size={18} />
        </button>
        <div className="text-sm font-medium">Glossary</div>
        <div className="relative ml-auto w-full max-w-xs">
          <Search size={14} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
          <input className="input py-1.5 pl-8" placeholder="Find a term" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        </div>
      </header>
      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-6 py-8">
          {!terms ? (
            <div className="flex justify-center py-24 text-muted">
              <Loader2 className="animate-spin" />
            </div>
          ) : shown.length === 0 ? (
            <p className="py-16 text-center text-muted">No terms match.</p>
          ) : (
            <dl className="divide-y divide-line">
              {shown.map((t) => (
                <div key={t.id} className="py-4">
                  <dt className="flex items-baseline gap-2">
                    <span className="font-serif text-lg">{t.term}</span>
                    {t.page && (
                      <button className="text-xs text-accent hover:underline" onClick={() => openBook(t.book_id, { page: t.page! })}>
                        {books.length > 1 ? `${t.book}, ` : ''}p. {t.page}
                      </button>
                    )}
                  </dt>
                  <dd className="mt-1 text-[0.9375rem] text-ink/85">
                    <Markdown text={t.definition} />
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      </main>
    </div>
  )
}
