/**
 * How Socrates looks: theme, accent colour, background tone, text sizes and fonts. Saved on this computer and
 * applied to <html> as classes and CSS variables (see index.css). index.html re-applies the saved look before
 * the page draws, so a reload never flashes the default colours.
 */
import { useSyncExternalStore } from 'react'

export type Theme = 'system' | 'light' | 'dark'
export type Tone = 'warm' | 'sepia' | 'neutral' | 'cool'
export type ContentFont = 'sans' | 'serif' | 'segoe' | 'sitka' | 'verdana'
export type Leading = 'compact' | 'normal' | 'relaxed'

export interface Appearance {
  theme: Theme
  accent: string // a preset's id, or a colour like #1f6f6b
  tone: Tone
  textSize: number // the whole interface, in % (100 = as designed)
  chatSize: number // Socrates' answers, in px at 100%
  notesSize: number // notes, in px at 100%
  font: ContentFont // answers and notes
  leading: Leading
  reduceMotion: boolean
}

export const DEFAULTS: Appearance = {
  theme: 'system',
  accent: 'indigo',
  tone: 'warm',
  textSize: 100,
  chatSize: 14,
  notesSize: 15,
  font: 'sans',
  leading: 'normal',
  reduceMotion: false,
}

/** Each accent in the light theme and the dark theme. Indigo is the colour index.css is designed with. */
export const ACCENTS = [
  { id: 'indigo', label: 'Indigo', light: '#2f4b7c', dark: '#91b2ea' },
  { id: 'blue', label: 'Blue', light: '#1d5fb4', dark: '#8dbdf7' },
  { id: 'teal', label: 'Teal', light: '#1d6b66', dark: '#7dd3c9' },
  { id: 'green', label: 'Green', light: '#2e6a3a', dark: '#97d4a3' },
  { id: 'ochre', label: 'Ochre', light: '#8a5a12', dark: '#efc27c' },
  { id: 'crimson', label: 'Crimson', light: '#9e2a37', dark: '#f2a8b0' },
  { id: 'plum', label: 'Plum', light: '#6a3d80', dark: '#d2abe8' },
  { id: 'graphite', label: 'Graphite', light: '#3f4652', dark: '#c4cad4' },
] as const

export const TONES: { id: Tone; label: string }[] = [
  { id: 'warm', label: 'Warm' },
  { id: 'sepia', label: 'Sepia' },
  { id: 'neutral', label: 'Neutral' },
  { id: 'cool', label: 'Cool' },
]

export const FONTS: { id: ContentFont; label: string; css: string }[] = [
  { id: 'sans', label: 'Instrument Sans', css: 'var(--font-sans)' },
  { id: 'serif', label: 'Newsreader', css: 'var(--font-serif)' },
  { id: 'segoe', label: 'Segoe UI', css: '"Segoe UI", system-ui, sans-serif' },
  { id: 'sitka', label: 'Sitka', css: '"Sitka Text", Georgia, serif' },
  { id: 'verdana', label: 'Verdana', css: 'Verdana, "Segoe UI", sans-serif' },
]

const LEADING: Record<Leading, string> = { compact: '1.45', normal: '', relaxed: '1.95' }

export const TEXT_SIZE = { min: 80, max: 150, step: 5 }
export const CHAT_SIZE = { min: 12, max: 20, step: 1 }
export const NOTES_SIZE = { min: 12, max: 22, step: 1 }

const KEY = 'socrates-appearance'
const BOOT_KEY = 'socrates-boot' // what index.html applies before the page draws

const media = window.matchMedia('(prefers-color-scheme: dark)')

function load(): Appearance {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || 'null')
    if (saved && typeof saved === 'object') return { ...DEFAULTS, ...saved }
    const old = localStorage.getItem('socrates-theme') // the light/dark switch from before the Settings page
    return { ...DEFAULTS, theme: old === 'dark' || old === 'light' ? old : 'system' }
  } catch {
    return { ...DEFAULTS }
  }
}

let current = load()
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((l) => l())
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

export const isDark = (a: Appearance = current) => a.theme === 'dark' || (a.theme === 'system' && media.matches)

