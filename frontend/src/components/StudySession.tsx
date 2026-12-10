import { Check, Loader2, Sparkles, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, streamPost, type CourseRef, type QuizQuestion, type SessionItem, type SessionKind, type StudyCard } from '../lib/api'
import { plural } from '../lib/library'
import { openBook } from '../lib/route'
import Markdown from './Markdown'
import { useToast } from './Toast'

const GRADES = [
  { label: 'Again', cls: 'text-danger' },
  { label: 'Hard', cls: '' },
  { label: 'Good', cls: 'text-accent' },
  { label: 'Easy', cls: '' },
]

interface Tally {
  reviewed: number
  practiced: number
  quiz: Map<string, { book: number; chapter: number | null; score: number; total: number }>
}

/** A study session over the whole screen: one card, question or practice task at a time. */
export default function StudySession({
  course,
  kind,
  chapterId,
  title,
  onClose,
}: {
  course: CourseRef
  kind: SessionKind
  chapterId?: number
  title: string
  onClose: (changed: boolean) => void
}) {
  const toast = useToast()
  const [items, setItems] = useState<SessionItem[] | null>(null)
  const [practiceLabel, setPracticeLabel] = useState('Practice')
  const [at, setAt] = useState(0)
  const tally = useRef<Tally>({ reviewed: 0, practiced: 0, quiz: new Map() })
  const [shown, setShown] = useState<Tally>(() => ({ reviewed: 0, practiced: 0, quiz: new Map() })) // a copy for the end screen
  const saved = useRef(false)
  const counted = (update: (t: Tally) => void) => {
    update(tally.current)
    setShown({ ...tally.current, quiz: new Map(tally.current.quiz) })
  }

  useEffect(() => {
    api
      .studySession(course, kind, chapterId)
      .then((s) => {
        setItems(s.items)
        setPracticeLabel(s.practice_label)
      })
      .catch((e: Error) => {
        toast(e.message, 'error')
        onClose(false)
      })
    // Load once for this session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Quiz scores are saved per chapter when the session ends (or is left early).
  const finish = useCallback(() => {
    if (saved.current) return
    saved.current = true
    for (const q of tally.current.quiz.values()) api.saveQuizAttempt(q.book, { chapter_id: q.chapter, score: q.score, total: q.total }).catch(() => undefined)
  }, [])
  const changed = () => tally.current.reviewed + tally.current.practiced + tally.current.quiz.size > 0
  const close = useCallback(() => {
    finish()
    onClose(changed())
  }, [finish, onClose])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close])

  const total = items?.length ?? 0
  const item = items?.[at]
  const done = !!items && at >= total
  useEffect(() => {
    if (done) finish()
  }, [done, finish])

  const next = () => setAt((n) => n + 1)
  const reviewed = async (card: StudyCard, grade: number, practice: boolean) => {
    try {
      await api.reviewCard(card.id, grade)
    } catch (e) {
      toast((e as Error).message, 'error')
      return
    }
    counted((t) => (practice ? t.practiced++ : t.reviewed++))
    // "Again" comes back at the end of this session too.
    if (grade === 0 && !practice) setItems((list) => (list ? [...list, { type: 'card', card, book_title: list[at].book_title }] : list))
    next()
  }
  const answered = (q: QuizQuestion, right: boolean) => {
    counted((t) => {
      const key = `${q.book_id}:${q.chapter_id}`
      const one = t.quiz.get(key) ?? { book: q.book_id, chapter: q.chapter_id, score: 0, total: 0 }
      one.total++
      if (right) one.score++
      t.quiz.set(key, one)
    })
  }

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-paper" role="dialog" aria-label={title}>
      <header className="flex h-14 shrink-0 items-center gap-4 border-b border-line bg-surface px-4">
        <button className="btn-icon" onClick={close} title="Close (Esc)" aria-label="Close">
          <X size={18} />
        </button>
        <div className="min-w-0 truncate text-sm font-medium">{title}</div>
        <div className="mx-2 h-1.5 min-w-16 flex-1 overflow-hidden rounded-full bg-sunken">
          <div className="h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${total ? (100 * Math.min(at, total)) / total : 0}%` }} />
        </div>
        <span className="shrink-0 text-xs text-muted tabular-nums">
          {Math.min(at + 1, total)} / {total}
        </span>
      </header>
      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-2xl px-6 py-10">
          {!items ? (
            <div className="flex justify-center py-24 text-muted">
              <Loader2 className="animate-spin" />
            </div>
          ) : done ? (
            <Finished tally={shown} total={total} practiceLabel={practiceLabel} onClose={close} />
          ) : item!.type === 'quiz' ? (
            <QuizStep key={`${at}-q${item!.question.id}`} q={item!.question} source={item!.book_title} onAnswer={answered} onNext={next} />
          ) : item!.type === 'practice' ? (
            <PracticeStep key={`${at}-p${item!.card.id}`} card={item!.card} label={practiceLabel} source={item!.book_title} onGrade={(g) => reviewed(item!.card, g, true)} />
          ) : (
            <CardStep key={`${at}-c${item!.card.id}`} card={item!.card} source={item!.book_title} onGrade={(g) => reviewed(item!.card, g, false)} />
          )}
        </div>
      </main>
    </div>
  )
}

