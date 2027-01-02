import { ArrowLeft, ArrowRight, CircleHelp, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { endGuide, startGuide, useGuidePage, useRunningGuide, type GuideStep, type RunningGuide } from '../lib/guide'

type Box = { x: number; y: number; w: number; h: number }
type Side = 'bottom' | 'top' | 'right' | 'left' | 'inside' | null

const PAD = 6 // the lit area around what's pointed at
const GAP = 84 // between the lit area and the card: the arrow's room
const EDGE = 12 // the card keeps this far from the window's edges
const DIM = 'rgb(18 14 10 / 0.6)'
const INK = '#fffaf0' // the arrow and the lit area's edge, warm white on the dim

/** The page guide on screen, if one is open (lib/guide.ts). */
export default function Guide() {
  const g = useRunningGuide()
  return g ? <GuideOverlay key={g.run} guide={g} /> : null
}

/** The ? button: the page's guide again. Only on pages that have one. */
export function GuideButton({ className = 'btn-icon', size = 17 }: { className?: string; size?: number }) {
  const page = useGuidePage()
  if (!page) return null
  return (
    <button className={className} data-guide="help" onClick={() => startGuide(page)} title="Show me around">
      <CircleHelp size={size} />
    </button>
  )
}

function shown(el: Element, onScreen?: boolean) {
  const r = el.getBoundingClientRect()
  if (r.width < 2 || r.height < 2 || getComputedStyle(el).visibility === 'hidden') return false
  return !onScreen || (r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth)
}

/** What a step points at: the first of its data-guide names on screen. */
function find(target: GuideStep['target'], onScreen?: boolean): Element | null {
  if (typeof target === 'function') return target()
  for (const name of target.split(' '))
    for (const el of document.querySelectorAll(`[data-guide~="${name}"]`)) if (shown(el, onScreen)) return el
  return null
}

/**
 * The steps that can be shown: what they point at is on the page, comes with the hands-on step before them, or is
 * found as the step opens (a line of the book's text, once its pages are drawn). A hands-on step that's already done
 * (the Notes tab already open) is left out.
 */
function available(steps: GuideStep[]) {
  const out: GuideStep[] = []
  for (const s of steps) {
    if (s.until && find(s.until)) continue
    const prev = out[out.length - 1]
    if (typeof s.target === 'function' || find(s.target, s.onScreen) || (s.follows && prev?.until)) out.push(s)
  }
  return out
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(Math.max(lo, hi), v))

/**
 * Where the card goes: beside the lit area (below first) with room for the arrow, else right beside it (a phone),
 * else inside it when it's most of the window.
 */
function placeCard(lit: Box | null, w: number, h: number, vw: number, vh: number): { x: number; y: number; side: Side } {
  if (!lit) return { x: (vw - w) / 2, y: (vh - h) / 2, side: null }
  const cx = clamp(lit.x + lit.w / 2 - w / 2, EDGE, vw - w - EDGE)
  const cy = clamp(lit.y + lit.h / 2 - h / 2, EDGE, vh - h - EDGE)
  for (const gap of [GAP, 14]) {
    if (lit.y + lit.h + gap + h <= vh - EDGE) return { x: cx, y: lit.y + lit.h + gap, side: 'bottom' }
    if (lit.y - gap - h >= EDGE) return { x: cx, y: lit.y - gap - h, side: 'top' }
    if (lit.x + lit.w + gap + w <= vw - EDGE) return { x: lit.x + lit.w + gap, y: cy, side: 'right' }
    if (lit.x - gap - w >= EDGE) return { x: lit.x - gap - w, y: cy, side: 'left' }
  }
  return { x: cx, y: clamp(lit.y + lit.h - h - 24, EDGE, vh - h - EDGE), side: 'inside' }
}

/** A curved arrow from the card's side facing the lit area to the lit area's edge, with its head. */
function arrowPath(lit: Box, c: Box, side: Side) {
  const tx = lit.x + lit.w / 2
  const ty = lit.y + lit.h / 2
  let s: [number, number]
  let e: [number, number]
  // It leaves the card a little to one side (towards the card's middle) and sweeps in: at the middle of something
  // small, at the nearest part of something wide.
  if (side === 'bottom' || side === 'top') {
    const lean = tx > c.x + c.w / 2 ? -44 : 44
    const sx = clamp(tx + lean, c.x + 28, c.x + c.w - 28)
    const ex = clamp(lit.w < 240 ? tx : sx - lean, lit.x + 10, lit.x + lit.w - 10)
    s = [sx, side === 'bottom' ? c.y - 8 : c.y + c.h + 8]
    e = [ex, side === 'bottom' ? lit.y + lit.h + 7 : lit.y - 7]
  } else if (side === 'right' || side === 'left') {
    const lean = ty > c.y + c.h / 2 ? -28 : 28
    const sy = clamp(ty + lean, c.y + 24, c.y + c.h - 24)
    const ey = clamp(lit.h < 160 ? ty : sy - lean, lit.y + 10, lit.y + lit.h - 10)
    s = [side === 'right' ? c.x - 8 : c.x + c.w + 8, sy]
    e = [side === 'right' ? lit.x + lit.w + 7 : lit.x - 7, ey]
  } else return null
  const dx = e[0] - s[0]
  const dy = e[1] - s[1]
  const len = Math.hypot(dx, dy)
  if (len < 20) return null
  // Bowed to one side, like an arrow drawn by hand.
  const bend = len * 0.22 * Math.sign(dx || 1) * (side === 'bottom' || side === 'left' ? 1 : -1)
  const c1: [number, number] = [(s[0] + e[0]) / 2 - (dy / len) * bend, (s[1] + e[1]) / 2 + (dx / len) * bend]
  const tl = Math.hypot(e[0] - c1[0], e[1] - c1[1]) || 1
  const ux = (e[0] - c1[0]) / tl
  const uy = (e[1] - c1[1]) / tl
  const wing = (a: number): [number, number] => [e[0] - 11 * (ux * Math.cos(a) - uy * Math.sin(a)), e[1] - 11 * (ux * Math.sin(a) + uy * Math.cos(a))]
  const [h1, h2] = [wing(0.5), wing(-0.5)]
  return {
    d: `M${s[0]},${s[1]} Q${c1[0]},${c1[1]} ${e[0]},${e[1]}`,
    head: `M${h1[0]},${h1[1]} L${e[0]},${e[1]} L${h2[0]},${h2[1]}`,
  }
}

function GuideOverlay({ guide }: { guide: RunningGuide }) {
  const [steps] = useState(() => available(guide.steps))
  const [i, setI] = useState(0)
  const dir = useRef(1)
  const did = useRef(false) // the hands-on step just before was done
  const [el, setEl] = useState<Element | null>(null)
  const [box, setBox] = useState<Box | null>(null)
  const [size, setSize] = useState({ w: 320, h: 180 })
  const [vp, setVp] = useState({ w: innerWidth, h: innerHeight })
  const [glide, setGlide] = useState(false)
  const card = useRef<HTMLElement>(null)
  const nextButton = useRef<HTMLButtonElement>(null)

  const step = steps[i] as GuideStep | undefined
  const handsOn = !!(step?.until || step?.untilGone)
  const last = i === steps.length - 1

  const next = useCallback((done = false) => {
    did.current = done
    dir.current = 1
    setEl(null)
    setI((k) => k + 1)
  }, [])
  const back = useCallback(() => {
    did.current = false
    dir.current = -1
    setEl(null)
    setI((k) => k - 1)
  }, [])
  // Past a step that can't be shown, the way the reader was going (forward again from the first).
  const skip = useCallback(() => {
    setEl(null)
    setI((k) => {
      if (k + dir.current >= 0) return k + dir.current
      dir.current = 1
      return k + 1
    })
  }, [])

  // Find what the step points at (a moment for it to appear), and bring it into view.
  useEffect(() => {
    if (i >= steps.length) return endGuide()
    const s = steps[i]
    if (s.follows && !did.current && !find(s.target, s.onScreen)) return skip()
    let tries = 0
    let glideTimer = 0
    const look = () => {
      const found = find(s.target, s.onScreen)
      if (!found) return ++tries > 10 ? (window.clearInterval(timer), skip()) : undefined
      window.clearInterval(timer)
      const r = found.getBoundingClientRect()
      if (r.height < innerHeight * 0.8 && (r.top < 56 || r.bottom > innerHeight - 56)) found.scrollIntoView({ block: 'center', behavior: 'smooth' })
      setGlide(true)
      glideTimer = window.setTimeout(() => setGlide(false), 420)
      setEl(found)
    }
    const timer = window.setInterval(look, 100)
    look()
    return () => {
      window.clearInterval(timer)
      window.clearTimeout(glideTimer)
    }
  }, [i, steps, skip])

  // Follow it as the page moves (scrolling, the panel resizing), and notice when a hands-on step is done.
  useEffect(() => {
    if (!el || !step) return
    let raf = 0
    let gone = 0
    let seen = ''
    const tick = () => {
      if (step.until && find(step.until)) return next(true)
      if (!el.isConnected || !shown(el)) {
        if (step.untilGone) return next()
        const again = find(step.target)
        if (again) return setEl(again)
        if (++gone > 40) return skip()
      } else {
        gone = 0
        const r = el.getBoundingClientRect()
        const c = card.current
        const key = [r.x, r.y, r.width, r.height, c?.offsetWidth, c?.offsetHeight, innerWidth, innerHeight].map((n) => Math.round(n ?? 0)).join()
        if (key !== seen) {
          seen = key
          setBox({ x: r.x, y: r.y, w: r.width, h: r.height })
          if (c) setSize({ w: c.offsetWidth, h: c.offsetHeight })
          setVp({ w: innerWidth, h: innerHeight })
        }
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [el, step, next, skip])

  // The keyboard: Esc closes, the arrows move between steps. Outside hands-on steps the page underneath (the
  // reader's shortcuts) doesn't see it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        e.preventDefault()
        return endGuide()
      }
      if (handsOn) return
      const inCard = e.target instanceof Node && card.current?.contains(e.target)
      if (e.key === 'ArrowRight') next()
      else if (e.key === 'ArrowLeft' && i > 0) back()
      else if (inCard) return
      e.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [handsOn, i, next, back])

  // Going to another page ends it.
  useEffect(() => {
    window.addEventListener('hashchange', endGuide)
    return () => window.removeEventListener('hashchange', endGuide)
  }, [])

  useEffect(() => {
    if (el && !handsOn) nextButton.current?.focus({ preventScroll: true })
  }, [el, handsOn])

  if (!step) return null
  const lit = box && { x: box.x - PAD, y: box.y - PAD, w: box.w + 2 * PAD, h: box.h + 2 * PAD }
  const at = placeCard(lit, size.w, size.h, vp.w, vp.h)
  const arrow = lit && el ? arrowPath(lit, { x: at.x, y: at.y, w: size.w, h: size.h }, at.side) : null
  const move = glide ? 'transition-[left,top,width,height] duration-300 ease-out' : ''

  return (
    <div className="guide-in fixed inset-0 z-[58]" style={{ pointerEvents: 'none' }}>
      {/* Outside hands-on steps, clicks wait for the card. */}
      {!handsOn && <div className="absolute inset-0" style={{ pointerEvents: 'auto' }} onMouseDown={(e) => e.preventDefault()} />}
      {lit ? (
        <div
          className={`fixed rounded-[10px] ${move}`}
          style={{ left: lit.x, top: lit.y, width: lit.w, height: lit.h, boxShadow: `0 0 0 200vmax ${DIM}`, outline: `2px solid ${INK}`, outlineOffset: 0 }}
        >
          {handsOn && <span className="guide-pulse absolute inset-0 rounded-[10px]" />}
        </div>
      ) : (
        <div className="fixed inset-0" style={{ background: DIM }} />
      )}
      {arrow && (
        <svg className="fixed inset-0 h-full w-full overflow-visible" aria-hidden>
          <g key={i} fill="none" stroke={INK} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" style={{ filter: 'drop-shadow(0 1px 1.5px rgb(0 0 0 / 0.5))' }}>
            <path d={arrow.d} pathLength={1} className="guide-draw" />
            <path d={arrow.head} className="guide-head" />
          </g>
        </svg>
      )}
      <section
        ref={card}
        aria-labelledby="guide-title"
        className={`fixed w-[min(20rem,calc(100vw-1.5rem))] overflow-hidden rounded-xl border border-line bg-surface shadow-2xl ${glide ? 'transition-[left,top] duration-300 ease-out' : ''}`}
        style={{ left: at.x, top: at.y, opacity: el ? 1 : 0, pointerEvents: 'auto' }}
        // Clicks here leave the page's selection as it is (the bar over it is what a step may be showing).
        onMouseDown={(e) => e.preventDefault()}
      >
        <div className="h-0.5 bg-line">
          <div className="h-full bg-accent transition-[width] duration-300" style={{ width: `${(100 * (i + 1)) / steps.length}%` }} />
        </div>
        <div className="px-4 pt-3 pb-4">
          <div key={i} className="guide-in">
            <div className="flex items-center gap-2">
              <span className="font-serif text-[0.85rem] text-muted italic tabular-nums">
                {i + 1} of {steps.length}
              </span>
              {handsOn && <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[0.6875rem] font-semibold text-accent">Your turn</span>}
              <button className="btn-icon -mr-2 ml-auto h-7 w-7" onClick={endGuide} aria-label="Close the guide" title="Close (Esc)">
                <X size={15} />
              </button>
            </div>
            <h2 id="guide-title" className="font-serif text-[1.3rem] leading-snug tracking-tight">
              {step.title}
            </h2>
            <div className="mt-1 text-sm leading-relaxed text-muted">{step.body}</div>
            {step.keys && (
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {step.keys.map((k) => (
                  <kbd key={k} className="rounded border border-line bg-sunken px-1.5 py-0.5 font-mono text-[0.75rem] text-ink shadow-[inset_0_-1px_0_var(--line)]">
                    {k}
                  </kbd>
                ))}
              </div>
            )}
          </div>
          <div className="mt-4 flex items-center justify-end gap-2">
            {i > 0 && (
              <button className="btn py-1" onClick={back}>
                <ArrowLeft size={14} /> Back
              </button>
            )}
            <button ref={nextButton} className={`${handsOn ? 'btn' : 'btn-primary'} py-1`} onClick={() => (last ? endGuide() : next())}>
              {last ? 'Done' : 'Next'} {!last && <ArrowRight size={14} />}
            </button>
          </div>
        </div>
      </section>
    </div>
  )
}
