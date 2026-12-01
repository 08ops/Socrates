/** What the desktop app (desktop/socrates_desktop.py) adds to the page. Absent in a normal browser. */
interface Window {
  pywebview?: {
    api?: {
      save_file?: (name: string, dataBase64: string) => Promise<string | null>
    }
  }
}
