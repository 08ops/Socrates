"""Socrates as a desktop app: the server runs inside this process, and pywebview shows it in a native window.

Built into Socrates.exe by desktop/build.py (PyInstaller), and run from source with:
    desktop\\.venv\\Scripts\\python desktop\\socrates_desktop.py

Each user's library lives in %LOCALAPPDATA%\\Socrates (or SOCRATES_DATA_DIR), not beside the program; the
Microsoft Store's copy keeps it in its package's folder, %LOCALAPPDATA%\\Packages\\<package>\\LocalState.
"""
from __future__ import annotations

import base64
import os
import re
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

APP_NAME = "Socrates"
VERSION = "1.13.0"
# A fixed port keeps the window's saved preferences (theme, zoom, panel sizes) between runs; they belong to
# the page's address. If something else has it, any free port is used instead.
PREFERRED_PORT = 48765
MUTEX_NAME = "Socrates.Desktop.SingleInstance"  # also in installer.iss (AppMutex), so setup can see it's running

def package_family_name() -> str | None:
    """The MSIX package this copy runs from (the Microsoft Store's copy), or None."""
    if os.name != "nt":
        return None
    import ctypes
    from ctypes import wintypes

    try:
        get = ctypes.WinDLL("kernel32").GetCurrentPackageFamilyName
    except AttributeError:  # Windows 7
        return None
    get.argtypes = [ctypes.POINTER(wintypes.UINT), wintypes.LPWSTR]
    get.restype = wintypes.LONG
    length = wintypes.UINT(0)
    if get(ctypes.byref(length), None) != 122:  # ERROR_INSUFFICIENT_BUFFER; not packaged: APPMODEL_ERROR_NO_PACKAGE
        return None
    name = ctypes.create_unicode_buffer(length.value)
    return name.value if get(ctypes.byref(length), name) == 0 and name.value else None


FROZEN = getattr(sys, "frozen", False)
BUNDLE = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[1]))
EXE = Path(sys.executable)
PACKAGE = package_family_name() if FROZEN else None
# The installer leaves its uninstaller beside Socrates.exe; the portable zip doesn't. Only an installed copy
# updates itself (the zip can be anywhere, even somewhere read-only); the Store updates its own copy.
INSTALL_KIND = "source" if not FROZEN else "store" if PACKAGE else "installer" if (EXE.parent / "unins000.exe").exists() else "portable"
LOCAL = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
# The Store's copy keeps its library in its package's own folder (removed with the app). Windows would quietly
# redirect %LOCALAPPDATA%\Socrates there anyway, where "Open data folder" couldn't find it.
DATA = Path(os.environ.get("SOCRATES_DATA_DIR") or (LOCAL / "Packages" / PACKAGE / "LocalState" if PACKAGE else LOCAL / APP_NAME))
DATA.mkdir(parents=True, exist_ok=True)
LOG = DATA / "socrates-desktop.log"

# The backend reads these when it's imported.
os.environ["SOCRATES_DATA_DIR"] = str(DATA)
os.environ["SOCRATES_VERSION"] = VERSION  # shown in Settings, and compared with new releases
os.environ["SOCRATES_INSTALL_KIND"] = INSTALL_KIND
os.environ.setdefault("SOCRATES_FRONTEND_DIST", str(BUNDLE / "frontend" / "dist"))
if hasattr(sys, "_MEIPASS"):  # the built app: build.py copies the privacy policy, terms and licences in here
    os.environ.setdefault("SOCRATES_DOCS_DIR", str(BUNDLE / "docs"))
if not FROZEN:
    sys.path.insert(0, str(BUNDLE / "backend"))

# A windowed .exe has no console to print to.
if sys.stdout is None or sys.stderr is None:
    if LOG.exists() and LOG.stat().st_size > 1_000_000:
        LOG.write_text(LOG.read_text(encoding="utf-8", errors="replace")[-200_000:], encoding="utf-8")
    sys.stdout = sys.stderr = open(LOG, "a", encoding="utf-8", buffering=1)  # noqa: SIM115
print(f"\n--- {time.strftime('%Y-%m-%d %H:%M:%S')} {APP_NAME} {VERSION} starting (data: {DATA})")


def message(text: str, title: str = APP_NAME, error: bool = False) -> None:
    """A Windows message box (this app has no console)."""
    print(text)
    if os.name == "nt":
        import ctypes

        ctypes.windll.user32.MessageBoxW(None, text, title, 0x10 if error else 0x40)


