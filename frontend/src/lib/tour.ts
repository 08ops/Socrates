/**
 * The welcome tour (components/Tour.tsx). It opens by itself the first time Socrates starts, until it is finished
 * or skipped (settings.app.tour_done), and from Settings any time after.
 */
import { useSyncExternalStore } from 'react'

export const TOUR_STEPS = ['welcome', 'library', 'reading', 'study', 'ai', 'gemini'] as const
export type TourStep = (typeof TOUR_STEPS)[number]

let current: TourStep | null = null
const listeners = new Set<() => void>()

function show(step: TourStep | null) {
  current = step
  listeners.forEach((l) => l())
}

export const openTour = (step: TourStep = 'welcome') => show(step)
export const closeTour = () => show(null)

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The step on screen, or null when the tour is closed. */
export const useTourStep = () => useSyncExternalStore(subscribe, () => current)
