import { Check, Folder as FolderIcon, Loader2 } from 'lucide-react'
import { useState } from 'react'
import { api, type Book, type Folder } from '../lib/api'
import { Cover } from './BookCard'
import Modal from './Modal'

/** Name a new folder (or rename one when `folder` is given). */
export function FolderNameDialog({ folder, onClose, onSaved }: { folder?: Folder; onClose: () => void; onSaved: (f: Folder) => void }) {
  const [name, setName] = useState(folder?.name ?? '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const save = async () => {
    if (!name.trim() || busy) return
    setBusy(true)
    try {
      onSaved(folder ? await api.renameFolder(folder.id, name) : await api.createFolder(name))
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <Modal
      title={folder ? 'Rename folder' : 'New folder'}
      subtitle={folder ? undefined : 'Group books for one course or topic. They share notes and you can search them together.'}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary" onClick={save} disabled={!name.trim() || busy}>
            {busy && <Loader2 size={14} className="animate-spin" />} {folder ? 'Rename' : 'Create folder'}
          </button>
        </>
      }
    >
      <label className="block text-sm font-medium" htmlFor="folder-name">
        Name
      </label>
      <input
        id="folder-name"
        className="input mt-1.5"
        value={name}
        autoFocus
        maxLength={80}
        placeholder="e.g. Organic chemistry, Year 2 law, Thesis reading"
        onChange={(e) => {
          setName(e.target.value)
          setError('')
        }}
        onKeyDown={(e) => e.key === 'Enter' && save()}
      />
      {error && <p className="mt-2 text-sm text-danger">{error}</p>}
    </Modal>
  )
}

/** Pick books already in the library to put in a folder. */
export function AddBooksDialog({
  folder,
  books,
  folders,
  onClose,
  onAdded,
}: {
  folder: Folder
  books: Book[]
  folders: Folder[]
  onClose: () => void
  onAdded: () => void
}) {
  const choices = books.filter((b) => b.folder_id !== folder.id)
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const [busy, setBusy] = useState(false)
  const names = new Map(folders.map((f) => [f.id, f.name]))

  const toggle = (id: number) =>
    setPicked((s) => {
      const next = new Set(s)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const add = async () => {
    setBusy(true)
    try {
      await Promise.all([...picked].map((id) => api.moveBook(id, folder.id)))
      onAdded()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={`Add books to “${folder.name}”`}
      subtitle="A book can be in one folder at a time; picking one from another folder moves it here."
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary" onClick={add} disabled={!picked.size || busy}>
            {busy && <Loader2 size={14} className="animate-spin" />} Add {picked.size || ''} book{picked.size === 1 ? '' : 's'}
          </button>
        </>
      }
    >
      {choices.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted">Every book in your library is already in this folder.</p>
      ) : (
        <ul className="-mx-2 space-y-0.5">
          {choices.map((b) => {
            const on = picked.has(b.id)
            return (
              <li key={b.id}>
                <button
                  role="checkbox"
                  aria-checked={on}
                  onClick={() => toggle(b.id)}
                  className={`flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left transition ${on ? 'bg-accent-soft' : 'hover:bg-sunken'}`}
                >
                  <span className={`flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded border ${on ? 'border-accent bg-accent text-accent-ink' : 'border-line bg-surface'}`}>
                    {on && <Check size={12} strokeWidth={3} />}
                  </span>
                  <Cover book={b} className="h-11 w-8 shrink-0 rounded-[3px] ring-1 ring-black/10" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-serif text-[15px]">{b.title}</span>
                    <span className="flex items-center gap-1 text-xs text-muted">
                      {b.page_count} pages
                      {b.folder_id && names.has(b.folder_id) && (
                        <>
                          {' · '}
                          <FolderIcon size={11} /> {names.get(b.folder_id)}
                        </>
                      )}
                    </span>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </Modal>
  )
}
