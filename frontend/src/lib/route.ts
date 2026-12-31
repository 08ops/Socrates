import type { CourseRef } from './api'

/**
 * Hash routes: #/ (library), #/folder/3, #/book/5?page=12&q=words&ask=question&scope=library, #/book/5/notes?note=12,
 * #/study, #/study/folder/3, #/notes, #/notes/folder/3?note=12 (also /book/5 and /unfiled), #/plan, #/settings/appearance
 */

export const SETTINGS_SECTIONS = ['appearance', 'text', 'reading', 'socrates', 'ai', 'study', 'updates', 'feedback', 'about'] as const
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]

export interface BookOptions {
  page?: number // open at this page instead of where the student left off
  q?: string // open the Search tab with these words
  ask?: string // ask Socrates this straight away…
  scope?: 'folder' | 'library' // …searching these books
}

/** Which notes the Notes page lists. */
export type NotesPlace = { kind: 'all' } | { kind: 'unfiled' } | { kind: 'folder'; id: number } | { kind: 'book'; id: number }

export type Route =
  | { view: 'library' }
  | { view: 'notes'; place: NotesPlace; note: number | null }
  | { view: 'folder'; id: number }
  | ({ view: 'book'; id: number } & BookOptions)
  | { view: 'bookNotes'; id: number; note: number | null } // a book's notes, read like the book
  | { view: 'study'; course: CourseRef | null } // null: every course
  | { view: 'plan' }
  | { view: 'settings'; section: SettingsSection }

export function parseRoute(hash = window.location.hash): Route {
  const [path, query = ''] = hash.replace(/^#/, '').split('?')
  const settings = path.match(/^\/settings(?:\/(\w+))?/)
  if (settings) {
    const section = SETTINGS_SECTIONS.find((s) => s === settings[1]) ?? 'appearance'
    return { view: 'settings', section }
  }
  const notes = path.match(/^\/notes(?:\/(unfiled|folder|book)(?:\/(\d+))?)?/)
  if (notes) {
    const note = Number(new URLSearchParams(query).get('note')) || null
    const kind = notes[1]
    const place: NotesPlace =
      kind === 'unfiled' ? { kind } : (kind === 'folder' || kind === 'book') && notes[2] ? { kind, id: Number(notes[2]) } : { kind: 'all' }
    return { view: 'notes', place, note }
  }
  if (/^\/plan\b/.test(path)) return { view: 'plan' }
  const folder = path.match(/^\/folder\/(\d+)/)
  if (folder) return { view: 'folder', id: Number(folder[1]) }
  const study = path.match(/^\/study(?:\/(folder|book)\/(\d+))?/)
  if (study) return { view: 'study', course: study[1] ? { kind: study[1] as CourseRef['kind'], id: Number(study[2]) } : null }
  const book = path.match(/^\/book\/(\d+)(\/study|\/notes)?/)
  if (!book) return { view: 'library' }
  const params = new URLSearchParams(query)
  if (book[2] === '/notes') return { view: 'bookNotes', id: Number(book[1]), note: Number(params.get('note')) || null }
  if (book[2]) return { view: 'study', course: { kind: 'book', id: Number(book[1]) } } // older links
  const page = Number(params.get('page')) || undefined
  const scope = params.get('scope')
  return {
    view: 'book',
    id: Number(book[1]),
    page,
    q: params.get('q') || undefined,
    ask: params.get('ask') || undefined,
    scope: scope === 'folder' || scope === 'library' ? scope : undefined,
  }
}

export function bookHash(id: number, o: BookOptions = {}) {
  const params = new URLSearchParams()
  if (o.page) params.set('page', String(o.page))
  if (o.q) params.set('q', o.q)
  if (o.ask) params.set('ask', o.ask)
  if (o.scope) params.set('scope', o.scope)
  const query = params.toString()
  return `#/book/${id}${query ? `?${query}` : ''}`
}

export const openBook = (id: number, o?: BookOptions) => {
  window.location.hash = bookHash(id, o)
}
export const bookNotesHash = (id: number, note?: number | null) => `#/book/${id}/notes${note ? `?note=${note}` : ''}`
/** A book's notes, side by side, read like the book. */
export const openBookNotes = (id: number, note?: number | null) => {
  window.location.hash = bookNotesHash(id, note)
}
/** Note which of a book's notes is showing, without adding a step to Back. */
export const showBookNote = (id: number, note: number | null) => window.history.replaceState(window.history.state, '', bookNotesHash(id, note))
export const openFolder = (id: number) => {
  window.location.hash = `#/folder/${id}`
}
/** The study page for a course, or the list of every course. */
export const openStudy = (course?: CourseRef) => {
  window.location.hash = course ? `#/study/${course.kind}/${course.id}` : '#/study'
}
export function notesHash(place: NotesPlace = { kind: 'all' }, note?: number | null) {
  const path = place.kind === 'all' ? '' : place.kind === 'unfiled' ? '/unfiled' : `/${place.kind}/${place.id}`
  return `#/notes${path}${note ? `?note=${note}` : ''}`
}
/** The Notes page, showing these notes (and this one open). */
export const openNotes = (place?: NotesPlace, note?: number | null) => {
  window.location.hash = notesHash(place, note)
}
/** Change the open note without adding a step to Back. */
export const showNote = (place: NotesPlace, note: number | null) => {
  window.history.replaceState(window.history.state, '', notesHash(place, note))
  window.dispatchEvent(new HashChangeEvent('hashchange'))
}
/** The reading timetable. */
export const openPlan = () => {
  window.location.hash = '#/plan'
}
export const openLibrary = () => {
  window.location.hash = ''
}

/**
 * Settings, at a section. Remembers the page it was opened from, so Back returns there. Moving between
 * sections replaces the history entry instead of adding one, so Back still leaves Settings in one step.
 */
export const openSettings = (section?: SettingsSection) => {
  if (parseRoute().view === 'settings') {
    if (section) showSettingsSection(section)
    return
  }
  const from = window.location.hash || '#/'
  window.location.hash = `#/settings${section ? `/${section}` : ''}`
  window.history.replaceState({ from }, '')
}
export const showSettingsSection = (section: SettingsSection) => {
  window.history.replaceState(window.history.state, '', `#/settings/${section}`)
  window.dispatchEvent(new HashChangeEvent('hashchange'))
}
/** Where Settings was opened from, if it was opened from inside Socrates. */
export const settingsOpenedFrom = (): string | null => (window.history.state as { from?: string } | null)?.from ?? null
export const leaveSettings = () => {
  if (settingsOpenedFrom()) window.history.back()
  else openLibrary()
}

/** Drop one-time options (like "ask this") from the address, so reloading doesn't repeat them. */
export const settleBookRoute = (id: number) => window.history.replaceState(null, '', bookHash(id))
