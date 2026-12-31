import Placeholder from '@tiptap/extension-placeholder'
import { Markdown } from '@tiptap/markdown'
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react'
import { BubbleMenu } from '@tiptap/react/menus'
import StarterKit from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'
import type { Fragment } from '@tiptap/pm/model'
import type { JSONContent } from '@tiptap/core'
import {
  BookA,
  Bold,
  Check,
  ChevronDown,
  Code2,
  Download,
  Eraser,
  FileText,
  GraduationCap,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  ImagePlus,
  Italic,
  LayoutTemplate,
  Lightbulb,
  List,
  ListOrdered,
  Loader2,
  MessageCircle,
  Minus,
  Redo2,
  Sigma,
  Smile,
  Sparkles,
  Strikethrough,
  TextQuote,
  Underline,
  Undo2,
  WandSparkles,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { api, streamPost, type DraftPart, type Mode, type Note, type NotePlace, type NoteSummary } from '../lib/api'
import { needsKey, openConnect, reasonFor } from '../lib/connect'
import { NOTE_HIGHLIGHTS, NoteHighlight, NoteImage, type ImageAlign } from '../lib/noteExtensions'
import { BlockMath, InlineMath, MATH_EDIT, type MathEditDetail } from '../lib/noteMath'
import {
  AiEditMarks,
  aiEditKey,
  blocksAround,
  fragmentOf,
  headingsOf,
  mark,
  markdownOf,
  maybeUnchanged,
  partsOf,
  withImages,
  type MarkedSpan,
  type Part,
} from '../lib/noteAiEdit'
import { noteLabel } from '../lib/notes'
import { renderTemplate, TEMPLATES } from '../lib/templates'
import MathEditor, { type MathTarget } from './MathEditor'
import Modal from './Modal'
import Preview from './Preview'
import { useToast } from './Toast'

export interface NoteEditorHandle {
  insertHtml: (html: string) => void
  insertImage: (url: string, alt?: string) => void
  /** Save anything not saved yet. Resolves to the note's id (null: a new note nothing was written in). */
  flush: () => Promise<number | null>
  /** What the note is called: its title, its first line, or "New note". */
  label: () => string
  /** True for a new note that hasn't been written in. */
  isBlank: () => boolean
  /** Put the cursor at the end of the note. */
  focus: () => void
}

type SaveState = 'new' | 'saved' | 'saving' | 'dirty' | 'error'

/** Saved notes are Markdown; notebooks from before that are a TipTap JSON document until they're next saved. */
function stored(content: string): { content: string | Record<string, unknown>; contentType: 'markdown' | 'json' } {
  const text = content.trim()
  if (text.startsWith('{')) {
    try {
      const doc = JSON.parse(text)
      if (doc?.type === 'doc') return { content: doc, contentType: 'json' }
    } catch {
      /* Markdown that happens to start with a brace */
    }
  }
  return { content, contentType: 'markdown' }
}

/**
 * Save a file the page made. In the desktop app this asks where to save it (a native Save dialog) and returns
 * the path, or null if cancelled; in a browser it downloads, and returns undefined.
 */
async function saveFile(blob: Blob, name: string): Promise<string | null | undefined> {
  const desktop = window.pywebview?.api?.save_file
  if (desktop) {
    const bytes = new Uint8Array(await blob.arrayBuffer())
    let binary = ''
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return desktop(name, btoa(binary))
  }
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/**
 * One note, saved as you type. With `note` null it is a new note for `place`: nothing is stored until something
 * is written in it, so starting a note and leaving it empty leaves nothing behind. `onSaved` hears about every
 * save (`created` the first time a new note is stored).
 */
export default function NoteEditor({
  ref,
  note,
  place,
  suggestedTitle = '',
  bookTitle,
  onSaved,
  leading,
  trailing,
  compact,
  autoFocus,
  onFormulaSheet,
  onHighlightSummary,
  onProcesses,
  onAsk,
}: {
  ref?: Ref<NoteEditorHandle>
  note: Note | null
  place?: Partial<NotePlace>
  /** A new note's title until one is typed (e.g. the chapter being read). */
  suggestedTitle?: string
  /** What templates fill in as the source. */
  bookTitle: string
  onSaved?: (n: NoteSummary, created: boolean) => void
  leading?: ReactNode
  trailing?: ReactNode
  compact?: boolean
  autoFocus?: boolean
  /** Adds "Formula sheet" to the templates menu (in the reader). */
  onFormulaSheet?: () => void
  /** Adds "Notes from highlights" to the templates menu (in the reader). */
  onHighlightSummary?: () => void
  /** Adds "Processes" to the templates menu (in the reader). */
  onProcesses?: () => void
  /** Adds Socrates' Explain, Simplify, Socratic, Define and Ask to the menu over selected text (the notes page). */
  onAsk?: (mode: Mode, text: string) => void
}) {
  const toast = useToast()
  const [title, setTitle] = useState(note?.title ?? '')
  const [ownTitle, setOwnTitle] = useState(!!note) // false: a new note still showing suggestedTitle
  const shownTitle = ownTitle ? title : suggestedTitle
  const [saveState, setSaveState] = useState<SaveState>(note ? 'saved' : 'new')
  const [exportOpen, setExportOpen] = useState(false)
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  const pending = useRef<{ title?: string; content?: string }>({})
  const scrollBox = useRef<HTMLDivElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const id = useRef<number | null>(note?.id ?? null)
  const saving = useRef<Promise<unknown>>(Promise.resolve()) // saves run one after another, so a new note is made once
  const latest = useRef({ place, shownTitle, onSaved })
  useLayoutEffect(() => {
    latest.current = { place, shownTitle, onSaved }
  })

  const flush = useCallback((): Promise<number | null> => {
    window.clearTimeout(timer.current)
    const run = async () => {
      const body = pending.current
      if (!('title' in body) && !('content' in body)) return id.current
      pending.current = {}
      setSaveState('saving')
      try {
        const created = id.current === null
        const saved: NoteSummary = created
          ? await api.createNote({ ...latest.current.place, title: body.title ?? latest.current.shownTitle, content: body.content ?? '' })
          : await api.saveNote(id.current!, body)
        if (created) {
          id.current = saved.id
          setTitle(saved.title)
          setOwnTitle(true)
        }
        setSaveState((s) => (s === 'saving' ? 'saved' : s))
        latest.current.onSaved?.(saved, created)
      } catch {
        pending.current = { ...body, ...pending.current }
        setSaveState('error')
      }
      return id.current
    }
    const next = saving.current.then(run, run)
    saving.current = next
    return next
  }, [])

  const schedule = useCallback(
    (patch: { title?: string; content?: string }) => {
      pending.current = { ...pending.current, ...patch }
      setSaveState('dirty')
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(flush, 800)
    },
    [flush],
  )

  // Save anything pending when the note closes, or the page does (keepalive lets that request finish).
  useEffect(() => {
    const onUnload = () => {
      const body = pending.current
      if (!('title' in body) && !('content' in body)) return
      pending.current = {}
      const send = (url: string, method: string, data: unknown) =>
        fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), keepalive: true })
      if (id.current !== null) send(`/api/notebooks/${id.current}`, 'PUT', body)
      else send('/api/notebooks', 'POST', { ...latest.current.place, title: body.title ?? latest.current.shownTitle, content: body.content ?? '' })
    }
    window.addEventListener('beforeunload', onUnload)
    return () => {
      window.removeEventListener('beforeunload', onUnload)
      flush()
    }
  }, [flush])

  const uploadAndInsert = useCallback(
    async (editor: Editor, files: File[], pos?: number) => {
      for (const f of files.filter((x) => x.type.startsWith('image/'))) {
        try {
          const img = await api.uploadImage(f)
          const at = pos ?? editor.state.selection.to
          editor.chain().focus().insertContentAt(at, { type: 'image', attrs: { src: img.url, alt: f.name } }).run()
        } catch (e) {
          toast((e as Error).message, 'error')
        }
      }
    },
    [toast],
  )

  const editorRef = useRef<Editor | null>(null)
  const aiBusy = useRef(false)
  const [initial] = useState(() => stored(note?.content ?? ''))
  const editor = useEditor({
    extensions: [
      StarterKit.configure({ link: { openOnClick: false, autolink: true } }),
      NoteImage,
      NoteHighlight,
      InlineMath,
      BlockMath,
      TableKit.configure({ table: { resizable: false } }),
      Markdown,
      AiEditMarks,
      Placeholder.configure({
        placeholder: 'Start writing…',
      }),
    ],
    content: initial.content,
    contentType: initial.contentType,
    autofocus: autoFocus ? 'end' : false,
    // While Socrates rewrites the note, nothing is saved until it's done.
    onUpdate: ({ editor }) => !aiBusy.current && schedule({ content: editor.getMarkdown() }),
    editorProps: {
      handlePaste: (_view, event) => {
        const files = Array.from(event.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'))
        if (!files.length || !editorRef.current) return false
        uploadAndInsert(editorRef.current, files)
        return true
      },
      handleDrop: (view, event) => {
        // Highlights and snips dragged from the book arrive as HTML; the editor places those itself.
        if (event.dataTransfer?.types.includes('text/html')) return false
        const files = Array.from(event.dataTransfer?.files ?? []).filter((f) => f.type.startsWith('image/'))
        if (!files.length || !editorRef.current) return false
        const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos
        uploadAndInsert(editorRef.current, files, pos)
        return true
      },
    },
  })
  editorRef.current = editor

  // Formulas: clicking one (or Enter on it) changes it; Ctrl+Shift+M or the toolbar's Σ writes a new one.
  const [math, setMath] = useState<MathTarget | null>(null)
  const openMath = useCallback((pos: number | null) => {
    const ed = editorRef.current
    if (!ed || !ed.isEditable) return
    if (pos !== null) {
      const node = ed.state.doc.nodeAt(pos)
      const dom = ed.view.nodeDOM(pos) as HTMLElement | null
      if (!node || !dom) return
      const r = dom.getBoundingClientRect()
      setMath({ pos, to: pos, isNew: false, latex: String(node.attrs.latex ?? ''), block: node.type.name === 'blockMath', anchor: r })
      return
    }
    const { from, to, empty } = ed.state.selection
    const c = ed.view.coordsAtPos(from)
    setMath({ pos: from, to, isNew: true, latex: empty ? '' : ed.state.doc.textBetween(from, to, ' '), block: false, anchor: c })
  }, [])
  useEffect(() => {
    const box = scrollBox.current
    if (!box) return
    const onEdit = (e: Event) => openMath((e as CustomEvent<MathEditDetail>).detail.pos)
    box.addEventListener(MATH_EDIT, onEdit)
    return () => box.removeEventListener(MATH_EDIT, onEdit)
  }, [openMath])

  const appendAtEnd = useCallback(
    (content: string | Record<string, unknown>) => {
      if (!editor) return
      if (editor.isEmpty) editor.commands.setContent(content)
      else editor.chain().insertContentAt(editor.state.doc.content.size, content).run()
      schedule({ content: editor.getMarkdown() })
      requestAnimationFrame(() => scrollBox.current?.scrollTo({ top: scrollBox.current.scrollHeight, behavior: 'smooth' }))
    },
    [editor, schedule],
  )

  useImperativeHandle(
    ref,
    () => ({
      insertHtml: (html) => appendAtEnd(html),
      insertImage: (url, alt) => appendAtEnd({ type: 'image', attrs: { src: url, alt: alt ?? '' } }),
      flush,
      label: () => noteLabel({ title: latest.current.shownTitle, text: editor?.getText({ blockSeparator: '\n' }) ?? '' }),
      isBlank: () => id.current === null && !('content' in pending.current) && !!editor?.isEmpty,
      focus: () => editor?.commands.focus('end'),
    }),
    [appendAtEnd, flush, editor],
  )

  // Insert at the cursor if the student has placed one, otherwise at the end.
  const insertTemplate = (id: string) => {
    setTemplatesOpen(false)
    const t = TEMPLATES.find((x) => x.id === id)
    if (!t || !editor) return
    const html = renderTemplate(t, bookTitle)
    if (editor.isEmpty || editor.state.selection.from <= 1) appendAtEnd(html)
    else {
      editor.chain().focus().insertContent(html).run()
      schedule({ content: editor.getMarkdown() })
    }
  }

  /**
   * Format with AI: the selected blocks (or the whole note) go to the AI as Markdown and come back laid out
   * better, with the same words. The swap is one step, so Undo puts the note back as it was.
   */
  const [formatting, setFormatting] = useState(false)
  // The formatted text, shown before it replaces what was formatted: where that was, and what it said.
  const [formatted, setFormatted] = useState<{ parts: DraftPart[]; from: number; to: number; before: Fragment } | null>(null)
  const [formatChanging, setFormatChanging] = useState(false)
  const formatWithAi = async () => {
    if (!editor || formatting) return
    const { doc, selection } = editor.state
    let from = 0
    let to = doc.content.size
    if (!selection.empty) {
      const $from = doc.resolve(selection.from)
      const $to = doc.resolve(selection.to)
      from = $from.depth ? $from.before(1) : selection.from
      to = $to.depth ? $to.after(1) : selection.to
    }
    const before = doc.slice(from, to).content
    const markdown = editor.markdown?.serialize({ type: 'doc', content: before.toJSON() }) ?? ''
    if (!markdown.trim()) return toast('Write something first', 'error')
    setFormatting(true)
    editor.setEditable(false, false)
    try {
      const result = await api.formatNote(markdown, shownTitle)
      if (!result.markdown.trim()) return toast("The AI didn't send anything back. Try again.", 'error')
      if (result.note) toast(result.note)
      setFormatted({ parts: [{ heading: '', markdown: result.markdown, pages: [] }], from, to, before })
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      editor.setEditable(true, false)
      setFormatting(false)
    }
  }

  const replaceFormatted = () => {
    if (!editor || !formatted) return
    const { from, to, before, parts } = formatted
    setFormatted(null)
    // Quotes sent from the book meanwhile land at the end, so the part formatted stays put.
    if (!editor.state.doc.slice(from, to).content.eq(before)) return toast('The note changed meanwhile. Format it again.', 'error')
    const parsed = editor.markdown?.parse(parts.map((p) => p.markdown).join('\n\n'))
    if (!parsed?.content?.length) return toast("The AI didn't send anything back. Try again.", 'error')
    editor.chain().focus().insertContentAt({ from, to }, parsed.content).run()
    toast('Formatted', 'info', { label: 'Undo', run: () => editor.chain().focus().undo().run() })
  }

  /**
   * Edit with AI: the note (or the blocks selected) goes to Socrates a part at a time with what to change, and
   * each part's new text replaces it as it's written, so the note changes in front of you. Parts the request
   * doesn't touch stay as they were. Then Keep, or Undo; Ctrl+Z also takes the whole edit back in one step.
   */
  const [aiEdit, setAiEdit] = useState<AiEditPhase | null>(null)
  const [instruction, setInstruction] = useState('')
  const aiAbort = useRef<AbortController | null>(null)
  const aiBefore = useRef<JSONContent | null>(null) // the note as it was, for Undo
  const aiScope = useRef<{ from: number; to: number; focus: string } | null>(null) // the blocks selected; null: the whole note

  const openAiEdit = () => {
    if (!editor || aiEdit?.kind === 'working') return
    const { doc, selection } = editor.state
    if (selection.empty) aiScope.current = null
    else {
      const span = blocksAround(doc, selection.from, selection.to)
      const whole = span.from === selection.from && span.to === selection.to
      // Less than whole blocks: Socrates is told which words to change, and keeps the rest.
      aiScope.current = { ...span, focus: whole ? '' : doc.textBetween(selection.from, selection.to, '\n') }
    }
    setAiEdit({ kind: 'ask', selection: !selection.empty })
  }

  useEffect(() => () => aiAbort.current?.abort(), [])

  const runAiEdit = async (asked: string) => {
    if (!editor || !asked.trim() || aiBusy.current) return
    const scope = aiScope.current
    const { doc } = editor.state
    let parts: Part[] = scope ? [{ from: scope.from, to: scope.to, heading: '' }] : partsOf(doc)
    if (scope && markdownOf(editor, scope).length > 8000) parts = partsOf(doc, scope)
    parts = parts.filter((p) => markdownOf(editor, p).trim())
    if (!parts.length) return toast('Write something first', 'error')
    const headings = headingsOf(doc)
    aiBefore.current = editor.getJSON()
    aiBusy.current = true
    editor.setEditable(false, false)
    const ctrl = new AbortController()
    aiAbort.current = ctrl
    let spans: MarkedSpan[] = parts.map((p) => ({ from: p.from, to: p.to, kind: 'writing' }))
    let at = 0 // the part being written
    let changed = 0
    const shown = () => spans.filter((s, j) => s.kind === 'changed' || j === at)

    // The part's text becomes `blocks`; the parts after it move along.
    const put = (i: number, blocks: Fragment) => {
      const s = spans[i]
      const tr = editor.state.tr.replaceWith(s.from, s.to, blocks)
      spans = spans.map((x, j) => (j === i ? { ...x, to: tr.mapping.map(s.to, 1) } : j > i ? { ...x, from: tr.mapping.map(x.from), to: tr.mapping.map(x.to) } : x))
      editor.view.dispatch(tr.setMeta('addToHistory', false).setMeta(aiEditKey, shown()))
      follow(spans[i].to)
    }
    const follow = (pos: number) => {
      const box = scrollBox.current
      if (!box) return
      const c = editor.view.coordsAtPos(Math.min(pos, editor.state.doc.content.size))
      const b = box.getBoundingClientRect()
      if (c.bottom > b.bottom - 16) box.scrollTop += c.bottom - b.bottom + 48
    }

    for (at = 0; at < parts.length && !ctrl.signal.aborted; at++) {
      const i = at
      setAiEdit({ kind: 'working', part: i + 1, of: parts.length, heading: parts[i].heading })
      mark(editor, shown())
      const first = editor.view.nodeDOM(spans[i].from)
      if (first instanceof HTMLElement) first.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      const original = editor.state.doc.slice(spans[i].from, spans[i].to).content
      const markdown = markdownOf(editor, spans[i])
      let reply = ''
      let images: string[] = []
      let written = false
      let result: { markdown: string; unchanged: boolean } | null = null
      let failure: { error: string; kind?: string } | null = null
      let timer = 0
      const draw = () => {
        timer = 0
        const text = withImages(reply, images)
        if (!text.trim() || maybeUnchanged(reply)) return
        put(i, fragmentOf(editor, text))
        written = true
      }
      try {
        await streamPost(
          '/api/notebooks/edit',
          { markdown, instruction: asked, title: shownTitle, headings, focus: scope?.focus ?? '' },
          {
            signal: ctrl.signal,
            onEvent: (ev) => {
              if (Array.isArray(ev.images)) images = ev.images as string[]
              if (typeof ev.note === 'string') toast(ev.note)
              if (typeof ev.t === 'string') {
                reply += ev.t
                if (!timer) timer = window.setTimeout(draw, 60)
              }
              if (ev.done) result = { markdown: String(ev.markdown ?? ''), unchanged: Boolean(ev.unchanged) }
              if (ev.error) failure = { error: String(ev.error), kind: typeof ev.kind === 'string' ? ev.kind : undefined }
            },
          },
        )
      } catch (e) {
        if ((e as Error).name !== 'AbortError') failure = { error: (e as Error).message }
      }
      window.clearTimeout(timer)
      const got = result as { markdown: string; unchanged: boolean } | null
      const flat = (s: string) => s.replace(/\s+/g, ' ').trim()
      if (got && !got.unchanged && got.markdown.trim() && flat(got.markdown) !== flat(markdown) && !ctrl.signal.aborted) {
        spans[i] = { ...spans[i], kind: 'changed' }
        put(i, fragmentOf(editor, got.markdown))
        changed++
      } else if (written) put(i, original) // as it was
      const failed = failure as { error: string; kind?: string } | null
      if (failed) {
        if (needsKey(failed.kind)) openConnect({ reason: reasonFor(failed.kind) })
        else toast(failed.error, 'error')
        break
      }
    }

    if (changed) {
      // One step for Ctrl+Z: the note as it was, then as it is now.
      const now = editor.state.doc.content
      const before = editor.schema.nodeFromJSON(aiBefore.current).content
      editor.view.dispatch(editor.state.tr.replaceWith(0, editor.state.doc.content.size, before).setMeta('addToHistory', false))
      const marks = spans.filter((s) => s.kind === 'changed')
      editor.view.dispatch(editor.state.tr.replaceWith(0, editor.state.doc.content.size, now).setMeta(aiEditKey, marks))
    }
    aiBusy.current = false
    aiAbort.current = null
    editor.setEditable(true, false)
    if (!changed) {
      mark(editor, [])
      setAiEdit(null)
      if (!ctrl.signal.aborted) toast('Nothing to change')
      return
    }
    schedule({ content: editor.getMarkdown() })
    setAiEdit({ kind: 'review', changed })
  }

  const keepAiEdit = () => {
    if (editor) mark(editor, [])
    setAiEdit(null)
    setInstruction('')
  }
  const undoAiEdit = () => {
    if (!editor || !aiBefore.current) return
    editor.view.dispatch(editor.state.tr.replaceWith(0, editor.state.doc.content.size, editor.schema.nodeFromJSON(aiBefore.current).content).setMeta(aiEditKey, []))
    setAiEdit(null)
  }

  const download = async (format: 'pdf' | 'docx' | 'md') => {
    setExportOpen(false)
    if (!editor) return
    const noteId = await flush()
    if (noteId === null && format !== 'md') return toast('Write something first', 'error')
    const label = noteLabel({ title: shownTitle, text: editor.getText({ blockSeparator: '\n' }) })
    const name = (label.replace(/[^\w .-]+/g, '').trim().replace(/\s+/g, '_') || 'notes').slice(0, 80)
    try {
      const blob =
        format === 'md'
          ? new Blob([editor.getMarkdown()], { type: 'text/markdown;charset=utf-8' })
          : await api.exportNotebook(noteId!, format, editor.getJSON())
      const saved = await saveFile(blob, `${name}.${format}`)
      if (saved) toast(`Saved to ${saved}`)
    } catch (e) {
      toast((e as Error).message, 'error')
    }
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-1.5 border-b border-line px-3 py-2">
        {leading}
        <input
          value={shownTitle}
          onChange={(e) => {
            setTitle(e.target.value)
            setOwnTitle(true)
            schedule({ title: e.target.value })
          }}
          placeholder="Title"
          className="min-w-0 flex-1 rounded bg-transparent px-1.5 py-1 font-serif text-base outline-none placeholder:text-muted/70 focus:bg-paper"
          aria-label="Note title"
        />
        <SaveBadge state={saveState} onRetry={flush} />
        {compact ? (
          <button className="btn-icon" onClick={openAiEdit} disabled={aiEdit?.kind === 'working'} title="Edit with AI" aria-label="Edit with AI">
            <WandSparkles size={15} />
          </button>
        ) : (
          <button className="btn py-1" onClick={openAiEdit} disabled={aiEdit?.kind === 'working'}>
            <WandSparkles size={14} /> Edit with AI
          </button>
        )}
        {compact ? (
          <button className="btn-icon" onClick={formatWithAi} disabled={formatting} title="Format with AI" aria-label="Format with AI">
            {formatting ? <Loader2 size={15} className="animate-spin" /> : <Sparkles size={15} />}
          </button>
        ) : (
          <button className="btn py-1" onClick={formatWithAi} disabled={formatting} title="Format the selected part, or the whole note, with AI">
            {formatting ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />} {formatting ? 'Formatting…' : 'Format with AI'}
          </button>
        )}
        <div className="relative">
          <button className="btn-icon" onClick={() => setTemplatesOpen((o) => !o)} title="Insert a note template">
            <LayoutTemplate size={15} />
          </button>
          {templatesOpen && (
            <>
              <div className="fixed inset-0 z-20" onClick={() => setTemplatesOpen(false)} />
              <div className="absolute right-0 z-30 mt-1 w-72 overflow-hidden rounded-lg border border-line bg-surface py-1 shadow-xl">
                <div className="px-3 pt-1.5 pb-1 text-xs font-semibold text-muted">Insert a template</div>
                {TEMPLATES.map((t) => (
                  <button key={t.id} className="block w-full px-3 py-1.5 text-left hover:bg-sunken" onClick={() => insertTemplate(t.id)}>
                    <span className="block text-sm">{t.label}</span>
                    <span className="block text-xs text-muted">{t.hint}</span>
                  </button>
                ))}
                {onFormulaSheet && (
                  <button
                    className="block w-full border-t border-line px-3 py-1.5 text-left hover:bg-sunken"
                    onClick={() => {
                      setTemplatesOpen(false)
                      onFormulaSheet()
                    }}
                  >
                    <span className="block text-sm">Formula sheet</span>
                    <span className="block text-xs text-muted">Every formula in this book, by chapter</span>
                  </button>
                )}
                {onHighlightSummary && (
                  <button
                    className={`block w-full px-3 py-1.5 text-left hover:bg-sunken ${onFormulaSheet ? '' : 'border-t border-line'}`}
                    onClick={() => {
                      setTemplatesOpen(false)
                      onHighlightSummary()
                    }}
                  >
                    <span className="block text-sm">Notes from highlights</span>
                    <span className="block text-xs text-muted">Your highlights in this book, written into this note</span>
                  </button>
                )}
                {onProcesses && (
                  <button
                    className={`block w-full px-3 py-1.5 text-left hover:bg-sunken ${onFormulaSheet || onHighlightSummary ? '' : 'border-t border-line'}`}
                    onClick={() => {
                      setTemplatesOpen(false)
                      onProcesses()
                    }}
                  >
                    <span className="block text-sm">Processes</span>
                    <span className="block text-xs text-muted">Steps and a worked example for each process, written into this note</span>
                  </button>
                )}
              </div>
            </>
          )}
        </div>
        <div className="relative">
          {compact ? (
            <button className="btn-icon" onClick={() => setExportOpen((o) => !o)} title="Export">
              <Download size={15} />
            </button>
          ) : (
            <button className="btn py-1" onClick={() => setExportOpen((o) => !o)}>
              <Download size={14} /> Export
            </button>
          )}
          {exportOpen && (
            <>
              <div className="fixed inset-0 z-20" onClick={() => setExportOpen(false)} />
              <div className="absolute right-0 z-30 mt-1 w-44 overflow-hidden rounded-lg border border-line bg-surface py-1 shadow-xl">
                <button className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-sunken" onClick={() => download('pdf')}>
                  <FileText size={14} /> PDF document
                </button>
                <button className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-sunken" onClick={() => download('docx')}>
                  <FileText size={14} /> Word (.docx)
                </button>
                <button className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-sunken" onClick={() => download('md')}>
                  <FileText size={14} /> Markdown (.md)
                </button>
              </div>
            </>
          )}
        </div>
        {trailing}
      </div>
      {editor && <Toolbar editor={editor} onImage={() => fileInput.current?.click()} onFormula={() => openMath(null)} />}
      {editor && math && <MathEditor editor={editor} target={math} onClose={() => setMath(null)} />}
      {formatted && (
        <Modal
          wide
          title="Format with AI"
          onClose={() => setFormatted(null)}
          footer={
            <>
              <button className="btn" onClick={() => setFormatted(null)}>
                Cancel
              </button>
              <button className="btn-primary" onClick={replaceFormatted} disabled={formatChanging}>
                <Sparkles size={14} /> Replace
              </button>
            </>
          }
        >
          <Preview parts={formatted.parts} onParts={(parts) => setFormatted((f) => f && { ...f, parts })} bookId={null} headings={false} onBusy={setFormatChanging} />
        </Modal>
      )}
      {aiEdit && (
        <AiEditBar
          phase={aiEdit}
          instruction={instruction}
          onInstruction={setInstruction}
          onRun={runAiEdit}
          onStop={() => aiAbort.current?.abort()}
          onKeep={keepAiEdit}
          onUndo={undoAiEdit}
          onClose={() => setAiEdit(null)}
        />
      )}
      {editor && <SelectionMenu editor={editor} onFormat={formatWithAi} onEdit={openAiEdit} onAsk={onAsk} />}
      {editor && <ImageMenu editor={editor} />}
      <input
        ref={fileInput}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          if (editor && e.target.files) uploadAndInsert(editor, Array.from(e.target.files))
          e.target.value = ''
        }}
      />
      <div
        ref={scrollBox}
        className={`notebook-editor min-h-0 flex-1 overflow-y-auto bg-surface transition-opacity ${formatting ? 'opacity-50' : ''}`}
        aria-busy={formatting}
      >
        <EditorContent editor={editor} className="h-full" />
      </div>
    </div>
  )
}

