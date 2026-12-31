import { api, type Highlight, type HighlightPatch, type NewHighlight, type NoteRender, type SearchResults, type Snip, type SnipBox } from './api'

/** What the reader reads: a book, or one of its notes laid out as pages. Both are read, searched and highlighted alike. */
export interface PageSource {
  url: string
  pageText: (page: number) => Promise<{ page: number; text: string }>
  pagePictures: (page: number) => Promise<number[][]>
  snip: (box: SnipBox) => Promise<Snip>
  search: (q: string, signal?: AbortSignal) => Promise<SearchResults>
  highlights: () => Promise<Highlight[]>
  addHighlight: (h: NewHighlight) => Promise<Highlight & { merged: number[] }>
  updateHighlight: (hid: number, patch: HighlightPatch) => Promise<Highlight>
  deleteHighlight: (hid: number) => Promise<{ ok: boolean }>
}

export const bookPages = (id: number): PageSource => ({
  url: api.bookDataUrl(id),
  pageText: (p) => api.pageText(id, p),
  pagePictures: (p) => api.pagePictures(id, p),
  snip: (box) => api.snip(id, box),
  search: (q, signal) => api.search(id, q, signal),
  highlights: () => api.highlights(id),
  addHighlight: (h) => api.addHighlight(id, h),
  updateHighlight: (hid, patch) => api.updateHighlight(id, hid, patch),
  deleteHighlight: (hid) => api.deleteHighlight(id, hid),
})

export const notePages = (note: NoteRender): PageSource => ({
  url: api.notePdfUrl(note.id, note.version),
  pageText: (p) => api.notePageText(note.id, p),
  pagePictures: (p) => api.notePagePictures(note.id, p),
  snip: (box) => api.noteSnip(note.id, box),
  search: (q, signal) => api.noteSearch(note.id, q, signal),
  highlights: () => api.noteHighlights(note.id),
  addHighlight: (h) => api.addNoteHighlight(note.id, h),
  updateHighlight: (hid, patch) => api.updateNoteHighlight(note.id, hid, patch),
  deleteHighlight: (hid) => api.deleteNoteHighlight(note.id, hid),
})
