export interface Book {
  id: number
  title: string
  original_name: string
  page_count: number
  has_text: boolean
  last_page: number
  created_at: string
  opened_at: string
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

export type Mode = 'explain' | 'simplify' | 'socratic' | 'define' | 'ask' | 'book'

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
  created_at: string
}

export interface Notebook {
  id: number
  book_id: number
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
  upload: (file: File) => {
    const fd = new FormData()
    fd.append('file', file)
    return request<Book>('/api/books', { method: 'POST', body: fd })
  },
  updateBook: (id: number, patch: Partial<Pick<Book, 'last_page' | 'title'>>) =>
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

  chat: (id: number) => request<ChatMessage[]>(`/api/books/${id}/chat`),
  clearChat: (id: number) => request<{ ok: boolean }>(`/api/books/${id}/chat`, { method: 'DELETE' }),
  summaries: (id: number) => request<Summary[]>(`/api/books/${id}/summaries`),

  notebook: (bookId: number) => request<Notebook>(`/api/books/${bookId}/notebook`),
  saveNotebook: (id: number, body: { title?: string; content?: unknown }) =>
    request<{ ok: boolean; updated_at: string }>(`/api/notebooks/${id}`, json('PUT', body)),
  exportUrl: (id: number, format: 'pdf' | 'docx') => `/api/notebooks/${id}/export?format=${format}`,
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
