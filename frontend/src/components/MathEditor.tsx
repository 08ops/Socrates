import { Selection } from '@tiptap/pm/state'
import type { Editor } from '@tiptap/react'
import katex from 'katex'
import { Trash2 } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'

/** A formula being written or changed: an existing one at `pos`, or a new one replacing `pos`..`to`. */
export interface MathTarget {
  pos: number
  to: number
  isNew: boolean
  latex: string
  block: boolean
  /** Where on screen the box opens from. */
  anchor: { left: number; top: number; bottom: number }
}

const WIDTH = 380
const HEIGHT = 230

/** Put the formula into the note: insert, change, switch between in-line and set apart, or remove it if emptied. */
function apply(editor: Editor, t: MathTarget, latex: string, block: boolean) {
  const type = block ? 'blockMath' : 'inlineMath'
  if (t.isNew) {
    if (latex) editor.chain().focus().insertContentAt({ from: t.pos, to: t.to }, { type, attrs: { latex } }).run()
    else editor.commands.focus()
    return
  }
  const node = editor.state.doc.nodeAt(t.pos)
  if (!node || (node.type.name !== 'inlineMath' && node.type.name !== 'blockMath')) return
  const end = t.pos + node.nodeSize
  if (!latex) editor.chain().focus().deleteRange({ from: t.pos, to: end }).run()
  else if (node.type.name === type)
    editor
      .chain()
      .focus()
      .command(({ tr }) => {
        tr.setNodeMarkup(t.pos, undefined, { ...node.attrs, latex })
        tr.setSelection(Selection.near(tr.doc.resolve(end)))
        return true
      })
      .run()
  else editor.chain().focus().insertContentAt({ from: t.pos, to: end }, { type, attrs: { latex } }).run()
}

export default function MathEditor({ editor, target, onClose }: { editor: Editor; target: MathTarget; onClose: () => void }) {
  const [latex, setLatex] = useState(target.latex)
  const [block, setBlock] = useState(target.block)
  const area = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    area.current?.focus()
    area.current?.select()
  }, [])

  const preview = useMemo(
    () => (latex.trim() ? katex.renderToString(latex, { displayMode: block, throwOnError: false, strict: false }) : ''),
    [latex, block],
  )
  const done = () => {
    onClose()
    apply(editor, target, latex.trim(), block)
  }
  const cancel = () => {
    onClose()
    editor.commands.focus()
  }
  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation() // the reader's own keys (page turning, Esc) stay out of the way
    if (e.key === 'Escape') {
      e.preventDefault()
      cancel()
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      done()
    }
  }

  const { anchor } = target
  const left = Math.max(8, Math.min(window.innerWidth - WIDTH - 8, anchor.left))
  const top = anchor.bottom + 8 + HEIGHT > window.innerHeight ? Math.max(8, anchor.top - HEIGHT - 8) : anchor.bottom + 8

  return (
    <>
      <div className="fixed inset-0 z-40" onMouseDown={done} />
      <div
        role="dialog"
        aria-label="Formula"
        className="fixed z-50 rounded-lg border border-line bg-surface p-3 shadow-xl"
        style={{ left, top, width: WIDTH }}
        onKeyDown={onKey}
      >
        <textarea
          ref={area}
          value={latex}
          onChange={(e) => setLatex(e.target.value)}
          rows={2}
          spellCheck={false}
          autoComplete="off"
          aria-label="LaTeX"
          placeholder="LaTeX"
          className="input min-h-[3.25rem] resize-y font-mono text-sm"
        />
        <div
          className={`mt-2 flex min-h-10 items-center overflow-x-auto rounded-md bg-paper px-3 py-2 ${block ? 'justify-center' : ''}`}
          aria-live="polite"
          dangerouslySetInnerHTML={{ __html: preview }}
        />
        <div className="mt-2.5 flex items-center gap-2">
          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted select-none">
            <input type="checkbox" checked={block} onChange={(e) => setBlock(e.target.checked)} className="accent-accent" />
            On its own line
          </label>
          <span className="flex-1" />
          {!target.isNew && (
            <button
              type="button"
              className="btn-icon h-7 w-7"
              onClick={() => {
                onClose()
                apply(editor, target, '', block)
              }}
              title="Remove formula"
              aria-label="Remove formula"
            >
              <Trash2 size={14} />
            </button>
          )}
          <button type="button" className="btn-primary py-1" onClick={done}>
            Done
          </button>
        </div>
      </div>
    </>
  )
}
