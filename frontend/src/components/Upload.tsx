import { FileUp } from 'lucide-react'

/** Shown while PDFs or slides are dragged over a page (see useBookUpload). */
export function DropOverlay({ where }: { where: string }) {
  return (
    <div className="pointer-events-none fixed inset-3 z-40 flex items-center justify-center rounded-xl border-2 border-dashed border-accent bg-accent-soft/85 backdrop-blur-sm">
      <div className="text-center">
        <FileUp size={32} className="mx-auto mb-2 text-accent" />
        <div className="font-serif text-2xl">Drop to add to {where}</div>
      </div>
    </div>
  )
}
