import {
  ArrowLeft,
  Check,
  CircleHelp,
  Compass,
  Copy,
  ExternalLink,
  FolderOpen,
  Loader2,
  Monitor,
  Moon,
  RefreshCw,
  Scale,
  ScrollText,
  ShieldCheck,
  Smartphone,
  Sun,
  Volume2,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import AiSettings from '../components/AiSettings'
import Markdown from '../components/Markdown'
import { Group, Heading, Row, Segmented, Slider, Stepper, Tiles, Toggle, type Option } from '../components/SettingsControls'
import { useToast } from '../components/Toast'
import { api, ON_PHONE, type AnswerLength, type Level, type PhoneStatus, type Settings, type SettingsUpdate, type StudySetSize, type SummaryStyle } from '../lib/api'
import {
  ACCENTS,
  accentSwatch,
  CHAT_SIZE,
  FONTS,
  isHex,
  NOTES_SIZE,
  resetAppearance,
  setAppearance,
  TEXT_SIZE,
  TONES,
  useAppearance,
  useDark,
  type Leading,
  type Theme,
} from '../lib/appearance'
import { HIGHLIGHT_COLORS } from '../lib/highlights'
import { ACTIVITY_VIEWS, PAGE_STYLES, PANEL_WIDTH, reading, ZOOMS, type PageStyle } from '../lib/readingPrefs'
import { leaveSettings, settingsOpenedFrom, showSettingsSection, type SettingsSection } from '../lib/route'
import { openDoc } from '../lib/docs'
import { openTour } from '../lib/tour'
import { resetGuides } from '../lib/guide'
import { checkForUpdates, downloadUpdate, installUpdate, refreshUpdates, useUpdates } from '../lib/updates'
import { saveSpeechSettings, speak, speechSettings, speechSupported, voices as listVoices } from '../lib/speech'

const NAV: { id: SettingsSection; label: string }[] = [
  { id: 'appearance', label: 'Appearance' },
  { id: 'text', label: 'Text' },
  { id: 'reading', label: 'Reading' },
  { id: 'socrates', label: 'Socrates' },
  { id: 'ai', label: 'AI models' },
  { id: 'study', label: 'Study' },
  { id: 'updates', label: 'Updates' },
  { id: 'phone', label: 'Phone' },
  { id: 'feedback', label: 'Feedback' },
  { id: 'about', label: 'About' },
]

/** #/settings/<section>: everything that can be tuned. */
export default function SettingsPage({ section, shared, onSaved }: { section: SettingsSection; shared: Settings | null; onSaved: (s: Settings) => void }) {
  const toast = useToast()
  const [server, setServer] = useState<Settings | null>(null)
  const updates = useUpdates()
  const [saved, setSaved] = useState(false) // shows "Saved" for a moment after each change
  const savedTimer = useRef<number | undefined>(undefined)
  const from = settingsOpenedFrom()

  useEffect(() => {
    api
      .settings()
      .then(setServer)
      .catch((e: Error) => toast(e.message, 'error'))
  }, [toast])

  // Settings saved elsewhere while this page is open (a key added in the welcome tour).
  const [lastShared, setLastShared] = useState(shared)
  if (shared !== lastShared) {
    setLastShared(shared)
    if (shared) setServer(shared)
  }

  useEffect(() => {
    document.title = 'Settings · Socrates'
    return () => {
      document.title = 'Socrates'
    }
  }, [])

  const update = useCallback(
    (s: Settings) => {
      setServer(s)
      onSaved(s)
    },
    [onSaved],
  )

  /** Save settings kept by the server (Socrates and Study) as soon as they change. */
  const save = useCallback(
    async (patch: SettingsUpdate) => {
      try {
        update(await api.saveSettings(patch))
        setSaved(true)
        window.clearTimeout(savedTimer.current)
        savedTimer.current = window.setTimeout(() => setSaved(false), 1800)
      } catch (e) {
        toast((e as Error).message, 'error')
      }
    },
    [toast, update],
  )

  const loading = (
    <div className="flex justify-center py-24 text-muted">
      <Loader2 className="animate-spin" />
    </div>
  )

  return (
    <div className="mx-auto max-w-5xl px-6 pt-10 pb-24">
      <div className="flex items-center gap-2">
        {from && (
          <button className="btn-icon -ml-2" onClick={leaveSettings} title="Back">
            <ArrowLeft size={19} />
          </button>
        )}
        <h1 className="font-serif text-[2.6rem] leading-tight tracking-tight">Settings</h1>
      </div>

      <div className="mt-8 grid gap-10 md:grid-cols-[11rem_minmax(0,1fr)]">
        <nav className="-mx-1 flex gap-0.5 overflow-x-auto px-1 md:sticky md:top-20 md:mx-0 md:flex-col md:self-start md:overflow-visible md:px-0" aria-label="Settings">
          {NAV.filter((n) => !ON_PHONE || (n.id !== 'updates' && n.id !== 'phone')).map((n) => (
            <button
              key={n.id}
              className={`nav-link shrink-0 text-sm ${section === n.id ? 'active' : ''}`}
              aria-current={section === n.id ? 'page' : undefined}
              onClick={() => showSettingsSection(n.id)}
            >
              {n.label}
              {n.id === 'ai' && server && <span className={`ml-auto h-1.5 w-1.5 rounded-full ${server.has_key ? 'bg-emerald-500' : 'bg-amber-500'}`} />}
              {n.id === 'updates' && updates?.available && <span className="ml-auto h-1.5 w-1.5 rounded-full bg-ribbon" />}
            </button>
          ))}
        </nav>

        <div className="min-w-0">
          {section === 'appearance' && <AppearanceSection />}
          {section === 'text' && <TextSection />}
          {section === 'reading' && <ReadingSection />}
          {section === 'socrates' && (server ? <SocratesSection settings={server} save={save} saved={saved} /> : loading)}
          {section === 'study' && (server ? <StudySection settings={server} save={save} saved={saved} /> : loading)}
          {section === 'updates' && (server ? <UpdatesSection save={save} saved={saved} /> : loading)}
          {section === 'phone' && <PhoneSection />}
          {section === 'feedback' && <FeedbackSection />}
          {section === 'about' && (server ? <AboutSection settings={server} /> : loading)}
          {/* Kept mounted so typed changes survive a visit to another section. */}
          {server ? (
            <div className={section === 'ai' ? '' : 'hidden'}>
              <Heading
                title="AI models"
                action={
                  <button className="btn py-1 text-xs" onClick={() => openTour('ai')}>
                    <CircleHelp size={13} /> How it works
                  </button>
                }
              />
              <AiSettings settings={server} onSaved={update} />
            </div>
          ) : (
            section === 'ai' && loading
          )}
        </div>
      </div>
    </div>
  )
}

// --------------------------------------------------------------------------- Appearance
const THEMES: Option<Theme>[] = [
  { id: 'system', label: 'System', icon: <Monitor size={14} /> },
  { id: 'light', label: 'Light', icon: <Sun size={14} /> },
  { id: 'dark', label: 'Dark', icon: <Moon size={14} /> },
]

function AppearanceSection() {
  const a = useAppearance()
  const dark = useDark()
  const custom = isHex(a.accent)
  return (
    <>
      <Heading title="Appearance" onReset={() => resetAppearance(['theme', 'accent', 'tone', 'reduceMotion'])} />
      <div className="space-y-7">
        <Group>
          <Row label="Theme">
            <Segmented label="Theme" value={a.theme} options={THEMES} onChange={(theme) => setAppearance({ theme })} />
          </Row>
          <Row label="Accent colour" stack>
            <div className="flex flex-wrap items-center gap-2.5" role="radiogroup" aria-label="Accent colour">
              {ACCENTS.map((c) => (
                <Swatch key={c.id} color={dark ? c.dark : c.light} label={c.label} selected={a.accent === c.id} onClick={() => setAppearance({ accent: c.id })} />
              ))}
              <label
                className={`relative grid h-8 w-8 cursor-pointer place-items-center rounded-full ring-offset-2 ring-offset-surface transition ${custom ? 'ring-2 ring-ink' : 'hover:scale-110'}`}
                style={{ background: custom ? accentSwatch(a.accent, dark) : 'conic-gradient(#e5484d, #f5a524, #46a758, #12a594, #3e63dd, #8e4ec6, #e5484d)' }}
                title="Custom"
              >
                <input
                  type="color"
                  className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                  value={custom ? a.accent : ACCENTS[0].light}
                  onChange={(e) => setAppearance({ accent: e.target.value })}
                  aria-label="Custom colour"
                />
              </label>
            </div>
          </Row>
          <Row label="Background" stack>
            <Tiles
              label="Background"
              value={a.tone}
              options={TONES}
              onChange={(tone) => setAppearance({ tone })}
              render={(tone) => (
                <div className={`tone-${tone} ${dark ? 'dark' : ''} flex h-20 overflow-hidden rounded-lg border border-line bg-paper`}>
                  <div className="w-1/3 space-y-1.5 border-r border-line bg-surface p-2">
                    <div className="h-1.5 w-3/4 rounded-full bg-muted/50" />
                    <div className="h-1.5 w-1/2 rounded-full bg-muted/30" />
                    <div className="h-1.5 w-2/3 rounded-full bg-muted/30" />
                  </div>
                  <div className="flex-1 space-y-1.5 p-2.5">
                    <div className="h-2 w-3/4 rounded-full bg-ink/80" />
                    <div className="h-1.5 w-full rounded-full bg-muted/40" />
                    <div className="h-1.5 w-5/6 rounded-full bg-muted/40" />
                    <div className="mt-2 h-3 w-10 rounded bg-accent" />
                  </div>
                </div>
              )}
            />
          </Row>
          <Row label="Reduce motion">
            <Toggle label="Reduce motion" checked={a.reduceMotion} onChange={(reduceMotion) => setAppearance({ reduceMotion })} />
          </Row>
        </Group>
      </div>
    </>
  )
}

function Swatch({ color, label, selected, onClick }: { color: string; label: string; selected: boolean; onClick: () => void }) {
  return (
    <button
      role="radio"
      aria-checked={selected}
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`h-8 w-8 rounded-full ring-offset-2 ring-offset-surface transition ${selected ? 'ring-2 ring-ink' : 'hover:scale-110'}`}
      style={{ background: color }}
    />
  )
}

