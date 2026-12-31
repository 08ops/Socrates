/** Edit with AI in a note: the parts it goes to Socrates in, and marks on the part being rewritten and those changed. */
import { Extension } from '@tiptap/core'
import { Fragment, type Node as PmNode } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Editor } from '@tiptap/react'

/** A run of the note's top-level blocks, by position. */
export interface Span {
  from: number
  to: number
}
export interface MarkedSpan extends Span {
  kind: 'writing' | 'changed'
}
export interface Part extends Span {
  heading: string
}

const PART_CHARS = 2500 // of text per part: a section, or a piece of a long one

export const aiEditKey = new PluginKey<DecorationSet>('aiEdit')

/** Shows the blocks of the part Socrates is writing, with a caret at its end, and of the parts it changed. */
export const AiEditMarks = Extension.create({
  name: 'aiEditMarks',
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: aiEditKey,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, set) {
            const spans = tr.getMeta(aiEditKey) as MarkedSpan[] | undefined
            return spans
              ? DecorationSet.create(
                  tr.doc,
                  spans.flatMap((s) => blocks(tr.doc, s)),
                )
              : set.map(tr.mapping, tr.doc)
          },
        },
        props: { decorations: (state) => aiEditKey.getState(state) },
      }),
    ]
  },
})

function blocks(doc: PmNode, s: MarkedSpan): Decoration[] {
  const found: { from: number; to: number; text: boolean }[] = []
  doc.forEach((node, offset) => {
    if (offset >= s.from && offset + node.nodeSize <= s.to) found.push({ from: offset, to: offset + node.nodeSize, text: node.isTextblock })
  })
  return found.map((b, i) =>
    Decoration.node(b.from, b.to, { class: `ai-${s.kind}${s.kind === 'writing' && i === found.length - 1 && b.text ? ' ai-caret' : ''}` }),
  )
}

/** Show these marks (none: take them all off). */
export function mark(editor: Editor, spans: MarkedSpan[]) {
  editor.view.dispatch(editor.state.tr.setMeta(aiEditKey, spans).setMeta('addToHistory', false))
}

/** The top-level blocks a selection touches. */
export function blocksAround(doc: PmNode, from: number, to: number): Span {
  const $from = doc.resolve(from)
  const $to = doc.resolve(to)
  return { from: $from.depth ? $from.before(1) : from, to: $to.depth ? $to.after(1) : to }
}

/** The note (or a span of it) in parts: a new one at each heading, or when one grows past PART_CHARS. */
export function partsOf(doc: PmNode, span?: Span): Part[] {
  const parts: Part[] = []
  let size = 0
  doc.forEach((node, offset) => {
    const end = offset + node.nodeSize
    if (span && (end <= span.from || offset >= span.to)) return
    const heading = node.type.name === 'heading'
    const cur = parts[parts.length - 1]
    if (!cur || (heading && size > 0) || size + node.textContent.length > PART_CHARS) {
      parts.push({ from: offset, to: end, heading: heading ? node.textContent : '' })
      size = 0
    } else cur.to = end
    size += node.textContent.length
  })
  return parts
}

/** The headings of the note, so Socrates knows what it's about. */
export function headingsOf(doc: PmNode): string[] {
  const out: string[] = []
  doc.forEach((node) => {
    if (node.type.name === 'heading' && node.textContent.trim()) out.push(node.textContent.trim())
  })
  return out
}

export function markdownOf(editor: Editor, span: Span): string {
  return editor.markdown?.serialize({ type: 'doc', content: editor.state.doc.slice(span.from, span.to).content.toJSON() }) ?? ''
}

/** Markdown as blocks for the note. */
export function fragmentOf(editor: Editor, markdown: string): Fragment {
  const nodes = (editor.markdown?.parse(markdown).content ?? []).map((n) => editor.schema.nodeFromJSON(n))
  return Fragment.fromArray(nodes.length ? nodes : [editor.schema.nodes.paragraph.create()])
}

/** Text as it streams in: [[IMAGE n]] back to its picture, and a marker still being written not shown yet. */
export function withImages(text: string, images: string[]): string {
  let t = text.replace(/\[\[\s*image\s*(\d+)\s*\]\]/gi, (_, n) => (images[Number(n) - 1] ? `\n\n${images[Number(n) - 1]}\n\n` : ''))
  const open = t.lastIndexOf('[[')
  if (open >= 0 && !t.includes(']]', open)) t = t.slice(0, open)
  return t
}

/** Whether a reply could still turn out to be just "UNCHANGED" (the part needs no change). */
export function maybeUnchanged(reply: string) {
  const head = reply.trim().toUpperCase()
  return head.length < 9 ? 'UNCHANGED'.startsWith(head) : head.startsWith('UNCHANGED')
}
