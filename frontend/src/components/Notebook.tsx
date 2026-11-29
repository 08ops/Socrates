import Image from '@tiptap/extension-image'
import Placeholder from '@tiptap/extension-placeholder'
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
  Underline,
  Undo2,
} from 'lucide-react'
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react'
import { api, type Notebook as NotebookT } from '../lib/api'
import { renderTemplate, TEMPLATES } from '../lib/templates'
import { useToast } from './Toast'

export interface NotebookHandle {
  insertHtml: (html: string) => void
  insertImage: (url: string, alt?: string) => void
}

type SaveState = 'saved' | 'saving' | 'dirty' | 'error'

/**
 * A notebook: one book's notes (`bookId`), or the notes shared by every book in a folder (`folderId`).
 * `bookTitle` is what templates fill in as the source.
 */
export default function Notebook({
  ref,
  bookId,
  folderId,
  bookTitle,
}: {
  ref?: Ref<NotebookHandle>
  bookId?: number
  folderId?: number
  bookTitle: string
}) {
  const [nb, setNb] = useState<NotebookT | null>(null)
  const toast = useToast()
  useEffect(() => {
    const load = folderId ? api.folderNotebook(folderId) : bookId ? api.notebook(bookId) : null
    load?.then(setNb).catch((e: Error) => toast(e.message, 'error'))
  }, [bookId, folderId, toast])

  if (!nb)
    return (
      <div className="flex h-full items-center justify-center text-muted">
        <Loader2 className="animate-spin" size={18} />
      </div>
    )
  return <NotebookEditor ref={ref} nb={nb} bookTitle={bookTitle} shared={!!folderId} />
}

function NotebookEditor({ ref, nb, bookTitle, shared }: { ref?: Ref<NotebookHandle>; nb: NotebookT; bookTitle: string; shared: boolean }) {
  const toast = useToast()
  const [title, setTitle] = useState(nb.title)
  const [saveState, setSaveState] = useState<SaveState>('saved')
  const [exportOpen, setExportOpen] = useState(false)
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  const pending = useRef<{ title?: string; content?: unknown }>({})
  const scrollBox = useRef<HTMLDivElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const flush = useCallback(async () => {
    window.clearTimeout(timer.current)
    const body = pending.current
    if (!('title' in body) && !('content' in body)) return
    pending.current = {}
    setSaveState('saving')
    try {
      await api.saveNotebook(nb.id, body)
      setSaveState((s) => (s === 'saving' ? 'saved' : s))
    } catch {
      pending.current = { ...body, ...pending.current }
      setSaveState('error')
    }
  }, [nb.id])

  const schedule = useCallback(
    (patch: { title?: string; content?: unknown }) => {
      pending.current = { ...pending.current, ...patch }
      setSaveState('dirty')
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(flush, 800)
    },
    [flush],
  )

  // Save anything pending when leaving the page.
  useEffect(() => {
    const onLeave = () => {
      const body = pending.current
      if ('title' in body || 'content' in body) {
        pending.current = {}
        fetch(`/api/notebooks/${nb.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive: true })
      }
    }
    window.addEventListener('beforeunload', onLeave)
    return () => {
      window.removeEventListener('beforeunload', onLeave)
      onLeave()
    }
  }, [nb.id])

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
  const editor = useEditor({
    extensions: [
      StarterKit.configure({ link: { openOnClick: false, autolink: true } }),
      Image.configure({ allowBase64: false }),
      Placeholder.configure({
        placeholder: shared
          ? 'Notes shared by every book in this folder. Type here, or add answers, quotes and snips while reading any of them.'
          : 'Your notes. Type here, or add answers, summaries and snips from the book.',
      }),
    ],
    content: safeParse(nb.content),
    onUpdate: ({ editor }) => schedule({ content: editor.getJSON() }),
    editorProps: {
      handlePaste: (_view, event) => {
        const files = Array.from(event.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'))
        if (!files.length || !editorRef.current) return false
        uploadAndInsert(editorRef.current, files)
        return true
      },
      handleDrop: (view, event) => {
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
      schedule({ content: editor.getJSON() })
      requestAnimationFrame(() => scrollBox.current?.scrollTo({ top: scrollBox.current.scrollHeight, behavior: 'smooth' }))
    },
    [editor, schedule],
  )

  useImperativeHandle(
    ref,
    () => ({
      insertHtml: (html) => appendAtEnd(html),
      insertImage: (url, alt) => appendAtEnd({ type: 'image', attrs: { src: url, alt: alt ?? '' } }),
    }),
    [appendAtEnd],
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
      schedule({ content: editor.getJSON() })
    }
  }

  const download = async (format: 'pdf' | 'docx') => {
    setExportOpen(false)
    await flush()
    const a = document.createElement('a')
    a.href = api.exportUrl(nb.id, format)
    a.download = ''
    document.body.appendChild(a)
    a.click()
    a.remove()
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <input
          value={title}
          onChange={(e) => {
            setTitle(e.target.value)
            schedule({ title: e.target.value })
          }}
          className="min-w-0 flex-1 rounded bg-transparent px-1.5 py-1 font-serif text-base outline-none focus:bg-paper"
          aria-label="Notebook title"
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
          <button className="btn py-1" onClick={() => setExportOpen((o) => !o)}>
            <Download size={14} /> Export
          </button>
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
              </div>
            </>
          )}
        </div>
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

function safeParse(content: string) {
  try {
    return content ? JSON.parse(content) : ''
  } catch {
    return ''
  }
}

function SaveBadge({ state, onRetry }: { state: SaveState; onRetry: () => void }) {
  if (state === 'error')
    return (
      <button onClick={onRetry} className="text-xs text-danger underline">
        Not saved. Retry
      </button>
    )
  return (
    <span className="flex items-center gap-1 text-xs whitespace-nowrap text-muted">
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
