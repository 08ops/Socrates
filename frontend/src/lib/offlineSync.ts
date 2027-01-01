/**
 * Books kept on the phone, and the phone's changes going to the computer (lib/offline.ts keeps both). Runs on
 * the phone while it reaches the computer: when it opens, and when a book is kept.
 */
import { api, type Book } from './api'
import { noteJson } from './noteDoc'
import { allKeys, askApp, BROWSER_KEEPS, CAN_KEEP, forget, keptBooks, OFFLINE, queued, setKept, setQueue, setSync, type Change, type KeptBook } from './offline'

const app = typeof window === 'undefined' ? undefined : window.SocratesApp
const UI = 'socrates-offline-ui' // the interface the phone has: {version, files}
const FILES = 'socrates-kept' // the browser's cache of kept files, which public/sw.js serves

type Kept = { done: number; failed: string[] }

/** Download these paths to the phone, the ones it has already only if `fresh`. */
function keepFiles(paths: string[], fresh: string[], progress: (done: number, total: number) => void): Promise<Kept> {
  if (app?.keep) return askApp<Kept>((cid) => app.keep!(cid, JSON.stringify({ paths, fresh })), progress)
  return keepInBrowser([...new Set(paths)], new Set(fresh), progress)
}

async function keepInBrowser(paths: string[], fresh: Set<string>, progress: (done: number, total: number) => void): Promise<Kept> {
  void navigator.storage?.persist?.().catch(() => false) // so the browser doesn't clear them to make room
  const cache = await caches.open(FILES)
  const has = await Promise.all(paths.map((p) => !fresh.has(p) && cache.match(p).then(Boolean)))
  const todo = paths.filter((_, i) => !has[i]) // only these are counted, so nothing shows when all is there
  const failed: string[] = []
  let done = 0
  let next = 0
  const worker = async () => {
    while (next < todo.length) {
      const path = todo[next++]
      try {
        const res = await fetch(path, { cache: 'no-store' })
        if (!res.ok) throw new Error(res.statusText)
        await cache.put(path, res)
      } catch {
        failed.push(path)
      }
      progress(++done, todo.length)
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()])
  return { done, failed }
}

function dropFiles(paths: string[]) {
  if (!paths.length) return
  if (app?.drop) app.drop(JSON.stringify(paths))
  else if (BROWSER_KEEPS) void caches.open(FILES).then((c) => Promise.all(paths.map((p) => c.delete(p))))
}

/** The changes made offline, sent oldest first. It stops at one the computer can't take now (it's gone again,
 *  say) and drops one it refuses (what it changed was deleted on the computer meanwhile). */
export async function sendChanges(): Promise<{ sent: number; dropped: number }> {
  let sent = 0
  let dropped = 0
  for (;;) {
    const [c, ...rest] = queued()
    if (!c) break
    let res: Response
    try {
      res = await fetch(c.url, c.body === undefined ? { method: c.method } : { method: c.method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(c.body) })
    } catch {
      break
    }
    if (res.status === 401 || res.status >= 500) break
    let next = rest
    if (res.ok) {
      sent++
      // Made offline: what came after it uses the id the computer gave it.
      if (c.temp !== undefined) {
        const made = (await res.json()) as { id: number }
        next = rest.map((r) => renumber(r, c.temp!, made.id))
      }
    } else dropped++
    setQueue(next)
  }
  return { sent, dropped }
}

const renumber = (c: Change, from: number, to: number): Change => ({ ...c, url: c.url.replace(new RegExp(`/${from}(?=/|$)`), `/${to}`) })

/** Fetch what the reader needs for a kept book (lib/offline.ts remembers it as it comes) and list the files the
 *  app should download: the book, its cover, its notes' pages and pictures. Null: the book is gone. */
async function gather(id: number): Promise<string[] | null> {
  if ((await fetch(`/api/books/${id}`)).status === 404) return null
  const book = await api.book(id)
  await Promise.all([api.chapters(id), api.highlights(id), api.savedQuestions(id).catch(() => [])])
  if (book.folder_id) await api.folder(book.folder_id).catch(() => undefined)
  const files = [api.bookDataUrl(id), `/api/books/${id}/cover`]
  for (const n of await api.notes({ book_id: id, quoting: true })) {
    const note = await api.note(n.id)
    await api.noteHighlights(n.id).catch(() => [])
    try {
      files.push(api.notePdfUrl(n.id, (await api.renderNote(n.id, noteJson(note.content))).version))
    } catch {
      /* its pages next time */
    }
    for (const m of note.content.matchAll(/\]\((\/api\/images\/[^)\s]+)\)/g)) files.push(m[1])
  }
  return [...new Set(files)]
}

