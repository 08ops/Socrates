import { Cpu, Download, ExternalLink, KeyRound, Loader2, Pause, RefreshCw, Zap } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { api, type LocalStatus, type ModelDownload, type Settings, type SettingsUpdate } from '../lib/api'
import { CopiedKeyOffer, GetKeyLink } from './GeminiConnect'
import { Group, Row, Toggle } from './SettingsControls'
import { useToast } from './Toast'

const SUGGESTED = ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-2.5-flash', 'gemini-3.1-flash-lite']
// Sizes that suit a laptop GPU. 4b is a good balance on a 6 GB card.
const LOCAL_SUGGESTED = ['qwen3.5:4b', 'qwen3:4b', 'qwen3:1.7b']

const splitList = (s: string) =>
  s
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean)

interface Form {
  key: string
  groqKey: string
  model: string
  deepModel: string
  backupModels: string
  groqModels: string
  localModel: string
  ollamaUrl: string
}

const formFrom = (s: Settings): Form => ({
  key: '',
  groqKey: '',
  model: s.model,
  deepModel: s.deep_model,
  backupModels: s.backup_models.join(', '),
  groqModels: s.groq.models.join(', '),
  localModel: s.local.model,
  ollamaUrl: s.local.url,
})

/** Settings > AI models: keys and models for Gemini, Groq and local Qwen. Typed changes wait for Save. */
export default function AiSettings({ settings, onSaved }: { settings: Settings; onSaved: (s: Settings) => void }) {
  const toast = useToast()
  const [form, setForm] = useState<Form>(() => formFrom(settings))
  const [models, setModels] = useState<string[]>(SUGGESTED)
  const [modelsNote, setModelsNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [checking, setChecking] = useState(false)
  const [dl, setDl] = useState<ModelDownload>(settings.local.download)
  const [local, setLocal] = useState<LocalStatus>(settings.local)

  const edit = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }))
  const saved = formFrom(settings)
  const dirty = (Object.keys(saved) as (keyof Form)[]).some((k) => form[k].trim() !== saved[k].trim())

  const loadModels = () =>
    api
      .models()
      .then((ms) => {
        if (ms.length) setModels(ms.map((m) => m.name))
        setModelsNote('')
      })
      .catch((e: Error) => setModelsNote(e.message))

  useEffect(() => {
    if (settings.has_key) loadModels()
    // Once: the list of models the key can use.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const apply = (s: Settings) => {
    setLocal(s.local)
    setDl(s.local.download)
    onSaved(s)
  }

  const put = async (patch: SettingsUpdate, message: string) => {
    try {
      const s = await api.saveSettings(patch)
      apply(s)
      toast(message)
      return s
    } catch (e) {
      toast((e as Error).message, 'error')
      return null
    }
  }

  const recheck = async () => {
    setChecking(true)
    try {
      apply(await api.settings())
    } finally {
      setChecking(false)
    }
  }

  // While the model downloads, follow its progress; when it finishes, check Ollama again.
  useEffect(() => {
    if (!dl.running) return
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dl.running])

  const toggleDownload = async () => {
    try {
      setDl(await (dl.running ? api.pauseDownload() : api.startDownload()))
    } catch (e) {
      toast((e as Error).message, 'error')
    }
  }

  const save = async () => {
    setSaving(true)
    const s = await put(
      {
        ...(form.key.trim() ? { api_key: form.key.trim() } : {}),
        ...(form.groqKey.trim() ? { groq_key: form.groqKey.trim() } : {}),
        model: form.model.trim(),
        deep_model: form.deepModel.trim(),
        backup_models: splitList(form.backupModels),
        groq_models: splitList(form.groqModels),
        local_model: form.localModel.trim(),
        ollama_url: form.ollamaUrl.trim(),
      },
      'Settings saved',
    )
    setSaving(false)
    if (s) {
      setForm(formFrom(s))
      if (s.has_key) await loadModels()
    }
  }

  const localChoices = [...new Set([...local.models, ...LOCAL_SUGGESTED])]

  return (
    <div className="space-y-7">
      <datalist id="socrates-models">
        {models.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>

      <Group title="Gemini" action={<State ok={settings.has_key}>{settings.has_key ? `Key saved ${settings.key_hint}` : 'Needs a key'}</State>}>
        <Row label={<><KeyRound size={14} /> API key</>} stack htmlFor="gemini-key">
          <KeyField
            id="gemini-key"
            value={form.key}
            onChange={(key) => edit({ key })}
            saved={settings.has_key}
            onRemove={() => put({ api_key: '' }, 'Gemini key removed')}
          />
          <div className="mt-2.5 space-y-2.5">
            <CopiedKeyOffer
              savedHint={settings.has_key ? settings.key_hint : ''}
              onConnected={(s, warning) => {
                apply(s)
                toast(warning || 'Gemini connected', warning ? 'error' : 'info')
                loadModels()
              }}
            />
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <GetKeyLink />
              <span className="text-xs leading-relaxed text-muted">On the free tier, Google may use your questions to improve its products.</span>
            </div>
          </div>
        </Row>
        <div className="grid gap-x-6 sm:grid-cols-2">
          <Row label="Everyday model" stack htmlFor="model">
            <input id="model" className="input font-mono" list="socrates-models" value={form.model} onChange={(e) => edit({ model: e.target.value })} />
            <p className="mt-1.5 text-xs text-muted">Explain, Ask</p>
          </Row>
          <Row label="Deep model" stack htmlFor="deep-model">
            <input id="deep-model" className="input font-mono" list="socrates-models" placeholder="Off" value={form.deepModel} onChange={(e) => edit({ deepModel: e.target.value })} />
            <p className="mt-1.5 text-xs text-muted">Summaries, Socratic, snips</p>
          </Row>
        </div>
        <Row label="Backup models" stack htmlFor="backup-models">
          <input id="backup-models" className="input font-mono" placeholder="Off" value={form.backupModels} onChange={(e) => edit({ backupModels: e.target.value })} />
          <p className="mt-1.5 text-xs text-muted">Comma-separated, tried in order. When one runs out: deep → everyday → backups → Groq → local Qwen.</p>
          {modelsNote && <p className="mt-1.5 text-xs text-danger">{modelsNote}</p>}
        </Row>
      </Group>

      <Group
        title="Groq"
        action={<State ok={settings.groq.has_key}>{settings.groq.has_key ? `Key saved ${settings.groq.key_hint}` : 'Not set up'}</State>}
      >
        <Row label={<><Zap size={14} /> API key <span className="font-normal text-muted">(text only)</span></>} stack htmlFor="groq-key">
          <KeyField
            id="groq-key"
            value={form.groqKey}
            onChange={(groqKey) => edit({ groqKey })}
            saved={settings.groq.has_key}
            onRemove={() => put({ groq_key: '' }, 'Groq key removed')}
          />
          <p className="mt-2 text-xs text-muted">
            Get a key at{' '}
            <a className="inline-flex items-center gap-0.5 text-accent underline" href="https://console.groq.com/keys" target="_blank" rel="noreferrer">
              console.groq.com/keys <ExternalLink size={11} />
            </a>
          </p>
        </Row>
        <Row label="Models (tried in order)" stack htmlFor="groq-models">
          <input id="groq-models" className="input font-mono" placeholder="Off" value={form.groqModels} onChange={(e) => edit({ groqModels: e.target.value })} />
        </Row>
      </Group>

      <Group
        title="Local Qwen"
        action={
          <button className="btn-icon h-7 w-7" title="Check again" onClick={recheck} disabled={checking}>
            <RefreshCw size={13} className={checking ? 'animate-spin' : ''} />
          </button>
        }
      >
        <div className="px-5 py-3.5">
          <div className="flex items-center gap-1.5 text-sm font-medium">
            <Cpu size={14} /> Status
          </div>
          <div className="mt-1.5">
            <LocalBadge local={local} model={form.localModel} />
          </div>
          {!local.ready && !dl.installed && <DownloadRow dl={dl} onToggle={toggleDownload} />}
        </div>
        <div className="grid gap-x-6 sm:grid-cols-2">
          <Row label="Model" stack htmlFor="local-model">
            <input id="local-model" className="input font-mono" list="socrates-local-models" value={form.localModel} onChange={(e) => edit({ localModel: e.target.value })} />
            <datalist id="socrates-local-models">
              {localChoices.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </Row>
          <Row label="Ollama address" stack htmlFor="ollama-url">
            <input id="ollama-url" className="input font-mono" value={form.ollamaUrl} onChange={(e) => edit({ ollamaUrl: e.target.value })} />
          </Row>
        </div>
        <Row label={<span>Send <b>Define</b> and <b>Simplify</b> to local Qwen first (or Groq until Qwen is set up)</span>}>
          <Toggle label="Define and Simplify go to local Qwen first" checked={local.easy} onChange={(v) => put({ local_easy: v }, 'Saved')} />
        </Row>
        <Row label="Use local Qwen when Gemini and Groq run out or can't be reached">
          <Toggle label="Use local Qwen as the last backup" checked={local.fallback} onChange={(v) => put({ local_fallback: v }, 'Saved')} />
        </Row>
      </Group>

      {dirty && (
        <div className="sticky bottom-4 z-10 flex items-center gap-2 rounded-xl border border-line bg-surface/95 p-3 pl-5 shadow-lg backdrop-blur">
          <span className="text-sm text-muted">Unsaved changes</span>
          <button className="btn ml-auto" onClick={() => setForm(formFrom(settings))} disabled={saving}>
            Discard
          </button>
          <button className="btn-primary" onClick={save} disabled={saving}>
            {saving && <Loader2 size={14} className="animate-spin" />} Save
          </button>
        </div>
      )}
    </div>
  )
}

function KeyField({ id, value, onChange, saved, onRemove }: { id: string; value: string; onChange: (v: string) => void; saved: boolean; onRemove: () => void }) {
  return (
    <div className="flex gap-2">
      <input
        id={id}
        className="input font-mono"
        type="password"
        autoComplete="off"
        placeholder={saved ? 'Paste a new key to replace it' : 'Paste your key here'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {saved && (
        <button className="btn shrink-0" onClick={onRemove}>
          Remove
        </button>
      )}
    </div>
  )
}

function State({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <span
      className={`rounded-full px-2 py-0.5 text-[0.6875rem] font-medium ${
        ok ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
      }`}
    >
      {children}
    </span>
  )
}

function LocalBadge({ local, model }: { local: LocalStatus; model: string }) {
  const name = model.trim() || local.model
  const downloaded = local.models.includes(name) || local.models.includes(`${name}:latest`)
  if (local.running && downloaded) return <p className="text-xs text-emerald-700 dark:text-emerald-400">● Ready: {name}</p>
  if (local.running) return <p className="text-xs leading-relaxed text-amber-700 dark:text-amber-400">● Ollama is running; {name} isn't downloaded yet.</p>
  const ollama = (
    <a className="inline-flex items-center gap-0.5 text-accent underline" href="https://ollama.com/download" target="_blank" rel="noreferrer">
      Ollama <ExternalLink size={11} />
    </a>
  )
  if (local.download.installed)
    return (
      <p className="text-xs leading-relaxed text-amber-700 dark:text-amber-400">
        ● {local.download.model} is downloaded. Install {ollama} (about 2 GB), then press ↻.
      </p>
    )
  return <p className="text-xs leading-relaxed text-muted">● Not set up. Needs {ollama} (about 2 GB) and the model below.</p>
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
        Resumes where it stopped. From a terminal: <code>python start.py --get-qwen</code>
      </p>
    </div>
  )
}
