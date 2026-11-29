import {
  BookA,
  Check,
  Copy,
  GraduationCap,
  Highlighter,
  Library,
  Lightbulb,
  Loader2,
  MessageCircle,
  NotebookPen,
  Scissors,
  SendHorizonal,
  Smile,
  Square,
  Trash2,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { api, streamPost, type Book, type ChatMessage, type Mode, type Snip } from '../lib/api'
import { escapeHtml, markdownToHtml } from '../lib/markdown'
import { markdownToSpeech } from '../lib/speech'
import ListenButton from './ListenButton'
import Markdown from './Markdown'
import { useToast } from './Toast'

export interface AskRequest {
  key: number
  mode: Mode
  page: number
  selection?: string
  snip?: Snip
  question?: string
  autoSend: boolean
}

interface Attachment {
  page: number
  selection?: string
  snip?: Snip
}

export const MODES: { id: Mode; label: string; short?: string; icon: ReactNode; hint: string }[] = [
  { id: 'ask', label: 'Ask', icon: <MessageCircle size={13} />, hint: 'Ask anything about the book' },
  { id: 'explain', label: 'Explain', icon: <Lightbulb size={13} />, hint: 'Clear explanation with an example' },
  { id: 'simplify', label: 'Simplify', icon: <Smile size={13} />, hint: "Explain like I'm 12" },
  { id: 'socratic', label: 'Socratic', icon: <GraduationCap size={13} />, hint: 'Guides you with questions instead of answers' },
  { id: 'define', label: 'Define', icon: <BookA size={13} />, hint: 'Define a term in this book’s context' },
  { id: 'book', label: 'Whole book', short: 'Book', icon: <Library size={13} />, hint: 'Searches the whole book and answers with page references' },
]
const modeLabel = (m: Mode | null) => MODES.find((x) => x.id === m)?.label ?? 'Ask'

export default function SocratesPanel({
  book,
  page,
  request,
  onJump,
  onAddToNotes,
  onNeedKey,
}: {
  book: Book
  page: number
  request: AskRequest | null
  onJump: (page: number) => void
  onAddToNotes: (html: string) => void
  onNeedKey: () => void
}) {
  const toast = useToast()
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [streamText, setStreamText] = useState<string | null>(null)
  const [streamProvider, setStreamProvider] = useState<string | null>(null)
  const [mode, setMode] = useState<Mode>('ask')
  const [input, setInput] = useState('')
  const [attachment, setAttachment] = useState<Attachment | null>(null)
  const [added, setAdded] = useState<Set<number>>(new Set())
  const abort = useRef<AbortController | null>(null)
  const scrollBox = useRef<HTMLDivElement>(null)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const lastRequest = useRef<number>(-1)

  useEffect(() => {
    api.chat(book.id).then(setMessages)
  }, [book.id])

  const scrollDown = () => requestAnimationFrame(() => scrollBox.current?.scrollTo({ top: scrollBox.current.scrollHeight }))

  const send = useCallback(
    async (sendMode: Mode, question: string, att: Attachment | null) => {
      if (abort.current) return
      const q = question.trim()
      if (!q && !att) return
      const effectiveMode: Mode = sendMode === 'ask' && !q ? 'explain' : sendMode
      const tempId = -Date.now()
      const temp: ChatMessage = {
        id: tempId,
        book_id: book.id,
        role: 'user',
        content: q,
        mode: effectiveMode,
        selection: att?.selection ?? null,
        image: att?.snip?.name ?? null,
        page: att?.page ?? page,
        created_at: new Date().toISOString(),
      }
      setMessages((ms) => [...ms, temp])
      setInput('')
      setAttachment(null)
      setStreamText('')
      scrollDown()

      const ctrl = new AbortController()
      abort.current = ctrl
      let text = ''
      let provider: string | null = null
      let failed = false
      let realId: number | null = null
      setStreamProvider(null)
      try {
        await streamPost(
          `/api/books/${book.id}/ask`,
          { mode: effectiveMode, question: q, selection: att?.selection ?? '', page: att?.page ?? page, image: att?.snip?.name ?? null },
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
              if (typeof ev.note === 'string') toast(ev.note)
              if (typeof ev.t === 'string') {
                text += ev.t
                setStreamText(text)
                const box = scrollBox.current
                if (box && box.scrollHeight - box.scrollTop - box.clientHeight < 160) scrollDown()
              }
              if (ev.done) setMessages((ms) => [...ms, ev.message as ChatMessage])
              if (ev.error) {
                failed = true
                const msg = String(ev.error)
                toast(msg, 'error')
                if (msg.includes('API key')) onNeedKey()
              }
            },
          },
        )
      } catch (e) {
        if ((e as Error).name === 'AbortError') {
          if (text)
            setMessages((ms) => [
              ...ms,
              { ...temp, id: tempId - 1, role: 'model', content: text + '\n\n*(stopped)*', selection: null, image: null, provider },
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
          setInput(q)
          setAttachment(att)
        }
      }
    },
    [book.id, page, toast, onNeedKey],
  )

  // Requests coming from the reader (selection toolbar / snip popover).
  useEffect(() => {
    if (!request || request.key === lastRequest.current) return
    lastRequest.current = request.key
    const att: Attachment | null =
      request.selection || request.snip ? { page: request.page, selection: request.selection, snip: request.snip } : null
    setMode(request.mode)
    if (request.autoSend) send(request.mode, request.question ?? '', att)
    else {
      setAttachment(att)
      if (request.question) setInput(request.question)
      requestAnimationFrame(() => textarea.current?.focus())
    }
  }, [request, send])

  const addToNotes = (answer: ChatMessage) => {
    const idx = messages.findIndex((m) => m.id === answer.id)
    const user = [...messages.slice(0, idx)].reverse().find((m) => m.role === 'user')
    let html = ''
    if (user?.selection) html += `<blockquote><p>${escapeHtml(user.selection.length > 700 ? user.selection.slice(0, 700) + '…' : user.selection)}</p></blockquote>`
    if (user?.image) html += `<img src="/api/images/${user.image}" alt="Snip from page ${user.page ?? ''}">`
    if (user?.content) html += `<p><strong>Q:</strong> ${escapeHtml(user.content)}</p>`
    html += markdownToHtml(answer.content.replace(/\n\n\*\(stopped\)\*$/, ''))
    html += `<p><em>Socrates (${modeLabel(user?.mode ?? null)}), ${escapeHtml(book.title)}, p. ${answer.page ?? user?.page ?? ''}</em></p>`
    onAddToNotes(html)
    setAdded((s) => new Set(s).add(answer.id))
  }

  const clear = async () => {
    if (!messages.length || !confirm('Clear this conversation?')) return
    await api.clearChat(book.id)
    setMessages([])
  }

  const busy = streamText !== null
  const canSend = !busy && (input.trim().length > 0 || !!attachment)

  return (
    <div className="flex h-full flex-col">
      <div ref={scrollBox} className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {messages.length === 0 && !busy ? (
          <EmptyState />
        ) : (
          <div className="space-y-5">
            {messages.map((m) =>
              m.role === 'user' ? (
                <UserTurn key={m.id} m={m} onJump={onJump} />
              ) : (
                <div key={m.id} className="group">
                  <Markdown text={m.content} onPage={onJump} />
                  <div className="mt-2 flex items-center gap-1 opacity-70 transition group-hover:opacity-100">
                    <button className="btn py-0.5 text-xs" onClick={() => addToNotes(m)} disabled={added.has(m.id)}>
                      {added.has(m.id) ? <Check size={12} /> : <NotebookPen size={12} />} {added.has(m.id) ? 'Added' : 'Add to notes'}
                    </button>
                    <CopyButton text={m.content} />
                    <ListenButton id={`msg-${m.id}`} text={() => markdownToSpeech(m.content)} />
                    {m.provider && (
                      <span className="ml-auto truncate pl-2 text-[11px] text-muted" title="The model that wrote this answer">
                        {m.provider}
                      </span>
                    )}
                  </div>
                </div>
              ),
            )}
            {busy && (
              <div>
                {streamText ? (
                  <Markdown text={streamText} onPage={onJump} />
                ) : (
                  <div className="flex items-center gap-2 text-sm text-muted">
                    <Loader2 size={14} className="animate-spin" />{' '}
                    {streamProvider?.endsWith('(local)') ? `Socrates is thinking with ${streamProvider}…` : 'Socrates is thinking…'}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="border-t border-line bg-surface px-3 pt-2.5 pb-3">
        <div className="mb-2 flex items-center gap-1.5">
          <div className="flex min-w-0 flex-1 rounded-lg bg-sunken p-0.5" role="radiogroup" aria-label="What Socrates should do">
            {MODES.map((m) => (
              <button
                key={m.id}
                role="radio"
                aria-checked={mode === m.id}
                className={`min-w-0 flex-1 truncate rounded-md px-1 py-1 text-xs font-medium whitespace-nowrap transition ${
                  mode === m.id ? 'bg-surface text-accent shadow-sm ring-1 ring-line' : 'text-muted hover:text-ink'
                }`}
                onClick={() => setMode(m.id)}
                title={m.hint}
              >
                {m.short ?? m.label}
              </button>
            ))}
          </div>
          <button className="btn-icon h-7 w-7" onClick={clear} title="Clear conversation" disabled={!messages.length || busy}>
            <Trash2 size={14} />
          </button>
        </div>
        {mode === 'socratic' && (
          <p className="mb-2 text-xs text-muted">Socratic mode: Socrates guides you with questions. Answer in your own words; it’s fine to be unsure.</p>
        )}
        {mode === 'book' && (
          <p className="mb-2 text-xs text-muted">Whole book: Socrates searches every page for your question and answers from the best matches, with page references you can click.</p>
        )}
        {attachment && (
          <div className="mb-2 flex items-start gap-2 rounded-md border border-line bg-paper p-2 text-xs">
            {attachment.snip ? (
              <img src={attachment.snip.url} alt="" className="h-12 max-w-24 rounded border border-line object-contain" />
            ) : (
              <Highlighter size={14} className="mt-0.5 shrink-0 text-accent" />
            )}
            <div className="min-w-0 flex-1">
              <div className="font-medium text-muted">{attachment.snip ? 'Snip' : 'Selection'} · page {attachment.page}</div>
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
              e.target.style.height = 'auto'
              e.target.style.height = Math.min(e.target.scrollHeight, 160) + 'px'
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                if (canSend) send(mode, input, attachment)
              }
            }}
            rows={1}
            placeholder={
              mode === 'socratic' && messages.length
                ? 'Your answer…'
                : mode === 'book'
                  ? 'Ask anything about the whole book…'
                  : attachment
                    ? 'Add a question (optional)…'
                    : `Ask about page ${page}…`
            }
            className="input max-h-40 min-h-[38px] resize-none py-2"
          />
          {busy ? (
            <button className="btn-primary h-[38px]" onClick={() => abort.current?.abort()} title="Stop">
              <Square size={14} />
            </button>
          ) : (
            <button className="btn-primary h-[38px]" onClick={() => send(mode, input, attachment)} disabled={!canSend} title="Send (Enter)">
              <SendHorizonal size={15} />
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function UserTurn({ m, onJump }: { m: ChatMessage; onJump: (p: number) => void }) {
  return (
    <div className="rounded-lg border-l-[3px] border-accent bg-accent-soft/60 px-3 py-2 text-sm">
      <div className="mb-1 flex items-center gap-2 text-xs text-muted">
        <span className="font-semibold text-accent">{modeLabel(m.mode)}</span>
        {m.page && m.mode !== 'book' && (
          <button className="underline-offset-2 hover:underline" onClick={() => onJump(m.page!)}>
            p. {m.page}
          </button>
        )}
      </div>
      {m.selection && <div className="mb-1 line-clamp-4 font-serif text-ink/80 italic">“{m.selection}”</div>}
      {m.image && <img src={`/api/images/${m.image}`} alt="Snip" className="my-1 max-h-40 rounded border border-line bg-white" />}
      {m.content && <div className="whitespace-pre-wrap">{m.content}</div>}
    </div>
  )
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

function EmptyState() {
  const tips: [ReactNode, string, string][] = [
    [<Highlighter size={16} />, 'Highlight text', 'Select any passage in the book and choose Explain, Simplify, Socratic or Define.'],
    [<Scissors size={16} />, 'Snip a figure', 'Press S or use the scissors, drag over a diagram or equation, and ask about it.'],
    [<NotebookPen size={16} />, 'Keep what helps', 'Add any answer to your notebook, then export it as a PDF or Word file.'],
  ]
  return (
    <div className="px-2 pt-6">
      <h3 className="font-serif text-xl">What would you like to understand?</h3>
      <p className="mt-1 text-sm text-muted">Socrates knows which page you’re on and reads the surrounding text, so you don’t have to copy anything.</p>
      <ul className="mt-5 space-y-3.5">
        {tips.map(([icon, title, body]) => (
          <li key={title} className="flex gap-3 text-sm">
            <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent">{icon}</span>
            <span>
              <strong className="block font-medium">{title}</strong>
              <span className="text-muted">{body}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}
