import { Check, Copy, Loader2, RefreshCw, Smartphone } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { encode } from 'uqr'
import { api, type PhoneStatus } from '../lib/api'
import { openSettings } from '../lib/route'
import Modal from './Modal'
import { useToast } from './Toast'

/** What the QR holds: the pair page on this computer with the code filled in, which pairs on opening (routers/phone.py). */
const pairLink = (ip: string, port: number, code: string) => `http://${ip}:${port}/pair?code=${code}`

/** A QR code, black on white whatever the theme, so a phone's camera reads it. */
function QrCode({ text, className = '' }: { text: string; className?: string }) {
  const { d, size } = useMemo(() => {
    const qr = encode(text, { ecc: 'M', border: 0 })
    let path = ''
    qr.data.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) {
        if (!row[x]) continue
        let run = 1
        while (row[x + run]) run++
        path += `M${x} ${y}h${run}v1h-${run}z`
        x += run - 1
      }
    })
    return { d: path, size: qr.size }
  }, [text])
  const pad = 3
  return (
    <svg viewBox={`${-pad} ${-pad} ${size + 2 * pad} ${size + 2 * pad}`} className={className} shapeRendering="crispEdges" role="img" aria-label={text}>
      <rect x={-pad} y={-pad} width={size + 2 * pad} height={size + 2 * pad} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  )
}

/** Connect a phone, from the library: phone access turned on, a QR for the phone's camera, the address and the code. */
export default function PhoneConnect({ onClose }: { onClose: () => void }) {
  const toast = useToast()
  const [s, setS] = useState<PhoneStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [chosen, setChosen] = useState('')
  const [paired, setPaired] = useState<string[]>([])
  const known = useRef<Set<string> | null>(null)

  // Phones that pair while this is open are named here (the ones paired before it opened aren't).
  const take = useCallback((x: PhoneStatus) => {
    if (!known.current) known.current = new Set(x.devices.map((d) => d.id))
    const fresh = x.devices.filter((d) => !known.current!.has(d.id))
    fresh.forEach((d) => known.current!.add(d.id))
    if (fresh.length) setPaired((p) => [...p, ...fresh.map((d) => d.name)])
    setS(x)
  }, [])

  useEffect(() => {
    let live = true
    const load = () => api.phone().then((x) => live && take(x), (e: Error) => live && toast(e.message, 'error'))
    load()
    const timer = window.setInterval(load, 2000)
    return () => {
      live = false
      window.clearInterval(timer)
    }
  }, [take, toast])

  const act = async (p: Promise<PhoneStatus>) => {
    setBusy(true)
    try {
      take(await p)
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }
  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => toast('Copied'))

  const ip = s?.addresses.includes(chosen) ? chosen : s?.addresses[0]
  const settings = () => {
    onClose()
    openSettings('phone')
  }

  return (
    <Modal
      title="Connect a phone"
      onClose={onClose}
      footer={
        <>
          <button className="btn mr-auto" onClick={settings}>
            Phone settings
          </button>
          <button className="btn-primary" onClick={onClose}>
            Done
          </button>
        </>
      }
    >
      {!s ? (
        <div className="flex justify-center py-16 text-muted">
          <Loader2 className="animate-spin" />
        </div>
      ) : !s.running ? (
        <div className="flex flex-col items-center gap-4 py-10">
          {s.enabled && s.error && (
            <div className="text-sm text-danger" role="alert">
              {s.error}
            </div>
          )}
          <button className="btn-primary" onClick={() => act(api.setPhone(true))} disabled={busy}>
            {busy ? <Loader2 size={15} className="animate-spin" /> : <Smartphone size={15} />} Turn on phone access
          </button>
        </div>
      ) : !ip ? (
        <div className="py-16 text-center text-sm text-muted">Not on a network</div>
      ) : (
        <div className="flex flex-col items-center gap-6 py-2 sm:flex-row sm:items-start">
          <QrCode text={pairLink(ip, s.port, s.code)} className="h-56 w-56 shrink-0 rounded-lg border border-line" />
          <div className="w-full min-w-0 space-y-5">
            <div>
              <div className="mb-1.5 text-xs font-semibold text-muted">Address</div>
              <div className="space-y-1.5">
                {s.addresses.map((a) => (
                  <div key={a} className="flex items-center gap-1.5">
                    <button
                      className={`min-w-0 flex-1 truncate rounded-md px-2.5 py-2 text-left font-mono text-sm ${a === ip ? 'bg-sunken text-ink' : 'text-muted hover:bg-sunken/60'}`}
                      onClick={() => setChosen(a)}
                      disabled={s.addresses.length === 1}
                      aria-pressed={a === ip}
                    >
                      {a}:{s.port}
                    </button>
                    <button className="btn-icon shrink-0" onClick={() => copy(`${a}:${s.port}`)} title="Copy">
                      <Copy size={15} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
            <div>
              <div className="mb-1.5 text-xs font-semibold text-muted">Pairing code</div>
              <div className="flex items-center gap-3">
                <span className="font-mono text-2xl font-semibold tracking-[0.3em] tabular-nums select-all">{s.code}</span>
                <button className="btn-icon" onClick={() => act(api.newPhoneCode())} title="New code" disabled={busy}>
                  <RefreshCw size={15} />
                </button>
              </div>
            </div>
            {paired.length > 0 && (
              <ul className="space-y-1" aria-live="polite">
                {paired.map((name, i) => (
                  <li key={i} className="flex items-center gap-2 text-sm font-medium">
                    <Check size={15} className="shrink-0 text-accent" /> {name} paired
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </Modal>
  )
}
