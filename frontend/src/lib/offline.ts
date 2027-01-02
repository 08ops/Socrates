/**
 * Socrates with the computer off, in the Android app or an iPhone's home screen app (see mobile/README.md).
 *
 * While the phone reaches the computer, the answers about the books kept on the phone are remembered here as they
 * come in (lib/offlineSync.ts fetches the rest), and their files and the interface itself are downloaded (by the
 * Android app, or into the browser's cache). When the computer can't be reached the phone opens that copy
 * (`OFFLINE`; on an iPhone public/sw.js serves it), and the API is answered from what's remembered. Highlights, note edits, the page you're on and reading time are kept in a queue, sent to the
 * computer when the app reaches it again; what needs the computer (Socrates, summaries, study) says so.
 */
import { useSyncExternalStore } from 'react'
import { ON_PHONE } from './phone'

const app = typeof window === 'undefined' ? undefined : window.SocratesApp

/** A home screen app (or browser) on the computer's secure address: the browser keeps the files, and public/sw.js
 *  serves them when the computer can't be reached. Browsers only allow that on a secure address. */
export const BROWSER_KEEPS = !app && ON_PHONE && window.isSecureContext && 'serviceWorker' in navigator && 'caches' in window
/** Books can be kept on the phone (the Android app from 1.17.0, or BROWSER_KEEPS). */
export const CAN_KEEP = !!app?.keep || BROWSER_KEEPS
/** This is the phone's copy, opened because the computer couldn't be reached. */
export const OFFLINE = !!app?.isOffline?.() || (BROWSER_KEEPS && !!window.socratesOffline)

export class OfflineError extends Error {
  constructor() {
    super('Needs the computer')
  }
}

// --------------------------------------------------------------------------- remembered answers (IndexedDB)
let opened: Promise<IDBDatabase> | null = null

function db(): Promise<IDBDatabase> {
  opened ??= new Promise((resolve, reject) => {
    const r = indexedDB.open('socrates-offline', 1)
    r.onupgradeneeded = () => r.result.createObjectStore('answers')
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
  return opened
}

async function store<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const d = await db()
  return new Promise((resolve, reject) => {
    const r = run(d.transaction('answers', mode).objectStore('answers'))
    r.onsuccess = () => resolve(r.result as T)
    r.onerror = () => reject(r.error)
  })
}

export const recall = <T>(key: string) => store<T | undefined>('readonly', (s) => s.get(key))
export const keep = (key: string, value: unknown) => store<unknown>('readwrite', (s) => s.put(value, key))
export const forget = (key: string) => store<unknown>('readwrite', (s) => s.delete(key))
export const allKeys = () => store<IDBValidKey[]>('readonly', (s) => s.getAllKeys()).then((ks) => ks.map(String))

// --------------------------------------------------------------------------- kept books, the queue (localStorage)
export interface KeptBook {
  title: string
  files: string[] // what the app downloaded for it
  at: number
}

const KEPT = 'socrates-kept'
const QUEUE = 'socrates-queue'
const TEMP = 'socrates-temp-id'

export interface Change {
  method: string
  url: string
  body?: Record<string, unknown>
  temp?: number // made here: the id it has until the computer gives it one
}

const read = <T>(key: string, empty: T): T => {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? '') as T) ?? empty
  } catch {
    return empty
  }
}

const listeners = new Set<() => void>()
const changed = () => listeners.forEach((l) => l())
function subscribe(l: () => void) {
  listeners.add(l)
  return () => listeners.delete(l)
}

let keptCache = read<Record<string, KeptBook>>(KEPT, {})
let queueCache = read<Change[]>(QUEUE, [])

export const keptBooks = () => keptCache
export const isKept = (id: number) => String(id) in keptCache
export function setKept(next: Record<string, KeptBook>) {
  keptCache = next
  localStorage.setItem(KEPT, JSON.stringify(next))
  changed()
}

export const queued = () => queueCache
export function setQueue(next: Change[]) {
  queueCache = next
  localStorage.setItem(QUEUE, JSON.stringify(next))
  changed()
}

function tempId(): number {
  const id = Math.min(-1, read<number>(TEMP, 0) - 1)
  localStorage.setItem(TEMP, String(id))
  return id
}

