import { marked } from 'marked'
import { latexToText } from './latex'

export const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/**
 * Convert Socrates' Markdown answers into HTML the notebook editor understands.
 * LaTeX ($...$, $$...$$) is protected so Markdown never mangles it, then turned into readable
 * Unicode (ΔG = ΔH − TΔS) so notes and exported files read naturally.
 */
export function markdownToHtml(md: string): string {
  const math: string[] = []
  const keep = (tex: string) => `@@MATH${math.push(tex) - 1}@@`
  const protectedMd = md
    .replace(/\$\$([\s\S]+?)\$\$/g, (_m, inner: string) => keep(inner.trim()))
    .replace(/\\\[([\s\S]+?)\\\]/g, (_m, inner: string) => keep(inner.trim()))
    .replace(/\\\(([\s\S]+?)\\\)/g, (_m, inner: string) => keep(inner.trim()))
    .replace(/(^|[^\\$])\$([^\s$](?:[^$\n]*?[^\s$])?)\$/g, (_m, pre: string, inner: string) => pre + keep(inner))

  const html = marked.parse(protectedMd, { async: false, gfm: true }) as string

  return (
    html
      .replace(/@@MATH(\d+)@@/g, (_m, i: string) => `<em>${escapeHtml(latexToText(math[Number(i)]))}</em>`)
      // The editor has no tables yet: keep table rows readable as "a | b | c" paragraphs.
      .replace(/<\/?(table|thead|tbody)>/g, '')
      .replace(/<tr>([\s\S]*?)<\/tr>/g, (_m, row: string) => {
        const cells = [...row.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map((c) => c[1].trim())
        return `<p>${cells.join(' | ')}</p>`
      })
  )
}
