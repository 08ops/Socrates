import { marked } from 'marked'
import { mathHtml } from './noteMath'

/** Where a figure goes is marked [[FIGURE 1]] while an answer streams in; the figure replaces it once it's in. */
export const hideFigureMarkers = (text: string) => text.replace(/\[\[?\s*figure\s*\d+\s*\]?\]/gi, '').replace(/\[\[[^\]\n]*$/, '')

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
      // A picture's size and side go after its alt text, as in notes: ![p. 3|420|left](…).
      .replace(/<img([^>]*?) alt="([^"]*?)(?:\|(\d{1,4}))?(?:\|(left|right))?"/g, (m, attrs: string, alt: string, width?: string, side?: string) =>
        width || side ? `<img${attrs} alt="${alt}"${width ? ` width="${width}"` : ''}${side ? ` data-align="${side}"` : ''}` : m,
      )
      .replace(/<p>\s*@@MATH(\d+)@@\s*<\/p>/g, (m, i: string) => (math[Number(i)].display ? mathHtml(math[Number(i)].tex, true) : m))
      .replace(/@@MATH(\d+)@@/g, (_m, i: string) => mathHtml(math[Number(i)].tex, false))
  )
}
