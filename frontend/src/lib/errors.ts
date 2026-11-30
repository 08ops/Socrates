/** Page errors go to the server's data/socrates-errors.log, so a blank or stuck screen can be explained. */

const MAX_REPORTS = 20 // per page load, in case something fails in a loop
let reports = 0

// Harmless browser noise, and requests the app cancels on purpose.
const IGNORE = [/ResizeObserver loop/i, /AbortError/, /The user aborted a request/i]

export function reportError(error: unknown, extra = '') {
  const e = error instanceof Error ? error : new Error(typeof error === 'string' ? error : JSON.stringify(error))
  const message = `${e.name}: ${e.message}`
  if (IGNORE.some((re) => re.test(message)) || reports >= MAX_REPORTS) return
  reports++
  fetch('/api/client-error', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, stack: [e.stack ?? '', extra].filter(Boolean).join('\n'), url: location.href }),
    keepalive: true,
  }).catch(() => undefined)
}

export function watchErrors() {
  window.addEventListener('error', (ev) => reportError(ev.error ?? ev.message))
  window.addEventListener('unhandledrejection', (ev) => reportError(ev.reason))
}