// --------------------------------------------------------------------------- Text
const LEADINGS: Option<Leading>[] = [
  { id: 'compact', label: 'Compact' },
  { id: 'normal', label: 'Normal' },
  { id: 'relaxed', label: 'Relaxed' },
]

const SAMPLE_ANSWER = `**Osmosis** is the movement of water through a partially permeable membrane, from a dilute solution to a more concentrated one (p. 42).

- It needs no energy from the cell
- It stops when both sides are equally concentrated`

function TextSection() {
  const a = useAppearance()
  return (
    <>
      <Heading title="Text" onReset={() => resetAppearance(['textSize', 'chatSize', 'notesSize', 'font', 'leading'])} />
      <div className="space-y-7">
        <Group>
          <Row label="Text size">
            <Slider label="Text size" {...TEXT_SIZE} value={a.textSize} format={(v) => `${v}%`} onRelease={(textSize) => setAppearance({ textSize })} />
          </Row>
          <Row label="Chat and notes font" stack>
            <Tiles
              label="Chat and notes font"
              value={a.font}
              options={FONTS}
              onChange={(font) => setAppearance({ font })}
              render={(id) => (
                <div className="grid h-16 place-items-center rounded-lg bg-paper text-3xl" style={{ fontFamily: FONTS.find((f) => f.id === id)?.css }}>
                  Aa
                </div>
              )}
            />
          </Row>
          <Row label="Chat text size">
            <Slider label="Chat text size" {...CHAT_SIZE} value={a.chatSize} format={(v) => `${v} px`} onChange={(chatSize) => setAppearance({ chatSize })} />
          </Row>
          <Row label="Notes text size">
            <Slider label="Notes text size" {...NOTES_SIZE} value={a.notesSize} format={(v) => `${v} px`} onChange={(notesSize) => setAppearance({ notesSize })} />
          </Row>
          <Row label="Line spacing">
            <Segmented label="Line spacing" value={a.leading} options={LEADINGS} onChange={(leading) => setAppearance({ leading })} />
          </Row>
        </Group>

        <Group title="Preview">
          <div className="grid divide-line sm:grid-cols-2 sm:divide-x">
            <div className="space-y-3 p-5">
              <div className="chat-text ml-auto w-fit max-w-[92%] rounded-xl rounded-br-md bg-accent-soft px-3.5 py-2">What is osmosis?</div>
              <Markdown text={SAMPLE_ANSWER} />
            </div>
            <div className="notebook-editor border-t border-line sm:border-t-0">
              <div className="ProseMirror" style={{ paddingBottom: '1.25rem', minHeight: 0 }}>
                <h3>Cell transport</h3>
                <p>
                  Water moves by <strong>osmosis</strong>; small molecules spread out by <em>diffusion</em>.
                </p>
                <blockquote>
                  <p>Active transport moves substances against a concentration gradient.</p>
                </blockquote>
              </div>
            </div>
          </div>
        </Group>
      </div>
    </>
  )
}

