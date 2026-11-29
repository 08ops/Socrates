"""Start Socrates.

    python start.py            build the UI if needed, start the server, open the browser
    python start.py --dev      hot-reload mode: API on :8000 with --reload, Vite UI on :5173
    python start.py --rebuild  force a fresh UI build first
    python start.py --no-browser
    python start.py --get-qwen [MODEL]   download the local Qwen model (pause with Ctrl+C, run again to resume)

First run sets everything up (Python venv in backend/.venv, npm packages, UI build).
"""
from __future__ import annotations

import argparse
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


def run(cmd: list[str], cwd: Path) -> None:
    print(f"  $ {' '.join(cmd)}")
    subprocess.run(cmd, cwd=cwd, check=True, shell=(os.name == "nt" and cmd[0] == "npm"))


def ensure_backend() -> None:
    if not VENV_PY.exists():
        print("Setting up the Python environment (first run)…")
        run([sys.executable, "-m", "venv", str(VENV)], ROOT)
        run([str(VENV_PY), "-m", "pip", "install", "-r", str(BACKEND / "requirements.txt")], ROOT)
    else:
        probe = subprocess.run([str(VENV_PY), "-c", "import fastapi, pymupdf, google.genai, docx, reportlab"], capture_output=True)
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
    sources = list((FRONTEND / "src").rglob("*")) + [FRONTEND / "index.html", FRONTEND / "package.json"]
    return any(p.is_file() and p.stat().st_mtime > built for p in sources)


def open_when_ready(url: str) -> None:
    def wait() -> None:
        for _ in range(60):
            try:
                urllib.request.urlopen(f"http://{HOST}:{PORT}/api/health", timeout=1)
                webbrowser.open(url)
                return
            except OSError:
                time.sleep(0.5)

    threading.Thread(target=wait, daemon=True).start()


def main() -> None:
    ap = argparse.ArgumentParser(description="Start Socrates")
    ap.add_argument("--dev", action="store_true", help="hot-reload mode for development")
    ap.add_argument("--rebuild", action="store_true", help="rebuild the UI before starting")
    ap.add_argument("--no-browser", action="store_true", help="do not open a browser window")
    ap.add_argument(
        "--get-qwen", nargs="?", const="", metavar="MODEL",
        help="download the local Qwen model (works before Ollama is installed; Ctrl+C pauses, run again to resume)",
    )
    args = ap.parse_args()

    ensure_backend()
    if args.get_qwen is not None:
        cmd = [str(VENV_PY), "-m", "app.services.model_download"] + ([args.get_qwen] if args.get_qwen else [])
        try:
            sys.exit(subprocess.run(cmd, cwd=BACKEND).returncode)
        except KeyboardInterrupt:
            sys.exit(1)
    ensure_frontend(build=not args.dev, force=args.rebuild)

    uvicorn = [str(VENV_PY), "-m", "uvicorn", "app.main:app", "--host", HOST, "--port", str(PORT)]
    procs: list[subprocess.Popen] = []
    try:
        if args.dev:
            procs.append(subprocess.Popen(uvicorn + ["--reload"], cwd=BACKEND))
            procs.append(subprocess.Popen(["npm", "run", "dev"], cwd=FRONTEND, shell=(os.name == "nt")))
            url = "http://localhost:5173"
        else:
            procs.append(subprocess.Popen(uvicorn, cwd=BACKEND))
            url = f"http://localhost:{PORT}"
        print(f"\n  Socrates is running at {url}   (Ctrl+C to stop)\n")
        if not args.no_browser:
            open_when_ready(url)
        while all(p.poll() is None for p in procs):
            time.sleep(0.5)
    except KeyboardInterrupt:
        pass
    finally:
        for p in procs:
            if p.poll() is None:
                p.terminate()
        print("\nSocrates stopped.")


if __name__ == "__main__":
    main()
