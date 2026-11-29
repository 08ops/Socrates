import { Moon, Settings as SettingsIcon, Sun } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import SettingsDialog from './components/SettingsDialog'
import { api, type Settings } from './lib/api'
import { bookHash, openLibrary, parseRoute } from './lib/route'
import FolderPage from './pages/Folder'
import Library from './pages/Library'
import Reader from './pages/Reader'

export default function App() {
  const [route, setRoute] = useState(() => parseRoute())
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

  return (
    <>
      {route.view === 'book' ? (
        <Reader key={bookHash(route.id, route)} bookId={route.id} options={route} dark={dark} onToggleTheme={toggleTheme} onOpenSettings={openSettings} />
      ) : (
        <div className="h-full overflow-y-auto">
          <header className="sticky top-0 z-10 border-b border-line bg-paper/90 backdrop-blur">
            <div className="mx-auto flex h-14 max-w-6xl items-center gap-2.5 px-6">
              <button onClick={openLibrary} className="flex items-center gap-2.5" title="Your library">
                <img src="/favicon.svg" alt="" className="h-7 w-7" />
                <span className="font-serif text-xl tracking-tight">Socrates</span>
              </button>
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
          {route.view === 'folder' ? (
            <FolderPage key={route.id} folderId={route.id} />
          ) : (
            <Library settings={settings} onOpenSettings={openSettings} />
          )}
        </div>
      )}
      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} onSaved={setSettings} />}
    </>
  )
}
