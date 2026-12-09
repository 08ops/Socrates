import { BookOpen, Folder as FolderIcon, Image as ImageIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import type { NoteSummary } from '../lib/api'
import { groupByDate, NOTE_ITEM_DRAG, noteLabel, notePreview, noteWhen } from '../lib/notes'

/** Which place chip a row shows: the book, the folder, or nothing (when the list is already one book's). */
export type ChipMode = 'all' | 'folder' | 'none'

/** Notes under date headings. Rows can be dragged onto a folder or book to file them there. */
export default function NoteList({
  notes,
  active,
  onOpen,
  chips = 'all',
  q = '',
  top,
  dense,
}: {
  notes: NoteSummary[]
  active: number | null
  onOpen: (n: NoteSummary) => void
  chips?: ChipMode
  q?: string
  top?: ReactNode // e.g. the new note being written, above the dates
  dense?: boolean
}) {
  return (
    <div className="space-y-4">
      {top}
      {groupByDate(notes).map((g) => (
        <section key={g.label} aria-label={g.label}>
          <h3 className={`px-3 pb-1 text-[0.6875rem] font-semibold tracking-wider text-muted uppercase ${dense ? '' : 'pt-1'}`}>{g.label}</h3>
          <ul className="space-y-0.5">
            {g.notes.map((n) => (
              <li key={n.id}>
                <NoteRow n={n} active={n.id === active} onOpen={() => onOpen(n)} chips={chips} q={q} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

function NoteRow({ n, active, onOpen, chips, q }: { n: NoteSummary; active: boolean; onOpen: () => void; chips: ChipMode; q: string }) {
  const preview = notePreview(n)
  const chip =
    chips === 'none' ? null : n.book_id ? (
      <Chip icon={<BookOpen size={10} />}>{n.book_title}</Chip>
    ) : n.folder_id && chips === 'all' ? (
      <Chip icon={<FolderIcon size={10} />}>{n.folder_name}</Chip>
    ) : n.folder_id ? (
      <Chip icon={<FolderIcon size={10} />}>Whole folder</Chip>
    ) : null
  return (
    <button
      onClick={onOpen}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(NOTE_ITEM_DRAG, String(n.id))
        e.dataTransfer.setData('text/plain', noteLabel(n))
        e.dataTransfer.effectAllowed = 'move'
      }}
      aria-current={active ? 'true' : undefined}
      className={`block w-full rounded-lg px-3 py-2 text-left transition ${active ? 'bg-accent-soft' : 'hover:bg-sunken'}`}
    >
      <div className="flex items-baseline gap-2">
        <span className={`min-w-0 flex-1 truncate text-sm font-semibold ${active ? 'text-accent' : ''}`}>
          <Marked text={noteLabel(n)} q={q} />
        </span>
        <span className="shrink-0 text-[0.6875rem] text-muted tabular-nums">{noteWhen(n.updated_at)}</span>
      </div>
      {(preview || n.images > 0) && (
        <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted">
          {n.images > 0 && (
            <span className="mr-1 inline-flex translate-y-px items-center gap-0.5">
              <ImageIcon size={11} />
              {n.images > 1 && n.images}
            </span>
          )}
          <Marked text={preview} q={q} />
        </p>
      )}
      {chip && <div className="mt-1.5 flex">{chip}</div>}
    </button>
  )
}

function Chip({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-1 rounded-full bg-sunken px-2 py-0.5 text-[0.6875rem] font-medium text-muted">
      <span className="shrink-0">{icon}</span>
      <span className="truncate">{children}</span>
    </span>
  )
}

/** The text with each match of `q` marked. */
function Marked({ text, q }: { text: string; q: string }) {
  const needle = q.trim()
  if (!needle) return <>{text}</>
  const parts = text.split(new RegExp(`(${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'))
  return (
    <>
      {parts.map((p, i) =>
        i % 2 ? (
          <mark key={i} className="rounded-sm bg-accent/20 px-px text-inherit">
            {p}
          </mark>
        ) : (
          p
        ),
      )}
    </>
  )
}