type AiEditPhase =
  | { kind: 'ask'; selection: boolean }
  | { kind: 'working'; part: number; of: number; heading: string }
  | { kind: 'review'; changed: number }

const AI_EDITS: { label: string; ask: string }[] = [
  { label: 'Shorter', ask: 'Make it shorter, keeping every key point.' },
  { label: 'Simpler', ask: 'Explain it in simpler words.' },
  { label: 'More detail', ask: 'Explain it in more detail.' },
  { label: 'Bullet points', ask: 'Turn it into bullet points.' },
  { label: 'Add examples', ask: 'Add a short example where it helps.' },
  { label: 'Fix spelling', ask: 'Fix the spelling and grammar, and nothing else.' },
]

/** Edit with AI: what to change, how it's going, then Keep or Undo. */
function AiEditBar({
  phase,
  instruction,
  onInstruction,
  onRun,
  onStop,
  onKeep,
  onUndo,
  onClose,
}: {
  phase: AiEditPhase
  instruction: string
  onInstruction: (s: string) => void
  onRun: (asked: string) => void
  onStop: () => void
  onKeep: () => void
  onUndo: () => void
  onClose: () => void
}) {
  return (
    <div className="border-b border-line bg-paper/70 px-3 py-2">
      {phase.kind === 'ask' ? (
        <>
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              onRun(instruction)
            }}
          >
            <WandSparkles size={15} className="shrink-0 text-accent" />
            <span className="shrink-0 rounded-full bg-sunken px-2 py-0.5 text-[0.6875rem] text-muted">{phase.selection ? 'Selection' : 'Whole note'}</span>
            <input
              autoFocus
              value={instruction}
              onChange={(e) => onInstruction(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && onClose()}
              placeholder="Change…"
              aria-label="What to change"
              className="input h-8 min-w-0 flex-1 py-1 text-sm"
            />
            <button className="btn-primary h-8 shrink-0 py-1" disabled={!instruction.trim()}>
              Edit
            </button>
            <button type="button" className="btn-icon h-7 w-7 shrink-0" onClick={onClose} aria-label="Close">
              <X size={14} />
            </button>
          </form>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {AI_EDITS.map((a) => (
              <button key={a.label} type="button" className="chip" onClick={() => onRun(a.ask)}>
                {a.label}
              </button>
            ))}
          </div>
        </>
      ) : phase.kind === 'working' ? (
        <div className="flex items-center gap-2 text-sm" role="status">
          <Loader2 size={14} className="shrink-0 animate-spin text-accent" />
          <span className="min-w-0 truncate">{phase.heading || 'Editing'}</span>
          <span className="shrink-0 text-xs text-muted tabular-nums">
            {phase.part} of {phase.of}
          </span>
          <button className="btn ml-auto h-7 shrink-0 py-0.5" onClick={onStop}>
            Stop
          </button>
        </div>
      ) : (
        <div className="flex items-center gap-2 text-sm" role="status">
          <Check size={15} className="shrink-0 text-accent" />
          <span className="min-w-0 truncate">
            {phase.changed} part{phase.changed === 1 ? '' : 's'} changed
          </span>
          <button className="btn ml-auto h-7 shrink-0 py-0.5" onClick={onUndo}>
            <Undo2 size={13} /> Undo
          </button>
          <button className="btn-primary h-7 shrink-0 py-0.5" onClick={onKeep}>
            <Check size={13} /> Keep
          </button>
        </div>
      )}
    </div>
  )
}

