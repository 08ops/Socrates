import { Cpu, Download, ExternalLink, KeyRound, Loader2, Pause, RefreshCw, Volume2, Zap } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { api, type LocalStatus, type ModelDownload, type Settings } from '../lib/api'
import { saveSpeechSettings, speak, speechSettings, speechSupported, voices as listVoices } from '../lib/speech'
import Modal from './Modal'
import { useToast } from './Toast'

const SUGGESTED = ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-2.5-flash', 'gemini-3.1-flash-lite']
// Sizes that suit a laptop GPU. 4b is a good balance on a 6 GB card.
const LOCAL_SUGGESTED = ['qwen3.5:4b', 'qwen3:4b', 'qwen3:1.7b']

const splitList = (s: string) =>
  s
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean)

export default function SettingsDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (s: Settings) => void }) {
  const toast = useToast()
  const [settings, setSettings] = useState<Settings | null>(null)
  const [key, setKey] = useState('')
  const [model, setModel] = useState('')
  const [deepModel, setDeepModel] = useState('')
  const [backupModels, setBackupModels] = useState('')
  const [groqKey, setGroqKey] = useState('')
  const [groqModels, setGroqModels] = useState('')
  const [models, setModels] = useState<string[]>(SUGGESTED)
  const [localModel, setLocalModel] = useState('')
  const [easy, setEasy] = useState(true)
  const [fallback, setFallback] = useState(true)
  const [saving, setSaving] = useState(false)
  const [checking, setChecking] = useState(false)
  const [modelsNote, setModelsNote] = useState('')
  const [section, setSection] = useState<'ai' | 'backups' | 'reading'>('ai')
  const [dl, setDl] = useState<ModelDownload | null>(null)

  const loadModels = () =>
    api
      .models()
      .then((ms) => {
        if (ms.length) setModels(ms.map((m) => m.name))
        setModelsNote('')
      })
      .catch((e: Error) => setModelsNote(e.message))

  const apply = (s: Settings) => {
    setSettings(s)
    setModel(s.model)
    setDeepModel(s.deep_model)
    setBackupModels(s.backup_models.join(', '))
    setGroqModels(s.groq.models.join(', '))
    setLocalModel(s.local.model)
    setDl(s.local.download)
    setEasy(s.local.easy)
    setFallback(s.local.fallback)
  }

  useEffect(() => {
    api.settings().then((s) => {
      apply(s)
      if (s.has_key) loadModels()
    })
  }, [])

  const recheck = async () => {
    setChecking(true)
    try {
      const s = await api.settings()
      setSettings(s)
      setDl(s.local.download)
    } finally {
      setChecking(false)
    }
  }

  // While the model downloads, follow its progress; when it finishes, check Ollama again.
  useEffect(() => {
    if (!dl?.running) return
    const id = setInterval(() => {
      api
        .downloadProgress()
        .then((d) => {
          setDl(d)
          if (d.installed) recheck()
        })
        .catch(() => {})
    }, 2000)
    return () => clearInterval(id)
  }, [dl?.running])

  const toggleDownload = async () => {
    try {
      setDl(await (dl?.running ? api.pauseDownload() : api.startDownload()))
    } catch (e) {
      toast((e as Error).message, 'error')
    }
  }

  const save = async () => {
    setSaving(true)
    try {
      const s = await api.saveSettings({
        ...(key.trim() ? { api_key: key.trim() } : {}),
        ...(groqKey.trim() ? { groq_key: groqKey.trim() } : {}),
        model: model.trim(),
        deep_model: deepModel.trim(),
        backup_models: splitList(backupModels),
        groq_models: splitList(groqModels),
        local_model: localModel.trim(),
        local_easy: easy,
        local_fallback: fallback,
      })
      apply(s)
      setKey('')
      setGroqKey('')
      onSaved(s)
      toast('Settings saved')
      if (s.has_key) await loadModels()
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      setSaving(false)
    }
  }

  const local = settings?.local
  const localChoices = [...new Set([...(local?.models ?? []), ...LOCAL_SUGGESTED])]

  return (
    <Modal
      title="Settings"
      subtitle="Everything is saved on this computer."
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Close
          </button>
          <button className="btn-primary" onClick={save} disabled={saving}>
            {saving && <Loader2 size={14} className="animate-spin" />} Save
          </button>
        </>
      }
    >
      <div className="min-h-[29rem]">
        <div className="mb-5 flex rounded-lg bg-sunken p-0.5" role="tablist">
          {(
            [
              ['ai', 'AI models', settings ? settings.has_key : null],
              ['backups', 'Free backups', settings ? settings.groq.has_key || settings.local.ready : null],
              ['reading', 'Reading', null],
            ] as const
          ).map(([id, label, ok]) => (
            <button
              key={id}
              role="tab"
              aria-selected={section === id}
              onClick={() => setSection(id)}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition ${
                section === id ? 'bg-surface text-ink shadow-sm ring-1 ring-line' : 'text-muted hover:text-ink'
              }`}
            >
              {label}
              {ok !== null && <span className={`h-1.5 w-1.5 rounded-full ${ok ? 'bg-emerald-500' : 'bg-amber-500'}`} title={ok ? 'Set up' : 'Not set up yet'} />}
            </button>
          ))}
        </div>

        {section === 'ai' && (
        <div className="space-y-5">
        <label className="block">
          <span className="mb-1.5 flex items-center gap-1.5 text-sm font-medium">
            <KeyRound size={14} /> Gemini API key
            {settings && <Pill ok={settings.has_key}>{settings.has_key ? `Saved ${settings.key_hint}` : 'Needed'}</Pill>}
          </span>
          <input
            className="input font-mono"
            type="password"
            autoComplete="off"
            placeholder={settings?.has_key ? 'Paste a new key to replace it' : 'Paste your key here'}
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
          <span className="mt-1.5 block text-xs leading-relaxed text-muted">
            Free from{' '}
            <a className="inline-flex items-center gap-0.5 text-accent underline" href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
              aistudio.google.com/apikey <ExternalLink size={11} />
            </a>
            . It's kept only on this computer. On the free tier Google may use your questions to improve its products.
          </span>
        </label>

        <datalist id="socrates-models">
          {models.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium">Everyday model</span>
            <input className="input font-mono" list="socrates-models" value={model} onChange={(e) => setModel(e.target.value)} />
            <span className="mt-1.5 block text-xs leading-relaxed text-muted">
              Explain and Ask questions. Flash-Lite has the biggest free daily quota.
            </span>
          </label>
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium">Deep model</span>
            <input
              className="input font-mono"
              list="socrates-models"
              placeholder="Off"
              value={deepModel}
              onChange={(e) => setDeepModel(e.target.value)}
            />
            <span className="mt-1.5 block text-xs leading-relaxed text-muted">
              Summaries, Socratic mode and snips. Pick a Pro model if you have API credits.
            </span>
          </label>
        </div>
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium">Backup models</span>
          <input
            className="input font-mono"
            placeholder="Off"
            value={backupModels}
            onChange={(e) => setBackupModels(e.target.value)}
          />
          <span className="mt-1.5 block text-xs leading-relaxed text-muted">
            Comma-separated, tried in order. Each Gemini model has its own free daily quota, so these keep answering after the
            models above are used up.
          </span>
        </label>
        <p className="rounded-md bg-sunken px-3 py-2 text-xs leading-relaxed text-muted">
          When a model runs out of free quota, the next one answers: deep → everyday → backups → Groq → local Qwen. With Google AI
          Pro's monthly API credits (claimed in AI Studio), Pro models work here too.
          {modelsNote && <span className="mt-1 block text-danger">{modelsNote}</span>}
        </p>
        </div>
        )}

        {section === 'backups' && (
        <div className="space-y-4">
        <p className="text-sm text-muted">Both are free. They answer text questions when Gemini's free quota runs out, so you're never stuck.</p>
        <div className="rounded-lg border border-line p-3.5">
          <div className="mb-2 flex items-center gap-1.5 text-sm font-medium">
            <Zap size={14} /> Groq <span className="font-normal text-muted">(very fast, text only)</span>
            {settings && <Pill ok={settings.groq.has_key}>{settings.groq.has_key ? 'Key saved' : 'Not set up'}</Pill>}
          </div>
          <p className="text-xs leading-relaxed text-muted">
            About 50 to 100 questions a day per model. Free key, no card:{' '}
            <a className="inline-flex items-center gap-0.5 text-accent underline" href="https://console.groq.com/keys" target="_blank" rel="noreferrer">
              console.groq.com/keys <ExternalLink size={11} />
            </a>
          </p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs font-medium">Groq API key</span>
              <input
                className="input font-mono"
                type="password"
                autoComplete="off"
                placeholder={settings?.groq.has_key ? `Saved (${settings.groq.key_hint})` : 'Paste your key here'}
                value={groqKey}
                onChange={(e) => setGroqKey(e.target.value)}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium">Groq models (tried in order)</span>
              <input className="input font-mono" placeholder="Off" value={groqModels} onChange={(e) => setGroqModels(e.target.value)} />
            </label>
          </div>
        </div>

        <div className="rounded-lg border border-line p-3.5">
          <div className="mb-2 flex items-center gap-1.5 text-sm font-medium">
            <Cpu size={14} /> Local Qwen <span className="font-normal text-muted">(free, unlimited, runs on this computer)</span>
            <button className="btn-icon ml-auto" title="Check again" onClick={recheck} disabled={checking}>
              <RefreshCw size={13} className={checking ? 'animate-spin' : ''} />
            </button>
          </div>
          {local && <LocalBadge local={local} model={localModel} />}
          {local && dl && !local.ready && !dl.installed && <DownloadRow dl={dl} onToggle={toggleDownload} />}

          <label className="mt-3 block">
            <span className="mb-1 block text-xs font-medium">Local model</span>
            <input className="input font-mono" list="socrates-local-models" value={localModel} onChange={(e) => setLocalModel(e.target.value)} />
            <datalist id="socrates-local-models">
              {localChoices.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </label>

          <label className="mt-3 flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5 accent-[var(--accent)]" checked={easy} onChange={(e) => setEasy(e.target.checked)} />
            <span>
              Send <b>Define</b> and <b>Simplify</b> to local Qwen first (or Groq until Qwen is set up)
              <span className="block text-xs text-muted">Saves your Gemini quota for harder questions.</span>
            </span>
          </label>
          <label className="mt-2 flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5 accent-[var(--accent)]" checked={fallback} onChange={(e) => setFallback(e.target.checked)} />
            <span>
              Use local Qwen when Gemini and Groq run out or can't be reached
              <span className="block text-xs text-muted">Text questions only: snips and summaries still need Gemini.</span>
            </span>
          </label>
        </div>
        </div>
        )}

        {section === 'reading' &&
          (speechSupported ? <ReadAloudSettings /> : <p className="text-sm text-muted">This browser can't read aloud. Try Edge or Chrome.</p>)}
      </div>
    </Modal>
  )
}

function LocalBadge({ local, model }: { local: LocalStatus; model: string }) {
  const name = model.trim() || local.model
  const downloaded = local.models.includes(name) || local.models.includes(`${name}:latest`)
  if (local.running && downloaded)
    return <p className="text-xs text-emerald-700 dark:text-emerald-400">● Ready: Ollama is running and {name} is downloaded.</p>
  if (local.running)
    return (
      <p className="text-xs leading-relaxed text-amber-700 dark:text-amber-400">
        ● Ollama is running, but {name} isn't downloaded yet. Download it below, then press ↻.
      </p>
    )
  const ollama = (
    <a className="inline-flex items-center gap-0.5 text-accent underline" href="https://ollama.com/download" target="_blank" rel="noreferrer">
      Ollama <ExternalLink size={11} />
    </a>
  )
  if (local.download.installed)
    return (
      <p className="text-xs leading-relaxed text-amber-700 dark:text-amber-400">
        ● {local.download.model} is downloaded. Install {ollama} (about 2 GB) and it works straight away; press ↻ after.
      </p>
    )
  return (
    <p className="text-xs leading-relaxed text-muted">
      ● Not set up yet. Two free downloads: {ollama} (about 2 GB, the program that runs it) and the model below. Do them in any
      order. Until then, Gemini and Groq answer everything.
    </p>
  )
}

function Pill({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <span
      className={`ml-auto rounded-full px-2 py-0.5 text-[11px] font-medium ${
        ok ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
      }`}
    >
      {children}
    </span>
  )
}

/** Voice and speed for reading aloud. Saved on this computer straight away (not with the Save button). */
function ReadAloudSettings() {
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
    <div className="rounded-lg border border-line p-3.5">
      <div className="mb-2 flex items-center gap-1.5 text-sm font-medium">
        <Volume2 size={14} /> Read aloud <span className="font-normal text-muted">(free, uses this computer's voices)</span>
      </div>
      <div className="grid gap-3 sm:grid-cols-[1fr_11rem_auto] sm:items-end">
        <label className="block">
          <span className="mb-1 block text-xs font-medium">Voice</span>
          <select className="input py-1.5" value={voice} onChange={(e) => update({ voice: e.target.value })}>
            <option value="">System default</option>
            {voiceList.map((v) => (
              <option key={v.name} value={v.name}>
                {v.name} ({v.lang})
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium">Speed: {rate.toFixed(1)}×</span>
          <input
            type="range"
            min={0.6}
            max={1.8}
            step={0.1}
            value={rate}
            onChange={(e) => update({ rate: Number(e.target.value) })}
            className="w-full accent-[var(--accent)]"
          />
        </label>
        <button className="btn" onClick={() => speak('settings-test', 'This is how Socrates will read your book to you.')}>
          Test
        </button>
      </div>
    </div>
  )
}

const gb = (n: number) => `${(n / 1e9).toFixed(2)} GB`

function DownloadRow({ dl, onToggle }: { dl: ModelDownload; onToggle: () => void }) {
  const pct = dl.total_bytes ? Math.min(100, (100 * dl.done_bytes) / dl.total_bytes) : 0
  return (
    <div className="mt-3 rounded-md bg-sunken p-2.5">
      <div className="flex items-center gap-2">
        <button className="btn shrink-0" onClick={onToggle}>
          {dl.running ? <Pause size={13} /> : <Download size={13} />}
          {dl.running ? 'Pause' : dl.started ? 'Resume download' : `Download ${dl.model}`}
        </button>
        <span className="min-w-0 text-xs text-muted">
          {dl.started ? `${gb(dl.done_bytes)} of ${gb(dl.total_bytes)} (${pct.toFixed(0)}%)` : 'About 3.3 GB'}
          {dl.running && dl.speed > 0 && ` · ${Math.round(dl.speed / 1000)} KB/s`}
        </span>
      </div>
      {dl.started && (
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-line">
          <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${pct}%` }} />
        </div>
      )}
      {dl.error && <p className="mt-1.5 text-xs text-danger">{dl.error}</p>}
      <p className="mt-1.5 text-xs leading-relaxed text-muted">
        Pause whenever you like; it carries on from the same spot later, even after closing Socrates. Every file is checked
        before use. From a terminal: <code>python start.py --get-qwen</code>
      </p>
    </div>
  )
}
