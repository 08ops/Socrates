/** Times and dates for the reading timetable. Days are YYYY-MM-DD in this computer's time zone. */

export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

/** 18:30 from minutes after midnight. */
export const clock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`

export const span = (start: number, minutes: number) => `${clock(start)}–${clock(start + minutes)}`

/** 45 min, 1 h, 1 h 30 */
export const duration = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60}` : ''}`)

const toDate = (iso: string) => new Date(`${iso}T12:00:00`)

export const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

export const addDays = (iso: string, n: number) => {
  const d = toDate(iso)
  d.setDate(d.getDate() + n)
  return isoDay(d)
}

export const formatDay = (iso: string, o: Intl.DateTimeFormatOptions) => toDate(iso).toLocaleDateString(undefined, o)

/** Days from one date to another. */
export const daysBetween = (from: string, to: string) => Math.round((toDate(to).getTime() - toDate(from).getTime()) / 86400000)

export const pages = (t: { first: number; last: number }) => (t.first === t.last ? `p. ${t.first}` : `pp. ${t.first}–${t.last}`)

/** Minutes after midnight now. */
export const nowMinutes = () => {
  const d = new Date()
  return d.getHours() * 60 + d.getMinutes()
}