def already_running() -> bool:
    """True if another Socrates window is open. Holds a named mutex for as long as this one runs."""
    if os.name != "nt":
        return False
    import ctypes

    kernel32 = ctypes.windll.kernel32
    kernel32.CreateMutexW.restype = ctypes.c_void_p
    already_running.handle = kernel32.CreateMutexW(None, False, MUTEX_NAME)  # type: ignore[attr-defined]
    return kernel32.GetLastError() == 183  # ERROR_ALREADY_EXISTS


def free_port() -> int:
    for port in (PREFERRED_PORT, 0):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("127.0.0.1", port))
                return s.getsockname()[1]
            except OSError:
                continue
    raise RuntimeError("No free port for Socrates.")


def start_server(port: int):
    """The Socrates server on 127.0.0.1:port, in a background thread. Returns the uvicorn server."""
    import uvicorn

    from app.main import app

    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning", access_log=False, log_config=None)
    server = uvicorn.Server(config)
    threading.Thread(target=server.run, name="socrates-server", daemon=True).start()
    deadline = time.time() + 60
    while time.time() < deadline:
        if server.started:
            return server
        if not any(t.name == "socrates-server" for t in threading.enumerate()):
            break  # it stopped: the error is in the log
        time.sleep(0.05)
    raise RuntimeError(f"The Socrates server didn't start. Details are in {LOG}")


class Api:
    """Called from the page as window.pywebview.api.* (see frontend/src/components/Notebook.tsx)."""

    def save_file(self, name: str, data_b64: str) -> str | None:
        """Ask where to save an exported file, then write it. Returns the path, or None if cancelled."""
        import webview

        save = getattr(getattr(webview, "FileDialog", None), "SAVE", None) or webview.SAVE_DIALOG
        ext = Path(name).suffix.lstrip(".") or "file"
        chosen = webview.windows[0].create_file_dialog(save, save_filename=name, file_types=(f"{ext.upper()} file (*.{ext})", "All files (*.*)"))
        if not chosen:
            return None
        path = chosen if isinstance(chosen, str) else chosen[0]
        return write_file(path, data_b64)

    def install_update(self) -> str | None:
        """Close Socrates, run the downloaded update, and open Socrates again. Returns a problem, or None."""
        import webview

        from app.services import updates

        if INSTALL_KIND != "installer":
            return "Only the installed version of Socrates can update itself."
        installer = updates.ready_installer()
        if installer is None:
            return "The update isn't fully downloaded yet."
        try:
            launch_installer(installer)
        except OSError as exc:
            return f"Couldn't start the update: {exc}"
        # Close after this call has returned to the page.
        threading.Timer(0.4, lambda: webview.windows[0].destroy()).start()
        return None

    def gemini_key_on_clipboard(self) -> str | None:
        """A Gemini key the student has just copied, so the page can offer to use it. Only text shaped like a
        Gemini key ever reaches the page; the rest of the clipboard stays here."""
        return find_gemini_key(clipboard_text())


# Gemini API keys: "AQ." and 50 more letters, digits, "-" or "_" (all AI Studio makes since May 2026), or the
# older "AIza" and 35 more.
GEMINI_KEY = re.compile(r"(?<![0-9A-Za-z_-])(?:AQ\.[0-9A-Za-z_-]{50}|AIza[0-9A-Za-z_-]{35})(?![0-9A-Za-z_-])")


def find_gemini_key(text: str) -> str | None:
    found = GEMINI_KEY.search(text or "")
    return found.group(0) if found else None


def clipboard_text() -> str:
    """The text on the Windows clipboard ("" if there is none, or another program is holding it)."""
    if sys.platform != "win32":
        return ""
    import ctypes
    from ctypes import wintypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    user32.IsClipboardFormatAvailable.argtypes = [wintypes.UINT]
    user32.IsClipboardFormatAvailable.restype = wintypes.BOOL
    user32.OpenClipboard.argtypes = [wintypes.HWND]
    user32.OpenClipboard.restype = wintypes.BOOL
    user32.GetClipboardData.argtypes = [wintypes.UINT]
    user32.GetClipboardData.restype = wintypes.HANDLE
    user32.CloseClipboard.restype = wintypes.BOOL
    kernel32.GlobalLock.argtypes = [wintypes.HGLOBAL]
    kernel32.GlobalLock.restype = wintypes.LPVOID
    kernel32.GlobalUnlock.argtypes = [wintypes.HGLOBAL]
    kernel32.GlobalUnlock.restype = wintypes.BOOL
    CF_UNICODETEXT = 13

    if not user32.IsClipboardFormatAvailable(CF_UNICODETEXT):
        return ""
    for _ in range(10):  # another program may have it open for a moment
        if user32.OpenClipboard(None):
            break
        time.sleep(0.02)
    else:
        return ""
    try:
        handle = user32.GetClipboardData(CF_UNICODETEXT)
        pointer = kernel32.GlobalLock(handle) if handle else None
        if not pointer:
            return ""
        try:
            return ctypes.wstring_at(pointer)
        finally:
            kernel32.GlobalUnlock(handle)
    finally:
        user32.CloseClipboard()


