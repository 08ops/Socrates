import { OFFLINE, offlineRequest, remember, writeOffline } from './offline'
import { fetchFile } from './transport'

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

export type Mode = 'explain' | 'simplify' | 'socratic' | 'define' | 'ask' | 'summarize' | 'quiz' | 'answers' | 'process' | 'book' | 'folder' | 'library'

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
  quote?: string | null // the part of an earlier answer this question replies to
  image: string | null
  page: number | null
  note_id?: number | null // asked on the notes page, about this note
  provider?: string | null
  sources?: string | null // JSON Source[] for answers from several books
  created_at: string
}

/** A note as listed: its words without Markdown, and where it belongs. */
export interface NoteSummary {
  id: number
  title: string // '' shows the first line instead
  text: string // plain text: the start, or the part around a search match
  images: number
  book_id: number | null
  book_title: string | null
  folder_id: number | null // set for a folder's own notes
  in_folder_id: number | null // the folder it shows up in: its own, or its book's
  folder_name: string | null
  created_at: string
  updated_at: string
}

/** A book's formula sheet so far. */
/** The notes highlights can be written into, and how many highlights each doesn't have yet. */
export interface HighlightSummaryState {
  highlights: number
  notes: { id: number; title: string; updated_at: string; folder: boolean; new: number }[] // most recently changed first
  last_note_id: number | null // the note last added to
  running: boolean
  draft: DraftWaiting | null // written, and waiting to be added
}

export interface ProcessesState {
  pages: number // in the whole book
  chapter: { title: string; from: number; to: number } | null // the one the page asked about is in
  notes: { id: number; title: string; folder: boolean; left: { chapter: number; book: number } }[] // pages still to go through
  last_note_id: number | null // the note last added to
  running: boolean
  draft: DraftWaiting | null // written, and waiting to be added
}

/** One part of a preview: a chapter's worth, put under that chapter's heading in the note. */
export interface DraftPart {
  heading: string // "" for none
  markdown: string
  pages: number[] // [first, last] it was written from, or []
}

export type DraftKind = 'summary' | 'highlights' | 'processes' | 'answer'

export interface NoteTarget {
  id: number
  title: string
  folder: boolean
}

/** What a feature wrote for a note, before it goes in (a preview). */
export interface Draft {
  id: number
  kind: DraftKind
  note_id: number | null // null: a new note
  title: string // a new note's title
  parts: DraftPart[]
  before: string // Markdown put in before it (an answer's passage)
  after: string // and after it (its credit)
  source: Record<string, unknown>
  running: boolean // still being written
  targets: NoteTarget[] // the notes it can go into
}

export interface DraftWaiting {
  id: number
  note_id: number | null
  parts: number
}

export interface FormulaState {
  count: number
  note_id: number | null
  pages_read: number
  running: boolean
}

export interface Note extends NoteSummary {
  content: string // Markdown (older notes: TipTap JSON until next saved)
}

/** Where a note belongs: a book, a folder as a whole, or neither. */
export interface NotePlace {
  book_id: number | null
  folder_id: number | null
}

export interface NoteQuery {
  book_id?: number
  folder_id?: number
  unfiled?: boolean
  quoting?: boolean // with book_id: also the folder's notes that quote the book
  q?: string
}

/** A note laid out as pages, to read like a book. */
export interface NoteRender {
  id: number
  title: string
  book_id: number | null
  version: string // changes when the note does
  page_count: number
  contents: Chapter[] // its headings
}

export interface SearchResults {
  results: SearchHit[]
  searchable_pages: number
}
export type SnipBox = { page: number; x0: number; y0: number; x1: number; y1: number }
export type NewHighlight = Pick<Highlight, 'page' | 'color' | 'rects'> & Partial<Pick<Highlight, 'text' | 'note' | 'kind' | 'image'>>
export type HighlightPatch = Partial<Pick<Highlight, 'color' | 'note'>>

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
  kind: 'text' | 'area' // area: a box around a picture (text holds any words inside it)
  image: string // an area's picture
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
  tutor: TutorSettings
  study: StudySettings
  app: { version: string; data_dir: string; tour_done: boolean }
}

export type AnswerLength = 'short' | 'balanced' | 'detailed'
export type Level = '' | 'beginner' | 'intermediate' | 'advanced' // '' lets Socrates judge
export type StudySetSize = 'fewer' | 'standard' | 'more'

