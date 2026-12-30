import { Copy, Flag, Loader2, NotebookPen, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, streamPost, type Book, type Draft, type DraftPart, type SummaryStyle } from '../lib/api'
import { needsKey, openConnect, reasonFor } from '../lib/connect'
import { hideFigureMarkers } from '../lib/markdown'
import { previewText } from '../lib/preview'
import { reading } from '../lib/readingPrefs'
import { reportUrl } from '../lib/report'
import { markdownToSpeech } from '../lib/speech'
import ListenButton from './ListenButton'
import Markdown from './Markdown'
import Modal from './Modal'
import Preview, { TargetSelect } from './Preview'
import { useToast } from './Toast'

const STYLES: { id: SummaryStyle; label: string; hint: string }[] = [
  { id: 'brief', label: 'Brief', hint: 'A short overview' },
  { id: 'detailed', label: 'Detailed', hint: 'Section by section, with takeaways' },
  { id: 'keypoints', label: 'Key points + terms', hint: 'Study notes with self-test questions' },
]

/** What is summarized: a chapter, or a range of pages. */
export interface SummaryTarget {
  chapterId: number | null
  title: string
  start: number
  end: number
}

/**
 * A summary of a chapter (or some pages), with the figures it needs cut out of the pages. It is shown as a preview
 * Socrates can change, then written into a new note, or added under the chapter's heading in one of the book's.
 * The last preview is kept: opening the same pages again shows it as it was left.
 */
