/** Hash routes: #/ (library), #/folder/3, #/book/5, #/book/5/study, #/book/5?page=12&q=words&ask=question&scope=library */

export interface BookOptions {
  tab?: 'study'
  page?: number // open at this page instead of where the student left off
  q?: string // open the Search tab with these words
  ask?: string // ask Socrates this straight away…
  scope?: 'folder' | 'library' // …searching these books
}

export type Route = { view: 'library' } | { view: 'folder'; id: number } | ({ view: 'book'; id: number } & BookOptions)

export function parseRoute(hash = window.location.hash): Route {
  const [path, query = ''] = hash.replace(/^#/, '').split('?')
  const folder = path.match(/^\/folder\/(\d+)/)
  if (folder) return { view: 'folder', id: Number(folder[1]) }
  const book = path.match(/^\/book\/(\d+)(\/study)?/)
  if (!book) return { view: 'library' }
  const params = new URLSearchParams(query)
  const page = Number(params.get('page')) || undefined
  const scope = params.get('scope')
  return {
    view: 'book',
    id: Number(book[1]),
    tab: book[2] ? 'study' : undefined,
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
  return `#/book/${id}${o.tab ? `/${o.tab}` : ''}${query ? `?${query}` : ''}`
}

export const openBook = (id: number, o?: BookOptions) => {
  window.location.hash = bookHash(id, o)
}
export const openFolder = (id: number) => {
  window.location.hash = `#/folder/${id}`
}
export const openLibrary = () => {
  window.location.hash = ''
}

/** Drop one-time options (like "ask this") from the address, so reloading doesn't repeat them. */
export const settleBookRoute = (id: number) => window.history.replaceState(null, '', bookHash(id))