interface UiCopy {
  version: string
  files: string[]
}

let running: Promise<unknown> = Promise.resolve()

/** Send the waiting changes, then bring the kept books (or just `only`) and the interface up to date on the
 *  phone. One at a time. */
export function sync(only?: number): Promise<{ sent: number; dropped: number } | null> {
  if (!CAN_KEEP || OFFLINE) return Promise.resolve(null)
  const next = running.then(() => run(only))
  running = next.catch(() => undefined)
  return next
}

async function run(only?: number) {
  setSync({ syncing: true, problem: '' })
  try {
    const result = await sendChanges()
    const ids = only === undefined ? Object.keys(keptBooks()).map(Number) : [only]
    if (!ids.length) return result
    await Promise.all([api.books(), api.settings(), api.progress()].map((p) => p.catch(() => undefined)))
    const paths: string[] = []
    const gathered: Record<number, string[] | null> = {}
    for (const id of ids) {
      if (!(String(id) in keptBooks())) continue
      gathered[id] = await gather(id)
      paths.push(...(gathered[id] ?? []))
    }
    // The interface itself, when the computer's has changed.
    const had: UiCopy = JSON.parse(localStorage.getItem(UI) ?? '{"version":"","files":[]}')
    const ui = (await fetch('/api/offline/ui').then((r) => r.json())) as UiCopy
    const fresh = ui.version && ui.version !== had.version ? ui.files : []
    const got = await keepFiles([...paths, ...ui.files], fresh, (done, total) => setSync({ progress: { done, total } }))
    const failed = new Set(got?.failed ?? [])
    if (fresh.length && !fresh.some((f) => failed.has(f))) {
      dropFiles(had.files.filter((f) => !ui.files.includes(f)))
      localStorage.setItem(UI, JSON.stringify(ui))
    }
    // Record what each book has now, and let go of what it no longer needs (a note's old pages).
    const kept = { ...keptBooks() }
    for (const [key, files] of Object.entries(gathered)) {
      const was = kept[key]
      if (!was) continue
      const now = files ?? []
      dropFiles(was.files.filter((f) => !now.includes(f)))
      if (files === null) delete kept[key]
      else kept[key] = { ...was, files: now.filter((f) => !failed.has(f)) }
    }
    setKept(kept)
    if (failed.size) setSync({ problem: `${failed.size} ${failed.size === 1 ? 'file' : 'files'} didn't download` })
    return result
  } catch (e) {
    setSync({ problem: (e as Error).message })
    return null
  } finally {
    setSync({ syncing: false, progress: null })
  }
}

export async function keepBook(book: Book) {
  setKept({ ...keptBooks(), [book.id]: { title: book.title, files: [], at: Date.now() } satisfies KeptBook })
  return sync(book.id)
}

export async function dropBook(id: number) {
  const kept = { ...keptBooks() }
  const was = kept[id]
  if (!was) return
  delete kept[id]
  setKept(kept)
  dropFiles(was.files)
  const mine = (await allKeys()).filter((k) => k === `/api/books/${id}` || k.startsWith(`/api/books/${id}/`))
  await Promise.all(mine.map(forget))
}

/** The book's PDF in the phone's Downloads (Android) or Files (iPhone). Resolves to where, '' when the phone's
 *  browser took it as a download, or null if it couldn't. */
export async function saveToPhone(book: Book): Promise<string | null> {
  const name = `${book.title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'Book'}.pdf`
  const path = `/api/books/${book.id}/file`
  if (app?.download) return askApp<string | null>((id) => app.download!(id, path, name))
  if (app?.saveFile) {
    // An older app: through the page.
    const blob = await (await fetch(path)).blob()
    const data = await new Promise<string>((resolve) => {
      const r = new FileReader()
      r.onload = () => resolve(String(r.result).split(',')[1] ?? '')
      r.readAsDataURL(blob)
    })
    return app.saveFile(name, data)
  }
  const a = document.createElement('a')
  a.href = path
  a.download = name
  document.body.append(a)
  a.click()
  a.remove()
  return ''
}