def write_file(path: str, data_b64: str) -> str:
    Path(path).write_bytes(base64.b64decode(data_b64))
    return path


def _ps_quote(value: object) -> str:
    return "'" + str(value).replace("'", "''") + "'"


def updater_script(pid: int, installer: Path, app: Path) -> str:
    """PowerShell that waits for this Socrates to close, runs the installer, then opens Socrates again.

    /SILENT shows the installer's progress but asks nothing. Socrates reopens even if the update failed, so
    the student is never left without it.
    """
    return (
        f"Wait-Process -Id {pid} -Timeout 120 -ErrorAction SilentlyContinue; "
        f"Start-Process -FilePath {_ps_quote(installer)} -ArgumentList '/SILENT','/SUPPRESSMSGBOXES','/NORESTART','/NOCANCEL' -Wait; "
        f"Start-Process -FilePath {_ps_quote(app)}"
    )


def launch_installer(installer: Path, app: Path = EXE, pid: int | None = None) -> subprocess.Popen:
    """Start the updater in its own process, so it keeps going after Socrates closes."""
    script = updater_script(pid if pid is not None else os.getpid(), installer, app)
    powershell = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32" / "WindowsPowerShell" / "v1.0" / "powershell.exe"
    # A hidden console of its own (PowerShell does nothing when fully detached), in its own process group so
    # closing Socrates doesn't stop it.
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
    return subprocess.Popen(
        [str(powershell), "-NoProfile", "-NonInteractive", "-EncodedCommand", base64.b64encode(script.encode("utf-16-le")).decode()],
        creationflags=flags,
        close_fds=True,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def main() -> None:
    if already_running():
        message("Socrates is already open.")
        return
    try:
        port = free_port()
        server = start_server(port)
    except Exception as exc:  # noqa: BLE001
        import traceback

        traceback.print_exc()
        message(f"Socrates couldn't start:\n\n{exc}\n\nDetails are in {LOG}", error=True)
        return

    import webview

    url = f"http://127.0.0.1:{port}/"
    print(f"Serving {url}")
    webview.settings["ALLOW_DOWNLOADS"] = True  # a fallback; exports normally go through Api.save_file
    webview.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] = True  # e.g. "Get a key at aistudio.google.com"
    webview.create_window(
        APP_NAME,
        url,
        js_api=Api(),
        width=1440,
        height=920,
        min_size=(960, 640),
        background_color="#f4efe6",
        text_select=True,
        hidden=os.environ.get("SOCRATES_HIDDEN_WINDOW") == "1",  # automated tests only
    )
    try:
        # private_mode=False and a storage path keep the page's saved preferences between runs.
        webview.start(gui="edgechromium", private_mode=False, storage_path=str(DATA / "webview"))
    except Exception as exc:  # noqa: BLE001
        import traceback

        traceback.print_exc()
        message(
            f"Socrates couldn't open its window:\n\n{exc}\n\nIt needs Microsoft Edge WebView2, which comes with Windows 11 "
            f"and recent Windows 10. Details are in {LOG}",
            error=True,
        )
    finally:
        server.should_exit = True
        for _ in range(50):  # let the reading-time report and notes saves finish
            if not any(t.name == "socrates-server" for t in threading.enumerate()):
                break
            time.sleep(0.1)
        print(f"--- {time.strftime('%Y-%m-%d %H:%M:%S')} closed")
    # Leave now. A normal Python exit first shuts down .NET (pywebview's window runs on it), which takes about
    # 8 seconds; all that time Socrates still counts as open, so reopening it says "already open" and an
    # update waits to install. Everything is saved by this point.
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(0)


if __name__ == "__main__":
    main()
