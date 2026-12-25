import { Loader2 } from 'lucide-react'
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type Ref,
} from 'react'
import { Document, Page, pdfjs } from 'react-pdf'
import 'react-pdf/dist/Page/AnnotationLayer.css'
import 'react-pdf/dist/Page/TextLayer.css'
import type { Highlight } from '../lib/api'
import { fetchFile } from '../lib/transport'
import { colorCss, toPageRects } from '../lib/highlights'

// The legacy worker carries polyfills (e.g. Uint8Array.prototype.toHex), so PDFs open in
// browsers that are a few versions old too. It speaks the same protocol as the main build.
pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/legacy/build/pdf.worker.min.mjs', import.meta.url).toString()

export interface PdfViewerHandle {
  scrollToPage: (page: number, smooth?: boolean) => void
}

/** Positions are in "content coordinates": relative to the scrolling content, so overlays scroll with the page. */
export interface SelectionInfo {
  text: string
  page: number
  x: number
  y: number
  bottom: number
  rects: number[][] // the selection on its page, as fractions (for highlighting)
}

/** Where a clicked highlight sits, in content coordinates. */
export interface HighlightHit {
  highlight: Highlight
  x: number
  y: number
  bottom: number
}

export interface SnipRegion {
  page: number
  x0: number
  y0: number
  x1: number
  y1: number
  box: { left: number; top: number; width: number; height: number }
}

interface Draft {
  page: number
  sx: number
  sy: number
  ex: number
  ey: number
}

const PAGE_GAP = 16
const MAX_BASE_WIDTH = 900

