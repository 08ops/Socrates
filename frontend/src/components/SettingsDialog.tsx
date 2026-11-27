import { ExternalLink, KeyRound, Loader2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, type Settings } from '../lib/api'
import Modal from './Modal'
import { useToast } from './Toast'

const SUGGESTED = ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.5-flash-lite']

export default function SettingsDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (s: Settings) => void }) {
  const toast = useToast()
  const [settings, setSettings] = useState<Settings | null>(null)
  const [key, setKey] = useState('')
  const [model, setModel] = useState('')
  const [models, setModels] = useState<string[]>(SUGGESTED)
  const [saving, setSaving] = useState(false)
  const [modelsNote, setModelsNote] = useState('')

  const loadModels = () =>
    api
      .models()
      .then((ms) => {
        if (ms.length) setModels(ms.map((m) => m.name))
        setModelsNote('')
      })
      .catch((e: Error) => setModelsNote(e.message))

  useEffect(() => {
    api.settings().then((s) => {
      setSettings(s)
      setModel(s.model)
      if (s.has_key) loadModels()
    })
  }, [])

  const save = async () => {
    setSaving(true)
    try {
      const s = await api.saveSettings({ ...(key.trim() ? { api_key: key.trim() } : {}), model: model.trim() })
      setSettings(s)
      setKey('')
      onSaved(s)
      toast('Settings saved')
      if (s.has_key) await loadModels()
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title="Settings"
      subtitle="Socrates uses Google's Gemini models."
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
            . A Gemini app subscription (like the student Pro plan) does not include an API key. The free API tier has rate limits,
            and Google may use free-tier prompts to improve its products. Your key is stored only on this computer in{' '}
            <code>data/settings.json</code>.
          </span>
        </label>

        <label className="block">
          <span className="mb-1.5 block text-sm font-medium">Model</span>
          <input className="input font-mono" list="socrates-models" value={model} onChange={(e) => setModel(e.target.value)} />
          <datalist id="socrates-models">
            {models.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
          <span className="mt-1.5 block text-xs text-muted">
            Flash models are fast and have the most generous free quota. Pro models reason more deeply but have tighter limits.
            {modelsNote && <span className="mt-1 block text-danger">{modelsNote}</span>}
          </span>
        </label>
      </div>
    </Modal>
  )
}
