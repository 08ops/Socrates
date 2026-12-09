import Image from '@tiptap/extension-image'
import Placeholder from '@tiptap/extension-placeholder'
import { Markdown } from '@tiptap/markdown'
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import {
  Bold,
  Check,
  Code2,
  Download,
  FileText,
  Heading1,
  Heading2,
  Heading3,
  ImagePlus,
  Italic,
  LayoutTemplate,
  List,
  ListOrdered,
  Loader2,
  Minus,
  Redo2,
  Strikethrough,
  TextQuote,
  Undo2,
} from 'lucide-react'
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { api, type Note, type NotePlace, type NoteSummary } from '../lib/api'
import { noteLabel } from '../lib/notes'
import { renderTemplate, TEMPLATES } from '../lib/templates'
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
}

type SaveState = 'new' | 'saved' | 'saving' | 'dirty' | 'error'

/**
 * Images in notes can be resized by their corners. Markdown has no image size, so the width rides along
 * in the alt text the way Obsidian writes it: ![Biology, p. 12|320](/api/images/snip.png)
 */
const NoteImage = Image.extend({
  parseMarkdown: (token, helpers) => {
    const m = /^(.*?)\|(\d{1,4})$/.exec(token.text ?? '')
    return helpers.createNode('image', {
      src: token.href,
      title: token.title || null,
      alt: m ? m[1] : (token.text ?? ''),
      width: m ? Number(m[2]) : null,
    })
  },
  renderMarkdown: (node) => {
    const { src = '', alt = '', title = '', width } = node.attrs ?? {}
    const label = `${alt ?? ''}${width ? `|${Math.round(Number(width))}` : ''}`.replace(/[[\]]/g, '')
    return title ? `![${label}](${src} "${title}")` : `![${label}](${src})`
  },
}).configure({
  allowBase64: false,
  resize: { enabled: true, directions: ['top-left', 'top-right', 'bottom-left', 'bottom-right'], minWidth: 60, minHeight: 40, alwaysPreserveAspectRatio: true },
})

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
  const [initial] = useState(() => stored(note?.content ?? ''))
  const editor = useEditor({
    extensions: [
      // Markdown has no underline, so there is none here either.
      StarterKit.configure({ link: { openOnClick: false, autolink: true }, underline: false }),
      NoteImage,
      Markdown,
      Placeholder.configure({
        placeholder: 'Start writing…',
      }),
    ],
    content: initial.content,
    contentType: initial.contentType,
    autofocus: autoFocus ? 'end' : false,
    onUpdate: ({ editor }) => schedule({ content: editor.getMarkdown() }),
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
      {editor && <Toolbar editor={editor} onImage={() => fileInput.current?.click()} />}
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
      <div ref={scrollBox} className="notebook-editor min-h-0 flex-1 overflow-y-auto bg-surface">
        <EditorContent editor={editor} className="h-full" />
      </div>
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

function Toolbar({ editor, onImage }: { editor: Editor; onImage: () => void }) {
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      h1: e.isActive('heading', { level: 1 }),
      h2: e.isActive('heading', { level: 2 }),
      h3: e.isActive('heading', { level: 3 }),
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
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
      <B label="Strikethrough" active={s.strike} on={() => c().toggleStrike().run()}>
        <Strikethrough size={15} />
      </B>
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
