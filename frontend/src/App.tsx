import { CalendarDays, GraduationCap, Library as LibraryIcon, Moon, NotebookPen, Settings as SettingsIcon, Sun } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import DocViewer from './components/DocViewer'
import ConnectDialog from './components/GeminiConnect'
import ErrorBoundary from './components/ErrorBoundary'
import Guide, { GuideButton } from './components/Guide'
import OfflineSync, { OfflineBar } from './components/Offline'
import Tour from './components/Tour'
import { api, type Settings } from './lib/api'
import { isDark, setAppearance, useDark } from './lib/appearance'
import { initGuides } from './lib/guide'
import { HeaderSlot } from './lib/headerSlot'
import { OFFLINE } from './lib/offline'
import { bookHash, openLibrary, openNotes, openPlan, openSettings, openStudy, parseRoute } from './lib/route'
import { openTour } from './lib/tour'
import { useUpdates } from './lib/updates'
import NoteReader from './pages/NoteReader'
import FolderPage from './pages/Folder'
import Library from './pages/Library'
import NotesPage from './pages/Notes'
import PlanPage from './pages/Plan'
import Reader from './pages/Reader'
import SettingsPage from './pages/Settings'
import StudyPage from './pages/Study'

export default function App() {
  const [route, setRoute] = useState(() => parseRoute())
  const [settings, setSettings] = useState<Settings | null>(null)
  const [slot, setSlot] = useState<HTMLDivElement | null>(null)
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
    if (settings) initGuides(settings.app.tour_done)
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
      <Guide />
      <ConnectDialog settings={settings} onSettings={setSettings} />
      <DocViewer />
      <OfflineSync />
    </>
  )

  return route.view === 'book' ? (
    <ErrorBoundary key={JSON.stringify(route)}>
      <Reader key={bookHash(route.id, route)} bookId={route.id} options={route} dark={dark} onToggleTheme={toggleTheme} onOpenSettings={showSettings} />
      {tour}
    </ErrorBoundary>
  ) : route.view === 'bookNote' ? (
    <ErrorBoundary key={`note${route.note}`}>
      <NoteReader
        key={`${route.id}-${route.note}`}
        bookId={route.id}
        noteId={route.note}
        page={route.page}
        dark={dark}
        onToggleTheme={toggleTheme}
        onOpenSettings={showSettings}
      />
      {tour}
    </ErrorBoundary>
  ) : (
    <div className="h-full overflow-y-auto pb-16 [scrollbar-gutter:stable] sm:pb-0">
      <header className="sticky top-0 z-10 border-b border-line bg-paper/95 backdrop-blur">
        <div className={`mx-auto flex h-14 items-center gap-3 px-4 sm:px-6 ${route.view === 'notes' ? 'max-w-7xl' : 'max-w-6xl'}`}>
          <button onClick={openLibrary} className="flex shrink-0 items-center gap-2.5" title="Your library">
            <img src="/favicon.svg" alt="" className="h-7 w-7" />
            <span className="font-serif text-[1.45rem] tracking-tight text-ink max-sm:hidden">Socrates</span>
          </button>
          <nav className="ml-7 hidden h-full items-stretch gap-6 text-sm sm:flex">
            <button className={`tab ${route.view === 'library' || route.view === 'folder' ? 'active' : ''}`} onClick={openLibrary}>
              Library
            </button>
            {!OFFLINE && (
              <button className={`tab ${route.view === 'study' ? 'active' : ''}`} onClick={() => openStudy()} data-guide="nav-study">
                Study
              </button>
            )}
            <button className={`tab ${route.view === 'notes' ? 'active' : ''}`} onClick={() => openNotes()} data-guide="nav-notes">
              Notes
            </button>
            {!OFFLINE && (
              <button className={`tab ${route.view === 'plan' ? 'active' : ''}`} onClick={openPlan} data-guide="nav-plan">
                Plan
              </button>
            )}
          </nav>
          <div ref={setSlot} className="ml-auto flex min-w-0 justify-end" />
          <div className="flex items-center gap-1">
            <GuideButton />
            <button className="btn-icon" onClick={toggleTheme} title={dark ? 'Light theme' : 'Dark theme'}>
              {dark ? <Sun size={17} /> : <Moon size={17} />}
            </button>
            <button
              className={`btn-icon relative ${route.view === 'settings' ? 'active' : ''}`}
              onClick={() => (updates?.available && route.view !== 'settings' ? openSettings('updates') : showSettings())}
              title={updates?.available ? 'Update available' : 'Settings'}
              data-guide="settings"
            >
              <SettingsIcon size={17} />
              {updates?.available && <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-ribbon ring-2 ring-paper" />}
            </button>
          </div>
        </div>
        <OfflineBar />
      </header>
      {/* On a phone the pages are along the bottom, in reach of a thumb. */}
      <nav className="fixed inset-x-0 bottom-0 z-20 flex border-t border-line bg-paper/95 pb-[env(safe-area-inset-bottom)] backdrop-blur sm:hidden">
        {(
          [
            ['Library', <LibraryIcon key="l" size={20} />, route.view === 'library' || route.view === 'folder', openLibrary],
            ['Study', <GraduationCap key="s" size={20} />, route.view === 'study', () => openStudy()],
            ['Notes', <NotebookPen key="n" size={20} />, route.view === 'notes', () => openNotes()],
            ['Plan', <CalendarDays key="p" size={20} />, route.view === 'plan', openPlan],
          ] as const
        )
          .filter(([label]) => !OFFLINE || (label !== 'Study' && label !== 'Plan'))
          .map(([label, icon, active, open]) => (
            <button
              key={label}
              className={`flex flex-1 flex-col items-center gap-0.5 pt-2 pb-1.5 text-[0.6875rem] font-medium ${active ? 'text-ink' : 'text-muted'}`}
              aria-current={active ? 'page' : undefined}
              onClick={open}
              data-guide={`nav-${label.toLowerCase()}`}
            >
              <span className={`rounded-full px-4 py-0.5 ${active ? 'bg-sunken' : ''}`}>{icon}</span>
              {label}
            </button>
          ))}
      </nav>
      <HeaderSlot.Provider value={slot}>
        {/* One boundary for all of Settings, so moving between its sections keeps unsaved typing. */}
        <ErrorBoundary key={route.view === 'settings' ? 'settings' : route.view === 'notes' ? `notes${JSON.stringify(route.place)}` : JSON.stringify(route)}>
          {route.view === 'folder' ? (
            <FolderPage key={route.id} folderId={route.id} />
          ) : route.view === 'notes' ? (
            <NotesPage place={route.place} note={route.note} />
          ) : route.view === 'study' ? (
            <StudyPage course={route.course} />
          ) : route.view === 'plan' ? (
            <PlanPage />
          ) : route.view === 'settings' ? (
            <SettingsPage section={route.section} shared={settings} onSaved={setSettings} />
          ) : (
            <Library settings={settings} />
          )}
        </ErrorBoundary>
      </HeaderSlot.Provider>
      {tour}
    </div>
  )
}
