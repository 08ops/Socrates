import { GraduationCap, Library as LibraryIcon, Moon, NotebookPen, Settings as SettingsIcon, Sun } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import DocViewer from './components/DocViewer'
import ConnectDialog from './components/GeminiConnect'
import ErrorBoundary from './components/ErrorBoundary'
import Tour from './components/Tour'
import { api, type Settings } from './lib/api'
import { isDark, setAppearance, useDark } from './lib/appearance'
import { bookHash, openLibrary, openNotes, openSettings, openStudy, parseRoute } from './lib/route'
import { openTour } from './lib/tour'
import { useUpdates } from './lib/updates'
import FolderPage from './pages/Folder'
import Library from './pages/Library'
import NotesPage from './pages/Notes'
import Reader from './pages/Reader'
import SettingsPage from './pages/Settings'
import StudyPage from './pages/Study'

export default function App() {
  const [route, setRoute] = useState(() => parseRoute())
  const [settings, setSettings] = useState<Settings | null>(null)
  const dark = useDark()
  const updates = useUpdates()

  useEffect(() => {
    const onHash = () => setRoute(parseRoute())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  useEffect(() => {
    api.settings().then(setSettings).catch(() => setSettings(null))
  }, [])

  // The first time Socrates opens (until the tour is finished or skipped), show the welcome tour.
  const toured = useRef(false)
  useEffect(() => {
    if (settings && !settings.app.tour_done && !toured.current) {
      toured.current = true
      openTour()
    }
  }, [settings])

  // Tell the server this window is still open (the desktop app stops the server a while after it closes).
  useEffect(() => {
    const id = window.setInterval(() => fetch('/api/health').catch(() => undefined), 60_000)
    return () => window.clearInterval(id)
  }, [])

  const toggleTheme = useCallback(() => setAppearance({ theme: isDark() ? 'light' : 'dark' }), [])
  const showSettings = useCallback(() => openSettings(), [])

  const tour = (
    <>
      <Tour settings={settings} onSettings={setSettings} />
      <ConnectDialog settings={settings} onSettings={setSettings} />
      <DocViewer />
    </>
  )

  return route.view === 'book' ? (
    <ErrorBoundary key={JSON.stringify(route)}>
      <Reader key={bookHash(route.id, route)} bookId={route.id} options={route} dark={dark} onToggleTheme={toggleTheme} onOpenSettings={showSettings} />
      {tour}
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
            <button className={`nav-link ${route.view === 'library' || route.view === 'folder' ? 'active' : ''}`} onClick={openLibrary}>
              <LibraryIcon size={15} /> Library
            </button>
            <button className={`nav-link ${route.view === 'study' ? 'active' : ''}`} onClick={() => openStudy()}>
              <GraduationCap size={15} /> Study
            </button>
            <button className={`nav-link ${route.view === 'notes' ? 'active' : ''}`} onClick={() => openNotes()}>
              <NotebookPen size={15} /> Notes
            </button>
          </nav>
          <div className="ml-auto flex items-center gap-1">
            <button className="btn-icon" onClick={toggleTheme} title={dark ? 'Light theme' : 'Dark theme'}>
              {dark ? <Sun size={17} /> : <Moon size={17} />}
            </button>
            <button
              className={`btn-icon relative ${route.view === 'settings' ? 'active' : ''}`}
              onClick={() => (updates?.available && route.view !== 'settings' ? openSettings('updates') : showSettings())}
              title={updates?.available ? 'Update available' : 'Settings'}
            >
              <SettingsIcon size={17} />
              {updates?.available && <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-accent ring-2 ring-paper" />}
            </button>
          </div>
        </div>
      </header>
      {/* One boundary for all of Settings, so moving between its sections keeps unsaved typing. */}
      <ErrorBoundary key={route.view === 'settings' ? 'settings' : route.view === 'notes' ? `notes${JSON.stringify(route.place)}` : JSON.stringify(route)}>
        {route.view === 'folder' ? (
          <FolderPage key={route.id} folderId={route.id} />
        ) : route.view === 'notes' ? (
          <NotesPage place={route.place} note={route.note} />
        ) : route.view === 'study' ? (
          <StudyPage course={route.course} />
        ) : route.view === 'settings' ? (
          <SettingsPage section={route.section} shared={settings} onSaved={setSettings} />
        ) : (
          <Library settings={settings} />
        )}
      </ErrorBoundary>
      {tour}
    </div>
  )
}
