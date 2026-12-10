import {
  ArrowLeft,
  ArrowRight,
  BookA,
  BookOpen,
  Check,
  Cpu,
  ExternalLink,
  FileUp,
  Folder,
  GraduationCap,
  Highlighter,
  KeyRound,
  Layers,
  Library as LibraryIcon,
  Lightbulb,
  Loader2,
  MessageCircle,
  NotebookPen,
  PenLine,
  Repeat,
  Scissors,
  Search,
  Smile,
  Sparkles,
  TextCursor,
  Timer,
  X,
  Zap,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { api, type Settings } from '../lib/api'
import { openDoc } from '../lib/docs'
import { openSettings } from '../lib/route'
import { closeTour, openTour, TOUR_STEPS, useTourStep, type TourStep } from '../lib/tour'

const TITLES: Record<TourStep, string> = {
  welcome: 'Welcome to Socrates',
  library: 'Add your books',
  reading: 'Ask while you read',
  study: 'Study what you read',
  ai: 'How the AI works',
  gemini: 'Connect Gemini',
}

/** The welcome tour: a few steps on where things are and how the AI behind Socrates works. */
export default function Tour({ settings, onSettings }: { settings: Settings | null; onSettings: (s: Settings) => void }) {
  const step = useTourStep()
  return step ? <TourDialog step={step} settings={settings} onSettings={onSettings} /> : null
}

function TourDialog({ step, settings, onSettings }: { step: TourStep; settings: Settings | null; onSettings: (s: Settings) => void }) {
  const i = TOUR_STEPS.indexOf(step)
  const last = i === TOUR_STEPS.length - 1
  const dialog = useRef<HTMLDivElement>(null)
  const go = useCallback((n: number) => openTour(TOUR_STEPS[Math.max(0, Math.min(TOUR_STEPS.length - 1, n))]), [])

  // Finished or skipped: don't open by itself again.
  const finish = useCallback(() => {
    closeTour()
    if (settings && !settings.app.tour_done)
      api
        .saveSettings({ tour_done: true })
        .then(onSettings)
        .catch(() => undefined)
  }, [settings, onSettings])

  // Arrow keys move between steps. While the tour is open, the page underneath (e.g. the reader's shortcuts)
  // doesn't see the keyboard.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const inDialog = e.target instanceof Node && dialog.current?.contains(e.target)
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement
      if (e.key === 'Escape') finish()
      else if (e.key === 'ArrowRight' && !typing && !last) go(i + 1)
      else if (e.key === 'ArrowLeft' && !typing && i > 0) go(i - 1)
      else if (inDialog) return
      e.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [i, last, go, finish])

  const connected = !!settings?.has_key

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto bg-black/45 p-4 pt-[max(1rem,7vh)] backdrop-blur-[2px]">
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        className="flex max-h-[calc(100vh-2rem)] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl"
      >
        <div className="relative flex h-48 shrink-0 items-center justify-center overflow-hidden border-b border-line bg-sunken" aria-hidden>
          <Picture step={step} />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-8 pt-6 pb-2" key={step}>
          <div className="flex items-start gap-4">
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold tracking-wider text-muted uppercase tabular-nums">
                {i + 1} of {TOUR_STEPS.length}
              </div>
              <h2 id="tour-title" className="mt-1 font-serif text-2xl tracking-tight">
                {TITLES[step]}
              </h2>
            </div>
            <button onClick={finish} className="btn-icon -mt-1 -mr-3" aria-label="Close the tour" title="Close">
              <X size={18} />
            </button>
          </div>
          <div className="mt-3 text-[0.9375rem] leading-relaxed">
            <Body step={step} settings={settings} onSettings={onSettings} onLeave={finish} />
          </div>
        </div>
        <div className="flex items-center gap-3 px-8 pt-3 pb-6">
          <div className="flex items-center gap-1.5">
            {TOUR_STEPS.map((s, k) => (
              <button
                key={s}
                onClick={() => go(k)}
                aria-label={`Step ${k + 1}: ${TITLES[s]}`}
                aria-current={k === i ? 'step' : undefined}
                className={`h-1.5 rounded-full transition-all ${k === i ? 'w-5 bg-accent' : 'w-1.5 bg-line hover:bg-muted'}`}
              />
            ))}
          </div>
          <div className="ml-auto flex items-center gap-2">
            {!last && (
              <button className="px-2 text-sm text-muted hover:text-ink" onClick={finish}>
                Skip tour
              </button>
            )}
            {i > 0 && (
              <button className="btn" onClick={() => go(i - 1)}>
                <ArrowLeft size={14} /> Back
              </button>
            )}
            {!last ? (
              <button className="btn-primary" onClick={() => go(i + 1)} autoFocus>
                Next <ArrowRight size={14} />
              </button>
            ) : connected ? (
              <button className="btn-primary" onClick={finish} autoFocus>
                Finish
              </button>
            ) : (
              <button className="btn" onClick={finish}>
                Set up later
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

// --------------------------------------------------------------------------- what each step says
function Body({ step, settings, onSettings, onLeave }: { step: TourStep; settings: Settings | null; onSettings: (s: Settings) => void; onLeave: () => void }) {
  switch (step) {
    case 'welcome':
      return (
        <>
          <p className="text-muted">Read your PDFs with an AI tutor beside the book. This tour shows where things are and how the AI part works.</p>
          <Points>
            <Point icon={<LibraryIcon size={15} />} title="Library">
              Your books and folders, and how far you've read.
            </Point>
            <Point icon={<BookOpen size={15} />} title="Reader">
              The book on the left; Socrates and your notes on the right.
            </Point>
            <Point icon={<GraduationCap size={15} />} title="Study">
              Flashcards, quizzes and practice questions made from your chapters.
            </Point>
            <Point icon={<NotebookPen size={15} />} title="Notes">
              Every note you write, by folder and book. Each reading session starts a new note.
            </Point>
          </Points>
        </>
      )
    case 'library':
      return (
        <Points>
          <Point icon={<FileUp size={15} />} title="Add a book">
            Drag PDFs into the window, or use Add a book. Each one is copied into your library on this computer.
          </Point>
          <Point icon={<Folder size={15} />} title="Folders">
            Keep one course's books together, with shared notes, combined progress and one study page.
          </Point>
          <Point icon={<Search size={15} />} title="Search">
            Finds a word or phrase in all your books at once.
          </Point>
        </Points>
      )
    case 'reading':
      return (
        <Points>
          <Point icon={<TextCursor size={15} />} title="Select text">
            Pick Explain, Simplify, Socratic, Define or Ask from the bar that appears. Socratic teaches with questions instead of giving the answer.
          </Point>
          <Point icon={<Scissors size={15} />} title="Snip">
            Press S, or the scissors, and drag over a figure, table or equation. Scanned pages work this way too.
          </Point>
          <Point icon={<MessageCircle size={15} />} title="Chat">
            Type to Socrates in the panel on the right. Start with / for commands like /summarize, /quiz and /book.
          </Point>
          <Point icon={<NotebookPen size={15} />} title="Keep it">
            Page numbers in answers open that page, and Add to notes copies an answer into your notes.
          </Point>
        </Points>
      )
    case 'study':
      return (
        <>
          <p className="text-muted">Open Study from the top bar, or from the Study button while reading.</p>
          <Points>
            <Point icon={<Layers size={15} />} title="Study sets">
              Socrates turns a chapter into flashcards, a quiz, practice questions and a glossary.
            </Point>
            <Point icon={<Repeat size={15} />} title="Reviews">
              A card comes back sooner when you found it hard and later when it was easy, so reviews stay short.
            </Point>
            <Point icon={<PenLine size={15} />} title="Practice">
              Answer in your own words and Socrates marks it.
            </Point>
          </Points>
        </>
      )
    case 'ai':
      return (
        <>
          <p className="text-muted">
            Socrates has no AI of its own. When you ask something, it sends your question and the text it needs (your selection, the page or the
            chapter) to an AI service, then shows the answer with the name of the model that wrote it. Your PDFs stay on this computer.
          </p>
          <Points>
            <Point icon={<Sparkles size={15} />} title="Gemini">
              The main one. It's free with a Google account and can read images, so it handles snips and scanned pages.
            </Point>
            <Point icon={<Timer size={15} />} title="Free limits">
              Each free model answers a set number of questions a day. When one runs out, Socrates moves to the next one and tells you. Limits reset
              daily.
            </Point>
            <Point icon={<Cpu size={15} />} title="Backups">
              Groq (free, text only), and Qwen, which runs on your own computer: offline and without limits, but it needs Ollama and about 5 GB of
              downloads. Both are optional, in Settings › AI models.
            </Point>
            <Point icon={<BookOpen size={15} />} title="No key?">
              Reading, highlights, notes, search and read-aloud all work without AI.
            </Point>
          </Points>
        </>
      )
    case 'gemini':
      return <ConnectGemini settings={settings} onSettings={onSettings} onLeave={onLeave} />
  }
}

function ConnectGemini({ settings, onSettings, onLeave }: { settings: Settings | null; onSettings: (s: Settings) => void; onLeave: () => void }) {
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const connected = !!settings?.has_key

  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (!key.trim()) return
    setBusy(true)
    setProblem('')
    try {
      const { warning, ...s } = await api.connectGemini(key.trim())
      onSettings(s)
      setKey('')
      setProblem(warning)
    } catch (err) {
      setProblem((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (connected)
    return (
      <>
        <div className="flex items-center gap-3 rounded-xl border border-emerald-600/30 bg-emerald-50 px-4 py-3 dark:bg-emerald-900/20">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white">
            <Check size={15} />
          </span>
          <span>
            <strong className="font-semibold">Gemini is connected</strong>
            {settings?.key_hint && <span className="ml-2 font-mono text-xs text-muted">key {settings.key_hint}</span>}
          </span>
        </div>
        {problem && <p className="mt-2 text-sm text-amber-700 dark:text-amber-400">{problem}</p>}
        <p className="mt-4 text-muted">
          Groq and Qwen can be added as backups in{' '}
          <button
            className="text-accent underline"
            onClick={() => {
              onLeave()
              openSettings('ai')
            }}
          >
            Settings › AI models
          </button>
          .
        </p>
      </>
    )

  return (
    <>
      <p className="text-muted">Gemini needs a key, a code that lets Socrates use Gemini with your Google account. Getting one takes a minute.</p>
      <ol className="mt-4 space-y-2.5">
        <Numbered n={1}>
          Open{' '}
          <a className="inline-flex items-center gap-0.5 text-accent underline" href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
            aistudio.google.com/apikey <ExternalLink size={12} />
          </a>{' '}
          and sign in with a Google account.
        </Numbered>
        <Numbered n={2}>
          Choose <strong className="font-semibold">Create API key</strong>, then copy the key.
        </Numbered>
        <Numbered n={3}>Paste it here and choose Save.</Numbered>
      </ol>
      <form onSubmit={save} className="mt-4 flex gap-2">
        <input
          className="input font-mono"
          type="password"
          autoComplete="off"
          aria-label="Gemini API key"
          placeholder="Paste your key here"
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
        <button className="btn-primary shrink-0" disabled={busy || !key.trim()}>
          {busy ? <Loader2 size={14} className="animate-spin" /> : <KeyRound size={14} />} Save
        </button>
      </form>
      {problem && <p className="mt-2 text-sm text-danger">{problem}</p>}
      <p className="mt-3 text-xs leading-relaxed text-muted">
        The key stays on this computer. With a free key, Google may use your questions to improve its products, so don't send anything private.{' '}
        <button type="button" className="text-accent underline-offset-2 hover:underline" onClick={() => openDoc('privacy')}>
          Privacy policy
        </button>
      </p>
    </>
  )
}

function Points({ children }: { children: ReactNode }) {
  return <ul className="mt-4 space-y-3">{children}</ul>
}

function Point({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">{icon}</span>
      <p className="min-w-0">
        <strong className="block font-semibold">{title}</strong>
        <span className="text-muted">{children}</span>
      </p>
    </li>
  )
}

function Numbered({ n, children }: { n: number; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent text-xs font-semibold text-accent-ink">{n}</span>
      <span className="min-w-0 pt-0.5">{children}</span>
    </li>
  )
}

// --------------------------------------------------------------------------- pictures (drawn with the app's own styles)
function Picture({ step }: { step: TourStep }) {
  switch (step) {
    case 'welcome':
      return <AppPicture />
    case 'library':
      return <LibraryPicture />
    case 'reading':
      return <ReadingPicture />
    case 'study':
      return <StudyPicture />
    case 'ai':
      return <AiPicture />
    case 'gemini':
      return <KeyPicture />
  }
}

const Lines = ({ widths, className = '' }: { widths: number[]; className?: string }) => (
  <div className={`space-y-1.5 ${className}`}>
    {widths.map((w, k) => (
      <div key={k} className="h-1.5 rounded-full bg-line" style={{ width: `${w}%` }} />
    ))}
  </div>
)

function AppPicture() {
  return (
    <div className="flex h-36 w-96 overflow-hidden rounded-lg border border-line bg-surface shadow-lg">
      <div className="flex-1 bg-paper p-4">
        <div className="mb-3 h-2 w-1/2 rounded-full bg-ink/70" />
        <Lines widths={[95, 88, 92, 70, 90, 84]} />
      </div>
      <div className="flex w-36 flex-col gap-2 border-l border-line p-3">
        <div className="flex items-center gap-1 text-[0.625rem] font-semibold text-accent">
          <GraduationCap size={11} /> Socrates
        </div>
        <div className="ml-auto rounded-lg rounded-br-sm bg-accent px-2 py-1 text-[0.625rem] text-accent-ink">What's osmosis?</div>
        <div className="rounded-lg rounded-bl-sm bg-sunken p-2">
          <Lines widths={[90, 100, 60]} />
        </div>
      </div>
    </div>
  )
}

const COVERS = ['#5b7a99', '#a0634e', '#6d8a5c', '#8a6d9e']

function LibraryPicture() {
  return (
    <div className="flex items-end gap-4">
      {COVERS.slice(0, 3).map((c, k) => (
        <div key={c} className="flex h-28 w-20 flex-col justify-end rounded-md p-2 shadow-md ring-1 ring-black/10" style={{ background: c, transform: `rotate(${(k - 1) * 2}deg)` }}>
          <div className="h-1.5 w-3/4 rounded-full bg-white/80" />
          <div className="mt-1 h-1.5 w-1/2 rounded-full bg-white/50" />
        </div>
      ))}
      <div className="w-36 overflow-hidden rounded-lg border border-line bg-surface shadow-md">
        <div className="flex h-16 items-end justify-center gap-1 bg-sunken/70 px-3 pt-3">
          {COVERS.map((c) => (
            <div key={c} className="h-12 w-6 rounded-sm shadow ring-1 ring-black/10" style={{ background: c }} />
          ))}
        </div>
        <div className="flex items-center gap-1.5 px-2.5 py-2 text-[0.6875rem] font-medium">
          <Folder size={12} className="text-accent" /> Biology 101
        </div>
      </div>
      <div className="flex h-28 w-20 flex-col items-center justify-center gap-1 rounded-md border-2 border-dashed border-muted/50 text-muted">
        <FileUp size={18} />
        <span className="text-[0.625rem] font-medium">PDF</span>
      </div>
    </div>
  )
}

function ReadingPicture() {
  return (
    <div className="relative h-36 w-[26rem] rounded-lg border border-line bg-paper px-5 pt-3 shadow-lg">
      <Lines widths={[92]} />
      <div className="mt-12 flex items-center gap-1">
        <div className="h-1.5 w-[18%] rounded-full bg-line" />
        <div className="h-3.5 w-[56%] rounded-sm bg-accent/30" />
        <div className="h-1.5 w-[20%] rounded-full bg-line" />
      </div>
      <Lines widths={[90, 94, 60]} className="mt-2" />
      <div className="absolute top-7 left-1/2 flex -translate-x-1/2 items-center gap-0.5 rounded-lg bg-[#1f1b16] p-1 text-white shadow-xl ring-1 ring-black/20">
        <BarItem icon={<Highlighter size={13} />} />
        <span className="mx-0.5 h-4 w-px bg-white/20" />
        <BarItem icon={<Lightbulb size={12} />} label="Explain" />
        <BarItem icon={<Smile size={12} />} label="Simplify" />
        <BarItem icon={<GraduationCap size={12} />} label="Socratic" />
        <BarItem icon={<BookA size={12} />} label="Define" />
        <BarItem icon={<MessageCircle size={12} />} label="Ask…" />
      </div>
    </div>
  )
}

const BarItem = ({ icon, label }: { icon: ReactNode; label?: string }) => (
  <span className={`flex items-center gap-1 rounded-md py-1 text-[0.6875rem] font-medium whitespace-nowrap ${label ? 'px-1.5' : 'px-2'}`}>
    {icon} {label}
  </span>
)

function StudyPicture() {
  return (
    <div className="w-80">
      <div className="rounded-xl border border-line bg-surface px-5 py-4 text-center shadow-lg">
        <div className="text-[0.625rem] font-semibold tracking-wider text-muted uppercase">Flashcard</div>
        <div className="mt-1 font-serif text-lg">What does osmosis move?</div>
      </div>
      <div className="mt-2 grid grid-cols-4 gap-1.5">
        {[
          ['Again', '1 min', 'text-danger'],
          ['Hard', '6 min', ''],
          ['Good', '1 day', 'text-accent'],
          ['Easy', '4 days', ''],
        ].map(([label, when, cls]) => (
          <div key={label} className={`rounded-md border border-line bg-surface py-1 text-center shadow-sm ${cls}`}>
            <div className="text-[0.6875rem] font-medium">{label}</div>
            <div className="text-[0.5625rem] text-muted">{when}</div>
          </div>
        ))}
      </div>
    </div>
  )
}

function AiPicture() {
  return (
    <div className="flex items-center gap-2">
      <div className="flex w-24 flex-col items-center gap-1 rounded-lg bg-accent px-2 py-2.5 text-center text-[0.625rem] leading-tight font-medium text-accent-ink shadow-md">
        <MessageCircle size={14} />
        Your question
        <span className="opacity-80">+ the page</span>
      </div>
      <ArrowRight size={16} className="shrink-0 text-muted" />
      <Provider icon={<Sparkles size={14} />} name="Gemini" lines={['Free key', 'Text and images']} main />
      <ArrowRight size={14} className="shrink-0 text-muted/60" />
      <Provider icon={<Zap size={14} />} name="Groq" lines={['Free key', 'Text only']} />
      <ArrowRight size={14} className="shrink-0 text-muted/60" />
      <Provider icon={<Cpu size={14} />} name="Qwen" lines={['On this computer', 'No limits']} />
    </div>
  )
}

function Provider({ icon, name, lines, main }: { icon: ReactNode; name: string; lines: string[]; main?: boolean }) {
  return (
    <div className={`w-28 rounded-lg border bg-surface px-2.5 py-2 shadow-md ${main ? 'border-accent ring-2 ring-accent/20' : 'border-line'}`}>
      <div className={`flex items-center gap-1.5 text-xs font-semibold ${main ? 'text-accent' : ''}`}>
        {icon} {name}
      </div>
      {lines.map((l) => (
        <div key={l} className="mt-0.5 text-[0.625rem] text-muted">
          {l}
        </div>
      ))}
      <div className={`mt-1.5 text-[0.5625rem] font-semibold tracking-wider uppercase ${main ? 'text-accent' : 'text-muted/80'}`}>{main ? 'Main' : 'Optional'}</div>
    </div>
  )
}

function KeyPicture() {
  return (
    <div className="flex items-center gap-4">
      <div className="rounded-lg border border-line bg-surface px-3 py-2.5 shadow-md">
        <div className="text-[0.625rem] text-muted">aistudio.google.com</div>
        <div className="mt-1 inline-flex items-center gap-1 rounded-md bg-accent px-2 py-1 text-[0.6875rem] font-medium text-accent-ink">
          <KeyRound size={11} /> Create API key
        </div>
      </div>
      <ArrowRight size={16} className="text-muted" />
      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-accent-soft text-accent shadow-md">
        <KeyRound size={20} />
      </div>
      <ArrowRight size={16} className="text-muted" />
      <div className="flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2.5 shadow-md">
        <img src="/favicon.svg" alt="" className="h-6 w-6" />
        <span className="font-serif text-base">Socrates</span>
      </div>
    </div>
  )
}
