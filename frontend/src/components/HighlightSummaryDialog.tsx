import { Loader2, NotebookPen, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, streamPost, type Book, type HighlightSummaryState } from '../lib/api'
import { needsKey, openConnect, reasonFor } from '../lib/connect'
import Modal from './Modal'
import { useToast } from './Toast'

type Target = number | 'new'

type Phase =
  | { kind: 'loading' }
  | { kind: 'choose' }
  | { kind: 'starting' }
  | { kind: 'writing'; part: number; of: number; heading: string; from: number; to: number }
  | { kind: 'done'; added: number }
  | { kind: 'stopped'; message: string; left: number } // cut short: an error (message), or Stop (no message)

const plural = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`
const pages = (from: number, to: number) => (from === to ? `p. ${from}` : `pp. ${from}–${to}`)

/**
 * Writes study notes from the book's highlights into a note the student picks (or a new one), a chapter at a
 * time, adding only the highlights that note doesn't have yet. Each chapter goes in as it's written, so stopping
 * or running out of quota loses nothing.
 */
export default function HighlightSummaryDialog({
  book,
  defaultNoteId,
  beforeWrite,
  onClose,
  onOpen,
  onWritten,
}: {
  book: Book
  /** The note the student has open, offered first. */
  defaultNoteId: number | null
  /** Save the open note's unsaved typing before anything is added to it. */
  beforeWrite: () => Promise<void>
  onClose: () => void
  onOpen: (noteId: number) => void
  /** A note was added to (it may be open in the notes panel). */
  onWritten: (noteId: number) => void
}) {
  const toast = useToast()
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' })
  const [info, setInfo] = useState<HighlightSummaryState | null>(null)
  const [target, setTarget] = useState<Target>('new')
  const [written, setWritten] = useState(0) // parts written in this run
  const [noteId, setNoteId] = useState<number | null>(null)
  const [provider, setProvider] = useState('')
  const ctrl = useRef<AbortController | null>(null)

  useEffect(() => {
    let live = true
    api
      .highlightSummaryState(book.id)
      .then((s) => {
        if (!live) return
        const ids = new Set(s.notes.map((n) => n.id))
        setInfo(s)
        setTarget(defaultNoteId !== null && ids.has(defaultNoteId) ? defaultNoteId : (s.last_note_id ?? s.notes[0]?.id ?? 'new'))
        setPhase({ kind: 'choose' })
      })
      .catch((e: Error) => live && setPhase({ kind: 'stopped', message: e.message, left: 0 }))
    return () => {
      live = false
      ctrl.current?.abort()
    }
  }, [book.id, defaultNoteId])

  const run = useCallback(
    async function make(into: Target) {
      ctrl.current?.abort()
      const c = new AbortController()
      ctrl.current = c
      const num = (v: unknown) => (typeof v === 'number' ? v : 0)
      try {
        await streamPost(
          `/api/books/${book.id}/highlights/summary`,
          { note_id: into === 'new' ? null : into },
          {
            signal: c.signal,
            onEvent: (ev) => {
              if (typeof ev.part === 'number')
                setPhase({ kind: 'writing', part: ev.part, of: num(ev.of), heading: String(ev.heading ?? ''), from: num(ev.from), to: num(ev.to) })
              if (typeof ev.written === 'number') setWritten((w) => w + 1)
              if (typeof ev.provider === 'string') setProvider(ev.provider)
              if (typeof ev.note === 'string') toast(ev.note)
              if (typeof ev.note_id === 'number') {
                const id = ev.note_id
                setNoteId(id)
                setTarget(id) // a new note, once made, is the one to carry on in
                onWritten(id)
              }
              if (ev.done) setPhase({ kind: 'done', added: num(ev.added) })
              if (ev.error) {
                setPhase({ kind: 'stopped', message: String(ev.error), left: num(ev.left) })
                if (needsKey(ev.kind))
                  openConnect({
                    reason: reasonFor(ev.kind),
                    onConnected: () => {
                      setPhase({ kind: 'starting' })
                      make(typeof ev.note_id === 'number' ? ev.note_id : into)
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

  const start = async (into: Target) => {
    setPhase({ kind: 'starting' })
    setWritten(0)
    await beforeWrite()
    run(into)
  }

  const stop = () => {
    ctrl.current?.abort()
    // Not how many parts are left: the part being written when Stop was pressed may still go in.
    setPhase({ kind: 'stopped', message: '', left: 0 })
  }

  const busy = phase.kind === 'starting' || phase.kind === 'writing'
  const chosen = info?.notes.find((n) => n.id === target)
  const missing = target === 'new' ? (info?.highlights ?? 0) : (chosen?.new ?? 0)

  return (
    <Modal
      title="Notes from highlights"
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
          {phase.kind === 'stopped' && info && (
            <button className="btn" onClick={() => start(target)}>
              <RefreshCw size={14} /> Carry on
            </button>
          )}
          {phase.kind === 'choose' && info && info.highlights > 0 && (
            <button className="btn-primary" onClick={() => start(target)} disabled={missing === 0}>
              <NotebookPen size={14} /> {target === 'new' ? 'Write a new note' : 'Add to note'}
            </button>
          )}
          {!busy && phase.kind !== 'choose' && noteId !== null && (
            <button className="btn-primary" onClick={() => onOpen(noteId)}>
              <NotebookPen size={14} /> Open the note
            </button>
          )}
        </>
      }
    >
      {phase.kind === 'loading' && (
        <div className="flex items-center gap-2 py-6 text-sm text-muted">
          <Loader2 size={16} className="animate-spin" /> Gathering your highlights…
        </div>
      )}

      {phase.kind === 'choose' && info && (
        <div className="space-y-5 py-2">
          {info.highlights === 0 ? (
            <div className="py-4 text-sm text-muted">No highlights yet</div>
          ) : (
            <>
              <Count n={info.highlights} label={info.highlights === 1 ? 'highlight' : 'highlights'} />
              <div>
                <label htmlFor="hl-target" className="mb-1.5 block text-sm font-medium">
                  Add to
                </label>
                <select
                  id="hl-target"
                  className="input"
                  value={String(target)}
                  onChange={(e) => setTarget(e.target.value === 'new' ? 'new' : Number(e.target.value))}
                >
                  {info.notes.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.title}
                      {n.folder ? ' · folder' : ''}
                    </option>
                  ))}
                  <option value="new">A new note</option>
                </select>
                {target !== 'new' && (
                  <div className="mt-2 text-sm text-muted">{missing === 0 ? 'All in this note' : `${plural(missing, 'highlight')} not in this note yet`}</div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {phase.kind === 'starting' && (
        <div className="flex items-center gap-2 py-6 text-sm text-muted">
          <Loader2 size={16} className="animate-spin" /> Reading your notes…
        </div>
      )}

      {phase.kind === 'writing' && (
        <div className="py-2">
          <div className="flex items-baseline justify-between gap-3 text-sm">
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

      {phase.kind === 'done' && (
        <div className="py-2">
          <Count n={phase.added} label={`${phase.added === 1 ? 'highlight' : 'highlights'} added`} />
        </div>
      )}

      {phase.kind === 'stopped' && (
        <div className="space-y-3 py-2">
          {phase.message ? (
            <div className="rounded-md border border-danger/40 px-3 py-2 text-sm text-danger">{phase.message}</div>
          ) : (
            <div className="text-sm text-muted">Stopped</div>
          )}
          {phase.left > 0 && <div className="text-sm text-muted">{plural(phase.left, 'part')} left to write</div>}
        </div>
      )}
    </Modal>
  )
}

function Count({ n, label }: { n: number; label: string }) {
  return (
    <div className="flex items-baseline gap-3">
      <span className="font-serif text-[2rem] leading-none tabular-nums">{n.toLocaleString()}</span>
      <span className="text-sm">{label}</span>
    </div>
  )
}
