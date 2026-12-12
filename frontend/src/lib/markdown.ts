import { marked } from 'marked'
import { mathHtml } from './noteMath'

export const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/**
 * Convert Socrates' Markdown answers into HTML the notebook editor understands.
 * LaTeX ($...$, $$...$$, \(...\), \[...\]) is protected so Markdown never mangles it, then becomes the
 * editor's formulas: set apart when it was display maths alone in its paragraph, in the line otherwise.
 */
export function markdownToHtml(md: string): string {
  const math: { tex: string; display: boolean }[] = []
  const keep = (tex: string, display: boolean) => `@@MATH${math.push({ tex, display }) - 1}@@`
  const protectedMd = md
    .replace(/\$\$([\s\S]+?)\$\$/g, (_m, inner: string) => keep(inner.trim(), true))
    .replace(/\\\[([\s\S]+?)\\\]/g, (_m, inner: string) => keep(inner.trim(), true))
    .replace(/\\\(([\s\S]+?)\\\)/g, (_m, inner: string) => keep(inner.trim(), false))
    .replace(/(^|[^\\$])\$([^\s$](?:[^$\n]*?[^\s$])?)\$/g, (_m, pre: string, inner: string) => pre + keep(inner, false))

  const html = marked.parse(protectedMd, { async: false, gfm: true }) as string

  return (
    html
      .replace(/<p>\s*@@MATH(\d+)@@\s*<\/p>/g, (m, i: string) => (math[Number(i)].display ? mathHtml(math[Number(i)].tex, true) : m))
      .replace(/@@MATH(\d+)@@/g, (_m, i: string) => mathHtml(math[Number(i)].tex, false))
      // The editor has no tables yet: keep table rows readable as "a | b | c" paragraphs.
      .replace(/<\/?(table|thead|tbody)>/g, '')
      .replace(/<tr>([\s\S]*?)<\/tr>/g, (_m, row: string) => {
        const cells = [...row.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map((c) => c[1].trim())
        return `<p>${cells.join(' | ')}</p>`
      })
  )
}
