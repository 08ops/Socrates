import { Folder as FolderIcon, FolderMinus, FolderPlus, Loader2, MoreHorizontal, NotebookPen, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import type { Book, BookProgress, Folder } from '../lib/api'
import { BOOK_DRAG, position, type MoveTarget } from '../lib/library'
import { openBook, openBookNotes } from '../lib/route'
import { lengthLabel } from '../lib/slides'
import Menu, { MenuItem, MenuLabel, MenuSep } from './Menu'

const COVER_COLORS = ['#2f4b7c', '#6b3f5c', '#3f6b4f', '#7c4f2f', '#3f5f6b', '#5c4f7c', '#6b5a2f', '#2f6b6b']

function coverColor(title: string) {
  let h = 0
  for (const ch of title) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return COVER_COLORS[h % COVER_COLORS.length]
}

/** A thumbnail of the first page, or a coloured cover with the title if there isn't one. A wide page (slides) is fitted, not cropped. */
export function Cover({ book, className = '' }: { book: Pick<Book, 'id' | 'title'>; className?: string }) {
  const [failed, setFailed] = useState(false)
  const [wide, setWide] = useState(false)
  if (failed)
    return (
      <div className={`flex flex-col justify-between p-4 text-white ${className}`} style={{ background: coverColor(book.title) }}>
        <div className="line-clamp-5 pl-1 font-serif text-lg leading-snug">{book.title}</div>
      </div>
    )
  return (
    <img
      src={`/api/books/${book.id}/cover`}
      alt=""
      loading="lazy"
      draggable={false}
      onError={() => setFailed(true)}
      onLoad={(e) => setWide(e.currentTarget.naturalWidth > e.currentTarget.naturalHeight)}
      className={`bg-white ${wide ? 'object-contain' : 'object-cover object-top'} ${className}`}
    />
  )
}

/** The edges of a few pages tucked in behind a cover: the book has notes. Goes just before the cover, in a box around it. */
export function NoteSheets() {
  return (
    <>
      <span className="absolute top-3 bottom-4 -right-2 w-4 rounded-r-sm bg-[#efe8d8] ring-1 ring-black/10" aria-hidden />
      <span className="absolute top-1.5 bottom-2 -right-1 w-4 rounded-r-sm bg-[#f8f4ea] ring-1 ring-black/10" aria-hidden />
    </>
  )
}

/** A tab sticking out of the side of a cover, with how many notes the book has: opens them. */
export function NotesTab({ book, count, className = '' }: { book: Pick<Book, 'id' | 'title'>; count: number; className?: string }) {
  return (
    <button
      onClick={() => openBookNotes(book.id)}
      className={`absolute z-10 flex flex-col items-center gap-1 rounded-r-md bg-[#fbf8f0] py-1.5 pr-1 pl-1.5 text-[#6b5531] shadow-[0_1px_2px_rgb(0_0_0/0.2),0_3px_8px_-2px_rgb(0_0_0/0.25)] ring-1 ring-black/10 transition hover:translate-x-0.5 hover:bg-white focus-visible:outline-2 focus-visible:outline-accent ${className}`}
      aria-label={`${count} note${count === 1 ? '' : 's'} on ${book.title}`}
      title="Notes"
    >
      <NotebookPen size={13} />
      <span className="text-[0.6875rem] leading-none font-semibold tabular-nums">{count}</span>
    </button>
  )
}

export function BookCard({
  book: b,
  p,
  folders,
  onMove,
  onRemove,
}: {
  book: Book
  p?: BookProgress
  folders: Folder[]
  onMove: (b: Book, to: MoveTarget) => void
  onRemove: (b: Book) => void
}) {
  const pct = position(b)
  const notes = p?.notes ?? 0
  const [menu, setMenu] = useState<HTMLElement | null>(null)
  const [dragged, setDragged] = useState(false)
  const current = folders.find((f) => f.id === b.folder_id)
  const close = () => setMenu(null)

  return (
    <div
      className={`group relative transition-opacity ${dragged ? 'opacity-40' : ''}`}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(BOOK_DRAG, String(b.id))
        e.dataTransfer.effectAllowed = 'move'
        setDragged(true)
      }}
      onDragEnd={() => setDragged(false)}
    >
      <button onClick={() => openBook(b.id)} className="block w-full text-left">
        <div className="relative transition duration-200 group-hover:-translate-y-1">
          {notes > 0 && <NoteSheets />}
          <div className="relative overflow-hidden rounded-[3px] shadow-[0_1px_2px_rgb(0_0_0/0.18),0_6px_16px_-6px_rgb(0_0_0/0.3)] ring-1 ring-black/10 transition-shadow duration-200 group-hover:shadow-[0_1px_2px_rgb(0_0_0/0.18),0_14px_28px_-8px_rgb(0_0_0/0.35)]">
            <Cover book={b} className="aspect-[3/4] w-full" />
            <span className="absolute inset-y-0 left-0 w-1.5 bg-gradient-to-r from-black/25 to-transparent" />
            {pct > 0 && (
              <div className="absolute inset-x-0 bottom-0 h-1 bg-black/10">
                <div className="h-full bg-accent" style={{ width: `${pct}%` }} />
              </div>
            )}
          </div>
        </div>
        <div className="mt-4 line-clamp-2 font-serif text-[1.05rem] leading-snug" title={b.title}>
          {b.title}
        </div>
        <div className="mt-0.5 text-xs text-muted">
          {lengthLabel(b)}
          {pct > 0 && ` · ${pct}%`}
          {!b.has_text && ' · scanned'}
          {p && p.due > 0 && <span className="font-semibold text-ribbon"> · {p.due} due</span>}
        </div>
      </button>
      {notes > 0 && <NotesTab book={b} count={notes} className="top-6 -right-3.5 duration-200 group-hover:-translate-y-1" />}
      <button
        onClick={(e) => setMenu(e.currentTarget)}
        className={`absolute top-2 right-2 rounded-md bg-black/45 p-1.5 text-white transition group-hover:opacity-100 hover:bg-black/65 focus:opacity-100 ${menu ? 'opacity-100' : 'opacity-0'}`}
        aria-label={`Options for ${b.title}`}
        aria-haspopup="menu"
        title="Move or remove"
      >
        <MoreHorizontal size={15} />
      </button>
      {menu && (
        <Menu anchor={menu} onClose={close}>
          <MenuLabel>Move to folder</MenuLabel>
          {folders.map((f) => (
            <MenuItem
              key={f.id}
              icon={<FolderIcon size={14} />}
              checked={f.id === b.folder_id}
              disabled={f.id === b.folder_id}
              onClick={() => {
                close()
                onMove(b, f.id)
              }}
            >
              {f.name}
            </MenuItem>
          ))}
          <MenuItem
            icon={<FolderPlus size={14} />}
            onClick={() => {
              close()
              onMove(b, 'new')
            }}
          >
            New folder…
          </MenuItem>
          {current && (
            <MenuItem
              icon={<FolderMinus size={14} />}
              onClick={() => {
                close()
                onMove(b, null)
              }}
            >
              Take out of “{current.name}”
            </MenuItem>
          )}
          <MenuSep />
          <MenuItem
            icon={<Trash2 size={14} />}
            danger
            onClick={() => {
              close()
              onRemove(b)
            }}
          >
            Remove from library
          </MenuItem>
        </Menu>
      )}
    </div>
  )
}

