"""Feedback: what a suggestion or problem report can carry about this copy of Socrates.

Reports are sent by the student as a GitHub issue they can read and edit first, so the details are
plain text, with their name taken out of file paths and no keys.
"""
from __future__ import annotations

import os
import platform
import re
from pathlib import Path

from fastapi import APIRouter, Depends
from sqlmodel import Session, func, select

from .. import config
from ..db import get_session
from ..models import Book, Notebook
from ..services import local_service as local
from ..services import model_download
from ..services.updates import UPDATE_REPO

router = APIRouter(prefix="/api/feedback", tags=["feedback"])

ERROR_LOG_LINES = 12


def scrub(text: str) -> str:
    """Take the student's Windows user name out of paths (C:\\Users\\<name>\\...)."""
    home = str(Path.home())
    text = text.replace(home, "~").replace(home.replace("\\", "/"), "~")
    return re.sub(r"(?i)([\\/]users[\\/])[^\\/\s\"']+", r"\1…", text)


def _recent_errors() -> list[str]:
    path = config.DATA_DIR / "socrates-errors.log"
    if not path.is_file():
        return []
    try:
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return []
    # Each error starts with "--- <time> <url>" and then its message; keep the time and the message.
    out: list[str] = []
    for i, line in enumerate(lines):
        if line.startswith("--- ") and i + 1 < len(lines):
            when = " ".join(line[4:].split()[:2])
            out.append(f"{when}  {lines[i + 1].strip()[:200]}")
    return [scrub(x) for x in out[-ERROR_LOG_LINES:]]


def _system() -> str:
    if os.name != "nt":
        return platform.platform()
    version = platform.version()  # e.g. 10.0.26100
    try:
        build = int(version.split(".")[2])
    except (IndexError, ValueError):
        build = 0
    # Windows 11 still calls itself 10; its builds start at 22000.
    name = "11" if platform.release() == "10" and build >= 22000 else platform.release()
    return f"Windows {name} ({version})"


def _ai_line() -> str:
    parts = [f"Gemini {'key set' if config.get_api_key() else 'no key'} ({config.get_model()}, deep {config.get_deep_model() or 'none'})"]
    parts.append(f"Groq {'key set' if config.get_groq_key() else 'no key'}")
    model = config.get_local_model()
    st = local.status()
    if st["ready"]:
        qwen = "ready"
    elif st["running"]:
        qwen = "Ollama running, model not in it"
    elif model_download.installed(model):
        qwen = "downloaded, Ollama not running"
    else:
        qwen = "not set up"
    parts.append(f"local {model}: {qwen}" + ("" if config.get_flag("local_fallback") else " (backup off)"))
    return "; ".join(parts)


@router.get("")
def details(session: Session = Depends(get_session)) -> dict:
    version = config.APP_VERSION or "development copy"
    kind = {"installer": "installed app", "portable": "portable app", "store": "Microsoft Store app"}.get(config.INSTALL_KIND, "run from source")
    books = session.exec(select(func.count()).select_from(Book)).one()
    notes = session.exec(select(func.count()).select_from(Notebook)).one()
    lines = [
        f"Socrates {version} ({kind})",
        _system(),
        f"AI: {_ai_line()}",
        f"Library: {books} books, {notes} notes",
    ]
    errors = _recent_errors()
    if errors:
        lines.append("Recent errors:")
        lines += [f"  {e}" for e in errors]
    return {"details": "\n".join(lines), "repo": UPDATE_REPO}