function SaveBadge({ state, onRetry }: { state: SaveState; onRetry: () => void }) {
  if (state === 'new') return null
  if (state === 'error')
    return (
      <button onClick={onRetry} className="text-xs text-danger underline">
        Not saved. Retry
      </button>
    )
  return (
    <span className="flex items-center gap-1 text-xs whitespace-nowrap text-muted" role="status">
      {state === 'saved' ? <Check size={12} /> : <Loader2 size={12} className="animate-spin" />}
      {state === 'saved' ? 'Saved' : 'Saving'}
    </span>
  )
}

const HIGHLIGHT_KEY = 'socrates-note-highlight'

/** The colour the highlighter puts on: the one used last. */
function useHighlightColor(): [string, (c: string) => void] {
  const [color, setColor] = useState(() => {
    const saved = localStorage.getItem(HIGHLIGHT_KEY)
    return NOTE_HIGHLIGHTS.some((c) => c.css === saved) ? saved! : NOTE_HIGHLIGHTS[0].css
  })
  const choose = useCallback((c: string) => {
    localStorage.setItem(HIGHLIGHT_KEY, c)
    setColor(c)
  }, [])
  return [color, choose]
}

function Toolbar({ editor, onImage, onFormula }: { editor: Editor; onImage: () => void; onFormula: () => void }) {
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      h1: e.isActive('heading', { level: 1 }),
      h2: e.isActive('heading', { level: 2 }),
      h3: e.isActive('heading', { level: 3 }),
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      underline: e.isActive('underline'),
      strike: e.isActive('strike'),
      bullet: e.isActive('bulletList'),
      ordered: e.isActive('orderedList'),
      quote: e.isActive('blockquote'),
      code: e.isActive('codeBlock'),
      canUndo: e.can().undo(),
      canRedo: e.can().redo(),
    }),
  })
  const c = () => editor.chain().focus()
  return (
    <div className="flex flex-wrap items-center gap-0.5 border-b border-line px-2 py-1">
      <B label="Heading 1" active={s.h1} on={() => c().toggleHeading({ level: 1 }).run()}>
        <Heading1 size={15} />
      </B>
      <B label="Heading 2" active={s.h2} on={() => c().toggleHeading({ level: 2 }).run()}>
        <Heading2 size={15} />
      </B>
      <B label="Heading 3" active={s.h3} on={() => c().toggleHeading({ level: 3 }).run()}>
        <Heading3 size={15} />
      </B>
      <Sep />
      <B label="Bold (Ctrl+B)" active={s.bold} on={() => c().toggleBold().run()}>
        <Bold size={15} />
      </B>
      <B label="Italic (Ctrl+I)" active={s.italic} on={() => c().toggleItalic().run()}>
        <Italic size={15} />
      </B>
      <B label="Underline (Ctrl+U)" active={s.underline} on={() => c().toggleUnderline().run()}>
        <Underline size={15} />
      </B>
      <B label="Strikethrough" active={s.strike} on={() => c().toggleStrike().run()}>
        <Strikethrough size={15} />
      </B>
      <HighlightButton editor={editor} />
      <Sep />
      <B label="Bullet list" active={s.bullet} on={() => c().toggleBulletList().run()}>
        <List size={15} />
      </B>
      <B label="Numbered list" active={s.ordered} on={() => c().toggleOrderedList().run()}>
        <ListOrdered size={15} />
      </B>
      <B label="Quote" active={s.quote} on={() => c().toggleBlockquote().run()}>
        <TextQuote size={15} />
      </B>
      <B label="Code block" active={s.code} on={() => c().toggleCodeBlock().run()}>
        <Code2 size={15} />
      </B>
      <B label="Formula (Ctrl+Shift+M)" on={onFormula}>
        <Sigma size={15} />
      </B>
      <B label="Divider" on={() => c().setHorizontalRule().run()}>
        <Minus size={15} />
      </B>
      <B label="Insert image" on={onImage}>
        <ImagePlus size={15} />
      </B>
      <Sep />
      <B label="Undo (Ctrl+Z)" on={() => c().undo().run()} disabled={!s.canUndo}>
        <Undo2 size={15} />
      </B>
      <B label="Redo (Ctrl+Shift+Z)" on={() => c().redo().run()} disabled={!s.canRedo}>
        <Redo2 size={15} />
      </B>
    </div>
  )
}

