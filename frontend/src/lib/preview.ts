import type { DraftPart } from './api'

/** A whole preview as Markdown (to copy, or to listen to). */
export const previewText = (parts: DraftPart[], headings = true) =>
  parts
    .filter((p) => p.markdown.trim())
    .map((p) => (headings && p.heading ? `## ${p.heading}\n\n${p.markdown}` : p.markdown))
    .join('\n\n')