// --------------------------------------------------------------------------- how it's going, for the page
export interface SyncState {
  syncing: boolean
  progress: { done: number; total: number } | null // the app downloading files
  problem: string
}

let syncState: SyncState = { syncing: false, progress: null, problem: '' }
export const setSync = (patch: Partial<SyncState>) => {
  syncState = { ...syncState, ...patch }
  changed()
}

export const useKept = () => useSyncExternalStore(subscribe, keptBooks)
export const useQueue = () => useSyncExternalStore(subscribe, queued)
export const useSync = () => useSyncExternalStore(subscribe, () => syncState)

// --------------------------------------------------------------------------- remembering answers, online
const bookOf = (path: string) => Number(/^\/api\/books\/(\d+)(?:\/|$)/.exec(path)?.[1] ?? NaN)

/** Remember an answer from the computer the page may need with it off: a kept book's, the notes', the library's. */
export function remember(url: string, init: RequestInit | undefined, data: unknown) {
  if (!CAN_KEEP || OFFLINE) return
  const method = (init?.method ?? 'GET').toUpperCase()
  const path = url.split('?')[0]
  const render = /^(\/api\/notebooks\/\d+)\/render$/.exec(path)
  let key: string | null = null
  if (method === 'POST' && render) key = `render:${render[1]}`
  else if (method !== 'GET') return
  else if (path === '/api/notebooks') return void indexNotes(data as NoteLike[]).catch(() => undefined)
  else if (/^\/api\/notebooks\/\d+$/.test(path)) {
    indexNotes([data as NoteLike]).catch(() => undefined)
    key = url
  } else if (['/api/books', '/api/settings', '/api/progress'].includes(path) || /^\/api\/folders\/\d+$/.test(path)) key = url
  else if (isKept(bookOf(path)) || /^\/api\/notebooks\/\d+\/highlights$/.test(path)) key = url
  if (key) keep(key, data).catch(() => undefined)
}

// The notes kept for answering lists of them (by book, folder or words) whatever was asked online.
interface NoteLike {
  id: number
  title: string
  text: string
  book_id: number | null
  folder_id: number | null
  in_folder_id: number | null
  updated_at: string
  content?: string
  [k: string]: unknown
}
const INDEX = 'notes:index'

async function indexNotes(notes: NoteLike[]) {
  if (!Array.isArray(notes)) return
  const index = (await recall<Record<string, NoteLike>>(INDEX)) ?? {}
  for (const n of notes) {
    const { content, ...summary } = n
    index[n.id] = { ...index[n.id], ...summary, ...(content !== undefined ? { text: plain(content) } : {}) }
  }
  await keep(INDEX, index)
}

const plain = (markdown: string) =>
  markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/[#*_`>|[\]()-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300)

// --------------------------------------------------------------------------- answering, offline
const EMPTY_LISTS = [
  /\/pages\/\d+\/(pictures|figures|tables|questions)$/,
  /^\/api\/books\/\d+\/(questions|summaries|chat|glossary|highlights|chapters)$/,
  /^\/api\/notebooks\/-?\d+\/highlights$/,
]

/** The API, answered from the phone's copy. */
export async function offlineRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase()
  const path = url.split('?')[0]
  if (method === 'GET') return (await offlineGet(url, path)) as T
  const render = /^(\/api\/notebooks\/-?\d+)\/render$/.exec(path)
  if (render) {
    const r = await recall<T>(`render:${render[1]}`)
    if (r) return r
    throw new OfflineError()
  }
  const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined
  return (await writeOffline(method, url, body)) as T
}

