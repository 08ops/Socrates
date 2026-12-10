"""Start Socrates.

    python start.py            build the UI if needed, start the server, open the browser
    python start.py --app      open Socrates in its own window (like a desktop app); the server
                               stops by itself a while after the window is closed
    python start.py --shortcut [DIR]     put a Socrates icon on the Desktop and in the Start menu
                                         (or in DIR) that opens the app window
    python start.py --dev      hot-reload mode: API on :8000 with --reload, Vite UI on :5173
    python start.py --rebuild  force a fresh UI build first
    python start.py --no-browser
    python start.py --get-qwen [MODEL]   download the local Qwen model (pause with Ctrl+C, run again to resume)

First run sets everything up (Python venv in backend/.venv, npm packages, UI build).
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
BACKEND = ROOT / "backend"
FRONTEND = ROOT / "frontend"
VENV = BACKEND / ".venv"
VENV_PY = VENV / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
HOST, PORT = "127.0.0.1", 8000
LOG = ROOT / "data" / "socrates-app.log"

# Started from the desktop shortcut (pythonw): no console, so child processes get no window either
# and messages go to a log file instead.
WINDOWLESS = sys.stdout is None or Path(sys.executable).name.lower() == "pythonw.exe"
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0) if WINDOWLESS else 0
# In app mode the server stops once no window has checked in for this long.
IDLE_LIMIT = float(os.environ.get("SOCRATES_IDLE_MINUTES", "10")) * 60


def run(cmd: list[str], cwd: Path) -> None:
    print(f"  $ {' '.join(cmd)}")
    subprocess.run(cmd, cwd=cwd, check=True, shell=(os.name == "nt" and cmd[0] == "npm"), creationflags=NO_WINDOW)


def ensure_backend() -> None:
    if not VENV_PY.exists():
        print("Setting up the Python environment (first run)…")
        run([sys.executable, "-m", "venv", str(VENV)], ROOT)
        run([str(VENV_PY), "-m", "pip", "install", "-r", str(BACKEND / "requirements.txt")], ROOT)
    else:
        probe = subprocess.run(
            [str(VENV_PY), "-c", "import fastapi, pymupdf, google.genai, docx, reportlab"], capture_output=True, creationflags=NO_WINDOW
        )
        if probe.returncode != 0:
            print("Installing missing Python packages…")
            run([str(VENV_PY), "-m", "pip", "install", "-r", str(BACKEND / "requirements.txt")], ROOT)


def ensure_frontend(build: bool, force: bool) -> None:
    if not shutil.which("npm"):
        if not (FRONTEND / "dist" / "index.html").exists():
            sys.exit("Node.js (npm) is needed to build the UI. Install it from https://nodejs.org and run again.")
        return
    if not (FRONTEND / "node_modules").exists():
        print("Installing UI packages (first run)…")
        run(["npm", "install"], FRONTEND)
    if build and (force or not (FRONTEND / "dist" / "index.html").exists() or _ui_outdated()):
        print("Building the UI…")
        run(["npm", "run", "build"], FRONTEND)


def _ui_outdated() -> bool:
    built = (FRONTEND / "dist" / "index.html").stat().st_mtime
    sources = list((FRONTEND / "src").rglob("*")) + list((FRONTEND / "public").rglob("*"))
    sources += [FRONTEND / "index.html", FRONTEND / "package.json"]
    return any(p.is_file() and p.stat().st_mtime > built for p in sources)


def _get(path: str) -> dict | None:
    try:
        with urllib.request.urlopen(f"http://{HOST}:{PORT}{path}", timeout=2) as r:
            return json.loads(r.read())
    except (OSError, ValueError):
        return None


def app_browser() -> str | None:
    """Edge or Chrome, which can show a page as an app window (no tabs or address bar)."""
    local = os.environ.get("LOCALAPPDATA", "")
    for c in (
        shutil.which("msedge"),
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        shutil.which("chrome"),
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        rf"{local}\Google\Chrome\Application\chrome.exe",
        shutil.which("google-chrome"),
        shutil.which("chromium"),
    ):
        if c and Path(c).is_file():
            return c
    return None


def _server_outdated(health: dict) -> bool:
    """True if the running server started before its code last changed (or is too old to say)."""
    started = health.get("started")
    if not isinstance(started, (int, float)):
        return True
    return any(p.stat().st_mtime > started for p in (BACKEND / "app").rglob("*.py"))


def _pid_on_port() -> int | None:
    """The process listening on PORT (for servers too old to report their own)."""
    if os.name != "nt":
        return None
    out = subprocess.run(["netstat", "-ano", "-p", "TCP"], capture_output=True, text=True, creationflags=NO_WINDOW).stdout
    for line in out.splitlines():
        parts = line.split()
        if len(parts) >= 5 and parts[1].endswith(f":{PORT}") and parts[3] == "LISTENING":
            return int(parts[4])
    return None


def stop_old_server(health: dict) -> None:
    """Stop a Socrates server that is running code from before an update, so the new code starts."""
    pid = health.get("pid") or _pid_on_port()
    if not pid:
        sys.exit(f"An older Socrates is still running on port {PORT}. Close it (or restart the computer) and try again.")
    print("Socrates was updated; restarting it…")
    try:
        if os.name == "nt":
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(pid)], capture_output=True, creationflags=NO_WINDOW)
        else:
            os.kill(pid, 15)
    except OSError:
        pass
    for _ in range(40):
        if not _get("/api/health"):
            return
        time.sleep(0.25)
    sys.exit(f"Could not stop the older Socrates on port {PORT}. Close it and try again.")


def open_window(url: str, app: bool) -> None:
    browser = app_browser() if app else None
    if browser:
        subprocess.Popen([browser, f"--app={url}", "--window-size=1440,920"])
    else:
        webbrowser.open(url)


def open_when_ready(url: str, app: bool) -> None:
    def wait() -> None:
        for _ in range(120):
            if _get("/api/health"):
                open_window(url, app)
                return
            time.sleep(0.5)

    threading.Thread(target=wait, daemon=True).start()


def make_shortcuts(folder: str | None) -> None:
    """Socrates icons that open the app window without a console."""
    if os.name != "nt":
        sys.exit("Shortcuts are made on Windows only. Elsewhere run: python start.py --app")
    ensure_backend()
    pyw = VENV / "Scripts" / "pythonw.exe"

    def q(p: object) -> str:  # a PowerShell single-quoted string
        return "'" + str(p).replace("'", "''") + "'"

    dirs = f"@({q(folder)})" if folder else "@([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs'))"
    script = f"""
