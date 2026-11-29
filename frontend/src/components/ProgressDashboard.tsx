import { BarChart3, BookOpenCheck, CalendarCheck, Clock, Flame, Layers, Table2, Trophy } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import type { GroupTotals, Progress, ProgressDay } from '../lib/api'

const CHART_HEIGHT = 140

const fmtDay = (iso: string, opts: Intl.DateTimeFormatOptions) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, opts)
const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`

/** A clean top for the y-axis, in minutes. */
function niceMax(v: number) {
  const steps = [5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 360, 480]
  return steps.find((s) => s >= v) ?? Math.ceil(v / 60) * 60
}

/** Streak, today, cards due and this week, as a 2 × 2 block of stat tiles. */
export function StatTiles({ progress }: { progress: Progress }) {
  const { streak, today, week, due } = progress
  return (
    <div className="grid grid-cols-2 gap-3" aria-label="Your progress">
      <Tile icon={<Flame size={14} />} label="Study streak" value={streak} unit={streak === 1 ? 'day' : 'days'} sub={streak ? 'Read or review today to keep it' : 'Read or review today to start one'} />
      <Tile icon={<Clock size={14} />} label="Read today" value={today.minutes} unit="min" sub={`${plural(today.reviews, 'card')} reviewed`} />
      <Tile icon={<Layers size={14} />} label="Cards due" value={due} sub={due ? 'In your books’ Study tabs' : 'All caught up'} />
      <Tile icon={<CalendarCheck size={14} />} label="This week" value={week.minutes} unit="min" sub={`${plural(week.pages, 'page')} · ${plural(week.reviews, 'card')}`} />
    </div>
  )
}

/** A folder's progress across all its books. */
export function GroupTiles({ totals: t }: { totals: GroupTotals }) {
  const hours = t.minutes >= 120
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Folder progress">
      <Tile icon={<BookOpenCheck size={14} />} label="Read" value={t.percent} unit="%" sub={`${plural(t.pages_read, 'page')} of ${t.pages.toLocaleString()}`} />
      <Tile
        icon={<Clock size={14} />}
        label="Time spent"
        value={hours ? Math.round(t.minutes / 60) : t.minutes}
        unit={hours ? 'h' : 'min'}
        sub={`${t.minutes_week.toLocaleString()} min this week`}
      />
      <Tile icon={<Layers size={14} />} label="Cards due" value={t.due} sub={t.cards ? `${plural(t.cards, 'card')} in all` : 'Make cards in a book’s Study tab'} />
      <Tile
        icon={<Trophy size={14} />}
        label="Quiz average"
        value={t.quiz_average ?? '–'}
        unit={t.quiz_average != null ? '%' : undefined}
        sub={t.quizzes ? `${t.quizzes} ${t.quizzes === 1 ? 'quiz' : 'quizzes'} taken` : 'No quizzes yet'}
      />
    </div>
  )
}

function Tile({ icon, label, value, unit, sub }: { icon: ReactNode; label: string; value: number | string; unit?: string; sub: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface px-4 py-3">
      <div className="flex items-center gap-1.5 text-xs text-muted">
        <span className="text-accent">{icon}</span> {label}
      </div>
      <div className="mt-1 flex items-baseline gap-1">
        <span className="text-2xl font-semibold">{value.toLocaleString()}</span>
        {unit && <span className="text-sm text-muted">{unit}</span>}
      </div>
      <div className="mt-0.5 truncate text-xs text-muted" title={sub}>
        {sub}
      </div>
    </div>
  )
}

export function ReadingChart({ days }: { days: ProgressDay[] }) {
  const [table, setTable] = useState(false)
  const [hover, setHover] = useState<number | null>(null)
  const top = niceMax(Math.max(0, ...days.map((d) => d.minutes)))
  const ticks = [0, top / 2, top]
  const empty = days.every((d) => d.minutes === 0)
  const y = (v: number) => CHART_HEIGHT - (v / top) * CHART_HEIGHT

  return (
    <div className="rounded-xl border border-line bg-surface p-4">
      <div className="mb-3 flex items-baseline gap-2">
        <h3 className="text-sm font-medium">Minutes reading per day</h3>
        <span className="text-xs text-muted">last {days.length} days</span>
        <button className="btn ml-auto py-0.5 text-xs" onClick={() => setTable((t) => !t)} aria-pressed={table}>
          {table ? <BarChart3 size={13} /> : <Table2 size={13} />} {table ? 'Chart' : 'Table'}
        </button>
      </div>

      {table ? (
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
      ) : (
        <div className="flex">
          {/* y-axis */}
          <div className="relative mr-2 w-7 shrink-0 text-right text-[11px] text-muted tabular-nums" style={{ height: CHART_HEIGHT }} aria-hidden>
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
                <p className="absolute inset-x-0 top-1/3 text-center text-xs text-muted">No reading yet. Time spent in a book shows up here.</p>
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
                      className="relative flex h-full flex-1 items-end justify-center px-[3px] outline-none focus-visible:bg-sunken/60"
                      onPointerEnter={() => setHover(i)}
                      onPointerLeave={() => setHover((v) => (v === i ? null : v))}
                      onFocus={() => setHover(i)}
                      onBlur={() => setHover((v) => (v === i ? null : v))}
                    >
                      {h > 0 && (
                        <div
                          className={`w-full max-w-6 rounded-t-[4px] bg-series-1 transition-[filter] ${hover === i ? 'brightness-110' : ''}`}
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
            <div className="mt-1 flex text-[11px] text-muted tabular-nums" aria-hidden>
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
      )}
    </div>
  )
}
