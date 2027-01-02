/**
 * The reader's preferences. The reader remembers them as you use it, and Settings > Reading changes them.
 * All are saved on this computer.
 */
import type { HighlightColor, SummaryStyle } from './api'
import { HIGHLIGHT_COLORS } from './highlights'

export const ZOOMS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5]
export const PANEL_WIDTH = { min: 320, max: 820, default: 440 }

/** How pages are drawn: as they are, warmer, dimmer, or inverted for the dark theme. */
export type PageStyle = 'original' | 'warm' | 'dim' | 'dark'
export const PAGE_STYLES: { id: PageStyle; label: string }[] = [
  { id: 'original', label: 'Original' },
  { id: 'warm', label: 'Warm' },
  { id: 'dim', label: 'Dimmed' },
  { id: 'dark', label: 'Dark' },
]

/** How reading activity is shown on the library and folder pages. */
export type ActivityView = 'chart' | 'calendar'
export const ACTIVITY_VIEWS: { id: ActivityView; label: string }[] = [
  { id: 'chart', label: 'Chart' },
  { id: 'calendar', label: 'Calendar' },
]

/** How a folder lists its books: in reading order, or most recently opened first. */
export type FolderView = 'order' | 'recent'

const KEYS = {
  zoom: 'socrates-zoom',
  outline: 'socrates-outline',
  notePages: 'socrates-note-pages', // where each note read as pages was left
  pages: 'socrates-pages',
  oldInvert: 'socrates-invert', // before page styles: '1' meant dark pages
  panelWidth: 'socrates-panel-width',
  highlightColor: 'socrates-highlight-color',
  summaryStyle: 'socrates-summary-style',
  activityView: 'socrates-activity-view',
  folderView: 'socrates-folder-view',
  questionMarks: 'socrates-question-marks',
  figureMarks: 'socrates-figure-marks',
  tableMarks: 'socrates-table-marks',
}

function get(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
function set(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* storage blocked: the choice lasts until the page closes */
  }
}

/** [[note id, page], …] */
function notePages(): [number, number][] {
  try {
    const pairs = JSON.parse(get(KEYS.notePages) ?? '[]')
    return Array.isArray(pairs) ? pairs : []
  } catch {
    return []
  }
}

export const reading = {
  zoom: () => {
    const z = Number(get(KEYS.zoom))
    return ZOOMS.includes(z) ? z : 1
  },
  setZoom: (z: number) => set(KEYS.zoom, String(z)),

  outline: () => get(KEYS.outline) !== '0',
  setOutline: (on: boolean) => set(KEYS.outline, on ? '1' : '0'),

  /** The page a note read as pages was left at (a book's is kept with the book). */
  notePage: (id: number): number => notePages().find(([n]) => n === id)?.[1] || 1,
  // The most recent last; the last 200 notes are remembered.
  setNotePage: (id: number, page: number) => set(KEYS.notePages, JSON.stringify([...notePages().filter(([n]) => n !== id), [id, page]].slice(-200))),

  pages: (): PageStyle => {
    const v = get(KEYS.pages)
    if (PAGE_STYLES.some((p) => p.id === v)) return v as PageStyle
    return get(KEYS.oldInvert) === '1' ? 'dark' : 'original'
  },
  setPages: (p: PageStyle) => set(KEYS.pages, p),

  panelWidth: () => {
    const w = Number(get(KEYS.panelWidth))
    return w >= PANEL_WIDTH.min && w <= PANEL_WIDTH.max ? w : PANEL_WIDTH.default
  },
  setPanelWidth: (w: number) => set(KEYS.panelWidth, String(Math.round(w))),

  highlightColor: (): HighlightColor => {
    const c = get(KEYS.highlightColor)
    return HIGHLIGHT_COLORS.some((x) => x.id === c) ? (c as HighlightColor) : 'yellow'
  },
  setHighlightColor: (c: HighlightColor) => set(KEYS.highlightColor, c),

  summaryStyle: (): SummaryStyle => {
    const s = get(KEYS.summaryStyle)
    return s === 'detailed' || s === 'keypoints' ? s : 'brief'
  },
  setSummaryStyle: (s: SummaryStyle) => set(KEYS.summaryStyle, s),

  activityView: (): ActivityView => {
    const v = get(KEYS.activityView)
    return ACTIVITY_VIEWS.some((x) => x.id === v) ? (v as ActivityView) : 'chart'
  },
  setActivityView: (v: ActivityView) => set(KEYS.activityView, v),
  /** A folder's books in reading order, or most recently opened first. */
  folderView: (): FolderView => (get(KEYS.folderView) === 'recent' ? 'recent' : 'order'),
  setFolderView: (v: FolderView) => set(KEYS.folderView, v),

  /** A mark beside each question printed in a book, to save it to study, put it in notes or have it solved. */
  questionMarks: () => get(KEYS.questionMarks) !== '0',
  setQuestionMarks: (on: boolean) => set(KEYS.questionMarks, on ? '1' : '0'),
  /** A mark beside each picture, diagram and chart in a book, to put it in notes, ask about it or highlight it. */
  figureMarks: () => get(KEYS.figureMarks) !== '0',
  setFigureMarks: (on: boolean) => set(KEYS.figureMarks, on ? '1' : '0'),
  /** A mark beside each table in a book, to highlight it, ask about it, or put it in notes as a table. */
  tableMarks: () => get(KEYS.tableMarks) !== '0',
  setTableMarks: (on: boolean) => set(KEYS.tableMarks, on ? '1' : '0'),

  /** Back to how Socrates started out. */
  reset: () => {
    for (const k of Object.values(KEYS)) {
      try {
        localStorage.removeItem(k)
      } catch {
        /* ignore */
      }
    }
  },
}
