import { Moon, Settings as SettingsIcon, Sun } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import SettingsDialog from './components/SettingsDialog'
import { api, type Settings } from './lib/api'
import Library from './pages/Library'
import Reader from './pages/Reader'

function parseRoute(): { bookId: number | null; tab?: 'study' } {
  const m = window.location.hash.match(/^#\/book\/(\d+)(\/study)?/)
  return { bookId: m ? Number(m[1]) : null, tab: m?.[2] ? 'study' : undefined }
}

export default function App() {
  const [route, setRoute] = useState(parseRoute)
  const [settings, setSettings] = useState<Settings | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'))

  useEffect(() => {
    const onHash = () => setRoute(parseRoute())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  useEffect(() => {
    api.settings().then(setSettings).catch(() => setSettings(null))
  }, [])

  // Tell the server this window is still open (the desktop app stops the server a while after it closes).
  useEffect(() => {
    const id = window.setInterval(() => fetch('/api/health').catch(() => undefined), 60_000)
    return () => window.clearInterval(id)
  }, [])

  const toggleTheme = useCallback(() => {
    setDark((d) => {
      const next = !d
      document.documentElement.classList.toggle('dark', next)
      localStorage.setItem('socrates-theme', next ? 'dark' : 'light')
      return next
    })
  }, [])

  const openSettings = useCallback(() => setSettingsOpen(true), [])
  const go = (hash: string) => {
    window.location.hash = hash
  }

  return (
    <>
      {route.bookId !== null ? (
        <Reader
          key={route.bookId}
          bookId={route.bookId}
          initialTab={route.tab}
          dark={dark}
          onToggleTheme={toggleTheme}
          onBack={() => go('')}
          onOpenSettings={openSettings}
        />
      ) : (
        <div className="h-full overflow-y-auto">
          <header className="sticky top-0 z-10 border-b border-line bg-paper/90 backdrop-blur">
            <div className="mx-auto flex h-14 max-w-6xl items-center gap-2.5 px-6">
              <img src="/favicon.svg" alt="" className="h-7 w-7" />
              <span className="font-serif text-xl tracking-tight">Socrates</span>
              <span className="ml-1 hidden text-sm text-muted sm:inline">· read, ask, understand</span>
              <div className="ml-auto flex items-center gap-1">
                <button className="btn-icon" onClick={toggleTheme} title={dark ? 'Light theme' : 'Dark theme'}>
                  {dark ? <Sun size={17} /> : <Moon size={17} />}
                </button>
                <button className="btn-icon" onClick={openSettings} title="Settings">
                  <SettingsIcon size={17} />
                </button>
              </div>
            </div>
          </header>
          <Library settings={settings} onOpen={(id, tab) => go(`/book/${id}${tab ? `/${tab}` : ''}`)} onOpenSettings={openSettings} />
        </div>
      )}
      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} onSaved={setSettings} />}
    </>
  )
}
