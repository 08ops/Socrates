import { CloudOff } from 'lucide-react'
import { useEffect } from 'react'
import { plural } from '../lib/library'
import { BROWSER_KEEPS, CAN_KEEP, keptBooks, OFFLINE, queued, useQueue, useSync } from '../lib/offline'
import { sync } from '../lib/offlineSync'
import { useToast } from './Toast'

/** The computer answers (in time). */
const reachable = () =>
  fetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(4000) }).then(
    (r) => r.ok,
    () => false,
  )

/** The computer again, or the phone's copy once more (the Android app, or public/sw.js). */
const reconnect = () => (window.SocratesApp?.retry ? window.SocratesApp.retry() : location.reload())

/** On a phone that keeps books: the waiting changes sent and the kept books brought up to date when it opens with
 *  the computer there (lib/offlineSync.ts), and how keeping a book is going. */
export default function OfflineSync() {
  const toast = useToast()
  const s = useSync()

  useEffect(() => {
    if (!CAN_KEEP || OFFLINE || (!Object.keys(keptBooks()).length && !queued().length)) return
    sync().then((r) => r && r.sent > 0 && toast(`${plural(r.sent, 'change')} sent to the computer`))
  }, [toast])

  // Back to the home screen app later with the computer gone: its copy (the Android app does this itself).
  useEffect(() => {
    if (!BROWSER_KEEPS || OFFLINE) return
    const back = () => {
      if (document.visibilityState === 'visible' && Object.keys(keptBooks()).length)
        reachable().then((ok) => !ok && reconnect())
    }
    document.addEventListener('visibilitychange', back)
    return () => document.removeEventListener('visibilitychange', back)
  }, [])

  useEffect(() => {
    if (s.problem) toast(s.problem, 'error')
  }, [s.problem, toast])

  if (!s.progress) return null
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-20 z-30 flex justify-center" role="status">
      <div className="rounded-full bg-ink/85 px-3.5 py-1.5 text-xs font-medium text-paper tabular-nums shadow-lg">
        Keeping on phone · {s.progress.done}/{s.progress.total}
      </div>
    </div>
  )
}

/** The phone's copy is open: the computer couldn't be reached. */
export function OfflineBar() {
  const queue = useQueue()
  if (!OFFLINE) return null
  return (
    <div className="flex items-center gap-2 border-t border-line bg-sunken px-4 py-1.5 text-sm">
      <CloudOff size={15} className="shrink-0 text-muted" />
      <span className="font-medium">Offline</span>
      {queue.length > 0 && <span className="truncate text-muted">· {plural(queue.length, 'change')} waiting</span>}
      <button className="btn ml-auto h-8 shrink-0 px-3" onClick={reconnect}>
        Reconnect
      </button>
    </div>
  )
}
