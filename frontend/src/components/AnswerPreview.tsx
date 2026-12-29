import { Loader2, NotebookPen } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, type Book, type Draft, type DraftPart } from '../lib/api'
import Modal from './Modal'
import Preview, { TargetSelect } from './Preview'
import { useToast } from './Toast'

/** A chat answer on its way into notes: what it was about, the answer itself, and who said it. */
export interface AnswerForNotes {
  before: string // Markdown: the passage, snip or question it answers
  markdown: string
  after: string // Markdown: the credit
  title: string // a new note's title
  page: number | null
  /** It went in. */
  onAdded?: () => void
}

/**
 * A chat answer shown as it will go into notes, before it does: Socrates can change it first. It goes at the
 * end of the note picked (the open one, to begin with) or into a new note.
 */
export default function AnswerPreview({
  book,
  answer,
  defaultNoteId,
  beforeWrite,
  onClose,
  onAdded,
}: {
  book: Book
  answer: AnswerForNotes
  /** The note the student has open, offered first. */
  defaultNoteId: number | null
  /** Save the open note's unsaved typing before anything is added to it. */
  beforeWrite: () => Promise<void>
  onClose: () => void
  onAdded: (noteId: number, title: string) => void
}) {
  const toast = useToast()
  const [draft, setDraft] = useState<Draft | null>(null)
  const [error, setError] = useState('')
  const [changing, setChanging] = useState(false)
  const [adding, setAdding] = useState(false)

  useEffect(() => {
    let live = true
    const pages = answer.page ? [Math.max(1, answer.page - 1), Math.min(book.page_count, answer.page + 1)] : []
    const make = (noteId: number | null) =>
      api.createDraft(book.id, {
        kind: 'answer',
        note_id: noteId,
        title: answer.title,
        parts: [{ heading: '', markdown: answer.markdown, pages }],
        before: answer.before,
        after: answer.after,
      })
    // The open note may be one it can't go into (another book's): a new note, then.
    make(defaultNoteId)
      .catch(() => make(null))
      .then((d) => live && setDraft(d))
      .catch((e: Error) => live && setError(e.message))
    return () => {
      live = false
    }
  }, [answer, book.id, book.page_count, defaultNoteId])

  const changeParts = (parts: DraftPart[]) => {
    if (!draft) return
    setDraft({ ...draft, parts })
    api.editDraft(draft.id, { parts }).then(setDraft, (e: Error) => toast(e.message, 'error'))
  }

  const pickNote = (noteId: number | null) => {
    if (!draft) return
    setDraft({ ...draft, note_id: noteId })
    api.editDraft(draft.id, noteId === null ? { new_note: true } : { note_id: noteId }).then(setDraft, (e: Error) => toast(e.message, 'error'))
  }

  const add = async () => {
    if (!draft) return
    setAdding(true)
    try {
      await beforeWrite()
      const r = await api.applyDraft(draft.id)
      answer.onAdded?.()
      onAdded(r.note_id, r.title)
      onClose()
    } catch (e) {
      toast((e as Error).message, 'error')
      setAdding(false)
    }
  }

  const busy = changing || adding

  return (
    <Modal
      wide
      title={answer.title}
      subtitle={book.title}
      onClose={onClose}
      footer={
        <>
          {draft && <TargetSelect targets={draft.targets} value={draft.note_id} onChange={pickNote} disabled={busy} />}
          <button className="btn-primary" onClick={add} disabled={!draft || busy} autoFocus>
            {adding ? <Loader2 size={14} className="animate-spin" /> : <NotebookPen size={14} />}{' '}
            {draft && draft.note_id === null ? 'Write a new note' : 'Add to note'}
          </button>
        </>
      }
    >
      {error && <div className="rounded-md border border-danger/40 px-3 py-2 text-sm text-danger">{error}</div>}
      {!draft && !error && (
        <div className="flex items-center gap-2 py-6 text-sm text-muted">
          <Loader2 size={16} className="animate-spin" />
        </div>
      )}
      {draft && (
        <Preview parts={draft.parts} onParts={changeParts} bookId={book.id} before={draft.before} after={draft.after} headings={false} onBusy={setChanging} />
      )}
    </Modal>
  )
}
