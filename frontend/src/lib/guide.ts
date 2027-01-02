/**
 * Page guides (components/Guide.tsx): the screen dims around a real part of the page, a curved arrow points at it
 * and a card says how to use it. A page's guide opens by itself the first time someone new visits the page (once
 * the welcome tour is closed), and from the page's ? button any time. Steps (components/guides.tsx) point at
 * elements by their data-guide attribute.
 */
import { useEffect, useSyncExternalStore, type ReactNode } from 'react'
import { useTourStep } from './tour'

export type GuideName = 'library' | 'reader' | 'study' | 'course' | 'notes' | 'plan'
const NAMES: GuideName[] = ['library', 'reader', 'study', 'course', 'notes', 'plan']

export type GuideStep = {
  /** What to point at: data-guide names, the first one on screen (space between alternatives), or a way to find it. */
  target: string | (() => Element | null)
  title: string
  body: ReactNode
  keys?: string[]
  /** Only what's in the window counts (marks on the book's pages: pointing at one means not moving the book). */
  onScreen?: boolean
  /** Hands-on: the page stays usable, and the guide moves on once this data-guide name is on screen. */
  until?: string
  /** Hands-on: the guide moves on once the target goes (the bar over a selection, after a choice). */
  untilGone?: boolean
  /** Only shown after the hands-on step before it was done (what that step brings on screen). */
  follows?: boolean
}

export type RunningGuide = { name: GuideName; steps: GuideStep[]; run: number }

// --------------------------------------------------------------------------- which guides have been seen
const KEY = 'socrates-guides'

function readSeen(): GuideName[] | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as unknown
    return Array.isArray(v) ? (v as GuideName[]) : null
  } catch {
    return null
  }
}

function writeSeen(names: GuideName[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(names))
  } catch {
    /* storage full or off: the guides just open again */
  }
  emit()
}

/**
 * The first time this copy of Socrates runs, decide who's new: someone who hasn't finished the welcome tour gets
 * the guides; someone who has (from before there were guides) has them on the ? buttons only.
 */
export function initGuides(tourDone: boolean) {
  if (readSeen() === null) writeSeen(tourDone ? NAMES : [])
}

/** Every page's guide opens by itself again, the next time the page is visited. */
export const resetGuides = () => writeSeen([])

function markSeen(name: GuideName) {
  const seen = readSeen() ?? []
  if (!seen.includes(name)) writeSeen([...seen, name])
}

// --------------------------------------------------------------------------- the store
let running: RunningGuide | null = null
let page: GuideName | null = null
let version = 0
const steps = new Map<GuideName, GuideStep[]>()
const listeners = new Set<() => void>()

function emit() {
  version++
  listeners.forEach((l) => l())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function startGuide(name: GuideName) {
  const s = steps.get(name)
  if (!s?.length) return
  running = { name, steps: s, run: (running?.run ?? 0) + 1 }
  emit()
}

/** Finished or closed: it doesn't open by itself again. */
export function endGuide() {
  if (!running) return
  markSeen(running.name)
  running = null
  emit()
}

export const useRunningGuide = () => useSyncExternalStore(subscribe, () => running)

/** The guide of the page on screen, for its ? button. */
export const useGuidePage = () => useSyncExternalStore(subscribe, () => page)

/**
 * A page's guide: its steps (kept up to date with the page), the ? button's, and opened by itself the first visit
 * once `ready` (the page's things are on screen).
 */
export function useGuide(name: GuideName, list: GuideStep[], ready = true) {
  useEffect(() => {
    steps.set(name, list)
  })
  useEffect(() => {
    page = name
    emit()
    return () => {
      if (page === name) page = null
      if (running?.name === name) running = null
      emit()
    }
  }, [name])

  const tour = useTourStep()
  const v = useSyncExternalStore(subscribe, () => version)
  useEffect(() => {
    if (!ready || tour || running) return
    const seen = readSeen()
    if (seen === null || seen.includes(name)) return
    // A moment for the page to settle (covers, the book's first pages) before pointing at it.
    const t = window.setTimeout(() => !running && startGuide(name), 700)
    return () => window.clearTimeout(t)
  }, [ready, tour, name, v])
}
