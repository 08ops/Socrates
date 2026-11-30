export interface Book {
  id: number
  title: string
  original_name: string
  page_count: number
  has_text: boolean
  last_page: number
  folder_id: number | null
  created_at: string
  opened_at: string
}

/** Progress over a group of books: a folder, or the whole library. */
export interface GroupTotals {
  books: number
  pages: number
  pages_read: number
  percent: number
  minutes: number
  minutes_week: number
  cards: number
  due: number
  quiz_average: number | null
  quizzes: number
}

export interface Folder extends GroupTotals {
  id: number
  name: string
  created_at: string
  book_ids: number[] // most recently opened first
}

/** A book an answer drew on, tagged B1, B2… in the answer's citations like [B1 p. 12]. */
export interface Source {
  tag: string
  book_id: number
  title: string
  pages: number[]
}

export interface LibraryHits {
  id: number
  title: string
  total: number // pages that match; only the best few are in hits
  hits: SearchHit[]
}

export interface LibrarySearch {
  books: LibraryHits[]
  searched: number
  scanned: number // books without a text layer, which can't be searched
  best: { book_id: number; page: number } | null
}

export interface Chapter {
  id: number
  book_id: number
  title: string
  level: number
  start_page: number
  end_page: number
  manual: boolean
  has_summary?: boolean
}

export type Mode = 'explain' | 'simplify' | 'socratic' | 'define' | 'ask' | 'summarize' | 'quiz' | 'book' | 'folder' | 'library'

/** Where a search or a "search my books" question looks. */
export type Scope = 'book' | 'folder' | 'library'

export interface SearchHit {
  page: number
  snippet: string // matches are marked [[like this]]
}

export interface ChatMessage {
  id: number
  book_id: number
  role: 'user' | 'model'
  content: string
  mode: Mode | null
  selection: string | null
  image: string | null
  page: number | null
  provider?: string | null
  sources?: string | null // JSON Source[] for answers from several books
  created_at: string
}

export interface Notebook {
  id: number
  book_id: number | null
  folder_id: number | null
  title: string
  content: string
  updated_at: string
}

export interface Summary {
  id: number
  chapter_id: number | null
  title: string
  start_page: number
  end_page: number
  style: SummaryStyle
  content: string
}

export type SummaryStyle = 'brief' | 'detailed' | 'keypoints'

export type HighlightColor = 'yellow' | 'green' | 'blue' | 'pink'

export interface Highlight {
  id: number
  book_id: number
  page: number
  text: string
  color: HighlightColor
  rects: number[][] // [x0, y0, x1, y1] as fractions of the page
  note: string
  created_at: string
}

export interface ModelDownload {
  model: string
  installed: boolean
  started: boolean
  done_bytes: number
  total_bytes: number
  running: boolean
  speed: number
  error: string
}

export interface LocalStatus {
  running: boolean
  ready: boolean
  models: string[]
  model: string
  url: string
  easy: boolean
  fallback: boolean
  download: ModelDownload
}

export interface Settings {
  has_key: boolean
  key_hint: string
  model: string
  deep_model: string
  backup_models: string[]
  groq: { has_key: boolean; key_hint: string; models: string[] }
  local: LocalStatus
}

export interface SettingsUpdate {
  api_key?: string
  model?: string
  deep_model?: string
  backup_models?: string[]
  groq_key?: string
  groq_models?: string[]
  local_model?: string
  local_easy?: boolean
  local_fallback?: boolean
}

export interface StudyChapter {
  chapter_id: number | null
  cards: number
  terms: number
  questions: number
  due: number
  best: number | null // best quiz score, %
  last: number | null
}

export interface StudyOverview {
  chapters: StudyChapter[]
  due: number
  cards: number
  questions: number
}

export interface StudyCard {
  id: number
  chapter_id: number | null
  kind: 'card' | 'term'
  front: string
  back: string
  page: number | null
  reps: number
  previews: string[] // what Again / Hard / Good / Easy would do, e.g. "10m", "1d"
}

export interface QuizQuestion {
  id: number
  chapter_id: number | null
  question: string
  options: string[]
  answer: number
  explanation: string
  page: number | null
}

export interface GlossaryTerm {
  id: number
  term: string
  definition: string
  page: number | null
  chapter_id: number | null
}

