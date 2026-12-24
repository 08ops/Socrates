import { Loader2, NotebookPen, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, streamPost, type Book } from '../lib/api'
import { needsKey, openConnect, reasonFor } from '../lib/connect'
import Modal from './Modal'
import { useToast } from './Toast'

type Phase =
  | { kind: 'starting' }
  | { kind: 'writing'; part: number; of: number; heading: string; from: number; to: number }
  | { kind: 'done' }
  | { kind: 'stopped'; message: string; left: number } // cut short: an error (message), or Stop (no message)

const plural = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`
const pages = (from: number, to: number) => (from === to ? `p. ${from}` : `pp. ${from}–${to}`)

/**
 * Writes (or brings up to date) a summary note from the book's highlights, a chapter at a time. Each chapter is
 * saved as it's written, so stopping or running out of quota loses nothing, and unchanged chapters aren't redone.
 */
export default function HighlightSummaryDialog({
  book,
  onClose,
  onOpen,
  onWritten,
}: {
  book: Book
  onClose: () => void
  onOpen: (noteId: number) => void
  /** The summary's note was written (it may be open in the notes panel). */
  onWritten: (noteId: number) => void
}) {
  const toast = useToast()
  const [phase, setPhase] = useState<Phase>({ kind: 'starting' })
  const [count, setCount] = useState(0) // highlights
  const [written, setWritten] = useState(0) // parts written in this run
  const [noteId, setNoteId] = useState<number | null>(null)
  const [provider, setProvider] = useState('')
  const ctrl = useRef<AbortController | null>(null)

  const run = useCallback(
    async function make(fresh: boolean) {
      ctrl.current?.abort()
      const c = new AbortController()
      ctrl.current = c
      const num = (v: unknown) => (typeof v === 'number' ? v : 0)
      try {
        await streamPost(
          `/api/books/${book.id}/highlights/summary`,
          { fresh },
          {
            signal: c.signal,
            onEvent: (ev) => {
              if (ev.plan && typeof ev.plan === 'object') setCount(num((ev.plan as Record<string, unknown>).highlights))
              if (typeof ev.part === 'number')
                setPhase({ kind: 'writing', part: ev.part, of: num(ev.of), heading: String(ev.heading ?? ''), from: num(ev.from), to: num(ev.to) })
              if (typeof ev.written === 'number') setWritten((w) => w + 1)
              if (typeof ev.provider === 'string') setProvider(ev.provider)
              if (typeof ev.note === 'string') toast(ev.note)
              if (typeof ev.highlights === 'number') setCount(ev.highlights)
              if (typeof ev.note_id === 'number') {
                setNoteId(ev.note_id)
                onWritten(ev.note_id)
              }
              if (ev.done) setPhase({ kind: 'done' })
              if (ev.error) {
                setPhase({ kind: 'stopped', message: String(ev.error), left: num(ev.left) })
                if (needsKey(ev.kind))
                  openConnect({
                    reason: reasonFor(ev.kind),
                    onConnected: () => {
                      setPhase({ kind: 'starting' })
                      make(false)
                    },
                  })
              }
            },
          },
        )
      } catch (e) {
        if ((e as Error).name !== 'AbortError') setPhase({ kind: 'stopped', message: (e as Error).message, left: 0 })
      }
    },
    [book.id, onWritten, toast],
  )

  useEffect(() => {
    // State is only set as the stream's events arrive, not while the effect runs.
    // oxlint-disable-next-line react/set-state-in-effect
    run(false)
    return () => ctrl.current?.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const again = (fresh: boolean) => {
    setPhase({ kind: 'starting' })
    setWritten(0)
    run(fresh)
  }

  const stop = async () => {
    ctrl.current?.abort()
    try {
      const s = await api.highlightSummaryState(book.id)
      setCount(s.highlights)
      setNoteId(s.note_id)
    } catch {
      /* the count shown stays */
    }
    // Not how many parts are left: the part being written when Stop was pressed is still saved.
    setPhase({ kind: 'stopped', message: '', left: 0 })
  }

  const busy = phase.kind === 'starting' || phase.kind === 'writing'

  return (
    <Modal
      title="Highlights summary"
      subtitle={book.title}
      onClose={onClose}
      footer={
        <>
          {provider && <span className="mr-auto text-xs text-muted">Written by {provider}</span>}
          {busy && (
            <button className="btn" onClick={stop}>
              Stop
            </button>
          )}
          {phase.kind === 'stopped' && (
            <button className="btn" onClick={() => again(false)}>
              <RefreshCw size={14} /> Carry on
            </button>
          )}
          {phase.kind === 'done' && count > 0 && (
            <button className="btn" onClick={() => again(true)}>
              <RefreshCw size={14} /> Write it again
            </button>
          )}
          {!busy && noteId !== null && count > 0 && (
            <button className="btn-primary" onClick={() => onOpen(noteId)}>
              <NotebookPen size={14} /> Open the note
            </button>
          )}
        </>
      }
    >
      {phase.kind === 'starting' && (
        <div className="flex items-center gap-2 py-6 text-sm text-muted">
          <Loader2 size={16} className="animate-spin" /> Gathering your highlights…
        </div>
      )}

      {phase.kind === 'writing' && (
        <div className="py-2">
          <Count n={count} />
          <div className="mt-4 flex items-baseline justify-between gap-3 text-sm">
            <span className="flex min-w-0 items-center gap-2">
              <Loader2 size={14} className="shrink-0 animate-spin text-muted" />
              <span className="truncate">
                Writing up {phase.heading ? <span className="font-serif italic">{phase.heading}</span> : pages(phase.from, phase.to)}
              </span>
              {phase.heading && <span className="shrink-0 text-xs text-muted">{pages(phase.from, phase.to)}</span>}
            </span>
            <span className="shrink-0 text-xs text-muted tabular-nums">
              {phase.part} of {phase.of}
            </span>
          </div>
          <div className="mt-2 h-1 overflow-hidden rounded-full bg-sunken">
            <div className="h-full bg-ribbon/70 transition-[width] duration-500" style={{ width: `${(100 * written) / Math.max(1, phase.of)}%` }} />
          </div>
        </div>
      )}

      {phase.kind === 'done' &&
        (count > 0 ? (
          <div className="py-2">
            <Count n={count} />
          </div>
        ) : (
          <div className="py-6 text-sm text-muted">No highlights yet</div>
        ))}

      {phase.kind === 'stopped' && (
        <div className="space-y-3 py-2">
          {phase.message ? (
            <div className="rounded-md border border-danger/40 px-3 py-2 text-sm text-danger">{phase.message}</div>
          ) : (
            <div className="text-sm text-muted">Stopped</div>
          )}
          {count > 0 && <Count n={count} />}
          {phase.left > 0 && <div className="text-sm text-muted">{plural(phase.left, 'part')} left to write</div>}
        </div>
      )}
    </Modal>
  )
}

function Count({ n }: { n: number }) {
  return (
    <div className="flex items-baseline gap-3">
      <span className="font-serif text-[2rem] leading-none tabular-nums">{n.toLocaleString()}</span>
      <span className="text-sm">{n === 1 ? 'highlight' : 'highlights'}</span>
    </div>
  )
}
