import { createContext, useCallback, useContext, useState, type ReactNode } from 'react'

type Tone = 'info' | 'error'
/** A button in the message, e.g. Undo. */
export interface ToastAction {
  label: string
  run: () => void
}
interface ToastItem {
  id: number
  text: string
  tone: Tone
  action?: ToastAction
}

const ToastContext = createContext<(text: string, tone?: Tone, action?: ToastAction) => void>(() => {})

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const dismiss = useCallback((id: number) => setItems((xs) => xs.filter((x) => x.id !== id)), [])
  const push = useCallback(
    (text: string, tone: Tone = 'info', action?: ToastAction) => {
      const id = Date.now() + Math.random()
      setItems((xs) => [...xs, { id, text, tone, action }])
      setTimeout(() => dismiss(id), action ? 8000 : tone === 'error' ? 6000 : 2600)
    },
    [dismiss],
  )
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed bottom-5 left-1/2 z-[100] flex -translate-x-1/2 flex-col items-center gap-2">
        {items.map((t) => (
          <div
            key={t.id}
            role="status"
            className={`pointer-events-auto flex max-w-md items-center gap-3 rounded-lg px-4 py-2.5 text-sm shadow-lg ${
              t.tone === 'error' ? 'bg-danger text-surface' : 'bg-ink text-paper'
            }`}
          >
            <span>{t.text}</span>
            {t.action && (
              <button
                className="-my-1 rounded px-2 py-1 font-semibold underline-offset-2 hover:underline"
                onClick={() => {
                  t.action!.run()
                  dismiss(t.id)
                }}
              >
                {t.action.label}
              </button>
            )}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  )
}

// eslint-disable-next-line react-refresh/only-export-components
export const useToast = () => useContext(ToastContext)
