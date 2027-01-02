import { BookOpen, Check, ChevronLeft, ChevronRight, Loader2, Pencil, Plus, Target, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState, type MouseEvent, type ReactNode } from 'react'
import Modal from '../components/Modal'
import { PLAN_GUIDE } from '../components/guides'
import { SectionHead } from '../components/Section'
import { useToast } from '../components/Toast'
import { api, type Book, type Chapter, type Plan, type PlanGoal, type PlanItem, type PlanSession } from '../lib/api'
import { useGuide } from '../lib/guide'
import { formatMinutes, plural } from '../lib/library'
import { WEEKDAYS, addDays, clock, daysBetween, duration, formatDay, nowMinutes, pages, span } from '../lib/plan'
import { openBook } from '../lib/route'

const HOUR_PX = 52
const SNAP = 15
const LENGTHS = [15, 30, 45, 60, 75, 90, 120, 150, 180, 240]

type Draft = Omit<PlanSession, 'id'> & { id?: number }

export default function PlanPage() {
  const toast = useToast()
  const [week, setWeek] = useState<string | undefined>()
  const [plan, setPlan] = useState<Plan | null>(null)
  const [books, setBooks] = useState<Book[]>([])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [goal, setGoal] = useState<{ book_id?: number } | null>(null)
  useGuide('plan', PLAN_GUIDE, !!plan)

  const load = useCallback(() => {
    api.plan(week).then(setPlan).catch((e: Error) => toast(e.message, 'error'))
  }, [week, toast])
  useEffect(load, [load])
  useEffect(() => {
    api.books().then(setBooks).catch(() => setBooks([]))
  }, [])

  const titles = useMemo(() => new Map(books.map((b) => [b.id, b.title])), [books])

  const newSession = (weekday: number, start: number) => {
    if (!books.length) return toast('Add a book to your library first.', 'error')
    const minutes = Math.min(60, 24 * 60 - start)
    setDraft({ book_id: books[0].id, weekday, start, minutes })
  }

  if (!plan) {
    return (
      <div className="flex justify-center py-24 text-muted">
        <Loader2 className="animate-spin" />
      </div>
    )
  }

  const thisWeek = plan.days.includes(plan.today)
  const planned = plan.sessions.reduce((n, s) => n + s.minutes, 0)
  const first = plan.days[0]
  const last = plan.days[6]
  const range =
    formatDay(first, { month: 'short' }) === formatDay(last, { month: 'short' })
      ? `${formatDay(first, { day: 'numeric' })}–${formatDay(last, { day: 'numeric', month: 'long' })}`
      : `${formatDay(first, { day: 'numeric', month: 'short' })} – ${formatDay(last, { day: 'numeric', month: 'short' })}`

  return (
    <div className="mx-auto max-w-6xl px-6 pt-10 pb-24">
      <SectionHead title={thisWeek ? 'This week' : range} count={planned ? `${formatMinutes(planned)} a week` : undefined}>
        <div className="flex items-center">
          <button className="btn-icon" onClick={() => setWeek(addDays(first, -7))} title="Previous week">
            <ChevronLeft size={17} />
          </button>
          {!thisWeek && (
            <button className="btn border-0 px-2" onClick={() => setWeek(undefined)}>
              This week
            </button>
          )}
          <button className="btn-icon" onClick={() => setWeek(addDays(first, 7))} title="Next week">
            <ChevronRight size={17} />
          </button>
        </div>
        <button className="btn-primary" onClick={() => newSession(thisWeek ? daysBetween(first, plan.today) : 0, 18 * 60)} data-guide="add-session">
          <Plus size={15} /> Add a session
        </button>
      </SectionHead>

      <WeekGrid plan={plan} onEdit={(s) => setDraft(s)} onNew={newSession} />

      <section className="mt-16">
        <SectionHead title="Goals" count={plan.goals.length || undefined}>
          <button
            className="btn"
            onClick={() => (books.some((b) => b.last_page < b.page_count) ? setGoal({}) : toast('Add a book to your library first.', 'error'))}
            data-guide="add-goal"
          >
            <Target size={15} /> Add a goal
          </button>
        </SectionHead>
        {plan.goals.length > 0 && (
          <ul className="divide-y divide-line border-y border-line">
            {plan.goals.map((g) => (
              <GoalRow key={g.book_id} goal={g} today={plan.today} onEdit={() => setGoal({ book_id: g.book_id })} />
            ))}
          </ul>
        )}
      </section>

      {draft && (
        <SessionDialog
          draft={draft}
          books={books}
          onClose={() => setDraft(null)}
          onSaved={() => {
            setDraft(null)
            load()
          }}
        />
      )}
      {goal && (
        <GoalDialog
          bookId={goal.book_id}
          books={books}
          goals={plan.goals}
          today={plan.today}
          titles={titles}
          onClose={() => setGoal(null)}
          onSaved={() => {
            setGoal(null)
            load()
          }}
        />
      )}
    </div>
  )
}

