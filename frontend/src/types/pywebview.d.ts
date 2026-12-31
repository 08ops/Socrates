/** What the desktop app (desktop/socrates_desktop.py) adds to the page. Absent in a normal browser. */
interface Window {
  pywebview?: {
    api?: {
      save_file?: (name: string, dataBase64: string) => Promise<string | null>
      /** Close Socrates, run the downloaded update, and open Socrates again. Resolves to a problem, or null. */
      install_update?: () => Promise<string | null>
      /** A Gemini key on the clipboard, or null. Only key-shaped text is passed on, nothing else copied. */
      gemini_key_on_clipboard?: () => Promise<string | null>
    }
  }
  /** What the phone apps (mobile/android, mobile/ios) add to the page. */
  SocratesApp?: {
    /** Saves in the phone's Downloads (Android) or Files (iPhone); returns where, or null. */
    saveFile?: (name: string, dataBase64: string) => string | null
    /** Saves the file at this path on the computer in Downloads (Android) or Files (iPhone), without passing it
     *  through the page; answers where, or null, through socratesAppDone(id). */
    download?: (id: string, path: string, name: string) => void
    /** The Android app: true when it opened its own copy because the computer couldn't be reached. */
    isOffline?: () => boolean
    /** The Android app: download these paths from the computer into its copy ({paths, force}); answers
     *  {done, failed} through socratesAppDone(id), with socratesAppProgress(id, done, total) on the way. */
    keep?: (id: string, json: string) => void
    /** The Android app: delete these paths from its copy (a JSON list). */
    drop?: (json: string) => void
    /** The Android app: try the computer again, and open it if it answers. */
    retry?: () => void
  }
}