export default function PdfViewer({
  ref,
  url,
  initialPage,
  zoom,
  snipMode,
  onPageChange,
  onLoaded,
  onSelection,
  onSnip,
  findPicture,
  highlights = [],
  onHighlightClick,
  children,
}: {
  ref?: Ref<PdfViewerHandle>
  url: string
  initialPage: number
  zoom: number
  snipMode: boolean
  onPageChange: (page: number) => void
  onLoaded?: (numPages: number) => void
  onSelection: (sel: SelectionInfo | null) => void
  onSnip: (region: SnipRegion) => void
  /** In snip mode, the picture at a clicked point of a page (fractions of it), to snip it whole. */
  findPicture?: (page: number, x: number, y: number) => Promise<number[] | null>
  highlights?: Highlight[]
  onHighlightClick?: (hit: HighlightHit | null) => void
  children?: ReactNode
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const slots = useRef<(HTMLDivElement | null)[]>([])
  const [numPages, setNumPages] = useState(0)
  const [baseRatio, setBaseRatio] = useState(1.294) // A4/Letter-ish until the first page loads
  const [ratios, setRatios] = useState<Record<number, number>>({})
  const [containerWidth, setContainerWidth] = useState(800)
  const [visible, setVisible] = useState<Set<number>>(new Set([1, 2, 3]))
  const [draft, setDraft] = useState<Draft | null>(null)
  const currentPage = useRef(initialPage)
  const didInitialScroll = useRef(false)

  const width = Math.max(200, Math.round(Math.min(containerWidth - 48, MAX_BASE_WIDTH) * zoom))
  // The book is fetched here (disguised on the way, see lib/transport) and handed to pdf.js as bytes:
  // given a URL, pdf.js would fetch a recognisable PDF, which Edge or a download manager can swallow.
  const [file, setFile] = useState<{ url: string; data: Uint8Array } | null>(null)
  const [loadError, setLoadError] = useState<{ url: string; message: string } | null>(null)
  useEffect(() => {
    const ctrl = new AbortController()
    fetchFile(url, { signal: ctrl.signal })
      .then((data) => setFile({ url, data }))
      .catch((e: Error) => {
        if (e.name !== 'AbortError') setLoadError({ url, message: e.message })
      })
    return () => ctrl.abort()
  }, [url])
  const pdf = useMemo(() => (file?.url === url ? { data: file.data } : null), [file, url])
  const highlightsByPage = useMemo(() => {
    const m = new Map<number, Highlight[]>()
    for (const h of highlights) m.set(h.page, [...(m.get(h.page) ?? []), h])
    return m
  }, [highlights])

  // Track the available width.
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const ro = new ResizeObserver(([entry]) => setContainerWidth(entry.contentRect.width))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const scrollToPage = useCallback((page: number, smooth = false) => {
    const el = slots.current[page - 1]
    const sc = scroller.current
    if (!el || !sc) return
    sc.scrollTo({ top: (content.current?.offsetTop ?? 0) + el.offsetTop - 12, behavior: smooth ? 'smooth' : 'auto' })
  }, [])

  useImperativeHandle(ref, () => ({ scrollToPage }), [scrollToPage])

  // Render only pages close to the viewport.
  useEffect(() => {
    if (!numPages || !scroller.current) return
    const io = new IntersectionObserver(
      (entries) => {
        setVisible((prev) => {
          const next = new Set(prev)
          for (const e of entries) {
            const n = Number((e.target as HTMLElement).dataset.page)
            if (e.isIntersecting) next.add(n)
            else next.delete(n)
          }
          return next
        })
      },
      { root: scroller.current, rootMargin: '1200px 0px' },
    )
    slots.current.slice(0, numPages).forEach((el) => el && io.observe(el))
    return () => io.disconnect()
  }, [numPages])

  // Jump to the remembered page once the layout exists.
  useLayoutEffect(() => {
    if (numPages && !didInitialScroll.current) {
      didInitialScroll.current = true
      scrollToPage(Math.min(initialPage, numPages))
    }
  }, [numPages, initialPage, scrollToPage])

  // Keep the current page in view when zooming.
  const prevWidth = useRef(width)
  useLayoutEffect(() => {
    if (prevWidth.current !== width && numPages) scrollToPage(currentPage.current)
    prevWidth.current = width
  }, [width, numPages, scrollToPage])

  // Work out which page is being read.
  const onScroll = useCallback(() => {
    const sc = scroller.current
    if (!sc) return
    const probe = sc.scrollTop + sc.clientHeight * 0.3 - (content.current?.offsetTop ?? 0)
    let lo = 0
    let hi = numPages - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      const el = slots.current[mid]
      if (el && el.offsetTop <= probe) lo = mid
      else hi = mid - 1
    }
    const page = lo + 1
    if (page !== currentPage.current) {
      currentPage.current = page
      onPageChange(page)
    }
  }, [numPages, onPageChange])

  // ---- clicking on a saved highlight (the highlights themselves let clicks through, so text stays selectable)
  const hitHighlight = useCallback(
    (pt: { x: number; y: number }) => {
      if (!onHighlightClick || !content.current) return
      const pageEl = document.elementFromPoint(pt.x, pt.y)?.closest<HTMLElement>('[data-page]')
      const page = Number(pageEl?.dataset.page)
      const r = pageEl?.getBoundingClientRect()
      if (!pageEl || !r || !content.current.contains(pageEl)) return onHighlightClick(null)
      const fx = (pt.x - r.left) / r.width
      const fy = (pt.y - r.top) / r.height
      const pad = 0.004
      const h = highlightsByPage.get(page)?.find((x) => x.rects.some(([x0, y0, x1, y1]) => fx >= x0 - pad && fx <= x1 + pad && fy >= y0 - pad && fy <= y1 + pad))
      if (!h) return onHighlightClick(null)
      const base = content.current.getBoundingClientRect()
      const first = h.rects[0]
      const last = h.rects[h.rects.length - 1]
      onHighlightClick({
        highlight: h,
        x: pt.x - base.left,
        y: r.top + first[1] * r.height - base.top,
        bottom: r.top + last[3] * r.height - base.top,
      })
    },
    [highlightsByPage, onHighlightClick],
  )

  // ---- text selection -> floating toolbar
  const reportSelection = useCallback(
    (pt?: { x: number; y: number }) => {
      if (snipMode) return
      const sel = window.getSelection()
      const text = sel?.toString().replace(/\s+/g, ' ').trim() ?? ''
      if (!sel || !text || sel.rangeCount === 0 || !content.current) {
        onSelection(null)
        if (pt) hitHighlight(pt)
        return
      }
      const anchor = sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode?.parentElement
      const pageEl = anchor?.closest<HTMLElement>('[data-page]')
      if (!pageEl || !content.current.contains(pageEl)) return
      onHighlightClick?.(null)
      const range = sel.getRangeAt(0)
      const rect = range.getBoundingClientRect()
      const base = content.current.getBoundingClientRect()
      onSelection({
        text,
        page: Number(pageEl.dataset.page),
        x: rect.left + rect.width / 2 - base.left,
        y: rect.top - base.top,
        bottom: rect.bottom - base.top,
        rects: toPageRects(range.getClientRects(), pageEl.getBoundingClientRect()),
      })
    },
    [onSelection, snipMode, hitHighlight, onHighlightClick],
  )

  useEffect(() => {
    const onChange = () => {
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed) onSelection(null)
    }
    document.addEventListener('selectionchange', onChange)
    return () => document.removeEventListener('selectionchange', onChange)
  }, [onSelection])

  // ---- snip drawing
  useEffect(() => {
    if (!snipMode) setDraft(null)
    else window.getSelection()?.removeAllRanges()
  }, [snipMode])

  const pointIn = (e: ReactPointerEvent, el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    return { x: Math.max(0, Math.min(r.width, e.clientX - r.left)), y: Math.max(0, Math.min(r.height, e.clientY - r.top)) }
  }

  const startSnip = (e: ReactPointerEvent<HTMLDivElement>, page: number) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    const p = pointIn(e, e.currentTarget)
    setDraft({ page, sx: p.x, sy: p.y, ex: p.x, ey: p.y })
  }
  const moveSnip = (e: ReactPointerEvent<HTMLDivElement>, page: number) => {
    if (!draft || draft.page !== page || !e.currentTarget.hasPointerCapture(e.pointerId)) return
    const p = pointIn(e, e.currentTarget)
    setDraft({ ...draft, ex: p.x, ey: p.y })
  }
  const endSnip = (e: ReactPointerEvent<HTMLDivElement>, page: number) => {
    if (!draft || draft.page !== page) return
    e.currentTarget.releasePointerCapture(e.pointerId)
    const r = e.currentTarget.getBoundingClientRect()
    const left = Math.min(draft.sx, draft.ex)
    const top = Math.min(draft.sy, draft.ey)
    const w = Math.abs(draft.ex - draft.sx)
    const h = Math.abs(draft.ey - draft.sy)
    const slot = slots.current[page - 1]!
    if (w < 8 || h < 8) {
      setDraft(null)
      // A click: the picture there, whole.
      findPicture?.(page, draft.ex / r.width, draft.ey / r.height).then((b) => {
        if (!b) return
        const [x0, y0, x1, y1] = b
        onSnip({
          page,
          x0,
          y0,
          x1,
          y1,
          box: { left: slot.offsetLeft + x0 * r.width, top: slot.offsetTop + y0 * r.height, width: (x1 - x0) * r.width, height: (y1 - y0) * r.height },
        })
      })
      return
    }
    onSnip({
      page,
      x0: left / r.width,
      y0: top / r.height,
      x1: (left + w) / r.width,
      y1: (top + h) / r.height,
      box: { left: slot.offsetLeft + left, top: slot.offsetTop + top, width: w, height: h },
    })
  }

  return (
    <div ref={scroller} onScroll={onScroll} className={`relative h-full overflow-auto bg-pdfbg ${snipMode ? 'snip-mode' : ''}`}>
      {loadError?.url === url ? (
        <div className="p-10 text-center text-danger">This book could not be opened: {loadError.message}</div>
      ) : !pdf ? (
        <div className="flex h-full items-center justify-center gap-2 pt-40 text-muted">
          <Loader2 className="animate-spin" size={18} /> Opening book…
        </div>
      ) : (
      <Document
        file={pdf}
        onLoadSuccess={async (pdf) => {
          setNumPages(pdf.numPages)
          onLoaded?.(pdf.numPages)
          const first = await pdf.getPage(1)
          const vp = first.getViewport({ scale: 1 })
          setBaseRatio(vp.height / vp.width)
        }}
        onItemClick={({ pageNumber }) => scrollToPage(pageNumber, true)}
        loading={
          <div className="flex h-full items-center justify-center gap-2 pt-40 text-muted">
            <Loader2 className="animate-spin" size={18} /> Opening book…
          </div>
        }
        error={<div className="p-10 text-center text-danger">This PDF could not be displayed.</div>}
      >
        <div
          ref={content}
          className="relative px-6 py-3"
          style={{ minWidth: width + 48 }}
          onMouseUp={(e) => {
            const pt = { x: e.clientX, y: e.clientY }
            setTimeout(() => reportSelection(pt), 0)
          }}
        >
          {Array.from({ length: numPages }, (_, i) => {
            const n = i + 1
            const height = Math.round(width * (ratios[n] ?? baseRatio))
            return (
              <div
                key={n}
                ref={(el) => {
                  slots.current[i] = el
                }}
                data-page={n}
                className="pdf-page relative mx-auto bg-white shadow-[0_1px_4px_rgba(0,0,0,0.18)]"
                style={{ width, height, marginBottom: PAGE_GAP }}
              >
                {visible.has(n) ? (
                  <Page
                    pageNumber={n}
                    width={width}
                    loading={null}
                    onLoadSuccess={(p) => {
                      const r = p.originalHeight / p.originalWidth
                      setRatios((rs) => (rs[n] && Math.abs(rs[n] - r) < 0.001 ? rs : { ...rs, [n]: r }))
                    }}
                  />
                ) : (
                  <div className="flex h-full items-center justify-center text-sm text-neutral-400">{n}</div>
                )}
                {visible.has(n) && highlightsByPage.has(n) && (
                  <div className="pdf-highlight-layer pointer-events-none absolute inset-0 z-[1]">
                    {highlightsByPage.get(n)!.flatMap((h) =>
                      h.rects.map(([x0, y0, x1, y1], i) => (
                        <div
                          key={`${h.id}-${i}`}
                          className="pdf-highlight absolute rounded-[2px]"
                          style={{
                            left: `${x0 * 100}%`,
                            top: `${y0 * 100}%`,
                            width: `${(x1 - x0) * 100}%`,
                            height: `${(y1 - y0) * 100}%`,
                            // A picture gets a frame and a light wash, so it can still be seen.
                            ...(h.kind === 'area'
                              ? { boxShadow: `inset 0 0 0 3px ${colorCss(h.color)}`, background: `${colorCss(h.color)}26` }
                              : { background: colorCss(h.color) }),
                          }}
                        />
                      )),
                    )}
                  </div>
                )}
                {snipMode && (
                  <div
                    className="absolute inset-0 z-10 cursor-crosshair touch-none"
                    onPointerDown={(e) => startSnip(e, n)}
                    onPointerMove={(e) => moveSnip(e, n)}
                    onPointerUp={(e) => endSnip(e, n)}
                  >
                    {draft?.page === n && (
                      <div
                        className="absolute border-2 border-dashed border-accent bg-accent/10"
                        style={{
                          left: Math.min(draft.sx, draft.ex),
                          top: Math.min(draft.sy, draft.ey),
                          width: Math.abs(draft.ex - draft.sx),
                          height: Math.abs(draft.ey - draft.sy),
                        }}
                      />
                    )}
                  </div>
                )}
              </div>
            )
          })}
          {children}
        </div>
      </Document>
      )}
    </div>
  )
}
