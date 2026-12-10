import type { Source } from './api'

/** The sources saved with an answer drawn from several books ([] if there are none). */
export function parseSources(raw?: string | null): Source[] {
  if (!raw) return []
  try {
    const list = JSON.parse(raw)
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

/** A title short enough for a citation chip, cut at a word. */
export function shortTitle(title: string, max = 28) {
  const t = title.replace(/[[\]]/g, '').trim()
  if (t.length <= max) return t
  const cut = t.slice(0, max)
  return `${cut.slice(0, cut.lastIndexOf(' ') > max / 2 ? cut.lastIndexOf(' ') : max).trimEnd()}…`
}

// "[B1 p. 12]", "[B1, pp. 3–5; B2 p. 9]", "[B2]", and "B1 p. 12" without brackets.
const CITATION = /\[([^[\]\n]{1,160}?)\](?!\()|\bB(\d{1,2}),?\s*(pp?\.)\s?(\d{1,4})(?:\s?[–-]\s?(\d{1,4}))?/g
const TAG = /\bB(\d{1,2})\b(?:,?\s*(pp?\.)\s?(\d{1,4})(?:\s?[–-]\s?(\d{1,4}))?)?/g

type Cite = (src: Source, pages: string, first: number) => string

/** Rewrite every citation of a known tag; code and maths are left alone. */
function rewrite(md: string, sources: Source[], cite: Cite, group: (parts: string) => string) {
  const byTag = new Map(sources.map((s) => [s.tag, s]))
  const one = (n: string, pp?: string, a?: string, b?: string) => {
    const src = byTag.get(`B${n}`)
    if (!src) return null
    const first = a ? Number(a) : (src.pages[0] ?? 1)
    const pages = a ? `${pp === 'pp.' || b ? 'pp.' : 'p.'} ${a}${b ? `–${b}` : ''}` : ''
    return cite(src, pages, first)
  }
  const outside = (part: string) =>
    part.replace(CITATION, (whole, inner?: string, n?: string, pp?: string, a?: string, b?: string) => {
      if (inner === undefined) return one(n!, pp, a, b) ?? whole
      let known = false
      const out = inner.replace(TAG, (tok, tn: string, tpp?: string, ta?: string, tb?: string) => {
        const r = one(tn, tpp, ta, tb)
        if (r === null) return tok
        known = true
        return r
      })
      return known ? group(out) : whole
    })
  return md
    .split(/(```[\s\S]*?```|`[^`]*`|\$\$[\s\S]*?\$\$|\$[^$\n]*\$)/)
    .map((part, i) => (i % 2 ? part : outside(part)))
    .join('')
}

/** Citations become links "#src-<book>-<page>" (shown as chips that open the book there). */
export const linkSources = (md: string, sources: Source[]) =>
  rewrite(
    md,
    sources,
    (src, pages, first) => `[${shortTitle(src.title)}${pages ? `, ${pages}` : ''}](#src-${src.book_id}-${first})`,
    (parts) => parts,
  )

/** Citations as plain text, e.g. "(Mechanics, p. 12)", for notes that outlive the chat. */
export const citeSources = (md: string, sources: Source[]) =>
  rewrite(
    md,
    sources,
    (src, pages) => `${src.title}${pages ? `, ${pages}` : ''}`,
    (parts) => `(${parts})`,
  )

/** "pp. 3, 12" for a source's pages. */
export const pageList = (pages: number[]) => (pages.length === 1 ? `p. ${pages[0]}` : `pp. ${pages.join(', ')}`)
