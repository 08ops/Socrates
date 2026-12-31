/**
 * Where updates stand, shared by the Settings page and the dot on the gear icon. The first look lets the
 * server check GitHub (when automatic updates are on); while a check or a download runs, this follows along.
 */
import { useSyncExternalStore } from 'react'
import { api, ON_PHONE, type UpdateStatus } from './api'

let current: UpdateStatus | null = null
let started = false
let timer: number | undefined
const listeners = new Set<() => void>()

function show(s: UpdateStatus) {
  current = s
  listeners.forEach((l) => l())
  window.clearTimeout(timer)
  if (s.checking || s.download.running) timer = window.setTimeout(refreshUpdates, 1500)
}

export const refreshUpdates = () =>
  api
    .updates()
    .then(show)
    .catch(() => undefined)
export const checkForUpdates = () => api.checkUpdates().then(show)
export const downloadUpdate = () => api.downloadUpdate().then(show)

/** Close Socrates, install the downloaded update and reopen it (desktop app only). Resolves to a problem, or null. */
export async function installUpdate(): Promise<string | null> {
  const install = window.pywebview?.api?.install_update
  if (!install) return 'Updates install from the Socrates desktop app.'
  return (await install()) ?? null
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (!started && !ON_PHONE) {
    // a phone isn't where Socrates is updated
    started = true
    refreshUpdates()
  }
  return () => listeners.delete(listener)
}

export const useUpdates = () => useSyncExternalStore(subscribe, () => current)