async function offlineGet(url: string, path: string): Promise<unknown> {
  if (path === '/api/books') {
    const books = (await recall<{ id: number }[]>(url)) ?? []
    const mine = books.filter((b) => isKept(b.id))
    return Promise.all(mine.map(async (b) => ({ ...b, ...((await recall<object>(`/api/books/${b.id}`)) ?? {}) })))
  }
  if (path === '/api/folders') return []
  if (path === '/api/notebooks') return notesFor(new URLSearchParams(url.split('?')[1] ?? ''))
  const answer = await recall(url)
  if (answer !== undefined) return answer
  if (EMPTY_LISTS.some((re) => re.test(path))) return []
  if (/^\/api\/books\/\d+\/drafts\//.test(path)) return null
  throw new OfflineError()
}

async function notesFor(q: URLSearchParams) {
  const index = Object.values((await recall<Record<string, NoteLike>>(INDEX)) ?? {})
  const words = (q.get('q') ?? '').toLowerCase()
  return index
    .filter((n) => n.id < 0 || (n.book_id !== null && isKept(n.book_id)))
    .filter((n) => !q.has('book_id') || n.book_id === Number(q.get('book_id')))
    .filter((n) => !q.has('folder_id') || n.in_folder_id === Number(q.get('folder_id')))
    .filter((n) => q.get('unfiled') !== 'true' || (!n.book_id && !n.folder_id))
    .filter((n) => !words || `${n.title} ${n.text}`.toLowerCase().includes(words))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
}

// --------------------------------------------------------------------------- changes made offline
const now = () => new Date().toISOString()

/** Queue a change for the computer and show it straight away. Synchronous as far as the queue goes, so a
 *  note closing with the page (NoteEditor's unload) still gets its last words in. */
export function writeOffline(method: string, url: string, body?: Record<string, unknown>): Promise<unknown> {
  const path = url.split('?')[0]
  const m = method.toUpperCase()
  const hl = /^(\/api\/(?:books|notebooks)\/-?\d+\/highlights)(?:\/(-?\d+))?$/.exec(path)
  if (hl) return highlightChange(m, hl[1], hl[2] ? Number(hl[2]) : null, body ?? {})
  const book = /^\/api\/books\/(\d+)(\/activity)?$/.exec(path)
  if (book && m === 'POST' && book[2]) return activity(path, body ?? {})
  if (book && m === 'PATCH' && !book[2] && body && Object.keys(body).every((k) => k === 'last_page')) return bookPage(Number(book[1]), body)
  const note = /^\/api\/notebooks(?:\/(-?\d+))?$/.exec(path)
  if (note && m === 'POST' && !note[1]) return newNote(body ?? {})
  if (note && note[1] && m === 'PUT' && body && !('book_id' in body) && !('folder_id' in body)) return noteEdit(Number(note[1]), body)
  if (note && note[1] && m === 'DELETE') return noteDelete(Number(note[1]))
  return Promise.reject(new OfflineError())
}

/** Add to the queue, folding the change into one already waiting for the same thing. */
function enqueue(change: Change, fold?: (c: Change) => boolean) {
  const q = [...queueCache]
  const i = fold ? q.findIndex(fold) : -1
  if (i >= 0) q[i] = { ...q[i], body: { ...q[i].body, ...change.body } }
  else q.push(change)
  setQueue(q)
}

async function highlightChange(method: string, list: string, hid: number | null, body: Record<string, unknown>) {
  if (method === 'POST' && hid === null) {
    const h = { text: '', note: '', kind: 'text', image: '', ...body, id: tempId(), book_id: bookOf(list) || 0, created_at: now() }
    enqueue({ method: 'POST', url: list, body, temp: h.id })
    const hs = (await recall<object[]>(list)) ?? []
    await keep(list, [...hs, h])
    return { ...h, merged: [] }
  }
  if (hid === null) throw new OfflineError()
  const url = `${list}/${hid}`
  const hs = (await recall<{ id: number }[]>(list)) ?? []
  if (method === 'PATCH') {
    // Made offline too: the change goes into its making.
    if (hid < 0) enqueue({ method: 'POST', url: list, body }, (c) => c.temp === hid)
    else enqueue({ method: 'PATCH', url, body }, (c) => c.method === 'PATCH' && c.url === url)
    const next = hs.map((h) => (h.id === hid ? { ...h, ...body } : h))
    await keep(list, next)
    return next.find((h) => h.id === hid) ?? { id: hid, ...body }
  }
  if (method === 'DELETE') {
    if (hid < 0) setQueue(queueCache.filter((c) => c.temp !== hid && !c.url.endsWith(`/highlights/${hid}`)))
    else {
      setQueue(queueCache.filter((c) => c.url !== url))
      enqueue({ method: 'DELETE', url })
    }
    await keep(
      list,
      hs.filter((h) => h.id !== hid),
    )
    return { ok: true }
  }
  throw new OfflineError()
}

async function activity(url: string, body: Record<string, unknown>) {
  const waiting = queueCache.find((c) => c.method === 'POST' && c.url === url)
  if (waiting?.body) {
    const pages = [...new Set([...((waiting.body.pages as number[]) ?? []), ...((body.pages as number[]) ?? [])])]
    const seconds = Number(waiting.body.seconds ?? 0) + Number(body.seconds ?? 0)
    setQueue(queueCache.map((c) => (c === waiting ? { ...c, body: { seconds, pages } } : c)))
  } else enqueue({ method: 'POST', url, body })
  return { ok: true }
}

async function bookPage(id: number, body: Record<string, unknown>) {
  const url = `/api/books/${id}`
  enqueue({ method: 'PATCH', url, body }, (c) => c.method === 'PATCH' && c.url === url)
  const book = { ...((await recall<object>(url)) ?? { id }), ...body }
  await keep(url, book)
  return book
}

async function newNote(body: Record<string, unknown>) {
  const id = tempId()
  enqueue({ method: 'POST', url: '/api/notebooks', body, temp: id })
  const bookId = (body.book_id as number | null) ?? null
  const book = bookId ? await recall<{ title: string; folder_id: number | null }>(`/api/books/${bookId}`) : undefined
  const content = String(body.content ?? '')
  const note = {
    id,
    title: String(body.title ?? ''),
    text: plain(content),
    images: 0,
    book_id: bookId,
    book_title: book?.title ?? null,
    folder_id: (body.folder_id as number | null) ?? null,
    in_folder_id: (body.folder_id as number | null) ?? book?.folder_id ?? null,
    folder_name: null,
    created_at: now(),
    updated_at: now(),
    content,
  }
  await keep(`/api/notebooks/${id}`, note)
  await indexNotes([note])
  return note
}

async function noteEdit(id: number, body: Record<string, unknown>) {
  const url = `/api/notebooks/${id}`
  if (id < 0) enqueue({ method: 'POST', url: '/api/notebooks', body }, (c) => c.temp === id)
  else enqueue({ method: 'PUT', url, body }, (c) => c.method === 'PUT' && c.url === url)
  const note = { ...((await recall<NoteLike>(url)) ?? { id }), ...body, updated_at: now() } as NoteLike
  await keep(url, note)
  await indexNotes([note])
  const { content, ...summary } = note
  return { ...summary, text: content !== undefined ? plain(String(content)) : note.text }
}

async function noteDelete(id: number) {
  const url = `/api/notebooks/${id}`
  if (id < 0) setQueue(queueCache.filter((c) => c.temp !== id && !c.url.startsWith(`${url}/`) && c.url !== url))
  else {
    setQueue(queueCache.filter((c) => c.url !== url && !c.url.startsWith(`${url}/`)))
    enqueue({ method: 'DELETE', url })
  }
  await forget(url)
  const index = (await recall<Record<string, NoteLike>>(INDEX)) ?? {}
  delete index[id]
  await keep(INDEX, index)
  return { ok: true }
}

// --------------------------------------------------------------------------- the app's side
type Done = (result: unknown) => void
const waiting = new Map<string, { done: Done; progress?: (done: number, total: number) => void }>()
let calls = 0

declare global {
  interface Window {
    socratesAppDone?: (id: string, result: string) => void
    socratesAppProgress?: (id: string, done: number, total: number) => void
    /** Set by public/sw.js on the page it serves from the phone's copy. */
    socratesOffline?: boolean
  }
}

if (typeof window !== 'undefined') {
  window.socratesAppDone = (id, result) => {
    const w = waiting.get(id)
    waiting.delete(id)
    let value: unknown = result
    try {
      value = JSON.parse(result)
    } catch {
      /* a plain string */
    }
    w?.done(value)
  }
  window.socratesAppProgress = (id, done, total) => waiting.get(id)?.progress?.(done, total)
}

/** Ask the app for something it does in the background; it answers through socratesAppDone. */
export function askApp<T>(start: (id: string) => void, progress?: (done: number, total: number) => void): Promise<T> {
  const id = `c${++calls}`
  return new Promise<T>((resolve) => {
    waiting.set(id, { done: resolve as Done, progress })
    start(id)
  })
}
