import { Editor, type JSONContent } from '@tiptap/core'
import { TableKit } from '@tiptap/extension-table'
import { Markdown } from '@tiptap/markdown'
import StarterKit from '@tiptap/starter-kit'
import { NoteHighlight, NoteImage } from './noteExtensions'
import { BlockMath, InlineMath } from './noteMath'

/** What a note is made of: the editor's content, wherever a note is written or read. */
export const noteContent = () => [
  StarterKit.configure({ link: { openOnClick: false, autolink: true } }),
  NoteImage,
  NoteHighlight,
  InlineMath,
  BlockMath,
  TableKit.configure({ table: { resizable: false } }),
  Markdown,
]

/** Saved notes are Markdown; notebooks from before that are a TipTap JSON document until they're next saved. */
export function stored(content: string): { content: string | Record<string, unknown>; contentType: 'markdown' | 'json' } {
  const text = content.trim()
  if (text.startsWith('{')) {
    try {
      const doc = JSON.parse(text)
      if (doc?.type === 'doc') return { content: doc, contentType: 'json' }
    } catch {
      /* Markdown that happens to start with a brace */
    }
  }
  return { content, contentType: 'markdown' }
}

/** A saved note as the editor reads it (pictures' sizes and sides included), without showing an editor. */
export function noteJson(content: string): JSONContent {
  const editor = new Editor({ extensions: noteContent(), ...stored(content) })
  try {
    return editor.getJSON()
  } finally {
    editor.destroy()
  }
}
