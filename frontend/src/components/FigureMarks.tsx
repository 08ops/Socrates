import { Image as ImageIcon } from 'lucide-react'
import { useEffect, useState, type MouseEvent, type ReactNode } from 'react'
import type { PageFigure } from '../lib/api'

/** A clicked mark: its figure, the page's others, and where the figure is in the viewer's content coordinates. */
export interface FigureHit<T extends PageFigure = PageFigure> {
  page: number
  figure: T
  all: T[]
  box: { left: number; top: number; width: number; height: number }
}

/**
 * A mark beside each picture, diagram and chart on a page; clicking one takes the figure whole. Tables are marked
 * the same way, with their own icon (`icon`, `name`, `guide`: the page guide's name for the mark).
 */
export default function FigureMarks<T extends PageFigure = PageFigure>({
  page,
  load,
  onOpen,
  icon = <ImageIcon size={11} strokeWidth={2.4} />,
  name = 'Picture',
  guide = 'figure-mark',
}: {
  page: number
  load: (page: number) => Promise<T[]>
  onOpen: (hit: FigureHit<T>) => void
  icon?: ReactNode
  name?: string
  guide?: string
}) {
  const [found, setFound] = useState<T[]>([])
  const [hover, setHover] = useState<number | null>(null)
  useEffect(() => {
    let live = true
    load(page)
      .then((fs) => live && setFound(fs))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [page, load])

  if (!found.length) return null

  const click = (e: MouseEvent<HTMLButtonElement>, f: T) => {
    e.stopPropagation()
    const slot = e.currentTarget.closest<HTMLElement>('[data-page]')
    if (!slot) return
    const [x0, y0, x1, y1] = f.box
    onOpen({
      page,
      figure: f,
      all: found,
      box: {
        left: slot.offsetLeft + x0 * slot.offsetWidth,
        top: slot.offsetTop + y0 * slot.offsetHeight,
        width: (x1 - x0) * slot.offsetWidth,
        height: (y1 - y0) * slot.offsetHeight,
      },
    })
  }

  const shown = hover !== null ? found[hover] : null
  return (
    <div className="pointer-events-none absolute inset-0 z-[4]">
      {shown && (
        <div
          className="absolute rounded-[3px] bg-ribbon/[0.06] ring-1 ring-ribbon/45"
          style={{
            left: `${shown.box[0] * 100}%`,
            top: `${shown.box[1] * 100}%`,
            width: `${(shown.box[2] - shown.box[0]) * 100}%`,
            height: `${(shown.box[3] - shown.box[1]) * 100}%`,
          }}
        />
      )}
      {found.map((f, i) => (
        <button
          key={i}
          className={`pointer-events-auto absolute grid h-[18px] w-[18px] place-items-center rounded-full bg-surface/90 text-ribbon shadow-sm ring-1 ring-ribbon/60 transition hover:bg-ribbon hover:text-white ${
            hover === i ? 'opacity-100' : 'opacity-60 hover:opacity-100'
          }`}
          style={{ left: `max(2px, calc(${f.box[0] * 100}% - 22px))`, top: `${f.box[1] * 100}%` }}
          onClick={(e) => click(e, f)}
          data-guide={guide}
          onMouseDown={(e) => e.stopPropagation()}
          onMouseUp={(e) => e.stopPropagation()}
          onMouseEnter={() => setHover(i)}
          onMouseLeave={() => setHover(null)}
          title={f.label || f.caption || name}
          aria-label={f.label || name}
        >
          {icon}
        </button>
      ))}
    </div>
  )
}
