import { BarChart3, Table2 } from 'lucide-react'
import { useState } from 'react'
import type { Progress, ProgressDay } from '../lib/api'

const CHART_HEIGHT = 140

const fmtDay = (iso: string, opts: Intl.DateTimeFormatOptions) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, opts)
const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`

/** A clean top for the y-axis, in minutes. */
function niceMax(v: number) {
  const steps = [5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 360, 480]
  return steps.find((s) => s >= v) ?? Math.ceil(v / 60) * 60
}

/** The study summary at the top of the library: streak, today, cards due, this week, and reading per day. */
export default function ProgressDashboard({ progress }: { progress: Progress }) {
  const { streak, today, week, due } = progress
  return (
    <section className="mb-10" aria-label="Your progress">
      <h2 className="mb-3 text-xs font-semibold tracking-wider text-muted uppercase">Your progress</h2>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Study streak" value={streak} unit={streak === 1 ? 'day' : 'days'} sub={streak ? 'Read or review today to keep it' : 'Read or review today to start one'} />
        <Tile label="Read today" value={today.minutes} unit="min" sub={`${plural(today.reviews, 'card')} reviewed`} />
        <Tile label="Cards due" value={due} sub={due ? 'Open a book, then Study' : 'All caught up'} />
        <Tile label="This week" value={week.minutes} unit="min" sub={`${plural(week.pages, 'page')} · ${plural(week.reviews, 'card')} reviewed`} />
      </div>
      <ReadingChart days={progress.days} />
    </section>
  )
}

function Tile({ label, value, unit, sub }: { label: string; value: number; unit?: string; sub: string }) {
  return (
    <div className="rounded-lg border border-line bg-surface p-4">
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1 flex items-baseline gap-1">
        <span className="text-3xl font-semibold">{value.toLocaleString()}</span>
        {unit && <span className="text-sm text-muted">{unit}</span>}
      </div>
      <div className="mt-1 text-xs text-muted">{sub}</div>
    </div>
  )
}

function ReadingChart({ days }: { days: ProgressDay[] }) {
  const [table, setTable] = useState(false)
  const [hover, setHover] = useState<number | null>(null)
  const top = niceMax(Math.max(0, ...days.map((d) => d.minutes)))
  const ticks = [0, top / 2, top]
  const empty = days.every((d) => d.minutes === 0)
  const y = (v: number) => CHART_HEIGHT - (v / top) * CHART_HEIGHT

  return (
    <div className="mt-3 rounded-lg border border-line bg-surface p-4">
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