/** Highlight in the last colour used; the arrow picks another colour or takes the highlight off. */
function HighlightButton({ editor }: { editor: Editor }) {
  const [color, setColor] = useHighlightColor()
  const [open, setOpen] = useState(false)
  const active = useEditorState({ editor, selector: ({ editor: e }) => e.isActive('highlight') })
  const apply = (c: string) => {
    setColor(c)
    setOpen(false)
    editor.chain().focus().setHighlight({ color: c }).run()
  }
  return (
    <div className="relative flex items-center">
      <button
        type="button"
        className={`btn-icon h-7 w-7 ${active ? 'active' : ''}`}
        onClick={() => (active ? editor.chain().focus().unsetHighlight().run() : apply(color))}
        title="Highlight (Ctrl+Shift+H)"
        aria-label="Highlight"
      >
        <span className="relative">
          <Highlighter size={15} />
          <span className="absolute -bottom-1 left-0 h-1 w-full rounded-sm" style={{ background: color }} />
        </span>
      </button>
      <button type="button" className="btn-icon h-7 w-4" onClick={() => setOpen((o) => !o)} title="Highlight colour" aria-label="Highlight colour">
        <ChevronDown size={12} />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-20" onClick={() => setOpen(false)} />
          <div className="absolute top-full left-0 z-30 mt-1 flex items-center gap-1 rounded-lg border border-line bg-surface p-1.5 shadow-xl">
            <Swatches current={color} onPick={apply} />
            <button type="button" className="btn-icon h-7 w-7" onClick={() => (setOpen(false), editor.chain().focus().unsetHighlight().run())} title="Remove highlight" aria-label="Remove highlight">
              <Eraser size={14} />
            </button>
          </div>
        </>
      )}
    </div>
  )
}

