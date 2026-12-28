import type { Highlight, HighlightColor } from './api'
import { escapeHtml } from './markdown'

export const HIGHLIGHT_COLORS: { id: HighlightColor; label: string; css: string }[] = [
  { id: 'yellow', label: 'Yellow', css: '#ffe066' },
  { id: 'green', label: 'Green', css: '#a6e3a1' },
  { id: 'blue', label: 'Blue', css: '#9cc9ff' },
  { id: 'pink', label: 'Pink', css: '#ffb3c7' },
]

export const colorCss = (c: HighlightColor) => HIGHLIGHT_COLORS.find((x) => x.id === c)?.css ?? '#ffe066'

/**
 * The selected text's boxes as fractions of the page, one box per line where possible.
 * Fractions keep highlights in place at any zoom level.
 */
export function toPageRects(list: DOMRectList | DOMRect[], page: DOMRect): number[][] {
  const boxes = Array.from(list)
    .filter((r) => r.width > 1 && r.height > 1)
    .map((r) => [(r.left - page.left) / page.width, (r.top - page.top) / page.height, (r.right - page.left) / page.width, (r.bottom - page.top) / page.height])
    .filter(([x0, y0, x1, y1]) => x1 > 0 && y1 > 0 && x0 < 1 && y0 < 1) // only boxes on this page
    .filter(([, y0, , y1]) => y1 - y0 < 0.2) // not a whole block (pdf.js's end-of-text box): lines only
    .sort((a, b) => a[1] - b[1] || a[0] - b[0])
  const out: number[][] = []
  for (const r of boxes) {
    const last = out[out.length - 1]
    const sameLine = last && Math.abs((r[1] + r[3]) / 2 - (last[1] + last[3]) / 2) < (last[3] - last[1]) * 0.5
    if (sameLine && r[0] <= last[2] + 0.01) {
      last[0] = Math.min(last[0], r[0])
      last[1] = Math.min(last[1], r[1])
      last[2] = Math.max(last[2], r[2])
      last[3] = Math.max(last[3], r[3])
    } else out.push([...r])
  }
  return out.map((r) => r.map((v) => Math.min(1, Math.max(0, v))))
}

/** Highlights as notebook HTML: each one a quote (or its picture) with its page and note. */
export function highlightsToHtml(hs: Highlight[], bookTitle: string): string {
  return hs
    .map((h) => {
      const source = `${escapeHtml(bookTitle)}, p. ${h.page}`
      const body = h.kind === 'area' ? `<p><img src="${escapeHtml(h.image)}" alt="${source}"></p>` : `<blockquote><p>${escapeHtml(h.text)}</p></blockquote>`
      return body + `<p><em>${source}</em>${h.note ? ` · ${escapeHtml(h.note)}` : ''}</p>`
    })
    .join('')
}