export interface TutorSettings {
  answer_length: AnswerLength
  level: Level
  language: string // '' answers in the student's language
}

export interface StudySettings {
  session_cards: number
  session_quiz: number
  session_practice: number
  session_saved: number
  set_size: StudySetSize
}

export interface SettingsUpdate {
  api_key?: string
  model?: string
  deep_model?: string
  backup_models?: string[]
  groq_key?: string
  groq_models?: string[]
  local_model?: string
  ollama_url?: string
  local_easy?: boolean
  local_fallback?: boolean
  answer_length?: AnswerLength
  level?: Level
  language?: string
  session_cards?: number
  session_quiz?: number
  session_practice?: number
  session_saved?: number
  set_size?: StudySetSize
  auto_update?: boolean
  tour_done?: boolean
}

/** Settings > Updates (backend/app/services/updates.py). */
export interface UpdateStatus {
  current: string // '' when run from source
  kind: 'installer' | 'portable' | 'source' | 'store'
  checking: boolean
  checked_at: number // seconds since 1970; 0 = not yet
  error: string
  latest: { version: string; notes: string; published_at: string; url: string; size: number } | null
  available: boolean
  download: { running: boolean; done_bytes: number; total_bytes: number; speed: number; error: string; ready: boolean }
  auto: boolean
}

/** A course: a folder of books, or one book on its own. */
export interface CourseRef {
  kind: 'folder' | 'book'
  id: number
}

/** Flashcards and terms by how well they're known. */
export interface Mastery {
  new: number
  learning: number
  mastered: number
}

export interface CourseSummary extends CourseRef {
  name: string
  subjects: string[] // the kinds of material its study sets were made for, most first ("Computing")
  practice_label: string // what its practice tasks are called ("Problems"), or "Practice" for a mix
  books: number
  due: number
  cards: number
  terms: number
  questions: number
  practice: number
  practice_due: number
  saved: number // questions saved from the books
  saved_due: number
  mastery: Mastery
  quiz_average: number | null
  quizzes: number
}

/** What has been made for one chapter. */
export interface StudyChapter {
  id: number
  title: string
  level: number
  manual: boolean
  start_page: number
  end_page: number
  subject: string | null // the kind of material its set was made for
  practice_label: string
  cards: number
  terms: number
  practice: number
  saved: number
  saved_due: number
  questions: number
  due: number
  best: number | null // best quiz score, %
  last: number | null
}

export interface CourseDetail extends CourseSummary {
  materials: { id: number; title: string; page_count: number; has_text: boolean; chapters: StudyChapter[] }[]
}

export type SessionKind = 'mixed' | 'cards' | 'quiz' | 'practice' | 'saved'

export type SessionItem =
  | { type: 'card'; card: StudyCard; book_title: string }
  | { type: 'practice'; card: StudyCard; book_title: string; label: string } // label: the kind of task, "Problem", or a saved question's number
  | { type: 'quiz'; question: QuizQuestion; book_title: string }

export interface StudySession {
  course: CourseRef & { name: string }
  practice_label: string
  items: SessionItem[]
}

export interface StudyCard {
  id: number
  book_id: number
  chapter_id: number | null
  kind: 'card' | 'term' | 'practice'
  front: string
  back: string
  page: number | null
  origin: '' | 'book' // book: a question saved from the book
  label: string
  image: string // a saved question as printed
  reps: number
  previews: string[] // what Again / Hard / Good / Easy would do, e.g. "10m", "1d"
}

export interface QuizQuestion {
  id: number
  book_id: number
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
  notes: number
}

export interface Progress {
  streak: number
  today: { minutes: number; reviews: number }
  week: { minutes: number; reviews: number; pages: number }
  days: ProgressDay[] // the last 14, for the chart and the table
  year: ProgressDay[] // the last 53 weeks, for the calendar
  due: number
  totals: GroupTotals
  books: BookProgress[]
}

export interface Snip {
  name: string
  url: string
  page: number
}

/** A picture, diagram or chart printed on a page: where it is ([x0, y0, x1, y1] fractions of the page) and its caption. */
export interface PageFigure {
  box: number[]
  label: string // "Figure 2.1", or "" when it has no caption
  caption: string
}

