import { BookOpen, FileUp, KeyRound, Layers, Loader2, ScanLine, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import ProgressDashboard from '../components/ProgressDashboard'
import { useToast } from '../components/Toast'
import { api, type Book, type Progress, type Settings } from '../lib/api'

const COVER_COLORS = ['#2f4b7c', '#6b3f5c', '#3f6b4f', '#7c4f2f', '#3f5f6b', '#5c4f7c', '#6b5a2f', '#2f6b6b']

function coverColor(title: string) {
  let h = 0
  for (const ch of title) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return COVER_COLORS[h % COVER_COLORS.length]
}

export default function Library({
  settings,
  onOpen,
  onOpenSettings,
}: {
  settings: Settings | null
  onOpen: (id: number) => void
  onOpenSettings: () => void
}) {
  const toast = useToast()
  const [books, setBooks] = useState<Book[] | null>(null)
  const [progress, setProgress] = useState<Progress | null>(null)
  const [uploading, setUploading] = useState(false)
  const [dragging, setDragging] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    api.books().then(setBooks).catch((e: Error) => toast(e.message, 'error'))
    api.progress().then(setProgress).catch(() => setProgress(null))
  }, [toast])

  const bookProgress = useMemo(() => new Map((progress?.books ?? []).map((b) => [b.id, b])), [progress])

  const upload = async (files: FileList | null) => {
    const file = files?.[0]
    if (!file) return
    setUploading(true)
    try {
      const book = await api.upload(file)
      onOpen(book.id)
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      setUploading(false)
      if (input.current) input.current.value = ''
    }
  }

  const remove = async (book: Book) => {
    if (!confirm(`Remove "${book.title}" from your library? Its notes, chat and summaries will be deleted too.`)) return
    await api.deleteBook(book.id)
    setBooks((bs) => bs?.filter((b) => b.id !== book.id) ?? null)
  }

  return (
    <div className="mx-auto max-w-6xl px-6 pt-10 pb-20">
      {settings && !settings.has_key && (
        <button
          onClick={onOpenSettings}
          className="mb-8 flex w-full items-center gap-3 rounded-lg border border-accent/40 bg-accent-soft px-4 py-3 text-left text-sm"
        >
          <KeyRound size={18} className="shrink-0 text-accent" />
          <span>
            <strong>Add your Gemini API key</strong> so Socrates can answer questions and write summaries. You can read and take notes
            without one.
          </span>
        </button>
      )}

      {progress && books && books.length > 0 && <ProgressDashboard progress={progress} />}

      <section className="mb-10">
        <h1 className="font-serif text-4xl tracking-tight">Your library</h1>
        <p className="mt-2 max-w-xl text-muted">
          Open a book, highlight what puzzles you, and ask Socrates. Snip figures into your notebook and export it as a PDF or Word file.
        </p>
      </section>

      <div
        onDragOver={(e) => {
          e.preventDefault()
          setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault()
          setDragging(false)
          upload(e.dataTransfer.files)
        }}
        onClick={() => input.current?.click()}
        className={`mb-10 flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-6 py-10 text-center transition ${
          dragging ? 'border-accent bg-accent-soft' : 'border-line hover:border-accent/60 hover:bg-surface'
        }`}
      >
        {uploading ? <Loader2 className="animate-spin text-accent" size={28} /> : <FileUp className="text-accent" size={28} />}
        <div className="font-medium">{uploading ? 'Reading your book…' : 'Drop a PDF here, or click to choose one'}</div>
        <div className="text-sm text-muted">Textbooks, papers, novels. Scanned books work too.</div>
        <input ref={input} type="file" accept="application/pdf,.pdf" className="hidden" onChange={(e) => upload(e.target.files)} />
      </div>

      {books === null ? (
        <div className="flex justify-center py-10 text-muted">
          <Loader2 className="animate-spin" />
        </div>
      ) : books.length === 0 ? (
        <p className="text-center text-muted">No books yet. Your first one is a drop away.</p>
      ) : (
        <div className="grid grid-cols-2 gap-6 sm:grid-cols-3 lg:grid-cols-5">
          {books.map((b) => {
            const progress = b.page_count > 1 ? Math.round(((b.last_page - 1) / (b.page_count - 1)) * 100) : 0
            const p = bookProgress.get(b.id)
            return (
              <div key={b.id} className="group relative">
                <button onClick={() => onOpen(b.id)} className="block w-full text-left">
                  <div
                    className="relative flex aspect-[3/4] flex-col justify-between overflow-hidden rounded-md p-4 text-white shadow-md ring-1 ring-black/10 transition group-hover:-translate-y-1 group-hover:shadow-xl"
                    style={{ background: coverColor(b.title) }}
                  >
                    <div className="absolute inset-y-0 left-0 w-2 bg-black/20" />
                    <div className="line-clamp-5 pl-1 font-serif text-lg leading-snug">{b.title}</div>
                    <div className="flex items-center justify-between gap-1 pl-1 text-xs text-white/75">
                      <span>{b.page_count} pages</span>
                      {p && p.due > 0 && (
                        <span className="inline-flex items-center gap-1 rounded bg-black/25 px-1.5 py-0.5" title="Flashcards due">
                          <Layers size={11} /> {p.due} due
                        </span>
                      )}
                      {!b.has_text && (
                        <span className="inline-flex items-center gap-1 rounded bg-black/25 px-1.5 py-0.5">
                          <ScanLine size={11} /> scanned
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="mt-2.5 h-1 overflow-hidden rounded-full bg-sunken">
                    <div className="h-full rounded-full bg-accent" style={{ width: `${progress}%` }} />
                  </div>
                  <div className="mt-1.5 flex items-center gap-1 text-xs text-muted">
                    <BookOpen size={12} /> {b.last_page > 1 ? `Page ${b.last_page} · ${progress}%` : 'Not started'}
                    {p && p.pages_read > 0 && <span className="ml-auto" title="Pages you've spent time on">{p.percent}% read</span>}
                  </div>
                </button>
                <button
                  onClick={() => remove(b)}
                  className="absolute top-2 right-2 rounded-md bg-black/30 p-1.5 text-white opacity-0 transition group-hover:opacity-100 hover:bg-black/50"
                  aria-label={`Remove ${b.title}`}
                  title="Remove from library"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