export default function SummaryDialog({
  book,
  target,
  beforeWrite,
  onClose,
  onAdded,
  onSummarized,
}: {
  book: Book
  target: SummaryTarget
  /** Save the open note's unsaved typing before anything is added to it. */
  beforeWrite: () => Promise<void>
  onClose: () => void
  /** It went into this note. */
  onAdded: (noteId: number, title: string) => void
  onSummarized: (chapterId: number) => void
}) {
  const toast = useToast()
  const [style, setStyle] = useState<SummaryStyle>(reading.summaryStyle)
  const [text, setText] = useState('')
  const [state, setState] = useState<'checking' | 'loading' | 'streaming' | 'preview' | 'error'>('checking')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [cached, setCached] = useState(false)
  const [provider, setProvider] = useState('')
  const [error, setError] = useState('')
  const [changing, setChanging] = useState(false)
  const [adding, setAdding] = useState(false)
  const ctrl = useRef<AbortController | null>(null)
  const into = useRef<number | null>(null) // the note picked, kept for the next summary

  const pages = target.end - target.start + 1

  const keep = useCallback(
    async (content: string, s: SummaryStyle) => {
      try {
        const d = await api.createDraft(book.id, {
          kind: 'summary',
          note_id: into.current,
          title: target.title,
          parts: [{ heading: target.title, markdown: content, pages: [target.start, target.end] }],
          source: { chapter_id: target.chapterId, start_page: target.start, end_page: target.end, style: s },
        })
        setDraft(d)
        setState('preview')
      } catch (e) {
        setError((e as Error).message)
        setState('error')
      }
    },
    [book.id, target],
  )

  const run = useCallback(
    async function summarize(s: SummaryStyle, force = false) {
      ctrl.current?.abort()
      const c = new AbortController()
      ctrl.current = c
      setText('')
      setError('')
      setProvider('')
      setState('loading')
      let acc = ''
      const which = target.chapterId !== null ? { chapter_id: target.chapterId } : { start_page: target.start, end_page: target.end, title: target.title }
      try {
        await streamPost(
          `/api/books/${book.id}/summarize`,
          { ...which, style: s, force },
          {
            signal: c.signal,
            onEvent: (ev) => {
              if ('cached' in ev) setCached(Boolean(ev.cached))
              if (typeof ev.provider === 'string') setProvider(ev.provider)
              if (typeof ev.note === 'string') toast(ev.note)
              if (typeof ev.t === 'string') {
                acc += ev.t
                setText(hideFigureMarkers(acc))
                setState('streaming')
              }
              if (ev.done) {
                if (target.chapterId !== null) onSummarized(target.chapterId)
                const summary = ev.summary as { content?: string } | undefined
                keep(summary?.content ?? acc, s)
              }
              if (ev.error) {
                setError(String(ev.error))
                setState('error')
                // Once Gemini is connected, summarize again.
                if (needsKey(ev.kind)) openConnect({ reason: reasonFor(ev.kind), onConnected: () => summarize(s, force) })
              }
            },
          },
        )
      } catch (e) {
        if ((e as Error).name !== 'AbortError') {
          setError((e as Error).message)
          setState('error')
        }
      }
    },
    [book.id, keep, onSummarized, target, toast],
  )

  useEffect(() => {
    let live = true
    // The preview left last time for these pages, as it was left; otherwise a summary.
    api
      .draft(book.id, 'summary')
      .catch(() => null)
      .then((d) => {
        if (!live) return
        if (d && d.source.start_page === target.start && d.source.end_page === target.end) {
          setDraft(d)
          into.current = d.note_id
          if (typeof d.source.style === 'string') setStyle(d.source.style as SummaryStyle)
          setState('preview')
        } else run(reading.summaryStyle())
      })
    return () => {
      live = false
      ctrl.current?.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const pickStyle = (s: SummaryStyle) => {
    setStyle(s)
    reading.setSummaryStyle(s)
    run(s)
  }

  const changeParts = (parts: DraftPart[]) => {
    if (!draft) return
    setDraft({ ...draft, parts })
    api.editDraft(draft.id, { parts }).then(setDraft, (e: Error) => toast(e.message, 'error'))
  }

  const pickNote = (noteId: number | null) => {
    if (!draft) return
    into.current = noteId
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

  const working = state === 'loading' || state === 'streaming'
  const busy = working || state === 'checking' || changing || adding
  const shown = draft ? previewText(draft.parts, false) : text

  return (
    <Modal
      wide
      title={target.title}
      subtitle={`${target.start === target.end ? `Page ${target.start}` : `Pages ${target.start}–${target.end}`} · ${pages} page${pages === 1 ? '' : 's'}`}
      onClose={onClose}
      working={working}
      status={
        state === 'loading' ? `Reading ${pages} page${pages === 1 ? '' : 's'}` : state === 'streaming' ? 'Writing' : state === 'error' ? 'Stopped' : 'Ready'
      }
      footer={
        <>
          {(provider || (state === 'preview' && cached)) && (
            <span className="mr-auto text-xs text-muted">
              {state === 'preview' && cached ? 'Saved summary' : ''}
              {provider && <span className="block">Written by {provider}</span>}
            </span>
          )}
          <button className="btn" onClick={() => run(style, true)} disabled={busy}>
            <RefreshCw size={14} /> Regenerate
          </button>
          <button
            className="btn-icon"
            onClick={() => navigator.clipboard.writeText(shown).then(() => toast('Copied'))}
            disabled={!shown || busy}
            title="Copy"
            aria-label="Copy"
          >
            <Copy size={15} />
          </button>
          <ListenButton
            className="btn-icon"
            size={15}
            id={`summary-${target.start}-${target.end}`}
            text={() => markdownToSpeech(shown)}
            disabled={!shown || busy}
          />
          {shown && !busy && (
            <a
              className="btn-icon"
              href={reportUrl('Summary', shown, provider)}
              target="_blank"
              rel="noreferrer"
              title="Report this summary"
              aria-label="Report this summary"
            >
              <Flag size={14} />
            </a>
          )}
          {draft && <TargetSelect targets={draft.targets} value={draft.note_id} onChange={pickNote} disabled={busy} />}
          <button className="btn-primary" onClick={add} disabled={state !== 'preview' || busy}>
            {adding ? <Loader2 size={14} className="animate-spin" /> : <NotebookPen size={14} />} {draft?.note_id ? 'Add to note' : 'Write a new note'}
          </button>
        </>
      }
    >
      <div className="mb-4 flex flex-wrap gap-1.5">
        {STYLES.map((s) => (
          <button key={s.id} className={`chip ${style === s.id ? 'active' : ''}`} onClick={() => pickStyle(s.id)} title={s.hint} disabled={busy}>
            {s.label}
          </button>
        ))}
      </div>
      {state === 'checking' && (
        <div className="flex items-center gap-2 py-8 text-sm text-muted">
          <Loader2 size={16} className="animate-spin" />
        </div>
      )}
      {state === 'loading' && (
        <div className="flex items-center gap-2 py-8 text-sm text-muted">
          <Loader2 size={16} className="animate-spin" /> Reading {pages} page
          {pages === 1 ? '' : 's'}…
        </div>
      )}
      {state === 'error' && <div className="rounded-md border border-danger/40 px-3 py-2 text-sm text-danger">{error}</div>}
      {state === 'streaming' && text && <Markdown text={text} />}
      {state === 'preview' && draft && <Preview parts={draft.parts} onParts={changeParts} bookId={book.id} headings={false} onBusy={setChanging} />}
    </Modal>
  )
}
