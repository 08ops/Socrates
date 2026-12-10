import type { DragEvent } from 'react'

/** Marks a drag as something that can be dropped into notes (the reader opens the Notes tab for it). */
export const NOTE_DRAG = 'application/x-socrates-note'

/** Start dragging `html` toward the notes; the editor inserts it where it's dropped. */
export function dragToNotes(e: DragEvent, html: string, text: string) {
  e.dataTransfer.clearData()
  e.dataTransfer.setData('text/html', html)
  e.dataTransfer.setData('text/plain', text)
  e.dataTransfer.setData(NOTE_DRAG, '1')
  e.dataTransfer.effectAllowed = 'copy'
}
