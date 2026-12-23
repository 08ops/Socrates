import { useLayoutEffect, useRef, useState } from 'react'
import type { GroupTotals, Progress, ProgressDay } from '../lib/api'
import { ACTIVITY_VIEWS, reading, type ActivityView } from '../lib/readingPrefs'

const CHART_HEIGHT = 140

const fmtDay = (iso: string, opts: Intl.DateTimeFormatOptions) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, opts)
const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`

/** A clean top for the y-axis, in minutes. */
function niceMax(v: number) {
  const steps = [5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 360, 480]
  return steps.find((s) => s >= v) ?? Math.ceil(v / 60) * 60
}

/** Streak, today, cards due and this week, as a short list of figures beside the book you're reading. */
export function Almanac({ progress }: { progress: Progress }) {
  const { streak, today, week, due } = progress
  const dueBooks = progress.books.filter((b) => b.due > 0).length
  return (
    <div className="self-start border-line max-lg:border-t max-lg:pt-6 lg:border-l lg:pl-10" aria-label="Your progress">
      <Figure value={streak} label={streak === 1 ? 'day in a row' : 'days in a row'} sub={today.minutes || today.reviews ? 'Done today' : 'Not yet today'} />
      <Figure value={today.minutes} label="min read today" sub={`${plural(today.reviews, 'card')} reviewed`} />
      <Figure value={due} label={due === 1 ? 'card due' : 'cards due'} sub={due ? `in ${plural(dueBooks, 'book')}` : 'All caught up'} mark={due > 0} />
      <Figure value={week.minutes} label="min this week" sub={`${plural(week.pages, 'page')} · ${plural(week.reviews, 'card')}`} />
    </div>
  )
}

function Figure({ value, label, sub, mark }: { value: number; label: string; sub: string; mark?: boolean }) {
  return (
    <div className="flex items-baseline gap-4 border-b border-line py-3 first:pt-0 last:border-0 last:pb-0">
      <span className={`min-w-14 shrink-0 text-right font-serif text-[2rem] leading-none tabular-nums ${mark ? 'text-ribbon' : ''}`}>{value.toLocaleString()}</span>
      <span className="min-w-0">
        <span className="block text-sm">{label}</span>
        <span className="block truncate text-xs text-muted" title={sub}>
          {sub}
        </span>
      </span>
    </div>
  )
}

/** A folder's progress across all its books, as a row of figures between two hairlines. */
export function GroupTiles({ totals: t }: { totals: GroupTotals }) {
  const hours = t.minutes >= 120
  return (
    <div className="grid grid-cols-2 gap-y-5 border-y border-line py-5 lg:grid-cols-4" aria-label="Folder progress">
      <Stat label="Read" value={t.percent} unit="%" sub={`${plural(t.pages_read, 'page')} of ${t.pages.toLocaleString()}`} />
      <Stat label="Time spent" value={hours ? Math.round(t.minutes / 60) : t.minutes} unit={hours ? 'h' : 'min'} sub={`${t.minutes_week.toLocaleString()} min this week`} />
      <Stat label="Cards due" value={t.due} sub={t.cards ? `${plural(t.cards, 'card')} in all` : 'No cards yet'} mark={t.due > 0} />
      <Stat
        label="Quiz average"
        value={t.quiz_average ?? '–'}
        unit={t.quiz_average != null ? '%' : undefined}
        sub={t.quizzes ? `${t.quizzes} ${t.quizzes === 1 ? 'quiz' : 'quizzes'} taken` : 'No quizzes yet'}
      />
    </div>
  )
}

/** One figure in a row of them: a label, the number in Newsreader and a line under it. */
export function Stat({ label, value, unit, sub, mark }: { label: string; value: number | string; unit?: string; sub?: string; mark?: boolean }) {
  return (
    <div className="min-w-0 border-line px-5 first:pl-0 lg:border-l lg:first:border-l-0 max-lg:even:border-l">
      <div className="text-sm text-muted">{label}</div>
      <div className="mt-1 flex items-baseline gap-1">
        <span className={`font-serif text-[2rem] leading-none tabular-nums ${mark ? 'text-ribbon' : ''}`}>{value.toLocaleString()}</span>
        {unit && <span className="text-sm text-muted">{unit}</span>}
      </div>
      {sub && (
        <div className="mt-1 truncate text-xs text-muted" title={sub}>
          {sub}
        </div>
      )}
    </div>
  )
}

/** Reading per day, as the student chose in Settings > Reading (or here): bars, a year's calendar, or a table. */
export function ReadingChart({ days, year }: { days: ProgressDay[]; year: ProgressDay[] }) {
  const [view, setView] = useState<ActivityView>(reading.activityView)
  const pick = (v: ActivityView) => {
    setView(v)
    reading.setActivityView(v)
  }
  return (
    <div>
      <div className="mb-4 flex items-baseline gap-2">
        <h3 className="text-sm font-medium">Minutes reading per day</h3>
        <span className="text-xs text-muted">{view === 'calendar' ? 'last 12 months' : `last ${days.length} days`}</span>
        <div className="ml-auto flex gap-4 text-xs" role="tablist" aria-label="Show reading as">
          {ACTIVITY_VIEWS.map((v) => (
            <button key={v.id} role="tab" aria-selected={view === v.id} className={`tab py-0.5 ${view === v.id ? 'active' : ''}`} onClick={() => pick(v.id)}>
              {v.label}
            </button>
          ))}
        </div>
      </div>
      {view === 'calendar' ? <ReadingCalendar year={year} /> : view === 'table' ? <ReadingTable days={days} /> : <ReadingBars days={days} />}
    </div>
  )
}

function ReadingTable({ days }: { days: ProgressDay[] }) {
  return (
    <div className="max-h-72 overflow-y-auto">
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-muted">
          <tr>
            <th className="py-1 font-medium">Day</th>
            <th className="py-1 text-right font-medium">Minutes</th>
            <th className="py-1 text-right font-medium">Pages</th>
            <th className="py-1 text-right font-medium">Cards reviewed</th>
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {[...days].reverse().map((d) => (
            <tr key={d.day} className="border-t border-line">
              <td className="py-1">{fmtDay(d.day, { weekday: 'short', day: 'numeric', month: 'short' })}</td>
              <td className="py-1 text-right">{Math.round(d.minutes)}</td>
              <td className="py-1 text-right">{d.pages}</td>
              <td className="py-1 text-right">{d.reviews}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function ReadingBars({ days }: { days: ProgressDay[] }) {
  const [hover, setHover] = useState<number | null>(null)
  const top = niceMax(Math.max(0, ...days.map((d) => d.minutes)))
  const ticks = [0, top / 2, top]
  const empty = days.every((d) => d.minutes === 0)
  const y = (v: number) => CHART_HEIGHT - (v / top) * CHART_HEIGHT

  return (
    <div className="flex">
      {/* y-axis */}
      <div className="relative mr-2 w-7 shrink-0 text-right text-[0.6875rem] text-muted tabular-nums" style={{ height: CHART_HEIGHT }} aria-hidden>
        {ticks.map((t) => (
          <span key={t} className="absolute right-0 -translate-y-1/2" style={{ top: y(t) }}>
            {t}
          </span>
        ))}
      </div>
      <div className="min-w-0 flex-1">
        <div className="relative" style={{ height: CHART_HEIGHT }}>
          {ticks.map((t) => (
            <div key={t} className="absolute inset-x-0 h-px bg-line" style={{ top: y(t) }} aria-hidden />
          ))}
          {empty && (
            <p className="absolute inset-x-0 top-1/3 text-center text-xs text-muted">No reading yet.</p>
          )}
          <div className="absolute inset-0 flex items-end" role="list" aria-label="Minutes reading per day">
            {days.map((d, i) => {
              const name = fmtDay(d.day, { weekday: 'short', day: 'numeric', month: 'short' })
              const h = d.minutes > 0 ? Math.max(2, (d.minutes / top) * CHART_HEIGHT) : 0
              return (
                <div
                  key={d.day}
                  role="listitem"
                  tabIndex={0}
                  aria-label={`${name}: ${Math.round(d.minutes)} minutes, ${d.pages} pages, ${d.reviews} cards reviewed`}
                  className="relative flex h-full flex-1 items-end justify-center px-[0.1875rem] outline-none focus-visible:bg-sunken/60"
                  onPointerEnter={() => setHover(i)}
                  onPointerLeave={() => setHover((v) => (v === i ? null : v))}
                  onFocus={() => setHover(i)}
                  onBlur={() => setHover((v) => (v === i ? null : v))}
                >
                  {h > 0 && (
                    <div
                      className={`w-full max-w-6 rounded-t-[2px] bg-accent transition-[filter] ${hover === i ? 'brightness-125' : ''}`}
                      style={{ height: h }}
                    />
                  )}
                  {hover === i && (
                    <div
                      className="pointer-events-none absolute z-10 w-max rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs shadow-lg"
                      style={{ bottom: h + 8, left: '50%', transform: `translateX(${i < 2 ? '-20%' : i > days.length - 3 ? '-80%' : '-50%'})` }}
                    >
                      <div className="text-sm font-semibold text-ink">{Math.round(d.minutes)} min</div>
                      <div className="text-muted">{name}</div>
                      <div className="text-muted">
                        {plural(d.pages, 'page')} · {plural(d.reviews, 'card')} reviewed
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
        {/* x-axis: every other day, ending on today */}
        <div className="mt-1 flex text-[0.6875rem] text-muted tabular-nums" aria-hidden>
          {days.map((d, i) => (
            <span key={d.day} className="flex-1 text-center">
              {i === days.length - 1
                ? 'Today'
                : (days.length - 1 - i) % 2 === 0
                  ? fmtDay(d.day, { day: 'numeric', month: i === (days.length - 1) % 2 || d.day.endsWith('-01') ? 'short' : undefined })
                  : ''}
            </span>
          ))}
        </div>
      </div>
    </div>
  )
}

const WEEKS = 53
const LEVELS = ['bg-sunken', 'bg-accent/25', 'bg-accent/50', 'bg-accent/75', 'bg-accent']
const WEEKDAYS = ['Mon', '', 'Wed', '', 'Fri', '', '']

/** 0 (nothing) to 4 (an hour or more); a day with only cards reviewed counts as a little. */
function level(d: ProgressDay) {
  if (d.minutes >= 60) return 4
  if (d.minutes >= 30) return 3
  if (d.minutes >= 15) return 2
  return d.minutes > 0 || d.reviews > 0 ? 1 : 0
}

/** The last year as squares, a column a week with Monday at the top, darker for longer reading. */
function ReadingCalendar({ year }: { year: ProgressDay[] }) {
  const scroller = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLDivElement>(null) // the tooltip is placed in this, outside the scrolling box that would clip it
  const [hover, setHover] = useState<{ i: number; x: number; y: number } | null>(null)
  const today = year[year.length - 1]
  const weekday = (new Date(`${today.day}T12:00:00`).getDay() + 6) % 7 // Monday 0
  const shown = year.slice(-((WEEKS - 1) * 7 + weekday + 1)) // full weeks, then this week up to today
  const columns = { gridTemplateColumns: `1.75rem repeat(${WEEKS}, minmax(0, 1fr))` }

  // A month's name over the first week that starts in it.
  const months: { col: number; label: string }[] = []
  for (let c = 0; c * 7 < shown.length; c++) {
    const m = shown[c * 7].day.slice(0, 7)
    if (c === 0 || m !== shown[(c - 1) * 7].day.slice(0, 7)) months.push({ col: c, label: fmtDay(shown[c * 7].day, { month: 'short' }) })
  }
  if (months.length > 1 && months[1].col - months[0].col < 3) months.shift() // too close to fit both

  const active = shown.filter((d) => d.minutes > 0 || d.reviews > 0).length
  const hours = Math.round(shown.reduce((sum, d) => sum + d.minutes, 0) / 60)
  const tip = hover && shown[hover.i]
  const col = hover ? Math.floor(hover.i / 7) : 0

  // Today is at the right: start there when the calendar is wider than the page.
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollLeft = scroller.current.scrollWidth
  }, [])

  return (
    <div ref={frame} className="relative" onPointerLeave={() => setHover(null)}>
      <div ref={scroller} className="overflow-x-auto pb-1" onScroll={() => setHover(null)}>
        <div className="max-w-[56rem] min-w-[38rem]">
          <div className="mb-1 grid gap-[3px] text-[0.6875rem] text-muted" style={columns} aria-hidden>
            {months.map((m) => (
              <span key={m.col} className="whitespace-nowrap" style={{ gridColumn: `${m.col + 2} / span 4` }}>
                {m.label}
              </span>
            ))}
          </div>
          <div
            className="relative grid grid-flow-col gap-[3px]"
            style={{ ...columns, gridTemplateRows: 'repeat(7, auto)' }}
            role="img"
            aria-label={`${plural(active, 'day')} with reading in the last 12 months, ${hours} hours in all`}
          >
            {WEEKDAYS.map((w, r) => (
              <span key={r} className="relative self-center text-[0.6875rem] leading-none text-muted" style={{ gridColumn: 1, gridRow: r + 1 }} aria-hidden>
                <span className="absolute -translate-y-1/2">{w}</span>
              </span>
            ))}
            {shown.map((d, i) => (
              <div
                key={d.day}
                className={`aspect-square rounded-[2px] ${LEVELS[level(d)]} ${d === today ? 'ring-1 ring-ribbon ring-offset-1 ring-offset-paper' : ''} ${hover?.i === i ? 'brightness-110 outline outline-1 outline-ink/40' : ''}`}
                onPointerEnter={(e) => {
                  const cell = e.currentTarget.getBoundingClientRect()
                  const box = frame.current!.getBoundingClientRect()
                  setHover({ i, x: cell.left - box.left + cell.width / 2, y: cell.top - box.top })
                }}
              />
            ))}
          </div>
          <div className="mt-3 flex items-center gap-3 pl-[1.75rem] text-xs text-muted">
            <span className="tabular-nums">
              {plural(active, 'day')} · {hours} h
            </span>
            <span className="ml-auto flex items-center gap-[3px]" aria-hidden>
              Less
              {LEVELS.map((l) => (
                <span key={l} className={`mx-px inline-block h-2.5 w-2.5 rounded-[2px] ${l}`} />
              ))}
              More
            </span>
          </div>
        </div>
      </div>
      {tip && hover && (
        <div
          className="pointer-events-none absolute z-10 w-max rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs shadow-lg"
          style={{ left: hover.x, top: hover.y - 6, transform: `translate(${col < 5 ? '-15%' : col > WEEKS - 6 ? '-85%' : '-50%'}, -100%)` }}
        >
          <div className="text-sm font-semibold text-ink">{Math.round(tip.minutes)} min</div>
          <div className="text-muted">{fmtDay(tip.day, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</div>
          <div className="text-muted">
            {plural(tip.pages, 'page')} · {plural(tip.reviews, 'card')} reviewed
          </div>
        </div>
      )}
    </div>
  )
}