// --------------------------------------------------------------------------- Reading
function ReadingSection() {
  // Read once, and again after Reset.
  const [version, setVersion] = useState(0)
  return <ReadingRows key={version} onReset={() => setVersion((v) => v + 1)} />
}

function ReadingRows({ onReset }: { onReset: () => void }) {
  const [pages, setPages] = useState(reading.pages)
  const [zoom, setZoom] = useState(reading.zoom)
  const [outline, setOutline] = useState(reading.outline)
  const [width, setWidth] = useState(reading.panelWidth)
  const [color, setColor] = useState(reading.highlightColor)
  const [activity, setActivity] = useState(reading.activityView)
  const [marks, setMarks] = useState(reading.questionMarks)
  const [figureMarks, setFigureMarks] = useState(reading.figureMarks)
  const [tableMarks, setTableMarks] = useState(reading.tableMarks)

  return (
    <>
      <Heading
        title="Reading"
        onReset={() => {
          reading.reset()
          onReset()
        }}
      />
      <div className="space-y-7">
        <Group>
          <Row label="Pages" stack>
            <Tiles<PageStyle>
              label="Pages"
              value={pages}
              options={PAGE_STYLES}
              onChange={(p) => {
                setPages(p)
                reading.setPages(p)
              }}
              render={(id) => (
                <div className={`pages-${id} grid h-20 place-items-center rounded-lg bg-pdfbg`}>
                  <div className="page-filter relative h-16 w-12 space-y-1 overflow-hidden rounded-sm bg-white p-1.5 shadow-sm">
                    <div className="h-1 w-3/4 rounded-full bg-[#222]" />
                    <div className="h-0.5 w-full rounded-full bg-[#666]" />
                    <div className="h-0.5 w-full rounded-full bg-[#666]" />
                    <div className="h-3 w-full rounded-sm bg-[#7aa7e0]" />
                    <div className="h-0.5 w-5/6 rounded-full bg-[#666]" />
                    <div className="h-0.5 w-full rounded-full bg-[#666]" />
                  </div>
                </div>
              )}
            />
          </Row>
          <Row label="Zoom" htmlFor="zoom">
            <select
              id="zoom"
              className="input w-32 py-1.5"
              value={zoom}
              onChange={(e) => {
                const z = Number(e.target.value)
                setZoom(z)
                reading.setZoom(z)
              }}
            >
              {ZOOMS.map((z) => (
                <option key={z} value={z}>
                  {Math.round(z * 100)}%
                </option>
              ))}
            </select>
          </Row>
          <Row label="Contents panel">
            <Toggle
              label="Contents panel"
              checked={outline}
              onChange={(v) => {
                setOutline(v)
                reading.setOutline(v)
              }}
            />
          </Row>
          <Row label="Side panel width">
            <Slider
              label="Side panel width"
              min={PANEL_WIDTH.min}
              max={PANEL_WIDTH.max}
              step={10}
              value={width}
              format={(v) => `${v} px`}
              onChange={(w) => {
                setWidth(w)
                reading.setPanelWidth(w)
              }}
            />
          </Row>
          <Row label="Highlight colour">
            <div className="flex items-center gap-2.5" role="radiogroup" aria-label="Highlight colour">
              {HIGHLIGHT_COLORS.map((c) => (
                <Swatch
                  key={c.id}
                  color={c.css}
                  label={c.label}
                  selected={color === c.id}
                  onClick={() => {
                    setColor(c.id)
                    reading.setHighlightColor(c.id)
                  }}
                />
              ))}
            </div>
          </Row>
          <Row label="Mark questions in books">
            <Toggle
              label="Mark questions in books"
              checked={marks}
              onChange={(v) => {
                setMarks(v)
                reading.setQuestionMarks(v)
              }}
            />
          </Row>
          <Row label="Mark pictures in books">
            <Toggle
              label="Mark pictures in books"
              checked={figureMarks}
              onChange={(v) => {
                setFigureMarks(v)
                reading.setFigureMarks(v)
              }}
            />
          </Row>
          <Row label="Mark tables in books">
            <Toggle
              label="Mark tables in books"
              checked={tableMarks}
              onChange={(v) => {
                setTableMarks(v)
                reading.setTableMarks(v)
              }}
            />
          </Row>
          <Row label="Reading activity">
            <Segmented
              label="Reading activity"
              value={activity}
              options={ACTIVITY_VIEWS}
              onChange={(v) => {
                setActivity(v)
                reading.setActivityView(v)
              }}
            />
          </Row>
        </Group>

        <Group title="Read aloud">{speechSupported ? <ReadAloud /> : <p className="px-5 py-3.5 text-sm text-muted">This browser can't read aloud.</p>}</Group>
      </div>
    </>
  )
}

/** Voice and speed for reading aloud. */
function ReadAloud() {
  const [voiceList, setVoiceList] = useState<SpeechSynthesisVoice[]>(listVoices)
  const [voice, setVoice] = useState(() => speechSettings().voice)
  const [rate, setRate] = useState(() => speechSettings().rate)

  // Browsers load their voices a moment after the page.
  useEffect(() => {
    const load = () => setVoiceList(listVoices())
    window.speechSynthesis.addEventListener('voiceschanged', load)
    return () => window.speechSynthesis.removeEventListener('voiceschanged', load)
  }, [])

  const update = (next: { voice?: string; rate?: number }) => {
    const s = { voice: next.voice ?? voice, rate: next.rate ?? rate }
    setVoice(s.voice)
    setRate(s.rate)
    saveSpeechSettings(s)
  }

  return (
    <>
      <Row label="Voice" htmlFor="voice">
        <div className="flex w-full max-w-md items-center gap-2">
          <select id="voice" className="input min-w-0 flex-1 py-1.5" value={voice} onChange={(e) => update({ voice: e.target.value })}>
            <option value="">System default</option>
            {voiceList.map((v) => (
              <option key={v.name} value={v.name}>
                {v.name} ({v.lang})
              </option>
            ))}
          </select>
          <button className="btn shrink-0" onClick={() => speak('settings-test', 'This is how Socrates will read your book to you.')}>
            <Volume2 size={14} /> Test
          </button>
        </div>
      </Row>
      <Row label="Speed">
        <Slider label="Speed" min={0.6} max={1.8} step={0.1} value={rate} format={(v) => `${v.toFixed(1)}×`} onChange={(r) => update({ rate: r })} />
      </Row>
    </>
  )
}

// --------------------------------------------------------------------------- Socrates
const LENGTHS: Option<AnswerLength>[] = [
  { id: 'short', label: 'Short' },
  { id: 'balanced', label: 'Balanced' },
  { id: 'detailed', label: 'Detailed' },
]
const LEVELS: Option<Level>[] = [
  { id: '', label: 'Auto' },
  { id: 'beginner', label: 'Beginner' },
  { id: 'intermediate', label: 'Intermediate' },
  { id: 'advanced', label: 'Advanced' },
]
const SUMMARIES: Option<SummaryStyle>[] = [
  { id: 'brief', label: 'Brief' },
  { id: 'detailed', label: 'Detailed' },
  { id: 'keypoints', label: 'Key points' },
]
const LANGUAGES = [
  'English',
  'French',
  'Spanish',
  'Portuguese',
  'German',
  'Italian',
  'Dutch',
  'Arabic',
  'Hindi',
  'Chinese',
  'Japanese',
  'Korean',
  'Russian',
  'Turkish',
  'Swahili',
  'Hausa',
  'Yoruba',
  'Igbo',
  'Twi',
  'Amharic',
  'Zulu',
]

interface ServerSection {
  settings: Settings
  save: (patch: SettingsUpdate) => Promise<void>
  saved: boolean
}

function SocratesSection({ settings, save, saved }: ServerSection) {
  // Shown straight away; the server's copy follows.
  const [t, setT] = useState(settings.tutor)
  const pick = (patch: Partial<typeof t>) => {
    setT((old) => ({ ...old, ...patch }))
    save(patch)
  }
  const [language, setLanguage] = useState(t.language)
  const [summary, setSummary] = useState(reading.summaryStyle)
  const saveLanguage = (value: string) => {
    const v = value.trim()
    setLanguage(v)
    if (v !== t.language) pick({ language: v })
  }
  return (
    <>
      <Heading title="Socrates" saved={saved} />
      <div className="space-y-7">
        <Group>
          <Row label="Answer length">
            <Segmented label="Answer length" value={t.answer_length} options={LENGTHS} onChange={(answer_length) => pick({ answer_length })} />
          </Row>
          <Row label="Level">
            <Segmented label="Level" value={t.level} options={LEVELS} onChange={(level) => pick({ level })} />
          </Row>
          <Row label="Reply language" htmlFor="language">
            <div className="flex w-full max-w-60 items-center gap-1">
              <input
                id="language"
                className="input py-1.5"
                list="socrates-languages"
                placeholder="Auto"
                maxLength={40}
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                onBlur={(e) => saveLanguage(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              />
              {language && (
                <button className="btn-icon" onClick={() => saveLanguage('')} title="Clear">
                  <X size={15} />
                </button>
              )}
              <datalist id="socrates-languages">
                {LANGUAGES.map((l) => (
                  <option key={l} value={l} />
                ))}
              </datalist>
            </div>
          </Row>
          <Row label="Chapter summaries">
            <Segmented
              label="Chapter summaries"
              value={summary}
              options={SUMMARIES}
              onChange={(s) => {
                setSummary(s)
                reading.setSummaryStyle(s)
              }}
            />
          </Row>
        </Group>
      </div>
    </>
  )
}

// --------------------------------------------------------------------------- Study
const SET_SIZES: Option<StudySetSize>[] = [
  { id: 'fewer', label: 'Fewer' },
  { id: 'standard', label: 'Standard' },
  { id: 'more', label: 'More' },
]
type SessionKey = 'session_cards' | 'session_quiz' | 'session_practice' | 'session_saved'
const SESSION_ROWS: { key: SessionKey; label: string; min: number; max: number }[] = [
  { key: 'session_cards', label: 'Flashcards', min: 5, max: 50 },
  { key: 'session_quiz', label: 'Quiz questions', min: 0, max: 20 },
  { key: 'session_practice', label: 'Practice tasks', min: 0, max: 10 },
  { key: 'session_saved', label: 'Saved questions', min: 0, max: 10 },
]

function StudySection({ settings, save, saved }: ServerSection) {
  // Numbers change on every click, so they're saved once the clicking stops. The ref holds the latest
  // numbers, so quick clicks each count even before the page has redrawn.
  const [sizes, setSizes] = useState(settings.study)
  const latest = useRef(settings.study)
  const [setSize, setSetSize] = useState(settings.study.set_size)
  const timer = useRef<number | undefined>(undefined)
  const pending = useRef<SettingsUpdate>({})
  const step = (row: (typeof SESSION_ROWS)[number], delta: number) => {
    const value = Math.max(row.min, Math.min(row.max, latest.current[row.key] + delta))
    latest.current = { ...latest.current, [row.key]: value }
    setSizes(latest.current)
    pending.current = { ...pending.current, [row.key]: value }
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      save(pending.current)
      pending.current = {}
    }, 600)
  }
  useEffect(
    () => () => {
      window.clearTimeout(timer.current)
      if (Object.keys(pending.current).length) save(pending.current)
    },
    [save],
  )

  return (
    <>
      <Heading title="Study" saved={saved} />
      <div className="space-y-7">
        <Group title="Each session">
          {SESSION_ROWS.map((r) => (
            <Row key={r.key} label={r.label}>
              <Stepper label={r.label} min={r.min} max={r.max} value={sizes[r.key]} onStep={(d) => step(r, d)} />
            </Row>
          ))}
        </Group>
        <Group title="New study sets">
          <Row label="Per chapter">
            <Segmented
              label="Study set size"
              value={setSize}
              options={SET_SIZES}
              onChange={(set_size) => {
                setSetSize(set_size)
                save({ set_size })
              }}
            />
          </Row>
        </Group>
      </div>
    </>
  )
}

// --------------------------------------------------------------------------- Updates
const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`

function ago(seconds: number) {
  const mins = Math.round((Date.now() / 1000 - seconds) / 60)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const hours = Math.round(mins / 60)
  return hours < 24 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`
}