function Swatches({ current, onPick }: { current?: string; onPick: (css: string) => void }) {
  return (
    <>
      {NOTE_HIGHLIGHTS.map((h) => (
        <button
          key={h.id}
          type="button"
          onClick={() => onPick(h.css)}
          title={h.label}
          aria-label={`Highlight ${h.label.toLowerCase()}`}
          className={`h-5 w-5 rounded-full border border-black/10 ${current === h.css ? 'ring-2 ring-accent ring-offset-1 ring-offset-surface' : ''}`}
          style={{ background: h.css }}
        />
      ))}
    </>
  )
}

const ASKS: { mode: Mode; label: string; icon: ReactNode }[] = [
  { mode: 'explain', label: 'Explain', icon: <Lightbulb size={14} /> },
  { mode: 'simplify', label: 'Simplify', icon: <Smile size={14} /> },
  { mode: 'socratic', label: 'Socratic', icon: <GraduationCap size={14} /> },
  { mode: 'define', label: 'Define', icon: <BookA size={14} /> },
  { mode: 'ask', label: 'Ask…', icon: <MessageCircle size={14} /> },
]

/** Over selected text: the formatting used most, so it's next to what is being formatted (and on the notes page, Socrates). */
function SelectionMenu({
  editor,
  onFormat,
  onEdit,
  onAsk,
}: {
  editor: Editor
  onFormat: () => void
  onEdit: () => void
  onAsk?: (mode: Mode, text: string) => void
}) {
  const [color, setColor] = useHighlightColor()
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      underline: e.isActive('underline'),
      h2: e.isActive('heading', { level: 2 }),
      h3: e.isActive('heading', { level: 3 }),
      highlight: e.isActive('highlight'),
    }),
  })
  const c = () => editor.chain().focus()
  const ask = (mode: Mode) => {
    const { from, to } = editor.state.selection
    // Formulas go as LaTeX, so Socrates can read them.
    const text = editor.state.doc.textBetween(from, to, '\n', (n) => (n.attrs.latex ? `$${n.attrs.latex}$` : '')).trim()
    editor.commands.setTextSelection(to)
    if (text) onAsk?.(mode, text)
  }
  return (
    <BubbleMenu
      editor={editor}
      pluginKey="noteSelectionMenu"
      shouldShow={({ editor: e, state }) =>
        e.isEditable && !state.selection.empty && !e.isActive('image') && !e.isActive('codeBlock') && !e.isActive('inlineMath') && !e.isActive('blockMath')
      }
      options={{ placement: 'top', offset: 8 }}
      className="z-30 rounded-lg border border-line bg-surface p-1 shadow-xl"
    >
      <div className="flex items-center gap-0.5">
        <B label="Bold" active={s.bold} on={() => c().toggleBold().run()}>
          <Bold size={14} />
        </B>
        <B label="Italic" active={s.italic} on={() => c().toggleItalic().run()}>
          <Italic size={14} />
        </B>
        <B label="Underline" active={s.underline} on={() => c().toggleUnderline().run()}>
          <Underline size={14} />
        </B>
        <B label="Heading 2" active={s.h2} on={() => c().toggleHeading({ level: 2 }).run()}>
          <Heading2 size={14} />
        </B>
        <B label="Heading 3" active={s.h3} on={() => c().toggleHeading({ level: 3 }).run()}>
          <Heading3 size={14} />
        </B>
        <Sep />
        <div className="flex items-center gap-1 px-1">
          <Swatches
            current={s.highlight ? undefined : color}
            onPick={(css) => {
              setColor(css)
              c().setHighlight({ color: css }).run()
            }}
          />
        </div>
        {s.highlight && (
          <B label="Remove highlight" on={() => c().unsetHighlight().run()}>
            <Eraser size={14} />
          </B>
        )}
        <Sep />
        <button
          type="button"
          className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-muted transition hover:bg-sunken hover:text-ink"
          onClick={onFormat}
          title="Format the selected part with AI"
        >
          <Sparkles size={14} /> Format
        </button>
        <button
          type="button"
          className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-muted transition hover:bg-sunken hover:text-ink"
          onClick={onEdit}
          title="Edit the selected part with AI"
        >
          <WandSparkles size={14} /> Edit
        </button>
      </div>
      {onAsk && (
        <div className="mt-1 flex items-center gap-0.5 border-t border-line pt-1">
          <img src="/favicon.svg" alt="" className="mx-1 h-4 w-4" />
          {ASKS.map((a) => (
            <button
              key={a.mode}
              type="button"
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-muted transition hover:bg-sunken hover:text-ink"
              onClick={() => ask(a.mode)}
            >
              {a.icon} {a.label}
            </button>
          ))}
        </div>
      )}
    </BubbleMenu>
  )
}