export function AddTile({ uploading, onPick }: { uploading: boolean; onPick: () => void }) {
  return (
    <button
      onClick={onPick}
      disabled={uploading}
      className="flex aspect-[3/4] flex-col items-center justify-center gap-2 rounded-[3px] border border-dashed border-ink/20 text-muted transition hover:border-accent hover:bg-surface hover:text-accent"
    >
      {uploading ? <Loader2 size={24} className="animate-spin" /> : <Plus size={24} />}
      <span className="text-sm font-medium">{uploading ? 'Reading…' : 'Add a book'}</span>
    </button>
  )
}

/** Up to three covers fanned out, for a folder. */
export function CoverFan({ ids, titles }: { ids: number[]; titles: Map<number, string> }) {
  const shown = ids.slice(0, 3)
  if (!shown.length)
    return (
      <div className="flex h-full items-center justify-center text-muted">
        <FolderIcon size={34} strokeWidth={1.5} />
      </div>
    )
  const spots = shown.length === 1 ? [0] : shown.length === 2 ? [-1, 1] : [-1, 0, 1]
  return (
    <div className="relative h-full">
      {shown.map((id, i) => {
        const at = spots[i]
        return (
          <div
            key={id}
            className="absolute bottom-0 left-1/2 w-[30%] overflow-hidden rounded-[3px] shadow-md ring-1 ring-black/10 transition-transform duration-200"
            style={{ transform: `translateX(calc(-50% + ${at * 62}%)) rotate(${at * 6}deg)`, zIndex: at === 0 ? 3 : 2 - i, transformOrigin: 'bottom center' }}
          >
            <Cover book={{ id, title: titles.get(id) ?? '' }} className="aspect-[3/4] w-full" />
          </div>
        )
      })}
    </div>
  )
}
