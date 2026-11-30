import { GraduationCap, Library as LibraryIcon, Moon, Settings as SettingsIcon, Sun } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import ErrorBoundary from './components/ErrorBoundary'
import SettingsDialog from './components/SettingsDialog'
import { api, type Settings } from './lib/api'
import { bookHash, openLibrary, openStudy, parseRoute } from './lib/route'
import FolderPage from './pages/Folder'
import Library from './pages/Library'
import Reader from './pages/Reader'
import StudyPage from './pages/Study'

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
        <ErrorBoundary key={JSON.stringify(route)}>
          <Reader key={bookHash(route.id, route)} bookId={route.id} options={route} dark={dark} onToggleTheme={toggleTheme} onOpenSettings={openSettings} />
        </ErrorBoundary>
      ) : (
        <div className="h-full overflow-y-auto">
          <header className="sticky top-0 z-10 border-b border-line bg-paper/90 backdrop-blur">
            <div className="mx-auto flex h-14 max-w-6xl items-center gap-2.5 px-6">
              <button onClick={openLibrary} className="flex items-center gap-2.5" title="Your library">
                <img src="/favicon.svg" alt="" className="h-7 w-7" />
                <span className="font-serif text-xl tracking-tight">Socrates</span>
              </button>
              <nav className="ml-6 flex items-center gap-1 text-sm">
                <button className={`nav-link ${route.view !== 'study' ? 'active' : ''}`} onClick={openLibrary}>
                  <LibraryIcon size={15} /> Library
                </button>
                <button className={`nav-link ${route.view === 'study' ? 'active' : ''}`} onClick={() => openStudy()}>
                  <GraduationCap size={15} /> Study
                </button>
              </nav>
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
          <ErrorBoundary key={JSON.stringify(route)}>
            {route.view === 'folder' ? (
              <FolderPage key={route.id} folderId={route.id} />
            ) : route.view === 'study' ? (
              <StudyPage course={route.course} />
            ) : (
              <Library settings={settings} onOpenSettings={openSettings} />
            )}
          </ErrorBoundary>
        </div>
      )}
      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} onSaved={setSettings} />}
    </>
  )
}