$ws = New-Object -ComObject WScript.Shell
foreach ($dir in {dirs}) {{
  $path = Join-Path $dir 'Socrates.lnk'
  $s = $ws.CreateShortcut($path)
  $s.TargetPath = {q(pyw)}
  $s.Arguments = {q(f'"{ROOT / "start.py"}" --app')}
  $s.WorkingDirectory = {q(ROOT)}
  $s.IconLocation = {q(str(FRONTEND / "public" / "icon.ico") + ",0")}
  $s.Description = 'Socrates: read PDFs with an AI tutor'
  $s.Save()
  Write-Output $path
}}
"""
    r = subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script], capture_output=True, text=True)
    if r.returncode != 0:
        sys.exit(f"Could not make the shortcut:\n{r.stderr.strip()}")
    for line in r.stdout.split():
        print(f"  Made {line}")
    print("\nDouble-click Socrates to open it in its own window. Close the window when you're done;")
    print(f"the server stops by itself about {round(IDLE_LIMIT / 60)} minutes later.")


def main() -> None:
    ap = argparse.ArgumentParser(description="Start Socrates")
    ap.add_argument("--app", action="store_true", help="open in its own window; stop the server after the window closes")
    ap.add_argument("--shortcut", nargs="?", const="", metavar="DIR", help="make Desktop and Start menu shortcuts (or one in DIR)")
    ap.add_argument("--dev", action="store_true", help="hot-reload mode for development")
    ap.add_argument("--rebuild", action="store_true", help="rebuild the UI before starting")
    ap.add_argument("--no-browser", action="store_true", help="do not open a browser window")
    ap.add_argument(
        "--get-qwen", nargs="?", const="", metavar="MODEL",
        help="download the local Qwen model (works before Ollama is installed; Ctrl+C pauses, run again to resume)",
    )
    args = ap.parse_args()

    if args.shortcut is not None:
        return make_shortcuts(args.shortcut or None)

    if args.get_qwen is not None:
        ensure_backend()
        cmd = [str(VENV_PY), "-m", "app.services.model_download"] + ([args.get_qwen] if args.get_qwen else [])
        try:
            sys.exit(subprocess.run(cmd, cwd=BACKEND).returncode)
        except KeyboardInterrupt:
            sys.exit(1)

    url = f"http://localhost:{PORT}"
    running = None if args.dev else _get("/api/health")
    if running and not _server_outdated(running):
        if not args.no_browser:
            open_window(url, app=args.app)  # already running: just open another window
        return

    ensure_backend()
    ensure_frontend(build=not args.dev, force=args.rebuild)
    if running:
        stop_old_server(running)  # after the build, so the window is gone for as short a time as possible

    uvicorn = [str(VENV_PY), "-m", "uvicorn", "app.main:app", "--host", HOST, "--port", str(PORT)]
    out = {"stdout": sys.stdout, "stderr": subprocess.STDOUT} if WINDOWLESS else {}  # windowless: into the log
    procs: list[subprocess.Popen] = []
    try:
        if args.dev:
            procs.append(subprocess.Popen(uvicorn + ["--reload"], cwd=BACKEND))
            procs.append(subprocess.Popen(["npm", "run", "dev"], cwd=FRONTEND, shell=(os.name == "nt")))
            url = "http://localhost:5173"
        else:
            procs.append(subprocess.Popen(uvicorn, cwd=BACKEND, creationflags=NO_WINDOW, **out))
        print(f"\n  Socrates is running at {url}   (Ctrl+C to stop)\n")
        if not args.no_browser:
            open_when_ready(url, app=args.app)
        next_check = time.monotonic() + 60
        while all(p.poll() is None for p in procs):
            time.sleep(0.5)
            if args.app and time.monotonic() >= next_check:
                next_check = time.monotonic() + 30
                idle = (_get("/api/idle") or {}).get("idle_seconds")
                if idle is not None and idle > IDLE_LIMIT:
                    print("No Socrates window has been open for a while, so the server is stopping.")
                    break
    except KeyboardInterrupt:
        pass
    finally:
        for p in procs:
            if p.poll() is None:
                p.terminate()
        print("\nSocrates stopped.")


if __name__ == "__main__":
    if WINDOWLESS:
        LOG.parent.mkdir(parents=True, exist_ok=True)
        sys.stdout = sys.stderr = open(LOG, "a", encoding="utf-8", buffering=1)  # noqa: SIM115
        print(f"\n--- {time.strftime('%Y-%m-%d %H:%M:%S')} start.py {' '.join(sys.argv[1:])}")
    main()
