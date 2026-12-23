import type { Book } from './api'

/** Slides that can be added: kept as a PDF made from them, so they read and study like a book. */
export const SLIDE_EXTS = ['.pptx', '.ppsx', '.pptm', '.ppt', '.pps', '.odp']

export const isSlides = (name: string) => SLIDE_EXTS.some((x) => name.toLowerCase().endsWith(x))

/** "Page 12 of 300", or "300 pages" before it's started; slides count in slides. */
export function lengthLabel(b: Pick<Book, 'original_name' | 'page_count' | 'last_page'>) {
  const [one, many] = isSlides(b.original_name) ? ['Slide', 'slides'] : ['Page', 'pages']
  return b.last_page > 1 ? `${one} ${b.last_page} of ${b.page_count}` : `${b.page_count} ${many}`
}
