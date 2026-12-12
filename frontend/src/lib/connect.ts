/**
 * The Connect Gemini window (components/GeminiConnect.tsx), shown over any page when something needs a
 * Gemini key: a question or summary without one, or with a key Google rejected.
 */
import { useSyncExternalStore } from 'react'

export interface ConnectRequest {
  /** Shown as the window's state, e.g. "Google rejected the saved key". */
  reason?: string
  /** Run once Gemini is connected, e.g. to send the question again. */
  onConnected?: () => void
}

let current: ConnectRequest | null = null
const listeners = new Set<() => void>()

function show(request: ConnectRequest | null) {
  current = request
  listeners.forEach((l) => l())
}

export const openConnect = (request: ConnectRequest = {}) => show(request)
export const closeConnect = () => show(null)

/** The kinds of AI error (sent as `kind` with the error) that a Gemini key fixes. */
export const needsKey = (kind: unknown): kind is 'no_key' | 'bad_key' => kind === 'no_key' || kind === 'bad_key'

export const reasonFor = (kind: 'no_key' | 'bad_key') => (kind === 'bad_key' ? 'Google rejected the saved key' : undefined)

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const useConnect = () => useSyncExternalStore(subscribe, () => current)
