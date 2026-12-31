import { BookOpen, Check, Copy, Flag, Highlighter, Loader2, NotebookPen, Reply, SendHorizonal, Square, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api, streamPost, type Book, type ChatMessage, type Folder, type Mode, type Snip, type Source } from '../lib/api'
import { COMMAND_OF, commandsFor, MODE_NAMES, parseCommand, type Command } from '../lib/commands'
import { needsKey, openConnect, reasonFor } from '../lib/connect'
import { hideFigureMarkers } from '../lib/markdown'
import { reportUrl } from '../lib/report'
import { openBook } from '../lib/route'
import { citeSources, pageList, parseSources } from '../lib/sources'
import { markdownToSpeech } from '../lib/speech'
import type { AnswerForNotes } from './AnswerPreview'
import ListenButton from './ListenButton'
import Markdown from './Markdown'
import { useToast } from './Toast'

export interface AskRequest {
  key: number
  mode: Mode
  page: number
  selection?: string
  snip?: Snip
  note?: NoteRef // the selection is from this note
  question?: string
  autoSend: boolean
}

/** A note a question is about (on the notes page). */
export interface NoteRef {
  id: number
  title: string
}

interface Attachment {
  page: number
  selection?: string
  snip?: Snip
  note?: NoteRef // the selection is from this note
  quote?: string // replying to this part of an answer
}

/** Where a selection inside an answer was made, for the Reply button beside it. */
interface Picked {
  answer: ChatMessage
  text: string
  x: number
  y: number
}

type Session = 'socratic' | 'quiz'
const SEARCH_MODES: Mode[] = ['book', 'folder', 'library']

/** A passage as a Markdown quote. */
const quote = (text: string) => text.split('\n').map((line) => `> ${line}`.trimEnd()).join('\n')

/**
 * Socrates: a chat about the book. Plain text asks about the page you're on; a slash command
 * (/summarize, /define, /quiz…) asks for something specific.
 */
