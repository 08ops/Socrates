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
  }
}