/** A table printed on a page: where it is, its caption (or the title over it) and its cells, the first row its head. */
export interface PageTable extends PageFigure {
  rows: string[][]
}

/** Where a question is: its lines on each page it's on, as [x0, y0, x1, y1] fractions of the page. */
export interface QuestionPart {
  page: number
  rects: number[][]
}

/** A question printed on a page (an exercise, a problem, a question in the text), found by Socrates. */
export interface PageQuestion {
  label: string // its number in the book, "Exercise 2.1"; '' for a question in the text
  text: string
  lead: string // the instructions it comes under, "Solve each equation."
  answer: string // the book's own, when it gives one
  parts: QuestionPart[]
  picture: boolean // its words alone lose something (formulas, a figure)
  box: number[] // around its lines on the page it starts on
  saved: number | null
}

/** A question saved to study. */
export interface SavedQuestion {
  id: number
  book_id: number
  chapter_id: number | null
  page: number | null
  label: string
  text: string
  image: string // the question as printed
  parts: QuestionPart[]
  box: number[] | null
  due: number
  reps: number
}

/** The order to read a folder's books in: the AI's, from what each covers, or the student's own. */
export interface ReadingOrder {
  order: number[] | null // book ids, the one to read first first; null until arranged
  why: Record<string, string> // book id → why it sits there
  builds_on: Record<string, number[]> // book id → earlier books it uses
  new: number[] // put in the folder since it was arranged (at the end of order)
  stale: boolean // has new books, so it wants arranging again
  manual: boolean // the student has moved books since
  provider: string | null
}

/** A reading session on the weekly timetable (start in minutes after midnight; weekday 0 is Monday). */
export interface PlanSession {
  id: number
  book_id: number
  weekday: number
  start: number
  minutes: number
}

export type PlanStatus = 'done' | 'missed' | 'upcoming' | 'none' // none: a past day before the session was added

/** One session on one day of the week shown, with the pages it should cover if its book has a goal. */
export interface PlanItem {
  session_id: number
  book_id: number
  start: number
  minutes: number
  status: PlanStatus
  read_minutes: number
  target: { first: number; last: number } | null
}

export interface PlanGoal {
  book_id: number
  title: string
  end_page: number
  label: string
  deadline: string
  position: number
  progress: number // 0…1 from where the goal was set to its last page
  pages_left: number
  sessions_left: number
  pages_per_session: number
  minutes_needed: number
  session_minutes: number
  status: 'done' | 'overdue' | 'no_sessions' | 'tight' | 'on_track'
}

export interface Plan {
  today: string
  days: string[] // the week shown, Monday first
  sessions: PlanSession[]
  plan: Record<string, PlanItem[]>
  goals: PlanGoal[]
  books: Record<string, { id: number; title: string; page_count: number; last_page: number; original_name: string }>
}

/** Phone access (Settings → Phone): the computer serving Socrates to paired phones over Wi-Fi. */
export interface PhoneStatus {
  enabled: boolean
  running: boolean
  error: string
  port: number
  /** The secure (https) one, for an iPhone's home screen app that keeps books; 0 when there isn't one. */
  secure_port: number
  addresses: string[]
  code: string
  devices: { id: string; name: string; paired_at: number; seen_at: number }[]
}

export { ON_PHONE } from './phone'

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  if (OFFLINE) return offlineRequest<T>(url, init) // the phone's copy (lib/offline.ts)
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
  const data = (await res.json()) as T
  remember(url, init, data)
  return data
}

