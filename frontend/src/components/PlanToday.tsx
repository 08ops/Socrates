import { Check } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, type Plan } from '../lib/api'
import { pages, span } from '../lib/plan'
import { openBook, openPlan } from '../lib/route'
import { SectionHead } from './Section'

/** Today's sessions from the timetable, for the library. Nothing when there are none. */
export default function PlanToday() {
  const [plan, setPlan] = useState<Plan | null>(null)
  useEffect(() => {
    api.plan().then(setPlan).catch(() => setPlan(null))
  }, [])
  const items = plan?.plan[plan.today] ?? []
  if (!plan || !items.length) return null
  return (
    <section className="mt-16" data-guide="plan-today">
      <SectionHead title="Today" count={items.length}>
        <button className="btn" onClick={openPlan}>
          Plan
        </button>
      </SectionHead>
      <ul className="divide-y divide-line border-y border-line">
        {items.map((i) => {
          const done = i.status === 'done'
          return (
            <li key={i.session_id}>
              <button onClick={() => openBook(i.book_id)} className="group flex w-full items-baseline gap-6 py-3 text-left">
                <span className={`w-28 shrink-0 text-sm tabular-nums ${done ? 'text-muted' : 'text-ink'}`}>{span(i.start, i.minutes)}</span>
                <span className={`min-w-0 flex-1 truncate font-serif text-lg leading-tight group-hover:underline ${done ? 'text-muted' : ''}`}>
                  {plan.books[i.book_id]?.title}
                </span>
                {i.target && <span className="shrink-0 text-sm text-muted tabular-nums">{pages(i.target)}</span>}
                <span className="w-5 shrink-0 self-center text-accent">{done && <Check size={16} />}</span>
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
