import { Folder as FolderIcon, FolderMinus, FolderPlus, Layers, Loader2, MoreHorizontal, Plus, ScanLine, Trash2 } from 'lucide-react'
import { useState } from 'react'
import type { Book, BookProgress, Folder } from '../lib/api'
import { BOOK_DRAG, position, type MoveTarget } from '../lib/library'
import { openBook } from '../lib/route'
import Menu, { MenuItem, MenuLabel, MenuSep } from './Menu'

const COVER_COLORS = ['#2f4b7c', '#6b3f5c', '#3f6b4f', '#7c4f2f', '#3f5f6b', '#5c4f7c', '#6b5a2f', '#2f6b6b']

function coverColor(title: string) {
  let h = 0
  for (const ch of title) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return COVER_COLORS[h % COVER_COLORS.length]
}

/** A thumbnail of the first page, or a coloured cover with the title if there isn't one. */
export function Cover({ book, className = '' }: { book: Pick<Book, 'id' | 'title'>; className?: string }) {
  const [failed, setFailed] = useState(false)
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
      className={`bg-white object-cover object-top ${className}`}
    />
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
        <div className="relative overflow-hidden rounded-md shadow-md ring-1 ring-black/10 transition duration-200 group-hover:-translate-y-1 group-hover:shadow-xl">
          <Cover book={b} className="aspect-[3/4] w-full" />
          <span className="absolute inset-y-0 left-0 w-1.5 bg-gradient-to-r from-black/25 to-transparent" />
          <div className="absolute top-2 left-2 flex flex-col items-start gap-1">
            {p && p.due > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-[11px] font-semibold text-accent-ink shadow">
                <Layers size={11} /> {p.due} due
              </span>
            )}
            {!b.has_text && (
              <span className="inline-flex items-center gap-1 rounded-full bg-black/55 px-2 py-0.5 text-[11px] text-white">
                <ScanLine size={11} /> scanned
              </span>
            )}
          </div>
          {pct > 0 && (
            <div className="absolute inset-x-0 bottom-0 h-1 bg-black/10">
              <div className="h-full bg-accent" style={{ width: `${pct}%` }} />
            </div>
          )}
        </div>
        <div className="mt-2.5 line-clamp-2 font-serif text-[15px] leading-snug" title={b.title}>
          {b.title}
        </div>
        <div className="mt-0.5 text-xs text-muted">
          {b.last_page > 1 ? `Page ${b.last_page} of ${b.page_count}` : `${b.page_count} pages · not started`}
        </div>
      </button>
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

export function AddTile({ uploading, onPick, hint = 'or drop PDFs anywhere' }: { uploading: boolean; onPick: () => void; hint?: string }) {
  return (
    <button
      onClick={onPick}
      disabled={uploading}
      className="flex aspect-[3/4] flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed border-line text-muted transition hover:border-accent hover:bg-surface hover:text-accent"
    >
      {uploading ? <Loader2 size={24} className="animate-spin" /> : <Plus size={24} />}
      <span className="text-sm font-medium">{uploading ? 'Reading…' : 'Add a book'}</span>
      <span className="px-2 text-center text-xs">{hint}</span>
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
