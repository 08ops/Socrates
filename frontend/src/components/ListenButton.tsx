import { Square, Volume2 } from 'lucide-react'
import { speak, speechSupported, stopSpeaking, useSpeaking } from '../lib/speech'

/** Read something aloud, or stop it. `text` is only worked out when the button is pressed. */
export default function ListenButton({
  id,
  text,
  label,
  className = 'btn-icon h-6 w-6',
  size = 12,
  disabled,
}: {
  id: string
  text: () => string
  label?: string
  className?: string
  size?: number
  disabled?: boolean
}) {
  const speaking = useSpeaking()
  if (!speechSupported) return null
  const on = speaking === id
  return (
    <button
      className={className}
      title={on ? 'Stop reading' : 'Read aloud'}
      aria-label={on ? 'Stop reading' : 'Read aloud'}
      disabled={disabled}
      onClick={() => (on ? stopSpeaking() : speak(id, text()))}
    >
      {on ? <Square size={size} /> : <Volume2 size={size} />}
      {label && <span>{on ? 'Stop' : label}</span>}
    </button>
  )
}
