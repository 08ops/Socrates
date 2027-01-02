/** Tables printed in a book (backend services/book_tables.py): into notes as a table to edit, to Socrates as
 * Markdown, and onto the clipboard for a spreadsheet or a document. */
import type { PageTable } from './api'
import { escapeHtml } from './markdown'

const row = (cells: string[], tag: 'th' | 'td', inner: (c: string) => string) => `<tr>${cells.map((c) => `<${tag}>${inner(c)}</${tag}>`).join('')}</tr>`

/** The table in notes: its head, its rows, and its caption and where it's from under it. */
export function tableHtml(t: PageTable, credit: string) {
  const [head, ...body] = t.rows
  const para = (c: string) => `<p>${escapeHtml(c)}</p>`
  return (
    `<table><tbody>${row(head, 'th', para)}${body.map((r) => row(r, 'td', para)).join('')}</tbody></table>` +
    `<p><em>${t.caption ? `${escapeHtml(t.caption)} · ` : ''}${escapeHtml(credit)}</em></p>`
  )
}

/** For Socrates: the caption, then the table in Markdown (it reads a table's rows and columns better than a picture of it). */
export function tableText(t: PageTable) {
  const line = (cells: string[]) => `| ${cells.map((c) => c.replace(/\|/g, '\\|')).join(' | ')} |`
  const [head, ...body] = t.rows
  return [t.caption, line(head), `|${head.map(() => ' --- ').join('|')}|`, ...body.map(line)].filter(Boolean).join('\n')
}

/** On the clipboard: tab-separated, which a spreadsheet splits into cells, and as a table for a document. */
export async function copyTable(t: PageTable) {
  const tsv = t.rows.map((r) => r.join('\t')).join('\n')
  const html = `<table>${t.rows.map((r, i) => row(r, i ? 'td' : 'th', escapeHtml)).join('')}</table>`
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write)
    await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([tsv], { type: 'text/plain' }), 'text/html': new Blob([html], { type: 'text/html' }) })])
  else await navigator.clipboard.writeText(tsv)
}
