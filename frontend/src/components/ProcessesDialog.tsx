import { Loader2, NotebookPen, RefreshCw, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, streamPost, type Book, type Draft, type DraftPart, type ProcessesState } from '../lib/api'
import { needsKey, openConnect, reasonFor } from '../lib/connect'
import Modal from './Modal'
import Preview, { TargetSelect } from './Preview'
import { useToast } from './Toast'

type Target = number | 'new'
type Scope = 'chapter' | 'book'

type Phase =
  | { kind: 'loading' }
  | { kind: 'choose' }
  | { kind: 'starting' }
  | { kind: 'writing'; part: number; of: number; heading: string; from: number; to: number }
  | { kind: 'preview' }
  | { kind: 'none' } // gone through, and nothing found
  | { kind: 'stopped'; message: string; left: number } // cut short: an error (message), or Stop (no message)

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`
const pages = (from: number, to: number) => (from === to ? `p. ${from}` : `pp. ${from}–${to}`)

/**
 * Goes through the chapter being read (or the whole book) for processes, and writes each one up for a note the
 * student picks (or a new one): its steps, a worked example, tables for the working and the figures it needs.
 * What it finds shows in a preview as it's written; once Socrates has changed what the student asked, it goes into
 * the note under its chapters' headings. Pages already gone through for that note are skipped.
 */
export default function ProcessesDialog({
  book,
  page,
  defaultNoteId,
  beforeWrite,
  onClose,
  onAdded,
}: {
  book: Book
  /** The page being read: its chapter is offered first. */
  page: number
  /** The note the student has open, offered first. */
  defaultNoteId: number | null
  /** Save the open note's unsaved typing before anything is added to it. */
  beforeWrite: () => Promise<void>
  onClose: () => void
  /** It went into this note. */
  onAdded: (noteId: number, title: string) => void
}) {
  const toast = useToast()
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' })
  const [info, setInfo] = useState<ProcessesState | null>(null)
  const [target, setTarget] = useState<Target>('new')
  const [scope, setScope] = useState<Scope>('chapter')
  const [written, setWritten] = useState(0) // parts written in this run
  const [found, setFound] = useState(0) // processes found in this run
  const [draft, setDraft] = useState<Draft | null>(null)
  const [provider, setProvider] = useState('')
  const [changing, setChanging] = useState(false)
  const [adding, setAdding] = useState(false)
  const ctrl = useRef<AbortController | null>(null)
  const [startPage] = useState(page) // the chapter offered stays the one it was opened on

  const show = useCallback(
    async (s: ProcessesState) => {
      const ids = new Set(s.notes.map((n) => n.id))
      setInfo(s)
      setScope(s.chapter ? 'chapter' : 'book')
      if (s.draft) {
        const d = await api.draft(book.id, 'processes')
        setDraft(d)
        setTarget(d?.note_id ?? 'new')
        setPhase({ kind: 'preview' })
      } else {
        setDraft(null)
        setTarget(defaultNoteId !== null && ids.has(defaultNoteId) ? defaultNoteId : (s.last_note_id ?? s.notes[0]?.id ?? 'new'))
        setPhase({ kind: 'choose' })
      }
    },
    [book.id, defaultNoteId],
  )
  const load = useCallback(() => api.processesState(book.id, startPage).then(show), [book.id, startPage, show])

  useEffect(() => {
    api
      .processesState(book.id, startPage)
      .then(show)
      .catch((e: Error) => setPhase({ kind: 'stopped', message: e.message, left: 0 }))
    return () => ctrl.current?.abort()
  }, [book.id, startPage, show])

  const fetchDraft = useCallback(() => api.draft(book.id, 'processes').then(setDraft, () => undefined), [book.id])

  const run = useCallback(
    async function make(into: Target, from: Scope) {
      ctrl.current?.abort()
      const c = new AbortController()
      ctrl.current = c
      const num = (v: unknown) => (typeof v === 'number' ? v : 0)
      try {
        await streamPost(
          `/api/books/${book.id}/processes`,
          { note_id: into === 'new' ? null : into, scope: from, page: startPage },
          {
            signal: c.signal,
            onEvent: (ev) => {
              if (typeof ev.part === 'number')
                setPhase({ kind: 'writing', part: ev.part, of: num(ev.of), heading: String(ev.heading ?? ''), from: num(ev.from), to: num(ev.to) })
              if (typeof ev.written === 'number') {
                setWritten((w) => w + 1)
                setFound((f) => f + num(ev.found))
                if (num(ev.found)) fetchDraft()
              }
              if (typeof ev.provider === 'string') setProvider(ev.provider)
              if (typeof ev.note === 'string') toast(ev.note)
              if (ev.done) {
                if (typeof ev.draft_id === 'number') fetchDraft().then(() => setPhase({ kind: 'preview' }))
                else setPhase({ kind: 'none' })
              }
              if (ev.error) {
                setPhase({ kind: 'stopped', message: String(ev.error), left: num(ev.left) })
                fetchDraft()
                if (needsKey(ev.kind))
                  openConnect({
                    reason: reasonFor(ev.kind),
                    onConnected: () => {
                      setPhase({ kind: 'starting' })
                      make(into, from)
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
    [book.id, fetchDraft, startPage, toast],
  )

  const start = async () => {
    setPhase({ kind: 'starting' })
    setWritten(0)
    setFound(0)
    await beforeWrite() // what the note has isn't written again: its unsaved typing too
    run(target, scope)
  }

  const stop = () => {
    ctrl.current?.abort()
    // Not how many parts are left: the part being written when Stop was pressed may still come in.
    setPhase({ kind: 'stopped', message: '', left: 0 })
    setTimeout(fetchDraft, 400)
  }

  const changeParts = (parts: DraftPart[]) => {
    if (!draft) return
    setDraft({ ...draft, parts })
    api.editDraft(draft.id, { parts }).then(setDraft, (e: Error) => toast(e.message, 'error'))
  }

  const pickNote = (noteId: number | null) => {
    if (!draft) return
    setTarget(noteId ?? 'new')
    setDraft({ ...draft, note_id: noteId })
    api.editDraft(draft.id, noteId === null ? { new_note: true } : { note_id: noteId }).then(setDraft, (e: Error) => toast(e.message, 'error'))
  }

  const add = async () => {
    if (!draft) return
    setAdding(true)
    try {
      await beforeWrite()
      const r = await api.applyDraft(draft.id)
      onAdded(r.note_id, r.title)
      onClose()
    } catch (e) {
      toast((e as Error).message, 'error')
      setAdding(false)
    }
  }

  const discard = async () => {
    if (!draft) return
    try {
      await api.discardDraft(draft.id)
      setProvider('')
      await load()
    } catch (e) {
      toast((e as Error).message, 'error')
    }
  }

  const writing = phase.kind === 'starting' || phase.kind === 'writing'
  const busy = writing || changing || adding
  const chosen = info?.notes.find((n) => n.id === target)
  const inScope = scope === 'chapter' && info?.chapter ? info.chapter.to - info.chapter.from + 1 : (info?.pages ?? 0)
  const left = target === 'new' ? inScope : (chosen?.left[scope] ?? 0)
  const hasDraft = !!draft && draft.parts.some((p) => p.markdown.trim())

  return (
    <Modal
      wide={hasDraft}
      title="Processes"
      subtitle={book.title}
      onClose={onClose}
      working={writing}
      status={
        phase.kind === 'starting'
          ? 'Reading your notes'
          : phase.kind === 'writing'
            ? `Part ${phase.part} of ${phase.of}`
            : phase.kind === 'stopped'
              ? 'Stopped'
              : phase.kind === 'none'
                ? 'No processes found'
                : 'Ready'
      }
      footer={
        <>
          {provider && <span className="mr-auto text-xs text-muted">Written by {provider}</span>}
          {writing && (
            <button className="btn" onClick={stop}>
              Stop
            </button>
          )}
          {hasDraft && !writing && (
            <button className="btn-icon" onClick={discard} disabled={busy} title="Throw this away" aria-label="Throw this away">
              <Trash2 size={15} />
            </button>
          )}
          {phase.kind === 'stopped' && info && (
            <button className="btn" onClick={start} disabled={busy}>
              <RefreshCw size={14} /> Carry on
            </button>
          )}
          {phase.kind === 'choose' && info && info.pages > 0 && (
            <button className="btn-primary" onClick={start} disabled={left === 0}>
              <NotebookPen size={14} /> Go through
            </button>
          )}
          {hasDraft && phase.kind !== 'choose' && (
            <>
              <TargetSelect targets={draft.targets} value={draft.note_id} onChange={pickNote} disabled={busy} />
              <button className="btn-primary" onClick={add} disabled={busy}>
                {adding ? <Loader2 size={14} className="animate-spin" /> : <NotebookPen size={14} />}{' '}
                {draft.note_id === null ? 'Write a new note' : 'Add to note'}
              </button>
            </>
          )}
        </>
      }
    >
      {phase.kind === 'loading' && (
        <div className="flex items-center gap-2 py-6 text-sm text-muted">
          <Loader2 size={16} className="animate-spin" />
        </div>
      )}

      {phase.kind === 'choose' && info && (
        <div className="space-y-5 py-2">
          {left === 0 ? (
            <div className="text-sm text-muted">All gone through</div>
          ) : (
            <Count n={left} label={left === 1 ? 'page to go through' : 'pages to go through'} />
          )}
          {info.chapter && (
            <div>
              <label htmlFor="pr-scope" className="mb-1.5 block text-sm font-medium">
                From
              </label>
              <select id="pr-scope" className="input" value={scope} onChange={(e) => setScope(e.target.value as Scope)}>
                <option value="chapter">
                  {info.chapter.title} ({pages(info.chapter.from, info.chapter.to)})
                </option>
                <option value="book">The whole book</option>
              </select>
            </div>
          )}
          <div>
            <label htmlFor="pr-target" className="mb-1.5 block text-sm font-medium">
              For
            </label>
            <select
              id="pr-target"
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
          </div>
        </div>
      )}

      {phase.kind === 'starting' && (
        <div className="flex items-center gap-2 py-6 text-sm text-muted">
          <Loader2 size={16} className="animate-spin" /> Reading your notes…
        </div>
      )}

      {phase.kind === 'writing' && (
        <div className="pb-4">
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="flex min-w-0 items-center gap-2">
              <Loader2 size={14} className="shrink-0 animate-spin text-muted" />
              <span className="truncate">
                Going through {phase.heading ? <span className="font-serif italic">{phase.heading}</span> : pages(phase.from, phase.to)}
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
          {found > 0 && <div className="mt-2 text-xs text-muted">{plural(found, 'process', 'processes')} found</div>}
        </div>
      )}

      {phase.kind === 'none' && <div className="py-4 text-sm text-muted">No processes found</div>}

      {phase.kind === 'stopped' && (
        <div className="space-y-3 pb-4">
          {phase.message ? (
            <div className="rounded-md border border-danger/40 px-3 py-2 text-sm text-danger">{phase.message}</div>
          ) : (
            <div className="text-sm text-muted">Stopped</div>
          )}
          {phase.left > 0 && <div className="text-sm text-muted">{plural(phase.left, 'part')} left to go through</div>}
        </div>
      )}

      {hasDraft && phase.kind !== 'choose' && phase.kind !== 'loading' && (
        <Preview parts={draft.parts} onParts={changeParts} bookId={book.id} locked={writing} onBusy={setChanging} />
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
