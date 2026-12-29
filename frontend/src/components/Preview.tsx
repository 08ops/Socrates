import { Loader2, Sparkles, Undo2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { streamPost, type DraftPart, type NoteTarget } from '../lib/api'
import { needsKey, openConnect, reasonFor } from '../lib/connect'
import Markdown from './Markdown'
import { useToast } from './Toast'

/** A change as it streams in, as it will read: its part lines as headings, picture markers left out. */
const live = (text: string) =>
  text
    .replace(/^[ \t]*={3,}[ \t]*part[ \t]+\d+[ \t]*:?[ \t]*(.*?)[ \t]*=*[ \t]*$/gim, (_m, h: string) => (h ? `### ${h}` : ''))
    .replace(/\[\[\s*(?:image|figure)\s*\d+\s*\]\]/gi, '')
    .replace(/\[\[[^\]\n]*$/, '')

/**
 * What a feature wrote for a note, shown as it will read there, with a box to have Socrates change it ("shorter",
 * "add the diagram", "another worked example"). Socrates sees the pages it was written from and their figures.
 * Each change can be undone.
 */
export default function Preview({
  parts,
  onParts,
  bookId,
  before = '',
  after = '',
  headings = true,
  locked = false,
  onBusy,
}: {
  parts: DraftPart[]
  /** The parts after a change or an Undo: keep them. */
  onParts: (parts: DraftPart[]) => void | Promise<void>
  /** The book it was written from, whose pages Socrates reads when changing it. */
  bookId: number | null
  before?: string
  after?: string
  /** Show each part's chapter heading. */
  headings?: boolean
  /** Still being written: no changes yet. */
  locked?: boolean
  onBusy?: (busy: boolean) => void
}) {
  const toast = useToast()
  const [ask, setAsk] = useState('')
  const [history, setHistory] = useState<DraftPart[][]>([])
  const [changing, setChanging] = useState<{ text: string; group: number; of: number } | null>(null)
  const ctrl = useRef<AbortController | null>(null)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => () => ctrl.current?.abort(), [])
  useEffect(() => onBusy?.(changing !== null), [changing, onBusy])

  const change = async (instruction: string) => {
    if (!instruction.trim() || changing || locked) return
    const c = new AbortController()
    ctrl.current = c
    const was = parts
    setChanging({ text: '', group: 1, of: 1 })
    let text = ''
    try {
      await streamPost(
        '/api/revise',
        { parts: was, instruction, book_id: bookId },
        {
          signal: c.signal,
          onEvent: (ev) => {
            if (typeof ev.group === 'number') {
              text = ''
              setChanging({ text, group: ev.group, of: typeof ev.of === 'number' ? ev.of : 1 })
            }
            if (typeof ev.t === 'string') {
              text += ev.t
              setChanging((s) => (s ? { ...s, text } : s))
            }
            if (typeof ev.note === 'string') toast(ev.note)
            if (ev.done && Array.isArray(ev.parts)) {
              setHistory((h) => [...h.slice(-19), was])
              setAsk('')
              onParts(ev.parts as DraftPart[])
            }
            if (ev.error) {
              if (needsKey(ev.kind)) openConnect({ reason: reasonFor(ev.kind), onConnected: () => change(instruction) })
              else toast(String(ev.error), 'error')
            }
          },
        },
      )
    } catch (e) {
      if ((e as Error).name !== 'AbortError') toast((e as Error).message, 'error')
    } finally {
      if (ctrl.current === c) ctrl.current = null
      setChanging(null)
    }
  }

  const undo = () => {
    const prev = history[history.length - 1]
    if (!prev || changing) return
    setHistory((h) => h.slice(0, -1))
    onParts(prev)
  }

  const shown = parts.filter((p) => p.markdown.trim())

  return (
    <div className="flex min-h-full flex-col">
      <div className="flex-1 pb-4">
        {before.trim() && (
          <div className="mb-3 text-muted">
            <Markdown text={before} />
          </div>
        )}
        {changing ? (
          <div>
            <div className="mb-3 flex items-center gap-2 text-sm text-muted">
              <Loader2 size={14} className="animate-spin" /> Changing
              {changing.of > 1 ? ` · ${changing.group} of ${changing.of}` : '…'}
            </div>
            {changing.text && <Markdown text={live(changing.text)} />}
          </div>
        ) : (
          shown.map((p, i) => (
            <section key={i} className={i ? 'mt-6' : ''}>
              {headings && p.heading && <h3 className="mb-2 border-b border-line pb-1 font-serif text-xl">{p.heading}</h3>}
              <Markdown text={p.markdown} />
            </section>
          ))
        )}
        {after.trim() && !changing && (
          <div className="mt-3 text-sm text-muted">
            <Markdown text={after} />
          </div>
        )}
      </div>
      <form
        className="sticky -bottom-4 -mx-5 -mb-4 flex items-center gap-2 border-t border-line bg-surface px-5 py-3"
        onSubmit={(e) => {
          e.preventDefault()
          change(ask)
        }}
      >
        <input
          ref={input}
          className="input h-9 flex-1 text-sm"
          placeholder="Ask Socrates to change it"
          value={ask}
          onChange={(e) => setAsk(e.target.value)}
          disabled={locked || changing !== null}
          maxLength={2000}
        />
        {changing ? (
          <button type="button" className="btn h-9" onClick={() => ctrl.current?.abort()}>
            Stop
          </button>
        ) : (
          <button type="submit" className="btn h-9" disabled={locked || !ask.trim()} title="Change it">
            <Sparkles size={14} /> Change
          </button>
        )}
        {history.length > 0 && (
          <button
            type="button"
            className="btn-icon h-9 w-9"
            onClick={undo}
            disabled={changing !== null}
            title="Undo the last change"
            aria-label="Undo the last change"
          >
            <Undo2 size={15} />
          </button>
        )}
      </form>
    </div>
  )
}

/** Which note a preview goes into: one of the book's (or its folder's) notes, or a new one. */
export function TargetSelect({
  targets,
  value,
  onChange,
  disabled,
}: {
  targets: NoteTarget[]
  value: number | null
  onChange: (noteId: number | null) => void
  disabled?: boolean
}) {
  return (
    <label className="flex items-center gap-2 text-sm text-muted">
      Add to
      <select
        className="input h-8 w-auto max-w-[13rem] py-1 text-sm text-ink"
        value={value === null ? 'new' : String(value)}
        onChange={(e) => onChange(e.target.value === 'new' ? null : Number(e.target.value))}
        disabled={disabled}
      >
        {targets.map((n) => (
          <option key={n.id} value={n.id}>
            {n.title}
            {n.folder ? ' · folder' : ''}
          </option>
        ))}
        <option value="new">A new note</option>
      </select>
    </label>
  )
}
