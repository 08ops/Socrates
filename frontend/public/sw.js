/*
 * Socrates with the computer off, in a home screen app on the computer's secure address (an iPhone's; the
 * Android app does this itself). The page keeps the files of the books kept on the phone, and the interface,
 * in the cache FILES (lib/offlineSync.ts); this serves them from there. When the computer can't be reached, the
 * page itself comes from there too, marked `socratesOffline` so it answers from what it remembered
 * (lib/offline.ts).
 */
const FILES = 'socrates-kept'
const WAIT = 4000 // ms the computer has to answer before the phone's copy opens
let away = 0 // until when the computer is taken as gone: what isn't kept fails at once instead of waiting

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))

const gone = () => Date.now() < away

function within(ms, request) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('No answer')), ms)
    fetch(request).then(
      (r) => (clearTimeout(timer), resolve(r)),
      (e) => (clearTimeout(timer), reject(e)),
    )
  })
}

async function page(request) {
  try {
    const res = await within(gone() ? 1500 : WAIT, request)
    away = 0
    return res
  } catch (e) {
    const copy = await (await caches.open(FILES)).match('/index.html')
    if (!copy) throw e
    away = Date.now() + 60_000
    const html = (await copy.text()).replace('<head>', '<head><script>window.socratesOffline = true</script>')
    return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } })
  }
}

const needsComputer = (path) =>
  path.startsWith('/api/')
    ? new Response(JSON.stringify({ detail: 'Needs the computer' }), { status: 503, headers: { 'Content-Type': 'application/json' } })
    : new Response('', { status: 504 })

async function file(request, url) {
  const key = url.pathname + url.search
  const kept = await (await caches.open(FILES)).match(key)
  if (kept) return kept // what's kept doesn't change: a book, a cover, a note's pages at one version, the interface's hashed files
  if (gone()) return needsComputer(url.pathname)
  try {
    return await fetch(request)
  } catch {
    return needsComputer(url.pathname)
  }
}

self.addEventListener('fetch', (e) => {
  const request = e.request
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== location.origin) return
  if (request.mode === 'navigate') return e.respondWith(page(request))
  if (request.cache === 'no-store' || request.cache === 'reload' || url.pathname === '/sw.js' || url.pathname === '/index.html') return
  e.respondWith(file(request, url))
})
