import { InputRule, Node, mergeAttributes, type Editor } from '@tiptap/core'
import { NodeSelection } from '@tiptap/pm/state'
import katex from 'katex'
import 'katex/dist/katex.min.css'

/**
 * Formulas in notes, written in LaTeX and drawn with KaTeX. In the saved Markdown they are $x^2$ inside a line
 * and $$ on lines of their own $$ for a formula set apart, as in Obsidian and Socrates' answers.
 *
 * Typing $x^2$ makes a formula; $$x^2$$ alone on a line makes one set apart. Clicking a formula (or Enter when it
 * is selected) sends MATH_EDIT from its element, which the note editor answers with a box to change it.
 */
export const MATH_EDIT = 'note-math-edit'
export type MathKind = 'inlineMath' | 'blockMath'
export interface MathEditDetail {
  /** The formula to change; null for a new one at the cursor (or made from the selected text). */
  pos: number | null
}

const askToEdit = (from: EventTarget | null | undefined, pos: number | null) =>
  from?.dispatchEvent(new CustomEvent<MathEditDetail>(MATH_EDIT, { bubbles: true, detail: { pos } }))

/** $x$ inside a line: no space just inside the dollars and no digit just after, so "$5 and $10" stays text. */
const INLINE = /^\$(?![\s$])((?:\\[\s\S]|[^\\$\n])+?)(?<!\s)\$(?!\d)/
/** $$x$$ inside a line. */
const INLINE_DISPLAY = /^\$\$(?!\$)((?:\\[\s\S]|[^\\$])+?)\$\$/
/** $$ … $$ on lines of their own. */
const BLOCK = /^ {0,3}\$\$((?:\\[\s\S]|[^\\$])+?)\$\$[ \t]*(?:\n|$)/

/** Where a $ that isn't escaped first appears. */
function firstDollar(src: string): number {
  for (let i = src.indexOf('$'); i >= 0; i = src.indexOf('$', i + 1)) {
    let slashes = 0
    for (let j = i - 1; j >= 0 && src[j] === '\\'; j--) slashes++
    if (slashes % 2 === 0) return i
  }
  return -1
}

function draw(dom: HTMLElement, latex: string, display: boolean) {
  dom.classList.toggle('note-math-empty', !latex.trim())
  if (!latex.trim()) {
    dom.textContent = 'Empty formula'
    return
  }
  katex.render(latex, dom, { displayMode: display, throwOnError: false, strict: false })
}

/** The formula's element, drawn with KaTeX, that asks to be edited when clicked. */
function mathView(display: boolean) {
  return ({ node, getPos, editor }: { node: import('@tiptap/pm/model').Node; getPos: () => number | undefined; editor: Editor }) => {
    const dom: HTMLElement = document.createElement(display ? 'div' : 'span')
    dom.className = display ? 'note-math note-math-block' : 'note-math'
    dom.contentEditable = 'false'
    let latex = String(node.attrs.latex ?? '')
    draw(dom, latex, display)
    const onClick = (e: MouseEvent) => {
      const pos = getPos()
      if (!editor.isEditable || typeof pos !== 'number') return
      e.preventDefault()
      askToEdit(dom, pos)
    }
    dom.addEventListener('click', onClick)
    return {
      dom,
      update: (next: import('@tiptap/pm/model').Node) => {
        if (next.type !== node.type) return false
        const nextLatex = String(next.attrs.latex ?? '')
        if (nextLatex !== latex) draw(dom, (latex = nextLatex), display)
        return true
      },
      ignoreMutation: () => true,
      destroy: () => dom.removeEventListener('click', onClick),
    }
  }
}

/** The LaTeX in a formula KaTeX drew (as in an answer sent to the notes). */
const katexSource = (el: HTMLElement) => el.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim() ?? ''

/** Enter on a selected formula opens it for editing. */
function editSelected(editor: Editor, kind: MathKind): boolean {
  const sel = editor.state.selection
  if (!(sel instanceof NodeSelection) || sel.node.type.name !== kind || !editor.isEditable) return false
  askToEdit(editor.view.nodeDOM(sel.from), sel.from)
  return true
}

const latexAttr = {
  latex: {
    default: '',
    parseHTML: (el: HTMLElement) => el.getAttribute('data-latex') ?? '',
    renderHTML: (attrs: { latex?: string }) => ({ 'data-latex': attrs.latex ?? '' }),
  },
}

