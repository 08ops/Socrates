import { Loader2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, type NoteRender } from '../lib/api'
import { noteJson } from '../lib/noteDoc'
import { openBook } from '../lib/route'
import Reader from './Reader'

/** One of a book's notes, laid out as pages (as its PDF is) and read like the book. */
export default function NoteReader({
  bookId,
  noteId,
  page,
  dark,
  onToggleTheme,
  onOpenSettings,
}: {
  bookId: number
  noteId: number
  page?: number
  dark: boolean
  onToggleTheme: () => void
  onOpenSettings: () => void
}) {
  const [note, setNote] = useState<NoteRender | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    api
      .note(noteId)
      .then((n) => api.renderNote(noteId, noteJson(n.content)))
      .then((r) => live && setNote(r))
      .catch((e: Error) => live && setError(e.message))
    return () => {
      live = false
    }
  }, [noteId])

  if (error)
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 text-muted">
        <p>{error}</p>
        <button className="btn" onClick={() => openBook(bookId)}>
          Open the book
        </button>
      </div>
    )
  if (!note)
    return (
      <div className="flex h-full items-center justify-center text-muted">
        <Loader2 className="animate-spin" />
      </div>
    )
  return <Reader bookId={bookId} note={note} options={{ page }} dark={dark} onToggleTheme={onToggleTheme} onOpenSettings={onOpenSettings} />
}
