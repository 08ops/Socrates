import { NotebookPen } from 'lucide-react'
import { useState, type MouseEvent, type ReactNode } from 'react'
import { api, type NoteSummary } from '../lib/api'
import { noteLabel } from '../lib/notes'
import { openBookNote } from '../lib/route'
import Menu, { MenuItem, MenuLabel } from './Menu'
import { useToast } from './Toast'

/**
 * A book's notes: its own, and its folder's notes that quote it. Opens the note, read like the book; when there
 * are more than one, a menu lists them to choose from. `current` marks the note being read.
 */
export default function NotesButton({
  bookId,
  count,
  current,
  className = '',
  title,
  guide,
  children,
}: {
  bookId: number
  count: number
  current?: number
  className?: string
  title?: string
  /** Its name for the page guide (lib/guide.ts). */
  guide?: string
  children?: ReactNode
}) {
  const toast = useToast()
  const [menu, setMenu] = useState<{ anchor: HTMLElement; notes: NoteSummary[] } | null>(null)

  const open = async (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation()
    const anchor = e.currentTarget
    try {
      const notes = await api.notes({ book_id: bookId, quoting: true })
      if (notes.length === 1 && notes[0].id !== current) openBookNote(bookId, notes[0].id)
      else if (notes.length) setMenu({ anchor, notes })
    } catch (err) {
      toast((err as Error).message, 'error')
    }
  }
  const choose = (id: number) => {
    setMenu(null)
    if (id !== current) openBookNote(bookId, id)
  }
  const own = menu?.notes.filter((n) => n.book_id === bookId) ?? []
  const shared = menu?.notes.filter((n) => n.book_id !== bookId) ?? []
  const item = (n: NoteSummary) => (
    <MenuItem key={n.id} icon={<NotebookPen size={14} />} checked={n.id === current} onClick={() => choose(n.id)}>
      {noteLabel(n)}
    </MenuItem>
  )

  return (
    <>
      <button
        type="button"
        onClick={open}
        onMouseDown={(e) => e.stopPropagation()}
        className={className}
        title={title ?? 'Notes'}
        data-guide={guide}
        aria-haspopup="menu"
        aria-expanded={!!menu}
      >
        {children ?? (
          <>
            <NotebookPen size={11} className="shrink-0" /> {count} note{count === 1 ? '' : 's'}
          </>
        )}
      </button>
      {menu && (
        // Clicks in the menu stay in it: what's around the button (a book's line of details) opens the book.
        <span onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}>
          <Menu anchor={menu.anchor} onClose={() => setMenu(null)} width={260}>
            {own.length > 0 && shared.length > 0 && <MenuLabel>This book</MenuLabel>}
            {own.map(item)}
            {shared.length > 0 && <MenuLabel>{shared[0].folder_name ?? 'Folder'}</MenuLabel>}
            {shared.map(item)}
          </Menu>
        </span>
      )}
    </>
  )
}