export function setAppearance(patch: Partial<Appearance>) {
  current = { ...current, ...patch }
  try {
    localStorage.setItem(KEY, JSON.stringify(current))
  } catch {
    /* storage blocked: still applies until the page closes */
  }
  apply(current)
  notify()
}

export function resetAppearance(keys: (keyof Appearance)[]) {
  setAppearance(Object.fromEntries(keys.map((k) => [k, DEFAULTS[k]])))
}

export const useAppearance = () => useSyncExternalStore(subscribe, () => current)
export const useDark = () => useSyncExternalStore(subscribe, () => isDark())

media.addEventListener('change', () => {
  if (current.theme !== 'system') return
  apply(current)
  notify()
})

// ---- colours

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))

function hexToHsl(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16)
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => v / 255)
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [h * 60, s, l]
}

function hslToHex(h: number, s: number, l: number): string {
  const a = s * Math.min(l, 1 - l)
  const f = (k: number) => {
    const x = (k + h / 30) % 12
    return Math.round(255 * (l - a * Math.max(-1, Math.min(x - 3, 9 - x, 1))))
  }
  return `#${[f(0), f(8), f(4)].map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

function luminance(hex: string) {
  const n = parseInt(hex.slice(1), 16)
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export const isHex = (s: string) => /^#[0-9a-f]{6}$/i.test(s)

/**
 * The colours to use for an accent, or null for the designed default. A custom colour is darkened if needed so
 * text in it stays readable on the page, and gets a lighter partner for the dark theme.
 */
export function accentColors(accent: string): { light: string; dark: string; ink: string } | null {
  const preset = ACCENTS.find((a) => a.id === accent)
  if (preset?.id === 'indigo' || (!preset && !isHex(accent))) return null
  let light: string, dark: string
  if (preset) {
    light = preset.light
    dark = preset.dark
  } else {
    const [h, s, l] = hexToHsl(accent)
    // Dark enough for white text on it and for text in it on the page (contrast of at least 4.5:1).
    let shade = l
    light = hslToHex(h, s, shade)
    while (luminance(light) > 0.17 && shade > 0.05) {
      shade -= 0.02
      light = hslToHex(h, s, shade)
    }
    dark = hslToHex(h, s < 0.08 ? s : clamp(s, 0.45, 0.8), 0.76)
  }
  return { light, dark, ink: luminance(light) > 0.35 ? '#15120d' : '#ffffff' }
}

/** The swatch colour for an accent in the current theme. */
export function accentSwatch(accent: string, dark = isDark()) {
  const preset = ACCENTS.find((a) => a.id === accent)
  if (preset) return dark ? preset.dark : preset.light
  const c = accentColors(accent)
  return c ? (dark ? c.dark : c.light) : ACCENTS[0].light
}

// ---- applying

function apply(a: Appearance) {
  const root = document.documentElement
  root.classList.toggle('dark', isDark(a))
  for (const t of TONES) root.classList.toggle(`tone-${t.id}`, t.id === a.tone && t.id !== 'warm')
  root.classList.toggle('reduce-motion', a.reduceMotion)
  const accent = accentColors(a.accent)
  root.classList.toggle('custom-accent', !!accent)
  const vars: Record<string, string> = {
    'font-size': a.textSize !== 100 ? `${a.textSize}%` : '',
    '--user-accent': accent?.light ?? '',
    '--user-accent-dark': accent?.dark ?? '',
    '--user-accent-ink': accent?.ink ?? '',
    '--chat-size': a.chatSize !== DEFAULTS.chatSize ? `${a.chatSize / 16}rem` : '',
    '--notes-size': a.notesSize !== DEFAULTS.notesSize ? `${a.notesSize / 16}rem` : '',
    '--content-font': a.font !== 'sans' ? (FONTS.find((f) => f.id === a.font)?.css ?? '') : '',
    '--content-leading': LEADING[a.leading] ?? '',
  }
  for (const [name, value] of Object.entries(vars)) {
    if (value) root.style.setProperty(name, value)
    else root.style.removeProperty(name)
  }
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', accent?.light ?? ACCENTS[0].light)
  try {
    localStorage.setItem(BOOT_KEY, JSON.stringify({ css: root.style.cssText, cls: [...root.classList].filter((c) => c !== 'dark') }))
  } catch {
    /* ignore */
  }
}

apply(current)
