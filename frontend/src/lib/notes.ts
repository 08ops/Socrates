import type { NoteSummary } from './api'

/** Marks a note being dragged from a list (to file it somewhere). Carries the note's id. */
export const NOTE_ITEM_DRAG = 'application/x-socrates-note-item'

const firstLine = (text: string) => text.split('\n', 1)[0].trim()

/** What a note is called in lists: its title, or else its first line. */
export const noteLabel = (n: Pick<NoteSummary, 'title' | 'text'>) => n.title.trim() || firstLine(n.text).slice(0, 120) || 'New note'

/** The text under the label: everything after the first line when that line is the label. */
export function notePreview(n: Pick<NoteSummary, 'title' | 'text'>) {
  const text = n.title.trim() ? n.text : n.text.slice(firstLine(n.text).length)
  return text.replace(/\s*\n\s*/g, ' · ').replace(/^ · /, '').trim()
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
const DAY = 86_400_000

/** A short date for lists: "14:05" today, "Yesterday", "Mon" this week, "3 Dec", "3 Dec 2025". */
export function noteWhen(iso: string, now = new Date()) {
  const d = new Date(iso)
  const days = Math.round((startOfDay(now) - startOfDay(d)) / DAY)
  if (days <= 0) return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  if (days === 1) return 'Yesterday'
  if (days < 7) return d.toLocaleDateString(undefined, { weekday: 'short' })
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) })
}

/** "Edited 14:05", "Edited yesterday", "Edited 3 Dec". */
export function editedWhen(iso: string) {
  const w = noteWhen(iso)
  return `Edited ${w === 'Yesterday' ? 'yesterday' : /^\d{1,2}:\d{2}/.test(w) ? `at ${w}` : w}`
}

/** Notes under date headings, newest first: Today, Yesterday, Previous 7 days, then by month. */
export function groupByDate<T extends Pick<NoteSummary, 'updated_at'>>(notes: T[], now = new Date()): { label: string; notes: T[] }[] {
  const groups: { label: string; notes: T[] }[] = []
  for (const n of notes) {
    const d = new Date(n.updated_at)
    const days = Math.round((startOfDay(now) - startOfDay(d)) / DAY)
    const label =
      days <= 0
        ? 'Today'
        : days === 1
          ? 'Yesterday'
          : days < 7
            ? 'Previous 7 days'
            : d.toLocaleDateString(undefined, { month: 'long', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) })
    const last = groups[groups.length - 1]
    if (last?.label === label) last.notes.push(n)
    else groups.push({ label, notes: [n] })
  }
  return groups
}

/** Keep a list newest first after a note was saved (it moves to the top) or added. */
export function upsert(list: NoteSummary[], n: NoteSummary) {
  return [n, ...list.filter((x) => x.id !== n.id)].sort((a, b) => b.updated_at.localeCompare(a.updated_at))
}