function UpdatesSection({ save, saved }: { save: (patch: SettingsUpdate) => Promise<void>; saved: boolean }) {
  const toast = useToast()
  const u = useUpdates()
  const [installing, setInstalling] = useState(false)
  if (!u)
    return (
      <div className="flex justify-center py-24 text-muted">
        <Loader2 className="animate-spin" />
      </div>
    )
  const v = u.latest?.version
  const dl = u.download
  const act = (p: Promise<unknown>) => p.catch((e: Error) => toast(e.message, 'error'))
  const install = async () => {
    setInstalling(true)
    const problem = await installUpdate()
    if (problem) {
      toast(problem, 'error')
      setInstalling(false)
    }
  }

  let state: ReactNode
  let action: ReactNode = (
    <button className="btn shrink-0" onClick={() => act(checkForUpdates())}>
      Check now
    </button>
  )
  if (u.kind === 'store') {
    state = 'Updated by the Microsoft Store'
    action = null
  } else if (u.checking) {
    state = (
      <span className="flex items-center gap-2">
        <Loader2 size={14} className="animate-spin text-muted" /> Checking…
      </span>
    )
    action = null
  } else if (u.error) {
    state = <span className="text-danger">{u.error}</span>
  } else if (!u.available) {
    state = (
      <span>
        Up to date{u.checked_at > 0 && <span className="ml-2 text-xs font-normal text-muted">Checked {ago(u.checked_at)}</span>}
      </span>
    )
  } else if (u.kind !== 'installer') {
    state = `Socrates ${v} is available`
    action = (
      <a className="btn-primary shrink-0" href={u.latest?.url} target="_blank" rel="noreferrer">
        Download <ExternalLink size={13} />
      </a>
    )
  } else if (dl.ready) {
    state = `Socrates ${v} is ready to install`
    action = (
      <button className="btn-primary shrink-0" onClick={install} disabled={installing}>
        {installing && <Loader2 size={14} className="animate-spin" />} Restart and update
      </button>
    )
  } else if (dl.running) {
    const pct = dl.total_bytes ? Math.min(100, (100 * dl.done_bytes) / dl.total_bytes) : 0
    state = (
      <div className="w-full">
        <div className="flex items-baseline gap-2">
          Downloading Socrates {v}
          <span className="text-xs font-normal text-muted tabular-nums">
            {mb(dl.done_bytes)} of {mb(dl.total_bytes)}
            {dl.speed > 0 && ` · ${Math.round(dl.speed / 1000)} KB/s`}
          </span>
        </div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-sunken">
          <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${pct}%` }} />
        </div>
      </div>
    )
    action = null
  } else {
    state = dl.error ? <span className="text-danger">{dl.error}</span> : `Socrates ${v} is available`
    action = (
      <button className="btn-primary shrink-0" onClick={() => act(downloadUpdate())}>
        {dl.error ? 'Try again' : `Download (${mb(u.latest?.size ?? 0)})`}
      </button>
    )
  }

  return (
    <>
      <Heading title="Updates" saved={saved} />
      <div className="space-y-7">
        <Group>
          <Row label="Version">
            <span className="text-sm text-muted tabular-nums">{u.current ? `Socrates ${u.current}` : 'Socrates (from source)'}</span>
          </Row>
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 py-3.5 text-sm font-medium" role="status">
            <div className="min-w-0 flex-1">{state}</div>
            {action}
          </div>
          {u.kind !== 'store' && (
            <Row label="Update automatically">
              <Toggle
                label="Update automatically"
                checked={u.auto}
                onChange={(auto_update) => {
                  save({ auto_update }).then(refreshUpdates)
                }}
              />
            </Row>
          )}
        </Group>
        {u.available && u.latest?.notes && (
          <Group title={`What's new in ${v}`}>
            <div className="px-5 py-4">
              <Markdown text={u.latest.notes} />
            </div>
          </Group>
        )}
      </div>
    </>
  )
}

