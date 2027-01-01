import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import { ToastProvider } from './components/Toast.tsx'
import { watchErrors } from './lib/errors.ts'
import { BROWSER_KEEPS } from './lib/offline.ts'
// The two typefaces of Socrates, bundled so they work offline: Newsreader for titles, Instrument Sans for the rest.
import '@fontsource-variable/newsreader/opsz.css'
import '@fontsource-variable/newsreader/opsz-italic.css'
import '@fontsource-variable/instrument-sans/wght.css'
import '@fontsource-variable/instrument-sans/wght-italic.css'
import './index.css'

watchErrors()
if (BROWSER_KEEPS) navigator.serviceWorker.register('/sw.js').catch(() => undefined) // the phone's copy, when the computer is off

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ToastProvider>
      <App />
    </ToastProvider>
  </StrictMode>,
)