const courseQuery = (c: CourseRef) => `${c.kind}_id=${c.id}`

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
  /** The book for the reader, disguised on the way (read it with fetchFile from lib/transport). */
  bookDataUrl: (id: number) => `/api/books/${id}/data`,
  pageText: (id: number, page: number) => request<{ page: number; text: string }>(`/api/books/${id}/pages/${page}/text`),
  search: (id: number, q: string, signal?: AbortSignal) => request<SearchResults>(`/api/books/${id}/search?q=${encodeURIComponent(q)}`, { signal }),

  chapters: (id: number) => request<Chapter[]>(`/api/books/${id}/chapters`),
  addChapter: (id: number, c: { title: string; start_page: number; end_page: number }) =>
    request<Chapter>(`/api/books/${id}/chapters`, json('POST', c)),
  deleteChapter: (id: number, chapterId: number) =>
    request<{ ok: boolean }>(`/api/books/${id}/chapters/${chapterId}`, { method: 'DELETE' }),

  snip: (id: number, s: SnipBox) => request<Snip>(`/api/books/${id}/snip`, json('POST', s)),

  highlights: (id: number) => request<Highlight[]>(`/api/books/${id}/highlights`),
  addHighlight: (id: number, h: NewHighlight) =>
    // One over highlights already there joins them: `merged` are the ones it took in (now gone).
    request<Highlight & { merged: number[] }>(`/api/books/${id}/highlights`, json('POST', h)),
  /** Where the pictures are on a page, as [x0, y0, x1, y1] fractions of it. */
  pagePictures: (id: number, page: number) => request<number[][]>(`/api/books/${id}/pages/${page}/pictures`),
  pageFigures: (id: number, page: number) => request<PageFigure[]>(`/api/books/${id}/pages/${page}/figures`),
  pageTables: (id: number, page: number) => request<PageTable[]>(`/api/books/${id}/pages/${page}/tables`),

  pageQuestions: (id: number, page: number) => request<PageQuestion[]>(`/api/books/${id}/pages/${page}/questions`),
  savedQuestions: (id: number) => request<SavedQuestion[]>(`/api/books/${id}/questions`),
  saveQuestion: (id: number, q: { text: string; label?: string; lead?: string; answer?: string; parts: QuestionPart[]; picture?: boolean | null }) =>
    request<SavedQuestion>(`/api/books/${id}/questions`, json('POST', q)),
  /** Every question on the page saved; the page's questions come back. */
  saveAllQuestions: (id: number, page: number) => request<PageQuestion[]>(`/api/books/${id}/pages/${page}/questions/save-all`, { method: 'POST' }),
  unsaveQuestion: (id: number, qid: number) => request<{ ok: boolean }>(`/api/books/${id}/questions/${qid}`, { method: 'DELETE' }),
  questionPicture: (id: number, parts: QuestionPart[]) => request<Snip>(`/api/books/${id}/questions/picture`, json('POST', { parts })),
  updateHighlight: (id: number, hid: number, patch: HighlightPatch) => request<Highlight>(`/api/books/${id}/highlights/${hid}`, json('PATCH', patch)),
  deleteHighlight: (id: number, hid: number) => request<{ ok: boolean }>(`/api/books/${id}/highlights/${hid}`, { method: 'DELETE' }),

  makeStudySet: (id: number, chapterId: number) =>
    request<{ cards: number; questions: number; terms: number; practice: number; subject: string; provider: string | null; note: string | null }>(
      `/api/books/${id}/study/generate`,
      json('POST', { chapter_id: chapterId }),
    ),
  deleteStudySet: (id: number, chapterId: number) => request<{ ok: boolean }>(`/api/books/${id}/study/${chapterId}`, { method: 'DELETE' }),
  reviewCard: (cardId: number, grade: number) => request<StudyCard>(`/api/cards/${cardId}/review`, json('POST', { grade })),
  glossary: (id: number) => request<GlossaryTerm[]>(`/api/books/${id}/glossary`),
  saveQuizAttempt: (id: number, a: { chapter_id: number | null; score: number; total: number }) =>
    request<unknown>(`/api/books/${id}/quiz/attempts`, json('POST', a)),

  studyCourses: () => request<CourseSummary[]>('/api/study/courses'),
  studyCourse: (c: CourseRef) => request<CourseDetail>(`/api/study/course?${courseQuery(c)}`),
  studySession: (c: CourseRef, kind: SessionKind, chapterId?: number) =>
    request<StudySession>(`/api/study/session?${courseQuery(c)}&kind=${kind}${chapterId ? `&chapter_id=${chapterId}` : ''}`),

  progress: (folderId?: number) => request<Progress>(`/api/progress${folderId ? `?folder_id=${folderId}` : ''}`),

  folders: () => request<Folder[]>('/api/folders'),
  folder: (id: number) => request<Folder>(`/api/folders/${id}`),
  createFolder: (name: string) => request<Folder>('/api/folders', json('POST', { name })),
  renameFolder: (id: number, name: string) => request<Folder>(`/api/folders/${id}`, json('PATCH', { name })),
  deleteFolder: (id: number) => request<{ ok: boolean }>(`/api/folders/${id}`, { method: 'DELETE' }),
  readingOrder: (folderId: number) => request<ReadingOrder>(`/api/folders/${folderId}/order`),
  arrangeFolder: (folderId: number) => request<ReadingOrder>(`/api/folders/${folderId}/order`, { method: 'POST' }),
  setReadingOrder: (folderId: number, ids: number[]) => request<ReadingOrder>(`/api/folders/${folderId}/order`, json('PUT', { book_ids: ids })),
  moveBook: (id: number, folderId: number | null) => request<Book>(`/api/books/${id}`, json('PATCH', { folder_id: folderId })),
  searchLibrary: (q: string, folderId?: number | null, signal?: AbortSignal) =>
    request<LibrarySearch>(`/api/search?q=${encodeURIComponent(q)}${folderId ? `&folder_id=${folderId}` : ''}`, { signal }),
  /** keepalive lets the last report go out even while the page is closing. */
  activity: (id: number, body: { seconds: number; pages: number[] }) =>
    OFFLINE
      ? writeOffline('POST', `/api/books/${id}/activity`, body).catch(() => undefined)
      : fetch(`/api/books/${id}/activity`, { ...json('POST', body), keepalive: true }).catch(() => undefined),

  /** A book's conversation with Socrates, or one of its notes' (each note read as pages has its own). */
  chat: (id: number, noteId?: number | null) => request<ChatMessage[]>(`/api/books/${id}/chat${noteId ? `?note_id=${noteId}` : ''}`),
  clearChat: (id: number, noteId?: number | null) =>
    request<{ ok: boolean }>(`/api/books/${id}/chat${noteId ? `?note_id=${noteId}` : ''}`, { method: 'DELETE' }),
  summaries: (id: number) => request<Summary[]>(`/api/books/${id}/summaries`),

  notes: (query: NoteQuery = {}, signal?: AbortSignal) => {
    const params = new URLSearchParams()
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== '' && v !== false) params.set(k, String(v))
    return request<NoteSummary[]>(`/api/notebooks${params.size ? `?${params}` : ''}`, { signal })
  },
  note: (id: number) => request<Note>(`/api/notebooks/${id}`),
  /** Lay a note out as pages (`doc`: the note as the editor reads it); the same note gives the same pages. */
  renderNote: (id: number, doc: unknown) => request<NoteRender>(`/api/notebooks/${id}/render`, json('POST', { doc })),
  notePdfUrl: (id: number, version: string) => `/api/notebooks/${id}/pdf?v=${version}`,
  notePageText: (id: number, page: number) => request<{ page: number; text: string }>(`/api/notebooks/${id}/pages/${page}/text`),
  notePagePictures: (id: number, page: number) => request<number[][]>(`/api/notebooks/${id}/pages/${page}/pictures`),
  noteSnip: (id: number, s: SnipBox) => request<Snip>(`/api/notebooks/${id}/snip`, json('POST', s)),
  noteSearch: (id: number, q: string, signal?: AbortSignal) => request<SearchResults>(`/api/notebooks/${id}/search?q=${encodeURIComponent(q)}`, { signal }),
  noteHighlights: (id: number) => request<Highlight[]>(`/api/notebooks/${id}/highlights`),
  addNoteHighlight: (id: number, h: NewHighlight) => request<Highlight & { merged: number[] }>(`/api/notebooks/${id}/highlights`, json('POST', h)),
  updateNoteHighlight: (id: number, hid: number, patch: HighlightPatch) =>
    request<Highlight>(`/api/notebooks/${id}/highlights/${hid}`, json('PATCH', patch)),
  deleteNoteHighlight: (id: number, hid: number) => request<{ ok: boolean }>(`/api/notebooks/${id}/highlights/${hid}`, { method: 'DELETE' }),
  formulaState: (bookId: number) => request<FormulaState>(`/api/books/${bookId}/formulas`),
  highlightSummaryState: (bookId: number) => request<HighlightSummaryState>(`/api/books/${bookId}/highlights/summary`),
  draft: (bookId: number, kind: DraftKind) => request<Draft | null>(`/api/books/${bookId}/drafts/${kind}`),
  createDraft: (
    bookId: number,
    body: { kind: 'summary' | 'answer'; note_id: number | null; title: string; parts: DraftPart[]; before?: string; after?: string; source?: Record<string, unknown> },
  ) => request<Draft>(`/api/books/${bookId}/drafts`, json('POST', body)),
  editDraft: (id: number, body: { parts?: DraftPart[]; note_id?: number; new_note?: boolean; title?: string }) =>
    request<Draft>(`/api/drafts/${id}`, json('PUT', body)),
  applyDraft: (id: number) => request<{ note_id: number; title: string }>(`/api/drafts/${id}/apply`, json('POST', {})),
  discardDraft: (id: number) => request<{ ok: boolean }>(`/api/drafts/${id}`, { method: 'DELETE' }),
  processesState: (bookId: number, page: number) => request<ProcessesState>(`/api/books/${bookId}/processes?page=${page}`),
  plan: (week?: string) => request<Plan>(`/api/plan${week ? `?week=${week}` : ''}`),
  addPlanSession: (s: Omit<PlanSession, 'id'>) => request<PlanSession>('/api/plan/sessions', json('POST', s)),
  updatePlanSession: (id: number, s: Omit<PlanSession, 'id'>) => request<PlanSession>(`/api/plan/sessions/${id}`, json('PATCH', s)),
  deletePlanSession: (id: number) => request<{ ok: boolean }>(`/api/plan/sessions/${id}`, { method: 'DELETE' }),
  setPlanGoal: (bookId: number, g: { end_page: number; label: string; deadline: string }) => request<unknown>(`/api/plan/goals/${bookId}`, json('PUT', g)),
  deletePlanGoal: (bookId: number) => request<{ ok: boolean }>(`/api/plan/goals/${bookId}`, { method: 'DELETE' }),
  createNote: (body: Partial<NotePlace> & { title?: string; content?: string }) => request<Note>('/api/notebooks', json('POST', body)),
  /** content is Markdown. */
  saveNote: (id: number, body: { title?: string; content?: string }) => request<NoteSummary>(`/api/notebooks/${id}`, json('PUT', body)),
  moveNote: (id: number, place: NotePlace) => request<NoteSummary>(`/api/notebooks/${id}`, json('PUT', place)),
  deleteNote: (id: number) => request<{ ok: boolean }>(`/api/notebooks/${id}`, { method: 'DELETE' }),
  /** A PDF or Word file of the notes, made from the editor's document (so image sizes carry over). */
  exportNotebook: async (id: number, format: 'pdf' | 'docx', doc: unknown) => {
    const bytes = await fetchFile(`/api/notebooks/${id}/export`, json('POST', { format, doc }))
    const type = format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    return new Blob([bytes as BlobPart], { type })
  },
  uploadImage: (file: File) => {
    const fd = new FormData()
    fd.append('file', file)
    return request<{ name: string; url: string }>('/api/images', { method: 'POST', body: fd })
  },

  settings: () => request<Settings>('/api/settings'),
  saveSettings: (s: SettingsUpdate) => request<Settings>('/api/settings', json('PUT', s)),
  /** Check a Gemini key with Google, then save it. Rejected keys aren't saved; `warning` when it couldn't be checked. */
  /** Format with AI: the same words laid out better, as Markdown (nothing is saved). */
  formatNote: (markdown: string, title: string) =>
    request<{ markdown: string; provider: string | null; note: string | null }>('/api/notebooks/format', json('POST', { markdown, title })),
  doc: (name: string) => request<{ title: string; text: string; markdown: boolean }>(`/api/docs/${name}`),
  feedbackDetails: () => request<{ details: string; repo: string }>('/api/feedback'),
  connectGemini: (key: string) => request<Settings & { warning: string }>('/api/settings/gemini-key', json('POST', { api_key: key })),
  openDataFolder: () => request<{ opened: string }>('/api/settings/open', json('POST', { folder: 'data' })),
  phone: () => request<PhoneStatus>('/api/phone'),
  setPhone: (enabled: boolean) => request<PhoneStatus>('/api/phone', json('PUT', { enabled })),
  newPhoneCode: () => request<PhoneStatus>('/api/phone/code', { method: 'POST' }),
  forgetPhone: (id: string) => request<PhoneStatus>(`/api/phone/devices/${id}`, { method: 'DELETE' }),
  updates: () => request<UpdateStatus>('/api/updates'),
  checkUpdates: () => request<UpdateStatus>('/api/updates/check', { method: 'POST' }),
  downloadUpdate: () => request<UpdateStatus>('/api/updates/download', { method: 'POST' }),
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