// --------------------------------------------------------------------------- Phone
function PhoneSection() {
  const toast = useToast()
  const [s, setS] = useState<PhoneStatus | null>(null)
  const [busy, setBusy] = useState(false)

  // Kept fresh while open: a phone pairing (which uses up the code) shows up here.
  useEffect(() => {
    if (ON_PHONE) return
    const load = () => api.phone().then(setS, (e: Error) => toast(e.message, 'error'))
    load()
    const timer = window.setInterval(load, 3000)
    return () => window.clearInterval(timer)
  }, [toast])

  const act = async (p: Promise<PhoneStatus>) => {
    setBusy(true)
    try {
      setS(await p)
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }
  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => toast('Copied'))

  if (!s)
    return (
      <div className="flex justify-center py-24 text-muted">
        <Loader2 className="animate-spin" />
      </div>
    )
  return (
    <>
      <Heading title="Phone" />
      <div className="space-y-7">
        <Group>
          <Row label={<><Smartphone size={15} className="text-muted" /> Phone access</>}>
            <div className="flex items-center gap-3">
              {busy && <Loader2 size={14} className="animate-spin text-muted" />}
              <Toggle label="Phone access" checked={s.enabled} onChange={(on) => act(api.setPhone(on))} />
            </div>
          </Row>
          {s.enabled && s.error && (
            <div className="px-5 py-3.5 text-sm text-danger" role="alert">
              {s.error}
            </div>
          )}
          {s.running && (
            <>
              <Row label="Address" stack>
                <div className="space-y-2">
                  {s.addresses.length === 0 && <span className="text-sm text-muted">Not on a network</span>}
                  {s.addresses.map((ip) => (
                    <div key={ip} className="flex items-center gap-2">
                      <code className="min-w-0 flex-1 truncate rounded-md bg-sunken px-2.5 py-2 font-mono text-sm select-all">
                        {ip}:{s.port}
                      </code>
                      <button className="btn-icon shrink-0" onClick={() => copy(`${ip}:${s.port}`)} title="Copy">
                        <Copy size={15} />
                      </button>
                    </div>
                  ))}
                </div>
              </Row>
              <Row label="Pairing code">
                <div className="flex items-center gap-3">
                  <span className="font-mono text-2xl font-semibold tracking-[0.3em] tabular-nums select-all">{s.code}</span>
                  <button className="btn-icon" onClick={() => act(api.newPhoneCode())} title="New code">
                    <RefreshCw size={15} />
                  </button>
                </div>
              </Row>
            </>
          )}
        </Group>
        {s.devices.length > 0 && (
          <Group title="Paired phones">
            {s.devices.map((d) => (
              <div key={d.id} className="flex items-center gap-3 px-5 py-3">
                <Smartphone size={16} className="shrink-0 text-muted" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{d.name}</div>
                  <div className="text-xs text-muted">Last used {ago(d.seen_at)}</div>
                </div>
                <button className="btn-icon shrink-0" onClick={() => act(api.forgetPhone(d.id))} title="Unpair">
                  <X size={15} />
                </button>
              </div>
            ))}
          </Group>
        )}
      </div>
    </>
  )
}

