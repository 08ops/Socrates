/**
 * Read text aloud with the voices built into the browser and Windows: free, and works offline.
 *
 * One thing is read at a time. Each reading has an id, so buttons can show "stop" for the thing
 * that is playing. Long text is spoken in sentence-sized parts, because some browsers stop a single
 * long utterance after about 15 seconds.
 */
import { useSyncExternalStore } from 'react'
import { latexToText } from './latex'

export const speechSupported = typeof window !== 'undefined' && 'speechSynthesis' in window

const RATE_KEY = 'socrates-speech-rate'
const VOICE_KEY = 'socrates-speech-voice'

export function speechSettings(): { rate: number; voice: string } {
  let rate = 1
  let voice = ''
  try {
    rate = Number(localStorage.getItem(RATE_KEY)) || 1
    voice = localStorage.getItem(VOICE_KEY) ?? ''
  } catch {
    /* storage blocked: use the defaults */
  }
  return { rate: Math.min(2, Math.max(0.5, rate)), voice }
}

export function saveSpeechSettings(s: { rate: number; voice: string }) {
  try {
    localStorage.setItem(RATE_KEY, String(s.rate))
    localStorage.setItem(VOICE_KEY, s.voice)
  } catch {
    /* ignore */
  }
}

export function voices(): SpeechSynthesisVoice[] {
  return speechSupported ? window.speechSynthesis.getVoices() : []
}

/** Markdown answers (with LaTeX) as plain sentences. */
export function markdownToSpeech(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, ' (code block) ')
    .replace(/\$\$([\s\S]+?)\$\$/g, (_m, tex: string) => ` ${latexToText(tex.trim())}. `)
    .replace(/\$([^$\n]+?)\$/g, (_m, tex: string) => latexToText(tex))
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+(.*)$/gm, '$1.')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/[*_`~|]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Text taken from a PDF page: rejoin words split across lines and drop the line breaks. */
export function pdfTextToSpeech(text: string): string {
  return text
    .replace(/(\w)[-­]\s*\n\s*(\w)/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim()
}

function parts(text: string, max = 220): string[] {
  const sentences = text.match(/[^.!?;:]+[.!?;:]*\s*/g) ?? [text]
  const out: string[] = []
  let cur = ''
  for (const s of sentences) {
    if ((cur + s).length > max && cur) {
      out.push(cur.trim())
      cur = ''
    }
    if (s.length > max) {
      // A very long "sentence" (tables, lists): split on spaces.
      for (const w of s.split(/\s+/)) {
        if ((cur + ' ' + w).length > max && cur) {
          out.push(cur.trim())
          cur = ''
        }
        cur += ' ' + w
      }
    } else cur += s
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

let current: string | null = null
let queue: string[] = []
let active: SpeechSynthesisUtterance | null = null
let onFinish: (() => void) | null = null
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((l) => l())

function next() {
  const part = queue.shift()
  if (!part) {
    const done = onFinish
    current = null
    active = null
    onFinish = null
    notify()
    done?.()
    return
  }
  const u = new SpeechSynthesisUtterance(part)
  const { rate, voice } = speechSettings()
  u.rate = rate
  const v = voices().find((x) => x.name === voice)
  if (v) u.voice = v
  u.onend = () => {
    if (u === active) next()
  }
  u.onerror = () => {
    if (u === active) stopSpeaking()
  }
  active = u
  window.speechSynthesis.speak(u)
}

/** Start reading `text`; whatever was playing stops. `onDone` runs only if it reaches the end. */
export function speak(id: string, text: string, onDone?: () => void) {
  if (!speechSupported) return
  stopSpeaking()
  queue = parts(text)
  if (!queue.length) {
    onDone?.()
    return
  }
  current = id
  onFinish = onDone ?? null
  notify()
  next()
}

export function stopSpeaking() {
  if (!speechSupported) return
  queue = []
  onFinish = null
  active = null
  const was = current
  current = null
  window.speechSynthesis.cancel()
  if (was) notify()
}

/** The id of what is being read right now, or null. */
export function useSpeaking(): string | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => current,
  )
}
