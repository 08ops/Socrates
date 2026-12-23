import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react'
import { FolderNameDialog } from '../components/FolderDialogs'
import { useToast } from '../components/Toast'
import { api, type Book, type Folder, type LibrarySearch } from './api'
import { openBook } from './route'
import { isSlides, SLIDE_EXTS } from './slides'

/** Hooks and helpers shared by the library, folder and reader pages. */

/** The drag data type for moving a book onto a folder. */
export const BOOK_DRAG = 'application/x-socrates-book'

/** How far through the book the student's place is, in %. */
export const position = (b: Book) => (b.page_count > 1 ? Math.round(((b.last_page - 1) / (b.page_count - 1)) * 100) : 0)

export const formatMinutes = (m: number) => (m >= 90 ? `${Math.round(m / 60)} h` : `${m} min`)

export const plural = (n: number, word: string, many = `${word}s`) => `${n.toLocaleString()} ${n === 1 ? word : many}`

/** Search many books as the student types (after a short pause). */
export function useLibrarySearch(q: string, folderId: number | null) {
  const [result, setResult] = useState<{ q: string; data: LibrarySearch } | null>(null)
  const [busy, setBusy] = useState(false)
  const words = q.trim()
  useEffect(() => {
    if (!words) return
    const ctrl = new AbortController()
    const t = setTimeout(async () => {
      setBusy(true)
      try {
        setResult({ q: words, data: await api.searchLibrary(words, folderId, ctrl.signal) })
      } catch (e) {
        if ((e as Error).name !== 'AbortError') setResult({ q: words, data: { books: [], searched: 0, scanned: 0, best: null } })
      } finally {
        if (!ctrl.signal.aborted) setBusy(false)
      }
    }, 250)
    return () => {
      clearTimeout(t)
      ctrl.abort()
    }
  }, [words, folderId])
  // Nothing typed: no results (kept from an earlier search would be confusing).
  return { result: words ? (result?.data ?? null) : null, busy: words ? busy : false }
}

const ACCEPT = ['application/pdf', '.pdf', ...SLIDE_EXTS].join(',')
const canAdd = (name: string) => name.toLowerCase().endsWith('.pdf') || isSlides(name)

/**
 * Adding PDFs or slides by picking them or dropping them anywhere on the page, optionally straight into a folder.
 * One book opens straight away; several are added and the page refreshes.
 */
export function useBookUpload(folderId: number | null, onAdded: (books: Book[]) => void) {
  const toast = useToast()
  const [uploading, setUploading] = useState(false)
  const [dragging, setDragging] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const depth = useRef(0)

  const upload = async (list: FileList | null) => {
    const files = Array.from(list ?? [])
    if (!files.length) return
    const pdfs = files.filter((f) => canAdd(f.name))
    if (pdfs.length < files.length) toast(pdfs.length ? 'Only the PDFs and slides were added.' : 'Socrates reads PDFs and PowerPoint slides.', 'error')
    if (!pdfs.length) return
    setUploading(true)
    const added: Book[] = []
    try {
      for (const f of pdfs) {
        try {
          added.push(await api.upload(f, folderId))
        } catch (e) {
          toast(`${f.name}: ${(e as Error).message}`, 'error')
        }
      }
    } finally {
      setUploading(false)
      if (input.current) input.current.value = ''
    }
    if (pdfs.length === 1 && added.length === 1) openBook(added[0].id)
    else if (added.length) {
      toast(`${plural(added.length, 'book')} added`)
      onAdded(added)
    }
  }

  const hasFiles = (e: DragEvent) => e.dataTransfer.types.includes('Files')
  const dropProps = {
    onDragEnter: (e: DragEvent) => {
      if (!hasFiles(e)) return
      depth.current++
      setDragging(true)
    },
    onDragOver: (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault()
    },
    onDragLeave: (e: DragEvent) => {
      if (!hasFiles(e)) return
      depth.current = Math.max(0, depth.current - 1)
      if (!depth.current) setDragging(false)
    },
    onDrop: (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      depth.current = 0
      setDragging(false)
      upload(e.dataTransfer.files)
    },
  }

  const fileInput = (
    <input ref={input} type="file" accept={ACCEPT} multiple className="hidden" onChange={(e) => upload(e.target.files)} />
  )
  return { uploading, dragging, pick: () => input.current?.click(), dropProps, fileInput }
}

export type MoveTarget = number | null | 'new' // a folder, out of any folder, or a new folder

/** Moving books between folders, shared by the library and folder pages. Render `dialog` somewhere on the page. */
export function useMoveBook(folders: Folder[], reload: () => void) {
  const toast = useToast()
  const [newFolderFor, setNewFolderFor] = useState<Book | null>(null)
  const move = useCallback(
    async (b: Book, to: MoveTarget) => {
      if (to === 'new') return setNewFolderFor(b)
      try {
        await api.moveBook(b.id, to)
        toast(to ? `Moved to “${folders.find((f) => f.id === to)?.name ?? 'the folder'}”` : 'Taken out of the folder')
        reload()
      } catch (e) {
        toast((e as Error).message, 'error')
      }
    },
    [folders, reload, toast],
  )
  const dialog = newFolderFor && (
    <FolderNameDialog
      onClose={() => setNewFolderFor(null)}
      onSaved={async (f) => {
        const b = newFolderFor
        setNewFolderFor(null)
        try {
          await api.moveBook(b.id, f.id)
          toast(`Moved to “${f.name}”`)
        } catch (e) {
          toast((e as Error).message, 'error')
        }
        reload()
      }}
    />
  )
  return { move, dialog }
}
