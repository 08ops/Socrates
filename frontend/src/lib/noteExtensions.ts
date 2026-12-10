import Highlight from '@tiptap/extension-highlight'
import Image from '@tiptap/extension-image'
import type { NodeViewRendererProps } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import type { NodeView } from '@tiptap/pm/view'
import { HIGHLIGHT_COLORS } from './highlights'

export type ImageAlign = 'left' | 'right' | null

/** The notes' highlight colours: the reader's four. Yellow is the plain ==highlight==. */
export const NOTE_HIGHLIGHTS = HIGHLIGHT_COLORS.map((c) => ({ id: c.id, label: c.label, css: c.css }))
const PLAIN = NOTE_HIGHLIGHTS[0].css
const COLOR = /^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i

/**
 * Images in notes can be resized by their corners and set at the left or right with text beside them.
 * Markdown has neither, so both ride along in the alt text the way Obsidian writes a size:
 * ![Biology, p. 12|320|left](/api/images/snip.png)
 */
export const NoteImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      align: {
        default: null,
        parseHTML: (el: HTMLElement) => {
          const a = el.getAttribute('data-align')
          return a === 'left' || a === 'right' ? a : null
        },
        renderHTML: (attrs: { align?: ImageAlign }) => (attrs.align ? { 'data-align': attrs.align } : {}),
      },
    }
  },
  parseMarkdown: (token, helpers) => {
    const m = /^(.*?)(?:\|(\d{1,4}))?(?:\|(left|right))?$/.exec(token.text ?? '')
    return helpers.createNode('image', {
      src: token.href,
      title: token.title || null,
      alt: m ? m[1] : (token.text ?? ''),
      width: m?.[2] ? Number(m[2]) : null,
      align: m?.[3] ?? null,
    })
  },
  renderMarkdown: (node) => {
    const { src = '', alt = '', title = '', width, align } = node.attrs ?? {}
    const label = `${alt ?? ''}${width ? `|${Math.round(Number(width))}` : ''}${align ? `|${align}` : ''}`.replace(/[[\]]/g, '')
    return title ? `![${label}](${src} "${title}")` : `![${label}](${src})`
  },
  // The resizable view wraps the picture in a box; that box is what sits at the left or right.
  addNodeView() {
    const make = this.parent?.()
    if (!make) return null
    return (props: NodeViewRendererProps) => {
      const view = make(props) as NodeView & { dom: HTMLElement }
      const show = (n: PMNode) => {
        if (n.attrs.align) view.dom.dataset.align = n.attrs.align
        else delete view.dom.dataset.align
      }
      show(props.node)
      const update = view.update?.bind(view)
      view.update = (n, decorations, inner) => {
        const ok = update ? update(n, decorations, inner) : false
        if (ok) show(n)
        return ok
      }
      return view
    }
  },
}).configure({
  allowBase64: false,
  resize: { enabled: true, directions: ['top-left', 'top-right', 'bottom-left', 'bottom-right'], minWidth: 60, minHeight: 40, alwaysPreserveAspectRatio: true },
})

/** Finds where an inline <mark data-color="…">…</mark> ends, skipping code spans and escapes. */
function markEnd(src: string, from: number): number {
  const delimiters = /\\[\s\S]|`+|<\/mark>/gi
  delimiters.lastIndex = from
  let m = delimiters.exec(src)
  while (m) {
    if (m[0].startsWith('`')) {
      const code = /^(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/.exec(src.slice(m.index))
      if (code) delimiters.lastIndex = m.index + code[0].length
    } else if (!m[0].startsWith('\\')) return m.index
    m = delimiters.exec(src)
  }
  return -1
}

/**
 * Highlights in four colours. Yellow is saved as ==text== (what other Markdown apps know); the others as
 * <mark data-color="#a6e3a1">text</mark>, which keeps its colour and anything bold or italic inside it.
 */
export const NoteHighlight = Highlight.extend({
  renderMarkdown: (node, h) => {
    const color = String(node.attrs?.color ?? '')
    const inner = h.renderChildren(node)
    return COLOR.test(color) && color.toLowerCase() !== PLAIN ? `<mark data-color="${color}">${inner}</mark>` : `==${inner}==`
  },
  parseMarkdown: (token, h) => h.applyMark('highlight', h.parseInline(token.tokens || []), token.color ? { color: token.color } : undefined),
  markdownTokenizer: {
    name: 'highlight',
    level: 'inline',
    start: (src: string) => {
      const found = [src.indexOf('=='), src.toLowerCase().indexOf('<mark')].filter((i) => i >= 0)
      return found.length ? Math.min(...found) : -1
    },
    tokenize(src, _tokens, lexer) {
      const plain = /^(==)(?!\s)([^=]*[^=\s])(==)/.exec(src)
      if (plain) {
        const text = plain[2].trim()
        return { type: 'highlight', raw: plain[0], text, tokens: lexer.inlineTokens(text) }
      }
      const open = /^<mark data-color="(#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?)">/.exec(src)
      if (!open) return undefined
      const end = markEnd(src, open[0].length)
      const text = end > 0 ? src.slice(open[0].length, end) : ''
      if (!text) return undefined
      return { type: 'highlight', raw: src.slice(0, end + '</mark>'.length), text, color: open[1], tokens: lexer.inlineTokens(text) }
    },
  },
}).configure({ multicolor: true })