export const InlineMath = Node.create({
  name: 'inlineMath',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes: () => latexAttr,
  parseHTML: () => [
    { tag: 'span[data-type="inline-math"]' },
    // KaTeX's own output, e.g. pasted from an answer
    { tag: 'span.katex', getAttrs: (el) => ({ latex: katexSource(el as HTMLElement) }) },
  ],
  renderHTML: ({ HTMLAttributes, node }) => ['span', mergeAttributes(HTMLAttributes, { 'data-type': 'inline-math' }), String(node.attrs.latex ?? '')],
  renderText: ({ node }) => String(node.attrs.latex ?? ''),
  addNodeView: () => mathView(false),
  addKeyboardShortcuts() {
    return {
      Enter: () => editSelected(this.editor, 'inlineMath'),
      'Mod-Shift-m': () => {
        if (!this.editor.isEditable) return false
        if (!editSelected(this.editor, 'inlineMath') && !editSelected(this.editor, 'blockMath')) askToEdit(this.editor.view.dom, null)
        return true
      },
    }
  },
  parseMarkdown: (token) => ({ type: 'inlineMath', attrs: { latex: token.latex } }),
  renderMarkdown: (node) => `$${String(node.attrs?.latex ?? '').trim()}$`,
  markdownTokenizer: {
    name: 'inlineMath',
    level: 'inline',
    start: firstDollar,
    tokenize(src) {
      const m = INLINE_DISPLAY.exec(src) ?? INLINE.exec(src)
      if (!m || !m[1].trim()) return undefined
      return { type: 'inlineMath', raw: m[0], latex: m[1].trim() }
    },
  },
  addInputRules() {
    return [
      new InputRule({
        // the $ just typed closes $x$ (not $$x$, which is on its way to $$x$$)
        find: (text) => {
          const m = /(?<![$\\])\$(?![\s$])((?:\\.|[^\\$\n])+?)(?<!\s)\$$/.exec(text)
          return m ? { index: m.index, text: m[0], data: { latex: m[1] } } : null
        },
        handler: ({ state, range, match }) => {
          const latex = (match.data as { latex?: string } | undefined)?.latex
          if (!latex) return null
          state.tr.replaceWith(range.from, range.to, this.type.create({ latex }))
        },
      }),
    ]
  },
})

export const BlockMath = Node.create({
  name: 'blockMath',
  group: 'block',
  atom: true,
  selectable: true,
  addAttributes: () => latexAttr,
  parseHTML: () => [
    { tag: 'div[data-type="block-math"]' },
    { tag: 'span.katex-display', getAttrs: (el) => ({ latex: katexSource(el as HTMLElement) }) },
  ],
  renderHTML: ({ HTMLAttributes, node }) => ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'block-math' }), String(node.attrs.latex ?? '')],
  renderText: ({ node }) => String(node.attrs.latex ?? ''),
  addNodeView: () => mathView(true),
  addKeyboardShortcuts() {
    return { Enter: () => editSelected(this.editor, 'blockMath') }
  },
  parseMarkdown: (token) => ({ type: 'blockMath', attrs: { latex: token.latex } }),
  renderMarkdown: (node) => `$$\n${String(node.attrs?.latex ?? '').trim()}\n$$`,
  markdownTokenizer: {
    name: 'blockMath',
    level: 'block',
    // only where a line starts with $$, so $$x$$ inside a sentence stays in its paragraph
    start: (src) => {
      const m = /(?:^|\n) {0,3}\$\$/.exec(src)
      return m ? m.index + m[0].indexOf('$') : -1
    },
    tokenize(src) {
      const m = BLOCK.exec(src)
      if (!m || !m[1].trim()) return undefined
      return { type: 'blockMath', raw: m[0], latex: m[1].trim() }
    },
  },
  addInputRules() {
    return [
      new InputRule({
        find: (text) => {
          const m = /(?<!\$)\$\$(?!\$)((?:\\.|[^\\$])+?)\$\$$/.exec(text)
          return m ? { index: m.index, text: m[0], data: { latex: m[1].trim() } } : null
        },
        handler: ({ state, range, match }) => {
          const latex = (match.data as { latex?: string } | undefined)?.latex
          if (!latex) return null
          const { tr } = state
          const $from = state.doc.resolve(range.from)
          // Alone in its paragraph: the paragraph becomes the formula. Inside a sentence: a formula in the line.
          const alone = $from.parent.isTextblock && range.from === $from.start() && range.to === $from.end()
          if (alone && $from.depth > 0 && $from.node(-1).canReplaceWith($from.index(-1), $from.indexAfter(-1), this.type)) {
            tr.replaceWith($from.before(), $from.after(), this.type.create({ latex }))
          } else {
            tr.replaceWith(range.from, range.to, state.schema.nodes.inlineMath.create({ latex }))
          }
        },
      }),
    ]
  },
})

/** Markdown math ($…$, $$…$$, \(…\), \[…\]) as the HTML the editor reads as formulas. */
export const mathHtml = (latex: string, display: boolean) => {
  const esc = latex.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  return display ? `<div data-type="block-math" data-latex="${esc}"></div>` : `<span data-type="inline-math" data-latex="${esc}"></span>`
}