// --------------------------------------------------------------------------- About
type FeedbackKind = 'suggestion' | 'problem'
const FEEDBACK_KINDS: Option<FeedbackKind>[] = [
  { id: 'suggestion', label: 'Suggestion' },
  { id: 'problem', label: 'Problem' },
]
const GITHUB_URL_MAX = 7000 // longer links are cut off by browsers or GitHub

/** The report as Markdown: what the student wrote, then the app details if they keep them in. */
function feedbackBody(text: string, details: string | null): string {
  const appInfo = details ? `\n\n---\n**App details**\n\n\`\`\`\n${details}\n\`\`\`` : ''
  return `${text.trim()}${appInfo}`
}

/** Settings > Feedback: a suggestion or a problem, sent as a GitHub issue the student sees before it's posted. */
function FeedbackSection() {
  const toast = useToast()
  const [kind, setKind] = useState<FeedbackKind>('suggestion')
  const [title, setTitle] = useState('')
  const [text, setText] = useState('')
  const [withDetails, setWithDetails] = useState(true)
  const [info, setInfo] = useState<{ details: string; repo: string } | null>(null)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    api.feedbackDetails().then(setInfo, () => setInfo({ details: '', repo: '08ops/Socrates' }))
  }, [])

  const ready = !!(title.trim() || text.trim())
  const details = withDetails && info?.details ? info.details : null
  const heading = title.trim() || text.trim().split('\n')[0].slice(0, 80)
  const url = (() => {
    const repo = info?.repo ?? '08ops/Socrates'
    const make = (body: string) =>
      `https://github.com/${repo}/issues/new?${new URLSearchParams({ title: heading, body, labels: kind === 'problem' ? 'bug' : 'enhancement' })}`
    let link = make(feedbackBody(text, details))
    // Too long for a link: keep what the student wrote whole, and send the app details without the oldest errors.
    for (let cut = details; link.length > GITHUB_URL_MAX && cut; ) {
      cut = cut.length > 200 ? cut.slice(0, Math.floor(cut.length * 0.7)) + '\n…' : null
      link = make(feedbackBody(text, cut))
    }
    return link.length > GITHUB_URL_MAX ? make(feedbackBody(text.slice(0, 5000) + '\n…', null)) : link
  })()

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`${heading}\n\n${feedbackBody(text, details)}`)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      toast("Couldn't copy", 'error')
    }
  }

  return (
    <>
      <Heading title="Feedback" />
      <Group>
        <Row label="Kind">
          <Segmented value={kind} options={FEEDBACK_KINDS} onChange={setKind} label="Kind of feedback" />
        </Row>
        <Row label="Title" stack htmlFor="feedback-title">
          <input
            id="feedback-title"
            className="input"
            value={title}
            maxLength={120}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={kind === 'problem' ? 'What went wrong' : 'Your idea'}
          />
        </Row>
        <Row label="Details" stack htmlFor="feedback-text">
          <textarea
            id="feedback-text"
            className="input min-h-36 resize-y leading-relaxed"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={kind === 'problem' ? 'What you did, what happened, what you expected' : 'What it would do, and when you would use it'}
          />
        </Row>
        <Row label="Include app details">
          <Toggle label="Include app details" checked={withDetails} onChange={setWithDetails} />
        </Row>
        {withDetails && info?.details && (
          <div className="px-5 pb-3.5">
            <pre className="max-h-48 overflow-auto rounded-md bg-sunken px-3 py-2 font-mono text-xs whitespace-pre-wrap text-muted">{info.details}</pre>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2 px-5 py-3.5">
          <button className="btn" onClick={copy} disabled={!ready}>
            {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy'}
          </button>
          <a
            className={`btn btn-primary ${ready ? '' : 'pointer-events-none opacity-50'}`}
            href={ready ? url : undefined}
            target="_blank"
            rel="noreferrer"
            aria-disabled={!ready}
          >
            <ExternalLink size={14} /> Send on GitHub
          </a>
        </div>
      </Group>
    </>
  )
}

function AboutSection({ settings }: { settings: Settings }) {
  const toast = useToast()
  const open = () => api.openDataFolder().catch((e: Error) => toast(e.message, 'error'))
  return (
    <>
      <Heading title="About" />
      <Group>
        <Row label="Version">
          <span className="text-sm text-muted tabular-nums">{settings.app.version ? `Socrates ${settings.app.version}` : 'Socrates (from source)'}</span>
        </Row>
        <Row label="Library folder" stack>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-md bg-sunken px-2.5 py-2 font-mono text-xs select-all" title={settings.app.data_dir}>
              {settings.app.data_dir}
            </code>
            {!ON_PHONE && (
              <button className="btn shrink-0" onClick={open}>
                <FolderOpen size={14} /> Open
              </button>
            )}
          </div>
        </Row>
        <Row label="Welcome tour">
          <button className="btn" onClick={() => openTour()}>
            <Compass size={14} /> Show the tour
          </button>
        </Row>
        <Row label="Page guides">
          <button
            className="btn"
            onClick={() => {
              resetGuides()
              toast('Each page shows its guide on your next visit')
            }}
          >
            <CircleHelp size={14} /> Show again
          </button>
        </Row>
      </Group>
      <Group title="Legal">
        <Row label="Privacy policy">
          <button className="btn" onClick={() => openDoc('privacy')}>
            <ShieldCheck size={14} /> Read
          </button>
        </Row>
        <Row label="Terms of use">
          <button className="btn" onClick={() => openDoc('terms')}>
            <ScrollText size={14} /> Read
          </button>
        </Row>
        <Row label="Licence (MIT)">
          <button className="btn" onClick={() => openDoc('license')}>
            <Scale size={14} /> Read
          </button>
        </Row>
        <Row label="Open-source software in Socrates">
          <button className="btn" onClick={() => openDoc('notices')}>
            <Scale size={14} /> Read
          </button>
        </Row>
      </Group>
    </>
  )
}