/** Over a selected picture: on its own line, or at the left or right with the text beside it. */
function ImageMenu({ editor }: { editor: Editor }) {
  const align = useEditorState({
    editor,
    selector: ({ editor: e }) => (e.isActive('image') ? ((e.getAttributes('image').align as ImageAlign) ?? null) : undefined),
  })
  const set = (a: ImageAlign) => editor.chain().focus().updateAttributes('image', { align: a }).run()
  return (
    <BubbleMenu
      editor={editor}
      pluginKey="noteImageMenu"
      shouldShow={({ editor: e }) => e.isEditable && e.isActive('image')}
      options={{ placement: 'top', offset: 8 }}
      className="z-30 flex items-center gap-0.5 rounded-lg border border-line bg-surface p-1 shadow-xl"
    >
      <B label="Left, with text beside it" active={align === 'left'} on={() => set('left')}>
        <Placement side="left" />
      </B>
      <B label="On its own line" active={align === null} on={() => set(null)}>
        <Placement side="center" />
      </B>
      <B label="Right, with text beside it" active={align === 'right'} on={() => set('right')}>
        <Placement side="right" />
      </B>
    </BubbleMenu>
  )
}

/** A picture (the box) and lines of text, showing where the picture sits. */
function Placement({ side }: { side: 'left' | 'center' | 'right' }) {
  const box = side === 'left' ? 2 : side === 'right' ? 9 : 4.5
  const lines =
    side === 'center'
      ? [
          [2, 2.5, 14],
          [2, 13.5, 14],
        ]
      : [3.5, 6.5, 9.5].map((y) => (side === 'left' ? [9, y, 14] : [2, y, 7]))
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <rect x={box} y={side === 'center' ? 5 : 2.5} width={side === 'center' ? 7 : 5} height={side === 'center' ? 6 : 7} rx="1" fill="currentColor" opacity="0.85" />
      {lines.map(([x1, y, x2], i) => (
        <line key={i} x1={x1} y1={y} x2={x2} y2={y} stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      ))}
      {side !== 'center' && <line x1="2" y1="13" x2="14" y2="13" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />}
    </svg>
  )
}

function B({ on, active, label, children, disabled }: { on: () => void; active?: boolean; label: string; children: ReactNode; disabled?: boolean }) {
  return (
    <button type="button" className={`btn-icon h-7 w-7 ${active ? 'active' : ''}`} onClick={on} title={label} aria-label={label} disabled={disabled}>
      {children}
    </button>
  )
}

function Sep() {
  return <span className="mx-1 h-4 w-px bg-line" />
}
