/** Phone-sized screens, where the reader's side panels open over the page instead of beside it. */
import { useSyncExternalStore } from 'react'

const query = window.matchMedia('(max-width: 767px)')

function subscribe(listener: () => void) {
  query.addEventListener('change', listener)
  return () => query.removeEventListener('change', listener)
}

export const isNarrow = () => query.matches
export const useNarrow = () => useSyncExternalStore(subscribe, isNarrow)