function WeekGrid({ plan, onEdit, onNew }: { plan: Plan; onEdit: (s: PlanSession) => void; onNew: (weekday: number, start: number) => void }) {
  const [hover, setHover] = useState<{ day: number; start: number } | null>(null)
  const [now, setNow] = useState(nowMinutes)
  useEffect(() => {
    const t = window.setInterval(() => setNow(nowMinutes()), 60000)
    return () => window.clearInterval(t)
  }, [])

  const all = Object.values(plan.plan).flat()
  const from = Math.min(7, ...all.map((i) => Math.floor(i.start / 60)))
  const to = Math.max(22, ...all.map((i) => Math.ceil((i.start + i.minutes) / 60)))
  const hours = Array.from({ length: to - from }, (_, i) => from + i)
  const sessions = new Map(plan.sessions.map((s) => [s.id, s]))

  const at = (e: MouseEvent<HTMLDivElement>) => {
    const y = e.clientY - e.currentTarget.getBoundingClientRect().top
    const m = from * 60 + Math.floor(((y / HOUR_PX) * 60) / SNAP) * SNAP
    return Math.max(0, Math.min(24 * 60 - SNAP, m))
  }

  return (
    <div className="overflow-x-auto" data-guide="plan-week">
      <div className="grid min-w-[44rem] grid-cols-[3.25rem_repeat(7,minmax(0,1fr))]">
        <div />
        {plan.days.map((d) => {
          const today = d === plan.today
          return (
            <div key={d} className="border-b border-line px-2 pb-2 text-center">
              <div className={`text-xs font-medium tracking-wide uppercase ${today ? 'text-ribbon' : 'text-muted'}`}>{formatDay(d, { weekday: 'short' })}</div>
              <div className={`font-serif text-xl leading-tight tabular-nums ${today ? 'text-ribbon' : ''}`}>{formatDay(d, { day: 'numeric' })}</div>
            </div>
          )
        })}

        <div className="relative" style={{ height: hours.length * HOUR_PX }}>
          {hours.map((h, i) => (
            <span key={h} className="absolute right-2 -translate-y-1/2 text-[0.7rem] text-muted tabular-nums" style={{ top: i * HOUR_PX }}>
              {i > 0 && clock(h * 60)}
            </span>
          ))}
        </div>
        {plan.days.map((d, day) => {
          const today = d === plan.today
          const items = plan.plan[d] ?? []
          const ghost = hover?.day === day && !items.some((i) => hover.start < i.start + i.minutes && i.start < hover.start + 60) ? hover : null
          return (
            <div
              key={d}
              className={`relative cursor-pointer border-l border-line ${today ? 'bg-ribbon/[0.035]' : ''}`}
              style={{ height: hours.length * HOUR_PX }}
              onMouseMove={(e) => setHover({ day, start: at(e) })}
              onMouseLeave={() => setHover(null)}
              onClick={(e) => onNew(day, at(e))}
            >
              {hours.map((h, i) => i > 0 && <span key={h} className="pointer-events-none absolute inset-x-0 h-px bg-line/70" style={{ top: i * HOUR_PX }} />)}
              {ghost && (
                <div
                  className="pointer-events-none absolute inset-x-1 rounded-md border border-dashed border-accent/50 px-1.5 py-1 text-[0.7rem] text-accent"
                  style={{ top: ((ghost.start - from * 60) / 60) * HOUR_PX, height: HOUR_PX - 2 }}
                >
                  <Plus size={11} className="inline" /> {clock(ghost.start)}
                </div>
              )}
              {items.map((item) => (
                <Block
                  key={item.session_id}
                  item={item}
                  title={plan.books[item.book_id]?.title ?? ''}
                  top={((item.start - from * 60) / 60) * HOUR_PX}
                  onClick={() => {
                    const s = sessions.get(item.session_id)
                    if (s) onEdit(s)
                  }}
                />
              ))}
              {today && now >= from * 60 && now <= to * 60 && (
                <span className="pointer-events-none absolute inset-x-0 z-10 h-0.5 bg-ribbon" style={{ top: ((now - from * 60) / 60) * HOUR_PX }}>
                  <span className="absolute -top-[3px] -left-[4px] h-2 w-2 rounded-full bg-ribbon" />
                </span>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function Block({ item, title, top, onClick }: { item: PlanItem; title: string; top: number; onClick: () => void }) {
  const height = (item.minutes / 60) * HOUR_PX - 2
  const tone =
    item.status === 'done'
      ? 'bg-sunken text-muted'
      : item.status === 'missed'
        ? 'border border-dashed border-ink/25 text-muted'
        : item.status === 'none'
          ? 'bg-sunken/50 text-muted'
          : 'bg-accent-soft text-ink shadow-[inset_3px_0_0_var(--accent)]'
  return (
    <button
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
      onMouseMove={(e) => e.stopPropagation()}
      className={`absolute inset-x-1 z-[1] flex flex-col justify-start overflow-hidden rounded-md px-2 text-left text-xs leading-snug transition hover:brightness-[0.97] ${height > 30 ? 'py-1' : 'py-0.5'} ${tone}`}
      style={{ top, height }}
      title={`${title}\n${span(item.start, item.minutes)}${item.target ? `\n${pages(item.target)}` : ''}`}
    >
      <div className="flex items-center gap-1 font-semibold">
        {item.status === 'done' && <Check size={12} className="shrink-0" />}
        <span className={`truncate ${item.status === 'missed' ? 'line-through decoration-ink/30' : ''}`}>{title}</span>
      </div>
      {(height >= 58 || (height > 30 && !item.target)) && <div className="truncate tabular-nums opacity-80">{span(item.start, item.minutes)}</div>}
      {item.target && height > 30 && <div className="truncate font-medium tabular-nums">{pages(item.target)}</div>}
    </button>
  )
}

function GoalRow({ goal: g, today, onEdit }: { goal: PlanGoal; today: string; onEdit: () => void }) {
  const left = daysBetween(today, g.deadline)
  const when = left === 0 ? 'today' : left === 1 ? 'tomorrow' : left > 0 && left < 7 ? formatDay(g.deadline, { weekday: 'long' }) : formatDay(g.deadline, { day: 'numeric', month: 'long' })
  const state =
    g.status === 'done'
      ? 'Done'
      : g.status === 'overdue'
        ? `${plural(g.pages_left, 'page')} left · past the deadline`
        : g.status === 'no_sessions'
          ? `${plural(g.pages_left, 'page')} left · no sessions before the deadline`
          : `${plural(g.pages_per_session, 'page')} a session · ${plural(g.sessions_left, 'session')} left${g.status === 'tight' ? ` · about ${formatMinutes(g.minutes_needed)} each` : ''}`
  const warn = g.status === 'tight' || g.status === 'overdue' || g.status === 'no_sessions'
  return (
    <li className="group flex items-center gap-6 py-4">
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <button onClick={() => openBook(g.book_id)} className="min-w-0 truncate font-serif text-xl leading-tight hover:underline" title={g.title}>
            {g.title}
          </button>
          <span className="shrink-0 text-sm text-muted">
            {g.label || `page ${g.end_page}`} by {when}
          </span>
        </div>
        <div className="mt-2 flex items-center gap-3">
          <div className="h-1 w-48 shrink-0 overflow-hidden rounded-full bg-sunken">
            <div className={`h-full ${g.status === 'done' ? 'bg-muted' : 'bg-accent'}`} style={{ width: `${Math.round(g.progress * 100)}%` }} />
          </div>
          <span className={`text-sm tabular-nums ${warn ? 'text-ribbon' : 'text-muted'}`}>
            {g.status === 'done' && <Check size={13} className="mr-1 inline" />}
            {state}
          </span>
        </div>
      </div>
      <span className="text-sm text-muted tabular-nums">
        p. {g.position} / {g.end_page}
      </span>
      <button className="btn-icon opacity-0 group-hover:opacity-100 focus:opacity-100" onClick={onEdit} title="Edit goal">
        <Pencil size={15} />
      </button>
    </li>
  )
}

function Field({ label, htmlFor, children }: { label: string; htmlFor: string; children: ReactNode }) {
  return (
    <div>
      <label className="mb-1.5 block text-sm font-medium" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
    </div>
  )
}

function SessionDialog({ draft, books, onClose, onSaved }: { draft: Draft; books: Book[]; onClose: () => void; onSaved: () => void }) {
  const toast = useToast()
  const [d, setD] = useState(draft)
  const [busy, setBusy] = useState(false)
  const lengths = LENGTHS.includes(d.minutes) ? LENGTHS : [...LENGTHS, d.minutes].sort((a, b) => a - b)
  const { id, ...body } = d

  const save = async () => {
    setBusy(true)
    try {
      await (id ? api.updatePlanSession(id, body) : api.addPlanSession(body))
      onSaved()
    } catch (e) {
      toast((e as Error).message, 'error')
      setBusy(false)
    }
  }
  const remove = async () => {
    if (!id) return
    await api.deletePlanSession(id)
    onSaved()
  }

  return (
    <Modal
      title={id ? 'Session' : 'New session'}
      onClose={onClose}
      footer={
        <>
          {id && (
            <>
              <button className="btn mr-auto text-danger" onClick={remove}>
                <Trash2 size={15} /> Delete
              </button>
              <button className="btn" onClick={() => openBook(d.book_id)}>
                <BookOpen size={15} /> Open
              </button>
            </>
          )}
          <button className="btn-primary" onClick={save} disabled={busy}>
            {busy && <Loader2 size={15} className="animate-spin" />} Save
          </button>
        </>
      }
    >
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <Field label="Book" htmlFor="plan-book">
          <select id="plan-book" className="input" value={d.book_id} onChange={(e) => setD({ ...d, book_id: Number(e.target.value) })}>
            {books.map((b) => (
              <option key={b.id} value={b.id}>
                {b.title}
              </option>
            ))}
          </select>
        </Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Day" htmlFor="plan-day">
            <select id="plan-day" className="input" value={d.weekday} onChange={(e) => setD({ ...d, weekday: Number(e.target.value) })}>
              {WEEKDAYS.map((w, i) => (
                <option key={w} value={i}>
                  {w}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Starts" htmlFor="plan-start">
            <input
              id="plan-start"
              type="time"
              step={SNAP * 60}
              className="input"
              value={clock(d.start)}
              onChange={(e) => {
                const [h, m] = e.target.value.split(':').map(Number)
                if (!Number.isNaN(h) && !Number.isNaN(m)) setD({ ...d, start: h * 60 + m })
              }}
            />
          </Field>
          <Field label="Length" htmlFor="plan-length">
            <select id="plan-length" className="input" value={d.minutes} onChange={(e) => setD({ ...d, minutes: Number(e.target.value) })}>
              {lengths.map((m) => (
                <option key={m} value={m}>
                  {duration(m)}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <button type="submit" hidden />
      </form>
    </Modal>
  )
}

function GoalDialog({
  bookId,
  books,
  goals,
  today,
  titles,
  onClose,
  onSaved,
}: {
  bookId?: number
  books: Book[]
  goals: PlanGoal[]
  today: string
  titles: Map<number, string>
  onClose: () => void
  onSaved: () => void
}) {
  const toast = useToast()
  const existing = goals.find((g) => g.book_id === bookId)
  // Books with pages still ahead (and the one whose goal this is).
  const open = books.filter((x) => x.id === bookId || x.last_page < x.page_count)
  const [book, setBook] = useState(bookId ?? open.find((b) => !goals.some((g) => g.book_id === b.id))?.id ?? open[0].id)
  const [chapters, setChapters] = useState<Chapter[]>([])
  const [end, setEnd] = useState<number | null>(existing?.end_page ?? null)
  const [deadline, setDeadline] = useState(existing?.deadline ?? addDays(today, 14))
  const [busy, setBusy] = useState(false)
  const b = books.find((x) => x.id === book)
  const current = goals.find((g) => g.book_id === book)

  useEffect(() => {
    api.chapters(book).then(setChapters).catch(() => setChapters([]))
  }, [book])

  // The ends of the top chapters still ahead, and the end of the book.
  const ends = useMemo(() => {
    if (!b) return []
    const out = chapters
      .filter((c) => c.level === 1 && !c.manual && c.end_page > b.last_page && c.end_page < b.page_count)
      .map((c) => ({ page: c.end_page, label: `the end of "${c.title}"` }))
    return [...out, { page: b.page_count, label: 'the end of the book' }]
  }, [chapters, b])
  const chosen = ends.find((e) => e.page === end)
  const page = end ?? ends[0]?.page ?? 1
  const pageMode = end !== null && !chosen

  const save = async () => {
    setBusy(true)
    try {
      await api.setPlanGoal(book, { end_page: page, label: chosen?.label ?? (end === null ? (ends[0]?.label ?? '') : ''), deadline })
      onSaved()
    } catch (e) {
      toast((e as Error).message, 'error')
      setBusy(false)
    }
  }
  const remove = async () => {
    await api.deletePlanGoal(book)
    onSaved()
  }

  return (
    <Modal
      title={existing ? 'Goal' : 'New goal'}
      onClose={onClose}
      footer={
        <>
          {current && (
            <button className="btn mr-auto text-danger" onClick={remove}>
              <Trash2 size={15} /> Delete
            </button>
          )}
          <button className="btn-primary" onClick={save} disabled={busy}>
            {busy && <Loader2 size={15} className="animate-spin" />} Save
          </button>
        </>
      }
    >
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <Field label="Book" htmlFor="goal-book">
          <select
            id="goal-book"
            className="input"
            value={book}
            disabled={!!existing}
            onChange={(e) => {
              const id = Number(e.target.value)
              setBook(id)
              setEnd(goals.find((g) => g.book_id === id)?.end_page ?? null)
            }}
          >
            {open.map((x) => (
              <option key={x.id} value={x.id}>
                {titles.get(x.id)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Up to" htmlFor="goal-end">
          <div className="flex gap-3">
            <select
              id="goal-end"
              className="input min-w-0 flex-1"
              value={pageMode ? 'page' : page}
              onChange={(e) => setEnd(e.target.value === 'page' ? Math.min(b?.page_count ?? 1, (b?.last_page ?? 0) + 20) : Number(e.target.value))}
            >
              {ends.map((x) => (
                <option key={x.page} value={x.page}>
                  {x.label[0].toUpperCase() + x.label.slice(1)} · p. {x.page}
                </option>
              ))}
              <option value="page">A page</option>
            </select>
            {pageMode && (
              <input
                type="number"
                className="input w-24"
                min={(b?.last_page ?? 0) + 1}
                max={b?.page_count}
                value={page}
                onChange={(e) => setEnd(Number(e.target.value) || 1)}
                aria-label="Page"
              />
            )}
          </div>
        </Field>
        <Field label="By" htmlFor="goal-deadline">
          <input id="goal-deadline" type="date" className="input w-48" min={today} value={deadline} onChange={(e) => setDeadline(e.target.value)} />
        </Field>
        {b && <div className="text-sm text-muted tabular-nums">On page {b.last_page} of {b.page_count}</div>}
        <button type="submit" hidden />
      </form>
    </Modal>
  )
}