export default function SocratesPanel({
  book,
  folder,
  page,
  request,
  onJump,
  onAddToNotes,
  onStudy,
  onFormulaSheet,
  onHighlightSummary,
  onProcesses,
  onSummarize,
  notes,
  onNote,
}: {
  book: Book
  folder: Folder | null // the folder the book is in, if any
  page: number
  request: AskRequest | null
  onJump: (page: number) => void
  /** Show an answer as it will go into notes, to add it from there. */
  onAddToNotes: (answer: AnswerForNotes) => void
  onStudy?: () => void
  onFormulaSheet?: () => void
  onHighlightSummary?: () => void
  onProcesses?: () => void
  /** /summarize: a summary of these pages ("12-18"), or of the chapter being read (""), for notes. */
  onSummarize?: (pages: string) => void
  /** On the notes page: questions are about the note showing. `current` saves it and says which it is (null: nothing written yet). */
  notes?: { current: () => Promise<NoteRef | null> }
  /** Show the note a question was about. */
  onNote?: (id: number) => void
}) {
  const toast = useToast()
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [streamText, setStreamText] = useState<string | null>(null)
  const [streamProvider, setStreamProvider] = useState<string | null>(null)
  const [streamSources, setStreamSources] = useState<Source[]>([])
  const [session, setSession] = useState<Session | null>(null)
  const [input, setInput] = useState('')
  const [attachment, setAttachment] = useState<Attachment | null>(null)
  const [picked, setPicked] = useState<Picked | null>(null)
  const [added, setAdded] = useState<Set<number>>(new Set())
  const [menuIndex, setMenuIndex] = useState(0)
  const [menuClosed, setMenuClosed] = useState(false)
  const abort = useRef<AbortController | null>(null)
  const scrollBox = useRef<HTMLDivElement>(null)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const lastRequest = useRef<number>(-1)
  // Questions from the reader wait for the history, or it would load over the question just sent.
  const [loaded, setLoaded] = useState(false)
  const commands = commandsFor(folder, !!onStudy, !!onFormulaSheet, !!onHighlightSummary, !!onProcesses, !!onSummarize, !!notes)

  // Opening a book's chat shows its latest messages, as does an answer finishing while you're at the bottom.
  const toEnd = useRef(false)
  useEffect(() => {
    api
      .chat(book.id)
      .then((m) => {
        toEnd.current = true
        setMessages(m)
      })
      .catch(() => undefined)
      .finally(() => setLoaded(true))
  }, [book.id])
  useLayoutEffect(() => {
    const box = scrollBox.current
    if (!toEnd.current || !box) return
    toEnd.current = false
    box.scrollTop = box.scrollHeight
  }, [messages])

  const scrollDown = () => requestAnimationFrame(() => scrollBox.current?.scrollTo({ top: scrollBox.current.scrollHeight }))

  const focusInput = (text?: string) => {
    if (text !== undefined) setInput(text)
    requestAnimationFrame(() => {
      const t = textarea.current
      if (!t) return
      t.focus()
      t.setSelectionRange(t.value.length, t.value.length)
    })
  }

  const send = useCallback(
    async function ask(sendMode: Mode, question: string, att: Attachment | null) {
      if (abort.current) return
      const q = question.trim()
      if (sendMode === 'ask' && !q && !att) return
      const effectiveMode: Mode = sendMode === 'ask' && !q ? 'explain' : sendMode
      const ctrl = new AbortController()
      abort.current = ctrl
      // On the notes page a question is about the note showing (saved first), or the note the selection is from.
      const about = att?.note ?? (notes && !att?.snip && !SEARCH_MODES.includes(effectiveMode) ? await notes.current().catch(() => null) : null)
      const tempId = -Date.now()
      const temp: ChatMessage = {
        id: tempId,
        book_id: book.id,
        role: 'user',
        content: q,
        mode: effectiveMode,
        selection: att?.selection ?? null,
        quote: att?.quote ?? null,
        image: att?.snip?.name ?? null,
        page: about ? null : (att?.page ?? page),
        note_id: about?.id ?? null,
        created_at: new Date().toISOString(),
      }
      setMessages((ms) => [...ms, temp])
      setInput('')
      setAttachment(null)
      setStreamText('')
      scrollDown()

      let text = ''
      let provider: string | null = null
      let sources: Source[] = []
      let failed = false
      let keyProblem: 'no_key' | 'bad_key' | null = null
      let realId: number | null = null
      setStreamProvider(null)
      setStreamSources([])
      try {
        await streamPost(
          `/api/books/${book.id}/ask`,
          {
            mode: effectiveMode,
            question: q,
            selection: att?.selection ?? '',
            quote: att?.quote ?? '',
            page: about ? null : (att?.page ?? page),
            image: att?.snip?.name ?? null,
            note_id: about?.id ?? null,
          },
          {
            signal: ctrl.signal,
            onEvent: (ev) => {
              if (ev.user) {
                realId = (ev.user as ChatMessage).id
                setMessages((ms) => ms.map((m) => (m.id === tempId ? (ev.user as ChatMessage) : m)))
              }
              if (typeof ev.provider === 'string') {
                provider = ev.provider
                setStreamProvider(provider)
              }
              if (Array.isArray(ev.sources)) {
                sources = ev.sources as Source[]
                setStreamSources(sources)
              }
              if (typeof ev.note === 'string') toast(ev.note)
              if (typeof ev.t === 'string') {
                text += ev.t
                setStreamText(effectiveMode === 'process' ? hideFigureMarkers(text) : text)
                const box = scrollBox.current
                if (box && box.scrollHeight - box.scrollTop - box.clientHeight < 160) scrollDown()
              }
              if (ev.done) {
                const box = scrollBox.current
                toEnd.current = !!box && box.scrollHeight - box.scrollTop - box.clientHeight < 160
                setMessages((ms) => [...ms, ev.message as ChatMessage])
              }
              if (ev.error) {
                failed = true
                if (needsKey(ev.kind)) keyProblem = ev.kind
                else toast(String(ev.error), 'error')
              }
            },
          },
        )
      } catch (e) {
        if ((e as Error).name === 'AbortError') {
          if (text)
            setMessages((ms) => [
              ...ms,
              {
                ...temp,
                id: tempId - 1,
                role: 'model',
                content: (effectiveMode === 'process' ? hideFigureMarkers(text) : text) + '\n\n*(stopped)*',
                selection: null,
                image: null,
                provider,
                sources: sources.length ? JSON.stringify(sources) : null,
              },
            ])
        } else {
          failed = true
          toast(`Could not reach Socrates: ${(e as Error).message}`, 'error')
        }
      } finally {
        abort.current = null
        setStreamText(null)
        if (failed) {
          // Put everything back so the question can be retried.
          setMessages((ms) => ms.filter((m) => m.id !== tempId && m.id !== realId))
          const cmd = COMMAND_OF[effectiveMode]
          setInput(cmd && effectiveMode !== session ? `/${cmd} ${q}`.trim() : q)
          setAttachment(att)
          // Once Gemini is connected, ask again.
          if (keyProblem) openConnect({ reason: reasonFor(keyProblem), onConnected: () => ask(sendMode, question, att) })
        }
      }
    },
    [book.id, page, toast, session, notes],
  )

  // Requests coming from the reader (selection toolbar, snip popover, search).
  useEffect(() => {
    if (!request || !loaded || request.key === lastRequest.current) return
    lastRequest.current = request.key
    const att: Attachment | null =
      request.selection || request.snip ? { page: request.page, selection: request.selection, snip: request.snip, note: request.note } : null
    setSession(request.mode === 'socratic' || request.mode === 'quiz' ? request.mode : null)
    if (request.autoSend) send(request.mode, request.question ?? '', att)
    else {
      setAttachment(att)
      focusInput(request.question ?? input)
    }
    // `input` is only read to keep what was typed; it shouldn't re-run this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, send, loaded])

  const clear = async () => {
    if (!messages.length || !confirm('Clear this conversation?')) return
    await api.clearChat(book.id)
    setMessages([])
    setSession(null)
  }

  const run = (c: Command, rest: string) => {
    if (c.action === 'clear') {
      setInput('')
      clear()
      return
    }
    if (c.action === 'study') {
      setInput('')
      onStudy?.()
      return
    }
    if (c.action === 'formulas') {
      setInput('')
      onFormulaSheet?.()
      return
    }
    if (c.action === 'highlights') {
      setInput('')
      onHighlightSummary?.()
      return
    }
    if (c.action === 'processes') {
      setInput('')
      onProcesses?.()
      return
    }
    if (c.action === 'summarize' && onSummarize) {
      setInput('')
      onSummarize(rest)
      return
    }
    if (c.arg?.required && !rest && !attachment) return focusInput(`/${c.name} `)
    setSession(c.session ?? null)
    send(c.mode!, rest, attachment)
  }

  // The command menu shows while a command name is being typed.
  const typing = /^\/\w*$/.exec(input)
  const matches = typing && !menuClosed ? commands.filter((c) => c.name.startsWith(input.slice(1).toLowerCase())) : []
  const menuOpen = matches.length > 0
  const active = Math.min(menuIndex, matches.length - 1)

  // Enter runs a command straight away unless it needs something after it (Tab always just fills it in).
  const pick = (c: Command) => {
    if (c.arg?.required) return focusInput(`/${c.name} `)
    setInput('')
    run(c, '')
  }

  const submit = () => {
    if (abort.current) return
    const text = input.trim()
    const parsed = parseCommand(text, commands)
    if (parsed) {
      if (!parsed.command) return toast(`There's no /${parsed.name} command.`, 'error')
      return run(parsed.command, parsed.rest)
    }
    if (!text && !attachment) return
    send(session ?? 'ask', text, attachment)
  }

  const addToNotes = (answer: ChatMessage) => {
    const idx = messages.findIndex((m) => m.id === answer.id)
    const user = [...messages.slice(0, idx)].reverse().find((m) => m.role === 'user')
    const before: string[] = []
    for (const quoted of [user?.quote, user?.selection]) if (quoted) before.push(quote(quoted.length > 700 ? quoted.slice(0, 700) + '…' : quoted))
    if (user?.image) before.push(`![Snip from page ${user.page ?? ''}](/api/images/${user.image})`)
    if (user?.content) before.push(`**Q:** ${user.content}`)
    const sources = parseSources(answer.sources)
    const content = answer.content.replace(/\n\n\*\(stopped\)\*$/, '')
    const mode = user?.mode ?? 'ask'
    const page = answer.page ?? user?.page ?? null
    const from = sources.length
      ? `from ${sources.map((s) => `${s.title} (${pageList(s.pages)})`).join('; ')}`
      : mode === 'book' || mode === 'summarize' || mode === 'quiz' || page === null
        ? book.title
        : `${book.title}, p. ${page ?? ''}`
    const name = mode === 'folder' && folder ? `Folder · ${folder.name}` : MODE_NAMES[mode]
    const heading = /^#{1,6}\s+(.+?)\s*#*\s*$/m.exec(content)?.[1]?.replace(/[*_`]/g, '')
    onAddToNotes({
      before: before.join('\n\n'),
      // In notes, citations become plain "(Title, p. 12)" text so they still make sense outside the chat.
      markdown: sources.length ? citeSources(content, sources) : content,
      after: `*Socrates (${name}), ${from.replace(/\*/g, '')}*`,
      title: heading || `${name}${page ? ` · p. ${page}` : ''}`,
      page: SEARCH_MODES.includes(mode) ? null : page,
      onAdded: () => setAdded((s) => new Set(s).add(answer.id)),
    })
  }

  // Replying: to a whole answer (its Reply button), or to the part selected in it (the button beside the selection).
  const replyTo = (answer: ChatMessage, text?: string) => {
    const quote = (text ?? answer.content.replace(/\n\n\*\(stopped\)\*$/, '')).trim()
    if (!quote) return
    setAttachment({ page: answer.page ?? page, quote })
    setPicked(null)
    window.getSelection()?.removeAllRanges()
    focusInput()
  }

  const pickSelection = () => {
    const sel = window.getSelection()
    const box = scrollBox.current
    if (!sel || sel.isCollapsed || !sel.rangeCount || !box) return setPicked(null)
    const range = sel.getRangeAt(0)
    const answerOf = (n: Node) => (n instanceof Element ? n : n.parentElement)?.closest<HTMLElement>('[data-answer]')
    const el = answerOf(range.startContainer)
    if (!el || el !== answerOf(range.endContainer) || !box.contains(el)) return setPicked(null)
    const answer = messages.find((m) => m.id === Number(el.dataset.answer))
    const text = answer && selectedText(range)
    if (!answer || !text) return setPicked(null)
    const r = range.getBoundingClientRect()
    const b = box.getBoundingClientRect()
    setPicked({
      answer,
      text,
      x: Math.min(Math.max(r.left + r.width / 2 - b.left, 48), box.clientWidth - 48),
      y: (r.top - b.top > 44 ? r.top - b.top - 40 : r.bottom - b.top + 8) + box.scrollTop,
    })
  }

  // The Reply button goes when the selection does.
  useEffect(() => {
    if (!picked) return
    const gone = () => {
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed) setPicked(null)
    }
    document.addEventListener('selectionchange', gone)
    return () => document.removeEventListener('selectionchange', gone)
  }, [picked])

  const openSource = (bookId: number, p: number) => (bookId === book.id ? onJump(p) : openBook(bookId, { page: p }))

  const busy = streamText !== null
  const canSend = !busy && (input.trim().length > 0 || !!attachment)

  return (
    <div className="flex h-full flex-col">
      <div
        ref={scrollBox}
        className="relative min-h-0 flex-1 overflow-y-auto px-4 py-4"
        onMouseUp={() => requestAnimationFrame(pickSelection)}
      >
        {(messages.length > 0 || busy) && (
          <div className="space-y-6">
            {messages.map((m) =>
              m.role === 'user' ? (
                <UserTurn key={m.id} m={m} onJump={onJump} onNote={onNote} />
              ) : (
                <div key={m.id} className="group">
                  <AnswerHead />
                  <div data-answer={m.id}>
                    <Answer text={m.content} sources={parseSources(m.sources)} onJump={onJump} onSource={openSource} />
                  </div>
                  <div className="mt-2 flex items-center gap-1 opacity-70 transition group-hover:opacity-100">
                    <button className="btn py-0.5 text-xs" onClick={() => addToNotes(m)} disabled={added.has(m.id)}>
                      {added.has(m.id) ? <Check size={12} /> : <NotebookPen size={12} />} {added.has(m.id) ? 'Added' : 'Add to notes'}
                    </button>
                    <button className="btn-icon h-6 w-6" onClick={() => replyTo(m)} title="Reply" aria-label="Reply">
                      <Reply size={12} />
                    </button>
                    <CopyButton text={m.content} />
                    <ListenButton id={`msg-${m.id}`} text={() => markdownToSpeech(m.content)} />
                    <a
                      className="btn-icon h-6 w-6"
                      href={reportUrl('Answer', m.content, m.provider)}
                      target="_blank"
                      rel="noreferrer"
                      title="Report this answer"
                      aria-label="Report this answer"
                    >
                      <Flag size={12} />
                    </a>
                    {m.provider && <span className="ml-auto truncate pl-2 text-[0.6875rem] text-muted">{m.provider}</span>}
                  </div>
                </div>
              ),
            )}
            {busy && (
              <div>
                <AnswerHead />
                {streamText ? (
                  <Answer text={streamText} sources={streamSources} onJump={onJump} onSource={openSource} />
                ) : (
                  <div className="flex items-center gap-2 text-sm text-muted">
                    <Loader2 size={14} className="animate-spin" />{' '}
                    {streamSources.length
                      ? `Reading ${streamSources.reduce((n, s) => n + s.pages.length, 0)} pages from ${streamSources.length} book${streamSources.length === 1 ? '' : 's'}…`
                      : streamProvider?.endsWith('(local)')
                        ? `Socrates is thinking with ${streamProvider}…`
                        : 'Socrates is thinking…'}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
        {picked && (
          <button
            className="absolute z-20 flex -translate-x-1/2 items-center gap-1 rounded-lg bg-[#1f1b16] px-2.5 py-1.5 text-xs font-medium text-white shadow-xl ring-1 ring-black/20 hover:bg-[#2c2721]"
            style={{ left: picked.x, top: picked.y }}
            onMouseDown={(e) => e.preventDefault()}
            onMouseUp={(e) => e.stopPropagation()}
            onClick={() => replyTo(picked.answer, picked.text)}
          >
            <Reply size={13} /> Reply
          </button>
        )}
      </div>

      <div className="relative border-t border-line bg-surface px-3 pt-2.5 pb-3">
        {menuOpen && (
          <ul
            role="listbox"
            aria-label="Commands"
            className="absolute inset-x-3 bottom-full z-20 mb-1.5 max-h-80 overflow-y-auto rounded-lg border border-line bg-surface py-1 shadow-xl"
          >
            {matches.map((c, i) => (
              <li key={c.name} role="option" aria-selected={i === active}>
                <button
                  className={`flex w-full items-baseline gap-2 px-3 py-1.5 text-left text-sm ${i === active ? 'bg-accent-soft' : 'hover:bg-sunken'}`}
                  onMouseEnter={() => setMenuIndex(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(c)}
                >
                  <span className="shrink-0 font-mono text-[0.8125rem] font-medium text-accent">/{c.name}</span>
                  {c.arg && <span className="shrink-0 font-mono text-xs text-muted">{c.arg.required ? `<${c.arg.label}>` : `[${c.arg.label}]`}</span>}
                  <span className="ml-auto truncate pl-2 text-xs text-muted">{c.does}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {session && (
          <div className="mb-2 flex items-center gap-2 text-xs">
            <span className="rounded-full bg-accent-soft px-2 py-0.5 font-mono font-medium text-accent">/{session}</span>
            <button className="text-muted hover:text-ink" onClick={() => setSession(null)}>
              End
            </button>
          </div>
        )}
        {attachment && (
          <div className="mb-2 flex items-start gap-2 rounded-md border border-line bg-paper p-2 text-xs">
            {attachment.snip ? (
              <img src={attachment.snip.url} alt="" className="h-12 max-w-24 rounded border border-line object-contain" />
            ) : attachment.quote ? (
              <Reply size={14} className="mt-0.5 shrink-0 text-accent" />
            ) : (
              <Highlighter size={14} className="mt-0.5 shrink-0 text-accent" />
            )}
            <div className="min-w-0 flex-1">
              <div className="font-medium text-muted">
                {attachment.quote
                  ? 'Reply'
                  : attachment.note
                    ? `Selection · ${attachment.note.title}`
                    : `${attachment.snip ? 'Snip' : 'Selection'} · page ${attachment.page}`}
              </div>
              {attachment.quote && <Quoted text={attachment.quote} />}
              {attachment.selection && <div className="line-clamp-2 text-ink">“{attachment.selection}”</div>}
            </div>
            <button className="btn-icon h-6 w-6" onClick={() => setAttachment(null)} aria-label="Remove attachment">
              <X size={13} />
            </button>
          </div>
        )}
        <div className="flex items-end gap-2">
          <textarea
            ref={textarea}
            value={input}
            onChange={(e) => {
              setInput(e.target.value)
              setMenuIndex(0)
              setMenuClosed(false)
              e.target.style.height = 'auto'
              e.target.style.height = Math.min(e.target.scrollHeight, 160) + 'px'
            }}
            onKeyDown={(e) => {
              if (menuOpen) {
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault()
                  setMenuIndex((active + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length)
                  return
                }
                if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
                  e.preventDefault()
                  if (e.key === 'Tab') focusInput(`/${matches[active].name} `)
                  else pick(matches[active])
                  return
                }
                if (e.key === 'Escape') {
                  e.preventDefault()
                  setMenuClosed(true)
                  return
                }
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                if (canSend) submit()
              }
            }}
            rows={1}
            placeholder={
              session ? 'Your answer…' : attachment ? 'Ask about this, or type /' : notes ? 'Ask about this note, or type /' : `Ask about page ${page}, or type /`
            }
            className="input max-h-40 min-h-[2.375rem] resize-none py-2"
            aria-label="Message Socrates"
          />
          {busy ? (
            <button className="btn-primary h-[2.375rem]" onClick={() => abort.current?.abort()} title="Stop">
              <Square size={14} />
            </button>
          ) : (
            <button className="btn-primary h-[2.375rem]" onClick={submit} disabled={!canSend} title="Send (Enter)">
              <SendHorizonal size={15} />
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

/** An answer; with sources (several books), citations open that book at that page and the sources are listed below. */
function Answer({
  text,
  sources,
  onJump,
  onSource,
}: {
  text: string
  sources: Source[]
  onJump: (p: number) => void
  onSource: (bookId: number, page: number) => void
}) {
  if (!sources.length) return <Markdown text={text} onPage={onJump} />
  return (
    <>
      <Markdown text={text} sources={sources} onSource={onSource} />
      <div className="mt-2.5 rounded-lg border border-line bg-paper/60 px-2.5 py-2 text-xs">
        <div className="mb-1 font-semibold text-muted">Sources</div>
        <ul className="space-y-1">
          {sources.map((s) => (
            <li key={s.tag} className="flex items-baseline gap-1.5">
              <BookOpen size={12} className="shrink-0 translate-y-0.5 text-muted" />
              <span className="min-w-0">
                <span className="font-serif text-[0.8125rem] text-ink">{s.title}</span>
                {s.pages.map((p) => (
                  <button key={p} className="ml-1.5 font-medium text-accent tabular-nums hover:underline" onClick={() => onSource(s.book_id, p)}>
                    p. {p}
                  </button>
                ))}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </>
  )
}

function UserTurn({ m, onJump, onNote }: { m: ChatMessage; onJump: (p: number) => void; onNote?: (id: number) => void }) {
  const mode = m.mode ?? 'ask'
  // Replies inside a quiz or a Socratic dialogue read as plain messages.
  const reply = (mode === 'quiz' || mode === 'socratic') && !!m.content && !m.selection && !m.image
  const command = reply ? null : COMMAND_OF[mode]
  const showPage = !!m.page && !SEARCH_MODES.includes(mode) && mode !== 'summarize' && mode !== 'quiz' && !reply
  const note = m.note_id != null && !reply ? m.note_id : null
  return (
    <div className="flex justify-end pl-8">
      <div className="chat-text min-w-0 rounded-2xl rounded-tr-md bg-sunken px-3.5 py-2 dark:bg-ink/8">
        {(command || showPage || note !== null) && (
          <div className="mb-0.5 flex items-center gap-2 text-xs text-muted">
            {command && <span className="font-mono font-medium text-accent">/{command}</span>}
            {showPage && (
              <button className="underline-offset-2 hover:underline" onClick={() => onJump(m.page!)}>
                p. {m.page}
              </button>
            )}
            {note !== null && (
              <button className="flex items-center gap-1 underline-offset-2 enabled:hover:underline" onClick={() => onNote?.(note)} disabled={!onNote}>
                <NotebookPen size={11} /> note
              </button>
            )}
          </div>
        )}
        {m.quote && <Quoted text={m.quote} className="mb-1 border-l-2 border-accent/40 pl-2 text-[0.85em]" />}
        {m.selection && <div className="mb-1 line-clamp-4 font-serif text-ink/80 italic">“{m.selection}”</div>}
        {m.image && <img src={`/api/images/${m.image}`} alt="Snip" className="my-1 max-h-40 rounded border border-line bg-white" />}
        {m.content && <div className="whitespace-pre-wrap">{m.content}</div>}
      </div>
    </div>
  )
}

function AnswerHead() {
  return (
    <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-ink">
      <img src="/favicon.svg" alt="" className="h-4.5 w-4.5" />
      Socrates
    </div>
  )
}

/** The part of an answer a reply quotes, a few lines of it. */
function Quoted({ text, className = '' }: { text: string; className?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  // A longer quote fades out where it's cut off rather than stopping mid-line.
  useLayoutEffect(() => {
    const el = ref.current
    el?.classList.toggle('quoted-more', el.scrollHeight > el.clientHeight + 1)
  }, [text])
  return (
    <div ref={ref} className={`quoted ${className}`}>
      <Markdown text={text} />
    </div>
  )
}

/** The selected part of an answer as text, with formulas as LaTeX (a formula selected in part is taken whole). */
function selectedText(range: Range): string {
  const r = range.cloneRange()
  const formula = (n: Node) => {
    const el = n instanceof Element ? n : n.parentElement
    return el?.closest('.katex-display') ?? el?.closest('.katex')
  }
  const first = formula(r.startContainer)
  if (first) r.setStartBefore(first)
  const last = formula(r.endContainer)
  if (last) r.setEndAfter(last)
  const div = document.createElement('div')
  div.append(r.cloneContents())
  div.querySelectorAll('.katex').forEach((k) => {
    const tex = k.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim()
    const block = k.parentElement?.classList.contains('katex-display')
    k.replaceWith(tex ? (block ? `\n$$${tex}$$\n` : `$${tex}$`) : '')
  })
  // innerText keeps paragraphs and list items on their own lines, but only for an element on the page.
  div.style.cssText = 'position:fixed;left:-10000px;top:0;width:40rem'
  document.body.append(div)
  const text = div.innerText
  div.remove()
  return text.replace(/\n{3,}/g, '\n\n').trim()
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false)
  return (
    <button
      className="btn-icon h-6 w-6"
      title="Copy"
      onClick={() => {
        navigator.clipboard.writeText(text)
        setDone(true)
        setTimeout(() => setDone(false), 1200)
      }}
    >
      {done ? <Check size={12} /> : <Copy size={12} />}
    </button>
  )
}