function Source({ label, book, card }: { label: string; book: string; card: { book_id: number; page: number | null } }) {
  return (
    <div className="mb-4 flex items-center gap-2 text-xs text-muted">
      <span className="font-semibold tracking-wider uppercase">{label}</span>
      <span className="min-w-0 truncate">· {book}</span>
      {card.page && (
        <button className="shrink-0 text-accent underline-offset-2 hover:underline" onClick={() => openBook(card.book_id, { page: card.page! })}>
          p. {card.page}
        </button>
      )}
    </div>
  )
}

/** Keys while nothing is being typed. */
function useKeys(handler: (key: string) => boolean) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest?.('input, textarea, [contenteditable="true"]') || e.ctrlKey || e.metaKey || e.altKey) return
      if (handler(e.key)) e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [handler])
}

function CardStep({ card, source, onGrade }: { card: StudyCard; source: string; onGrade: (grade: number) => void }) {
  const [shown, setShown] = useState(false)
  useKeys(
    useCallback(
      (key) => {
        if (!shown && (key === ' ' || key === 'Enter')) {
          setShown(true)
          return true
        }
        if (shown && ['1', '2', '3', '4'].includes(key)) {
          onGrade(Number(key) - 1)
          return true
        }
        return false
      },
      [shown, onGrade],
    ),
  )
  return (
    <div>
      <Source label={card.kind === 'term' ? 'Term' : 'Flashcard'} book={source} card={card} />
      <div className="study-text rounded-2xl border border-line bg-surface p-8 font-serif text-2xl leading-snug shadow-sm">
        <Markdown text={card.front} />
      </div>
      {shown && (
        <div className="study-text mt-4 rounded-2xl border border-accent/30 bg-accent-soft/50 p-8 text-lg leading-relaxed">
          <Markdown text={card.back} />
        </div>
      )}
      <div className="mt-6">
        {!shown ? (
          <button className="btn-primary w-full justify-center py-3 text-base" onClick={() => setShown(true)}>
            Show answer <kbd className="ml-1 rounded bg-white/20 px-1.5 text-[0.6875rem]">Space</kbd>
          </button>
        ) : (
          <div className="grid grid-cols-4 gap-2">
            {GRADES.map((g, i) => (
              <button key={g.label} className={`btn flex-col gap-0 py-2.5 ${g.cls}`} onClick={() => onGrade(i)} title={`Press ${i + 1}`}>
                <span className="text-sm">{g.label}</span>
                <span className="text-[0.6875rem] font-normal text-muted">{card.previews[i]}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function shuffled<T>(items: T[]): T[] {
  const a = [...items]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

function QuizStep({ q, source, onAnswer, onNext }: { q: QuizQuestion; source: string; onAnswer: (q: QuizQuestion, right: boolean) => void; onNext: () => void }) {
  const order = useMemo(() => shuffled(q.options.map((_o, k) => k)), [q])
  const [picked, setPicked] = useState<number | null>(null)
  const pick = useCallback(
    (k: number) => {
      if (picked !== null) return
      setPicked(k)
      onAnswer(q, k === q.answer)
    },
    [picked, q, onAnswer],
  )
  useKeys(
    useCallback(
      (key) => {
        const n = Number(key)
        if (picked === null && n >= 1 && n <= order.length) {
          pick(order[n - 1])
          return true
        }
        if (picked !== null && (key === 'Enter' || key === ' ')) {
          onNext()
          return true
        }
        return false
      },
      [picked, order, pick, onNext],
    ),
  )
  return (
    <div>
      <Source label="Question" book={source} card={q} />
      <div className="study-text mb-5 font-serif text-2xl leading-snug">
        <Markdown text={q.question} />
      </div>
      <div className="space-y-2">
        {order.map((k, i) => {
          const isAnswer = k === q.answer
          const state =
            picked === null
              ? 'bg-surface/60 hover:border-accent hover:bg-surface'
              : isAnswer
                ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-950/40'
                : k === picked
                  ? 'border-danger bg-danger/10'
                  : 'opacity-60'
          return (
            <button
              key={k}
              className={`study-text flex w-full items-start gap-3 rounded-xl border border-line p-3.5 text-left text-base transition ${state}`}
              onClick={() => pick(k)}
              disabled={picked !== null}
            >
              <kbd className="mt-0.5 shrink-0 rounded border border-line px-1.5 text-[0.6875rem] text-muted">{i + 1}</kbd>
              <span className="min-w-0 flex-1">
                <Markdown text={q.options[k]} />
              </span>
              {picked !== null && isAnswer && <Check size={16} className="mt-1 shrink-0 text-emerald-600" />}
              {picked === k && !isAnswer && <X size={16} className="mt-1 shrink-0 text-danger" />}
            </button>
          )
        })}
      </div>
      {picked !== null && (
        <>
          {q.explanation && (
            <div className="mt-4 rounded-xl bg-sunken p-4 text-sm">
              <Markdown text={q.explanation} />
            </div>
          )}
          <button className="btn-primary mt-6 w-full justify-center py-3 text-base" onClick={onNext}>
            Next <kbd className="ml-1 rounded bg-white/20 px-1.5 text-[0.6875rem]">Enter</kbd>
          </button>
        </>
      )}
    </div>
  )
}

function PracticeStep({ card, label, source, onGrade }: { card: StudyCard; label: string; source: string; onGrade: (grade: number) => void }) {
  const toast = useToast()
  const [attempt, setAttempt] = useState('')
  const [shown, setShown] = useState(false)
  const [feedback, setFeedback] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)

  const check = async () => {
    if (!attempt.trim() || checking) return
    setChecking(true)
    setFeedback('')
    let text = ''
    try {
      await streamPost(`/api/study/practice/${card.id}/check`, { attempt }, {
        onEvent: (ev) => {
          if (typeof ev.t === 'string') {
            text += ev.t
            setFeedback(text)
          }
          if (ev.error) {
            toast(String(ev.error), 'error')
            setFeedback(null)
          }
        },
      })
    } catch (e) {
      toast((e as Error).message, 'error')
      setFeedback(null)
    } finally {
      setChecking(false)
      setShown(true)
    }
  }

  return (
    <div>
      <Source label={label} book={source} card={card} />
      <div className="study-text rounded-2xl border border-line bg-surface p-8 text-lg leading-relaxed shadow-sm">
        <Markdown text={card.front} />
      </div>
      <textarea
        className="input mt-4 min-h-36 resize-y p-4 text-[0.9375rem] leading-relaxed"
        placeholder="Your answer"
        value={attempt}
        onChange={(e) => setAttempt(e.target.value)}
        aria-label="Your answer"
      />
      {!shown && (
        <div className="mt-4 flex flex-wrap gap-2">
          <button className="btn-primary py-2.5" onClick={check} disabled={!attempt.trim() || checking}>
            {checking ? <Loader2 size={15} className="animate-spin" /> : <Sparkles size={15} />} Mark my answer
          </button>
          <button className="btn py-2.5" onClick={() => setShown(true)}>
            Show model answer
          </button>
        </div>
      )}
      {feedback !== null && (
        <div className="mt-5 rounded-2xl border border-accent/30 bg-accent-soft/50 p-6">
          <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold tracking-wider text-accent uppercase">
            <Sparkles size={13} /> Socrates
          </div>
          {feedback ? <Markdown text={feedback} /> : <Loader2 size={16} className="animate-spin text-muted" />}
        </div>
      )}
      {shown && !checking && (
        <>
          <div className="mt-5 rounded-2xl border border-line bg-surface p-6">
            <div className="mb-2 text-xs font-semibold tracking-wider text-muted uppercase">Model answer</div>
            <Markdown text={card.back} />
          </div>
          <div className="mt-6 grid grid-cols-3 gap-2">
            <button className="btn justify-center py-2.5 text-danger" onClick={() => onGrade(0)}>
              Missed it
            </button>
            <button className="btn justify-center py-2.5" onClick={() => onGrade(1)}>
              Partly
            </button>
            <button className="btn justify-center py-2.5 text-accent" onClick={() => onGrade(2)}>
              Got it
            </button>
          </div>
        </>
      )}
    </div>
  )
}

function Finished({ tally, total, practiceLabel, onClose }: { tally: Tally; total: number; practiceLabel: string; onClose: () => void }) {
  const quiz = [...tally.quiz.values()].reduce((a, q) => ({ score: a.score + q.score, total: a.total + q.total }), { score: 0, total: 0 })
  const lines = [
    tally.reviewed ? `${plural(tally.reviewed, 'card')} reviewed` : '',
    quiz.total ? `${quiz.score} of ${quiz.total} questions right` : '',
    tally.practiced ? `${tally.practiced} ${practiceLabel.toLowerCase()} done` : '',
  ].filter(Boolean)
  return (
    <div className="py-16 text-center">
      <Check size={36} className="mx-auto text-accent" />
      <h2 className="mt-3 font-serif text-3xl">{total ? 'Session done' : 'Nothing to study here yet'}</h2>
      {lines.length > 0 && <p className="mt-2 text-muted">{lines.join(' · ')}</p>}
      <button className="btn-primary mt-8 px-6 py-2.5" onClick={onClose}>
        Done
      </button>
    </div>
  )
}
