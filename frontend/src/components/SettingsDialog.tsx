import { Cpu, ExternalLink, KeyRound, Loader2, RefreshCw, Zap } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, type LocalStatus, type Settings } from '../lib/api'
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
    } finally {
      setChecking(false)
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
      subtitle="Gemini does the heavy lifting; free Groq and local Qwen step in when it runs out."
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
      <div className="space-y-5">
        <label className="block">
          <span className="mb-1.5 flex items-center gap-1.5 text-sm font-medium">
            <KeyRound size={14} /> Gemini API key
          </span>
          <input
            className="input font-mono"
            type="password"
            autoComplete="off"
            placeholder={settings?.has_key ? `Saved (${settings.key_hint}). Paste a new key to replace it` : 'Paste your key here'}
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
          <span className="mt-1.5 block text-xs leading-relaxed text-muted">
            Get a free key at{' '}
            <a className="inline-flex items-center gap-0.5 text-accent underline" href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
              aistudio.google.com/apikey <ExternalLink size={11} />
            </a>
            . Signing in to the Gemini app doesn't give Socrates access; it needs this key. The free API tier has daily limits, and
            Google may use free-tier prompts to improve its products. A key typed here is stored only on this computer, in{' '}
            <code>data/settings.json</code>.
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
        <p className="-mt-2 text-xs leading-relaxed text-muted">
          If a model isn't on your plan or its quota runs out, the next one answers instead: deep, then everyday, then the backups.
          Google AI Pro includes monthly Gemini API credits that you can claim in AI Studio (it needs billing set up); with them,
          Pro models work here.
          {modelsNote && <span className="mt-1 block text-danger">{modelsNote}</span>}
        </p>

        <div className="rounded-lg border border-line p-3.5">
          <div className="mb-2 flex items-center gap-1.5 text-sm font-medium">
            <Zap size={14} /> Groq <span className="font-normal text-muted">(free, very fast, text only)</span>
          </div>
          <p className="text-xs leading-relaxed text-muted">
            Answers text questions when Gemini runs out, before local Qwen. The free plan allows about 200,000 tokens a day for each
            model, roughly 50 to 100 questions. Get a free key at{' '}
            <a className="inline-flex items-center gap-0.5 text-accent underline" href="https://console.groq.com/keys" target="_blank" rel="noreferrer">
              console.groq.com/keys <ExternalLink size={11} />
            </a>
            ; no card needed.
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
        ● Ollama is running, but {name} isn't downloaded. In a terminal run <code>ollama pull {name}</code>, then press ↻.
      </p>
    )
  return (
    <p className="text-xs leading-relaxed text-muted">
      ● Not set up. Install{' '}
      <a className="inline-flex items-center gap-0.5 text-accent underline" href="https://ollama.com/download" target="_blank" rel="noreferrer">
        Ollama <ExternalLink size={11} />
      </a>
      , then in a terminal run <code>ollama pull {name}</code> (about 2.5 GB) and press ↻. Until then, Gemini answers everything.
    </p>
  )
}