export interface ProgressDay {
  day: string // YYYY-MM-DD
  minutes: number
  reviews: number
  pages: number
}

export interface BookProgress {
  id: number
  pages_read: number
  percent: number
  minutes: number
  minutes_week: number
  cards: number
  due: number
  quiz_average: number | null
  quizzes: number
}

export interface Progress {
  streak: number
  today: { minutes: number; reviews: number }
  week: { minutes: number; reviews: number; pages: number }
  days: ProgressDay[]
  due: number
  totals: GroupTotals
  books: BookProgress[]
}

export interface Snip {
  name: string
  url: string
  page: number
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init)
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`
    try {
      const body = await res.json()
      if (body?.detail) msg = typeof body.detail === 'string' ? body.detail : JSON.stringify(body.detail)
    } catch {
      /* not JSON */
    }
    throw new Error(msg)
  }
  return res.json() as Promise<T>
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

export const api = {
  books: () => request<Book[]>('/api/books'),
  book: (id: number) => request<Book>(`/api/books/${id}`),
  upload: (file: File, folderId?: number | null) => {
    const fd = new FormData()
    fd.append('file', file)
    if (folderId) fd.append('folder_id', String(folderId))
    return request<Book>('/api/books', { method: 'POST', body: fd })
  },
  updateBook: (id: number, patch: Partial<Pick<Book, 'last_page' | 'title' | 'folder_id'>>) =>
    request<Book>(`/api/books/${id}`, json('PATCH', patch)),
  deleteBook: (id: number) => request<{ ok: boolean }>(`/api/books/${id}`, { method: 'DELETE' }),
  fileUrl: (id: number) => `/api/books/${id}/file`,
  pageText: (id: number, page: number) => request<{ page: number; text: string }>(`/api/books/${id}/pages/${page}/text`),
  search: (id: number, q: string, signal?: AbortSignal) =>
    request<{ results: SearchHit[]; searchable_pages: number }>(`/api/books/${id}/search?q=${encodeURIComponent(q)}`, { signal }),

  chapters: (id: number) => request<Chapter[]>(`/api/books/${id}/chapters`),
  addChapter: (id: number, c: { title: string; start_page: number; end_page: number }) =>
    request<Chapter>(`/api/books/${id}/chapters`, json('POST', c)),
  deleteChapter: (id: number, chapterId: number) =>
    request<{ ok: boolean }>(`/api/books/${id}/chapters/${chapterId}`, { method: 'DELETE' }),

  snip: (id: number, s: { page: number; x0: number; y0: number; x1: number; y1: number }) =>
    request<Snip>(`/api/books/${id}/snip`, json('POST', s)),

  highlights: (id: number) => request<Highlight[]>(`/api/books/${id}/highlights`),
  addHighlight: (id: number, h: Pick<Highlight, 'page' | 'text' | 'color' | 'rects'> & { note?: string }) =>
    request<Highlight>(`/api/books/${id}/highlights`, json('POST', h)),
  updateHighlight: (id: number, hid: number, patch: Partial<Pick<Highlight, 'color' | 'note'>>) =>
    request<Highlight>(`/api/books/${id}/highlights/${hid}`, json('PATCH', patch)),
  deleteHighlight: (id: number, hid: number) => request<{ ok: boolean }>(`/api/books/${id}/highlights/${hid}`, { method: 'DELETE' }),

  study: (id: number) => request<StudyOverview>(`/api/books/${id}/study`),
  makeStudySet: (id: number, chapterId: number) =>
    request<{ cards: number; questions: number; terms: number; provider: string | null; note: string | null }>(
      `/api/books/${id}/study/generate`,
      json('POST', { chapter_id: chapterId }),
    ),
  deleteStudySet: (id: number, chapterId: number) => request<{ ok: boolean }>(`/api/books/${id}/study/${chapterId}`, { method: 'DELETE' }),
  dueCards: (id: number) => request<StudyCard[]>(`/api/books/${id}/cards/due`),
  reviewCard: (cardId: number, grade: number) => request<StudyCard>(`/api/cards/${cardId}/review`, json('POST', { grade })),
  glossary: (id: number) => request<GlossaryTerm[]>(`/api/books/${id}/glossary`),
  quiz: (id: number, chapterId: number) => request<QuizQuestion[]>(`/api/books/${id}/quiz?chapter_id=${chapterId}`),
  saveQuizAttempt: (id: number, a: { chapter_id: number | null; score: number; total: number }) =>
    request<unknown>(`/api/books/${id}/quiz/attempts`, json('POST', a)),

  progress: (folderId?: number) => request<Progress>(`/api/progress${folderId ? `?folder_id=${folderId}` : ''}`),

  folders: () => request<Folder[]>('/api/folders'),
  folder: (id: number) => request<Folder>(`/api/folders/${id}`),
  createFolder: (name: string) => request<Folder>('/api/folders', json('POST', { name })),
  renameFolder: (id: number, name: string) => request<Folder>(`/api/folders/${id}`, json('PATCH', { name })),
  deleteFolder: (id: number) => request<{ ok: boolean }>(`/api/folders/${id}`, { method: 'DELETE' }),
  moveBook: (id: number, folderId: number | null) => request<Book>(`/api/books/${id}`, json('PATCH', { folder_id: folderId })),
  folderNotebook: (folderId: number) => request<Notebook>(`/api/folders/${folderId}/notebook`),
  searchLibrary: (q: string, folderId?: number | null, signal?: AbortSignal) =>
    request<LibrarySearch>(`/api/search?q=${encodeURIComponent(q)}${folderId ? `&folder_id=${folderId}` : ''}`, { signal }),
  /** keepalive lets the last report go out even while the page is closing. */
  activity: (id: number, body: { seconds: number; pages: number[] }) =>
    fetch(`/api/books/${id}/activity`, { ...json('POST', body), keepalive: true }).catch(() => undefined),

  chat: (id: number) => request<ChatMessage[]>(`/api/books/${id}/chat`),
  clearChat: (id: number) => request<{ ok: boolean }>(`/api/books/${id}/chat`, { method: 'DELETE' }),
  summaries: (id: number) => request<Summary[]>(`/api/books/${id}/summaries`),

  notebook: (bookId: number) => request<Notebook>(`/api/books/${bookId}/notebook`),
  /** content is Markdown. */
  saveNotebook: (id: number, body: { title?: string; content?: string }) =>
    request<{ ok: boolean; updated_at: string }>(`/api/notebooks/${id}`, json('PUT', body)),
  /** A PDF or Word file of the notes, made from the editor's document (so image sizes carry over). */
  exportNotebook: async (id: number, format: 'pdf' | 'docx', doc: unknown) => {
    const res = await fetch(`/api/notebooks/${id}/export`, json('POST', { format, doc }))
    if (!res.ok) throw new Error(`Export failed (${res.status})`)
    const type = format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    return new Blob([await res.arrayBuffer()], { type })
  },
  uploadImage: (file: File) => {
    const fd = new FormData()
    fd.append('file', file)
    return request<{ name: string; url: string }>('/api/images', { method: 'POST', body: fd })
  },

  settings: () => request<Settings>('/api/settings'),
  saveSettings: (s: SettingsUpdate) => request<Settings>('/api/settings', json('PUT', s)),
  models: () => request<{ name: string; display_name: string }[]>('/api/settings/models'),
  downloadProgress: () => request<ModelDownload>('/api/settings/local/download'),
  startDownload: () => request<ModelDownload>('/api/settings/local/download', { method: 'POST' }),
  pauseDownload: () => request<ModelDownload>('/api/settings/local/download', { method: 'DELETE' }),
}

export interface StreamHandlers {
  onEvent: (event: Record<string, unknown>) => void
  signal?: AbortSignal
}

/** POST a JSON body and read back a Server-Sent Events stream of JSON `data:` lines. */
export async function streamPost(url: string, body: unknown, { onEvent, signal }: StreamHandlers): Promise<void> {
  const res = await fetch(url, { ...json('POST', body), signal })
  if (!res.ok || !res.body) {
    let msg = `${res.status} ${res.statusText}`
    try {
      const b = await res.json()
      if (b?.detail) msg = b.detail
    } catch {
      /* ignore */
    }
    onEvent({ error: msg })
    return
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let idx
    while ((idx = buffer.indexOf('\n\n')) >= 0) {
      const raw = buffer.slice(0, idx)
      buffer = buffer.slice(idx + 2)
      const line = raw.split('\n').find((l) => l.startsWith('data: '))
      if (line) onEvent(JSON.parse(line.slice(6)))
    }
  }
}
