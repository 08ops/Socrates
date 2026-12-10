/**
 * The Privacy Policy, Terms of Use and licences, shown over any page (components/DocViewer.tsx).
 * Opened from Settings > About and from the welcome tour.
 */
import { useSyncExternalStore } from 'react'

export type DocName = 'privacy' | 'terms' | 'license' | 'notices'

let current: DocName | null = null
const listeners = new Set<() => void>()

function show(doc: DocName | null) {
  current = doc
  listeners.forEach((l) => l())
}

export const openDoc = (doc: DocName) => show(doc)
export const closeDoc = () => show(null)

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const useOpenDoc = () => useSyncExternalStore(subscribe, () => current)
