import { Loader2, NotebookPen, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, streamPost, type Book } from '../lib/api'
import { needsKey, openConnect, reasonFor } from '../lib/connect'
import Modal from './Modal'
import { useToast } from './Toast'

type Phase =
  | { kind: 'looking' }
  | { kind: 'reading'; batch: number; of: number; from: number; to: number }
  | { kind: 'done' }
  | { kind: 'stopped'; message: string; left: number } // cut short: an error (message), or Stop (no message)

const plural = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`

/**
 * Makes (or carries on with) a book's formula sheet. The AI reads the pages with formulas a batch at a time;
 * each batch is saved as it's read, so stopping or running out of quota loses nothing.
 */
export default function FormulaSheetDialog({
  book,
  onClose,
  onOpen,
  onWritten,
}: {
  book: Book
  onClose: () => void
  onOpen: (noteId: number) => void
  /** The sheet's note was written (it may be open in the notes panel). */
  onWritten: (noteId: number) => void
}) {
  const toast = useToast()
  const [phase, setPhase] = useState<Phase>({ kind: 'looking' })
  const [found, setFound] = useState(0)
  const [pages, setPages] = useState(0) // pages with formulas
  const [read, setRead] = useState(0) // batches read in this run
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
          `/api/books/${book.id}/formulas`,
          { fresh },
          {
            signal: c.signal,
            onEvent: (ev) => {
              if (ev.plan && typeof ev.plan === 'object') {
                const p = ev.plan as Record<string, unknown>
                setFound(num(p.found))
                setPages(num(p.pages))
              }
              if (typeof ev.batch === 'number') setPhase({ kind: 'reading', batch: ev.batch, of: num(ev.of), from: num(ev.from), to: num(ev.to) })
              if (typeof ev.found === 'number') {
                setFound(ev.found)
                setRead((r) => r + 1)
              }
              if (typeof ev.provider === 'string') setProvider(ev.provider)
              if (typeof ev.note === 'string') toast(ev.note)
              if ('count' in ev) setFound(num(ev.count))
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
                      setPhase({ kind: 'looking' })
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
    setPhase({ kind: 'looking' })
    setRead(0)
    run(fresh)
  }

  const stop = async () => {
    ctrl.current?.abort()
    try {
      const s = await api.formulaState(book.id)
      setFound(s.count)
      setNoteId(s.note_id)
    } catch {
      /* the count shown stays */
    }
    // Not how many pages are left: the batch being read when Stop was pressed is still saved.
    setPhase({ kind: 'stopped', message: '', left: 0 })
  }

  const busy = phase.kind === 'looking' || phase.kind === 'reading'

  return (
    <Modal
      title="Formula sheet"
      subtitle={book.title}
      onClose={onClose}
      working={phase.kind === 'reading'}
      status={
        phase.kind === 'reading'
          ? `${phase.from === phase.to ? `Page ${phase.from}` : `Pages ${phase.from}–${phase.to}`} · ${phase.batch} of ${phase.of}`
          : phase.kind === 'stopped'
            ? 'Stopped'
            : 'Ready'
      }
      footer={
        <>
          {provider && <span className="mr-auto text-xs text-muted">Read by {provider}</span>}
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
          {phase.kind === 'done' && pages > 0 && (
            <button className="btn" onClick={() => again(true)}>
              <RefreshCw size={14} /> Make it again
            </button>
          )}
          {!busy && noteId !== null && found > 0 && (
            <button className="btn-primary" onClick={() => onOpen(noteId)}>
              <NotebookPen size={14} /> Open the sheet
            </button>
          )}
        </>
      }
    >
      {phase.kind === 'looking' && (
        <div className="flex items-center gap-2 py-6 text-sm text-muted">
          <Loader2 size={16} className="animate-spin" /> Looking for formulas…
        </div>
      )}

      {phase.kind === 'reading' && (
        <div className="py-2">
          <Count n={found} />
          <div className="mt-4 flex items-baseline justify-between gap-3 text-sm">
            <span className="flex items-center gap-2">
              <Loader2 size={14} className="animate-spin text-muted" />
              Reading {phase.from === phase.to ? `page ${phase.from}` : `pages ${phase.from}–${phase.to}`}
            </span>
            <span className="text-xs text-muted tabular-nums">
              {phase.batch} of {phase.of}
            </span>
          </div>
          <div className="mt-2 h-1 overflow-hidden rounded-full bg-sunken">
            <div className="h-full bg-ribbon/70 transition-[width] duration-500" style={{ width: `${(100 * read) / Math.max(1, phase.of)}%` }} />
          </div>
        </div>
      )}

      {phase.kind === 'done' &&
        (found > 0 ? (
          <div className="py-2">
            <Count n={found} />
            <div className="mt-1 text-sm text-muted">From {plural(pages, 'page')}</div>
          </div>
        ) : (
          <div className="py-6 text-sm text-muted">No formulas found</div>
        ))}

      {phase.kind === 'stopped' && (
        <div className="space-y-3 py-2">
          {phase.message ? (
            <div className="rounded-md border border-danger/40 px-3 py-2 text-sm text-danger">{phase.message}</div>
          ) : (
            <div className="text-sm text-muted">Stopped</div>
          )}
          {found > 0 && <Count n={found} />}
          {phase.left > 0 && <div className="text-sm text-muted">{plural(phase.left, 'page')} left to read</div>}
        </div>
      )}
    </Modal>
  )
}

function Count({ n }: { n: number }) {
  return (
    <div className="flex items-baseline gap-3">
      <span className="font-serif text-[2rem] leading-none tabular-nums">{n.toLocaleString()}</span>
      <span className="text-sm">{n === 1 ? 'formula' : 'formulas'}</span>
    </div>
  )
}
