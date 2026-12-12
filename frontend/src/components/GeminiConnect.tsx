import { ClipboardCheck, ExternalLink, KeyRound, Loader2, X } from 'lucide-react'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api, type Settings } from '../lib/api'
import { closeConnect, useConnect } from '../lib/connect'
import { openDoc } from '../lib/docs'
import { useToast } from './Toast'

const GEMINI_KEY_PAGE = 'https://aistudio.google.com/apikey'

const masked = (key: string) => `${key.slice(0, 4)}…${key.slice(-4)}`

/**
 * A Gemini key the student has just copied, found on the clipboard by the desktop app (not in a normal
 * browser). Checked when this appears and each time Socrates gets the focus back, as after copying the key
 * on Google's page. A key that's already saved, or that Google turned down here, isn't offered.
 */
function useCopiedKey(savedHint = '') {
  const [found, setFound] = useState<string | null>(null)
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(() => new Set())

  const check = useCallback(() => {
    const read = window.pywebview?.api?.gemini_key_on_clipboard
    if (!read) return
    read().then(
      (key) => setFound(key ?? null),
      () => setFound(null),
    )
  }, [])

  useEffect(() => {
    check()
    const onVisible = () => document.visibilityState === 'visible' && check()
    window.addEventListener('focus', check)
    window.addEventListener('pywebviewready', check) // the bridge may arrive after the page
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('focus', check)
      window.removeEventListener('pywebviewready', check)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [check])

  const skip = useCallback((key: string) => setSkipped((s) => new Set(s).add(key)), [])
  const alreadySaved = !!found && !!savedHint && savedHint === `…${found.slice(-4)}`
  return { copied: found && !skipped.has(found) && !alreadySaved ? found : null, skip }
}

export function GetKeyLink({ primary = false }: { primary?: boolean }) {
  return (
    <a className={`${primary ? 'btn-primary' : 'btn'} w-fit`} href={GEMINI_KEY_PAGE} target="_blank" rel="noreferrer">
      <ExternalLink size={14} /> Get a free key
    </a>
  )
}

type Connected = (s: Settings, warning: string) => void

/** "Use this key" for a key the student has copied. Renders nothing when there isn't one. */
function CopiedKeyRow({ copied, skip, onConnected }: ReturnType<typeof useCopiedKey> & { onConnected: Connected }) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')

  const use = async (key: string) => {
    setBusy(true)
    setProblem('')
    try {
      const { warning, ...s } = await api.connectGemini(key)
      onConnected(s, warning)
    } catch (err) {
      setProblem((err as Error).message)
      skip(key)
    } finally {
      setBusy(false)
    }
  }

  if (!copied) return problem ? <p className="text-sm text-danger">{problem}</p> : null
  return (
    <div className="flex items-center gap-3 rounded-lg border border-accent/30 bg-accent/10 px-3 py-2.5">
      <ClipboardCheck size={16} className="shrink-0 text-accent" />
      <span className="min-w-0 flex-1 text-sm">
        Copied key <span className="ml-1 font-mono text-xs text-muted">{masked(copied)}</span>
      </span>
      <button type="button" className="btn-primary shrink-0" disabled={busy} onClick={() => use(copied)}>
        {busy ? <Loader2 size={14} className="animate-spin" /> : <KeyRound size={14} />} Use this key
      </button>
    </div>
  )
}

/** The copied-key row on its own, for Settings, which has its own key field. */
export function CopiedKeyOffer({ savedHint, onConnected }: { savedHint?: string; onConnected: Connected }) {
  return <CopiedKeyRow {...useCopiedKey(savedHint)} onConnected={onConnected} />
}

/** Everything needed to connect Gemini: the key page, a copied key, or a pasted one. */
export function GeminiKeyForm({ savedHint, onConnected }: { savedHint?: string; onConnected: Connected }) {
  const clipboard = useCopiedKey(savedHint)
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')

  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (!key.trim()) return
    setBusy(true)
    setProblem('')
    try {
      const { warning, ...s } = await api.connectGemini(key.trim())
      setKey('')
      onConnected(s, warning)
    } catch (err) {
      setProblem((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-3">
      <GetKeyLink primary={!clipboard.copied} />
      <CopiedKeyRow {...clipboard} onConnected={onConnected} />
      <form onSubmit={save} className="flex gap-2">
        <input
          className="input font-mono"
          type="password"
          autoComplete="off"
          aria-label="Gemini API key"
          placeholder="Paste your key here"
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
        <button className="btn shrink-0" disabled={busy || !key.trim()}>
          {busy && <Loader2 size={14} className="animate-spin" />} Save
        </button>
      </form>
      {problem && <p className="text-sm text-danger">{problem}</p>}
    </div>
  )
}

/** The Connect Gemini window, opened with openConnect() when something needs a key. */
export default function ConnectDialog({ settings, onSettings }: { settings: Settings | null; onSettings: (s: Settings) => void }) {
  const request = useConnect()
  const toast = useToast()

  useEffect(() => {
    if (!request) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        closeConnect()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [request])

  if (!request) return null
  const connected = (s: Settings, warning: string) => {
    onSettings(s)
    closeConnect()
    toast(warning || 'Gemini connected', warning ? 'error' : 'info')
    request.onConnected?.()
  }
  return (
    <div className="fixed inset-0 z-[75] flex items-start justify-center overflow-y-auto bg-black/45 p-4 pt-[max(1rem,12vh)]" onClick={closeConnect}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Connect Gemini"
        className="relative w-full min-w-0 max-w-md rounded-xl border border-line bg-surface p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <button className="btn-icon absolute top-3 right-3" onClick={closeConnect} aria-label="Close" title="Close (Esc)">
          <X size={16} />
        </button>
        <h2 className="font-serif text-xl">Connect Gemini</h2>
        {request.reason && <p className="mt-1 text-sm text-danger">{request.reason}</p>}
        <div className="mt-5">
          <GeminiKeyForm savedHint={settings?.has_key ? settings.key_hint : ''} onConnected={connected} />
        </div>
        <button type="button" className="mt-4 text-xs text-muted underline-offset-2 hover:text-accent hover:underline" onClick={() => openDoc('privacy')}>
          Privacy policy
        </button>
      </div>
    </div>
  )
}
