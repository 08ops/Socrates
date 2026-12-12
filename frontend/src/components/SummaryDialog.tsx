import { Check, Copy, Flag, Loader2, NotebookPen, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { streamPost, type Book, type Chapter, type SummaryStyle } from '../lib/api'
import { needsKey, openConnect, reasonFor } from '../lib/connect'
import { escapeHtml, markdownToHtml } from '../lib/markdown'
import { reading } from '../lib/readingPrefs'
import { reportUrl } from '../lib/report'
import { markdownToSpeech } from '../lib/speech'
import ListenButton from './ListenButton'
import Markdown from './Markdown'
import Modal from './Modal'
import { useToast } from './Toast'

const STYLES: { id: SummaryStyle; label: string; hint: string }[] = [
  { id: 'brief', label: 'Brief', hint: 'A short overview' },
  { id: 'detailed', label: 'Detailed', hint: 'Section by section, with takeaways' },
  { id: 'keypoints', label: 'Key points + terms', hint: 'Study notes with self-test questions' },
]

export default function SummaryDialog({
  book,
  chapter,
  onClose,
  onInsert,
  onSummarized,
}: {
  book: Book
  chapter: Chapter
  onClose: () => void
  onInsert: (html: string) => void
  onSummarized: (chapterId: number) => void
}) {
  const toast = useToast()
  const [style, setStyle] = useState<SummaryStyle>(reading.summaryStyle)
  const [text, setText] = useState('')
  const [state, setState] = useState<'loading' | 'streaming' | 'done' | 'error'>('loading')
  const [cached, setCached] = useState(false)
  const [provider, setProvider] = useState('')
  const [error, setError] = useState('')
  const [inserted, setInserted] = useState(false)
  const ctrl = useRef<AbortController | null>(null)

  const run = useCallback(
    async function summarize(s: SummaryStyle, force = false) {
      ctrl.current?.abort()
      const c = new AbortController()
      ctrl.current = c
      setText('')
      setError('')
      setProvider('')
      setInserted(false)
      setState('loading')
      let acc = ''
      try {
        await streamPost(
          `/api/books/${book.id}/summarize`,
          { chapter_id: chapter.id, style: s, force },
          {
            signal: c.signal,
            onEvent: (ev) => {
              if ('cached' in ev) setCached(Boolean(ev.cached))
              if (typeof ev.provider === 'string') setProvider(ev.provider)
              if (typeof ev.note === 'string') toast(ev.note)
              if (typeof ev.t === 'string') {
                acc += ev.t
                setText(acc)
                setState('streaming')
              }
              if (ev.done) {
                setState('done')
                onSummarized(chapter.id)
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
    [book.id, chapter.id, onSummarized, toast],
  )

  useEffect(() => {
    run(style)
    return () => ctrl.current?.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const pickStyle = (s: SummaryStyle) => {
    setStyle(s)
    reading.setSummaryStyle(s)
    run(s)
  }

  const insert = () => {
    const label = STYLES.find((x) => x.id === style)?.label ?? 'Summary'
    onInsert(
      `<h2>${escapeHtml(chapter.title)}</h2><p><em>${label} summary · pages ${chapter.start_page}–${chapter.end_page}</em></p>${markdownToHtml(text)}`,
    )
    setInserted(true)
  }

  const busy = state === 'loading' || state === 'streaming'

  return (
    <Modal
      wide
      title={chapter.title}
      subtitle={`Pages ${chapter.start_page}–${chapter.end_page} · ${chapter.end_page - chapter.start_page + 1} pages`}
      onClose={onClose}
      footer={
        <>
          {(provider || (state === 'done' && cached)) && (
            <span className="mr-auto text-xs text-muted">
              {state === 'done' && cached ? 'Saved summary' : ''}
              {provider && <span className="block">Written by {provider}</span>}
            </span>
          )}
          <button className="btn" onClick={() => run(style, true)} disabled={busy}>
            <RefreshCw size={14} /> Regenerate
          </button>
          <button className="btn" onClick={() => navigator.clipboard.writeText(text).then(() => toast('Copied'))} disabled={!text || busy}>
            <Copy size={14} /> Copy
          </button>
          <ListenButton className="btn" size={14} id={`summary-${chapter.id}`} text={() => markdownToSpeech(text)} label="Listen" disabled={!text || busy} />
          {text && !busy && (
            <a className="btn-icon" href={reportUrl('Summary', text, provider)} target="_blank" rel="noreferrer" title="Report this summary" aria-label="Report this summary">
              <Flag size={14} />
            </a>
          )}
          <button className="btn-primary" onClick={insert} disabled={state !== 'done' || inserted}>
            {inserted ? <Check size={14} /> : <NotebookPen size={14} />} {inserted ? 'Added to notes' : 'Add to notes'}
          </button>
        </>
      }
    >
      <div className="mb-4 flex flex-wrap gap-1.5">
        {STYLES.map((s) => (
          <button key={s.id} className={`chip ${style === s.id ? 'active' : ''}`} onClick={() => pickStyle(s.id)} title={s.hint} disabled={busy && style === s.id}>
            {s.label}
          </button>
        ))}
      </div>
      {state === 'loading' && (
        <div className="flex items-center gap-2 py-8 text-sm text-muted">
          <Loader2 size={16} className="animate-spin" /> Reading {chapter.end_page - chapter.start_page + 1} pages…
        </div>
      )}
      {state === 'error' && <div className="rounded-md border border-danger/40 px-3 py-2 text-sm text-danger">{error}</div>}
      {text && <Markdown text={text} />}
    </Modal>
  )
}
