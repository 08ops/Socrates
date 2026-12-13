import { createContext } from 'react'

/** The space in the top bar, between the tabs and the buttons, where a page can put its search box. */
export const HeaderSlot = createContext<HTMLElement | null>(null)
