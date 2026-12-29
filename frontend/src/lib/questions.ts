/** Questions printed in a book, as the reader marks them (components/QuestionMarks). */
import type { PageQuestion, QuestionPart, SavedQuestion } from './api'

/** A question on a page: one Socrates found there, or one saved from words the student selected. */
export interface MarkedQuestion {
  page: number
  label: string
  text: string
  lead: string
  answer: string
  parts: QuestionPart[]
  picture: boolean | null // null: not known (Socrates works it out)
  box: number[]
  savedId: number | null
}

/** How much of the smaller of two boxes the other covers (0..1). */
export function overlap(a: number[], b: number[]) {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0])
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1])
  if (w <= 0 || h <= 0) return 0
  return (w * h) / (Math.min((a[2] - a[0]) * (a[3] - a[1]), (b[2] - b[0]) * (b[3] - b[1])) || 1e-9)
}

/** The page's questions, each the saved one it is (if any), and the saved ones Socrates didn't find there. */
export function pageMarks(page: number, found: PageQuestion[], saved: SavedQuestion[]): MarkedQuestion[] {
  const mine = saved.filter((s) => s.page === page && s.box)
  const used = new Set<number>()
  const out: MarkedQuestion[] = found.map((q) => {
    const s = mine.find((x) => !used.has(x.id) && overlap(x.box!, q.box) >= 0.5)
    if (s) used.add(s.id)
    return { page, label: q.label, text: q.text, lead: q.lead, answer: q.answer, parts: q.parts, picture: q.picture, box: q.box, savedId: s?.id ?? null }
  })
  for (const s of mine)
    if (!used.has(s.id)) out.push({ page, label: s.label, text: s.text, lead: '', answer: '', parts: s.parts, picture: null, box: s.box!, savedId: s.id })
  return out
}
